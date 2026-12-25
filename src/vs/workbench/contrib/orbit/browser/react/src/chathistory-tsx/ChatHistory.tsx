/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import { useState, useMemo, useEffect, useRef, useCallback, useDeferredValue } from 'react';
import { useIsDark, useAccessor, useChatThreadsState, useRunningThreadIds, useIsChatHistoryVisible, useAgentWorkspaceState } from '../util/services.js';
import '../styles.css';
import ErrorBoundary from '../sidebar-tsx/ErrorBoundary.js';
import { Archive, ChevronDown, ChevronLeft, FolderPlus, LayoutGrid, ListFilter, MessageSquarePlus, Search, X } from 'lucide-react';
import { ThreadType } from '../../../chatThreadService.js';
import { filterThreadsByWorkspaceId } from '../../../../common/agentWorkspaceHelpers.js';
import {
	AgentHistoryListPrefs,
	compareThreadsByOrdering,
	DEFAULT_AGENT_HISTORY_LIST_PREFS,
	groupThreads,
	parseAgentHistoryListPrefs,
} from '../../../../common/agentHistoryListHelpers.js';
import { searchChats } from '../../../../common/chatSearch.js';
import { AGENT_HISTORY_LIST_PREFS_STORAGE_KEY } from '../../../../common/storageKeys.js';
import { AgentChatHistoryFilterMenu } from '../agent-window-tsx/AgentChatHistoryFilterMenu.js';
import { AgentWorkspacePicker } from '../agent-window-tsx/AgentWorkspacePicker.js';
import { StorageScope, StorageTarget } from '../../../../../../../platform/storage/common/storage.js';
import { ThreadRow } from './ThreadRow.js';
import { useThreadActions } from './useThreadActions.js';

/** Rows shown at first, and added by each "Show more". */
const PAGE_SIZE = 40;

export const ChatHistory = ({ className, isAgentWindow = false }: { className?: string; isAgentWindow?: boolean }) => {
	const isDark = useIsDark();

	return (
		<div
			className={`@@void-scope ${isDark ? 'dark' : ''}`}
			style={{ width: '100%', height: '100%' }}
		>
			<div
				className={`
					w-full h-full
					bg-void-bg-2
					text-void-fg-0
				`}
			>
				<div className={`w-full h-full flex flex-col`}>
					<ErrorBoundary>
						<ChatHistoryContent inAgentWindow={isAgentWindow} />
					</ErrorBoundary>
				</div>
			</div>
		</div>
	);
};

