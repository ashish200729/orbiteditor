/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import { generateUuid } from '../../../../base/common/uuid.js';
import { formatAnswersForLLM } from './askQuestionToolHelpers.js';
import { ChatMessage, ToolMessage } from './chatThreadServiceTypes.js';
import { InternalToolInfo, isABuiltinToolName, isLLMHiddenBuiltinToolName, isMCPToolReadOnly, readOnlyToolNames, resolveBuiltinToolNameLoose } from './prompt/prompts.js';
import { RawToolCallObj } from './sendLLMMessageTypes.js';
import { getSubAgent } from './subAgentRegistry.js';
import { BuiltinToolCallParams, ToolName } from './toolsServiceTypes.js';

// Decisions of the agent loop, kept free of services so tests can reach them.
// Invariant they protect: when a turn ends, no tool message is left `running_now`, and a
// `tool_request` only survives while the thread is waiting for the user to answer it.

export type ToolRequestMessage = ToolMessage<ToolName> & { type: 'tool_request' };

export const TOOL_REJECTED_TEXT = 'Tool call was rejected by the user.';
export const TOOL_INTERRUPTED_TEXT = 'Tool call was interrupted by the user.';
export const TOOL_LOST_TEXT = 'Tool call was interrupted because the editor window closed or reloaded before it finished.';

export type ClassifiedToolCalls = {
	/** Read-only calls that may run at the same time. */
	parallel: RawToolCallObj[];
	/** Everything that can change state. Runs one at a time, in the order the model gave. */
	sequential: RawToolCallObj[];
	/** Names that are neither builtin nor MCP. */
	unknown: RawToolCallObj[];
	/** Builtin tools the model is no longer told about. */
	hidden: RawToolCallObj[];
};

export function classifyToolCalls(toolCalls: readonly RawToolCallObj[], mcpTools: readonly InternalToolInfo[] | undefined): ClassifiedToolCalls {
	const mcpToolByName = new Map((mcpTools ?? []).map(t => [t.name, t]));
	const out: ClassifiedToolCalls = { parallel: [], sequential: [], unknown: [], hidden: [] };
	const seenIds = new Set<string>();
	for (const rawCall of toolCalls) {
		if (!rawCall.name?.trim()) { continue; }
		// Results are matched to calls by id. Some providers omit ids or repeat them inside one response.
		const call = rawCall.id && !seenIds.has(rawCall.id) ? rawCall : { ...rawCall, id: generateUuid() };
		seenIds.add(call.id);
		const mcpTool = mcpToolByName.get(call.name);
		if (mcpTool) {
			(isMCPToolReadOnly(mcpTool) ? out.parallel : out.sequential).push(call);
			continue;
		}
		if (!isABuiltinToolName(call.name)) {
			out.unknown.push(call);
			continue;
		}
		if (isLLMHiddenBuiltinToolName(call.name)) {
			out.hidden.push(call);
			continue;
		}
		const isReadOnly = readOnlyToolNames.includes(call.name) || isReadOnlySubAgentCall(call);
		(isReadOnly ? out.parallel : out.sequential).push(call);
	}
	return out;
}

function isReadOnlySubAgentCall(call: RawToolCallObj): boolean {
	if (resolveBuiltinToolNameLoose(call.name) !== 'task') { return false; }
	const agentType = typeof call.rawParams.subagent_type === 'string' ? call.rawParams.subagent_type.trim() : '';
	return !!agentType && getSubAgent(agentType)?.permissionMode === 'read_only';
}

/** Index of the first message of the current tool batch (just after the assistant message that opened it). */
function currentBatchStart(messages: readonly ChatMessage[]): number {
	for (let i = messages.length - 1; i >= 0; i--) {
		if (messages[i].role === 'assistant') { return i + 1; }
	}
	return 0;
}

