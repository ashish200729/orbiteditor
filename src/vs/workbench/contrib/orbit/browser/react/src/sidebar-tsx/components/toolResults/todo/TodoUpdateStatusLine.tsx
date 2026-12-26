/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import React from 'react';
import { TextShimmer } from '../../../../util/TextShimmer.js';
import { getStreamingTodoTitle, TodoUpdatePresentation } from './todoLabels.js';

export const TodoUpdateStatusLine = ({ presentation, isStreaming = false }: { presentation: TodoUpdatePresentation; isStreaming?: boolean }) => (
	<div className='@@ot-row'>
		<span className='shrink-0'>
			{isStreaming ? <TextShimmer duration={2} spread={2}>{getStreamingTodoTitle(presentation)}</TextShimmer> : presentation.title}
		</span>
		{presentation.subtitle && <span className='@@ot-row-target'>{presentation.subtitle}</span>}
	</div>
);
