/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import { ComputedDiff } from '../../common/editCodeServiceTypes.js';
import { computeHunks, Hunk, joinLines, splitLines } from '../../common/helpers/lineHunks.js';

export function findDiffs(oldStr: string, newStr: string): ComputedDiff[] {
	const oldLines = splitLines(oldStr), newLines = splitLines(newStr)
	return computeHunks(oldLines, newLines).map((h): ComputedDiff => {
		const code = joinLines(newLines.slice(h.newStart - 1, h.newStart - 1 + h.newCount))
		const originalCode = joinLines(oldLines.slice(h.origStart - 1, h.origStart - 1 + h.origCount))
		const originalStartLine = h.origStart, originalEndLine = h.origStart + h.origCount - 1
		const startLine = h.newStart, endLine = h.newStart + h.newCount - 1
		if (h.origCount === 0) return { type: 'insertion', originalStartLine, code, startLine, endLine }
		if (h.newCount === 0) return { type: 'deletion', originalCode, originalStartLine, originalEndLine, startLine }
		return { type: 'edit', originalCode, originalStartLine, originalEndLine, code, startLine, endLine }
	})
}

export const hunkOfDiff = (d: ComputedDiff): Hunk => ({
	origStart: d.originalStartLine,
	origCount: d.type === 'insertion' ? 0 : d.originalEndLine - d.originalStartLine + 1,
	newStart: d.startLine,
	newCount: d.type === 'deletion' ? 0 : d.endLine - d.startLine + 1,
})
