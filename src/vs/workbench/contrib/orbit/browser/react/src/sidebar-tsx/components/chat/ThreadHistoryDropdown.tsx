/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { MessageSquarePlus } from 'lucide-react';
import { compareThreadsByOrdering, groupThreads } from '../../../../../../common/agentHistoryListHelpers.js';
import { searchChats } from '../../../../../../common/chatSearch.js';
import { ThreadType } from '../../../../../chatThreadService.js';
import { ChatSearchInput } from '../../../chathistory-tsx/ChatHistory.js';
import { ThreadRow } from '../../../chathistory-tsx/ThreadRow.js';
import { useThreadActions } from '../../../chathistory-tsx/useThreadActions.js';
import { focusInConnectedWindow } from '../../../util/helpers.js';
import { useAccessor, useChatThreadsState, useIsDark, useRunningThreadIds } from '../../../util/services.js';
import { getConnectedDocument } from '../../contexts/ConnectedWindowContext.js';

const MAX_ROWS = 50;

/** The chat list behind the history button, for when the history panel is closed. */
export const ThreadHistoryDropdown = ({ onClose }: { onClose: () => void }) => {
	const isDark = useIsDark();
	const hostRef = useRef<HTMLDivElement>(null);
	const [isOpen, setIsOpen] = useState(false);

	// The workbench shows and hides the container. While it is hidden there is nothing to keep up to date.
	useEffect(() => {
		const host = hostRef.current;
		if (!host) { return; }
		const observer = new ResizeObserver(() => setIsOpen(host.getClientRects().length > 0));
		observer.observe(host);
		return () => observer.disconnect();
	}, []);

	return (
		<div ref={hostRef} className={`@@void-scope ${isDark ? 'dark' : ''}`} style={{ width: 320 }}>
			{isOpen && <DropdownContent onClose={onClose} />}
		</div>
	);
};

const DropdownContent = ({ onClose }: { onClose: () => void }) => {
	const [search, setSearch] = useState('');
	const query = useDeferredValue(search.trim());
	const searchInputRef = useRef<HTMLInputElement>(null);
	const dropdownRef = useRef<HTMLDivElement>(null);

	const chatThreadsService = useAccessor().get('IChatThreadService');
	const { allThreads, currentThreadId } = useChatThreadsState();
	const runningThreadIds = useRunningThreadIds();
	const actions = useThreadActions();

	useEffect(() => focusInConnectedWindow(searchInputRef.current), []);

	// Close on outside click and Escape. Bound to the document the dropdown is painted in,
	// otherwise clicks in a pop-out never reach the listener. The menu of a row is not "outside".
	useEffect(() => {
		const doc = getConnectedDocument(dropdownRef.current);
		const onMouseDown = (e: MouseEvent) => {
			const target = e.target as HTMLElement;
			if (!dropdownRef.current?.contains(target) && !target.closest?.('.context-view')) { onClose(); }
		};
		const onKeyDown = (e: KeyboardEvent) => {
			if (e.key === 'Escape') { onClose(); }
		};
		doc.addEventListener('mousedown', onMouseDown, true);
		doc.addEventListener('keydown', onKeyDown);
		return () => {
			doc.removeEventListener('mousedown', onMouseDown, true);
			doc.removeEventListener('keydown', onKeyDown);
		};
	}, [onClose]);

	const threads = useMemo(() => Object.values(allThreads ?? {})
		.filter((t): t is ThreadType => !!t && t.sessionKind !== 'side-chat' && t.messages.length > 0)
		.sort((a, b) => compareThreadsByOrdering(a, b, 'updated')), [allThreads]);
	const { order, groups } = useMemo(() => groupThreads(threads.filter(t => !t.archivedAt).slice(0, MAX_ROWS), 'updated', {}), [threads]);
	const hits = useMemo(() => query ? searchChats(threads, query).slice(0, MAX_ROWS) : [], [threads, query]);

	const open = useCallback((thread: ThreadType) => {
		chatThreadsService.switchToThread(thread.id);
		void chatThreadsService.focusSelectedChat(false);
		onClose();
	}, [chatThreadsService, onClose]);

	const row = (thread: ThreadType, hit?: typeof hits[number]) => (
		<ThreadRow key={thread.id} thread={thread} isRunning={runningThreadIds[thread.id]} isActive={thread.id === currentThreadId} actions={actions} onOpen={open}
			query={hit?.inTitle ? query : undefined} snippet={hit?.snippet} badge={hit && thread.archivedAt ? 'Archived' : undefined} />
	);

	return (
		<div ref={dropdownRef} className="@@orbit-chat-dropdown" data-chat-list role="dialog" aria-label="Chat history">
			<ChatSearchInput inputRef={searchInputRef} value={search} onChange={setSearch} />
			<div className="@@orbit-chat-dropdown-list">
				{query
					? hits.length ? hits.map(hit => row(hit.thread, hit)) : <div className="@@orbit-chat-empty"><p>No chats match “{query}”</p></div>
					: order.length ? order.map(bucket => (
						<div key={bucket}>
							<div className="@@orbit-chat-group">{bucket}</div>
							{groups[bucket].map(thread => row(thread))}
						</div>
					)) : <div className="@@orbit-chat-empty"><p>No chats yet</p></div>}
			</div>
			{actions.noticeBar}
			<button type="button" className="@@orbit-chat-subhead" onClick={() => {
				chatThreadsService.openNewThread({ forceNew: true });
				void chatThreadsService.focusSelectedChat(false);
				onClose();
			}}>
				<MessageSquarePlus size={14} strokeWidth={1.75} aria-hidden />
				<span>New Agent</span>
			</button>
		</div>
	);
};
