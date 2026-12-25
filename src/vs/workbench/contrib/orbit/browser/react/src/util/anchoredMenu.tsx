/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import { CSSProperties, RefObject, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { getConnectedDocument, getConnectedWindow } from './connectedWindow.js';

const EDGE = 8;

/**
 * Places a menu next to `anchor` and closes it on an outside click.
 *
 * It measures in the window the anchor is painted in, so menus stay on screen in the Agents window,
 * and it picks above or below once per opening, so a menu does not jump sides while its list changes.
 */
export const useAnchoredMenu = ({ isOpen, anchor, onClose, maxHeight = 320, width, gap = 4 }: {
	isOpen: boolean;
	anchor: RefObject<HTMLElement | null>;
	onClose: () => void;
	maxHeight?: number;
	/** Width from the anchor's width. Without it the menu fits its content. */
	width?: (anchorWidth: number) => number;
	gap?: number;
}): { menuRef: (el: HTMLElement | null) => void; style: CSSProperties } => {
	const menuEl = useRef<HTMLElement | null>(null);
	const side = useRef<'above' | 'below' | null>(null);
	// Transparent rather than hidden until placed: a hidden element cannot take focus.
	const [style, setStyle] = useState<CSSProperties>({ position: 'fixed', opacity: 0, top: 0, left: 0 });

	const latest = useRef({ onClose, width });
	latest.current = { onClose, width };

	const place = useCallback(() => {
		const el = anchor.current;
		if (!el) return;
		const rect = el.getBoundingClientRect();
		const win = getConnectedWindow(el);
		const below = win.innerHeight - rect.bottom - gap - EDGE;
		const above = rect.top - gap - EDGE;
		side.current ??= below >= maxHeight || below >= above ? 'below' : 'above';
		const menuWidth = latest.current.width?.(rect.width) ?? menuEl.current?.offsetWidth ?? 0;
		const next: CSSProperties = {
			position: 'fixed',
			left: Math.max(EDGE, Math.min(rect.left, win.innerWidth - menuWidth - EDGE)),
			maxHeight: Math.max(80, Math.min(maxHeight, side.current === 'below' ? below : above)),
			maxWidth: win.innerWidth - 2 * EDGE,
			...(latest.current.width ? { width: menuWidth } : {}),
			...(side.current === 'below' ? { top: rect.bottom + gap } : { bottom: win.innerHeight - rect.top + gap }),
		};
		setStyle(prev => JSON.stringify(prev) === JSON.stringify(next) ? prev : next);
	}, [anchor, gap, maxHeight]);

	useLayoutEffect(() => {
		if (!isOpen) return;
		side.current = null;
		place();
		const el = anchor.current;
		const win = getConnectedWindow(el);
		const doc = getConnectedDocument(el);
		const onScroll = (e: Event) => { if (!menuEl.current?.contains(e.target as Node)) place(); };
		const onMouseDown = (e: MouseEvent) => {
			const target = e.target as Node;
			if (!menuEl.current?.contains(target) && !anchor.current?.contains(target)) latest.current.onClose();
		};
		const observer = new ResizeObserver(place);
		if (el) observer.observe(el);
		win.addEventListener('resize', place);
		doc.addEventListener('scroll', onScroll, true);
		doc.addEventListener('mousedown', onMouseDown, true);
		return () => {
			observer.disconnect();
			win.removeEventListener('resize', place);
			doc.removeEventListener('scroll', onScroll, true);
			doc.removeEventListener('mousedown', onMouseDown, true);
		};
	}, [isOpen, anchor, place]);

	const menuRef = useCallback((el: HTMLElement | null) => {
		menuEl.current = el;
		if (el) place();
	}, [place]);

	return { menuRef, style };
};

/** Keeps the highlighted row of a menu in view. */
export const useScrollIntoView = (deps: readonly unknown[]) => {
	const ref = useRef<HTMLElement | null>(null);
	useEffect(() => {
		ref.current?.scrollIntoView({ block: 'nearest' });
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, deps);
	return ref;
};
