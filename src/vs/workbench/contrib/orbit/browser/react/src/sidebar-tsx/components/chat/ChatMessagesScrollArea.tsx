/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import React from 'react';
import { ChatMessage } from '../../../../../../common/chatThreadServiceTypes.js';
import { IsRunningType } from '../../../../../chatThreadService.js';
import { ChatScrollActions, ChatScrollPolicy } from '../../utils/scrollUtils.js';
import { useStreamSelector } from '../../hooks/useStreamSelector.js';
import { useCodeFontVariables } from '../../../markdown/useCodeFontVariables.js';
import { ChatScrollContainer } from './ChatScrollContainer.js';
import { SidebarChatMessages } from './SidebarChatMessages.js';
import { StreamingMessagePane } from './StreamingMessagePane.js';
import { AgentStatusLine } from '../wrappers/AgentStatusLine.js';

export type ChatScrollAreaConfig = {
	containerRef: React.MutableRefObject<HTMLDivElement | null>;
	policy: ChatScrollPolicy;
	actions: ChatScrollActions;
};

type ChatMessagesScrollAreaProps = {
	threadId: string;
	previousMessages: ChatMessage[];
	currCheckpointIdx: number | undefined;
	isRunning: IsRunningType;
	scroll: ChatScrollAreaConfig;
	streamingChatIdx: number;
	mcpToolNameSet: Set<string>;
	className: string;
	readOnlyMessageIndices?: ReadonlySet<number>;
	threadMessageIndices?: ReadonlyMap<number, number>;
	remoteTaskFooters?: ReadonlyMap<number, string>;
	workspaceRoot?: string | null;
	/** When set, an AgentStatusLine is rendered for a running remote task that
	 * has no local stream pane (remote tasks don't populate stream state). */
	remoteStatusLineLabel?: string | null;
};

export const ChatMessagesScrollArea = React.memo(({
	threadId,
	previousMessages,
	currCheckpointIdx,
	isRunning,
	scroll,
	streamingChatIdx,
	mcpToolNameSet,
	className,
	readOnlyMessageIndices,
	threadMessageIndices,
	remoteTaskFooters,
	workspaceRoot,
	remoteStatusLineLabel,
}: ChatMessagesScrollAreaProps) => {
	const hasStreamPane = useStreamSelector(threadId, state => !!(state?.isRunning || state?.error));
	const codeFont = useCodeFontVariables();

	return (
		<ChatScrollContainer
			threadId={threadId}
			scrollContainerRef={scroll.containerRef}
			policy={scroll.policy}
			className={className}
			style={codeFont}
			isHidden={previousMessages.length === 0 && !hasStreamPane}
		>
			<SidebarChatMessages
				previousMessages={previousMessages}
				threadId={threadId}
				currCheckpointIdx={currCheckpointIdx}
				isRunning={isRunning}
				scrollActions={scroll.actions}
				readOnlyMessageIndices={readOnlyMessageIndices}
				threadMessageIndices={threadMessageIndices}
				remoteTaskFooters={remoteTaskFooters}
				workspaceRoot={workspaceRoot}
				tail={hasStreamPane
					? <StreamingMessagePane threadId={threadId} streamingChatIdx={streamingChatIdx} mcpToolNameSet={mcpToolNameSet} />
					: remoteStatusLineLabel
						? <AgentStatusLine label={remoteStatusLineLabel} />
						: null}
			/>
		</ChatScrollContainer>
	);
});
