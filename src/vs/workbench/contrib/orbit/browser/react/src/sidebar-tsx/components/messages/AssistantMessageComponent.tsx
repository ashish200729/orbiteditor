/*---------------------------------------------------------------------------------------------
 *  Copyright 2025 Glass Devtools, Inc. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------------*/

import React, { useMemo } from 'react';
import { ChatMessage } from '../../../../../../common/chatThreadServiceTypes.js';
import { ChatMarkdownRender, ChatMessageLocation } from '../../../markdown/ChatMarkdownRender.js';
import { ProseWrapper } from '../wrappers/ProseWrapper.js';
import { SmallProseWrapper } from '../wrappers/SmallProseWrapper.js';
import { ReasoningWrapper } from './ReasoningWrapper.js';
import { useIsReadOnlyChat } from '../../contexts/ReadOnlyChatContext.js';

const EMPTY_MESSAGE_PLACEHOLDER = '(empty message)';

const isDisplayContentEmpty = (displayContent: string | undefined | null): boolean => {
	const trimmed = displayContent?.trim() ?? '';
	return trimmed.length === 0 || trimmed === EMPTY_MESSAGE_PLACEHOLDER;
};

export const AssistantMessageComponent = React.memo(({ chatMessage, isCheckpointGhost, isCommitted, messageIdx, threadId }: { chatMessage: ChatMessage & { role: 'assistant' }, isCheckpointGhost: boolean, messageIdx: number, isCommitted: boolean, threadId: string }) => {

	const isReadOnlyChat = useIsReadOnlyChat()

	const reasoningStr = chatMessage.reasoning?.trim() || null
	const hasReasoning = !!reasoningStr
	const hasDisplayContent = !isDisplayContentEmpty(chatMessage.displayContent)
	const isDoneReasoning = hasDisplayContent
	// One object per message: the markdown blocks compare it to decide whether to render again.
	const chatMessageLocation = useMemo<ChatMessageLocation | undefined>(
		() => isReadOnlyChat ? undefined : { threadId, messageIdx },
		[isReadOnlyChat, threadId, messageIdx],
	)
	const isLinkDetectionEnabled = !isReadOnlyChat

	if (!hasDisplayContent && !hasReasoning) return null

	return <div className={`w-full ${isCheckpointGhost ? 'opacity-50' : ''}`}>
		{/* reasoning token */}
		{hasReasoning &&
			<div className='mb-1 last:mb-0' data-orbit-chat-selectable data-orbit-quote-source='reasoning' data-orbit-thread-id={threadId} data-orbit-message-idx={messageIdx}>
				<ReasoningWrapper isDoneReasoning={isDoneReasoning} isStreaming={!isCommitted} reasoningContentLength={reasoningStr?.length ?? 0} durationKey={`${threadId}:${messageIdx}`}>
					<SmallProseWrapper>
						<ChatMarkdownRender
							string={reasoningStr}
							chatMessageLocation={chatMessageLocation}
							isApplyEnabled={false}
							isLinkDetectionEnabled={isLinkDetectionEnabled}
						/>
					</SmallProseWrapper>
				</ReasoningWrapper>
			</div>
		}

		{/* assistant message */}
		{hasDisplayContent &&
			<div data-orbit-chat-selectable data-orbit-quote-source='assistant' data-orbit-thread-id={threadId} data-orbit-message-idx={messageIdx}>
				<ProseWrapper>
					<ChatMarkdownRender
						string={chatMessage.displayContent || ''}
						chatMessageLocation={chatMessageLocation}
						isApplyEnabled={!isReadOnlyChat}
						isLinkDetectionEnabled={isLinkDetectionEnabled}
					/>
				</ProseWrapper>
			</div>
		}
	</div>

});
