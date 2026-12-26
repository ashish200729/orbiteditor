/*---------------------------------------------------------------------------------------------
 *  Copyright 2025 Glass Devtools, Inc. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------------*/

import React, { useMemo } from 'react';
import { Check, ChevronRight, CircleAlert, Minus, Square } from 'lucide-react';
import { ChatMessage } from '../../../../../../common/chatThreadServiceTypes.js';
import { useAccessor } from '../../../util/services.js';
import { TextShimmer } from '../../../util/TextShimmer.js';
import { IconAction } from '../../../markdown/IconAction.js';
import { EditToolCardWrapper } from '../editTool/EditToolCardWrapper.js';
import { SubAgentRunningIcon } from './SubAgentRunningIcon.js';
import { formatSubAgentLiveStatus } from './subAgentConversationHelpers.js';
import { getTaskToolRejectedStatusLine, TaskToolMessage } from './taskToolRuntime.js';

export type SubAgentCardProps = {
	toolMessage: TaskToolMessage;
	isRunning: boolean;
	liveActivity?: string;
	conversation?: readonly ChatMessage[];
	onOpen: () => void;
	onStop: () => void;
};

type SubAgentCardStatus = 'running' | 'completed' | 'failed' | 'cancelled' | 'rejected';

const getCardStatus = (
	toolMessage: SubAgentCardProps['toolMessage'],
	isRunning: boolean,
): SubAgentCardStatus => {
	if (toolMessage.type === 'rejected') return 'rejected';
	if (toolMessage.type === 'running_now' || isRunning) return 'running';
	if (toolMessage.type === 'tool_error') return 'failed';
	if (toolMessage.type === 'success') {
		const status = toolMessage.result?.status;
		if (status === 'failed') return 'failed';
		if (status === 'cancelled') return 'cancelled';
	}
	return 'completed';
};

const StatusIcon = ({ status }: { status: SubAgentCardStatus }) => {
	switch (status) {
		case 'running':
			return <SubAgentRunningIcon size={14} />;
		case 'completed':
			return <Check size={14} strokeWidth={1.75} style={{ color: 'var(--vscode-charts-green)' }} aria-hidden />;
		case 'failed':
			return <CircleAlert size={14} strokeWidth={1.75} style={{ color: 'var(--vscode-charts-red)' }} aria-hidden />;
		case 'cancelled':
		case 'rejected':
			return <Minus size={14} strokeWidth={1.75} style={{ color: 'var(--vscode-descriptionForeground)' }} aria-hidden />;
	}
};

const buildCompletedStatusLine = (toolMessage: SubAgentCardProps['toolMessage']): string | undefined => {
	if (toolMessage.type !== 'success') return undefined;
	const result = toolMessage.result;
	if (!result || result.status === 'background_launched') return undefined;

	const parts: string[] = [];
	if (result.status === 'failed') parts.push('Failed');
	else if (result.status === 'cancelled') parts.push('Stopped');
	else parts.push('Done');

	if (typeof result.toolUseCount === 'number') {
		parts.push(`${result.toolUseCount} tool${result.toolUseCount !== 1 ? 's' : ''}`);
	}
	if (typeof result.durationMs === 'number' && result.durationMs > 0) {
		parts.push(result.durationMs < 1000 ? `${result.durationMs}ms` : `${(result.durationMs / 1000).toFixed(1)}s`);
	}
	return parts.join(' · ');
};

/** A sub-agent: what it was asked, and what it is doing or how it ended. Opens its whole conversation. */
export const SubAgentCard = ({ toolMessage, isRunning, liveActivity, conversation, onOpen, onStop }: SubAgentCardProps) => {
	const accessor = useAccessor();
	const text = (value: unknown): string => typeof value === 'string' ? value : '';
	const description = text(toolMessage.rawParams?.description) || text(toolMessage.rawParams?.subagent_type) || 'Sub-agent';
	const status = getCardStatus(toolMessage, isRunning);

	const statusLine = useMemo(() => {
		if (status === 'running') {
			return formatSubAgentLiveStatus({ liveActivity, conversation, accessor, isRunning: true });
		}
		if (toolMessage.type === 'tool_error') {
			return toolMessage.result || 'The sub-agent failed';
		}
		if (status === 'rejected') {
			return getTaskToolRejectedStatusLine(toolMessage);
		}
		return buildCompletedStatusLine(toolMessage) ?? formatSubAgentLiveStatus({ conversation, accessor, isRunning: false });
		// `accessor` is a new object on each render and only looks services up.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [status, liveActivity, conversation, toolMessage]);

	return (
		<EditToolCardWrapper>
			<div className='@@ot-agent'>
				<button type='button' onClick={onOpen} aria-label={`Open sub-agent: ${description}`}>
					<span className='@@ot-agent-icon'><StatusIcon status={status} /></span>
					<span className='min-w-0 flex-1'>
						<span className='@@ot-agent-title'>{description}</span>
						{statusLine && (
							<span className='@@ot-agent-status' data-status={status} title={statusLine}>
								{status === 'running' ? <TextShimmer duration={2} spread={2}>{statusLine}</TextShimmer> : statusLine}
							</span>
						)}
					</span>
					<ChevronRight size={14} className='@@ot-agent-open' aria-hidden />
				</button>
				{status === 'running' && <IconAction Icon={Square} size={12} label='Stop sub-agent' onClick={onStop} />}
			</div>
		</EditToolCardWrapper>
	);
};
