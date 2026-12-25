/*---------------------------------------------------------------------------------------------
 *  Copyright 2025 Glass Devtools, Inc. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------------*/

import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { TextShimmer } from '../../../util/TextShimmer.js';
import { CollapsibleSection } from '../wrappers/CollapsibleSection.js';

interface ReasoningWrapperProps {
	isDoneReasoning: boolean;
	isStreaming: boolean;
	reasoningContentLength?: number;
	/** Names the message, so the time measured while it streamed is still known once it is finished. */
	durationKey: string;
	children: React.ReactNode;
}

const formatThoughtDuration = (totalSeconds: number): string => {
	const seconds = Math.max(1, Math.round(totalSeconds));
	if (seconds < 60) {
		return `${seconds}s`;
	}
	const minutes = Math.floor(seconds / 60);
	const remainder = seconds % 60;
	return remainder > 0 ? `${minutes}m ${remainder}s` : `${minutes}m`;
};

/** Measured while streaming. A chat that is loaded from disk has no timing, and its label says only "Thought". */
const measuredDurations = new Map<string, number>();

export const ReasoningWrapper = ({
	isDoneReasoning,
	isStreaming,
	reasoningContentLength = 0,
	durationKey,
	children,
}: ReasoningWrapperProps) => {
	const isActivelyThinking = isStreaming && !isDoneReasoning;
	const [isOpen, setIsOpen] = useState(isActivelyThinking);
	const durationSeconds = measuredDurations.get(durationKey);
	const startTimeRef = useRef<number | null>(null);
	const contentRef = useRef<HTMLDivElement | null>(null);
	const contentId = useId();
	const wasActivelyThinkingRef = useRef(isActivelyThinking);

	// Saved at every step rather than at the end: a message that thinks and then calls a tool is replaced
	// by its finished copy without ever showing that it is done.
	useEffect(() => {
		if (!isActivelyThinking) return;
		startTimeRef.current ??= Date.now();
		measuredDurations.set(durationKey, (Date.now() - startTimeRef.current) / 1000);
	}, [isActivelyThinking, durationKey, reasoningContentLength]);

	// Collapse to summary pill when reasoning finishes (keep header visible)
	useEffect(() => {
		if (wasActivelyThinkingRef.current && !isActivelyThinking) {
			setIsOpen(false);
		}
		wasActivelyThinkingRef.current = isActivelyThinking;
	}, [isActivelyThinking]);

	// Auto-scroll while actively thinking and expanded
	useEffect(() => {
		if (!isOpen || !isActivelyThinking) return;

		const div = contentRef.current;
		if (!div) return;

		const rafId = requestAnimationFrame(() => {
			div.scrollTop = div.scrollHeight;
		});
		return () => cancelAnimationFrame(rafId);
	}, [reasoningContentLength, isOpen, isActivelyThinking]);

	const toggleOpen = useCallback(() => {
		setIsOpen(prev => !prev);
	}, []);

	const label = isActivelyThinking
		? 'Thinking'
		: durationSeconds !== undefined
			? `Thought for ${formatThoughtDuration(durationSeconds)}`
			: 'Thought';

	return (
		<div>
			<button type='button' className='@@ot-row' onClick={toggleOpen} aria-expanded={isOpen} aria-controls={contentId}>
				<ChevronRight size={12} className='@@ot-row-caret' aria-hidden />
				{isActivelyThinking ? <TextShimmer duration={2} spread={2}>{label}</TextShimmer> : <span className='truncate'>{label}</span>}
			</button>

			<CollapsibleSection isOpen={isOpen} contentClassName='@@ot-row-children'>
				<div
					id={contentId}
					role='region'
					aria-label='Reasoning'
					ref={contentRef}
					className='@@ot-thought'
					data-streaming={isActivelyThinking}
				>
					{children}
				</div>
			</CollapsibleSection>
		</div>
	);
};
