/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import React from 'react';
import { GitFork, MessagesSquare } from 'lucide-react';
import { useAccessor } from '../../../util/services.js';
import { useConnectedWindow } from '../../contexts/ConnectedWindowContext.js';
import { CopyButton } from '../../../markdown/ApplyBlockHoverButtons.js';
import { IconAction } from '../../../markdown/IconAction.js';
import { chatToMarkdown, responseToMarkdown } from '../../utils/transcript.js';

/** Copy and fork, under an answer. Shown on the newest answer, and on hover or focus for older ones. */
export const ResponseActions = React.memo(({ threadId, threadIndex, isLast }: { threadId: string; threadIndex: number; isLast: boolean }) => {
	const accessor = useAccessor();
	const chatThreadsService = accessor.get('IChatThreadService');
	const isPopout = useConnectedWindow() !== globalThis.window;
	const messages = () => chatThreadsService.getThread(threadId)?.messages ?? [];

	const fork = () => {
		const forkedId = chatThreadsService.duplicateThread(threadId, threadIndex);
		if (forkedId) {
			chatThreadsService.switchToThread(forkedId, { inAgentWindow: isPopout });
		}
	};

	return (
		<div className='@@ot-response-actions' data-last={isLast} role='toolbar' aria-label='Response actions'>
			<CopyButton codeStr={() => responseToMarkdown(messages(), threadIndex)} toolTipName='Copy response' />
			<CopyButton codeStr={() => chatToMarkdown(messages())} toolTipName='Copy whole chat' Icon={MessagesSquare} />
			<IconAction Icon={GitFork} label='Fork chat from here' onClick={fork} />
		</div>
	);
});
