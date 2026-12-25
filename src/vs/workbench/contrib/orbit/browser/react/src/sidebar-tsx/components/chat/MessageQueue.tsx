/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import React, { useEffect, useRef, useState } from 'react';
import { ArrowUp, GripVertical, Paperclip, Pencil, Trash2 } from 'lucide-react';
import type { QueuedUserMessage } from '../../../../../../common/messageQueueHelpers.js';
import { focusInConnectedWindow } from '../../../util/helpers.js';
import { useAccessor, useIsQueuePaused, useQueuedUserMessages } from '../../../util/services.js';

const DRAG_TYPE = 'application/x-orbit-queued-message';

const EditRow = ({ message, onDone }: { message: QueuedUserMessage; onDone: (text: string | null) => void }) => {
	const ref = useRef<HTMLTextAreaElement | null>(null);
	const isDone = useRef(false);
	const finish = (text: string | null) => {
		if (isDone.current) return;
		isDone.current = true;
		onDone(text);
	};
	useEffect(() => {
		focusInConnectedWindow(ref.current);
		ref.current?.setSelectionRange(ref.current.value.length, ref.current.value.length);
	}, []);
	return <textarea
		ref={ref}
		className='@@orbit-queue-edit'
		defaultValue={message.userMessage}
		aria-label='Edit queued message. Enter saves, Escape cancels.'
		rows={1}
		onKeyDown={e => {
			if (e.nativeEvent.isComposing) return;
			if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(null); }
			else if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); finish(e.currentTarget.value); }
		}}
		onBlur={e => finish(e.currentTarget.value)}
	/>;
};

/** Messages waiting for the current run to end. */
export const MessageQueue = ({ threadId, isRunning, onLeave }: { threadId: string; isRunning: boolean; onLeave: () => void }) => {
	const chatThreadService = useAccessor().get('IChatThreadService');
	const queue = useQueuedUserMessages(threadId);
	const isPaused = useIsQueuePaused(threadId);
	const [editingId, setEditingId] = useState<string | null>(null);
	const [draggedId, setDraggedId] = useState<string | null>(null);
	const listRef = useRef<HTMLDivElement | null>(null);

	// A message being edited is not sent until the edit ends, even if this view goes away.
	useEffect(() => {
		if (!editingId) return;
		chatThreadService.holdQueuedUserMessage(threadId, editingId);
		return () => chatThreadService.holdQueuedUserMessage(threadId, null);
	}, [chatThreadService, threadId, editingId]);

	if (queue.length === 0) return null;

	const finishEdit = (message: QueuedUserMessage, text: string | null) => {
		const hasAttachments = !!(message._chatSelections?.length || message._images?.length || message._textQuotes?.length);
		if (text !== null && text !== message.userMessage) {
			if (text.trim() || hasAttachments) chatThreadService.updateQueuedUserMessage(threadId, message.id, text);
			else chatThreadService.removeQueuedUserMessage(threadId, message.id);
		}
		setEditingId(null);
		onLeave();
	};

	const move = (id: string, to: number) => {
		chatThreadService.moveQueuedUserMessage(threadId, id, to);
		requestAnimationFrame(() => focusInConnectedWindow(listRef.current?.querySelector<HTMLElement>(`[data-queue-id="${id}"] [data-queue-grip]`)));
	};

	return <section className='@@orbit-queue' aria-label='Queued messages'>
		<div className='@@orbit-queue-header'>
			<span role='status'>{isPaused ? 'Queue paused' : isRunning ? 'Next up' : 'Queued'}</span>
			<span className='@@orbit-queue-count'>{queue.length}</span>
			{isPaused && <button type='button' className='@@orbit-text-button @@orbit-queue-first-action' onClick={() => chatThreadService.resumeQueuedUserMessages(threadId)}>Resume</button>}
			<button type='button' className={`@@orbit-text-button ${isPaused ? '' : '@@orbit-queue-first-action'}`} onClick={() => chatThreadService.clearQueuedUserMessages(threadId)}>Clear</button>
		</div>
		<div ref={listRef} role='list' className='@@orbit-queue-list'>
			{queue.map((message, i) => {
				const attachments = (message._chatSelections?.length ?? 0) + (message._images?.length ?? 0) + (message._textQuotes?.length ?? 0);
				const name = message.userMessage.replace(/\s+/g, ' ').trim() || 'Attachments only';
				if (message.id === editingId) return <div key={message.id} role='listitem' className='@@orbit-queue-row'><EditRow message={message} onDone={text => finishEdit(message, text)} /></div>;
				return <div
					key={message.id}
					role='listitem'
					data-queue-id={message.id}
					className={`@@orbit-queue-row ${message.id === draggedId ? '@@orbit-queue-row--dragged' : ''}`}
					onDragEnter={() => { if (draggedId && draggedId !== message.id) chatThreadService.moveQueuedUserMessage(threadId, draggedId, i); }}
					onDragOver={e => { if (draggedId) { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; } }}
					onDrop={e => { if (draggedId) e.preventDefault(); }}
				>
					<button
						type='button'
						data-queue-grip
						draggable
						className='@@orbit-queue-grip'
						aria-label={`Move “${name}”, position ${i + 1} of ${queue.length}. Use the up and down arrow keys.`}
						title='Drag to reorder, or press the up and down arrow keys'
						onDragStart={e => {
							setDraggedId(message.id);
							e.dataTransfer.effectAllowed = 'move';
							e.dataTransfer.setData(DRAG_TYPE, message.id);
							const row = e.currentTarget.parentElement;
							if (row) e.dataTransfer.setDragImage(row, 8, row.clientHeight / 2);
						}}
						onDragEnd={() => setDraggedId(null)}
						onKeyDown={e => {
							if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
							e.preventDefault();
							move(message.id, i + (e.key === 'ArrowUp' ? -1 : 1));
						}}
					>
						<GripVertical size={14} aria-hidden />
					</button>
					<span className='@@orbit-queue-text' title={message.userMessage} onDoubleClick={() => setEditingId(message.id)}>{name}</span>
					{attachments > 0 && <span className='@@orbit-queue-attachments' title={`${attachments} attached`}><Paperclip size={12} aria-hidden />{attachments}</span>}
					<span className='@@orbit-queue-actions'>
						<button type='button' className='@@orbit-row-action' aria-label={`Send “${name}” now`} title={isRunning ? 'Stop the current run and send this now' : 'Send now'} onClick={() => { void chatThreadService.sendQueuedUserMessageNow(threadId, message.id); }}><ArrowUp size={14} aria-hidden /></button>
						<button type='button' className='@@orbit-row-action' aria-label={`Edit “${name}”`} title='Edit' onClick={() => setEditingId(message.id)}><Pencil size={14} aria-hidden /></button>
						<button type='button' className='@@orbit-row-action' aria-label={`Remove “${name}”`} title='Remove' onClick={() => chatThreadService.removeQueuedUserMessage(threadId, message.id)}><Trash2 size={14} aria-hidden /></button>
					</span>
				</div>;
			})}
		</div>
	</section>;
};
