/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { Action } from '../../../../../../../../../base/common/actions.js';
import { getThreadTitle } from '../../../../../../common/agentHistoryListHelpers.js';
import { RenameInput, useThreadActions } from '../../../chathistory-tsx/useThreadActions.js';
import { OrbitProgressIndicator } from '../../../util/OrbitProgressIndicator.js';
import { useAccessor, useChatThreadsState, useIsDark, useRunningThreadIds } from '../../../util/services.js';

/**
 * The chats that are open in the IDE chat panel. The strip sits in the title bar of the panel, beside its
 * buttons, so that it costs no height; where there is no free title bar it is a row above the chat.
 */
export const ChatTabs = () => {
	const anchorRef = useRef<HTMLDivElement>(null);
	const isDark = useIsDark();
	const [titleBar, setTitleBar] = useState<HTMLElement | null>(null);
	const [isShown, setIsShown] = useState(true);

	useLayoutEffect(() => {
		const anchor = anchorRef.current;
		const title = anchor?.closest('.part.auxiliarybar')?.querySelector<HTMLElement>(':scope > .composite.title');
		if (!anchor || !title || title.querySelector('.title-label, .composite-bar')) { return; }
		setTitleBar(title);
		title.classList.add('orbit-has-chat-tabs');
		// another view can take over the panel, and the title bar with it
		const observer = new ResizeObserver(() => setIsShown(anchor.getClientRects().length > 0));
		observer.observe(anchor);
		return () => { observer.disconnect(); title.classList.remove('orbit-has-chat-tabs'); };
	}, []);

	return <>
		<div ref={anchorRef} />
		{!titleBar ? <TabStrip /> : isShown && createPortal(
			<div className={`@@void-scope @@orbit-chat-tabs-host ${isDark ? 'dark' : ''}`}><TabStrip /></div>, titleBar)}
	</>;
};

const TabStrip = () => {
	const chatThreadsService = useAccessor().get('IChatThreadService');
	const { allThreads, currentThreadId, openTabIds } = useChatThreadsState();
	const runningThreadIds = useRunningThreadIds();
	const actions = useThreadActions();
	const stripRef = useRef<HTMLDivElement>(null);
	const [draggedId, setDraggedId] = useState<string | null>(null);
	const { activeUnread, clear } = useUnreadTabs(openTabIds, currentThreadId, runningThreadIds);

	useEffect(() => {
		const strip = stripRef.current;
		if (!strip) { return; }
		// observing also reports the size at once, and again when buttons beside the strip come and go
		const observer = new ResizeObserver(() => strip.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' }));
		observer.observe(strip);
		return () => observer.disconnect();
	}, [currentThreadId, openTabIds]);

	const open = (id: string) => {
		clear(id);
		chatThreadsService.switchToThread(id);
	};
	const closeAll = (ids: readonly string[]) => ids.forEach(id => chatThreadsService.closeChatTab(id));

	return (
		<div
			ref={stripRef}
			className="@@orbit-chat-tabs"
			role="tablist"
			aria-label="Open chats"
			onWheel={e => { if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) { e.currentTarget.scrollLeft += e.deltaY; } }}
		>
			{openTabIds.map((id, index) => {
				const thread = allThreads[id];
				if (!thread) { return null; }
				const title = getThreadTitle(thread);
				const isActive = id === currentThreadId;
				const isRunning = runningThreadIds[id];
				const status = isRunning === 'awaiting_user' ? 'needs your input' : isRunning ? 'running' : activeUnread.has(id) ? 'finished' : undefined;
				const close = () => chatThreadsService.closeChatTab(id);
				return (
					<div
						key={id}
						className={`@@orbit-chat-tab ${isActive ? '@@orbit-chat-tab-active' : ''} ${draggedId === id ? '@@orbit-chat-tab-dragged' : ''}`}
						role="tab"
						tabIndex={isActive ? 0 : -1}
						aria-selected={isActive}
						aria-label={status ? `${title}, ${status}` : title}
						title={title}
						draggable={actions.renamingId !== id}
						onClick={() => open(id)}
						onDoubleClick={() => { if (thread.messages.length) { actions.startRename(id); } }}
						onMouseDown={e => { if (e.button === 1) { e.preventDefault(); } }}
						onAuxClick={e => { if (e.button === 1) { e.preventDefault(); close(); } }}
						onContextMenu={e => actions.showMenu(thread, e, [
							new Action('orbit.chat.closeTab', 'Close', undefined, true, async () => close()),
							new Action('orbit.chat.closeOtherTabs', 'Close Others', undefined, openTabIds.length > 1, async () => { open(id); closeAll(openTabIds.filter(other => other !== id)); }),
							new Action('orbit.chat.closeTabsToRight', 'Close to the Right', undefined, index < openTabIds.length - 1, async () => closeAll(openTabIds.slice(index + 1))),
						])}
						onKeyDown={e => {
							if (e.target !== e.currentTarget) { return; }
							const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
							const next = openTabIds[(index + step + openTabIds.length) % openTabIds.length];
							if (step) { open(next); requestAnimationFrame(() => stripRef.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.focus()); }
							else if (e.key === 'Enter' || e.key === ' ') { open(id); void chatThreadsService.focusSelectedChat(false); }
							else if (e.key === 'Delete') { close(); }
							else if (e.key === 'F2' && thread.messages.length) { actions.startRename(id); }
							else { return; }
							e.preventDefault();
						}}
						onDragStart={e => { setDraggedId(id); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', title); }}
						onDragEnd={() => setDraggedId(null)}
						onDragOver={e => {
							if (!draggedId) { return; }
							e.preventDefault();
							e.stopPropagation();
							if (draggedId !== id) { chatThreadsService.moveChatTab(draggedId, index); }
						}}
						onDrop={e => { if (draggedId) { e.preventDefault(); e.stopPropagation(); } }}
					>
						{status && <span className="@@orbit-chat-tab-status">
							{status === 'running'
								? <OrbitProgressIndicator size="xs" variant="foreground" label="Agent running" />
								: <span className={`@@orbit-chat-dot ${status === 'needs your input' ? '@@orbit-chat-dot-attention' : ''}`} />}
						</span>}
						{actions.renamingId === id
							? <RenameInput thread={thread} onDone={name => actions.finishRename(id, name)} />
							: <span className="@@orbit-chat-ellipsis">{title}</span>}
						<button type="button" tabIndex={-1} className="@@orbit-chat-tab-close" aria-label={`Close ${title}`} onClick={e => { e.stopPropagation(); close(); }}>
							<X size={12} strokeWidth={2} aria-hidden />
						</button>
					</div>
				);
			})}
		</div>
	);
};

/** Tabs whose run ended while another tab was in front. */
const useUnreadTabs = (openTabIds: readonly string[], currentThreadId: string, runningThreadIds: Record<string, unknown>) => {
	const [unread, setUnread] = useState<ReadonlySet<string>>(new Set());
	const wasRunning = useRef(runningThreadIds);
	useEffect(() => {
		const ended = openTabIds.filter(id => wasRunning.current[id] && !runningThreadIds[id] && id !== currentThreadId);
		wasRunning.current = runningThreadIds;
		setUnread(prev => ended.length || prev.has(currentThreadId) ? new Set([...prev, ...ended].filter(id => id !== currentThreadId)) : prev);
	}, [openTabIds, currentThreadId, runningThreadIds]);
	return { activeUnread: unread, clear: (id: string) => setUnread(prev => prev.has(id) ? new Set([...prev].filter(other => other !== id)) : prev) };
};
