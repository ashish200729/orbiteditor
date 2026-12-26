/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import React from 'react';
import { useAccessor, useChatThreadsStreamState } from '../../../util/services.js';
import { RawToolCallObj } from '../../../../../../common/sendLLMMessageTypes.js';
import { isRenderableStreamingToolCall } from '../../utils/streamingToolRenderFilter.js';
import { resolveExplorationToolName } from '../../utils/explorationTools.js';
import { formatRunningExplorationTool } from '../../utils/toolLogFormat.js';
import ErrorBoundary from '../../ErrorBoundary.js';
import { ChatBubble } from '../chatComponents/ChatBubble.js';
import { StreamingTool } from '../toolResults/StreamingTool.js';
import { AgentStatusLine } from '../wrappers/AgentStatusLine.js';
import { ErrorDisplay } from '../../ErrorDisplay.js';

type StreamingMessagePaneProps = {
	threadId: string;
	streamingChatIdx: number;
	mcpToolNameSet: Set<string>;
};

/** The part of the turn that is still being written: text, thinking, tool calls, status, and the error that ended it. */
export const StreamingMessagePane = React.memo(({ threadId, streamingChatIdx, mcpToolNameSet }: StreamingMessagePaneProps) => {
	const accessor = useAccessor();
	const chatThreadsService = accessor.get('IChatThreadService');

	const streamState = useChatThreadsStreamState(threadId);
	const isRunning = streamState?.isRunning;
	const error = streamState?.error;
	const { displayContentSoFar = '', toolCallSoFar, toolCallsSoFar, reasoningSoFar = '' } = streamState?.llmInfo ?? {};

	const toolCalls: RawToolCallObj[] = toolCallsSoFar?.length ? toolCallsSoFar : toolCallSoFar ? [toolCallSoFar] : [];
	const tools = toolCalls.filter(tool => isRenderableStreamingToolCall(tool, { mcpToolNames: mcpToolNameSet }));
	// Reads and searches become one line in the transcript, so they are one line here too.
	const exploring = tools.filter(tool => resolveExplorationToolName(tool.name)).at(-1);
	const cards = tools.filter(tool => !resolveExplorationToolName(tool.name));

	const hasText = !!(displayContentSoFar || reasoningSoFar);
	// 'tool' draws its own card, and 'awaiting_user' waits on the user, not on the model.
	const isWaitingForModel = (isRunning === 'LLM' || isRunning === 'idle') && !hasText && tools.length === 0;

	return (
		<>
			{hasText && (
				<div className='@@ot-item'>
					<ChatBubble
						chatMessage={{ role: 'assistant', displayContent: displayContentSoFar, reasoning: reasoningSoFar, anthropicReasoning: null }}
						messageIdx={streamingChatIdx}
						isCommitted={false}
						threadId={threadId}
						scrollActions={null}
					/>
				</div>
			)}
			{exploring && <AgentStatusLine label={formatRunningExplorationTool(exploring, accessor)} />}
			{cards.map((tool, i) => (
				<div
					key={tool.id ? `streaming-${tool.id}` : `streaming-${tool.name || 'unknown'}-${i}`}
					className='@@ot-item'
					data-orbit-chat-selectable
					data-orbit-quote-source='tool'
					data-orbit-thread-id={threadId}
					data-orbit-message-idx={streamingChatIdx}
				>
					<ErrorBoundary>
						<StreamingTool toolCallSoFar={tool} />
					</ErrorBoundary>
				</div>
			))}
			{isWaitingForModel && <AgentStatusLine label='Planning next moves' />}
			{error && (
				<ErrorDisplay
					message={error.message}
					fullError={error.fullError}
					onDismiss={() => chatThreadsService.dismissStreamError(threadId)}
					threadId={threadId}
				/>
			)}
		</>
	);
});
