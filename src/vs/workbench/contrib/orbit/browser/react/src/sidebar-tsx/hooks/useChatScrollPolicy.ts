/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import { useEffect, useMemo, useRef, useState } from 'react';
import { ChatScrollActions, ChatScrollPolicy } from '../utils/scrollUtils.js';

/**
 * Says what the transcript should scroll to: sending a message moves its turn to the top of the view.
 * The caller mounts one of these per thread, so a thread switch starts fresh.
 */
export const useChatScrollPolicy = (userMessageIndices: number[]): { policy: ChatScrollPolicy; scrollActions: ChatScrollActions } => {
	const [policy, setPolicy] = useState<ChatScrollPolicy>({ anchorIndex: null, seq: 0 });
	const indicesRef = useRef(userMessageIndices);
	indicesRef.current = userMessageIndices;

	// Stable, because every message row receives it: a new identity would render the whole thread again.
	const scrollActions = useMemo<ChatScrollActions>(() => ({
		scrollToBottom: () => setPolicy(prev => ({ ...prev, seq: prev.seq + 1 })),
		scrollToTurnAnchor: () => setPolicy(prev => ({ anchorIndex: indicesRef.current.at(-1) ?? null, seq: prev.seq + 1 })),
	}), []);

	const previousCountRef = useRef(userMessageIndices.length);
	useEffect(() => {
		if (userMessageIndices.length > previousCountRef.current) {
			scrollActions.scrollToTurnAnchor();
		}
		previousCountRef.current = userMessageIndices.length;
	}, [userMessageIndices.length, scrollActions]);

	return { policy, scrollActions };
};