/** The earliest tool of the current batch that still waits for the user, if any. */
export function firstPendingToolRequest(messages: readonly ChatMessage[]): ToolRequestMessage | undefined {
	for (let i = currentBatchStart(messages); i < messages.length; i++) {
		const m = messages[i];
		if (m.role === 'tool' && m.type === 'tool_request') { return m; }
	}
	return undefined;
}

/** Resolves one unfinished tool message to its final state. */
function settleToolMessage(m: ToolMessage<ToolName>, runningText: string): ToolMessage<ToolName> {
	if (m.type === 'running_now') {
		return { ...m, type: 'rejected', result: null, content: runningText };
	}
	if (m.type === 'tool_request' && m.name === 'AskQuestion') {
		const params = m.params as BuiltinToolCallParams['AskQuestion'];
		return {
			...m,
			type: 'success',
			result: { answers: [], wasSkipped: true },
			content: formatAnswersForLLM(params.title, params.questions, [], true),
		} as ToolMessage<ToolName>;
	}
	if (m.type === 'tool_request') {
		return { ...m, type: 'rejected', result: null, content: TOOL_REJECTED_TEXT };
	}
	return m;
}

/**
 * Resolves every unfinished tool message. Returns the same array when there was nothing to do.
 * `keepPendingRequests` leaves the requests of the current batch, so a reloaded window can still answer them.
 */
export function settleUnfinishedTools(messages: ChatMessage[], opts?: { runningText?: string; keepPendingRequests?: boolean }): ChatMessage[] {
	const batchStart = opts?.keepPendingRequests ? currentBatchStart(messages) : messages.length;
	let changed = false;
	const next = messages.map((m, i) => {
		if (m.role !== 'tool' || (m.type !== 'running_now' && m.type !== 'tool_request')) { return m; }
		if (m.type === 'tool_request' && i >= batchStart) { return m; }
		changed = true;
		return settleToolMessage(m, opts?.runningText ?? TOOL_INTERRUPTED_TEXT);
	});
	return changed ? next : messages;
}

/** The slice of streamed output that has to be written to the transcript when a response is cut short. */
export type PartialLLMResponse = {
	displayContentSoFar: string;
	reasoningSoFar: string;
	toolCallSoFar: RawToolCallObj | null;
	toolCallsSoFar: RawToolCallObj[] | null;
};

export function messagesOfPartialResponse(partial: PartialLLMResponse, mcpServerOfTool: (toolName: string) => string | undefined): ChatMessage[] {
	const { displayContentSoFar, reasoningSoFar, toolCallSoFar, toolCallsSoFar } = partial;
	const tools = toolCallsSoFar?.length ? toolCallsSoFar : toolCallSoFar ? [toolCallSoFar] : [];
	if (!displayContentSoFar && !reasoningSoFar && tools.length === 0) { return []; }
	return [
		{ role: 'assistant', displayContent: displayContentSoFar, reasoning: reasoningSoFar, anthropicReasoning: null },
		...tools.map((tc): ChatMessage => ({ role: 'interrupted_streaming_tool', name: tc.name, mcpServerName: mcpServerOfTool(tc.name) })),
	];
}

/** A compaction summary only describes messages before `throughMessageIdx`. Cutting into that range makes it wrong. */
export function isCompactionValidAfterCut(compaction: { throughMessageIdx: number } | undefined, keptMessageCount: number): boolean {
	return !!compaction && keptMessageCount > compaction.throughMessageIdx;
}

/** Copies of a transcript never share a live tool state with the original. */
export function messagesForFork(messages: readonly ChatMessage[], throughIdx: number): ChatMessage[] {
	let end = Math.min(throughIdx, messages.length - 1);
	// a tool call and its result belong together: keep the tools that directly follow the chosen message
	if (messages[end]?.role === 'assistant' || messages[end]?.role === 'tool') {
		while (messages[end + 1]?.role === 'tool') { end += 1; }
	}
	return settleUnfinishedTools(messages.slice(0, end + 1));
}
