/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

/**
 * `anchorIndex` is the user message of the turn that should sit at the top while its answer grows
 * below it. `seq` changes each time something asks to go to the latest message.
 */
export type ChatScrollPolicy = { anchorIndex: number | null; seq: number };

export type ChatScrollActions = {
	scrollToBottom: () => void;
	scrollToTurnAnchor: () => void;
};

export type ScrollMetrics = { scrollTop: number; scrollHeight: number; clientHeight: number };

/** How far from the bottom still counts as "at the bottom". */
export const FOLLOW_THRESHOLD_PX = 24;

export const distanceFromBottom = ({ scrollTop, scrollHeight, clientHeight }: ScrollMetrics): number =>
	Math.max(0, scrollHeight - clientHeight - scrollTop);

/**
 * Whether to keep following the stream after a scroll event. Reaching the bottom starts it, scrolling
 * up stops it, and scrolling down part of the way changes nothing.
 */
export const nextFollow = (follow: boolean, previousScrollTop: number, metrics: ScrollMetrics): boolean => {
	if (distanceFromBottom(metrics) <= FOLLOW_THRESHOLD_PX) {
		return true;
	}
	return follow && metrics.scrollTop >= previousScrollTop - 1;
};

/**
 * Empty room under the active turn, so its user message can reach the top of the view while the
 * answer is short. It shrinks to 0 as the answer fills the view.
 */
export const turnSpacerHeight = (clientHeight: number, turnHeight: number): number =>
	Math.max(0, Math.round(clientHeight - turnHeight));
