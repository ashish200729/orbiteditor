/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import React, { useCallback } from 'react';
import { useAccessor } from '../../../util/services.js';
import { useStreamSelector } from '../../hooks/useStreamSelector.js';
import { useSubAgentPopup } from '../../contexts/SubAgentPopupContext.js';
import { SubAgentCard } from './SubAgentCard.js';
import { isTaskToolRunning, stopTaskTool, TaskToolMessage } from './taskToolRuntime.js';

export const TaskToolResult = React.memo(({ toolMessage, threadId }: { toolMessage: TaskToolMessage; threadId: string }) => {
	const accessor = useAccessor();
	const chatThreadService = accessor.get('IChatThreadService');
	const { openPopup } = useSubAgentPopup();
	const toolId = toolMessage.id;
	const isRunning = isTaskToolRunning(toolMessage);

	const liveActivity = useStreamSelector(threadId, state => isRunning
		? state?.toolProgressById?.[toolId] ?? chatThreadService.getToolProgressOverlay(threadId)?.[toolId]
		: undefined);
	const conversation = useStreamSelector(threadId, () => chatThreadService.getSubAgentConversation(toolId));

	const open = useCallback(() => openPopup({ toolId, threadId }), [openPopup, toolId, threadId]);
	const stop = useCallback(() => stopTaskTool(accessor, threadId, toolId), [accessor, threadId, toolId]);

	return (
		<SubAgentCard
			toolMessage={toolMessage}
			isRunning={isRunning}
			liveActivity={liveActivity ?? (isRunning ? toolMessage.content : undefined)}
			conversation={conversation}
			onOpen={open}
			onStop={stop}
		/>
	);
});

TaskToolResult.displayName = 'TaskToolResult';
