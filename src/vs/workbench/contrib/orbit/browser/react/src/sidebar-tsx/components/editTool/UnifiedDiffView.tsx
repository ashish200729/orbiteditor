/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import React, { useMemo, useState } from 'react';
import { URI } from '../../../../../../../../../base/common/uri.js';
import { CodeSpans, HighlightedLine, useHighlightedLines, useLanguageOf } from '../../../markdown/codeHighlight.js';
import { computeStreamingDiffLines, computeUnifiedDiffLines, UnifiedDiffLine } from './unifiedDiffUtils.js';
import { editToolStrings } from './editToolStrings.js';

/** A bigger diff draws this much until the user asks for the rest. */
const MAX_INITIAL_LINES = 300;

const DiffRow = React.memo(({ type, line }: { type: UnifiedDiffLine['type']; line: HighlightedLine }) => (
	<div className='@@ot-diff-line' data-type={type}><CodeSpans line={line} /></div>
));

/**
 * A diff as plain rows, colored by the editor's grammar for the file. It is not a Monaco editor: one
 * per card is slow to create, flickers, and measures 0px at the end of the chat.
 */
export const UnifiedDiffView = ({ uri, oldString, newString, isComplete }: {
	uri?: URI;
	oldString: string;
	newString: string;
	language?: string;
	/** False while text still arrives. The exact diff is quadratic over a stream, so it runs once at the end. */
	isComplete?: boolean;
}) => {
	const [isWhole, setIsWhole] = useState(false);
	const diffLines = useMemo(
		() => isComplete === false ? computeStreamingDiffLines(oldString, newString) : computeUnifiedDiffLines(oldString, newString),
		[oldString, newString, isComplete],
	);
	const language = useLanguageOf(uri, newString || oldString);
	const oldLines = useHighlightedLines(oldString, language);
	const newLines = useHighlightedLines(newString, language);

	if (diffLines.length === 0) {
		return <div className='@@ot-card-empty'>{isComplete === false ? editToolStrings.preparingPreview : editToolStrings.noChanges}</div>;
	}

	const hiddenCount = isWhole ? 0 : Math.max(0, diffLines.length - MAX_INITIAL_LINES);
	let oldIndex = 0;
	let newIndex = 0;

	return (
		<div className='@@ot-diff'>
			{diffLines.slice(0, diffLines.length - hiddenCount).map((line, i) => {
				const highlighted = line.type === 'removed' ? oldLines[oldIndex] : newLines[newIndex];
				if (line.type !== 'added') { oldIndex++; }
				if (line.type !== 'removed') { newIndex++; }
				return <DiffRow key={i} type={line.type} line={highlighted ?? [{ text: line.content, className: '' }]} />;
			})}
			{hiddenCount > 0 && (
				<button type='button' className='@@ot-text-action' onClick={() => setIsWhole(true)} aria-expanded={false}>Show {hiddenCount} more lines</button>
			)}
		</div>
	);
};
