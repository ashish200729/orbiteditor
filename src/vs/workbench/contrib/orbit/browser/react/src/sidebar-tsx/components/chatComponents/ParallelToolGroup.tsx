/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import React, { useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { useAccessor } from '../../../util/services.js';
import { TextShimmer } from '../../../util/TextShimmer.js';
import { formatExploredSummary } from '../../utils/explorationTools.js';
import { formatRunningExplorationTool } from '../../utils/toolLogFormat.js';
import { ToolChatMessage } from '../../utils/transcript.js';
import { ChatBubble } from './ChatBubble.js';
import { CollapsibleSection } from '../wrappers/CollapsibleSection.js';

type ParallelToolGroupProps = {
	tools: readonly { index: number; message: ToolChatMessage }[];
	threadId: string;
	threadIndexOf: (index: number) => number;
	isCheckpointGhost: boolean;
};

const areEqual = (a: ParallelToolGroupProps, b: ParallelToolGroupProps): boolean => a.threadId === b.threadId
	&& a.isCheckpointGhost === b.isCheckpointGhost
	&& a.tools.length === b.tools.length
	&& a.tools.every((tool, i) => tool.message === b.tools[i].message && a.threadIndexOf(tool.index) === b.threadIndexOf(b.tools[i].index));

/** A run of reads and searches as one line: what is being read now, then "Read 3 files, searched 2 times". */
export const ParallelToolGroup = React.memo(({ tools, threadId, threadIndexOf, isCheckpointGhost }: ParallelToolGroupProps) => {
	const accessor = useAccessor();
	const [isExpanded, setIsExpanded] = useState(false);
	const messages = tools.map(tool => tool.message);
	const running = messages.filter(message => message.type === 'running_now').at(-1);

	const rows = () => tools.map(({ index, message }) => (
		<ChatBubble
			key={message.id || index}
			chatMessage={message}
			messageIdx={threadIndexOf(index)}
			isCommitted
			threadId={threadId}
			isCheckpointGhost={isCheckpointGhost}
			scrollActions={null}
			toolRenderCompact
		/>
	));

	// One finished call says more on its own row ("Read math.ts 1-9") than a summary would.
	if (tools.length === 1 && !running) {
		return <>{rows()}</>;
	}

	return (
		<div className='flex flex-col min-w-0 w-full'>
			<button type='button' className='@@ot-row' onClick={() => setIsExpanded(v => !v)} aria-expanded={isExpanded}>
				<ChevronRight size={12} className='@@ot-row-caret' aria-hidden />
				<span className='truncate min-w-0'>
					{running
						? <TextShimmer duration={2} spread={2}>{formatRunningExplorationTool(running, accessor)}</TextShimmer>
						: formatExploredSummary(messages)}
				</span>
			</button>
			<CollapsibleSection isOpen={isExpanded} contentClassName='@@ot-row-children'>
				{rows()}
			</CollapsibleSection>
		</div>
	);
}, areEqual);
