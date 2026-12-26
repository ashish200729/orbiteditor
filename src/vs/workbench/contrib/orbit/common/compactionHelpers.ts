/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

// Pure helpers for Cursor-style context compaction. Kept free of workbench/DI dependencies so
// the boundary math (the easy-to-get-wrong part) is unit-testable in isolation.

/** Minimal per-message projection the boundary selector needs. */
export interface CompactionMsgInfo {
	/** Number of characters this message contributes to the LLM payload. */
	sendChars: number;
	/** True for 'user' messages — the preferred point to start the kept tail (no orphaned tool_result). */
	isUserBoundary: boolean;
	/** True for 'assistant' messages. Their tool results follow them, so a tail may also start here. */
	isAssistantBoundary?: boolean;
}

export interface CompactionBoundaryParams {
	messages: CompactionMsgInfo[];
	/** Index to start summarizing from (exclusive of anything kept as the verbatim task head). */
	startIdx: number;
	/** Target size (in chars) of the recent transcript to keep verbatim. */
	targetTailChars: number;
	/** Minimum number of messages that must be summarized for compaction to be worthwhile. */
	minRange: number;
}

/**
 * Choose the index in `messages` where the kept (verbatim) tail begins. Everything in
 * [startIdx, boundary) gets summarized; [boundary, end) is kept as-is.
 *
 * The boundary is the next user message, or else the next assistant message: a long agent run has
 * one user message and hundreds of tool calls, and would otherwise never be compacted. Either way
 * the kept tail never begins with a tool_result whose tool_use was summarized away.
 *
 * Returns null when compaction isn't worthwhile (no boundary in the recent region, or the range
 * to summarize is smaller than `minRange`).
 */
export function selectCompactionBoundary({ messages, startIdx, targetTailChars, minRange }: CompactionBoundaryParams): number | null {
	const n = messages.length
	if (startIdx < 0 || startIdx >= n) return null

	// Walk backward from the end accumulating chars until we've covered ~targetTailChars.
	let acc = 0
	let boundary = n
	for (let i = n - 1; i > startIdx; i--) {
		acc += messages[i].sendChars
		if (acc >= targetTailChars) { boundary = i; break }
	}

	// Snap the boundary forward so the kept tail starts cleanly.
	const snap = (isBoundary: (m: CompactionMsgInfo) => boolean | undefined) => {
		for (let i = boundary; i < n; i++) if (isBoundary(messages[i])) return i
		return null
	}
	const snapped = snap(m => m.isUserBoundary) ?? snap(m => m.isAssistantBoundary)
	if (snapped === null) return null         // no boundary in the recent region
	boundary = snapped
	if (boundary - startIdx < minRange) return null // not enough to summarize
	return boundary
}
