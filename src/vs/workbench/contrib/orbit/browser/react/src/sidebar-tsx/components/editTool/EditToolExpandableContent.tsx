/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import React, { useLayoutEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronUp } from 'lucide-react';
import { editToolStrings } from './editToolStrings.js';
import { EDIT_TOOL_HEIGHTS } from './editToolSizing.js';

/**
 * Holds a card's code at a height that does not change between "writing", "applying" and "done", so
 * nothing below it moves. While code arrives it stays at the end; afterwards the user can open it up.
 */
export const EditToolExpandableContent = ({ children, isStreaming = false, hideControls = false }: {
	children: React.ReactNode;
	isStreaming?: boolean;
	hideControls?: boolean;
}) => {
	const [isExpanded, setIsExpanded] = useState(false);
	const [isOverflowing, setIsOverflowing] = useState(false);
	const viewportRef = useRef<HTMLDivElement>(null);
	const contentRef = useRef<HTMLDivElement>(null);

	useLayoutEffect(() => {
		const viewport = viewportRef.current;
		const content = contentRef.current;
		if (!viewport || !content) {
			return;
		}
		const update = () => {
			setIsOverflowing(content.offsetHeight > EDIT_TOOL_HEIGHTS.collapsed + 8);
			if (isStreaming) {
				viewport.scrollTop = viewport.scrollHeight;
			}
		};
		update();
		const observer = new ResizeObserver(update);
		observer.observe(content);
		return () => observer.disconnect();
	}, [isStreaming]);

	return (
		<>
			<div
				ref={viewportRef}
				className='@@ot-card-viewport'
				data-streaming={isStreaming}
				data-clipped={isOverflowing && !isExpanded}
				style={{ maxHeight: isExpanded ? EDIT_TOOL_HEIGHTS.expanded : EDIT_TOOL_HEIGHTS.collapsed }}
			>
				<div ref={contentRef}>{children}</div>
			</div>
			{isOverflowing && !isStreaming && !hideControls && (
				<button type='button' className='@@ot-card-expand' onClick={() => setIsExpanded(v => !v)} aria-expanded={isExpanded}>
					{isExpanded ? <ChevronUp size={12} aria-hidden /> : <ChevronDown size={12} aria-hidden />}
					{isExpanded ? editToolStrings.collapse : editToolStrings.showAll}
				</button>
			)}
		</>
	);
};