const ChatHistoryContent = ({ inAgentWindow }: { inAgentWindow: boolean }) => {
	const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
	const [searchQuery, setSearchQuery] = useState('');
	const query = useDeferredValue(searchQuery.trim());
	const [isArchiveOpen, setIsArchiveOpen] = useState(false);
	const [filterMenuOpen, setFilterMenuOpen] = useState(false);
	const [workspacePickerOpen, setWorkspacePickerOpen] = useState(false);
	const [dismissedUnassignedBanner, setDismissedUnassignedBanner] = useState(false);
	const [collapsedGroups, setCollapsedGroups] = useState<Record<string, true>>({});
	const filterBtnRef = useRef<HTMLButtonElement>(null);
	const workspaceButtonRef = useRef<HTMLButtonElement>(null);

	const accessor = useAccessor();
	const chatThreadsService = accessor.get('IChatThreadService');
	const workspaceService = accessor.get('IAgentProjectWorkspaceService');
	const dialogService = accessor.get('IDialogService');
	const actions = useThreadActions({ inAgentWindow });
	const storageService = accessor.get('IStorageService');
	const agentWorkspaceState = useAgentWorkspaceState();

	const [listPrefs, setListPrefs] = useState<AgentHistoryListPrefs>(() => {
		try {
			return parseAgentHistoryListPrefs(
				storageService.get(AGENT_HISTORY_LIST_PREFS_STORAGE_KEY, StorageScope.APPLICATION),
			);
		} catch {
			return { ...DEFAULT_AGENT_HISTORY_LIST_PREFS };
		}
	});

	const updateListPrefs = useCallback((next: AgentHistoryListPrefs) => {
		setListPrefs(next);
		setVisibleCount(PAGE_SIZE);
		try {
			storageService.store(
				AGENT_HISTORY_LIST_PREFS_STORAGE_KEY,
				JSON.stringify(next),
				StorageScope.APPLICATION,
				StorageTarget.USER,
			);
		} catch {
			// Preference persistence is best-effort; list still updates in-memory.
		}
	}, [storageService]);

	const filterMode = listPrefs.filterMode;
	const effectiveListPrefs = inAgentWindow ? listPrefs : DEFAULT_AGENT_HISTORY_LIST_PREFS;

	const threadsState = useChatThreadsState();
	const { allThreads } = threadsState;
	const currentThreadId = inAgentWindow ? threadsState.agentWindowThreadId : threadsState.currentThreadId;

	const runningThreadIds = useRunningThreadIds();
	const composerWorkspacePickerAvailable = inAgentWindow
		&& currentThreadId != null
		&& !!allThreads?.[currentThreadId]
		&& allThreads[currentThreadId].messages.length === 0;

	useEffect(() => {
		if (!inAgentWindow) {
			setFilterMenuOpen(false);
			setWorkspacePickerOpen(false);
		}
	}, [inAgentWindow]);

	useEffect(() => {
		// The landing-page composer owns command-triggered picker requests while
		// mounted. For active threads, this always-mounted compact history control
		// is the fallback host. The service request is one-shot, so only one portal
		// opens even as the composer and history update across a thread transition.
		if (!inAgentWindow || composerWorkspacePickerAvailable) {
			return;
		}
		const openRequestedPicker = () => {
			if (workspaceService.consumePendingOpenPicker()) {
				setFilterMenuOpen(false);
				setWorkspacePickerOpen(true);
			}
		};
		openRequestedPicker();
		const disposable = workspaceService.onDidRequestOpenPicker(openRequestedPicker);
		return () => disposable.dispose();
	}, [inAgentWindow, composerWorkspacePickerAvailable, workspaceService]);

	// Handle new thread creation — attach agent workspace when in Agents window
	const handleNewThread = () => {
		try {
			if (inAgentWindow) {
				chatThreadsService.openNewThread({
					agentWorkspaceId: workspaceService.getState().activeWorkspaceId,
					forceNew: true,
				});
				void chatThreadsService.focusSelectedChat(true);
			} else {
				chatThreadsService.openNewThread({ forceNew: true });
				void chatThreadsService.focusSelectedChat(false);
			}
		} catch (error) {
			console.error('Error creating new thread:', error);
		}
	};

	// Every chat this window can show, newest first
	const threadsInScope = useMemo<ThreadType[]>(() => {
		let threads = Object.values(allThreads ?? {}).filter((t): t is ThreadType => !!t && t.sessionKind !== 'side-chat' && t.messages.length > 0);
		// Agent window: scope by workspace (main IDE shows all threads unchanged)
		if (inAgentWindow) {
			threads = filterThreadsByWorkspaceId(threads, agentWorkspaceState.activeWorkspaceId, filterMode);
		}
		return threads.sort((a, b) => compareThreadsByOrdering(a, b, effectiveListPrefs.ordering));
	}, [allThreads, inAgentWindow, agentWorkspaceState.activeWorkspaceId, filterMode, effectiveListPrefs.ordering]);
	const archivedCount = useMemo(() => threadsInScope.filter(t => t.archivedAt).length, [threadsInScope]);
	const sortedThreads = useMemo(() => threadsInScope.filter(t => !!t.archivedAt === isArchiveOpen), [threadsInScope, isArchiveOpen]);
	// A search covers archived chats too
	const hits = useMemo(() => query ? searchChats(threadsInScope, query) : [], [threadsInScope, query]);

	useEffect(() => {
		if (archivedCount === 0) { setIsArchiveOpen(false); }
	}, [archivedCount]);

	const openThread = useCallback(async (thread: ThreadType) => {
		try {
			// Only the Agents (auxiliary) window should mutate its own workspace
			// selection from a thread click. The main IDE sidebar must NOT silently
			// switch the agent workspace behind the user's back — an IDE click is a
			// browse action, not a workspace-switch command. S1/#13.
			const current = workspaceService.getState().activeWorkspaceId;
			const next = thread.agentWorkspaceId;
			if (inAgentWindow && next !== undefined && current !== next) {
				// Match AgentWorkspacePicker: confirm before leaving a workspace
				// that still has a running (or background) agent.
				if (chatThreadsService.hasRunningThreadInWorkspace(current)) {
					const { confirmed } = await dialogService.confirm({
						type: 'warning',
						message: 'An agent is still running in this workspace.',
						detail: 'Switching will leave it running in the background and open a new agent in the selected workspace.',
						primaryButton: 'Switch Anyway',
						cancelButton: 'Stay',
					});
					if (!confirmed) { return; }
				}
				workspaceService.setActiveWorkspace(next);
			}
			chatThreadsService.switchToThread(thread.id, {
				inAgentWindow,
				adoptWorkspaceId: inAgentWindow ? workspaceService.getState().activeWorkspaceId : undefined,
			});
		} catch (error) {
			console.error('Error switching thread:', error);
		}
	}, [chatThreadsService, dialogService, inAgentWindow, workspaceService]);

	const unassignedCount = useMemo(() => {
		if (!inAgentWindow || !allThreads) {
			return 0;
		}
		return filterThreadsByWorkspaceId(
			(Object.values(allThreads) as ThreadType[]).filter(t => t && t.sessionKind !== 'side-chat' && t.messages.length > 0),
			agentWorkspaceState.activeWorkspaceId,
			'unassigned',
		).length;
	}, [allThreads, inAgentWindow, agentWorkspaceState.activeWorkspaceId]);

	// Group sorted threads by the selected grouping mode
	const { order: groupOrder, groups: groupedThreads } = useMemo(() => {
		return groupThreads(sortedThreads, effectiveListPrefs.grouping, agentWorkspaceState.workspaces);
	}, [sortedThreads, effectiveListPrefs.grouping, agentWorkspaceState.workspaces]);

	// Flatten visible threads in group order, respecting visibleCount and collapsed sections
	const visibleGrouped = useMemo<Record<string, ThreadType[]>>(() => {
		const result: Record<string, ThreadType[]> = {};
		let remaining = visibleCount;
		for (const bucket of groupOrder) {
			if (remaining <= 0) break;
			const threads = groupedThreads[bucket];
			if (!threads || threads.length === 0) continue;
			if (effectiveListPrefs.grouping !== 'none' && collapsedGroups[bucket]) {
				result[bucket] = [];
				continue;
			}
			const visibleInBucket = threads.slice(0, remaining);
			result[bucket] = visibleInBucket;
			remaining -= visibleInBucket.length;
		}
		return result;
	}, [groupedThreads, groupOrder, visibleCount, collapsedGroups, effectiveListPrefs.grouping]);
	const firstVisibleBucket = groupOrder.find(bucket => {
		const threads = groupedThreads[bucket];
		return !!threads && threads.length > 0;
	});

	const canCollapseAll = effectiveListPrefs.grouping !== 'none'
		&& groupOrder.some(key => (groupedThreads[key]?.length ?? 0) > 0 && !collapsedGroups[key]);

	const handleCollapseAll = useCallback(() => {
		const next: Record<string, true> = {};
		for (const key of groupOrder) {
			if ((groupedThreads[key]?.length ?? 0) > 0) {
				next[key] = true;
			}
		}
		setCollapsedGroups(next);
	}, [groupOrder, groupedThreads]);

	const toggleGroupCollapsed = useCallback((key: string) => {
		if (effectiveListPrefs.grouping === 'none' || !key) {
			return;
		}
		setCollapsedGroups(prev => {
			if (prev[key]) {
				const next = { ...prev };
				delete next[key];
				return next;
			}
			return { ...prev, [key]: true };
		});
	}, [effectiveListPrefs.grouping]);

	// Drop collapsed keys that no longer exist when grouping/filter changes
	useEffect(() => {
		setCollapsedGroups(prev => {
			const keys = new Set(groupOrder);
			let changed = false;
			const next: Record<string, true> = {};
			for (const key of Object.keys(prev)) {
				if (keys.has(key)) {
					next[key] = true;
				} else {
					changed = true;
				}
			}
			return changed ? next : prev;
		});
	}, [groupOrder]);

	const historyActions = inAgentWindow ? (
		<div className="agent-history-section-actions" role="toolbar" aria-label="Chat history actions">
			<button
				ref={filterBtnRef}
				type="button"
				className={`agent-history-icon-btn${filterMenuOpen ? ' active' : ''}`}
				aria-label="Organize chat history"
				aria-haspopup="menu"
				aria-expanded={filterMenuOpen}
				data-tooltip-id="void-tooltip"
				data-tooltip-place="top"
				data-tooltip-content="Organize"
				onClick={() => {
					setWorkspacePickerOpen(false);
					setFilterMenuOpen(open => !open);
				}}
			>
				<ListFilter size={14} strokeWidth={1.75} aria-hidden />
			</button>
			<button
				ref={workspaceButtonRef}
				type="button"
				className={`agent-history-icon-btn agent-history-workspace-btn${workspacePickerOpen ? ' active' : ''}`}
				aria-label="Open workspace"
				aria-haspopup="dialog"
				aria-expanded={workspacePickerOpen}
				data-tooltip-id="void-tooltip"
				data-tooltip-place="top"
				data-tooltip-content="Open Workspace"
				onClick={() => {
					setFilterMenuOpen(false);
					setWorkspacePickerOpen(open => !open);
				}}
			>
				<FolderPlus size={15} strokeWidth={1.75} aria-hidden />
			</button>
		</div>
	) : null;
	const historyOverlays = inAgentWindow ? (
		<>
			<AgentChatHistoryFilterMenu
				open={filterMenuOpen}
				onClose={() => setFilterMenuOpen(false)}
				prefs={listPrefs}
				onChangePrefs={updateListPrefs}
				onCollapseAll={handleCollapseAll}
				canCollapseAll={canCollapseAll}
				anchorRef={filterBtnRef}
			/>
			<AgentWorkspacePicker
				open={workspacePickerOpen}
				onClose={() => setWorkspacePickerOpen(false)}
				anchorRef={workspaceButtonRef}
			/>
		</>
	) : null;

	const hasMoreThreads = useMemo(() => {
		let available = 0;
		let shown = 0;
		for (const key of groupOrder) {
			if (effectiveListPrefs.grouping !== 'none' && collapsedGroups[key]) {
				continue;
			}
			available += groupedThreads[key]?.length ?? 0;
			shown += visibleGrouped[key]?.length ?? 0;
		}
		return available > shown;
	}, [groupOrder, groupedThreads, visibleGrouped, collapsedGroups, effectiveListPrefs.grouping]);

	const isSearching = query.length > 0;
	const showWorkspaceBadge = inAgentWindow && filterMode === 'all';

	const badgeOf = (thread: ThreadType): string | undefined => isSearching && thread.archivedAt ? 'Archived'
		: !showWorkspaceBadge ? undefined
			: thread.agentWorkspaceId ? (agentWorkspaceState.workspaces[thread.agentWorkspaceId]?.name ?? 'Workspace')
				: thread.agentWorkspaceId === null ? 'No Repo' : 'Unassigned';
	const row = (thread: ThreadType, hit?: typeof hits[number]) => (
		<ThreadRow
			key={thread.id}
			thread={thread}
			isRunning={runningThreadIds[thread.id]}
			isActive={currentThreadId === thread.id}
			actions={actions}
			onOpen={openThread}
			query={hit?.inTitle ? query : undefined}
			snippet={hit?.snippet}
			badge={badgeOf(thread)}
		/>
	);

	return (
		<div className="flex flex-col h-full relative" data-chat-list>
			<ChatHistoryTopBar inAgentWindow={inAgentWindow} />
			<ChatHistoryHeader
				onNewThread={handleNewThread}
				searchQuery={searchQuery}
				setSearchQuery={query => { setSearchQuery(query); setVisibleCount(PAGE_SIZE); }}
				inAgentWindow={inAgentWindow}
			/>

			{inAgentWindow && unassignedCount > 0 && !dismissedUnassignedBanner && filterMode !== 'unassigned' && (
				<div className="agent-history-unassigned-banner">
					{unassignedCount === 1 ? '1 chat belongs' : `${unassignedCount} chats belong`} to no workspace, such as chats from the editor.{' '}
					<button
						type="button"
						className="underline opacity-90"
						onClick={() => updateListPrefs({ ...listPrefs, filterMode: 'unassigned' })}
					>
						Show
					</button>
					{' · '}
					<button
						type="button"
						className="underline opacity-70"
						onClick={() => setDismissedUnassignedBanner(true)}
					>
						Dismiss
					</button>
				</div>
			)}

			<div className="flex-1 overflow-y-auto overflow-x-hidden">
				{inAgentWindow && !isSearching && sortedThreads.length === 0 && (
					<div className="agent-history-section-toolbar agent-history-section-toolbar--empty">
						{historyActions}
					</div>
				)}
				{isArchiveOpen && !isSearching && (
					<button type="button" className="@@orbit-chat-subhead" onClick={() => setIsArchiveOpen(false)}>
						<ChevronLeft size={14} strokeWidth={1.75} aria-hidden />
						<span>Archived</span>
					</button>
				)}
				{isSearching ? (
					<div className="flex flex-col w-full select-none pb-2">
						{hits.slice(0, visibleCount).map(hit => row(hit.thread, hit))}
						{hits.length > visibleCount && <button type="button" className="@@orbit-chat-more" onClick={() => setVisibleCount(n => n + PAGE_SIZE)}>Show more</button>}
						{hits.length === 0 && <div className="@@orbit-chat-empty">
							<p>No chats match “{query}”</p>
							<button type="button" className="@@orbit-chat-link" onClick={() => setSearchQuery('')}>Clear search</button>
						</div>}
					</div>
				) : sortedThreads.length === 0 ? (
					<div className="@@orbit-chat-empty">
						<p>No chats yet</p>
						<button type="button" className="@@orbit-chat-link" onClick={handleNewThread}>Start a new agent</button>
					</div>
				) : (
					<div className="flex flex-col w-full select-none pb-2">
						{groupOrder.map((bucket, groupIdx) => {
							const allInBucket = groupedThreads[bucket] ?? [];
							if (allInBucket.length === 0) return null;
							const isCollapsed = effectiveListPrefs.grouping !== 'none' && !!collapsedGroups[bucket];
							const threadsInBucket = isCollapsed ? [] : (visibleGrouped[bucket] ?? []);
							// Skip groups that are past the "More" pagination window (unless collapsed,
							// so Collapse All still reveals every section header).
							if (!isCollapsed && threadsInBucket.length === 0) return null;
							const showHeader = effectiveListPrefs.grouping !== 'none' && bucket !== '';
							const isFirstActionsBucket = inAgentWindow && bucket === firstVisibleBucket;
							return (
								<div key={bucket || 'flat'} className="flex flex-col">
									{(showHeader || isFirstActionsBucket) && (
										<div className={`agent-history-bucket-header ${isFirstActionsBucket ? 'agent-history-bucket-header--with-actions' : ''}`}>
											{showHeader ? (
												<button
													type="button"
													className={`
														agent-history-bucket-toggle
														text-[12px] text-[var(--vscode-descriptionForeground)]
														px-3 mx-1 pb-1 select-none
														${isFirstActionsBucket ? 'pt-1' : groupIdx === 0 ? 'pt-2' : 'pt-4'}
													`}
													aria-expanded={!isCollapsed}
													onClick={() => toggleGroupCollapsed(bucket)}
												>
													<ChevronDown
														size={12}
														strokeWidth={2}
														aria-hidden
														className={`agent-history-bucket-chevron${isCollapsed ? ' collapsed' : ''}`}
													/>
													<span>{bucket}</span>
													{isCollapsed && (
														<span className="agent-history-bucket-count">{allInBucket.length}</span>
													)}
												</button>
											) : (
												<div className={`${isFirstActionsBucket ? 'pt-1' : 'pt-2'} px-3 mx-1 pb-1`} />
											)}
											{isFirstActionsBucket ? historyActions : null}
										</div>
									)}
									{threadsInBucket.map(thread => row(thread))}
								</div>
							);
						})}

						{hasMoreThreads && <button type="button" className="@@orbit-chat-more" onClick={() => setVisibleCount(n => n + PAGE_SIZE)}>Show more</button>}
					</div>
				)}
			</div>
			{archivedCount > 0 && !isArchiveOpen && !isSearching && (
				<button type="button" className="@@orbit-chat-subhead" onClick={() => setIsArchiveOpen(true)}>
					<Archive size={14} strokeWidth={1.75} aria-hidden />
					<span>Archived</span>
					<span className="@@orbit-chat-count">{archivedCount}</span>
				</button>
			)}
			{actions.noticeBar}
			{historyOverlays}
		</div>
	);
};

