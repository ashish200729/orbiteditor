/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import type { ComputedDiff } from '../../../../../common/editCodeServiceTypes.js';

export type LineStats = { additions: number; deletions: number };

const lineCount = (text: string): number => text === '' ? 0 : text.replace(/\n$/, '').split('\n').length;

/** Lines added and removed by the changes that still wait for review. */
export const sumDiffLines = (diffs: Iterable<ComputedDiff>): LineStats => {
	const stats: LineStats = { additions: 0, deletions: 0 };
	for (const diff of diffs) {
		if (diff.type !== 'deletion') {
			stats.additions += lineCount(diff.code);
		}
		if (diff.type !== 'insertion') {
			stats.deletions += lineCount(diff.originalCode);
		}
	}
	return stats;
};
