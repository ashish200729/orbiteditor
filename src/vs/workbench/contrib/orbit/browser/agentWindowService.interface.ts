/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import { Event } from '../../../../base/common/event.js';
import { IDisposable } from '../../../../base/common/lifecycle.js';
import { RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import type { TextQuoteAttachment } from '../common/chatThreadServiceTypes.js';

/** True while the Agents window has focus. Scopes its shortcuts so they never shadow the IDE's. */
export const AgentWindowFocusedContext = new RawContextKey<boolean>('orbitAgentsWindowFocused', false);

/** Commands that act inside the Agents window. */
export const enum AgentWindowCommand {
	NewAgent = 'orbit.agents.newAgent',
	NextAgent = 'orbit.agents.nextAgent',
	PreviousAgent = 'orbit.agents.previousAgent',
	ToggleList = 'orbit.agents.toggleList',
	ToggleWorkspace = 'orbit.agents.toggleWorkspace',
	FocusComposer = 'orbit.agents.focusComposer',
	OpenChanges = 'orbit.agents.openChanges',
	OpenTerminal = 'orbit.agents.openTerminal',
	OpenFiles = 'orbit.agents.openFiles',
	OpenBrowser = 'orbit.agents.openBrowser',
}

export const IAgentWindowService = createDecorator<IAgentWindowService>('agentWindowService');

/** Kinds of panel the agents-window workspace column can host (mirrors PanelKind
 *  in the React workspaceTypes; kept as a string union so this platform-side file
 *  does not depend on the React bundle). */
export type WorkspacePanelKind = 'changes' | 'terminal' | 'files' | 'browser' | 'sideChat';

export interface WorkspacePanelRequest {
	kind: WorkspacePanelKind;
	resource?: string;
	sideChat?: { parentThreadId: string; initialQuotes?: TextQuoteAttachment[] };
}

export interface IAgentWindowService {
	readonly _serviceBrand: undefined;

	/** Fires whenever the window opens or closes (used to sync the main-window pill active state). */
	readonly onDidChangeState: Event<void>;

	/**
	 * Fires when something (e.g. the chat composer's browser button) asks the
	 * agents window to open a panel in its right-side workspace column. The
	 * React `AgentWorkspace` listens and opens/focuses the tab.
	 */
	readonly onDidRequestWorkspacePanel: Event<WorkspacePanelRequest>;

	/**
	 * Fires with `true` when the user starts dragging a pane divider and `false`
	 * when the last active drag ends. Native surfaces (the browser panel's
	 * WebContentsView) paint above all HTML and swallow pointer events, so they
	 * hide for the duration of a drag — otherwise the drag stalls as soon as the
	 * pointer crosses into the native view.
	 */
	readonly onDidChangeLayoutDrag: Event<boolean>;

	/** True while the standalone agents window is open. */
	isOpen(): boolean;

	/** Open the agents window, or focus it if already open. */
	open(): Promise<void>;

	/** Bring focus back to the main IDE window (the "IDE" button). */
	focusMainWindow(): Promise<void>;

	/** Bring a chat on screen in the window it belongs to, opening the Agents window if needed. */
	showThread(threadId: string): Promise<void>;

	/** Select a chat in the Agents window, switching project with it. Other agents keep running. */
	selectThread(threadId: string): void;

	/** Start an empty chat in the selected project (not in a worktree another agent works in). */
	newAgent(): void;

	/** Select the agent after (1) or before (-1) the current one, in the order of the list. */
	selectAdjacentAgent(delta: 1 | -1): void;

	/** Agents with something the user has not seen; shown in the window title. */
	setAttentionCount(count: number): void;

	/** Toggle the local (agent-window-only) chat-history sidebar. */
	toggleSidebar(): void;

	/** Toggle the right-side workspace pane (Changes / Terminal / File / Browser). */
	toggleWorkspace(): void;

	/**
	 * Open (or focus) a panel in the agents window's right-side workspace column.
	 * Ensures the workspace is visible first. No-op when the window is closed.
	 * For `browser`, `resource` is the initial URL.
	 */
	requestWorkspacePanel(kind: WorkspacePanelKind, resource?: string, sideChat?: WorkspacePanelRequest['sideChat']): void;
	/** Track unsent side-chat draft/quote state for aggregate window-close confirmation. */
	setSideChatDirty(threadId: string, dirty: boolean): void;
	isSideChatDirty(threadId: string): boolean;

	/**
	 * Drain panel requests that were fired while nothing was subscribed yet
	 * (the React workspace mounts asynchronously after the window opens; an
	 * early MCP `agentOpenTab` would otherwise be silently lost and time out).
	 * Called once by `AgentWorkspace` right after it subscribes.
	 */
	consumePendingWorkspacePanelRequests(): WorkspacePanelRequest[];

	/**
	 * Fires when the built-in browser MCP asks to focus an agents-window browser
	 * view (by native view id). React activates the hosting workspace tab.
	 */
	readonly onDidRequestSelectBrowserView: Event<{ browserViewId: string; workspaceTabId: string }>;

	/** Register a native browser view owned by a workspace browser tab. */
	registerBrowserView(browserViewId: string, workspaceTabId: string): IDisposable;

	/** Resolve the workspace tab that hosts a native browser view id. */
	findWorkspaceTabForBrowserView(browserViewId: string): string | undefined;

	/** Returns the agents pop-out window id while open, else undefined. */
	getAuxiliaryWindowId(): number | undefined;
	/** Returns the agents pop-out DOM window while open, else undefined. */
	getAuxiliaryDomWindow(): Window | undefined;
}