const ChatHistoryTopBar = ({ inAgentWindow }: { inAgentWindow: boolean }) => {
	const accessor = useAccessor();
	const commandService = accessor.get('ICommandService');
	const agentWindowService = accessor.get('IAgentWindowService');
	const isChatHistoryVisible = useIsChatHistoryVisible();

	const handleToggle = () => {
		if (inAgentWindow) {
			agentWindowService.toggleSidebar();
			return;
		}
		commandService.executeCommand('workbench.action.toggleChatHistory');
	};

	if (inAgentWindow) {
		return null;
	}

	return (
		<div className="@@chat-history-topbar">
			<button
				type="button"
				onClick={handleToggle}
				aria-label="Toggle Chat History"
				data-tooltip-id="void-tooltip"
				data-tooltip-place="bottom"
				data-tooltip-content={isChatHistoryVisible ? 'Hide Chat History' : 'Show Chat History'}
				className={`@@chat-history-toggle ${isChatHistoryVisible ? '@@chat-history-toggle-off' : ''}`}
			/>
		</div>
	);
};

// Header component with controls (search + new agent button)
const ChatHistoryHeader = ({
	onNewThread,
	searchQuery,
	setSearchQuery,
	inAgentWindow,
}: {
	onNewThread: () => void;
	searchQuery: string;
	setSearchQuery: (query: string) => void;
	inAgentWindow: boolean;
}) => {
	const accessor = useAccessor();
	const commandService = accessor.get('ICommandService');
	const keybindingService = accessor.get('IKeybindingService');

	const newThreadKeybindLabel = keybindingService.lookupKeybinding('void.cmdShiftL')?.getLabel();

	const handleCustomize = () => {
		try { commandService.executeCommand('workbench.action.openVoidCustomize'); }
		catch (error) { console.error('Error opening Customize:', error); }
	};

	return (
		<div className="flex flex-col gap-0.5 mb-1 flex-shrink-0 p-3 pb-2">
			<ChatSearchInput value={searchQuery} onChange={setSearchQuery} className="mb-1.5" />

			{/* New Agent Row */}
			<button
				type="button"
				onClick={onNewThread}
				className={`
					w-full py-1.5 px-2 rounded-md
					hover:bg-[var(--vscode-list-hoverBackground)]
					text-[13px] text-void-fg-0 transition-colors
					flex items-center gap-2 opacity-85 hover:opacity-100
				`}
			>
				<MessageSquarePlus size={14} className="flex-shrink-0" />
				<span className="flex-1 text-left">New Agent</span>
				{newThreadKeybindLabel && (
					<kbd className="@@orbit-chat-kbd">{newThreadKeybindLabel}</kbd>
				)}
			</button>

			{/* Customize Row (main window only) */}
			{!inAgentWindow && (
				<button
					onClick={handleCustomize}
					className={`
						chat-history-customize
						w-full py-1.5 px-2 rounded-md
						hover:bg-[var(--vscode-list-hoverBackground)]
						text-[13px] text-void-fg-0 transition-colors
						flex items-center gap-2 opacity-85 hover:opacity-100
					`}
				>
					<LayoutGrid size={14} className="flex-shrink-0" />
					<span className="flex-1 text-left">Customize</span>
				</button>
			)}
		</div>
	);
};

