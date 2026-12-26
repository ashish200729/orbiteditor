/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import React, { useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { TextShimmer } from '../../../util/TextShimmer.js';
import { CollapsibleSection } from '../wrappers/CollapsibleSection.js';

export type ToolHeaderParams = {
	icon?: React.ReactNode;
	iconTooltip?: string;
	title: React.ReactNode;
	desc1: React.ReactNode;
	desc1OnClick?: () => void;
	desc2?: React.ReactNode;
	isError?: boolean;
	/** Extra detail, shown in the tooltip of the row. */
	info?: string;
	desc1Info?: string;
	isRejected?: boolean;
	numResults?: number;
	hasNextPage?: boolean;
	children?: React.ReactNode;
	onClick?: () => void;
	isRunning?: boolean;
	compact?: boolean;
}

/** One tool call as one line: "Read math.ts lines 1-40". It opens to show its result, or acts on click. */
export const ToolHeaderWrapper = React.memo(({ icon, iconTooltip, title, desc1, desc1OnClick, desc1Info, desc2, numResults, hasNextPage, children, info, isError, onClick, isRejected, isRunning = false, compact = false }: ToolHeaderParams) => {
	const [isOpen, setIsOpen] = useState(false);
	const errorText = isError && typeof desc1 === 'string' ? desc1 : undefined;
	// A failed call opens to its full error, which one line has no room for.
	const body = errorText ? <pre className='@@ot-row-error'>{errorText}</pre> : compact ? undefined : children;
	const isExpandable = !!body;
	const isInteractive = isExpandable || !!onClick;

	const toggle = () => {
		if (isExpandable) {
			setIsOpen(v => !v);
		} else {
			onClick?.();
		}
	};

	// A desc1 that is an element (the results preview) opens its own popup on hover.
	const details = React.isValidElement(desc1) ? '' : [desc1Info, info].filter(Boolean).join(' · ');

	return (
		<div className='flex flex-col min-w-0 w-full'>
			<div
				className='@@ot-row'
				role={isInteractive ? 'button' : undefined}
				tabIndex={isInteractive ? 0 : undefined}
				aria-expanded={isExpandable ? isOpen : undefined}
				data-muted={isRejected}
				onClick={isInteractive ? toggle : undefined}
				onKeyDown={isInteractive ? event => {
					if (event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ')) {
						event.preventDefault();
						toggle();
					}
				} : undefined}
				{...(details ? {
					'data-tooltip-id': 'void-tooltip',
					'data-tooltip-content': details,
					'data-tooltip-place': 'top',
					'data-tooltip-delay-show': 600,
				} : {})}
			>
				{isExpandable && <ChevronRight size={12} className='@@ot-row-caret' aria-hidden />}
				{icon && <span className='shrink-0 flex' title={iconTooltip}>{icon}</span>}
				<span className='shrink-0'>
					{isRunning && typeof title === 'string' ? <TextShimmer duration={2} spread={2}>{title}</TextShimmer> : title}
				</span>
				{desc1 && (desc1OnClick && typeof desc1 === 'string'
					? <button type='button' className='@@ot-row-target' onClick={event => { event.stopPropagation(); desc1OnClick(); }}>{desc1}</button>
					: <span className='@@ot-row-target' data-link={!!onClick && !isError}>{desc1}</span>)}
				{numResults !== undefined && !isRejected && (
					<span className='shrink-0 opacity-70'>{numResults}{hasNextPage ? '+' : ''} result{numResults === 1 ? '' : 's'}</span>
				)}
				{desc2 && <span className='@@ot-row-extra'>{desc2}</span>}
			</div>

			{isExpandable && (
				<CollapsibleSection isOpen={isOpen} contentClassName='@@ot-row-children'>
					{body}
				</CollapsibleSection>
			)}
		</div>
	);
});
