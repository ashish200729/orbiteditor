/*---------------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------------*/

import React from 'react';
import { Check } from 'lucide-react';
import { useScrollIntoView } from '../anchoredMenu.js';
import type { SlashMenu } from './useSlashMenu.js';

export const SlashMenuPopup = ({ slash }: { slash: SlashMenu }) => {
	const { placement, sections, activeIdx, selectAt, setActiveIdx } = slash;
	const activeRef = useScrollIntoView([activeIdx, sections]);

	let idx = -1;
	return <div
		ref={placement.menuRef}
		style={placement.style}
		className='@@orbit-menu'
		onWheel={(e) => e.stopPropagation()}
		// Keep focus, and the caret, in the message box.
		onMouseDown={(e) => e.preventDefault()}
	>
		<div className='@@orbit-menu-list' role='listbox' aria-label='Commands'>
			{sections.map((section, i) => <React.Fragment key={section.title ?? i}>
				{section.title && <div className='@@orbit-menu-heading'>{section.title}</div>}
				{section.rows.map(row => {
					const at = ++idx;
					const isActive = at === activeIdx;
					const common = {
						ref: isActive ? (el: HTMLElement | null) => { activeRef.current = el; } : undefined,
						role: 'option',
						'aria-selected': isActive,
						onMouseMove: () => { if (!isActive) setActiveIdx(at); },
						onClick: () => selectAt(at),
					};
					if (row.kind === 'showmore') {
						return <div key={`showmore:${row.categoryId}`} {...common} className='@@orbit-menu-row @@orbit-menu-row--quiet'>Show {row.hiddenCount} more</div>;
					}
					const { item } = row;
					return <div key={item.id} {...common} className='@@orbit-menu-row' title={item.detail || item.name}>
						<item.icon size={14} className='@@orbit-menu-icon' aria-hidden />
						<span className='@@orbit-menu-label'>{item.name}</span>
						{item.detail && <span className='@@orbit-menu-detail'>{item.detail}</span>}
						{item.isActive && <Check size={14} className='@@orbit-menu-icon @@orbit-menu-end' aria-label='Current' />}
					</div>;
				})}
			</React.Fragment>)}
			{idx < 0 && <div className='@@orbit-menu-note'>No matches</div>}
		</div>
	</div>;
};
