/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import { ReactNode, useCallback, useEffect, useMemo, useState } from 'react';
import { Action, IAction, Separator } from '../../../../../../../base/common/actions.js';
import { VSBuffer } from '../../../../../../../base/common/buffer.js';
import { joinPath } from '../../../../../../../base/common/resources.js';
import { getThreadTitle } from '../../../../common/agentHistoryListHelpers.js';
import { chatToMarkdown, markdownFileName } from '../../../../common/chatMarkdown.js';
import { ThreadType } from '../../../chatThreadService.js';
import { useAccessor } from '../util/services.js';

const NOTICE_MS = 8_000;

type Notice = { text: string; undo?: () => void };

/** What can be done with a chat from a list of chats: the menu, its commands, and the bar that reports and undoes them. */
export const useThreadActions = ({ inAgentWindow = false }: { inAgentWindow?: boolean } = {}) => {
	const accessor = useAccessor();
	const chatThreadsService = accessor.get('IChatThreadService');
	const [renamingId, setRenamingId] = useState<string | null>(null);
	const [notice, setNotice] = useState<Notice | null>(null);
	const [isNoticeHeld, setIsNoticeHeld] = useState(false);

	useEffect(() => {
		if (!notice || isNoticeHeld) { return; }
		const timer = setTimeout(() => setNotice(null), NOTICE_MS);
		return () => clearTimeout(timer);
	}, [notice, isNoticeHeld]);

	const actions = useMemo(() => {
		const report = (text: string, undo?: () => void) => {
			setIsNoticeHeld(false);
			setNotice({ text, undo: undo && (() => { undo(); setNotice(null); }) });
		};
		return {
			setPinned: (thread: ThreadType, isPinned: boolean) => chatThreadsService.setThreadPinned(thread.id, isPinned),
			setArchived: (thread: ThreadType, isArchived: boolean) => {
				chatThreadsService.setThreadArchived(thread.id, isArchived);
				if (isArchived) { report('Chat archived', () => chatThreadsService.setThreadArchived(thread.id, false)); }
			},
			remove: (thread: ThreadType) => {
				chatThreadsService.deleteThread(thread.id);
				report('Chat deleted', () => chatThreadsService.restoreDeletedThread(thread.id));
			},
			duplicate: (thread: ThreadType) => {
				const id = chatThreadsService.duplicateThread(thread.id);
				if (id) { chatThreadsService.switchToThread(id, { inAgentWindow }); }
			},
			copyAsMarkdown: async (thread: ThreadType) => {
				await accessor.get('IClipboardService').writeText(chatToMarkdown(thread));
				report('Copied as Markdown');
			},
			exportAsMarkdown: async (thread: ThreadType) => {
				const dialogs = accessor.get('IFileDialogService');
				try {
					const target = await dialogs.showSaveDialog({
						title: 'Export Chat',
						defaultUri: joinPath(await dialogs.defaultFilePath(), markdownFileName(getThreadTitle(thread))),
						filters: [{ name: 'Markdown', extensions: ['md'] }],
					});
					if (!target) { return; }
					await accessor.get('IFileService').writeFile(target, VSBuffer.fromString(chatToMarkdown(thread)));
					report(`Exported to ${target.path.split('/').pop()}`);
				} catch (error) {
					accessor.get('INotificationService').error(`The chat could not be exported: ${error instanceof Error ? error.message : error}`);
				}
			},
		};
	}, [accessor, chatThreadsService, inAgentWindow]);

	/** `extra` actions (such as closing a tab) come first. */
	const showMenu = useCallback((thread: ThreadType, e: React.MouseEvent, extra: IAction[] = []) => {
		e.preventDefault();
		e.stopPropagation();
		const isKeyboard = e.clientX === 0 && e.clientY === 0;
		const isButton = e.type === 'click';
		const box = e.currentTarget.getBoundingClientRect();
		const anchor = isKeyboard || isButton ? { x: box.left, y: box.bottom } : { x: e.clientX, y: e.clientY };
		const action = (id: string, label: string, run: () => unknown, enabled = true) => new Action(`orbit.chat.${id}`, label, undefined, enabled, async () => { await run(); });
		const isEmpty = thread.messages.length === 0;
		accessor.get('IContextMenuService').showContextMenu({
			getAnchor: () => anchor,
			getActions: () => [
				...extra, ...extra.length ? [new Separator()] : [],
				action('rename', 'Rename…', () => setRenamingId(thread.id)),
				...thread.archivedAt ? [] : [action('pin', thread.isPinned ? 'Unpin' : 'Pin', () => actions.setPinned(thread, !thread.isPinned), !isEmpty)],
				action('duplicate', 'Duplicate', () => actions.duplicate(thread), !isEmpty),
				new Separator(),
				action('copy', 'Copy as Markdown', () => actions.copyAsMarkdown(thread), !isEmpty),
				action('export', 'Export as Markdown…', () => actions.exportAsMarkdown(thread), !isEmpty),
				new Separator(),
				action('archive', thread.archivedAt ? 'Unarchive' : 'Archive', () => actions.setArchived(thread, !thread.archivedAt), !isEmpty),
				action('delete', 'Delete', () => actions.remove(thread), !isEmpty),
			],
		});
	}, [accessor, actions]);

	const finishRename = useCallback((threadId: string, title: string | null) => {
		setRenamingId(null);
		if (title !== null) { chatThreadsService.renameThread(threadId, title); }
	}, [chatThreadsService]);

	const noticeBar: ReactNode = notice && (
		<div className="@@orbit-chat-notice" role="status" onMouseEnter={() => setIsNoticeHeld(true)} onMouseLeave={() => setIsNoticeHeld(false)} onFocus={() => setIsNoticeHeld(true)} onBlur={() => setIsNoticeHeld(false)}>
			<span className="@@orbit-chat-ellipsis">{notice.text}</span>
			{notice.undo && <button type="button" className="@@orbit-chat-link" onClick={notice.undo}>Undo</button>}
		</div>
	);

	return { ...actions, showMenu, renamingId, startRename: setRenamingId, finishRename, noticeBar };
};

export type ThreadActions = ReturnType<typeof useThreadActions>;

/** Edits a chat title in place. Enter and leaving the field save it, Escape does not. */
export const RenameInput = ({ thread, onDone, className = '' }: { thread: ThreadType; onDone: (title: string | null) => void; className?: string }) => {
	const initial = getThreadTitle(thread);
	return (
		<input
			className={`@@orbit-chat-rename ${className}`}
			aria-label="Chat name"
			defaultValue={initial}
			ref={useCallback((el: HTMLInputElement | null) => { el?.focus(); el?.select(); }, [])}
			onClick={e => e.stopPropagation()}
			onMouseDown={e => e.stopPropagation()}
			onKeyDown={e => {
				e.stopPropagation();
				if (e.nativeEvent.isComposing) { return; }
				if (e.key !== 'Enter' && e.key !== 'Escape') { return; }
				if (e.key === 'Escape') { e.currentTarget.value = initial; }
				// hand focus back to the row or tab, which also ends the edit
				(e.currentTarget.closest<HTMLElement>('[tabindex]') ?? document.body).focus();
				e.currentTarget.blur();
			}}
			onBlur={e => onDone(e.currentTarget.value === initial ? null : e.currentTarget.value)}
		/>
	);
};
