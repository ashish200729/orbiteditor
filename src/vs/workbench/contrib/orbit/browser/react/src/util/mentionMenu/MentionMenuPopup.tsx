/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import { ChevronLeft, ChevronRight, LoaderCircle } from 'lucide-react';
import { useScrollIntoView } from '../anchoredMenu.js';
import { mentionCategories } from './mentionSources.js';
import type { MentionMenu } from './useMentionMenu.js';

export const MentionMenuPopup = ({ menu }: { menu: MentionMenu }) => {
	const { items, activeIdx, category, query, isLoading, notice } = menu;
	const activeRef = useScrollIntoView([activeIdx, items]);
	const info = mentionCategories.find(c => c.id === category);
	const firstCategory = items.findIndex(item => item.category);

	return <div
		ref={menu.placement.menuRef}
		style={menu.placement.style}
		className='@@orbit-menu'
		// Keep focus, and the caret, in the message box.
		onMouseDown={e => e.preventDefault()}
		onWheel={e => e.stopPropagation()}
	>
		{info && <button type='button' className='@@orbit-menu-back' onClick={menu.leaveCategory}>
			<ChevronLeft size={14} aria-hidden />
			{info.label}
		</button>}
		<div className='@@orbit-menu-list' role='listbox' aria-label={info?.label ?? 'Add context'}>
			{items.map((item, i) => <div
				key={item.id}
				ref={i === activeIdx ? el => { activeRef.current = el; } : undefined}
				role='option'
				aria-selected={i === activeIdx}
				className={`@@orbit-menu-row ${!query && !category && i === firstCategory && i > 0 ? '@@orbit-menu-row--after-gap' : ''}`}
				title={item.detail ? `${item.label}\n${item.detail}` : item.label}
				onMouseMove={() => { if (i !== activeIdx) menu.setActiveIdx(i); }}
				onClick={() => { void menu.pick(item); }}
			>
				<item.icon size={14} className='@@orbit-menu-icon' aria-hidden />
				<span className='@@orbit-menu-label'>{item.label}</span>
				{item.detail && <span className='@@orbit-menu-detail'>{item.detail}</span>}
				{item.category && <ChevronRight size={14} className='@@orbit-menu-icon @@orbit-menu-end' aria-hidden />}
				{menu.isPicking && i === activeIdx && <LoaderCircle size={14} className='@@orbit-menu-icon @@orbit-menu-end @@orbit-spin' aria-hidden />}
			</div>)}
			{items.length === 0 && <div className='@@orbit-menu-note' role='status'>
				{isLoading ? 'Searching…' : info && !query ? info.empty : 'No results'}
			</div>}
		</div>
		{notice && <div className='@@orbit-menu-notice' role='status'>{notice}</div>}
	</div>;
};
