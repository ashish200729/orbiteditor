/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import React, { useMemo } from 'react';
import { URI } from '../../../../../../../../../base/common/uri.js';
import { CodeSpans, useHighlightedLines, useLanguageOf } from '../../../markdown/codeHighlight.js';

/** While a file is written only its end is on screen, so only the end is drawn. */
const TAIL_LINES = 60;

export const StreamingCodeView = ({ content, uri, isStreaming = true, emptyLabel }: { content: string; uri?: URI; isStreaming?: boolean; emptyLabel?: string }) => {
	const lines = useHighlightedLines(content, useLanguageOf(uri, content));
	const first = isStreaming ? Math.max(0, lines.length - TAIL_LINES) : 0;
	const visible = useMemo(() => lines.slice(first), [lines, first]);

	if (!content) {
		return emptyLabel ? <div className='@@ot-card-empty'>{emptyLabel}</div> : null;
	}
	return (
		<div className='@@ot-diff'>
			{visible.map((line, i) => <div key={first + i} className='@@ot-diff-line'><CodeSpans line={line} /></div>)}
		</div>
	);
};