/** Escape clears it, Down moves into the results, Enter opens the first one. */
export const ChatSearchInput = ({ value, onChange, className = '', inputRef }: { value: string; onChange: (value: string) => void; className?: string; inputRef?: React.Ref<HTMLInputElement> }) => (
	<div className={`@@orbit-chat-search ${className}`}>
		<Search size={14} strokeWidth={1.75} aria-hidden />
		<input
			ref={inputRef}
			type="text"
			placeholder="Search chats"
			aria-label="Search chats"
			className="@@chat-history-search-input"
			value={value}
			onChange={e => onChange(e.target.value)}
			onKeyDown={e => {
				const firstRow = () => e.currentTarget.closest('[data-chat-list]')?.querySelector<HTMLElement>('[data-chat-row]');
				if (e.key === 'Escape' && value) { onChange(''); e.stopPropagation(); }
				else if (e.key === 'ArrowDown') { firstRow()?.focus(); }
				else if (e.key === 'Enter' && value && !e.nativeEvent.isComposing) { firstRow()?.click(); }
				else { return; }
				e.preventDefault();
			}}
		/>
		{value && (
			<button type="button" className="@@orbit-chat-icon-btn" aria-label="Clear search" onClick={() => onChange('')}>
				<X size={14} strokeWidth={1.75} aria-hidden />
			</button>
		)}
	</div>
);
