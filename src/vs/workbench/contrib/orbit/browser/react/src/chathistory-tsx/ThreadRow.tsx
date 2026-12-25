/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import { memo } from 'react';
import { Archive, ArchiveRestore, MoreHorizontal, Pin, PinOff } from 'lucide-react';
import { getThreadTitle } from '../../../../common/agentHistoryListHelpers.js';
import { ChatSearchSnippet, splitAtMatch } from '../../../../common/chatSearch.js';
import { IsRunningType, ThreadType } from '../../../chatThreadService.js';
import { RunnerThreadCloudIcon } from '../sidebar-tsx/components/runner/RunnerThreadCloudIcon.js';
import { ThreadStatusIcon } from '../util/ThreadStatusIcon.js';
import { FailedThreadIcon, ThreadUnreadDot } from '../agent-window-tsx/AgentThreadIndicator.js';
import { RenameInput, ThreadActions } from './useThreadActions.js';

/** A user message that never got a reply. */
const isDraftThread = (t: ThreadType): boolean => t.messages.some(m => m.role === 'user') && !t.messages.some(m => m.role === 'assistant');

/** Short age: now, 5m, 3h, 2d, then a date. */
export const formatAge = (iso: string, now = Date.now()): string => {
	const date = new Date(iso);
	const minutes = Math.floor((now - date.getTime()) / 60_000);
	if (Number.isNaN(minutes)) { return ''; }
	if (minutes < 1) { return 'now'; }
	if (minutes < 60) { return `${minutes}m`; }
	if (minutes < 24 * 60) { return `${Math.floor(minutes / 60)}h`; }
	if (minutes < 7 * 24 * 60) { return `${Math.floor(minutes / (24 * 60))}d`; }
	const isThisYear = date.getFullYear() === new Date(now).getFullYear();
	return date.toLocaleDateString(undefined, isThisYear ? { month: 'short', day: 'numeric' } : { year: 'numeric', month: 'short', day: 'numeric' });
};

const Highlighted = ({ parts }: { parts: ChatSearchSnippet }) => <>{parts.before}<mark className="@@orbit-chat-match">{parts.match}</mark>{parts.after}</>;

/** One chat in a list. Arrow keys move between rows, F2 renames, Delete deletes; the menu has the rest. */
export const ThreadRow = memo(({ thread, isRunning, isActive, actions, onOpen, query = '', snippet, badge, isUnread = false, worktreeIcon }: {
	thread: ThreadType;
	isRunning: IsRunningType | undefined;
	isActive: boolean;
	actions: ThreadActions;
	onOpen: (thread: ThreadType) => void;
	query?: string;
	snippet?: ChatSearchSnippet;
	badge?: string;
	isUnread?: boolean;
	worktreeIcon?: React.ReactNode;
}) => {
	const title = getThreadTitle(thread);
	const isDraft = isDraftThread(thread);
	const status = isRunning === 'awaiting_user' ? ', needs your input' : isRunning ? ', running' : isDraft ? ', draft' : '';
	const isRenaming = actions.renamingId === thread.id;
	const titleMatch = splitAtMatch(title, query);

	const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
		if (e.target !== e.currentTarget) { return; }
		const focusRow = (offset: number) => {
			const rows = [...e.currentTarget.closest('[data-chat-list]')?.querySelectorAll<HTMLElement>('[data-chat-row]') ?? []];
			const next = rows[rows.indexOf(e.currentTarget) + offset];
			if (next) { next.focus(); } else if (offset < 0) { e.currentTarget.closest('[data-chat-list]')?.querySelector<HTMLElement>('input')?.focus(); }
		};
		switch (e.key) {
			case 'Enter': case ' ': onOpen(thread); break;
			case 'ArrowDown': focusRow(1); break;
			case 'ArrowUp': focusRow(-1); break;
			case 'F2': actions.startRename(thread.id); break;
			case 'Delete': focusRow(1); actions.remove(thread); break;
			default: return;
		}
		e.preventDefault();
	};

	const iconButton = (label: string, Icon: typeof Pin, onClick: (e: React.MouseEvent) => void) => (
		<button type="button" className="@@orbit-chat-icon-btn" aria-label={label} data-tooltip-id="void-tooltip" data-tooltip-place="top" data-tooltip-content={label} onClick={e => { e.stopPropagation(); onClick(e); }}>
			<Icon size={14} strokeWidth={1.75} aria-hidden />
		</button>
	);

	return (
		<div
			className={`@@orbit-chat-row ${isActive ? '@@orbit-chat-row-active' : ''}`}
			data-chat-row
			role="button"
			tabIndex={0}
			aria-current={isActive ? 'true' : undefined}
			aria-label={title + status}
			onClick={() => { if (!isRenaming) { onOpen(thread); } }}
			onKeyDown={onKeyDown}
			onContextMenu={e => actions.showMenu(thread, e)}
		>
			<span className="@@orbit-chat-row-status">
				{isRunning === 'awaiting_user' ? <span className="@@orbit-chat-dot @@orbit-chat-dot-attention" /> : <FailedThreadIcon threadId={thread.id} isRunning={!!isRunning}><ThreadStatusIcon isRunning={isRunning} isDraft={isDraft} idleDisplay="none" size="xs" /></FailedThreadIcon>}
			</span>
			{isRenaming
				? <RenameInput thread={thread} onDone={name => actions.finishRename(thread.id, name)} />
				: <>
					<span className="@@orbit-chat-row-text">
						<span className="@@orbit-chat-row-title" title={title}>
							{thread.runnerProfile?.hasRemoteTurns && <RunnerThreadCloudIcon size={12} title={thread.runnerProfile.lastRunnerName ? `Self-hosted Runner · ${thread.runnerProfile.lastRunnerName}` : 'Self-hosted Runner'} />}
							<span className="@@orbit-chat-ellipsis">{titleMatch ? <Highlighted parts={titleMatch} /> : title}</span>
							{worktreeIcon}
							{isUnread && <ThreadUnreadDot />}
							{badge && <span className="@@orbit-chat-badge">{badge}</span>}
						</span>
						{snippet && <span className="@@orbit-chat-row-snippet @@orbit-chat-ellipsis"><Highlighted parts={snippet} /></span>}
					</span>
					<span className="@@orbit-chat-row-age">{formatAge(thread.lastModified)}</span>
					<span className="@@orbit-chat-row-actions">
						{thread.archivedAt
							? iconButton('Unarchive', ArchiveRestore, () => actions.setArchived(thread, false))
							: <>
								{iconButton(thread.isPinned ? 'Unpin' : 'Pin', thread.isPinned ? PinOff : Pin, () => actions.setPinned(thread, !thread.isPinned))}
								{iconButton('Archive', Archive, () => actions.setArchived(thread, true))}
							</>}
						{iconButton('More actions', MoreHorizontal, e => actions.showMenu(thread, e))}
					</span>
				</>}
		</div>
	);
});
