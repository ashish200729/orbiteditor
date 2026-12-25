/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import React, { useMemo, useRef } from 'react';
import { ChatMessage, TodoItem } from '../../../../../../common/chatThreadServiceTypes.js';
import { IsRunningType } from '../../../../../chatThreadService.js';
import { useTodoContext } from '../../contexts/TodoContext.js';
import { ChatBubble } from '../chatComponents/ChatBubble.js';
import { ParallelToolGroup } from '../chatComponents/ParallelToolGroup.js';
import { ResponseActions } from '../chatComponents/ResponseActions.js';
import { ChatScrollActions } from '../../utils/scrollUtils.js';
import { groupTranscript, TranscriptItem } from '../../utils/transcript.js';
import { ReadOnlyChatProvider } from '../../contexts/ReadOnlyChatContext.js';
import { RemoteTaskInlineCard } from '../runner/RemoteTaskInlineCard.js';

type SidebarChatMessagesProps = {
	previousMessages: ChatMessage[];
	threadId: string;
	currCheckpointIdx: number | undefined;
	isRunning: IsRunningType;
	scrollActions: ChatScrollActions;
	readOnlyMessageIndices?: ReadonlySet<number>;
	threadMessageIndices?: ReadonlyMap<number, number>;
	remoteTaskFooters?: ReadonlyMap<number, string>;
	workspaceRoot?: string | null;
	/** The answer being written. It belongs to the last turn, so that turn's sticky message stays in view. */
	tail?: React.ReactNode;
};

const keyOf = (item: TranscriptItem): string => item.type === 'explored'
	? `explored-${item.index}`
	: `${item.index}-${item.message.role}-${item.message.role === 'tool' ? item.message.id : ''}`;

export const SidebarChatMessages = ({
	previousMessages,
	threadId,
	currCheckpointIdx,
	isRunning,
	scrollActions,
	readOnlyMessageIndices,
	threadMessageIndices,
	remoteTaskFooters,
	workspaceRoot,
	tail,
}: SidebarChatMessagesProps) => {
	const { liveTodos } = useTodoContext();
	// Only messages that arrive while the thread is open fade in; reopening a thread draws it at once.
	const initialCountRef = useRef(previousMessages.length);
	const isRunningNow = !!isRunning;

	const turns = useMemo(() => groupTranscript(previousMessages), [previousMessages]);

	const rows = useMemo(() => {
		const threadIndexOf = (index: number) => threadMessageIndices?.get(index) ?? index;
		const lastLocalUserIndex = turns.filter(turn => turn.userIndex !== undefined && !readOnlyMessageIndices?.has(turn.userIndex)).at(-1)?.userIndex;

		const renderItem = (item: TranscriptItem): React.ReactNode => {
			const isReadOnly = !!readOnlyMessageIndices?.has(item.index);
			const wrap = (node: React.ReactNode) => isReadOnly ? <ReadOnlyChatProvider>{node}</ReadOnlyChatProvider> : node;
			const checkpointIdx = isReadOnly ? undefined : currCheckpointIdx;

			if (item.type === 'explored') {
				return wrap(<ParallelToolGroup
					tools={item.tools}
					threadId={threadId}
					threadIndexOf={threadIndexOf}
					isCheckpointGhost={!isRunningNow && threadIndexOf(item.index) > (checkpointIdx ?? Infinity)}
				/>);
			}

			const { index, message } = item;
			const threadIndex = threadIndexOf(index);
			const isUser = message.role === 'user';
			const hasCheckpoint = isUser && !isReadOnly && previousMessages[index - 1]?.role === 'checkpoint' && threadIndexOf(index - 1) === threadIndex - 1;
			const todos: TodoItem[] | undefined = isUser && index === lastLocalUserIndex && liveTodos.length > 0 ? liveTodos : undefined;
			return wrap(<ChatBubble
				chatMessage={message}
				messageIdx={threadIndex}
				isCommitted
				threadId={threadId}
				// Only the comparison matters to a row. Passing the running phase itself would render every row at each step.
				isCheckpointGhost={!isReadOnly && !isRunningNow && threadIndex > (checkpointIdx ?? Infinity)}
				checkpointBeforeIdx={hasCheckpoint ? threadIndex - 1 : undefined}
				isCheckpointActive={hasCheckpoint && checkpointIdx === threadIndex - 1}
				scrollActions={isReadOnly ? null : scrollActions}
				isAgentRunning={todos && !isReadOnly ? isRunningNow : undefined}
			/>);
		};

		return turns.map((turn, turnNumber) => ({
			turn,
			isLast: turnNumber === turns.length - 1,
			items: turn.items.map(item => ({ item, node: renderItem(item) })),
		}));
	}, [turns, previousMessages, threadId, currCheckpointIdx, isRunningNow, scrollActions, liveTodos, readOnlyMessageIndices, threadMessageIndices]);

	const result = rows.map(({ turn, isLast, items }) => (
		<div key={`turn-${turn.userIndex ?? 'start'}`} className='@@ot-turn' data-turn-index={turn.userIndex}>
			{items.map(({ item, node }) => {
				const isUser = item.type === 'message' && item.message.role === 'user';
				const footerTaskId = remoteTaskFooters?.get(item.index);
				const isNew = item.index >= initialCountRef.current && item.type === 'message' && item.message.role !== 'assistant';
				return (
					<div
						key={keyOf(item)}
						data-item-index={item.index}
						data-message-index={item.type === 'message' ? item.index : undefined}
						data-role={item.type === 'message' ? item.message.role : undefined}
						className={`${isUser ? '@@ot-item-user' : '@@ot-item'} ${isNew ? '@@ot-enter' : ''}`}
					>
						{node}
						{item.index === turn.answerIndex && !readOnlyMessageIndices?.has(item.index) && !(isLast && isRunningNow) && (
							<ResponseActions
								threadId={threadId}
								threadIndex={threadMessageIndices?.get(item.index) ?? item.index}
								isLast={isLast}
							/>
						)}
						{footerTaskId && (
							<RemoteTaskInlineCard taskId={footerTaskId} workspaceRoot={workspaceRoot ?? null} />
						)}
					</div>
				);
			})}
			{isLast && tail}
		</div>
	));

	return <>{result}{rows.length === 0 && tail}</>;
};
