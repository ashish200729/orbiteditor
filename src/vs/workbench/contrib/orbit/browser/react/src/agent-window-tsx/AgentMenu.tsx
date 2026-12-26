/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import * as React from 'react';
import { createPortal } from 'react-dom';
import { getConnectedDocument, getConnectedWindow, getThemedPortalHost } from '../util/connectedWindow.js';

const PADDING = 8;
const GAP = 4;

/** Up/Down/Home/End move between the menu items inside `e.currentTarget`. Buttons handle Enter and Space. */
export const onMenuArrowKeys = (e: React.KeyboardEvent<HTMLElement>): void => {
	const items = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('[role^="menuitem"]:not(:disabled):not([aria-disabled="true"])'));
	if (items.length === 0) {
		return;
	}
	const current = items.indexOf((e.target as HTMLElement).closest<HTMLElement>('[role^="menuitem"]')!);
	const next = e.key === 'ArrowDown' ? (current + 1) % items.length
		: e.key === 'ArrowUp' ? (current <= 0 ? items.length - 1 : current - 1)
			: e.key === 'Home' ? 0
				: e.key === 'End' ? items.length - 1
					: undefined;
	if (next !== undefined) {
		e.preventDefault();
		items[next].focus();
	}
};

/** A menu below its anchor, kept inside the window it is painted in. Escape gives focus back to the anchor. */
export const AgentMenu = ({ anchorRef, onClose, width, label, children }: {
	anchorRef: React.RefObject<HTMLElement | null>;
	onClose: () => void;
	width: number;
	label: string;
	children: React.ReactNode;
}) => {
	const menuRef = React.useRef<HTMLDivElement | null>(null);
	const [pos, setPos] = React.useState<{ top: number; left: number } | null>(null);

	React.useLayoutEffect(() => {
		const anchor = anchorRef.current;
		const menu = menuRef.current;
		if (!anchor || !menu) {
			return;
		}
		const win = getConnectedWindow(anchor) as Window & typeof globalThis;
		const place = () => {
			const rect = anchor.getBoundingClientRect();
			const height = menu.offsetHeight;
			const below = rect.bottom + GAP;
			const above = rect.top - GAP - height;
			setPos({
				left: Math.max(PADDING, Math.min(rect.left, win.innerWidth - PADDING - width)),
				top: below + height <= win.innerHeight - PADDING || above < PADDING ? below : above,
			});
		};
		place();
		const ro = new win.ResizeObserver(place);
		ro.observe(menu);
		win.addEventListener('resize', place);
		return () => { ro.disconnect(); win.removeEventListener('resize', place); };
	}, [anchorRef, width]);

	React.useEffect(() => {
		menuRef.current?.querySelector<HTMLElement>('[aria-checked="true"], [role^="menuitem"]:not(:disabled)')?.focus();
		const doc = getConnectedDocument(anchorRef.current);
		const onPointerDown = (e: PointerEvent) => {
			const target = e.target as Node;
			if (!menuRef.current?.contains(target) && !anchorRef.current?.contains(target)) {
				onClose();
			}
		};
		const onKeyDown = (e: KeyboardEvent) => {
			if (e.key === 'Escape') {
				e.preventDefault();
				e.stopPropagation();
				onClose();
				anchorRef.current?.focus();
			}
		};
		doc.addEventListener('pointerdown', onPointerDown, true);
		doc.addEventListener('keydown', onKeyDown, true);
		return () => {
			doc.removeEventListener('pointerdown', onPointerDown, true);
			doc.removeEventListener('keydown', onKeyDown, true);
		};
	}, [anchorRef, onClose]);

	return createPortal(
		<div
			ref={menuRef}
			role="menu"
			aria-label={label}
			className="agent-workspace-picker agent-menu"
			style={{ width, top: pos?.top ?? 0, left: pos?.left ?? 0, visibility: pos ? 'visible' : 'hidden' }}
			onKeyDown={onMenuArrowKeys}
		>
			{children}
		</div>,
		getThemedPortalHost(anchorRef.current),
	);
};
