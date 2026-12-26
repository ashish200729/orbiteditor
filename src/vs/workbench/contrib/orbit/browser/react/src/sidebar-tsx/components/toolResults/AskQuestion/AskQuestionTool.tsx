/*---------------------------------------------------------------------------------------------
 *  Copyright 2025 Glass Devtools, Inc. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------------*/

import React from 'react';
import { ToolMessage } from '../../../../../../../common/chatThreadServiceTypes.js';
import { useAccessor } from '../../../../util/services.js';
import { useStreamSelector } from '../../../hooks/useStreamSelector.js';
import { AskQuestionCard } from './AskQuestionCard.js';
import { AskQuestionAnswersSummary } from './AskQuestionAnswersSummary.js';

export const AskQuestionToolWithState = ({
	toolMessage,
	threadId,
}: {
	toolMessage: Extract<ToolMessage<'AskQuestion'>, { type: 'tool_request' | 'running_now' | 'success' }>;
	threadId: string;
}) => {
	const accessor = useAccessor();
	const chatThreadsService = accessor.get('IChatThreadService');

	const { params } = toolMessage;
	const isAwaiting = useStreamSelector(threadId, state => state?.isRunning === 'awaiting_user' && state.pendingToolRequestId === toolMessage.id);
	const isStreaming = toolMessage.type === 'running_now';

	if (toolMessage.type === 'success') {
		const { result } = toolMessage;
		return (
			<AskQuestionAnswersSummary
				questions={params.questions}
				title={params.title}
				answers={result.answers}
				wasSkipped={result.wasSkipped}
			/>
		);
	}

	return (
		<AskQuestionCard
			questions={params.questions}
			title={params.title}
			toolId={toolMessage.id}
			isInteractive={isAwaiting}
			isStreaming={isStreaming}
			onSubmit={(answers) => chatThreadsService.submitAskQuestionAnswer(threadId, toolMessage.id, answers)}
			onSkip={() => chatThreadsService.skipAskQuestion(threadId, toolMessage.id)}
		/>
	);
};