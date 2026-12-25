/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import React from 'react';
import { RotateCcw } from 'lucide-react';
import { useAccessor, useRemoteTasks, useThreadRunningState } from '../../../util/services.js';
import { IconAction } from '../../../markdown/IconAction.js';

type CheckpointProps = {
	threadId: string;
	userMessageIdx: number;
	/** The user already went back to this point. */
	isActive: boolean;
};

const TERMINAL_REMOTE_STATES = new Set<string>(['COMPLETED', 'FAILED', 'CANCELLED', 'TIMED_OUT', 'LOST']);

/** Puts the files back to how they were before a message. Lives in that message's hover controls. */
export const Checkpoint = ({ threadId, userMessageIdx, isActive }: CheckpointProps) => {
	const chatThreadService = useAccessor().get('IChatThreadService');
	const isRunning = useThreadRunningState(threadId);
	const remoteIsRunning = useRemoteTasks().some(task => task.editorThreadId === threadId && !TERMINAL_REMOTE_STATES.has(task.state));
	// Only this thread's own run blocks it. Another thread running in the background is fine.
	const isDisabled = !!isRunning || remoteIsRunning;

	return (
		<IconAction
			Icon={RotateCcw}
			size={13}
			label={isActive ? 'Files are restored to this point' : 'Restore files to before this message'}
			hint={isDisabled ? 'stop the agent first' : undefined}
			aria-disabled={isDisabled}
			pressed={isActive}
			onClick={() => {
				if (!isDisabled) {
					chatThreadService.jumpToCheckpointBeforeMessageIdx({ threadId, messageIdx: userMessageIdx, jumpToUserModified: false });
				}
			}}
		/>
	);
};
