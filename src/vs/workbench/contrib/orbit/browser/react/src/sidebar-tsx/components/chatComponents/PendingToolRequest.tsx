/*---------------------------------------------------------------------------------------------
 *  Copyright 2025 Glass Devtools, Inc. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------------*/

import React from 'react';
import { ToolMessage } from '../../../../../../common/chatThreadServiceTypes.js';
import { ToolName } from '../../../../../../common/toolsServiceTypes.js';
import { useStreamSelector } from '../../hooks/useStreamSelector.js';
import { getTitle } from '../../constants/toolHelpers.js';
import { ToolApprovalCardShell } from '../toolApproval/ToolApprovalCardShell.js';
import { ToolApprovalPreview, isBrowserOpenToolRequest } from '../toolApproval/ToolApprovalPreview.js';
import { ToolApprovalActions } from '../toolApproval/ToolApprovalActions.js';

/** A tool call that waits for approval. Edits and questions have their own cards. */
export const PendingToolRequest = ({ toolMessage, threadId }: { toolMessage: ToolMessage<ToolName>, threadId: string }) => {
	const isActive = useStreamSelector(threadId, state => state?.isRunning === 'awaiting_user' && state.pendingToolRequestId === toolMessage.id);
	const title = getTitle(toolMessage);

	const isBrowserOpen = isBrowserOpenToolRequest(toolMessage);

	const header = (
		<div className='@@ot-card-header'>
			<span className='@@ot-card-title'>{title}</span>
		</div>
	);

	return (
		<ToolApprovalCardShell
			header={header}
			isActive={isActive}
			footer={
				<ToolApprovalActions
					toolName={toolMessage.name}
					toolId={toolMessage.id}
					threadId={threadId}
					approveLabelOverride={isBrowserOpen ? 'Open browser' : undefined}
					approveAriaOverride={isBrowserOpen ? 'Open the Orbit browser and continue' : undefined}
				/>
			}
		>
			<ToolApprovalPreview toolMessage={toolMessage} />
		</ToolApprovalCardShell>
	);
};
