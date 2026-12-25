/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

/** What an agent is doing, as shown in the agent list. `undefined` means idle. */
export type AgentRunStatus = 'running' | 'needsApproval' | 'failed' | undefined;

export const agentRunStatusOf = (stream: { isRunning?: string; error?: unknown } | undefined): AgentRunStatus =>
	stream?.isRunning === 'awaiting_user' ? 'needsApproval'
		: stream?.isRunning ? 'running'
			: stream?.error ? 'failed'
				: undefined;

/** A moment the user may want to know about while looking at something else. */
export type AgentEvent = 'needsApproval' | 'finished' | 'failed';

/** The event, if any, that a settled status change stands for. */
export const agentEventOf = (from: AgentRunStatus, to: AgentRunStatus): AgentEvent | undefined => {
	if (from === to) {
		return undefined;
	}
	if (to === 'needsApproval' || to === 'failed') {
		return to;
	}
	return to === undefined && from === 'running' ? 'finished' : undefined;
};

export const agentWindowTitle = (projectName: string | undefined, attentionCount: number): string =>
	`${attentionCount > 0 ? `(${attentionCount}) ` : ''}${projectName ? `${projectName} — ` : ''}Agents`;
