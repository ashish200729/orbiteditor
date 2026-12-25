/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import { Disposable, DisposableMap } from '../../../../base/common/lifecycle.js';
import { registerSingleton, InstantiationType } from '../../../../platform/instantiation/common/extensions.js';
import { IInstantiationService, createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { IStorageService, StorageScope, StorageTarget, WillSaveStateReason } from '../../../../platform/storage/common/storage.js';

import { URI } from '../../../../base/common/uri.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { ILLMMessageService } from '../common/sendLLMMessageService.js';
import { chat_userMessageContent, llmVisibleBuiltinToolNames, resolveBuiltinToolName, resolveBuiltinToolNameLoose, InternalToolInfo } from '../common/prompt/prompts.js';
import { parseSlashTokenNames } from '../common/slashCommands/slashTokens.js';
import { getErrorMessage, LLMUsage, malformedToolArgsMessage, OnError, OnFinalMessage, RawToolCallObj, RawToolParamsObj } from '../common/sendLLMMessageTypes.js';
import { charsPerToken } from '../common/tokenEstimate.js';
import { generateUuid, isUUID } from '../../../../base/common/uuid.js';
import { FeatureName, ModelSelection } from '../common/orbitSettingsTypes.js';
import { getModelCapabilities } from '../common/modelCapabilities.js';
import { selectCompactionBoundary } from '../common/compactionHelpers.js';
import { IVoidSettingsService } from '../common/orbitSettingsService.js';
import { mapWithConcurrency, withTimeout } from '../common/asyncUtils.js';
import { approvalTypeOfBuiltinToolName, BuiltinToolCallParams, BuiltinToolName, BuiltinToolResultType, IToolsService, ToolCallParams, ToolName, ToolResult } from '../common/toolsServiceTypes.js';
import { toFilenameSearchGlobPattern } from '../common/globToolHelpers.js';
import { CancellationToken, CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { ILanguageFeaturesService } from '../../../../editor/common/services/languageFeatures.js';
import { AskQuestionUserAnswer, ChatMessage, CheckpointEntry, CodespanLocationLink, PlanBuildState, PlanDraft, StagingSelectionItem, TextQuoteAttachment, TodoItem, TodoStatus } from '../common/chatThreadServiceTypes.js';
import { formatAnswersForLLM, normalizeAnswer } from '../common/askQuestionToolHelpers.js';
import { Position } from '../../../../editor/common/core/position.js';
import { IMetricsService } from '../common/metricsService.js';
import { shorten } from '../../../../base/common/labels.js';
import { IVoidModelService } from '../common/orbitModelService.js';
import { findLastIdx } from '../../../../base/common/arraysFind.js';
import { VoidFileSnapshot } from '../common/editCodeServiceTypes.js';
import { INotificationService, Severity } from '../../../../platform/notification/common/notification.js';
import { truncate } from '../../../../base/common/strings.js';
import { OPEN_CHAT_TABS_STORAGE_KEY, QUEUED_MESSAGES_STORAGE_KEY } from '../common/storageKeys.js';
import { ChatThreadStore } from '../common/chatThreadStore.js';
import { isWorthStoring, parseLegacyThreads, parseStorageData, storageStringifyReplacer } from '../common/chatThreadPersistence.js';
import { classifyToolCalls, firstPendingToolRequest, isCompactionValidAfterCut, messagesForFork, messagesOfPartialResponse, settleUnfinishedTools, TOOL_REJECTED_TEXT, ToolRequestMessage } from '../common/agentLoopHelpers.js';
import { llmRetryDelayMs } from '../common/llmRetryPolicy.js';
import { CHAT_TITLE_SYSTEM_PROMPT, titleFromModelReply, titleRequestOfMessages } from '../common/chatTitleHelpers.js';
import { keepTabs, moveTab, neighbourOfTab, openTab, parseOpenTabs } from '../common/chatTabs.js';
import { getThreadTitle } from '../common/agentHistoryListHelpers.js';
import { formatRemoteTaskTerminalMessage } from '../common/runner/remoteTaskUiStatus.js';
import { IConvertToLLMMessageService } from './convertToLLMMessageService.js';
import { RunOnceScheduler, timeout } from '../../../../base/common/async.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { IDirectoryStrService } from '../common/directoryStrService.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { IMCPService } from '../common/mcpService.js';
import { RawMCPToolCall } from '../common/mcpServiceTypes.js';
import { FileAccess } from '../../../../base/common/network.js';
import { ISubAgentService } from './subAgentService.js';
import { ITerminalToolService } from './terminalToolService.js';
import { IAgentProjectWorkspaceService } from './agentProjectWorkspaceService.js';
import { IRemoteTaskService } from './remoteTaskService.interface.js';
import { resolveFoldersForThread } from '../common/agentWorkspaceContext.js';
import { findNewestThreadIdInExactScope, isUriInsideFolders } from '../common/agentWorkspaceHelpers.js';
import { IAgentWindowService } from './agentWindowService.interface.js';
import { applyTodoWrite, normalizeTodoList, todoListsEqual } from '../common/todoToolHelpers.js';
import { getActiveWindow } from '../../../../base/browser/dom.js';
import { findThreadComposerInWindow, focusInConnectedWindow } from './connectedWindowDom.js';
import { getPathAccessApprovalReason } from '../common/agentToolSecurity.js';
import { isWebFetchHostAllowed } from '../common/webTools.js';
import { IFileCheckpointService } from './fileCheckpointService.js';
import { cloneQueuedTextQuotes, cloneStagingSelection, MAX_QUEUED_USER_MESSAGES, moveQueuedMessage, queuedUserMessagesEqual, type QueuedUserMessage } from '../common/messageQueueHelpers.js';
import { appendTextQuotesToPrompt } from '../common/textQuoteAttachments.js';
import { assertNoWorkspaceSymlinkTraversal } from '../common/agentPathSecurity.js';

export type { QueuedUserMessage } from '../common/messageQueueHelpers.js';


// Hard cap on the agentic tool-use loop so a model that keeps calling tools can't run forever.
const MAX_AGENT_LOOP_ITERATIONS = 150
const MAX_PARALLEL_TOOL_CALLS = 8           // bound filesystem/MCP pressure from one model response

// ---------------- context compaction (Cursor-style summarization) ----------------
// When the prompt approaches the model's context window, summarize the older part of the
// conversation into a compact progress note and send [task + summary + recent turns] instead of
// the full transcript. The full history is never deleted from the thread (UI/storage keep it);
// only the payload SENT to the model is compacted. This mirrors Cursor's "fresh context window
// with a summary" behavior and prevents context-length failures on long agent sessions.
const COMPACTION_TRIGGER_FRACTION = 0.75   // start compacting when the prompt fills this much of the window
const COMPACTION_TARGET_FRACTION = 0.55    // summarize old turns until the kept transcript is ~this much of the window
const COMPACTION_MIN_MESSAGES = 12         // don't bother compacting very short threads
const COMPACTION_MIN_NEW_MESSAGES = 6      // don't re-summarize until enough new messages accrue since the last compaction
const COMPACTION_MAX_PER_MSG_CHARS = 2_000 // cap each message's contribution to the summarization transcript
const COMPACTION_TIMEOUT_MS = 120_000      // a summary that takes longer than this counts as failed
const CHAT_TITLE_TIMEOUT_MS = 30_000
const STORE_DELAY_RUNNING_MS = 1_200
const STORE_DELAY_IDLE_MS = 50
const MAX_RECENTLY_DELETED = 10
const COMPACTION_SUMMARY_PREFIX = 'Summary of the earlier conversation (older messages were compacted to fit the context window):\n\n'
const COMPACTION_SYSTEM_PROMPT = `You are compacting the context of an ongoing AI coding-agent session so it fits within the model's context window. You will be given the conversation so far (and possibly a previous summary). Produce a single, self-contained summary that lets the agent continue seamlessly without the original transcript.

Preserve, concisely but completely:
- The user's original goal / task and any explicit requirements or constraints.
- Key decisions made and the reasoning behind them.
- Files created, modified, or investigated, with the important changes to each.
- Important facts discovered about the codebase (APIs, patterns, gotchas, file paths).
- Commands run and their salient results (errors, test outcomes).
- The current state of the work and what remains to be done (next steps / open questions).

Rules:
- Write in the third person about "the agent" and "the user".
- Be specific: keep file paths, symbol names, and concrete values. Do NOT invent details.
- Do NOT include large code blocks verbatim; describe changes instead.
- Output ONLY the summary text — no preamble, no meta commentary.`

const MAX_BROWSER_ELEMENT_SCREENSHOT_CHARS = 1_000_000

const mergeUniqueImages = (images: Array<string | undefined | null> | undefined): string[] | undefined => {
	if (!images) return undefined
	const unique = Array.from(new Set(images.filter((i): i is string => typeof i === 'string' && i.length > 0)))
	return unique.length ? unique : undefined
}

const imagesOfSelections = (selections: StagingSelectionItem[]): string[] => {
	const imgs: string[] = []
	for (const s of selections) {
		if (s.type !== 'BrowserElement') continue
		if (!s.screenshot) continue
		if (s.screenshot.length > MAX_BROWSER_ELEMENT_SCREENSHOT_CHARS) continue
		imgs.push(`data:image/png;base64,${s.screenshot}`)
	}
	return imgs
}

const normalizeRawToolCallName = (toolCall: RawToolCallObj, mcpToolNames?: Set<string>): RawToolCallObj => {
	const resolved = resolveBuiltinToolNameLoose(toolCall.name, { mcpToolNames })
	if (!resolved) return toolCall
	if (mcpToolNames?.has(toolCall.name)) return toolCall
	if (resolved === toolCall.name) return toolCall
	return { ...toolCall, name: resolved }
}

const normalizeRawToolCalls = (toolCalls: RawToolCallObj[] | null | undefined, mcpToolNames?: Set<string>): RawToolCallObj[] | null => {
	if (!toolCalls) return toolCalls ?? null
	return toolCalls.map(toolCall => normalizeRawToolCallName(toolCall, mcpToolNames))
}


const findStagingSelectionIndex = (currentSelections: StagingSelectionItem[] | undefined, newSelection: StagingSelectionItem): number | null => {
	if (!currentSelections) return null

	for (let i = 0; i < currentSelections.length; i += 1) {
		const s = currentSelections[i]

		if (s.type !== newSelection.type) continue

		if (s.type === 'File' && newSelection.type === 'File') {
			if (s.uri.fsPath !== newSelection.uri.fsPath) continue
			return i
		}
		if (s.type === 'CodeSelection' && newSelection.type === 'CodeSelection') {
			if (s.uri.fsPath !== newSelection.uri.fsPath) continue
			const [oldStart, oldEnd] = s.range
			const [newStart, newEnd] = newSelection.range
			if (oldStart !== newStart || oldEnd !== newEnd) continue
			return i
		}
		if (s.type === 'Folder' && newSelection.type === 'Folder') {
			if (s.uri.fsPath !== newSelection.uri.fsPath) continue
			return i
		}
		if (s.type === 'BrowserElement' && newSelection.type === 'BrowserElement') {
			if (s.pageUrl !== newSelection.pageUrl) continue
			if (s.selector !== newSelection.selector) continue
			return i
		}
		if (s.type === 'Context' && newSelection.type === 'Context') {
			if (s.kind !== newSelection.kind || s.id !== newSelection.id) continue
			return i
		}
	}
	return null
}


/*

Store a checkpoint of all "before" files on each x.
x's show up before user messages and LLM edit tool calls.

x     A          (edited A -> A')
(... user modified changes ...)
User message

x     A' B C     (edited A'->A'', B->B', C->C')
LLM Edit
x
LLM Edit
x
LLM Edit


INVARIANT:
A checkpoint appears before every LLM message, and before every user message (before user really means directly after LLM is done).
*/


type UserMessageType = ChatMessage & { role: 'user' }
type UserMessageState = UserMessageType['state']
const defaultMessageState: UserMessageState = {
	stagingSelections: [],
	isBeingEdited: false,
}

// a 'thread' means a chat message history

type WhenMounted = {
	textAreaRef: { current: HTMLTextAreaElement | null }; // the textarea that this thread has, gets set in SidebarChat
	scrollToBottom: () => void;
}



/** Persisted context-compaction state for a thread. `throughMessageIdx` is always a 'user'
 * message boundary so the compacted tail never orphans a tool_result. */
export type ThreadCompaction = {
	summaryText: string;
	throughMessageIdx: number;
	summarizedMessageCount: number;
	/** Workspace-relative path to the full pre-compaction transcript, so the agent can re-read
	 * details the summary omits (Cursor's "chat history as files"). Undefined if no workspace. */
	historyPath?: string;
}

export type ThreadType = {
	id: string; // store the id here too
	createdAt: string; // ISO string
	lastModified: string; // ISO string

	messages: ChatMessage[];
	filesWithUserChanges: Set<string>;
	todoList?: TodoItem[]; // TODO list for this thread
	linkedPlanPath?: string; // Path to linked plan file for bidirectional sync
	planDraft?: PlanDraft; // Ephemeral plan draft (cleared after save)

	/** Shown instead of the first message. Absent on chats that were never named. */
	title?: string;
	/** True when `title` came from the model. A title the user typed is never replaced. */
	isTitleGenerated?: boolean;
	isPinned?: boolean;
	/** ISO time the chat was archived. Archived chats only show in the archived view. */
	archivedAt?: string;
	compaction?: ThreadCompaction; // Cursor-style summarization of older turns (persisted)

	/**
	 * Agent-window project workspace this thread belongs to.
	 * - string: scoped to that agent workspace
	 * - null: created in agent window under No Repo
	 * - undefined: legacy / main-IDE thread (not agent-workspace-scoped)
	 */
	agentWorkspaceId?: string | null;
	/** Session-only side chats never enter history or persisted storage. */
	sessionKind?: 'side-chat';
	parentThreadId?: string;

	/** Present when the thread has at least one Self-hosted Runner turn. */
	runnerProfile?: {
		hasRemoteTurns: true;
		lastRunnerId?: string;
		lastRunnerName?: string;
	};

	/** Remote task ids whose assistant/tool output was appended to messages. */
	materializedRemoteTaskIds?: string[];

	// this doesn't need to go in a state object, but feels right
	state: {
		currCheckpointIdx: number | null; // the latest checkpoint we're at (null if not at a particular checkpoint, like if the chat is streaming, or chat just finished and we haven't clicked on a checkpt)

		stagingSelections: StagingSelectionItem[];
		stagedSlashTokens?: string[]; // names of /skill and /command tokens explicitly inserted via the slash menu (optional for back-compat with older persisted threads)
		focusedMessageIdx: number | undefined; // index of the user message that is being edited (undefined if none)

		linksOfMessageIdx: { // eg. link = linksOfMessageIdx[4]['RangeFunction']
			[messageIdx: number]: {
				[codespanName: string]: CodespanLocationLink
			}
		}


		mountedInfo?: {
			whenMounted: Promise<WhenMounted>
			_whenMountedResolver: (res: WhenMounted) => void
			mountedIsResolvedRef: { current: boolean };
		}


	};
}


type ChatThreads = {
	[id: string]: undefined | ThreadType;
}


export type ThreadsState = {
	allThreads: ChatThreads;
	currentThreadId: string; // intended for internal use only
	/** Independent selection for the standalone Agents window. */
	agentWindowThreadId: string | null;
	/** Chats open as tabs in the IDE chat panel. Always contains `currentThreadId`. */
	openTabIds: readonly string[];
}

export type IsRunningType =
	| 'LLM' // the LLM is currently streaming
	| 'tool' // whether a tool is currently running
	| 'awaiting_user' // awaiting user call
	| 'idle' // nothing is running now, but the chat should still appear like it's going (used in-between calls)
	| undefined

/** Live sub-agent / task tool labels without persisting on every progress tick. */
type StreamStateExtras = {
	toolProgressById?: Record<string, string>;
}

type ThreadStreamStateItem =
	{
		isRunning: undefined;
		error?: { message: string, fullError: Error | null, };
		llmInfo?: undefined;
		toolInfo?: undefined;
		interrupt?: undefined;
	} & StreamStateExtras | { // an assistant message is being written
		isRunning: 'LLM';
		error?: undefined;
		llmInfo: {
			displayContentSoFar: string;
			reasoningSoFar: string;
			toolCallSoFar: RawToolCallObj | null;
			toolCallsSoFar: RawToolCallObj[] | null;
		};
		toolInfo?: undefined;
		interrupt: Promise<() => void>; // calling this should have no effect on state - would be too confusing. it just cancels the tool
	} & StreamStateExtras | { // a tool is being run
		isRunning: 'tool';
		error?: undefined;
		llmInfo?: undefined;
		toolInfo: {
			toolName: ToolName;
			toolParams: ToolCallParams<ToolName>;
			id: string;
			content: string;
			rawParams: RawToolParamsObj;
			mcpServerName: string | undefined;
		};
		interrupt: Promise<() => void>;
	} & StreamStateExtras | {
		isRunning: 'awaiting_user';
		error?: undefined;
		llmInfo?: undefined;
		toolInfo?: undefined;
		pendingToolRequestId?: string;
		interrupt?: undefined;
	} & StreamStateExtras | {
		isRunning: 'idle';
		error?: undefined;
		llmInfo?: undefined;
		toolInfo?: undefined;
		interrupt: 'not_needed' | Promise<() => void>; // calling this should have no effect on state - would be too confusing. it just cancels the tool
	} & StreamStateExtras

export type ThreadStreamState = {
	[threadId: string]: undefined | ThreadStreamStateItem
}

type AgentRunOutcome = 'completed' | 'awaiting_user' | 'stopped' | 'error'

type LLMResponse =
	| { type: 'done'; response: Parameters<OnFinalMessage>[0] }
	| { type: 'error'; error: Parameters<OnError>[0] }
	| { type: 'aborted' }

/** A tool call whose name is resolved and whose params are valid. */
type PreparedToolCall = {
	id: string;
	name: ToolName;
	/** Undefined for MCP tools. */
	builtinToolName: BuiltinToolName | undefined;
	mcpServerName: string | undefined;
	params: ToolCallParams<ToolName>;
	rawParams: RawToolParamsObj;
}

const newThreadObject = (opts?: { agentWorkspaceId?: string | null; sessionKind?: 'side-chat'; parentThreadId?: string }) => {
	const now = new Date().toISOString()
	const thread: ThreadType = {
		id: generateUuid(),
		createdAt: now,
		lastModified: now,
		messages: [],
		state: {
			currCheckpointIdx: null,
			stagingSelections: [],
			stagedSlashTokens: [],
			focusedMessageIdx: undefined,
			linksOfMessageIdx: {},
		},
		filesWithUserChanges: new Set()
	}
	if (opts && 'agentWorkspaceId' in opts) {
		thread.agentWorkspaceId = opts.agentWorkspaceId ?? null
	}
	if (opts?.sessionKind) {
		thread.sessionKind = opts.sessionKind
		thread.parentThreadId = opts.parentThreadId
	}
	return thread
}






export interface IChatThreadService {
	readonly _serviceBrand: undefined;

	readonly state: ThreadsState;
	readonly streamState: ThreadStreamState; // not persistent

	onDidChangeCurrentThread: Event<void>;
	onDidChangeStreamState: Event<{ threadId: string }>

	getCurrentThread(): ThreadType;
	getThread(threadId: string): ThreadType | undefined;
	createSessionSideThread(opts: { agentWorkspaceId: string | null; parentThreadId: string }): string;
	disposeSessionSideThread(threadId: string): Promise<void>;
	getSessionSideThreadIds(): string[];
	getSelectedThreadId(inAgentWindow: boolean): string | null;
	/** Ensure the Agents window has a thread in exactly this workspace scope. */
	ensureAgentWindowThread(agentWorkspaceId: string | null): string;
	/** Create/switch to an empty thread. Pass agentWorkspaceId when opened from the Agents window. */
	openNewThread(opts?: { agentWorkspaceId?: string | null; forceNew?: boolean }): void;
	switchToThread(threadId: string, opts?: { inAgentWindow?: boolean; adoptWorkspaceId?: string | null }): void;

	/** Assign an IDE-scoped thread to an agent workspace so it can render in the Agents window. */
	adoptThreadToAgentWorkspace(threadId: string, agentWorkspaceId: string | null): void;
	/** Move an Agents window thread to another workspace: into a worktree, or back when it is discarded. */
	moveThreadToAgentWorkspace(threadId: string, agentWorkspaceId: string | null): void;
	setThreadState(threadId: string, newState: Partial<ThreadType['state']>): void;
	getThreadMessageState(threadId: string, messageIdx: number): UserMessageState;
	setThreadMessageState(threadId: string, messageIdx: number, newState: Partial<UserMessageState>): void;
	setThreadFocusedMessageIdx(threadId: string, messageIdx: number | undefined): void;

	/** Folder URIs for a thread (agent workspace or IDE). */
	getFolderUrisForThread(threadId: string): URI[];

	/** Whether `uri` is contained in the thread's effective workspace (agent workspace or IDE). */
	isUriInsideThreadWorkspace(threadId: string, uri: URI): boolean;
	/** Record a file on the thread's current checkpoint before a tool changes it. */
	snapshotFileBeforeEdit(threadId: string, uri: URI): Promise<void>;

	/** True when any thread scoped to this workspace (or No Repo when null) is currently running. */
	hasRunningThreadInWorkspace(agentWorkspaceId: string | null): boolean;

	// thread selector
	deleteThread(threadId: string): void;
	/** Bring back a chat deleted in this window. False when it is no longer held. */
	restoreDeletedThread(threadId: string): boolean;
	/** Copies the whole chat. Returns the id of the copy. */
	duplicateThread(threadId: string): string | undefined;
	/** Starts a new chat from the messages up to and including `messageIdx`, and switches to it. Returns its id. */
	forkThread(threadId: string, messageIdx: number, opts?: { inAgentWindow?: boolean }): string | undefined;
	/** Set the chat's title. An empty title goes back to the first message. */
	renameThread(threadId: string, title: string): void;
	setThreadPinned(threadId: string, isPinned: boolean): void;
	setThreadArchived(threadId: string, isArchived: boolean): void;

	// tabs of the IDE chat panel (`state.openTabIds`); switching to a thread opens its tab
	closeChatTab(threadId: string): void;
	moveChatTab(threadId: string, toIndex: number): void;

	// exposed getters/setters
	// these all apply to current thread
	getCurrentMessageState: (messageIdx: number) => UserMessageState
	setCurrentMessageState: (messageIdx: number, newState: Partial<UserMessageState>) => void
	getCurrentThreadState: () => ThreadType['state']
	setCurrentThreadState: (newState: Partial<ThreadType['state']>) => void

	// you can edit multiple messages - the one you're currently editing is "focused", and we add items to that one when you press cmd+L.
	getCurrentFocusedMessageIdx(): number | undefined;
	isCurrentlyFocusingMessage(): boolean;
	setCurrentlyFocusedMessageIdx(messageIdx: number | undefined): void;

	popStagingSelections(numPops?: number): void;
	addNewStagingSelection(newSelection: StagingSelectionItem): void;
	/** Add/remove staged context for an explicit thread, including its active message editor. */
	addThreadStagingSelection(threadId: string, newSelection: StagingSelectionItem): void;
	popThreadStagingSelections(threadId: string, numPops?: number): void;
	addStagedSlashToken(name: string): void;

	/** Adds the chats of an exported `state` to the ones here. Throws when the file holds no chats. */
	dangerousSetState: (exported: ThreadsState) => void;
	resetState: () => void;

	// // current thread's staging selections
	// closeCurrentStagingSelectionsInMessage(opts: { messageIdx: number }): void;
	// closeCurrentStagingSelectionsInThread(): void;

	// codespan links (link to symbols in the markdown)
	getCodespanLink(opts: { codespanStr: string, messageIdx: number, threadId: string }): CodespanLocationLink | undefined;
	addCodespanLink(opts: { newLinkText: string, newLinkLocation: CodespanLocationLink, messageIdx: number, threadId: string }): void;
	generateCodespanLink(opts: { codespanStr: string, threadId: string }): Promise<CodespanLocationLink>;
	getRelativeStr(uri: URI): string | undefined

	// entry pts
	abortRunning(threadId: string): Promise<void>;
	/** Stop a single task sub-agent without interrupting the parent agent or sibling sub-agents. */
	cancelTaskTool(threadId: string, toolId: string): void;
	/** Release the current Shell/AwaitShell wait so the agent continues while the command keeps running. */
	releaseRunningShellToBackground(threadId: string): void;
	dismissStreamError(threadId: string): void;
	/** Runs the agent again after an error, from the messages that are already there. */
	retryAfterStreamError(threadId: string): void;

	// call to edit a message
	editUserMessageAndStreamResponse({ userMessage, messageIdx, threadId, _textQuotes }: { userMessage: string, messageIdx: number, threadId: string, _textQuotes?: TextQuoteAttachment[] }): Promise<void>;

	// call to add a message
	addUserMessageAndStreamResponse({ userMessage, llmInstructions, _chatSelections, _images, _textQuotes, threadId }: { userMessage: string, llmInstructions?: string, _chatSelections?: StagingSelectionItem[], _images?: string[], _textQuotes?: TextQuoteAttachment[], threadId: string }): Promise<void>;

	// message queueing (Cursor-style: sending while the agent runs queues instead of aborting)
	/** Messages queued while the agent is running; drained FIFO as each run ends. */
	getQueuedUserMessages(threadId: string): readonly QueuedUserMessage[];
	removeQueuedUserMessage(threadId: string, id: string): void;
	/** Replace the text of a waiting message. Its attachments stay. */
	updateQueuedUserMessage(threadId: string, id: string, userMessage: string): void;
	moveQueuedUserMessage(threadId: string, id: string, toIndex: number): void;
	/** Stop the current run, if any, and send this message now. The rest of the queue keeps its order and follows it. */
	sendQueuedUserMessageNow(threadId: string, id: string): Promise<void>;
	/** While the user edits a waiting message it is not sent. Pass null when the edit ends. */
	holdQueuedUserMessage(threadId: string, id: string | null): void;
	/** True when the queue is paused (the user stopped the run, or it failed). Messages are kept, not sent. */
	getIsQueuePaused(threadId: string): boolean;
	/** Resume a paused queue: drain the next message if the thread is idle. */
	resumeQueuedUserMessages(threadId: string): void;
	/** Clear the whole queue without aborting the current run. */
	clearQueuedUserMessages(threadId: string): void;
	/** Fires when a thread's queued-message list changes. */
	onDidChangeQueuedMessages: Event<{ threadId: string }>;

	// approve/reject
	approveLatestToolRequest(threadId: string, toolId?: string): void;
	rejectLatestToolRequest(threadId: string, toolId?: string): void;

	/** Submit the user's answers to a pending AskQuestion tool request. */
	submitAskQuestionAnswer(threadId: string, toolId: string, answers: AskQuestionUserAnswer[]): void;
	/** Skip the pending AskQuestion form (Esc / Skip). */
	skipAskQuestion(threadId: string, toolId: string, opts?: { resumeAgent?: boolean }): void;

	// jump to history
	jumpToCheckpointBeforeMessageIdx(opts: { threadId: string, messageIdx: number, jumpToUserModified: boolean }): Promise<void>;

	focusCurrentChat: () => Promise<void>
	/** Focus the composer for the IDE sidebar or Agents window selection. */
	focusSelectedChat: (inAgentWindow: boolean) => Promise<void>
	blurCurrentChat: () => Promise<void>

	/** Live internal conversation for a sub-agent task tool (for popup UI). */
	getSubAgentConversation(toolId: string): Readonly<ChatMessage[]> | undefined;
	getLatestThreadUsage(threadId: string): Readonly<LLMUsage> | undefined;

	/** Live sub-agent labels when there is no active stream state entry. */
	getToolProgressOverlay(threadId: string): Readonly<Record<string, string>> | undefined

	// --- Plan draft + linked plan management ---

	/** Returns the active plan draft for a thread, if any. */
	getThreadPlanDraft(threadId: string): PlanDraft | undefined;
	/** Stores a new (or updated) plan draft on the thread. */
	setThreadPlanDraft(threadId: string, draft: PlanDraft | undefined): void;
	/** Clears the ephemeral plan draft (called after the draft is saved to disk). */
	clearThreadPlanDraft(threadId: string): void;
	/** Fires when a thread's plan draft changes. */
	onDidChangeThreadPlanDraft: Event<{ threadId: string }>;

	/** Sets (or clears, when `path` is null) the linked plan file path for a thread. */
	setLinkedPlanPath(threadId: string, path: string | null): void;
	/** Clears the linked plan path for a thread. */
	clearLinkedPlanPath(threadId: string): void;
	/** Fires when a thread's linked plan path changes. */
	onDidChangeThreadLinkedPlanPath: Event<{ threadId: string }>;

	/** Replaces the thread's todo list (e.g. when syncing from a plan checklist). */
	setThreadTodoList(threadId: string, todos: TodoItem[]): void;
	/** Returns the thread's current todo list, if any. */
	getThreadTodoList(threadId: string): TodoItem[] | undefined;
	/**
	 * Fires when a thread's todo list changes (Phase 1.3 fix: dedicated event so consumers
	 * like PlanTodoSyncService can avoid subscribing to every state change).
	 * Carries the affected threadId.
	 */
	onDidChangeThreadTodoList: Event<{ threadId: string }>;
	/** Updates a single todo item's status. Fires onDidChangeThreadTodoList on change. */
	setThreadTodoItemStatus(threadId: string, todoId: string, status: TodoStatus): void;

	/** Returns the current build phase for a thread (Build button). */
	getPlanBuildState(threadId: string): PlanBuildState;
	/** Updates the build phase for a thread. */
	setPlanBuildState(threadId: string, state: PlanBuildState): void;
	/** Fires when a thread's plan build state changes. */
	onDidChangePlanBuildState: Event<{ threadId: string }>;

	/** Waits until the thread's current agent run finishes (used after plan Build). */
	waitForThreadAgentRunEnd(threadId: string): Promise<void>;

	/** Persist a user turn for Self-hosted Runner without starting the local agent loop. */
	addRemoteUserTurn(opts: { threadId: string; userMessage: string; textQuotes?: TextQuoteAttachment[]; runnerId: string; runnerName?: string }): number | null;

	/** Remove a failed remote submit turn (user message and trailing checkpoint). */
	revertRemoteUserTurn(threadId: string, fromMessageIndex: number): void;

	/** Append remote assistant/tool messages to the thread transcript (idempotent per taskId). */
	materializeRemoteTurn(
		threadId: string,
		taskId: string,
		messages: ChatMessage[],
		opts?: { state?: string; lastError?: string },
	): void;
}

export const IChatThreadService = createDecorator<IChatThreadService>('voidChatThreadService');

const HIDDEN_TOOL_REPLACEMENT_MESSAGE = (name: string) =>
	`Tool '${name}' has been replaced by 'Grep'. Use Grep for content search.`

class ChatThreadService extends Disposable implements IChatThreadService {
	_serviceBrand: undefined;

	// this fires when the current thread changes at all (a switch of currentThread, or a message added to it, etc)
	private readonly _onDidChangeCurrentThread = new Emitter<void>();
	readonly onDidChangeCurrentThread: Event<void> = this._onDidChangeCurrentThread.event;

	private readonly _onDidChangeStreamState = new Emitter<{ threadId: string }>();
	readonly onDidChangeStreamState: Event<{ threadId: string }> = this._onDidChangeStreamState.event;

	private readonly _onDidChangeThreadPlanDraft = new Emitter<{ threadId: string }>();
	readonly onDidChangeThreadPlanDraft: Event<{ threadId: string }> = this._onDidChangeThreadPlanDraft.event;

	private readonly _onDidChangeThreadLinkedPlanPath = new Emitter<{ threadId: string }>();
	readonly onDidChangeThreadLinkedPlanPath: Event<{ threadId: string }> = this._onDidChangeThreadLinkedPlanPath.event;

	private readonly _onDidChangePlanBuildState = new Emitter<{ threadId: string }>();
	readonly onDidChangePlanBuildState: Event<{ threadId: string }> = this._onDidChangePlanBuildState.event;

	private readonly _onDidChangeQueuedMessages = new Emitter<{ threadId: string }>();
	readonly onDidChangeQueuedMessages: Event<{ threadId: string }> = this._onDidChangeQueuedMessages.event;
	/** Messages sent while the agent was running; drained FIFO at run end. Not persisted. */
	private readonly _queuedUserMessagesByThread = new Map<string, QueuedUserMessage[]>();
	/** Threads whose queue is paused (a run errored, or a drained send threw). Messages are kept but
	 *  not auto-drained until the user resumes — avoids blasting the next message into a broken turn. */
	private readonly _queuePausedByThread = new Set<string>();
	/** The queued message being edited in each thread. The queue waits in front of it. */
	private readonly _heldQueuedMessageByThread = new Map<string, string>();
	/** Debounced writer for the persisted message queue (Q4). */
	private _queuePersistScheduler: RunOnceScheduler | null = null;
	/** Threads already warned that compaction summarization failed (A4) — avoids repeating the notice
	 *  every high-fill turn. Cleared when a summary later succeeds for that thread. */
	private readonly _compactionFallbackNotified = new Set<string>();

	// Lazily resolved to avoid circular DI: ChatThreadService ↔ RemoteTaskService
	private _remoteTaskService: IRemoteTaskService | undefined;
	private _getRemoteTaskService(): IRemoteTaskService {
		if (!this._remoteTaskService) {
			this._remoteTaskService = this._instantiationService.invokeFunction(accessor => accessor.get(IRemoteTaskService));
		}
		return this._remoteTaskService;
	}

	/** Per-thread UI build phase (Build button). Not persisted. */
	private readonly _planBuildStateByThread: Map<string, PlanBuildState> = new Map();
	/** In-flight agent runs keyed by thread (for plan Build completion tracking). */
	private readonly _pendingAgentRunByThread = new Map<string, Promise<void>>();

	readonly streamState: ThreadStreamState = {}
	private readonly _turnSequenceOfThread: Record<string, number> = {}
	/** Coalesce high-frequency LLM stream updates for React (flush on final/error/abort). */
	private readonly _llmStreamThrottleByThread = this._register(new DisposableMap<string, RunOnceScheduler>())
	private readonly _pendingLlmStreamStateByThread = new Map<string, Extract<ThreadStreamStateItem, { isRunning: 'LLM' }>>()
	private readonly _threadStore: ChatThreadStore<ThreadType>
	/** Coalesces the many appends of a running agent into one write. */
	private readonly _storeDebounceScheduler = this._register(new RunOnceScheduler(() => this._flushStoreAllThreads(), STORE_DELAY_RUNNING_MS))
	private _hasUnstoredChanges = false
	/** Interrupts of the tools each thread is running. A parallel batch has several. */
	private readonly _toolInterruptsByThread = new Map<string, Set<Promise<() => void>>>()
	/** `notify_on_output` matches that arrived while their chat was busy. */
	private readonly _pendingShellNotifications = new Map<string, ChatMessage[]>()
	/** The last few deleted chats, for undo. */
	private readonly _recentlyDeletedThreads = new Map<string, ThreadType>()
	private readonly _titleRequestedForThread = new Set<string>()
	/** Sub-agent task labels without synthesizing stream `isRunning` (UI-only overlay). */
	private readonly _toolProgressOverlayByThread: Record<string, Record<string, string>> = {}
	state: ThreadsState // allThreads is persisted, currentThread is not

	// Tracks pending background sub-agent tasks per thread: threadId → Map<toolId, description>
	private readonly _pendingBackgroundTasks: Map<string, Map<string, string>> = new Map();
	// Accumulates completed background results per thread until all are done
	private readonly _completedBackgroundResults: Map<string, Array<{ toolId: string; description: string; result: BuiltinToolResultType['task'] }>> = new Map();
	// Sub-agent internal conversations keyed by parent task tool id
	private readonly _subAgentConversations = new Map<string, ChatMessage[]>();
	private readonly _subAgentConversationThreadByToolId = new Map<string, string>();

	// Latest provider-reported token usage per thread. The last turn's promptTokens is the
	// best real measure of current context size; used by context-window management and the UI.
	private readonly _latestUsageByThread = new Map<string, LLMUsage>();


	// used in checkpointing
	// private readonly _userModifiedFilesToCheckInCheckpoints = new LRUCache<string, null>(50)



	constructor(
		@IStorageService private readonly _storageService: IStorageService,
		@IVoidModelService private readonly _voidModelService: IVoidModelService,
		@ILLMMessageService private readonly _llmMessageService: ILLMMessageService,
		@IToolsService private readonly _toolsService: IToolsService,
		@IVoidSettingsService private readonly _settingsService: IVoidSettingsService,
		@ILanguageFeaturesService private readonly _languageFeaturesService: ILanguageFeaturesService,
		@IMetricsService private readonly _metricsService: IMetricsService,
		@IFileCheckpointService private readonly _fileCheckpointService: IFileCheckpointService,
		@INotificationService private readonly _notificationService: INotificationService,
		@IConvertToLLMMessageService private readonly _convertToLLMMessagesService: IConvertToLLMMessageService,
		@IWorkspaceContextService private readonly _workspaceContextService: IWorkspaceContextService,
		@IDirectoryStrService private readonly _directoryStringService: IDirectoryStrService,
		@IFileService private readonly _fileService: IFileService,
		@IMCPService private readonly _mcpService: IMCPService,
		@ISubAgentService private readonly _subAgentService: ISubAgentService,
		@ITerminalToolService private readonly _terminalToolService: ITerminalToolService,
		@IAgentProjectWorkspaceService private readonly _agentProjectWorkspaceService: IAgentProjectWorkspaceService,
		@IInstantiationService private readonly _instantiationService: IInstantiationService,
	) {
		super()
		this._threadStore = this._register(new ChatThreadStore<ThreadType>(this._storageService))
		const allThreads: ChatThreads = {}
		for (const thread of this._threadStore.load()) {
			allThreads[thread.id] = thread
			this._turnSequenceOfThread[thread.id] = 0
		}
		const openTabs = parseOpenTabs(this._storageService.get(OPEN_CHAT_TABS_STORAGE_KEY, StorageScope.WORKSPACE))
		this.state = {
			allThreads,
			currentThreadId: null as unknown as string, // set below
			agentWindowThreadId: null,
			openTabIds: keepTabs(openTabs.ids, id => !!allThreads[id]),
		}
		this._register(this._threadStore.onDidChangeInOtherWindow(e => this._onThreadChangedInOtherWindow(e.id, e.thread)))
		this._register(this._storageService.onWillSaveState(e => {
			if (e.reason === WillSaveStateReason.SHUTDOWN) {
				this._storeBeforeShutdown()
			} else {
				this._flushStoreAllThreads()
			}
		}))
		void this._cleanupLegacyRepositoryHistory()

		// Q4: rehydrate any persisted message queues (as PAUSED — never auto-fire into a cold thread on
		// startup), and persist (debounced) whenever the queue changes.
		this._loadPersistedQueues(new Set(Object.keys(allThreads)))
		this._register(this.onDidChangeQueuedMessages(() => this._schedulePersistQueues()))

		// always be in a thread
		if (openTabs.activeId && allThreads[openTabs.activeId]) {
			this.switchToThread(openTabs.activeId)
		} else {
			this.openNewThread()
		}

		// Store sub-agent internal conversations for popup UI
		this._register(this._subAgentService.onSubAgentConversationUpdate(({ toolId, threadId, messages }) => {
			this._subAgentConversations.set(toolId, messages);
			this._subAgentConversationThreadByToolId.set(toolId, threadId);
			this._onDidChangeStreamState.fire({ threadId });
		}));

		// Update running task tool label when sub-agent executes a tool (stream-only; persist on completion)
		this._register(this._subAgentService.onProgress(({ toolId, activity }) => {
			const applyToThread = (threadId: string, thread: ChatThreads[string] | undefined) => {
				if (!thread) return;
				const msgs = thread.messages;
				for (let i = msgs.length - 1; i >= 0; i--) {
					const msg = msgs[i];
					if (msg.role !== 'tool' || msg.id !== toolId || msg.name !== 'task') continue;
					const isRunningTask = msg.type === 'running_now'
					const isBackgroundTask = msg.type === 'success'
						&& (msg.result as BuiltinToolResultType['task'] | undefined)?.status === 'background_launched'
					if (isRunningTask || isBackgroundTask) {
						this._setSubAgentToolProgress(threadId, toolId, activity);
					}
					return; // toolId is unique, so the matching message has been found
				}
			};
			// Fast path: O(1) thread lookup via the conversation index populated at sub-agent start.
			// Avoids an O(threads x messages) scan on every progress tick (which compounds per concurrent agent).
			const indexedThreadId = this._subAgentConversationThreadByToolId.get(toolId);
			if (indexedThreadId !== undefined) {
				applyToThread(indexedThreadId, this.state.allThreads[indexedThreadId]);
				return;
			}
			// Fallback: scan all threads (covers a tool that hasn't been indexed yet).
			for (const [threadId, thread] of Object.entries(this.state.allThreads)) {
				applyToThread(threadId, thread);
			}
		}));

		// When a background agent settles, update its tool message and re-trigger the parent agent when all are done
		this._register(this._subAgentService.onBackgroundComplete(({ toolId, threadId, description, result }) => {
			// 1. Update the tool message from background_launched → completed result
			const thread = this.state.allThreads[threadId];
			if (thread) {
				const msgs = thread.messages;
				for (let i = msgs.length - 1; i >= 0; i--) {
					const msg = msgs[i];
					if (msg.role === 'tool' && msg.id === toolId) {
						const statusPart = result.status === 'completed' ? '' : ` | Status: ${result.status}`;
						const toolResultStr = `${result.output}\n\n[Agent: ${result.agentType}${statusPart} | Tools used: ${result.toolUseCount} | Duration: ${result.durationMs < 1000 ? `${result.durationMs}ms` : `${(result.durationMs / 1000).toFixed(1)}s`}]`;
						this._editMessageInThread(threadId, i, { ...msg, type: 'success', result: result as any, content: toolResultStr } as any);
						this._clearToolProgressOverlay(threadId, toolId);
						break;
					}
				}
			} else {
				this._pendingBackgroundTasks.delete(threadId);
				this._completedBackgroundResults.delete(threadId);
				return;
			}

			// 2. Remove from pending set
			const pending = this._pendingBackgroundTasks.get(threadId);
			if (pending) {
				pending.delete(toolId);

				// Accumulate result until the parent thread is idle. This covers the race where
				// a background agent finishes while the parent is still in its own LLM/tool loop.
				this._pushCompletedBackgroundResult(threadId, { toolId, description, result });

				// 3. When all background tasks for this thread are done, re-trigger the parent agent
				if (pending.size === 0) {
					this._pendingBackgroundTasks.delete(threadId);
					this._resumeParentAfterBackgroundCompletion(threadId);
				}
			}
		}));

		this._register(this._toolsService.onShellNotify(({ shellId, threadId, matchedText, reason }) => {
			if (!this.state.allThreads[threadId]) return
			const pending = this._pendingShellNotifications.get(threadId) ?? []
			pending.push({
				role: 'tool',
				type: 'success',
				name: 'Shell',
				content: `[notify_on_output match on ${shellId} — reason: ${reason}]\nMatched: ${matchedText}`,
				result: { kind: 'backgrounded', shellId } as BuiltinToolResultType['Shell'],
				id: generateUuid(),
				rawParams: {},
				params: { command: '', workingDirectory: null, blockUntilMs: 0, description: null, notifyOnOutput: null, requestSmartModeApproval: false, shellId } as BuiltinToolCallParams['Shell'],
				mcpServerName: undefined,
			})
			this._pendingShellNotifications.set(threadId, pending)
			this._deliverShellNotifications(threadId)
		}))

	}

	async focusCurrentChat() {
		await this.focusSelectedChat(false)
	}

	async focusSelectedChat(inAgentWindow: boolean) {
		const threadId = this.getSelectedThreadId(inAgentWindow)
		if (!threadId) {
			return
		}
		const thread = this.state.allThreads[threadId]
		if (!thread) {
			return
		}
		// Wait for the composer to actually exist before querying for it — a
		// caller that just called `openViewContainer` (e.g. the "open sidebar" /
		// "new chat" actions) races the React composer's mount, and without this
		// the very first focus after opening the sidebar was silently a no-op.
		if (thread.state.mountedInfo) {
			await thread.state.mountedInfo.whenMounted
		}
		if (!this.isCurrentlyFocusingMessage(inAgentWindow)) {
			const targetWindow = inAgentWindow
				? this._getAgentWindowService().getAuxiliaryDomWindow() ?? getActiveWindow()
				: getActiveWindow()
			const composerToFocus = findThreadComposerInWindow(targetWindow)
			if (composerToFocus) {
				focusInConnectedWindow(composerToFocus)
			}
		}
	}

	private _getAgentWindowService(): IAgentWindowService {
		return this._instantiationService.invokeFunction(accessor => accessor.get(IAgentWindowService))
	}
	async blurCurrentChat() {
		const threadId = this.state.currentThreadId
		const thread = this.state.allThreads[threadId]
		if (!thread) return
		if (!this.isCurrentlyFocusingMessage()) {
			const activeWindow = getActiveWindow()
			findThreadComposerInWindow(activeWindow)?.blur()
		}
	}

	/**
	 * Plays the agent completion sound if enabled in settings.
	 * Uses simple HTMLAudioElement for reliability and simplicity.
	 */
	private async _playAgentCompletionSound(): Promise<void> {
		try {
			// Check if sound is enabled in settings
			if (!this._settingsService.state.globalSettings.enableAgentCompletionSound) {
				return;
			}

			// Use FileAccess to get the correct browser URI for the sound file
			const soundUrl = FileAccess.asBrowserUri(
				'vs/platform/accessibilitySignal/browser/media/taskCompleted.mp3'
			).toString(true);

			// Create and play audio
			const audio = new Audio(soundUrl);
			audio.volume = 0.5; // Set to 50% volume (subtle, not jarring)

			// Fire and forget - don't block on audio completion
			audio.play().catch(err => {
				// Silently fail - audio permission issues shouldn't break functionality
				// Only log if it's not the common "user gesture required" error
				if (!err.message?.includes('user gesture')) {
					console.debug('Agent completion sound failed to play:', err);
				}
			});
		} catch (error) {
			// Catch any unexpected errors and fail silently
			console.debug('Error playing agent completion sound:', error);
		}
	}

	dangerousSetState = (exported: ThreadsState) => {
		const imported = parseLegacyThreads<ThreadType>(JSON.stringify(exported?.allThreads ?? {})).threads.filter(isWorthStoring)
		if (imported.length === 0) throw new Error('The file contains no chats.')
		const allThreads = { ...this.state.allThreads }
		for (const thread of imported) {
			const existing = allThreads[thread.id]
			if (existing && (this.streamState[thread.id]?.isRunning || existing.lastModified >= thread.lastModified)) continue
			allThreads[thread.id] = thread
			this._turnSequenceOfThread[thread.id] ??= 0
		}
		this._setState({ allThreads })
	}
	resetState = () => {
		for (const threadId of Object.keys(this.state.allThreads)) {
			this._disposeThreadResources(threadId)
			this._threadStore.delete(threadId)
		}
		this._recentlyDeletedThreads.clear()
		this.state = { allThreads: {}, currentThreadId: null as unknown as string, agentWindowThreadId: null, openTabIds: [] }
		this.openNewThread()
	}

	private _flushStoreAllThreads() {
		this._storeDebounceScheduler.cancel()
		if (!this._hasUnstoredChanges) return
		this._hasUnstoredChanges = false
		this._threadStore.save(Object.values(this.state.allThreads))
	}

	private _scheduleStoreAllThreads() {
		this._hasUnstoredChanges = true
		if (!this._storeDebounceScheduler.isScheduled()) {
			this._storeDebounceScheduler.schedule(this._isAnyThreadRunning() ? STORE_DELAY_RUNNING_MS : STORE_DELAY_IDLE_MS)
		}
	}

	private _isAnyThreadRunning(): boolean {
		return Object.values(this.streamState).some(s => s?.isRunning !== undefined)
	}

	/** The window is closing: also keep what running agents have streamed so far. */
	private _storeBeforeShutdown() {
		this._persistQueues()
		this._hasUnstoredChanges = false
		this._storeDebounceScheduler.cancel()
		this._threadStore.save(Object.values(this.state.allThreads).map(thread => {
			const stream = thread && this.streamState[thread.id]
			if (!thread || stream?.isRunning !== 'LLM') return thread
			const partial = this._pendingLlmStreamStateByThread.get(thread.id)?.llmInfo ?? stream.llmInfo
			return { ...thread, messages: [...thread.messages, ...messagesOfPartialResponse(partial, name => this._computeMCPServerOfToolName(thread.id, name))] }
		}))
	}

	private _onThreadChangedInOtherWindow(threadId: string, thread: ThreadType | undefined) {
		const current = this.state.allThreads[threadId]
		// This window owns a chat it is running. Its next write wins.
		if (this.streamState[threadId]?.isRunning) return
		const isOpenHere = threadId === this.state.currentThreadId || threadId === this.state.agentWindowThreadId
		if (!thread) {
			if (!current || isOpenHere) return
			const { [threadId]: _deleted, ...allThreads } = this.state.allThreads
			this._setState({ allThreads })
			return
		}
		this._turnSequenceOfThread[threadId] ??= 0
		const merged = current && isOpenHere ? { ...thread, state: { ...thread.state, mountedInfo: current.state.mountedInfo, stagingSelections: current.state.stagingSelections } } : thread
		this._setState({ allThreads: { ...this.state.allThreads, [threadId]: merged } })
	}

	// ---- Q4: persist the message queue across reload / restart ----

	private _schedulePersistQueues() {
		if (!this._queuePersistScheduler) {
			this._queuePersistScheduler = new RunOnceScheduler(() => this._persistQueues(), 800)
			this._register(this._queuePersistScheduler)
		}
		this._queuePersistScheduler.schedule()
	}

	private _persistQueues() {
		try {
			const out: { [threadId: string]: QueuedUserMessage[] } = {}
			for (const [threadId, queue] of this._queuedUserMessagesByThread) {
				if (!queue || queue.length === 0) continue
				if (this.state.allThreads[threadId]?.sessionKind === 'side-chat') continue
				// Persist text + file/selection context. Drop heavy image data-URIs from the persisted copy
				// (they can be re-attached after a reload); the string replacer caps any oversized field.
				out[threadId] = queue.map(q => ({ id: q.id, userMessage: q.userMessage, llmInstructions: q.llmInstructions, _chatSelections: q._chatSelections, _textQuotes: cloneQueuedTextQuotes(q._textQuotes) }))
			}
			if (Object.keys(out).length === 0) {
				this._storageService.remove(QUEUED_MESSAGES_STORAGE_KEY, StorageScope.APPLICATION)
				return
			}
			this._storageService.store(QUEUED_MESSAGES_STORAGE_KEY, JSON.stringify(out, storageStringifyReplacer), StorageScope.APPLICATION, StorageTarget.USER)
		} catch (error) {
			console.error('[chatThreadService] Failed to persist message queue:', getErrorMessage(error))
		}
	}

	private _loadPersistedQueues(validThreadIds: Set<string>) {
		try {
			const str = this._storageService.get(QUEUED_MESSAGES_STORAGE_KEY, StorageScope.APPLICATION)
			if (!str) return
			const parsed = parseStorageData<{ [threadId: string]: QueuedUserMessage[] }>(str)
			for (const threadId of Object.keys(parsed)) {
				if (!validThreadIds.has(threadId)) continue // thread was deleted since it was persisted
				const queue = parsed[threadId]
				if (!Array.isArray(queue) || queue.length === 0) continue
				const validQueue = queue.filter(q => q && typeof q.userMessage === 'string').slice(0, MAX_QUEUED_USER_MESSAGES).map(q => ({ ...q, id: q.id ?? generateUuid() }))
				if (validQueue.length === 0) continue
				this._queuedUserMessagesByThread.set(threadId, validQueue)
				this._queuePausedByThread.add(threadId) // paused on startup — never auto-fire into a cold thread
			}
		} catch (error) {
			console.error('[chatThreadService] Failed to load persisted message queue:', getErrorMessage(error))
		}
	}

	getToolProgressOverlay(threadId: string): Readonly<Record<string, string>> | undefined {
		return this._toolProgressOverlayByThread[threadId]
	}

	getSubAgentConversation(toolId: string): Readonly<ChatMessage[]> | undefined {
		return this._subAgentConversations.get(toolId);
	}

	/** Store the most recent provider-reported usage for a thread (ignores empty/absent usage). */
	private _recordThreadUsage(threadId: string, usage: LLMUsage | undefined): void {
		if (!usage) return
		if (usage.promptTokens === undefined && usage.completionTokens === undefined && usage.totalTokens === undefined) return
		this._latestUsageByThread.set(threadId, usage)
	}

	/** The latest provider-reported usage for a thread, if any turn has completed with usage data. */
	getLatestThreadUsage(threadId: string): Readonly<LLMUsage> | undefined {
		return this._latestUsageByThread.get(threadId)
	}

	// ---------------- context compaction ----------------

	/** Chars a chat message contributes to the LLM payload (what the converter actually sends). */
	private _messageSendChars(m: ChatMessage): number {
		if (m.role === 'assistant') return (m.displayContent?.length ?? 0) + (m.reasoning?.length ?? 0)
		if (m.role === 'user') return m.content?.length ?? 0
		if (m.role === 'tool') return (m.content?.length ?? 0)
		return 0 // checkpoint / interrupted_streaming_tool are dropped before sending
	}

	/** Estimated prompt tokens for a set of messages (rough chars/token when no real usage exists). */
	private _estimatePromptTokens(messages: ChatMessage[], model: ModelSelection): number {
		let chars = 0
		for (const m of messages) chars += this._messageSendChars(m)
		return Math.ceil(chars / charsPerToken(model))
	}

	/** Build the message list actually sent to the LLM, substituting a summary for compacted turns.
	 * The thread's real messages are never mutated — only this sent view is compacted. Pure: a stale
	 * compaction (boundary no longer a user message) is simply ignored, never mutated here. */
	private _buildCompactedChatMessages(threadId: string, messages: ChatMessage[]): ChatMessage[] {
		const c = this.state.allThreads[threadId]?.compaction
		if (!c) return messages
		// Ignore stale compaction if the thread was edited/branched such that the boundary is no
		// longer a user message (or the array shrank below it). It gets overwritten on the next
		// compaction; meanwhile the full transcript + deterministic truncation keep us under budget.
		const tail = messages.slice(c.throughMessageIdx) // starts at a safe boundary, never at a tool result
		if (tail[0]?.role !== 'user' && tail[0]?.role !== 'assistant') {
			return messages
		}
		const firstUserIdx = messages.findIndex(m => m.role === 'user')
		if (firstUserIdx < 0 || c.throughMessageIdx <= firstUserIdx) return messages

		const head = messages.slice(0, firstUserIdx + 1) // preamble + original task
		const summary = COMPACTION_SUMMARY_PREFIX + c.summaryText
		// Roles have to alternate: Gemini, for one, rejects a tool call that follows an assistant message.
		const summaryMsg: ChatMessage = tail[0].role === 'user'
			? { role: 'assistant', displayContent: summary, reasoning: '', anthropicReasoning: null }
			: { role: 'user', content: summary, displayContent: summary, selections: null, state: defaultMessageState }
		return [...head, summaryMsg, ...tail]
	}

	/** Serialize messages into a plain-text transcript for the summarizer (no tool-pairing concerns). */
	private _transcriptForSummarization(messages: ChatMessage[]): string {
		const parts: string[] = []
		for (const m of messages) {
			let line: string | undefined
			if (m.role === 'user') line = `USER: ${m.content ?? ''}`
			else if (m.role === 'assistant') {
				const reasoning = m.reasoning ? `\n(thinking: ${m.reasoning})` : ''
				line = `ASSISTANT: ${m.displayContent ?? ''}${reasoning}`
			}
			else if (m.role === 'tool') line = `TOOL[${m.name}] -> ${typeof m.content === 'string' ? m.content : JSON.stringify(m.content)}`
			if (line === undefined) continue
			if (line.length > COMPACTION_MAX_PER_MSG_CHARS) line = line.slice(0, COMPACTION_MAX_PER_MSG_CHARS) + '…(truncated)'
			parts.push(line)
		}
		return parts.join('\n\n')
	}

	/** One LLM call without tools or streaming. Resolves null on any failure, on timeout, or once `isCancelled`. */
	private _askModelOnce(opts: { modelSelection: ModelSelection; system: string; user: string; loggingName: string; timeoutMs: number; isCancelled?: () => boolean }): Promise<string | null> {
		return new Promise<string | null>((resolve) => {
			let settled = false
			let token: string | null = null
			const done = (v: string | null) => {
				if (settled) return
				settled = true
				clearInterval(watch)
				resolve(v)
			}
			const deadline = Date.now() + opts.timeoutMs
			const watch = setInterval(() => {
				if (Date.now() < deadline && !opts.isCancelled?.()) return
				done(null)
				if (token) this._llmMessageService.abort(token)
			}, 500)
			token = this._llmMessageService.sendLLMMessage({
				messagesType: 'chatMessages',
				chatMode: null,
				messages: [{ role: 'user', content: opts.user }],
				modelSelection: opts.modelSelection,
				modelSelectionOptions: undefined,
				overridesOfModel: this._settingsService.state.overridesOfModel,
				logging: { loggingName: opts.loggingName },
				separateSystemMessage: opts.system,
				suppressStreamingEvents: true,
				onText: () => { },
				onFinalMessage: ({ fullText }) => done(fullText?.trim() || null),
				onError: () => done(null),
				onAbort: () => done(null),
			})
			if (!token) done(null)
		})
	}

	/** If the thread's prompt is approaching the model's context window, summarize older turns and
	 * record the compaction so subsequent turns send [task + summary + recent turns]. */
	private async _maybeCompactThread(threadId: string, turnSequence: number, modelSelection: ModelSelection | null): Promise<void> {
		const messages = this.state.allThreads[threadId]?.messages ?? []
		if (!modelSelection) return
		if (messages.length < COMPACTION_MIN_MESSAGES) return

		const { overridesOfModel } = this._settingsService.state
		const { contextWindow } = getModelCapabilities(modelSelection.providerName, modelSelection.modelName, overridesOfModel)
		if (!contextWindow || contextWindow <= 0) return

		// The size of what we would send now: what the provider counted for the last request, which
		// covers the system prompt and tools, or our own estimate.
		const recordedPromptTokens = this._latestUsageByThread.get(threadId)?.promptTokens
		// Tool results that arrived since then are only in the estimate, so take the larger of the two.
		const estTokens = Math.max(recordedPromptTokens ?? 0, this._estimatePromptTokens(this._buildCompactedChatMessages(threadId, messages), modelSelection))
		if (estTokens < contextWindow * COMPACTION_TRIGGER_FRACTION) return

		const existing = this.state.allThreads[threadId]?.compaction
		const firstUserIdx = messages.findIndex(m => m.role === 'user')
		if (firstUserIdx < 0) return
		const startIdx = existing ? existing.throughMessageIdx : firstUserIdx + 1

		// Don't re-summarize until enough new messages have accrued since the last compaction.
		if (existing && messages.length - existing.summarizedMessageCount < COMPACTION_MIN_NEW_MESSAGES) return

		// Choose a boundary: keep the most recent messages (~target fraction of the window) verbatim,
		// snapped forward to the next user message so the kept tail never starts with an orphaned
		// tool_result. (Boundary math lives in a pure, unit-tested helper.)
		const targetTailChars = contextWindow * COMPACTION_TARGET_FRACTION * charsPerToken(modelSelection)
		const boundary = selectCompactionBoundary({
			messages: messages.map(m => ({ sendChars: this._messageSendChars(m), isUserBoundary: m.role === 'user', isAssistantBoundary: m.role === 'assistant' })),
			startIdx,
			targetTailChars,
			minRange: COMPACTION_MIN_NEW_MESSAGES,
		})
		if (boundary === null) return

		const transcript = this._transcriptForSummarization(messages.slice(startIdx, boundary))
		if (!transcript.trim()) return
		const isCancelled = () => !this._isLatestTurn(threadId, turnSequence)
		const summarize = () => this._askModelOnce({
			modelSelection,
			system: COMPACTION_SYSTEM_PROMPT,
			user: (existing ? `Previous summary:\n${existing.summaryText}\n\n` : '') + `Conversation transcript to fold into the summary:\n\n${transcript}`,
			loggingName: 'Chat - Compaction',
			timeoutMs: COMPACTION_TIMEOUT_MS,
			isCancelled,
		})
		// retry once: a transient LLM error shouldn't immediately drop us to lossy truncation
		const summary = await summarize() ?? (isCancelled() ? null : await summarize())
		if (isCancelled()) return
		if (!summary) {
			// Both attempts failed. Deterministic truncation still guarantees a fit, but it trims detail
			// rather than summarizing — surface it once (per thread) so the loss isn't silent.
			if (!this._compactionFallbackNotified.has(threadId)) {
				this._compactionFallbackNotified.add(threadId)
				this._notificationService.info('Orbit couldn\'t summarize earlier messages to fit the context window (model error). Falling back to trimming older detail — some context may be lost.')
			}
			return
		}
		// A summary succeeded — allow the notice to fire again if a future attempt fails.
		this._compactionFallbackNotified.delete(threadId)

		// Older versions persisted raw transcripts under the repository. Remove
		// that app-generated legacy artifact; the full conversation already lives
		// in the thread store and must not be duplicated as plaintext source data.
		await this._removeLegacyCompactionHistory(threadId)

		this._patchThread(threadId, { compaction: { summaryText: summary, throughMessageIdx: boundary, summarizedMessageCount: boundary } })
		// The recorded usage describes the prompt before it was compacted.
		this._latestUsageByThread.delete(threadId)
	}

	/** Names the chat after its first exchange. Never replaces a title, and runs beside whatever comes next. */
	private async _maybeGenerateTitle(threadId: string): Promise<void> {
		const thread = this.state.allThreads[threadId]
		const { modelSelection } = this._currentModelSelectionProps()
		if (!thread || thread.title || thread.sessionKind || !modelSelection) return
		if (!this._settingsService.state.globalSettings.autoGenerateChatTitles || this._titleRequestedForThread.has(threadId)) return
		const request = titleRequestOfMessages(thread.messages)
		if (!request) return
		this._titleRequestedForThread.add(threadId)
		const reply = await this._askModelOnce({ modelSelection, system: CHAT_TITLE_SYSTEM_PROMPT, user: request, loggingName: 'Chat - Title', timeoutMs: CHAT_TITLE_TIMEOUT_MS })
		const title = reply ? titleFromModelReply(reply) : undefined
		if (title && !this.state.allThreads[threadId]?.title) {
			this._patchThread(threadId, { title, isTitleGenerated: true })
		}
	}

	/** Remove the plaintext repository transcript created by older Orbit builds. */
	private async _removeLegacyCompactionHistory(threadId: string): Promise<void> {
		try {
			if (!isUUID(threadId)) return
			const folder = this._getFolderUrisForThread(threadId)[0]
			if (!folder) return
			const fileUri = URI.joinPath(folder, '.orbit', 'history', `thread-${threadId}.md`)
			await assertNoWorkspaceSymlinkTraversal(fileUri, [folder], uri => this._fileService.stat(uri))
			await this._fileService.del(fileUri).catch(() => { /* absent is fine */ })
		} catch { /* best-effort legacy cleanup */ }
	}

	/** Remove app-owned plaintext transcript/output artifacts from every folder
	 * the user has authorized in the IDE or Agents window. */
	private async _cleanupLegacyRepositoryHistory(): Promise<void> {
		const folders = new Map<string, URI>()
		for (const folder of this._workspaceContextService.getWorkspace().folders) {
			folders.set(folder.uri.toString(), folder.uri)
		}
		for (const workspace of Object.values(this._agentProjectWorkspaceService.getState().workspaces)) {
			for (const folder of workspace.folders) {
				try {
					const uri = URI.parse(folder.uri)
					folders.set(uri.toString(), uri)
				} catch { /* stale saved URI */ }
			}
		}
		await Promise.all([...folders.values()].map(async folder => {
			const historyDir = URI.joinPath(folder, '.orbit', 'history')
			try {
				await assertNoWorkspaceSymlinkTraversal(historyDir, [folder], uri => this._fileService.stat(uri))
				const stat = await this._fileService.resolve(historyDir)
				for (const child of stat.children ?? []) {
					if (/^(?:thread-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.md|shell-output-\d+\.log)$/i.test(child.name)) {
						await assertNoWorkspaceSymlinkTraversal(child.resource, [folder], uri => this._fileService.stat(uri))
						await this._fileService.del(child.resource).catch(() => { /* best-effort */ })
					}
				}
			} catch { /* history directory normally does not exist */ }
		}))
	}

	/** Changes fields of a thread without counting as activity in it (`lastModified` stays). */
	private _patchThread(threadId: string, patch: Partial<ThreadType>): void {
		const thread = this.state.allThreads[threadId]
		if (!thread) return
		this._setState({ allThreads: { ...this.state.allThreads, [threadId]: { ...thread, ...patch } } })
	}

	private _clearSubAgentConversationsForThread(threadId: string): void {
		for (const [toolId, tid] of this._subAgentConversationThreadByToolId) {
			if (tid === threadId) {
				this._subAgentConversations.delete(toolId);
				this._subAgentConversationThreadByToolId.delete(toolId);
			}
		}
	}

	private _pruneSubAgentConversationsForThread(threadId: string): void {
		const thread = this.state.allThreads[threadId];
		const validToolIds = new Set<string>();
		if (thread) {
			for (const msg of thread.messages) {
				if (msg.role === 'tool' && msg.name === 'task') {
					validToolIds.add(msg.id);
				}
			}
		}
		for (const [toolId, tid] of this._subAgentConversationThreadByToolId) {
			if (tid === threadId && !validToolIds.has(toolId)) {
				this._subAgentConversations.delete(toolId);
				this._subAgentConversationThreadByToolId.delete(toolId);
			}
		}
	}

	private _clearToolProgressOverlay(threadId: string, toolId?: string) {
		const overlay = this._toolProgressOverlayByThread[threadId]
		if (!overlay) return
		if (toolId) {
			delete overlay[toolId]
			if (Object.keys(overlay).length === 0) {
				delete this._toolProgressOverlayByThread[threadId]
			}
		} else {
			delete this._toolProgressOverlayByThread[threadId]
		}
	}

	private _preserveStreamExtras(
		threadId: string,
		state: ThreadStreamState[string],
	): ThreadStreamState[string] {
		if (!state) return state
		if (state.isRunning === undefined && state.error) {
			return state
		}
		const prev = this.streamState[threadId]
		const overlay = this._toolProgressOverlayByThread[threadId]
		const mergedProgress = {
			...prev?.toolProgressById,
			...overlay,
			...state.toolProgressById,
		}
		if (Object.keys(mergedProgress).length === 0) {
			return state
		}
		return { ...state, toolProgressById: mergedProgress }
	}

	private _setSubAgentToolProgress(threadId: string, toolId: string, activity: string) {
		if (!this._toolProgressOverlayByThread[threadId]) {
			this._toolProgressOverlayByThread[threadId] = {}
		}
		this._toolProgressOverlayByThread[threadId][toolId] = activity

		const prev = this.streamState[threadId]
		if (prev) {
			const toolProgressById = {
				...prev.toolProgressById,
				...this._toolProgressOverlayByThread[threadId],
			}
			this._setStreamState(threadId, { ...prev, toolProgressById })
		} else {
			// UI-only update — do not synthesize isRunning: 'idle'
			this._onDidChangeStreamState.fire({ threadId })
		}
	}

	private _scheduleLlmStreamState(threadId: string, state: Extract<ThreadStreamStateItem, { isRunning: 'LLM' }>) {
		this._pendingLlmStreamStateByThread.set(threadId, state)
		let scheduler = this._llmStreamThrottleByThread.get(threadId)
		if (!scheduler) {
			scheduler = new RunOnceScheduler(() => {
				const pending = this._pendingLlmStreamStateByThread.get(threadId)
				if (pending) {
					this._setStreamState(threadId, pending)
				}
			}, 32)
			this._llmStreamThrottleByThread.set(threadId, scheduler)
		}
		// Throttle, not debounce: re-arming on every chunk shows nothing until the provider pauses.
		if (!scheduler.isScheduled()) {
			scheduler.schedule()
		}
	}

	private _applyPendingLlmStreamStateIfAny(threadId: string) {
		const pending = this._pendingLlmStreamStateByThread.get(threadId)
		this._llmStreamThrottleByThread.get(threadId)?.cancel()
		this._pendingLlmStreamStateByThread.delete(threadId)
		if (!pending) {
			return
		}
		if (this.streamState[threadId]?.isRunning === 'LLM') {
			this.streamState[threadId] = this._preserveStreamExtras(threadId, pending)
			this._onDidChangeStreamState.fire({ threadId })
		}
	}

	private _clearLlmStreamThrottle(threadId: string) {
		this._pendingLlmStreamStateByThread.delete(threadId)
		this._llmStreamThrottleByThread.deleteAndDispose(threadId)
	}

	override dispose(): void {
		this._flushStoreAllThreads()
		super.dispose()
	}


	// this should be the only place this.state = ... appears besides constructor and resetState
	private _setState(state: Partial<ThreadsState>, doNotRefreshMountInfo?: boolean) {
		const prev = this.state
		const next = { ...prev, ...state }
		this.state = { ...next, openTabIds: this._openTabsAfter(prev, next) }

		if (this.state.openTabIds !== prev.openTabIds || this.state.currentThreadId !== prev.currentThreadId) {
			this._storageService.store(OPEN_CHAT_TABS_STORAGE_KEY, JSON.stringify({ ids: this.state.openTabIds, activeId: this.state.currentThreadId }), StorageScope.WORKSPACE, StorageTarget.MACHINE)
		}
		if (this.state.allThreads !== prev.allThreads) {
			this._scheduleStoreAllThreads()
		}

		this._onDidChangeCurrentThread.fire()

		// A restored chat can still wait for an approval. Show it as waiting once it is opened.
		for (const threadId of [this.state.currentThreadId, this.state.agentWindowThreadId]) {
			const streamState = threadId ? this.streamState[threadId] : undefined
			if (!threadId || streamState?.isRunning !== undefined || streamState?.error) {
				continue
			}
			const pending = firstPendingToolRequest(this.state.allThreads[threadId]?.messages ?? [])
			if (pending) {
				this._setStreamState(threadId, { isRunning: 'awaiting_user', pendingToolRequestId: pending.id })
			}
		}

		// Refresh mount handshake only when this update switches the selected thread.
		// Falling back to newState.* would clear Agents-window (and sidebar) mount
		// info on routine allThreads persists — remote user turns, materialization, etc.
		if (doNotRefreshMountInfo) return

		const switchedThreadId = state.agentWindowThreadId ?? state.currentThreadId
		if (switchedThreadId) {
			this._ensureMountInfoForThread(switchedThreadId)
		}
	}

	private _openTabsAfter(prev: ThreadsState, next: ThreadsState): readonly string[] {
		if (next.currentThreadId === prev.currentThreadId && next.allThreads === prev.allThreads) {
			return next.openTabIds
		}
		const left = next.allThreads[prev.currentThreadId]
		// Leaving a chat nobody wrote in: its tab becomes the one of the chat being opened.
		const replaceId = left && left.id !== next.currentThreadId && !isWorthStoring(left) ? left.id : undefined
		const tabs = keepTabs(next.openTabIds, id => !!next.allThreads[id])
		return next.currentThreadId ? openTab(tabs, next.currentThreadId, replaceId) : tabs
	}

	private _ensureMountInfoForThread(threadId: string): void {
		if (!this.state.allThreads[threadId]) {
			return
		}

		let whenMountedResolver: (w: WhenMounted) => void
		const whenMountedPromise = new Promise<WhenMounted>((res) => whenMountedResolver = res)

		this._setThreadState(threadId, {
			mountedInfo: {
				whenMounted: whenMountedPromise,
				mountedIsResolvedRef: { current: false },
				_whenMountedResolver: (w: WhenMounted) => {
					whenMountedResolver(w)
					const mountInfo = this.state.allThreads[threadId]?.state.mountedInfo
					if (mountInfo) mountInfo.mountedIsResolvedRef.current = true
				},
			}
		}, true) // do not trigger an update
	}


	private _setStreamState(threadId: string, state: ThreadStreamState[string]) {
		if (!state || state.isRunning !== 'LLM') {
			if (this.streamState[threadId]?.isRunning === 'LLM') {
				this._applyPendingLlmStreamStateIfAny(threadId)
			} else {
				this._clearLlmStreamThrottle(threadId)
			}
		}
		if (!state) {
			this._clearToolProgressOverlay(threadId)
			this.streamState[threadId] = undefined
			this._onDidChangeStreamState.fire({ threadId })
			this._flushStoreIfNoThreadRunning()
			return
		}
		if (state.isRunning === undefined && state.error) {
			this._clearToolProgressOverlay(threadId)
		}
		this.streamState[threadId] = this._preserveStreamExtras(threadId, state)
		this._onDidChangeStreamState.fire({ threadId })
		if (state.isRunning === undefined) {
			this._flushStoreIfNoThreadRunning()
		}
	}

	private _flushStoreIfNoThreadRunning() {
		if (!this._isAnyThreadRunning()) {
			this._flushStoreAllThreads()
		}
	}

	private _nextTurnSequence(threadId: string): number {
		const next = (this._turnSequenceOfThread[threadId] ?? 0) + 1
		this._turnSequenceOfThread[threadId] = next
		return next
	}

	private _isLatestTurn(threadId: string, turnSequence: number): boolean {
		return (this._turnSequenceOfThread[threadId] ?? 0) === turnSequence
	}

	private _registerPendingBackgroundTask(threadId: string, toolId: string, description: string): void {
		if (!this._pendingBackgroundTasks.has(threadId)) {
			this._pendingBackgroundTasks.set(threadId, new Map());
		}
		this._pendingBackgroundTasks.get(threadId)!.set(toolId, description);
	}

	private _forgetPendingBackgroundTask(threadId: string, toolId: string): void {
		const pending = this._pendingBackgroundTasks.get(threadId);
		if (!pending) return;
		pending.delete(toolId);
		if (pending.size === 0) {
			this._pendingBackgroundTasks.delete(threadId);
		}
	}

	private _pushCompletedBackgroundResult(threadId: string, result: { toolId: string; description: string; result: BuiltinToolResultType['task'] }): void {
		if (!this._completedBackgroundResults.has(threadId)) {
			this._completedBackgroundResults.set(threadId, []);
		}
		const completed = this._completedBackgroundResults.get(threadId)!;
		const existingIdx = completed.findIndex(item => item.toolId === result.toolId);
		if (existingIdx >= 0) {
			completed[existingIdx] = result;
		} else {
			completed.push(result);
		}
	}

	private _resumeParentAfterBackgroundCompletion(threadId: string): void {
		// Phase 1.10 (C10) fix: only resume when nothing else is in flight. The guards below
		// (no pending tasks, not already streaming, thread still exists) prevent double-resumption;
		// the fresh turnSequence taken just before dispatch (via _nextTurnSequence) then makes any
		// concurrently-started newer turn win the StaleTurnError race inside _runChatAgent.
		const completedResults = this._completedBackgroundResults.get(threadId);
		if (!completedResults || completedResults.length === 0) return;
		if (this._pendingBackgroundTasks.get(threadId)?.size) return;
		if (this.streamState[threadId]?.isRunning) return;
		if (!this.state.allThreads[threadId]) {
			this._completedBackgroundResults.delete(threadId);
			return;
		}

		this._completedBackgroundResults.delete(threadId);
		const resultSummaries = completedResults.map(r => {
			const status = r.result.status === 'completed' ? 'completed' : r.result.status;
			return `**${r.description}** (${r.result.agentType}, ${status}, ${r.result.toolUseCount} tools):\n${r.result.output}`;
		}).join('\n\n---\n\n');

		const anyFailed = completedResults.some(r => r.result.status === 'failed' || r.result.status === 'cancelled');
		const notificationMessage = completedResults.length === 1
			? `${anyFailed ? 'Background agent finished with issues' : 'Background agent completed'}.\n\n${resultSummaries}`
			: `${anyFailed ? `All ${completedResults.length} background agents finished; at least one had issues` : `All ${completedResults.length} background agents completed`}.\n\n${resultSummaries}`;

		const userHistoryElt: ChatMessage = {
			role: 'user',
			content: notificationMessage,
			displayContent: completedResults.length === 1
				? `${anyFailed ? 'Background agent issue' : 'Background agent done'}: ${completedResults[0].description}`
				: `${anyFailed ? 'Background agents finished with issues' : `All ${completedResults.length} background agents done`}`,
			selections: [],
			state: { stagingSelections: [], isBeingEdited: false },
		};
		this._addMessageToThread(threadId, userHistoryElt);
		this._startAgentRun(threadId);
	}

	/** Hands shell output the agent asked to be told about to its chat, once that chat is idle. */
	private _deliverShellNotifications(threadId: string): void {
		const pending = this._pendingShellNotifications.get(threadId);
		if (!pending?.length || this.streamState[threadId]?.isRunning || !this.state.allThreads[threadId]) return;
		this._pendingShellNotifications.delete(threadId);
		this._addMessagesToThreadBatch(threadId, pending);
		this._startAgentRun(threadId);
	}


	// ---------- streaming ----------



	private _currentModelSelectionProps = () => {
		// these settings should not change throughout the loop (eg anthropic breaks if you change its thinking mode and it's using tools)
		const featureName: FeatureName = 'Chat'
		const modelSelection = this._settingsService.state.modelSelectionOfFeature[featureName]
		const modelSelectionOptions = modelSelection ? this._settingsService.state.optionsOfModelSelection[featureName][modelSelection.providerName]?.[modelSelection.modelName] : undefined
		return { modelSelection, modelSelectionOptions }
	}



	private _swapOutLatestStreamingToolWithResult = (threadId: string, tool: ChatMessage & { role: 'tool' }) => {
		const messages = this.state.allThreads[threadId]?.messages
		if (!messages) return false

		// Search backwards for a tool with matching ID (supports parallel execution). Match strictly
		// by id — a parallel batch may interleave image user-messages between sibling tool results,
		// so skip over non-tool messages within the batch rather than stopping at the first one. The
		// assistant message that opened the batch bounds the search.
		for (let i = messages.length - 1; i >= 0; i--) {
			const msg = messages[i]
			if (msg.role === 'tool' && msg.id === tool.id && msg.type !== 'invalid_params') {
				this._editMessageInThread(threadId, i, tool)
				return true
			}
			if (msg.role === 'assistant') break
		}
		return false
	}
	private _updateLatestTool = (threadId: string, tool: ChatMessage & { role: 'tool' }) => {
		const swapped = this._swapOutLatestStreamingToolWithResult(threadId, tool)
		if (swapped) return
		this._addMessageToThread(threadId, tool)
	}

	private _findPendingToolRequest(thread: ThreadType | undefined, toolId?: string): ToolRequestMessage | undefined {
		if (!toolId) return firstPendingToolRequest(thread?.messages ?? [])
		const requests = thread?.messages.filter((m): m is ToolRequestMessage => m.role === 'tool' && m.type === 'tool_request' && m.id === toolId)
		return requests?.[requests.length - 1]
	}

	/** Requests are answered one at a time, and only while the thread waits for one: a running batch owns its tools. */
	private _answerableToolRequest(threadId: string, toolId?: string): ToolRequestMessage | undefined {
		const isRunning = this.streamState[threadId]?.isRunning
		if (isRunning !== undefined && isRunning !== 'awaiting_user') return undefined
		return this._findPendingToolRequest(this.state.allThreads[threadId], toolId)
	}

	approveLatestToolRequest(threadId: string, toolId?: string) {
		const request = this._answerableToolRequest(threadId, toolId)
		// AskQuestion must be completed via submitAskQuestionAnswer / skipAskQuestion, not approval
		if (!request || request.name === 'AskQuestion') return
		this._startAgentRun(threadId, { callThisToolFirst: request })
	}

	rejectLatestToolRequest(threadId: string, toolId?: string) {
		const request = this._answerableToolRequest(threadId, toolId)
		if (!request) return
		this._updateLatestTool(threadId, { ...request, type: 'rejected', content: TOOL_REJECTED_TEXT, result: null })
		// the same response can have asked for more than one approval
		const next = firstPendingToolRequest(this.state.allThreads[threadId]?.messages ?? [])
		this._setStreamState(threadId, next ? { isRunning: 'awaiting_user', pendingToolRequestId: next.id } : undefined)
	}

	submitAskQuestionAnswer(threadId: string, toolId: string, answers: AskQuestionUserAnswer[]) {
		this._finishAskQuestion(threadId, toolId, answers)
	}

	skipAskQuestion(threadId: string, toolId: string, opts?: { resumeAgent?: boolean }) {
		this._finishAskQuestion(threadId, toolId, undefined, opts)
	}

	/** `answers` is undefined when the user skipped the form. */
	private _finishAskQuestion(threadId: string, toolId: string, answers: AskQuestionUserAnswer[] | undefined, opts?: { resumeAgent?: boolean }) {
		const request = this._answerableToolRequest(threadId, toolId)
		if (request?.name !== 'AskQuestion') return
		const params = request.params as BuiltinToolCallParams['AskQuestion']
		const wasSkipped = answers === undefined
		const normalized = (answers ? params.questions : []).map(q => normalizeAnswer(q, answers?.find(a => a.questionId === q.id)))
		const result: BuiltinToolResultType['AskQuestion'] = { answers: normalized, wasSkipped }
		this._updateLatestTool(threadId, {
			...request,
			name: 'AskQuestion',
			type: 'success',
			params,
			result,
			content: formatAnswersForLLM(params.title, params.questions, normalized, wasSkipped),
		})
		if (opts?.resumeAgent === false) {
			this._setStreamState(threadId, undefined)
			return
		}
		this._startAgentRun(threadId)
	}

	private _computeMCPServerOfToolName = (threadId: string, toolName: string) => {
		return this._mcpService.getMCPTools(this.state.allThreads[threadId]?.agentWorkspaceId)?.find(t => t.name === toolName)?.mcpServerName
	}

	async abortRunning(threadId: string) {
		if (!this.state.allThreads[threadId]) return
		// Stop ends the run but must not throw away what the user typed: the queue waits for Resume.
		this._pauseQueue(threadId)
		this._stopTurn(threadId)
	}

	/**
	 * Ends the current turn at once and leaves the transcript complete: streamed text is kept and every
	 * unfinished tool gets a final state. Whatever the turn still has in flight is interrupted, and can
	 * no longer write to the thread because its turn number is out of date. Safe to call when idle.
	 */
	private _stopTurn(threadId: string): void {
		this._nextTurnSequence(threadId)
		const interrupts = [...this._toolInterruptsByThread.get(threadId) ?? []]
		this._toolInterruptsByThread.delete(threadId)

		// A child that outlives a stopped parent can still mutate files or wake the parent loop when it
		// completes. Cancel both foreground and background descendants as part of the same stop action.
		this._pendingBackgroundTasks.delete(threadId)
		this._completedBackgroundResults.delete(threadId)
		this._pendingShellNotifications.delete(threadId)
		this._subAgentService.cancelForegroundRunsForThread(threadId)
		this._subAgentService.cancelBackgroundRunsForThread(threadId)

		this._applyPendingLlmStreamStateIfAny(threadId)
		const stream = this.streamState[threadId]
		if (stream?.isRunning === 'LLM') {
			this._addMessagesToThreadBatch(threadId, messagesOfPartialResponse(stream.llmInfo, name => this._computeMCPServerOfToolName(threadId, name)))
		}
		if (stream?.interrupt && stream.interrupt !== 'not_needed') {
			interrupts.push(stream.interrupt)
		}
		this._settleUnfinishedTools(threadId)
		this._setStreamState(threadId, undefined)

		for (const interrupt of new Set(interrupts)) {
			interrupt.then(fn => fn()).catch(e => console.error('[chatThreadService] interrupt failed:', getErrorMessage(e)))
		}
	}

	private _settleUnfinishedTools(threadId: string): void {
		const thread = this.state.allThreads[threadId]
		if (!thread) return
		const messages = settleUnfinishedTools(thread.messages)
		if (messages === thread.messages) return
		this._setState({ allThreads: { ...this.state.allThreads, [threadId]: { ...thread, messages, lastModified: new Date().toISOString() } } })
	}

	cancelTaskTool(threadId: string, toolId: string): void {
		if (this._subAgentService.cancelBackgroundRun(toolId) || this._subAgentService.cancelForegroundRun(toolId)) {
			this._clearToolProgressOverlay(threadId, toolId);
		}
	}

	releaseRunningShellToBackground(threadId: string): void {
		const state = this.streamState[threadId];
		if (state?.isRunning !== 'tool') return;

		const { toolName, toolParams } = state.toolInfo;
		if (toolName !== 'Shell' && toolName !== 'AwaitShell') return;

		const shellId = toolName === 'Shell'
			? (toolParams as BuiltinToolCallParams['Shell']).shellId
			: (toolParams as BuiltinToolCallParams['AwaitShell']).shellId;

		this._terminalToolService.releaseShellWait(shellId ?? null);
		if (shellId) {
			void this._terminalToolService.focusShell(shellId);
		}
	}


	// ---------- tools ----------

	/** Validates a call. When its params are wrong, records that in the transcript and returns undefined. */
	private _prepareToolCall(threadId: string, call: RawToolCallObj): PreparedToolCall | undefined {
		const mcpTool = this._mcpService.getMCPTools(this.state.allThreads[threadId]?.agentWorkspaceId)?.find(t => t.name === call.name)
		const builtinToolName = mcpTool ? undefined : resolveBuiltinToolName(call.name) ?? resolveBuiltinToolNameLoose(call.name)
		const base = { id: call.id, rawParams: call.rawParams, name: builtinToolName ?? call.name, builtinToolName, mcpServerName: mcpTool?.mcpServerName }
		try {
			const malformedArgs = malformedToolArgsMessage(call.rawParams)
			if (malformedArgs) throw new Error(malformedArgs)
			if (!builtinToolName) return { ...base, params: call.rawParams }
			// Relative paths are resolved in this thread's workspace.
			this._toolsService.currentToolThreadId = threadId
			try {
				return { ...base, params: this._toolsService.validateParams[builtinToolName](call.rawParams) }
			} finally {
				this._toolsService.currentToolThreadId = null
			}
		} catch (error) {
			this._updateLatestTool(threadId, { role: 'tool', type: 'invalid_params', rawParams: call.rawParams, result: null, name: base.name, content: getErrorMessage(error), id: call.id, mcpServerName: undefined })
			return undefined
		}
	}

	/** Why the user has to answer before this call may run, as shown on its card. Undefined when it may run now. */
	private _whyUserMustAnswer(threadId: string, { builtinToolName, name, mcpServerName, params }: PreparedToolCall): string | undefined {
		if (builtinToolName === 'AskQuestion') return '(Awaiting user answer...)'

		// Any path tool (incl. Read/Grep/Glob, which have no approval type) that targets a location outside
		// the workspace or a credential-like path needs explicit approval, even if auto-approve is on.
		// Prevents silent exfiltration of secrets (e.g. ~/.ssh/id_rsa) to the model.
		const pathReason = builtinToolName && getPathAccessApprovalReason(builtinToolName, params, uri => this._isUriInsideThreadWorkspace(threadId, uri))
		if (pathReason) return `(Awaiting user permission: ${pathReason})`

		const askPermission = '(Awaiting user permission...)'
		if (!builtinToolName && mcpServerName === 'orbit-ide-browser') {
			// Dedicated browser interactions are gated by the Browser Automation switch. Raw CDP
			// always needs a per-call approval, even when MCP auto-approval is enabled.
			return name === 'browser_cdp' ? askPermission : undefined
		}
		const approvalType = builtinToolName ? approvalTypeOfBuiltinToolName[builtinToolName] : 'MCP tools'
		if (!approvalType) return undefined
		const isForced = builtinToolName === 'Shell' && (params as BuiltinToolCallParams['Shell']).requestSmartModeApproval === true
		const { autoApprove, webFetchAllowedHosts } = this._settingsService.state.globalSettings
		const isAllowed = autoApprove[approvalType] || (builtinToolName === 'WebFetch' && isWebFetchHostAllowed((params as BuiltinToolCallParams['WebFetch']).url, webFetchAllowedHosts))
		return isForced || !isAllowed ? askPermission : undefined
	}

	private _addToolRequest(threadId: string, call: PreparedToolCall, content: string): void {
		this._updateLatestTool(threadId, { role: 'tool', type: 'tool_request', content, result: null, name: call.name, params: call.params, id: call.id, rawParams: call.rawParams, mcpServerName: call.mcpServerName })
	}

	/** Runs one call, or leaves a request for the user in the transcript. Returns images to show the model. */
	private async _runToolCall(threadId: string, turnSequence: number, rawCall: RawToolCallObj): Promise<ChatMessage[]> {
		if (!this._isLatestTurn(threadId, turnSequence)) return []
		const call = this._prepareToolCall(threadId, rawCall)
		if (!call) return []
		const question = this._whyUserMustAnswer(threadId, call)
		if (question) {
			this._addToolRequest(threadId, call, question)
			return []
		}
		return this._executeToolCall(threadId, turnSequence, call)
	}

	/** Runs a call that needs no answer (any more) and writes its result, unless its turn ended meanwhile. */
	private async _executeToolCall(threadId: string, turnSequence: number, call: PreparedToolCall): Promise<ChatMessage[]> {
		const { id, name, builtinToolName, params, rawParams, mcpServerName } = call
		const isCurrent = () => this._isLatestTurn(threadId, turnSequence)
		const messageBase = { role: 'tool', name, params, id, rawParams, mcpServerName } as const
		const fail = (errorMessage: string) => {
			if (isCurrent()) this._updateLatestTool(threadId, { ...messageBase, type: 'tool_error', result: errorMessage, content: errorMessage })
			return []
		}

		let setInterrupt: (interrupt: () => void) => void = () => { }
		const interrupt = new Promise<() => void>(res => { setInterrupt = res })
		const interrupts = this._toolInterruptsByThread.get(threadId) ?? new Set()
		this._toolInterruptsByThread.set(threadId, interrupts.add(interrupt))
		const isBackgroundTask = builtinToolName === 'task' && (params as BuiltinToolCallParams['task']).run_in_background === true

		let result: ToolResult<ToolName>
		try {
			this._updateLatestTool(threadId, { ...messageBase, type: 'running_now', content: '(value not received yet...)', result: null })
			this._setStreamState(threadId, { isRunning: 'tool', interrupt, toolInfo: { toolName: name, toolParams: params, id, content: 'interrupted...', rawParams, mcpServerName } })

			if (builtinToolName === 'StrReplace' || builtinToolName === 'Write' || builtinToolName === 'Delete') {
				await this.snapshotFileBeforeEdit(threadId, (params as BuiltinToolCallParams['StrReplace' | 'Write' | 'Delete']).path)
				if (!isCurrent()) return []
			}
			if (isBackgroundTask) {
				this._registerPendingBackgroundTask(threadId, id, (params as BuiltinToolCallParams['task']).description);
			}
			result = builtinToolName
				? await this._callBuiltinTool(threadId, id, builtinToolName, params, setInterrupt)
				: await this._callMCPTool(threadId, name, mcpServerName, params, setInterrupt)
		}
		catch (error) {
			if (isBackgroundTask) this._forgetPendingBackgroundTask(threadId, id);
			return fail(getErrorMessage(error))
		}
		finally {
			setInterrupt(() => { })
			interrupts.delete(interrupt)
			// Background tasks clear their label when the sub-agent ends (see onBackgroundComplete)
			if (builtinToolName === 'task' && !isBackgroundTask) this._clearToolProgressOverlay(threadId, id);
		}
		// Stopped or superseded while the tool ran. The transcript already has its final state.
		if (!isCurrent()) return []
		if (isBackgroundTask && (result as BuiltinToolResultType['task']).status !== 'background_launched') {
			this._forgetPendingBackgroundTask(threadId, id);
		}

		let content: string
		try {
			content = builtinToolName
				? this._toolsService.stringOfResult[builtinToolName](params as any, result as any)
				: this._mcpService.stringifyResult(result as RawMCPToolCall)
		} catch (error) {
			return fail(`Tool call succeeded, but there was an error stringifying the output.\n${getErrorMessage(error)}`)
		}
		this._updateLatestTool(threadId, { ...messageBase, type: 'success', result, content })

		if (builtinToolName === 'TodoWrite') {
			const thread = this.state.allThreads[threadId];
			if (thread) {
				const { todos, merge } = params as BuiltinToolCallParams['TodoWrite'];
				this._setState({ allThreads: { ...this.state.allThreads, [threadId]: { ...thread, todoList: applyTodoWrite(thread.todoList ?? [], todos, merge) } } });
				this._onDidChangeThreadTodoList.fire({ threadId });
			}
		}
		return this._imagesOfToolResult(call, result)
	}

	private async _callBuiltinTool(threadId: string, toolId: string, toolName: BuiltinToolName, params: ToolCallParams<ToolName>, setInterrupt: (interrupt: () => void) => void): Promise<ToolResult<ToolName>> {
		const tools = this._toolsService
		// Tie workspace-folder resolution (Glob/Grep/CodebaseSearch/Shell cwd) and shells
		// to THIS executing thread, not whichever thread the user is viewing.
		if (toolName === 'Shell' || toolName === 'AwaitShell') tools.currentShellThreadId = threadId;
		tools.currentToolThreadId = threadId;
		const paramsForCall = toolName === 'task' ? { ...(params as BuiltinToolCallParams['task']), internalToolId: toolId, internalThreadId: threadId } : params
		let dispatched: Awaited<ReturnType<IToolsService['callTool'][BuiltinToolName]>>
		try {
			dispatched = await tools.callTool[toolName](paramsForCall as any)
		} finally {
			// another chat may have started a tool meanwhile
			if (tools.currentShellThreadId === threadId) tools.currentShellThreadId = null;
			if (tools.currentToolThreadId === threadId) tools.currentToolThreadId = null;
		}
		setInterrupt(() => dispatched.interruptTool?.())
		return await dispatched.result as ToolResult<ToolName>
	}

	private async _callMCPTool(threadId: string, toolName: string, mcpServerName: string | undefined, params: ToolCallParams<ToolName>, setInterrupt: (interrupt: () => void) => void): Promise<ToolResult<ToolName>> {
		// A stop and the timeout both cancel the token, which the MCP channel turns into an
		// AbortSignal so the in-flight call is actually aborted.
		const cts = new CancellationTokenSource()
		setInterrupt(() => cts.cancel())
		const timeoutMs = this._settingsService.state.globalSettings.mcpToolTimeoutMs ?? 60_000
		try {
			const call = this._mcpService.callMCPTool({ serverName: mcpServerName ?? 'unknown_mcp_server', toolName, params }, cts.token, this.state.allThreads[threadId]?.agentWorkspaceId)
			return (await withTimeout(call, timeoutMs, toolName)).result
		} finally {
			cts.dispose(true)
		}
	}

	/**
	 * Vision models get image bytes as a user message. The caller appends them after the whole batch, so
	 * that they never sit between the results of sibling tools.
	 */
	private _imagesOfToolResult({ name, builtinToolName, params }: PreparedToolCall, result: ToolResult<ToolName>): ChatMessage[] {
		const imageMessage = (label: string, dataUri: string, content = ''): ChatMessage => ({ role: 'user', content, displayContent: `(Image: ${label})`, selections: [], images: [dataUri], state: { stagingSelections: [], isBeingEdited: false } })
		if (builtinToolName === 'Read') {
			const read = result as BuiltinToolResultType['Read']
			return read.kind === 'image' ? [imageMessage((params as BuiltinToolCallParams['Read']).uri.fsPath, `data:${read.mime};base64,${read.base64}`)] : []
		}
		const mcp = result as RawMCPToolCall
		if (!builtinToolName && mcp?.event === 'image' && mcp.image?.data) {
			return [imageMessage(name, `data:${mcp.image.mimeType || 'image/png'};base64,${mcp.image.data}`, mcp.text?.trim() ? mcp.text : '')]
		}
		return []
	}

	/** Runs all calls of one model response. Calls that wait for the user stay in the transcript as requests. */
	private async _runToolBatch(threadId: string, turnSequence: number, toolCalls: RawToolCallObj[], mcpTools: InternalToolInfo[] | undefined): Promise<void> {
		const { parallel, sequential, unknown, hidden } = classifyToolCalls(toolCalls, mcpTools)

		const errorOf = (call: RawToolCallObj, message: string): ChatMessage => ({ role: 'tool', type: 'tool_error', name: call.name, params: {}, result: message, content: message, id: call.id, rawParams: call.rawParams, mcpServerName: undefined })
		this._addMessagesToThreadBatch(threadId, [
			...unknown.map(call => errorOf(call, `Tool '${call.name}' is not available. Available tools include built-in tools (${llmVisibleBuiltinToolNames.join(', ')})${mcpTools?.length ? ' and configured MCP tools' : ''}.`)),
			...hidden.map(call => errorOf(call, HIDDEN_TOOL_REPLACEMENT_MESSAGE(call.name))),
			// placeholders give instant feedback, and are swapped for the results
			...parallel.map((call): ChatMessage => ({ role: 'tool', type: 'running_now', name: call.name, params: {}, content: '(Loading...)', result: null, id: call.id, rawParams: call.rawParams, mcpServerName: this._computeMCPServerOfToolName(threadId, call.name) })),
		])

		const images = (await mapWithConcurrency(parallel, MAX_PARALLEL_TOOL_CALLS, call => this._runToolCall(threadId, turnSequence, call))).flat()

		for (const call of sequential) {
			if (!this._isLatestTurn(threadId, turnSequence)) return
			if (!firstPendingToolRequest(this.state.allThreads[threadId]?.messages ?? [])) {
				images.push(...await this._runToolCall(threadId, turnSequence, call))
				continue
			}
			// An earlier call waits for the user. This one keeps its place in line (see _runPendingToolCalls).
			const prepared = this._prepareToolCall(threadId, call)
			if (prepared) this._addToolRequest(threadId, prepared, this._whyUserMustAnswer(threadId, prepared) ?? '(Waiting for the previous tool...)')
		}
		if (this._isLatestTurn(threadId, turnSequence)) this._addMessagesToThreadBatch(threadId, images)
	}

	/** Runs requests of the current batch that need no answer. Returns the first one that does. */
	private async _runPendingToolCalls(threadId: string, turnSequence: number, approved: ToolRequestMessage | undefined): Promise<ToolRequestMessage | undefined> {
		let next = approved
		while (this._isLatestTurn(threadId, turnSequence)) {
			next ??= firstPendingToolRequest(this.state.allThreads[threadId]?.messages ?? [])
			if (!next) return undefined
			const builtinToolName = next.mcpServerName ? undefined : resolveBuiltinToolName(next.name)
			const call: PreparedToolCall = { id: next.id, name: next.name, builtinToolName, mcpServerName: next.mcpServerName, params: next.params, rawParams: next.rawParams }
			if (next !== approved) {
				const question = this._whyUserMustAnswer(threadId, call)
				if (question) {
					if (question !== next.content) this._addToolRequest(threadId, call, question)
					return next
				}
			}
			const images = await this._executeToolCall(threadId, turnSequence, call)
			if (this._isLatestTurn(threadId, turnSequence)) this._addMessagesToThreadBatch(threadId, images)
			next = undefined
		}
		return undefined
	}


	// ---------- the agent loop ----------

	/**
	 * Starts a run and sees it through to a settled state, whatever happens inside it. A thread has at most
	 * one live run: starting one takes the turn away from any other.
	 */
	private _startAgentRun(threadId: string, opts?: { callThisToolFirst?: ToolRequestMessage; turnSequence?: number }): void {
		const turnSequence = opts?.turnSequence ?? this._nextTurnSequence(threadId)
		const run = this._runChatAgent(threadId, turnSequence, opts?.callThisToolFirst)
			.catch((e): AgentRunOutcome => {
				console.error('[chatThreadService] agent run failed:', getErrorMessage(e))
				if (!this._isLatestTurn(threadId, turnSequence)) return 'stopped'
				this._endWithError(threadId, { message: e instanceof Error && e.message ? e.message : getErrorMessage(e), fullError: e instanceof Error ? e : null })
				return 'error'
			})
			.then(outcome => {
				if (this._isLatestTurn(threadId, turnSequence)) this._onAgentRunEnded(threadId, outcome)
			})
		this._trackAgentRun(threadId, run)
	}

	private _endWithError(threadId: string, error: { message: string; fullError: Error | null }): void {
		this._settleUnfinishedTools(threadId)
		this._setStreamState(threadId, { isRunning: undefined, error })
		this._pauseQueue(threadId) // keep any queued messages; don't drain into a broken turn
	}

	private _onAgentRunEnded(threadId: string, outcome: AgentRunOutcome): void {
		if (outcome === 'stopped') return
		void this._maybeGenerateTitle(threadId)
		if (outcome === 'completed') {
			// Each of these can start the next run. The turn isn't really "done" then.
			this._deliverShellNotifications(threadId)
			this._resumeParentAfterBackgroundCompletion(threadId)
			if (this.streamState[threadId]?.isRunning || this._drainNextQueuedUserMessage(threadId)) return
			void this._playAgentCompletionSound()
		}
		this._notifyRunEnded(threadId, outcome)
	}

	private async _runChatAgent(threadId: string, turnSequence: number, callThisToolFirst: ToolRequestMessage | undefined): Promise<AgentRunOutcome> {
		// After every await: a run that lost its turn returns without touching the thread. Whoever took
		// the turn has already settled the transcript and the stream state.
		const isCurrent = () => this._isLatestTurn(threadId, turnSequence)
		// These settings should not change throughout the loop (eg anthropic breaks if you change its thinking mode and it's using tools)
		const { modelSelection, modelSelectionOptions } = this._currentModelSelectionProps()
		const { chatMode } = this._settingsService.state.globalSettings
		const agentWorkspaceId = this.state.allThreads[threadId]?.agentWorkspaceId
		let nMessagesSent = 0
		const end = (outcome: AgentRunOutcome) => {
			this._metricsService.capture(outcome === 'stopped' ? 'Agent Loop Done (Aborted)' : 'Agent Loop Done', { nMessagesSent, chatMode })
			return outcome
		}

		this._setStreamState(threadId, { isRunning: 'idle', interrupt: 'not_needed' })
		let approved = callThisToolFirst
		while (true) {
			const pending = await this._runPendingToolCalls(threadId, turnSequence, approved)
			approved = undefined
			if (!isCurrent()) return end('stopped')
			if (pending) {
				this._setStreamState(threadId, { isRunning: 'awaiting_user', pendingToolRequestId: pending.id })
				return end('awaiting_user')
			}
			if (nMessagesSent >= MAX_AGENT_LOOP_ITERATIONS) {
				this._addMessageToThread(threadId, { role: 'assistant', displayContent: `Reached the maximum number of tool-use iterations (${MAX_AGENT_LOOP_ITERATIONS}). Send a message to continue.`, reasoning: '', anthropicReasoning: null })
				break
			}
			nMessagesSent += 1

			// If the prompt is nearing the context window, summarize older turns first, then send
			// [task + summary + recent turns] instead of the full transcript.
			await this._maybeCompactThread(threadId, turnSequence, modelSelection)
			if (!isCurrent()) return end('stopped')
			const { messages, separateSystemMessage } = await this._convertToLLMMessagesService.prepareLLMChatMessages({
				chatMessages: this._buildCompactedChatMessages(threadId, this.state.allThreads[threadId]?.messages ?? []),
				modelSelection,
				chatMode,
				toolPolicy: undefined,
				workspaceFolderPaths: this._getFolderUrisForThread(threadId).map(u => u.fsPath),
				threadId,
				agentWorkspaceId,
			})
			if (!isCurrent()) return end('stopped')

			const mcpTools = this._mcpService.getMCPTools(agentWorkspaceId)
			const mcpToolNames = new Set<string>((mcpTools ?? []).map(tool => tool.name))
			const requestLLM = () => new Promise<LLMResponse>(resolve => {
				const cancelToken = this._llmMessageService.sendLLMMessage({
					messagesType: 'chatMessages',
					chatMode,
					messages,
					modelSelection,
					modelSelectionOptions,
					overridesOfModel: this._settingsService.state.overridesOfModel,
					toolPolicy: undefined,
					mcpToolsOverride: mcpTools,
					logging: { loggingName: `Chat - ${chatMode}`, loggingExtras: { threadId, nMessagesSent, chatMode } },
					separateSystemMessage: separateSystemMessage || undefined,
					onText: ({ fullText, fullReasoning, toolCall, toolCalls }) => {
						if (!isCurrent()) return
						this._scheduleLlmStreamState(threadId, {
							isRunning: 'LLM',
							llmInfo: { displayContentSoFar: fullText, reasoningSoFar: fullReasoning, toolCallSoFar: toolCall ? normalizeRawToolCallName(toolCall, mcpToolNames) : null, toolCallsSoFar: normalizeRawToolCalls(toolCalls, mcpToolNames) },
							interrupt,
						})
					},
					onFinalMessage: response => resolve({ type: 'done', response }),
					onError: error => resolve({ type: 'error', error }),
					onAbort: () => resolve({ type: 'aborted' }),
				})
				const interrupt = Promise.resolve(() => { if (cancelToken) this._llmMessageService.abort(cancelToken) })
				if (cancelToken) {
					this._setStreamState(threadId, { isRunning: 'LLM', llmInfo: { displayContentSoFar: '', reasoningSoFar: '', toolCallSoFar: null, toolCallsSoFar: null }, interrupt })
				} else {
					// onError was called already and wins, unless the send failed without a word
					resolve({ type: 'error', error: { message: 'There was an unexpected error when sending your chat message.', fullError: null } })
				}
			})

			let res = await requestLLM()
			for (let nFailed = 1; res.type === 'error'; nFailed += 1) {
				if (!isCurrent()) return end('stopped')
				this._applyPendingLlmStreamStateIfAny(threadId)
				const delayMs = llmRetryDelayMs(res.error, nFailed)
				if (delayMs === null) {
					const stream = this.streamState[threadId]
					if (stream?.isRunning === 'LLM') {
						this._addMessagesToThreadBatch(threadId, messagesOfPartialResponse(stream.llmInfo, name => this._computeMCPServerOfToolName(threadId, name)))
					}
					this._endWithError(threadId, res.error)
					return end('error')
				}
				this._setStreamState(threadId, { isRunning: 'idle', interrupt: 'not_needed' })
				await timeout(delayMs)
				if (!isCurrent()) return end('stopped')
				res = await requestLLM()
			}
			if (!isCurrent()) return end('stopped')
			if (res.type === 'aborted') {
				// aborted by someone other than _stopTurn (e.g. the request was cancelled in the main process)
				this._stopTurn(threadId)
				return end('stopped')
			}

			const { fullText, fullReasoning, anthropicReasoning, toolCall, toolCalls, usage } = res.response
			this._recordThreadUsage(threadId, usage)
			this._addMessageToThread(threadId, { role: 'assistant', displayContent: fullText, reasoning: fullReasoning, anthropicReasoning })
			this._setStreamState(threadId, { isRunning: 'idle', interrupt: 'not_needed' })

			const calls = normalizeRawToolCalls(toolCalls?.length ? toolCalls : toolCall ? [toolCall] : [], mcpToolNames) ?? []
			if (!calls.some(call => call.name?.trim())) break
			await this._runToolBatch(threadId, turnSequence, calls, mcpTools)
			if (!isCurrent()) return end('stopped')
			this._setStreamState(threadId, { isRunning: 'idle', interrupt: 'not_needed' })
		}

		this._setStreamState(threadId, { isRunning: undefined })
		return end('completed')
	}


	private _addCheckpoint(threadId: string, checkpoint: CheckpointEntry) {
		this._addMessageToThread(threadId, checkpoint)
		// // update latest checkpoint idx to the one we just added
		// const newThread = this.state.allThreads[threadId]
		// if (!newThread) return // should never happen
		// const currCheckpointIdx = newThread.messages.length - 1
		// this._setThreadState(threadId, { currCheckpointIdx: currCheckpointIdx })
	}



	private _editMessageInThread(threadId: string, messageIdx: number, newMessage: ChatMessage,) {
		const { allThreads } = this.state
		const oldThread = allThreads[threadId]
		if (!oldThread) return // should never happen
		// update state and store it
		const newThreads = {
			...allThreads,
			[oldThread.id]: {
				...oldThread,
				lastModified: new Date().toISOString(),
				messages: [
					...oldThread.messages.slice(0, messageIdx),
					newMessage,
					...oldThread.messages.slice(messageIdx + 1, Infinity),
				],
			}
		}
		this._setState({ allThreads: newThreads }) // the current thread just changed (it had a message added to it)
	}


	private _getCheckpointInfo = (checkpointMessage: ChatMessage & { role: 'checkpoint' }, fsPath: string, opts: { includeUserModifiedChanges: boolean }) => {
		const voidFileSnapshot = checkpointMessage.voidFileSnapshotOfURI ? checkpointMessage.voidFileSnapshotOfURI[fsPath] ?? null : null
		if (!opts.includeUserModifiedChanges) { return { voidFileSnapshot, } }

		const userModifiedVoidFileSnapshot = fsPath in checkpointMessage.userModifications.voidFileSnapshotOfURI ? checkpointMessage.userModifications.voidFileSnapshotOfURI[fsPath] ?? null : null
		return { voidFileSnapshot: userModifiedVoidFileSnapshot ?? voidFileSnapshot, }
	}

	private _computeNewCheckpointInfo({ threadId }: { threadId: string }) {
		const thread = this.state.allThreads[threadId]
		if (!thread) return

		const lastCheckpointIdx = findLastIdx(thread.messages, (m) => m.role === 'checkpoint') ?? -1
		if (lastCheckpointIdx === -1) return

		const voidFileSnapshotOfURI: { [fsPath: string]: VoidFileSnapshot | undefined } = {}

		// add a change for all the URIs in the checkpoint history
		const { lastIdxOfURI } = this._getCheckpointsBetween({ threadId, loIdx: 0, hiIdx: lastCheckpointIdx, }) ?? {}
		for (const fsPath in lastIdxOfURI ?? {}) {
			const checkpoint2 = thread.messages[lastIdxOfURI[fsPath]] || null
			if (!checkpoint2) continue
			if (checkpoint2.role !== 'checkpoint') continue
			const res = this._getCheckpointInfo(checkpoint2, fsPath, { includeUserModifiedChanges: false })
			if (!res) continue
			const { voidFileSnapshot: oldVoidFileSnapshot } = res

			// if there was any change to the str or diffAreaSnapshot, update. rough approximation of equality, oldDiffAreasSnapshot === diffAreasSnapshot is not perfect
			const voidFileSnapshot = this._fileCheckpointService.current(URI.file(fsPath))
			if (!voidFileSnapshot || oldVoidFileSnapshot === voidFileSnapshot) continue
			voidFileSnapshotOfURI[fsPath] = voidFileSnapshot
		}

		// // add a change for all user-edited files (that aren't in the history)
		// for (const fsPath of this._userModifiedFilesToCheckInCheckpoints.keys()) {
		// 	if (fsPath in lastIdxOfURI) continue // if already visisted, don't visit again
		// 	const { model } = this._voidModelService.getModelFromFsPath(fsPath)
		// 	if (!model) continue
		// 	currStrOfFsPath[fsPath] = model.getValue(EndOfLinePreference.LF)
		// }

		return { voidFileSnapshotOfURI }
	}


	private _addUserCheckpoint({ threadId }: { threadId: string }) {
		const { voidFileSnapshotOfURI } = this._computeNewCheckpointInfo({ threadId }) ?? {}
		this._addCheckpoint(threadId, {
			role: 'checkpoint',
			type: 'user_edit',
			voidFileSnapshotOfURI: voidFileSnapshotOfURI ?? {},
			userModifications: { voidFileSnapshotOfURI: {}, },
		})
	}
	private _getLatestCheckpointIdx(threadId: string): number | null {
		const thread = this.state.allThreads[threadId]
		if (!thread) return null
		const idx = findLastIdx(thread.messages, (m) => m.role === 'checkpoint')
		return idx === undefined ? null : idx
	}

	/** Record a file on the current checkpoint before a tool changes it, so that restoring the checkpoint brings it back. */
	async snapshotFileBeforeEdit(threadId: string, uri: URI): Promise<void> {
		const snapshot = await this._fileCheckpointService.capture(uri).catch(() => undefined)
		if (!snapshot) return
		const thread = this.state.allThreads[threadId]
		const lastCheckpointIdx = this._getLatestCheckpointIdx(threadId)
		if (!thread || lastCheckpointIdx === null) return
		const checkpoint = thread.messages[lastCheckpointIdx]
		if (checkpoint?.role !== 'checkpoint') return

		// if we already recorded a snapshot for this file on this checkpoint, keep the earliest one
		if (checkpoint.voidFileSnapshotOfURI[uri.fsPath] !== undefined) return

		this._editMessageInThread(threadId, lastCheckpointIdx, {
			...checkpoint,
			voidFileSnapshotOfURI: { ...checkpoint.voidFileSnapshotOfURI, [uri.fsPath]: snapshot },
		})
	}


	private _getCheckpointBeforeMessage = ({ threadId, messageIdx }: { threadId: string, messageIdx: number }): [CheckpointEntry, number] | undefined => {
		const thread = this.state.allThreads[threadId]
		if (!thread) return undefined
		for (let i = messageIdx; i >= 0; i--) {
			const message = thread.messages[i]
			if (message.role === 'checkpoint') {
				return [message, i]
			}
		}
		return undefined
	}

	private _getCheckpointsBetween({ threadId, loIdx, hiIdx }: { threadId: string, loIdx: number, hiIdx: number }) {
		const thread = this.state.allThreads[threadId]
		if (!thread) return { lastIdxOfURI: {} } // should never happen
		const lastIdxOfURI: { [fsPath: string]: number } = {}
		for (let i = loIdx; i <= hiIdx; i += 1) {
			const message = thread.messages[i]
			if (message?.role !== 'checkpoint') continue
			for (const fsPath in message.voidFileSnapshotOfURI) { // do not include userModified.beforeStrOfURI here, jumping should not include those changes
				lastIdxOfURI[fsPath] = i
			}
		}
		return { lastIdxOfURI }
	}

	private _readCurrentCheckpoint(threadId: string): [CheckpointEntry, number] | undefined {
		const thread = this.state.allThreads[threadId]
		if (!thread) return

		const { currCheckpointIdx } = thread.state
		if (currCheckpointIdx === null) return

		const checkpoint = thread.messages[currCheckpointIdx]
		if (!checkpoint) return
		if (checkpoint.role !== 'checkpoint') return
		return [checkpoint, currCheckpointIdx]
	}
	private _addUserModificationsToCurrCheckpoint({ threadId }: { threadId: string }) {
		const { voidFileSnapshotOfURI } = this._computeNewCheckpointInfo({ threadId }) ?? {}
		const res = this._readCurrentCheckpoint(threadId)
		if (!res) return
		const [checkpoint, checkpointIdx] = res
		this._editMessageInThread(threadId, checkpointIdx, {
			...checkpoint,
			userModifications: { voidFileSnapshotOfURI: voidFileSnapshotOfURI ?? {}, },
		})
	}


	async jumpToCheckpointBeforeMessageIdx(opts: { threadId: string, messageIdx: number, jumpToUserModified: boolean }) {
		if (this.streamState[opts.threadId]?.isRunning) return
		await this._restoreCheckpoint(opts)
	}

	/** Puts every file the agent touched back to how it was at the checkpoint before `messageIdx`. */
	private async _restoreCheckpoint({ threadId, messageIdx, jumpToUserModified }: { threadId: string, messageIdx: number, jumpToUserModified: boolean }) {
		const [, toIdx] = this._getCheckpointBeforeMessage({ threadId, messageIdx }) ?? []
		if (toIdx === undefined) return

		// Snapshots are read from and written to models. After a restart none of them is loaded.
		const touched = new Set(this.state.allThreads[threadId]?.messages.flatMap(m => m.role === 'checkpoint' ? Object.keys(m.voidFileSnapshotOfURI) : []))
		await Promise.all([...touched].map(fsPath => this._voidModelService.initializeModel(URI.file(fsPath)).catch(() => { /* deleted or unreadable */ })))

		const before = this.state.allThreads[threadId]
		if (!before) return
		if (before.state.currCheckpointIdx === null) {
			// The latest state has no checkpoint yet. Record it, so that it differs from the last one and can be returned to.
			if (before.messages[before.messages.length - 1]?.role !== 'checkpoint') this._addUserCheckpoint({ threadId })
			this._setThreadState(threadId, { currCheckpointIdx: this._getLatestCheckpointIdx(threadId) })
		} else {
			this._addUserModificationsToCurrCheckpoint({ threadId })
		}

		const thread = this.state.allThreads[threadId]
		const fromIdx = thread?.state.currCheckpointIdx
		if (!thread || typeof fromIdx !== 'number' || toIdx === fromIdx) return

		// Only files that changed between the two checkpoints. Each gets the nearest snapshot at or before
		// `toIdx`; a file first touched after `toIdx` has its original content in the first one after it.
		const isUndo = toIdx < fromIdx
		const { lastIdxOfURI } = this._getCheckpointsBetween({ threadId, loIdx: Math.min(toIdx, fromIdx) + 1, hiIdx: Math.max(toIdx, fromIdx) })
		const order: number[] = []
		for (let k = toIdx; k >= (isUndo ? 0 : fromIdx + 1); k -= 1) order.push(k)
		if (isUndo) for (let k = toIdx + 1; k < thread.messages.length; k += 1) order.push(k)

		await Promise.all(Object.keys(lastIdxOfURI).map(async fsPath => {
			for (const k of order) {
				const checkpoint = thread.messages[k]
				if (checkpoint.role !== 'checkpoint') continue
				const { voidFileSnapshot } = this._getCheckpointInfo(checkpoint, fsPath, { includeUserModifiedChanges: jumpToUserModified })
				if (!voidFileSnapshot) continue
				await this._fileCheckpointService.restore(URI.file(fsPath), voidFileSnapshot).catch(error => this._notificationService.error(`Could not restore ${fsPath}: ${getErrorMessage(error)}`))
				return
			}
		}))
		this._setThreadState(threadId, { currCheckpointIdx: toIdx })
	}

	/** Tells the user about a run they are not looking at. The native notification comes from AgentAttentionService. */
	private _notifyRunEnded(threadId: string, outcome: AgentRunOutcome) {
		const thread = this.state.allThreads[threadId]
		if (!thread) return
		const title = truncate(getThreadTitle(thread), 50, '…')
		const detail = outcome === 'awaiting_user' ? `"${title}" is waiting for you.`
			: outcome === 'error' ? `"${title}" could not finish.`
				: `"${title}" is ready for review.`

		// Agents window chats report through AgentAttentionService: list, window title, native notification.
		if (threadId === this.state.currentThreadId || thread.agentWorkspaceId !== undefined) return
		// an open tab already shows a dot
		if (outcome === 'completed' && this.state.openTabIds.includes(threadId)) return
		this._notificationService.notify({
			severity: outcome === 'error' ? Severity.Warning : Severity.Info,
			message: detail,
			sticky: outcome !== 'completed',
			actions: {
				primary: [{
					id: 'void.goToChat',
					enabled: true,
					label: 'Go to Chat',
					tooltip: '',
					class: undefined,
					run: () => {
						this.switchToThread(threadId)
						this.state.allThreads[threadId]?.state.mountedInfo?.whenMounted.then(m => m.scrollToBottom())
					}
				}]
			},
		})
	}

	dismissStreamError(threadId: string): void {
		if (this.streamState[threadId]?.isRunning === undefined) this._setStreamState(threadId, undefined)
	}

	retryAfterStreamError(threadId: string): void {
		const thread = this.state.allThreads[threadId]
		if (!thread || !this.streamState[threadId]?.error) return
		// Drop the half-written answer. Sent back, a trailing assistant message reads as a prefill and some providers reject it.
		const end = thread.messages.findLastIndex(m => m.role !== 'assistant' && m.role !== 'interrupted_streaming_tool') + 1
		if (end < thread.messages.length) {
			const newThreads = { ...this.state.allThreads, [threadId]: { ...thread, messages: thread.messages.slice(0, end) } }
			this._storeAllThreads(newThreads)
			this._setState({ allThreads: newThreads })
		}
		this._setStreamState(threadId, undefined)
		const turnSequence = this._nextTurnSequence(threadId)
		this._wrapRunAgentToNotify(
			this._runChatAgent({ threadId, ...this._currentModelSelectionProps(), turnSequence }),
			threadId
		)
	}


	private async _addUserMessageAndStreamResponse({ userMessage, llmInstructions, _chatSelections, _images, _textQuotes, threadId }: { userMessage: string, llmInstructions?: string, _chatSelections?: StagingSelectionItem[], _images?: string[], _textQuotes?: TextQuoteAttachment[], threadId: string }) {
		const thread = this.state.allThreads[threadId]
		if (!thread) return // should never happen

		// Take the turn before the first await, so that a second send in the meantime is queued rather than run beside this one.
		this._stopTurn(threadId)
		const turnSequence = this._nextTurnSequence(threadId)
		this._setStreamState(threadId, { isRunning: 'idle', interrupt: 'not_needed' })

		// capture a checkpoint before every new user message (skip if we already have one, e.g. after edit/revert)
		if (this.state.allThreads[threadId]?.messages.at(-1)?.role !== 'checkpoint') {
			this._addUserCheckpoint({ threadId })
		}


		// add user's message to chat history
		// llmInstructions (when provided, e.g. by Plan Build) replaces what the LLM
		// sees while userMessage stays as the rendered bubble text. Default: both are
		// the same string.
		const baseInstructions = llmInstructions ?? userMessage
		const instructions = appendTextQuotesToPrompt(baseInstructions, _textQuotes)
		const currSelns: StagingSelectionItem[] = _chatSelections ?? thread.state.stagingSelections

		// Active slash tokens = ones explicitly inserted via the menu AND still present in the
		// text (so deleting a token, or typing one in prose, doesn't inject it).
		const stagedSlashTokens = thread.state.stagedSlashTokens ?? []
		// Quotes are inert context. A literal `/command` inside a selected excerpt
		// must never reactivate a staged slash command that the user removed from
		// the actual composer text.
		const presentTokens = new Set(parseSlashTokenNames(baseInstructions))
		const activeSlashTokens = stagedSlashTokens.filter(name => presentTokens.has(name))

		const mergedImages = mergeUniqueImages([
			...(_images ?? []),
			...imagesOfSelections(currSelns),
		])
		const userHistoryElt: ChatMessage & { role: 'user' } = {
			role: 'user',
			content: instructions,
			displayContent: userMessage,
			selections: currSelns,
			images: mergedImages,
			textQuotes: cloneQueuedTextQuotes(_textQuotes),
			injectedSlashTokens: activeSlashTokens.length > 0 ? activeSlashTokens : undefined,
			state: defaultMessageState,
		}
		this._addMessageToThread(threadId, userHistoryElt)
		const messageIdx = (this.state.allThreads[threadId]?.messages.length ?? 1) - 1
		this._setThreadState(threadId, { currCheckpointIdx: null, stagedSlashTokens: [] }) // no longer at a checkpoint because started streaming; slash tokens consumed
		if (thread.archivedAt) this.setThreadArchived(threadId, false)

		// Reading the attached files takes a moment. The message is already in the chat, so stopping here does not lose it.
		try {
			const content = await chat_userMessageContent(instructions, currSelns, { directoryStrService: this._directoryStringService, fileService: this._fileService }, activeSlashTokens) // user message + names of files (NOT content)
			if (!this._isLatestTurn(threadId, turnSequence)) return
			this._editMessageInThread(threadId, messageIdx, { ...userHistoryElt, content })
		} catch (error) {
			if (this._isLatestTurn(threadId, turnSequence)) this._endWithError(threadId, { message: `Could not read the attached context: ${getErrorMessage(error)}`, fullError: error instanceof Error ? error : null })
			return
		}
		this._startAgentRun(threadId, { turnSequence })
	}

	/** Drops everything from message `length` on, with what was derived from it. */
	private _truncateThread(threadId: string, length: number): void {
		const thread = this.state.allThreads[threadId]
		if (!thread) return
		this._patchThread(threadId, {
			messages: thread.messages.slice(0, length),
			lastModified: new Date().toISOString(),
			compaction: isCompactionValidAfterCut(thread.compaction, length) ? thread.compaction : undefined,
			state: {
				...thread.state,
				currCheckpointIdx: null,
				linksOfMessageIdx: Object.fromEntries(Object.entries(thread.state.linksOfMessageIdx).filter(([idx]) => Number(idx) < length)),
			},
		})
		this._latestUsageByThread.delete(threadId)
		this._pruneSubAgentConversationsForThread(threadId)
	}

	private _trackAgentRun(threadId: string, agentPromise: Promise<void>): void {
		this._pendingAgentRunByThread.set(threadId, agentPromise);
		const cleanup = () => {
			if (this._pendingAgentRunByThread.get(threadId) === agentPromise) {
				this._pendingAgentRunByThread.delete(threadId);
			}
		};
		// Use then(cleanup, cleanup) so a rejected agent run does not create an
		// unhandled rejection on the derived finally() promise.
		void agentPromise.then(cleanup, cleanup);
	}

	async waitForThreadAgentRunEnd(threadId: string): Promise<void> {
		const pending = this._pendingAgentRunByThread.get(threadId);
		if (pending) {
			await pending;
		}
		if (this.streamState[threadId]?.isRunning !== undefined) {
			await new Promise<void>((resolve) => {
				const disposable = this.onDidChangeStreamState(({ threadId: changedId }) => {
					if (changedId !== threadId) {
						return;
					}
					if (this.streamState[threadId]?.isRunning === undefined) {
						disposable.dispose();
						resolve();
					}
				});
			});
		}
	}


	getQueuedUserMessages(threadId: string): readonly QueuedUserMessage[] {
		return this._queuedUserMessagesByThread.get(threadId) ?? []
	}

	/** Store a new queue for the thread. An empty queue also ends its pause. */
	private _setQueue(threadId: string, queue: readonly QueuedUserMessage[]): void {
		if (queue.length === 0) {
			this._queuedUserMessagesByThread.delete(threadId)
			this._queuePausedByThread.delete(threadId)
			this._heldQueuedMessageByThread.delete(threadId)
		} else {
			this._queuedUserMessagesByThread.set(threadId, [...queue])
		}
		this._onDidChangeQueuedMessages.fire({ threadId })
	}

	removeQueuedUserMessage(threadId: string, id: string): void {
		const queue = this.getQueuedUserMessages(threadId)
		if (queue.some(q => q.id === id)) this._setQueue(threadId, queue.filter(q => q.id !== id))
	}

	updateQueuedUserMessage(threadId: string, id: string, userMessage: string): void {
		const queue = this.getQueuedUserMessages(threadId)
		if (queue.some(q => q.id === id)) this._setQueue(threadId, queue.map(q => q.id === id ? { ...q, userMessage } : q))
	}

	moveQueuedUserMessage(threadId: string, id: string, toIndex: number): void {
		const queue = this.getQueuedUserMessages(threadId)
		const next = moveQueuedMessage(queue, id, toIndex)
		if (next !== queue) this._setQueue(threadId, next)
	}

	holdQueuedUserMessage(threadId: string, id: string | null): void {
		if (id !== null) {
			this._heldQueuedMessageByThread.set(threadId, id)
			return
		}
		if (!this._heldQueuedMessageByThread.delete(threadId)) return
		// The run may have ended while the edit was open, and then nothing else would send the queue.
		if (this.streamState[threadId]?.isRunning === undefined) this._drainNextQueuedUserMessage(threadId)
	}

	async sendQueuedUserMessageNow(threadId: string, id: string): Promise<void> {
		const queue = this.getQueuedUserMessages(threadId)
		const message = queue.find(q => q.id === id)
		if (!message) return
		this._setQueue(threadId, queue.filter(q => q.id !== id))
		if (this.streamState[threadId]?.isRunning) await this.abortRunning(threadId)
		this._queuePausedByThread.delete(threadId)
		this._onDidChangeQueuedMessages.fire({ threadId })
		this._sendQueuedMessage(threadId, message)
	}

	private _clearQueuedUserMessages(threadId: string): void {
		if (this._queuedUserMessagesByThread.has(threadId) || this._queuePausedByThread.has(threadId)) this._setQueue(threadId, [])
	}

	/** Public: clear the queue WITHOUT aborting the current run (distinct from Stop, which aborts + clears). */
	clearQueuedUserMessages(threadId: string): void {
		this._clearQueuedUserMessages(threadId)
	}

	getIsQueuePaused(threadId: string): boolean {
		return this._queuePausedByThread.has(threadId) && (this._queuedUserMessagesByThread.get(threadId)?.length ?? 0) > 0
	}

	/** Pause the queue if it has messages (keep them, stop auto-draining). No-op on an empty queue. */
	private _pauseQueue(threadId: string): void {
		const queue = this._queuedUserMessagesByThread.get(threadId)
		if (!queue || queue.length === 0) return
		if (this._queuePausedByThread.has(threadId)) return
		this._queuePausedByThread.add(threadId)
		this._metricsService.capture('Message Queue Paused', { depth: queue.length }) // Q14
		this._onDidChangeQueuedMessages.fire({ threadId })
	}

	resumeQueuedUserMessages(threadId: string): void {
		if (!this._queuePausedByThread.has(threadId)) return
		this._queuePausedByThread.delete(threadId)
		this._onDidChangeQueuedMessages.fire({ threadId })
		// Only drain if the thread is idle; if a run is somehow active, the terminal-end drain will pick it up.
		const runningKind = this.streamState[threadId]?.isRunning
		if (runningKind === 'LLM' || runningKind === 'tool' || runningKind === 'awaiting_user') return
		this._drainNextQueuedUserMessage(threadId)
	}

	/** Called at a run's terminal end. Sends the next queued message, if any. Returns true if one was sent. */
	private _drainNextQueuedUserMessage(threadId: string): boolean {
		// Never auto-drain a paused queue — the user must explicitly resume.
		if (this._queuePausedByThread.has(threadId)) return false
		const queue = this._queuedUserMessagesByThread.get(threadId)
		if (!queue || queue.length === 0) return false
		const [next, ...rest] = queue
		if (this._heldQueuedMessageByThread.get(threadId) === next.id) return false
		this._setQueue(threadId, rest)
		this._metricsService.capture('Message Queue Drained', { remaining: rest.length }) // Q14
		this._sendQueuedMessage(threadId, next)
		return true
	}

	/** Start a run with a message taken off the queue. The thread must be idle. */
	private _sendQueuedMessage(threadId: string, next: QueuedUserMessage): void {
		this.addUserMessageAndStreamResponse({ ...next, threadId }).catch(e => {
			console.error('[chatThreadService] failed to send queued message:', getErrorMessage(e))
			// Q3: don't strand the rest of the queue or lose this message. Put it back at the front
			// and pause so the user can resume, rather than letting the drain chain die silently.
			this._setQueue(threadId, [next, ...this.getQueuedUserMessages(threadId)])
			this._pauseQueue(threadId)
		})
	}

	async addUserMessageAndStreamResponse({ userMessage, llmInstructions, _chatSelections, _images, _textQuotes, threadId }: { userMessage: string, llmInstructions?: string, _chatSelections?: StagingSelectionItem[], _images?: string[], _textQuotes?: TextQuoteAttachment[], threadId: string }) {
		const thread = this.state.allThreads[threadId];
		if (!thread) return

		// Cursor-style queueing: while the agent is actively working (LLM/tool/idle), a new user
		// message queues instead of aborting the run. 'awaiting_user' (blocked on tool approval /
		// question) keeps the legacy interrupt behavior — the run is paused, so queueing would
		// deadlock: nothing would ever drain the queue.
		// On an idle thread a new message always runs, even while older ones wait in a paused queue:
		// pressing Enter and seeing nothing happen is worse than sending out of order.
		const runningKind = this.streamState[threadId]?.isRunning
		const isActivelyRunning = runningKind === 'LLM' || runningKind === 'tool' || runningKind === 'idle'
		if (isActivelyRunning) {
			// Q7: reject empty/whitespace-only sends that carry no attachments.
			const hasContent = userMessage.trim().length > 0 || (_chatSelections?.length ?? 0) > 0 || (_images?.length ?? 0) > 0 || (_textQuotes?.length ?? 0) > 0
			if (!hasContent) return
			const queue = this._queuedUserMessagesByThread.get(threadId) ?? []
			// Q7: cap depth so runaway Enter presses can't grow the queue unbounded.
			if (queue.length >= MAX_QUEUED_USER_MESSAGES) {
				this._notificationService.info(`Message queue is full (max ${MAX_QUEUED_USER_MESSAGES}). Wait for the agent to catch up before queueing more.`)
				return
			}
			// Q7: collapse an immediate exact-duplicate of the tail (double-Enter).
			const queuedEntry: QueuedUserMessage = {
				id: generateUuid(),
				userMessage,
				llmInstructions,
				_chatSelections: _chatSelections ? _chatSelections.map(cloneStagingSelection) : undefined,
				_images: _images ? [..._images] : undefined,
				_textQuotes: cloneQueuedTextQuotes(_textQuotes),
			}
			const tail = queue[queue.length - 1]
			if (tail && queuedUserMessagesEqual(tail, queuedEntry)) {
				return
			}
			// Deep-copy the attachment snapshots so later staging edits (which replace the array
			// reference on the thread) can never mutate an already-queued entry's context.
			this._setQueue(threadId, [...queue, queuedEntry])
			this._metricsService.capture('Message Queued', { depth: queue.length + 1, whileRunning: isActivelyRunning }) // Q14
			return
		}

		// if there's a current checkpoint, delete all messages after it
		if (thread.state.currCheckpointIdx !== null) {
			this._truncateThread(threadId, thread.state.currCheckpointIdx + 1);
		}

		// Now call the original method to add the user message and stream the response
		await this._addUserMessageAndStreamResponse({ userMessage, llmInstructions, _chatSelections, _images, _textQuotes, threadId });

	}

	editUserMessageAndStreamResponse: IChatThreadService['editUserMessageAndStreamResponse'] = async ({ userMessage, messageIdx, threadId, _textQuotes }) => {

		const thread = this.state.allThreads[threadId]
		if (!thread) return // should never happen

		if (thread.messages?.[messageIdx]?.role !== 'user') {
			throw new Error(`Error: editing a message with role !=='user'`)
		}

		// get prev and curr selections before clearing the message
		const currSelns = thread.messages[messageIdx].state.stagingSelections || [] // staging selections for the edited message
		const currImages = thread.messages[messageIdx].images
		const currTextQuotes = _textQuotes ?? thread.messages[messageIdx].textQuotes
		const prevInjected = thread.messages[messageIdx].role === 'user'
			? (thread.messages[messageIdx].injectedSlashTokens ?? [])
			: []

		// The run being edited away must not write into the history that replaces it.
		this._stopTurn(threadId)

		// restore file state to the checkpoint before this user message
		await this._restoreCheckpoint({ threadId, messageIdx, jumpToUserModified: false })
		// clear the user message and everything after it
		this._truncateThread(threadId, messageIdx)
		const threadAfterRestore = this.state.allThreads[threadId]
		if (!threadAfterRestore) return

		// Re-stage slash tokens still present in the edited text (prior injections + any new menu picks).
		const presentTokens = new Set(parseSlashTokenNames(userMessage))
		const stagedNow = threadAfterRestore.state.stagedSlashTokens ?? []
		const restoredSlash = [...new Set([
			...prevInjected.filter(n => presentTokens.has(n)),
			...stagedNow.filter(n => presentTokens.has(n)),
		])]
		this._setThreadState(threadId, { stagedSlashTokens: restoredSlash })

		// re-add the message and stream it
		await this._addUserMessageAndStreamResponse({ userMessage, _chatSelections: currSelns, _images: currImages, _textQuotes: currTextQuotes, threadId })
	}

	// ---------- the rest ----------

	private _getAllSeenFileURIs(threadId: string) {
		const thread = this.state.allThreads[threadId]
		if (!thread) return []

		const fsPathsSet = new Set<string>()
		const uris: URI[] = []
		const addURI = (uri: URI) => {
			if (fsPathsSet.has(uri.fsPath)) return
			fsPathsSet.add(uri.fsPath)
			uris.push(uri)
		}

		for (const m of thread.messages) {
			// URIs of user selections
			if (m.role === 'user') {
				for (const sel of m.selections ?? []) {
					if (sel.type === 'BrowserElement' || sel.type === 'Context') continue
					addURI(sel.uri)
				}
			}
			// URIs of files that have been read
			else if (m.role === 'tool' && m.type === 'success' && (m.name === 'Read' || m.name === 'read_file')) {
				const params = m.params as BuiltinToolCallParams['Read']
				addURI(params.uri)
			}
		}
		return uris
	}



	getRelativeStr = (uri: URI) => {
		const threadId = this.state.currentThreadId
		const thread = threadId ? this.state.allThreads[threadId] : undefined
		const folders = threadId ? this._getFolderUrisForThread(threadId) : this._workspaceContextService.getWorkspace().folders.map(f => f.uri)
		if (folders.length === 0) {
			// Agent-window No Repo / empty workspace: fail closed — do not
			// expose IDE-relative paths (matches `_isUriInsideThreadWorkspace`).
			if (thread && thread.agentWorkspaceId !== undefined) {
				return undefined
			}
			const isInside = this._workspaceContextService.isInsideWorkspace(uri)
			if (!isInside) {
				return undefined
			}
			const f = this._workspaceContextService.getWorkspace().folders.find(f => uri.fsPath.startsWith(f.uri.fsPath))
			return f ? uri.fsPath.replace(f.uri.fsPath, '') : undefined
		}
		if (!isUriInsideFolders(uri, folders)) {
			return undefined
		}
		const f = folders.find(folder => uri.fsPath.startsWith(folder.fsPath))
		return f ? uri.fsPath.replace(f.fsPath, '') : undefined
	}


	// gets the location of codespan link so the user can click on it
	generateCodespanLink: IChatThreadService['generateCodespanLink'] = async ({ codespanStr: _codespanStr, threadId }) => {

		// process codespan to understand what we are searching for
		// TODO account for more complicated patterns eg `ITextEditorService.openEditor()`
		const functionOrMethodPattern = /^[a-zA-Z_$][a-zA-Z0-9_$]*$/; // `fUnCt10n_name`
		const functionParensPattern = /^([^\s(]+)\([^)]*\)$/; // `functionName( args )`

		let target = _codespanStr // the string to search for
		let codespanType: 'file-or-folder' | 'function-or-class'
		if (target.includes('.') || target.includes('/')) {

			codespanType = 'file-or-folder'
			target = _codespanStr

		} else if (functionOrMethodPattern.test(target)) {

			codespanType = 'function-or-class'
			target = _codespanStr

		} else if (functionParensPattern.test(target)) {
			const match = target.match(functionParensPattern)
			if (match && match[1]) {

				codespanType = 'function-or-class'
				target = match[1]

			}
			else { return null }
		}
		else {
			return null
		}

		// get history of all AI and user added files in conversation + store in reverse order (MRU)
		const prevUris = this._getAllSeenFileURIs(threadId).reverse()

		if (codespanType === 'file-or-folder') {
			const doesUriMatchTarget = (uri: URI) => uri.path.includes(target)

			// check if any prevFiles are the `target`
			for (const [idx, uri] of prevUris.entries()) {
				if (doesUriMatchTarget(uri)) {

					// shorten it

					// TODO make this logic more general
					const prevUriStrs = prevUris.map(uri => uri.fsPath)
					const shortenedUriStrs = shorten(prevUriStrs)
					let displayText = shortenedUriStrs[idx]
					const ellipsisIdx = displayText.lastIndexOf('…/');
					if (ellipsisIdx >= 0) {
						displayText = displayText.slice(ellipsisIdx + 2)
					}

					return { uri, displayText }
				}
			}

			// else search codebase for `target`
			let uris: URI[] = []
			try {
				const { result } = await this._toolsService.callTool['Glob']({ globPattern: toFilenameSearchGlobPattern(target), targetDirectory: null })
				const { uris: uris_ } = await result
				uris = uris_
			} catch (e) {
				return null
			}

			for (const [idx, uri] of uris.entries()) {
				if (doesUriMatchTarget(uri)) {

					// TODO make this logic more general
					const uriStrs = uris.map(uri => uri.fsPath)
					const shortenedUriStrs = shorten(uriStrs)
					let displayText = shortenedUriStrs[idx]
					const ellipsisIdx = displayText.lastIndexOf('…/');
					if (ellipsisIdx >= 0) {
						displayText = displayText.slice(ellipsisIdx + 2)
					}


					return { uri, displayText }
				}
			}

		}


		if (codespanType === 'function-or-class') {


			// check all prevUris for the target
			for (const uri of prevUris) {

				const modelRef = await this._voidModelService.getModelSafe(uri)
				const { model } = modelRef
				if (!model) continue

				const matches = model.findMatches(
					target,
					false, // searchOnlyEditableRange
					false, // isRegex
					true,  // matchCase
					null, //' ',   // wordSeparators
					true   // captureMatches
				);

				const firstThree = matches.slice(0, 3);

				// take first 3 occurences, attempt to goto definition on them
				for (const match of firstThree) {
					const position = new Position(match.range.startLineNumber, match.range.startColumn);
					const definitionProviders = this._languageFeaturesService.definitionProvider.ordered(model);

					for (const provider of definitionProviders) {

						const _definitions = await provider.provideDefinition(model, position, CancellationToken.None);

						if (!_definitions) continue;

						const definitions = Array.isArray(_definitions) ? _definitions : [_definitions];

						for (const definition of definitions) {

							return {
								uri: definition.uri,
								selection: {
									startLineNumber: definition.range.startLineNumber,
									startColumn: definition.range.startColumn,
									endLineNumber: definition.range.endLineNumber,
									endColumn: definition.range.endColumn,
								},
								displayText: _codespanStr,
							};

							// const defModelRef = await this._textModelService.createModelReference(definition.uri);
							// const defModel = defModelRef.object.textEditorModel;

							// try {
							// 	const symbolProviders = this._languageFeaturesService.documentSymbolProvider.ordered(defModel);

							// 	for (const symbolProvider of symbolProviders) {
							// 		const symbols = await symbolProvider.provideDocumentSymbols(
							// 			defModel,
							// 			CancellationToken.None
							// 		);

							// 		if (symbols) {
							// 			const symbol = symbols.find(s => {
							// 				const symbolRange = s.range;
							// 				return symbolRange.startLineNumber <= definition.range.startLineNumber &&
							// 					symbolRange.endLineNumber >= definition.range.endLineNumber &&
							// 					(symbolRange.startLineNumber !== definition.range.startLineNumber || symbolRange.startColumn <= definition.range.startColumn) &&
							// 					(symbolRange.endLineNumber !== definition.range.endLineNumber || symbolRange.endColumn >= definition.range.endColumn);
							// 			});

							// 			// if we got to a class/function get the full range and return
							// 			if (symbol?.kind === SymbolKind.Function || symbol?.kind === SymbolKind.Method || symbol?.kind === SymbolKind.Class) {
							// 				return {
							// 					uri: definition.uri,
							// 					selection: {
							// 						startLineNumber: definition.range.startLineNumber,
							// 						startColumn: definition.range.startColumn,
							// 						endLineNumber: definition.range.endLineNumber,
							// 						endColumn: definition.range.endColumn,
							// 					}
							// 				};
							// 			}
							// 		}
							// 	}
							// } finally {
							// 	defModelRef.dispose();
							// }
						}
					}
				}
			}

			// unlike above do not search codebase (doesnt make sense)

		}

		return null

	}

	getCodespanLink({ codespanStr, messageIdx, threadId }: { codespanStr: string, messageIdx: number, threadId: string }): CodespanLocationLink | undefined {
		const thread = this.state.allThreads[threadId]
		if (!thread) return undefined;

		const links = thread.state.linksOfMessageIdx?.[messageIdx]
		if (!links) return undefined;

		const link = links[codespanStr]

		return link
	}

	async addCodespanLink({ newLinkText, newLinkLocation, messageIdx, threadId }: { newLinkText: string, newLinkLocation: CodespanLocationLink, messageIdx: number, threadId: string }) {
		const thread = this.state.allThreads[threadId]
		if (!thread) return

		this._setState({

			allThreads: {
				...this.state.allThreads,
				[threadId]: {
					...thread,
					state: {
						...thread.state,
						linksOfMessageIdx: {
							...thread.state.linksOfMessageIdx,
							[messageIdx]: {
								...thread.state.linksOfMessageIdx?.[messageIdx],
								[newLinkText]: newLinkLocation
							}
						}
					}

				}
			}
		})
	}


	getCurrentThread(): ThreadType {
		const state = this.state
		const thread = state.allThreads[state.currentThreadId]
		if (!thread) throw new Error(`Current thread should never be undefined`)
		return thread
	}

	getThread(threadId: string): ThreadType | undefined {
		return this.state.allThreads[threadId]
	}

	createSessionSideThread({ agentWorkspaceId, parentThreadId }: { agentWorkspaceId: string | null; parentThreadId: string }): string {
		const parent = this.state.allThreads[parentThreadId]
		if (!parent || parent.sessionKind === 'side-chat' || parent.agentWorkspaceId !== agentWorkspaceId) {
			throw new Error('A side chat must use the exact workspace scope of its parent conversation.')
		}
		const thread = newThreadObject({ agentWorkspaceId, sessionKind: 'side-chat', parentThreadId })
		this._turnSequenceOfThread[thread.id] = 0
		this._setState({ allThreads: { ...this.state.allThreads, [thread.id]: thread } })
		this._ensureMountInfoForThread(thread.id)
		return thread.id
	}

	getSessionSideThreadIds(): string[] {
		return Object.values(this.state.allThreads)
			.filter((thread): thread is ThreadType => thread?.sessionKind === 'side-chat')
			.map(thread => thread.id)
	}

	async disposeSessionSideThread(threadId: string): Promise<void> {
		const thread = this.state.allThreads[threadId]
		if (!thread || thread.sessionKind !== 'side-chat') return
		if (this.streamState[threadId]?.isRunning !== undefined) {
			await this.abortRunning(threadId)
		}
		this.deleteThread(threadId)
	}

	getSelectedThreadId(inAgentWindow: boolean): string | null {
		return inAgentWindow ? this.state.agentWindowThreadId : this.state.currentThreadId
	}

	ensureAgentWindowThread(agentWorkspaceId: string | null): string {
		const selectedId = this.state.agentWindowThreadId
		const selected = selectedId ? this.state.allThreads[selectedId] : undefined
		if (selected?.agentWorkspaceId === agentWorkspaceId) {
			return selected.id
		}

		const nextId = findNewestThreadIdInExactScope(Object.values(this.state.allThreads).filter(thread => thread?.sessionKind !== 'side-chat' && !thread?.archivedAt), agentWorkspaceId)
		const next = nextId ? this.state.allThreads[nextId] : undefined
		if (next) {
			this._setState({ agentWindowThreadId: next.id }, true)
			this._ensureMountInfoForThread(next.id)
			return next.id
		}

		const newThread = newThreadObject({ agentWorkspaceId })
		const allThreads = { ...this.state.allThreads, [newThread.id]: newThread }
		this._turnSequenceOfThread[newThread.id] = 0
		this._setState({ allThreads, agentWindowThreadId: newThread.id }, true)
		this._ensureMountInfoForThread(newThread.id)
		return newThread.id
	}

	getCurrentFocusedMessageIdx() {
		return this.getFocusedMessageIdx(false)
	}

	isCurrentlyFocusingMessage(inAgentWindow = false) {
		return this.getFocusedMessageIdx(inAgentWindow) !== undefined
	}

	private getFocusedMessageIdx(inAgentWindow: boolean) {
		const threadId = inAgentWindow ? this.state.agentWindowThreadId : this.state.currentThreadId
		const thread = threadId ? this.state.allThreads[threadId] : undefined
		if (!thread) {
			return undefined
		}

		// get the focusedMessageIdx
		const focusedMessageIdx = thread.state.focusedMessageIdx
		if (focusedMessageIdx === undefined) return;

		// check that the message is actually being edited
		const focusedMessage = thread.messages[focusedMessageIdx]
		if (focusedMessage.role !== 'user') return;
		if (!focusedMessage.state) return;

		return focusedMessageIdx
	}

	switchToThread(threadId: string, opts?: { inAgentWindow?: boolean; adoptWorkspaceId?: string | null }) {
		if (!this.state.allThreads[threadId]) {
			return
		}
		if (opts?.inAgentWindow) {
			if (opts.adoptWorkspaceId !== undefined) {
				this.adoptThreadToAgentWorkspace(threadId, opts.adoptWorkspaceId)
			}
			this._setState({ agentWindowThreadId: threadId }, true)
			this._ensureMountInfoForThread(threadId)
			return
		}
		if (threadId === this.state.currentThreadId) return // a new mount handshake would never be answered
		this._setState({ currentThreadId: threadId })
	}

	adoptThreadToAgentWorkspace(threadId: string, agentWorkspaceId: string | null): void {
		const thread = this.state.allThreads[threadId]
		if (!thread || thread.agentWorkspaceId !== undefined) {
			return
		}
		this._setThreadAgentWorkspace(thread, agentWorkspaceId)
	}

	moveThreadToAgentWorkspace(threadId: string, agentWorkspaceId: string | null): void {
		const thread = this.state.allThreads[threadId]
		if (!thread || thread.agentWorkspaceId === undefined || thread.agentWorkspaceId === agentWorkspaceId) {
			return
		}
		this._setThreadAgentWorkspace(thread, agentWorkspaceId)
	}

	private _setThreadAgentWorkspace(thread: ThreadType, agentWorkspaceId: string | null): void {
		const allThreads = {
			...this.state.allThreads,
			[thread.id]: { ...thread, agentWorkspaceId },
		}
		this._setState({ allThreads })
	}

	/**
	 * Resolve folder URIs for a thread. Agent-window threads (those with
	 * `agentWorkspaceId` set, including null = No Repo) use the independent
	 * agent project workspace; IDE threads use the main workbench folders.
	 */
	getFolderUrisForThread(threadId: string): URI[] {
		const thread = this.state.allThreads[threadId]
		if (thread && thread.agentWorkspaceId !== undefined) {
			return resolveFoldersForThread(thread.agentWorkspaceId, this._agentProjectWorkspaceService)
		}
		return this._workspaceContextService.getWorkspace().folders.map(f => f.uri)
	}

	private _getFolderUrisForThread(threadId: string): URI[] {
		return this.getFolderUrisForThread(threadId)
	}

	isUriInsideThreadWorkspace(threadId: string, uri: URI): boolean {
		return this._isUriInsideThreadWorkspace(threadId, uri)
	}

	private _isUriInsideThreadWorkspace(threadId: string, uri: URI): boolean {
		const folders = this._getFolderUrisForThread(threadId)
		if (folders.length === 0) {
			// No Repo / empty: fall back to IDE containment so IDE tools still work
			if (this.state.allThreads[threadId]?.agentWorkspaceId === undefined) {
				return this._workspaceContextService.isInsideWorkspace(uri)
			}
			return false
		}
		return isUriInsideFolders(uri, folders)
	}


	openNewThread(opts?: { agentWorkspaceId?: string | null; forceNew?: boolean }) {
		// if a thread with 0 messages already exists in the same workspace scope, switch to it
		const { allThreads: currentThreads } = this.state
		const wantsWorkspaceField = opts && 'agentWorkspaceId' in opts
		const targetWorkspaceId = wantsWorkspaceField ? (opts!.agentWorkspaceId ?? null) : undefined
		if (!opts?.forceNew) {
			for (const threadId in currentThreads) {
				const existing = currentThreads[threadId]
				if (!existing || existing.sessionKind === 'side-chat' || existing.messages.length !== 0) {
					continue
				}
				// Match workspace scope: agent-window callers only reuse empty threads
				// in the same agent workspace; IDE callers only reuse unscoped threads.
				if (wantsWorkspaceField) {
					// Strict: undefined (IDE) ≠ null (No Repo).
					if (existing.agentWorkspaceId !== targetWorkspaceId) {
						continue
					}
				} else if (existing.agentWorkspaceId !== undefined) {
					continue
				}
				if (!(threadId in this._turnSequenceOfThread)) {
					this._turnSequenceOfThread[threadId] = 0
				}
				this.switchToThread(threadId, { inAgentWindow: wantsWorkspaceField })
				return
			}
		}

		let threadsForCreate = currentThreads
		if (opts?.forceNew) {
			threadsForCreate = { ...currentThreads }
			for (const threadId in currentThreads) {
				const existing = currentThreads[threadId]
				if (!existing || existing.sessionKind === 'side-chat' || existing.messages.length !== 0) {
					continue
				}
				if (wantsWorkspaceField) {
					if (existing.agentWorkspaceId !== targetWorkspaceId) {
						continue
					}
				} else if (existing.agentWorkspaceId !== undefined) {
					continue
				}
				delete threadsForCreate[threadId]
			}
		}

		// otherwise, start a new thread
		const newThread = newThreadObject(opts)

		// update state
		const newThreads: ChatThreads = {
			...threadsForCreate,
			[newThread.id]: newThread
		}
		this._turnSequenceOfThread[newThread.id] = 0
		if (wantsWorkspaceField) {
			this._setState({ allThreads: newThreads, agentWindowThreadId: newThread.id }, true)
			this._ensureMountInfoForThread(newThread.id)
		} else {
			this._setState({ allThreads: newThreads, currentThreadId: newThread.id })
		}
	}

	hasRunningThreadInWorkspace(agentWorkspaceId: string | null): boolean {
		const { allThreads } = this.state
		for (const threadId in allThreads) {
			const thread = allThreads[threadId]
			if (!thread) {
				continue
			}
			const threadWs = thread.agentWorkspaceId ?? null
			// Legacy/IDE threads (undefined) only count when checking No Repo? No —
			// they are not agent-scoped, so only match when both are null AND thread
			// explicitly has agentWorkspaceId === null.
			if (thread.agentWorkspaceId === undefined) {
				continue
			}
			if (threadWs !== agentWorkspaceId) {
				continue
			}
			const running = this.streamState[threadId]?.isRunning
			if (running === 'LLM' || running === 'tool' || running === 'idle' || running === 'awaiting_user') {
				return true
			}
			// Parent loop may have finished (stream cleared) while background `task`
			// sub-agents are still running — those must still block/confirm switches.
			if ((this._pendingBackgroundTasks.get(threadId)?.size ?? 0) > 0) {
				return true
			}
			for (const task of this._getRemoteTaskService().listTasks()) {
				if (task.editorThreadId !== threadId) { continue }
				if (['COMPLETED', 'FAILED', 'CANCELLED', 'TIMED_OUT', 'LOST'].includes(task.state)) { continue }
				return true
			}
		}
		return false
	}


	/** Stops everything a thread has going and forgets what is kept about it outside `state`. */
	private _disposeThreadResources(threadId: string): void {
		// A running turn must not outlive its thread, or a deleted conversation keeps editing files and
		// running commands with nothing left in the UI to stop it.
		this._stopTurn(threadId)
		void this._getRemoteTaskService().removeTasksForThread(threadId)
		void this._terminalToolService.killShellsForThread(threadId);
		this._clearSubAgentConversationsForThread(threadId);
		this._planBuildStateByThread.delete(threadId);
		this._latestUsageByThread.delete(threadId);
		this._compactionFallbackNotified.delete(threadId);
		this._clearQueuedUserMessages(threadId); // Q6: clear memory and the persisted queue entry
		void this._removeLegacyCompactionHistory(threadId)
	}

	deleteThread(threadId: string): void {
		if (!this.state.allThreads[threadId]) return
		this._disposeThreadResources(threadId)

		const deleted = this.state.allThreads[threadId]
		if (deleted && isWorthStoring(deleted)) {
			this._recentlyDeletedThreads.set(threadId, { ...deleted, state: { ...deleted.state, mountedInfo: undefined } })
			for (const id of [...this._recentlyDeletedThreads.keys()].slice(0, -MAX_RECENTLY_DELETED)) this._recentlyDeletedThreads.delete(id)
		}
		// `_turnSequenceOfThread` keeps its entry, so that a late callback of a stopped run still sees that it is out of date.
		const { [threadId]: _deleted, ...newThreads } = this.state.allThreads

		const newestInScope = (agentWorkspaceId: string | null | undefined): string | undefined =>
			findNewestThreadIdInExactScope(Object.values(newThreads).filter(thread => thread?.sessionKind !== 'side-chat' && !thread?.archivedAt), agentWorkspaceId)
		const createInScope = (agentWorkspaceId: string | null | undefined): string => {
			const replacement = newThreadObject(agentWorkspaceId === undefined ? undefined : { agentWorkspaceId })
			newThreads[replacement.id] = replacement
			this._turnSequenceOfThread[replacement.id] = 0
			return replacement.id
		}

		let { currentThreadId, agentWindowThreadId } = this.state;
		if (threadId === currentThreadId) {
			// The next tab, else another unscoped IDE thread.
			currentThreadId = neighbourOfTab(this.state.openTabIds, threadId) ?? newestInScope(undefined) ?? createInScope(undefined)
		}
		if (threadId === agentWindowThreadId) {
			// The Agents selection must remain in the deleted thread's exact scope;
			// undefined IDE threads and null No Repo threads are intentionally distinct.
			const scope = deleted?.agentWorkspaceId ?? null
			agentWindowThreadId = newestInScope(scope) ?? createInScope(scope)
		}

		this._threadStore.delete(threadId)
		this._setState({ allThreads: newThreads, currentThreadId, agentWindowThreadId })
	}

	restoreDeletedThread(threadId: string): boolean {
		const thread = this._recentlyDeletedThreads.get(threadId)
		if (!thread) return false
		this._recentlyDeletedThreads.delete(threadId)
		this._setState({ allThreads: { ...this.state.allThreads, [threadId]: thread } })
		return true
	}

	private _addCopyOfThread(source: ThreadType, copy: Pick<ThreadType, 'messages' | 'title' | 'isTitleGenerated'> & Partial<ThreadType>): string {
		const { mountedInfo: _m, ...state } = source.state
		const now = new Date().toISOString()
		const thread: ThreadType = {
			...source,
			id: generateUuid(),
			createdAt: now,
			lastModified: now,
			isPinned: undefined,
			archivedAt: undefined,
			filesWithUserChanges: new Set(source.filesWithUserChanges),
			state: { ...state, currCheckpointIdx: null, focusedMessageIdx: undefined },
			...copy,
		}
		this._turnSequenceOfThread[thread.id] = 0
		this._setState({ allThreads: { ...this.state.allThreads, [thread.id]: thread } })
		return thread.id
	}

	duplicateThread(threadId: string): string | undefined {
		const source = this.state.allThreads[threadId]
		if (!source) return undefined
		return this._addCopyOfThread(source, {
			messages: settleUnfinishedTools(source.messages),
			title: `${getThreadTitle(source)} (copy)`,
			isTitleGenerated: false,
		})
	}

	forkThread(threadId: string, messageIdx: number, opts?: { inAgentWindow?: boolean }): string | undefined {
		const source = this.state.allThreads[threadId]
		if (!source?.messages[messageIdx]) return undefined
		const messages = messagesForFork(source.messages, messageIdx)
		const newId = this._addCopyOfThread(source, {
			messages,
			title: `${getThreadTitle(source)} (fork)`,
			isTitleGenerated: false,
			compaction: isCompactionValidAfterCut(source.compaction, messages.length) ? source.compaction : undefined,
			// these follow the original chat
			planDraft: undefined, linkedPlanPath: undefined, todoList: undefined, runnerProfile: undefined, materializedRemoteTaskIds: undefined,
			state: { currCheckpointIdx: null, stagingSelections: [], stagedSlashTokens: [], focusedMessageIdx: undefined, linksOfMessageIdx: {} },
		})
		this.switchToThread(newId, { inAgentWindow: opts?.inAgentWindow })
		return newId
	}

	renameThread(threadId: string, title: string): void {
		this._patchThread(threadId, { title: title.replace(/\s+/g, ' ').trim() || undefined, isTitleGenerated: false })
		this._titleRequestedForThread.add(threadId) // also after clearing the name: the user has made a choice
	}

	setThreadPinned(threadId: string, isPinned: boolean): void {
		this._patchThread(threadId, { isPinned: isPinned || undefined, archivedAt: isPinned ? undefined : this.state.allThreads[threadId]?.archivedAt })
	}

	setThreadArchived(threadId: string, isArchived: boolean): void {
		this._patchThread(threadId, isArchived ? { archivedAt: new Date().toISOString(), isPinned: undefined } : { archivedAt: undefined })
		if (isArchived) this.closeChatTab(threadId)
	}

	closeChatTab(threadId: string): void {
		const { openTabIds, currentThreadId, allThreads } = this.state
		if (!openTabIds.includes(threadId)) return
		const rest = openTabIds.filter(id => id !== threadId)
		if (threadId !== currentThreadId) {
			this._setState({ openTabIds: rest })
			return
		}
		const nextId = neighbourOfTab(openTabIds, threadId)
		if (nextId) {
			this._setState({ openTabIds: rest, currentThreadId: nextId })
			return
		}
		// Closing the only tab leaves an empty chat, which is where a new window starts too.
		const isAlreadyEmpty = allThreads[threadId] && !isWorthStoring(allThreads[threadId])
		if (!isAlreadyEmpty) {
			this.openNewThread()
			this._setState({ openTabIds: this.state.openTabIds.filter(id => id !== threadId) })
		}
	}

	moveChatTab(threadId: string, toIndex: number): void {
		const openTabIds = moveTab(this.state.openTabIds, threadId, toIndex)
		if (openTabIds !== this.state.openTabIds) this._setState({ openTabIds })
	}

	private _addMessagesToThreadBatch(threadId: string, messages: ChatMessage[]) {
		if (messages.length === 0) return
		const { allThreads } = this.state
		const oldThread = allThreads[threadId]
		if (!oldThread) return // should never happen

		const newThread = {
			...oldThread,
			lastModified: new Date().toISOString(),
			messages: [
				...oldThread.messages,
				...messages,
			],
		}

		const newThreads = {
			...allThreads,
			[oldThread.id]: newThread,
		}

		this._setState({ allThreads: newThreads })
	}


	private _addMessageToThread(threadId: string, message: ChatMessage) {
		const { allThreads } = this.state
		const oldThread = allThreads[threadId]
		if (!oldThread) return // should never happen
		// update state and store it
		const newThreads = {
			...allThreads,
			[oldThread.id]: {
				...oldThread,
				lastModified: new Date().toISOString(),
				messages: [
					...oldThread.messages,
					message
				],
			}
		}
		this._setState({ allThreads: newThreads }) // the current thread just changed (it had a message added to it)
	}

	addRemoteUserTurn({ threadId, userMessage, textQuotes, runnerId, runnerName }: { threadId: string; userMessage: string; textQuotes?: TextQuoteAttachment[]; runnerId: string; runnerName?: string }): number | null {
		const thread = this.state.allThreads[threadId]
		if (!thread) { return null }
		const trimmed = userMessage.trim()
		if (!trimmed && !textQuotes?.length) { return null }

		const lastMsg = thread.messages[thread.messages.length - 1]
		if (lastMsg?.role !== 'checkpoint') {
			this._addUserCheckpoint({ threadId })
		}

		const userHistoryElt: ChatMessage = {
			role: 'user',
			content: appendTextQuotesToPrompt(trimmed, textQuotes),
			displayContent: trimmed,
			selections: [],
			textQuotes: cloneQueuedTextQuotes(textQuotes),
			state: defaultMessageState,
		}
		this._addMessageToThread(threadId, userHistoryElt)
		const messageIndex = (this.state.allThreads[threadId]?.messages.length ?? 1) - 1

		const updated = this.state.allThreads[threadId]
		if (!updated) { return messageIndex }
		const newThreads = {
			...this.state.allThreads,
			[threadId]: {
				...updated,
				runnerProfile: {
					hasRemoteTurns: true as const,
					lastRunnerId: runnerId,
					lastRunnerName: runnerName,
				},
				state: {
					...updated.state,
					currCheckpointIdx: null,
					stagedSlashTokens: [],
				},
			},
		}
		this._setState({ allThreads: newThreads })
		return messageIndex
	}

	revertRemoteUserTurn(threadId: string, fromMessageIndex: number): void {
		const thread = this.state.allThreads[threadId]
		if (!thread || fromMessageIndex < 0 || fromMessageIndex > thread.messages.length) {
			return
		}
		// addRemoteUserTurn inserts a user_edit checkpoint immediately before the
		// user message when one was not already present. Drop that checkpoint too
		// so a failed remote submit does not leave an orphan checkpoint.
		let cut = fromMessageIndex
		if (cut > 0) {
			const prev = thread.messages[cut - 1]
			if (prev?.role === 'checkpoint' && prev.type === 'user_edit') {
				cut -= 1
			}
		}
		const messages = thread.messages.slice(0, cut)
		const newThreads = {
			...this.state.allThreads,
			[threadId]: { ...thread, messages },
		}
		this._setState({ allThreads: newThreads })
	}

	materializeRemoteTurn(
		threadId: string,
		taskId: string,
		messages: ChatMessage[],
		opts?: { state?: string; lastError?: string },
	): void {
		const thread = this.state.allThreads[threadId]
		if (!thread) { return }
		if (thread.materializedRemoteTaskIds?.includes(taskId)) { return }
		const toAppend = messages.filter(message => message.role !== 'user')
		// Always mark the task materialized — even when the transcript is empty
		// (cancelled/failed before any agent output). Otherwise the live overlay
		// path retries forever and the command bar stays in draft mode.
		let appendix = toAppend
		if (appendix.length === 0) {
			appendix = [{
				role: 'assistant' as const,
				displayContent: formatRemoteTaskTerminalMessage(opts?.state, opts?.lastError),
				reasoning: '',
				anthropicReasoning: null,
			} satisfies ChatMessage]
		}
		const newThreads = {
			...this.state.allThreads,
			[threadId]: {
				...thread,
				lastModified: new Date().toISOString(),
				messages: [...thread.messages, ...appendix],
				materializedRemoteTaskIds: [...(thread.materializedRemoteTaskIds ?? []), taskId],
			},
		}
		this._setState({ allThreads: newThreads })
	}

	// sets the currently selected message (must be undefined if no message is selected)
	setCurrentlyFocusedMessageIdx(messageIdx: number | undefined) {

		const threadId = this.state.currentThreadId
		const thread = this.state.allThreads[threadId]
		if (!thread) return

		this._setState({
			allThreads: {
				...this.state.allThreads,
				[threadId]: {
					...thread,
					state: {
						...thread.state,
						focusedMessageIdx: messageIdx,
					}
				}
			}
		})

		// // when change focused message idx, jump - do not jump back when click edit, too confusing.
		// if (messageIdx !== undefined)
		// 	this.jumpToCheckpointBeforeMessageIdx({ threadId, messageIdx, jumpToUserModified: true })
	}


	// Record a /skill or /command token the user inserted via the slash menu (thread-level,
	// de-duped). Consumed and cleared when the next message is sent.
	addStagedSlashToken(name: string): void {
		const current = this.getCurrentThreadState().stagedSlashTokens ?? []
		if (current.includes(name)) return
		this.setCurrentThreadState({ stagedSlashTokens: [...current, name] })
	}

	addThreadStagingSelection(threadId: string, newSelection: StagingSelectionItem): void {
		const thread = this.state.allThreads[threadId]
		if (!thread) return

		const focusedMessageIdx = thread.state.focusedMessageIdx

		// set the selections to the proper value
		let selections: StagingSelectionItem[] = []
		let setSelections = (s: StagingSelectionItem[]) => { }

		if (focusedMessageIdx === undefined) {
			selections = thread.state.stagingSelections
			setSelections = (s: StagingSelectionItem[]) => this.setThreadState(threadId, { stagingSelections: s })
		} else {
			const message = thread.messages[focusedMessageIdx]
			if (message?.role !== 'user') return
			selections = message.state.stagingSelections
			setSelections = (s) => this.setThreadMessageState(threadId, focusedMessageIdx, { stagingSelections: s })
		}

		// if matches with existing selection, overwrite (since text may change)
		const idx = findStagingSelectionIndex(selections, newSelection)
		if (idx !== null && idx !== -1) {
			setSelections([
				...selections!.slice(0, idx),
				newSelection,
				...selections!.slice(idx + 1, Infinity)
			])
		}
		// if no match, add it
		else {
			setSelections([...(selections ?? []), newSelection])
		}
	}

	addNewStagingSelection(newSelection: StagingSelectionItem): void {
		this.addThreadStagingSelection(this.state.currentThreadId, newSelection)
	}


	// Pops the staging selections from the current thread's state
	popThreadStagingSelections(threadId: string, numPops: number = 1): void {
		const thread = this.state.allThreads[threadId]
		if (!thread) return

		const focusedMessageIdx = thread.state.focusedMessageIdx

		// set the selections to the proper value
		let selections: StagingSelectionItem[] = []
		let setSelections = (s: StagingSelectionItem[]) => { }

		if (focusedMessageIdx === undefined) {
			selections = thread.state.stagingSelections
			setSelections = (s: StagingSelectionItem[]) => this.setThreadState(threadId, { stagingSelections: s })
		} else {
			const message = thread.messages[focusedMessageIdx]
			if (message?.role !== 'user') return
			selections = message.state.stagingSelections
			setSelections = (s) => this.setThreadMessageState(threadId, focusedMessageIdx, { stagingSelections: s })
		}

		setSelections([
			...selections.slice(0, selections.length - numPops)
		])

	}

	popStagingSelections(numPops: number = 1): void {
		this.popThreadStagingSelections(this.state.currentThreadId, numPops)
	}

	// set message.state
	private _setCurrentMessageState(state: Partial<UserMessageState>, messageIdx: number): void {

		const threadId = this.state.currentThreadId
		const thread = this.state.allThreads[threadId]
		if (!thread) return

		this._setState({
			allThreads: {
				...this.state.allThreads,
				[threadId]: {
					...thread,
					messages: thread.messages.map((m, i) =>
						i === messageIdx && m.role === 'user' ? {
							...m,
							state: {
								...m.state,
								...state
							},
						} : m
					)
				}
			}
		})

	}

	// set thread.state
	private _setThreadState(threadId: string, state: Partial<ThreadType['state']>, doNotRefreshMountInfo?: boolean): void {
		const thread = this.state.allThreads[threadId]
		if (!thread) return

		this._setState({
			allThreads: {
				...this.state.allThreads,
				[thread.id]: {
					...thread,
					state: {
						...thread.state,
						...state
					}
				}
			}
		}, doNotRefreshMountInfo)

	}

	setThreadState(threadId: string, newState: Partial<ThreadType['state']>): void {
		this._setThreadState(threadId, newState)
	}

	getThreadMessageState(threadId: string, messageIdx: number): UserMessageState {
		const message = this.state.allThreads[threadId]?.messages?.[messageIdx]
		return message?.role === 'user' ? message.state : defaultMessageState
	}

	setThreadMessageState(threadId: string, messageIdx: number, newState: Partial<UserMessageState>): void {
		const thread = this.state.allThreads[threadId]
		const message = thread?.messages?.[messageIdx]
		if (!thread || message?.role !== 'user') {
			return
		}
		const messages = thread.messages.map((candidate, index) =>
			index === messageIdx && candidate.role === 'user'
				? { ...candidate, state: { ...candidate.state, ...newState } }
				: candidate,
		)
		this._setState({
			allThreads: {
				...this.state.allThreads,
				[threadId]: { ...thread, messages },
			},
		}, true)
	}

	setThreadFocusedMessageIdx(threadId: string, messageIdx: number | undefined): void {
		this._setThreadState(threadId, { focusedMessageIdx: messageIdx })
	}


	// closeCurrentStagingSelectionsInThread = () => {
	// 	const currThread = this.getCurrentThreadState()

	// 	// close all stagingSelections
	// 	const closedStagingSelections = currThread.stagingSelections.map(s => ({ ...s, state: { ...s.state, isOpened: false } }))

	// 	const newThread = currThread
	// 	newThread.stagingSelections = closedStagingSelections

	// 	this.setCurrentThreadState(newThread)

	// }

	// closeCurrentStagingSelectionsInMessage: IChatThreadService['closeCurrentStagingSelectionsInMessage'] = ({ messageIdx }) => {
	// 	const currMessage = this.getCurrentMessageState(messageIdx)

	// 	// close all stagingSelections
	// 	const closedStagingSelections = currMessage.stagingSelections.map(s => ({ ...s, state: { ...s.state, isOpened: false } }))

	// 	const newMessage = currMessage
	// 	newMessage.stagingSelections = closedStagingSelections

	// 	this.setCurrentMessageState(messageIdx, newMessage)

	// }



	getCurrentThreadState = () => {
		const currentThread = this.getCurrentThread()
		return currentThread.state
	}
	setCurrentThreadState = (newState: Partial<ThreadType['state']>) => {
		this._setThreadState(this.state.currentThreadId, newState)
	}

	// gets `staging` and `setStaging` of the currently focused element, given the index of the currently selected message (or undefined if no message is selected)

	getCurrentMessageState(messageIdx: number): UserMessageState {
		const currMessage = this.getCurrentThread()?.messages?.[messageIdx]
		if (!currMessage || currMessage.role !== 'user') return defaultMessageState
		return currMessage.state
	}
	setCurrentMessageState(messageIdx: number, newState: Partial<UserMessageState>) {
		const currMessage = this.getCurrentThread()?.messages?.[messageIdx]
		if (!currMessage || currMessage.role !== 'user') return
		this._setCurrentMessageState(newState, messageIdx)
	}

	// TODO list management

	getTodoList(threadId: string): TodoItem[] | undefined {
		return this.state.allThreads[threadId]?.todoList;
	}

	updateTodoStatus(threadId: string, todoId: string, status: TodoStatus): void {
		const thread = this.state.allThreads[threadId];
		if (!thread?.todoList) return;

		const todoIdx = thread.todoList.findIndex(t => t.id === todoId);
		if (todoIdx !== -1) {
			const newTodoList = applyTodoWrite(thread.todoList, [{ id: todoId, status }], true);
			if (todoListsEqual(normalizeTodoList(thread.todoList), newTodoList)) {
				return;
			}
			const newThreads = {
				...this.state.allThreads,
				[threadId]: {
					...thread,
					todoList: newTodoList,
					lastModified: new Date().toISOString(),
				}
			};
			this._setState({ allThreads: newThreads });
			this._onDidChangeThreadTodoList.fire({ threadId });
		}
	}

	// --- Plan draft + linked plan path ---

	getThreadPlanDraft(threadId: string): PlanDraft | undefined {
		return this.state.allThreads[threadId]?.planDraft;
	}

	setThreadPlanDraft(threadId: string, draft: PlanDraft | undefined): void {
		const thread = this.state.allThreads[threadId];
		if (!thread) return;
		// Reference equality — avoid spurious notifications / persistence.
		if (thread.planDraft === draft) return;
		const newThreads = {
			...this.state.allThreads,
			[threadId]: {
				...thread,
				planDraft: draft,
				lastModified: new Date().toISOString(),
			}
		};
		this._setState({ allThreads: newThreads });
		this._onDidChangeThreadPlanDraft.fire({ threadId });
	}

	clearThreadPlanDraft(threadId: string): void {
		const thread = this.state.allThreads[threadId];
		if (!thread || thread.planDraft === undefined) return;
		const { planDraft: _drop, ...rest } = thread;
		const newThreads = {
			...this.state.allThreads,
			[threadId]: {
				...rest,
				lastModified: new Date().toISOString(),
			}
		};
		this._setState({ allThreads: newThreads });
		this._onDidChangeThreadPlanDraft.fire({ threadId });
	}

	setLinkedPlanPath(threadId: string, path: string | null): void {
		const thread = this.state.allThreads[threadId];
		if (!thread) return;
		const current = thread.linkedPlanPath ?? null;
		if (current === path) return;
		const updated: ThreadType = path === null
			? (() => {
				const { linkedPlanPath: _drop, ...rest } = thread;
				return { ...rest, lastModified: new Date().toISOString() };
			})()
			: {
				...thread,
				linkedPlanPath: path,
				lastModified: new Date().toISOString(),
			};
		const newThreads = {
			...this.state.allThreads,
			[threadId]: updated,
		};
		this._setState({ allThreads: newThreads });
		this._onDidChangeThreadLinkedPlanPath.fire({ threadId });
	}

	clearLinkedPlanPath(threadId: string): void {
		this.setLinkedPlanPath(threadId, null);
	}

	// --- Thread todo list (setter for plan sync) ---

	private readonly _onDidChangeThreadTodoList = new Emitter<{ threadId: string }>();
	onDidChangeThreadTodoList: Event<{ threadId: string }> = this._onDidChangeThreadTodoList.event;

	setThreadTodoList(threadId: string, todos: TodoItem[]): void {
		const thread = this.state.allThreads[threadId];
		if (!thread) return;
		const newThreads = {
			...this.state.allThreads,
			[threadId]: {
				...thread,
				todoList: todos,
				lastModified: new Date().toISOString(),
			}
		};
		this._setState({ allThreads: newThreads });
		// Phase 1.3 fix: fire the dedicated todo-list event so subscribers (PlanTodoSyncService)
		// do not have to subscribe to onDidChangeCurrentThread and JSON-diff every state change.
		this._onDidChangeThreadTodoList.fire({ threadId });
	}

	getThreadTodoList(threadId: string): TodoItem[] | undefined {
		return this.state.allThreads[threadId]?.todoList;
	}

	setThreadTodoItemStatus(threadId: string, todoId: string, status: TodoStatus): void {
		const thread = this.state.allThreads[threadId];
		if (!thread?.todoList) return;
		const next = thread.todoList.map(t =>
			t.id === todoId ? { ...t, status } : t
		);
		// Reuse setThreadTodoList so the event fires exactly once and storage is updated.
		this.setThreadTodoList(threadId, next);
	}

	// --- Plan build state (in-memory, UI only) ---

	getPlanBuildState(threadId: string): PlanBuildState {
		return this._planBuildStateByThread.get(threadId) ?? 'idle';
	}

	setPlanBuildState(threadId: string, state: PlanBuildState): void {
		if (this._planBuildStateByThread.get(threadId) === state) return;
		this._planBuildStateByThread.set(threadId, state);
		this._onDidChangePlanBuildState.fire({ threadId });
	}



}

registerSingleton(IChatThreadService, ChatThreadService, InstantiationType.Eager);
