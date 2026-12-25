/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ArrowDown } from 'lucide-react';
import { ChatScrollPolicy, distanceFromBottom, nextFollow, turnSpacerHeight } from '../../utils/scrollUtils.js';
import { getConnectedWindow } from '../../contexts/ConnectedWindowContext.js';

type ChatScrollContainerProps = {
	children: React.ReactNode;
	threadId: string;
	className?: string;
	style?: React.CSSProperties;
	scrollContainerRef: React.MutableRefObject<HTMLDivElement | null>;
	policy: ChatScrollPolicy;
	isHidden?: boolean;
};

/** Where the user left each thread, as "this message, this many px above the top". Absent means at the bottom. */
const savedPositions = new Map<string, { itemIndex: string; offset: number }>();

/** A click that opens or closes a card must not move the card, so following pauses while it animates. */
const EXPAND_HOLD_MS = 400;
/** Show the button once this much of the latest message is below the view. */
const JUMP_BUTTON_THRESHOLD_PX = 80;

/** Frames in which a reopened thread is put back where it was. */
const RESTORE_FRAMES = 6;

/** Without the user messages: they stick, so their offset is where they are drawn and not where they belong. */
const itemsOf = (div: HTMLElement) => div.querySelectorAll<HTMLElement>('[data-item-index]:not([data-role="user"])');

/**
 * The transcript's scroller.
 *
 * It follows the stream while the user is at the bottom, and stops as soon as they scroll up. All of
 * it hangs off one ResizeObserver on the content, which runs after layout and before paint, so text,
 * images and cards that change size never flash at the wrong position.
 */
export const ChatScrollContainer = ({ children, threadId, className, style, scrollContainerRef, policy, isHidden }: ChatScrollContainerProps) => {
	const contentRef = useRef<HTMLDivElement | null>(null);
	const spacerRef = useRef<HTMLDivElement | null>(null);
	const followRef = useRef(true);
	const lastScrollTopRef = useRef(0);
	const holdUntilRef = useRef(0);
	const anchorIndexRef = useRef<number | null>(policy.anchorIndex);
	anchorIndexRef.current = policy.anchorIndex;
	const [showJump, setShowJump] = useState(false);

	const updateJump = useCallback(() => {
		const div = scrollContainerRef.current;
		const spacer = spacerRef.current;
		if (div && spacer) {
			setShowJump(spacer.offsetTop - (div.scrollTop + div.clientHeight) > JUMP_BUTTON_THRESHOLD_PX);
		}
	}, [scrollContainerRef]);

	const layout = useCallback(() => {
		const div = scrollContainerRef.current;
		const spacer = spacerRef.current;
		if (!div || !spacer) {
			return;
		}
		const anchor = anchorIndexRef.current === null ? null : div.querySelector<HTMLElement>(`[data-turn-index="${anchorIndexRef.current}"]`);
		const height = anchor ? turnSpacerHeight(div.clientHeight, spacer.offsetTop - anchor.offsetTop) : 0;
		if (spacer.offsetHeight !== height) {
			spacer.style.height = `${height}px`;
		}
		if (performance.now() < holdUntilRef.current) {
			followRef.current = distanceFromBottom(div) <= 1;
		} else if (followRef.current) {
			div.scrollTop = div.scrollHeight;
		}
		lastScrollTopRef.current = div.scrollTop;
		updateJump();
	}, [scrollContainerRef, updateJump]);

	const jumpToLatest = useCallback(() => {
		holdUntilRef.current = 0;
		followRef.current = true;
		layout();
	}, [layout]);

	// Something asked for the latest message: a new turn, or a caller of scrollToBottom.
	const isFirstPolicyRef = useRef(true);
	useLayoutEffect(() => {
		if (isFirstPolicyRef.current) {
			isFirstPolicyRef.current = false;
			return;
		}
		jumpToLatest();
	}, [policy, jumpToLatest]);

	useLayoutEffect(() => {
		const div = scrollContainerRef.current;
		const content = contentRef.current;
		if (!div || !content) {
			return;
		}
		const positionKey = `${threadId}:${(getConnectedWindow(div) as Window & { vscodeWindowId?: number }).vscodeWindowId ?? 0}`;
		const saved = savedPositions.get(positionKey);
		let raf = 0;
		if (saved) {
			followRef.current = false;
			// Rows off screen have an estimated height until the browser draws them, so the place moves for a few frames.
			let framesLeft = RESTORE_FRAMES;
			const restore = () => {
				const item = div.querySelector<HTMLElement>(`[data-item-index="${saved.itemIndex}"]`);
				if (!item) {
					return;
				}
				div.scrollTop = item.offsetTop + saved.offset;
				lastScrollTopRef.current = div.scrollTop;
				if (--framesLeft > 0) {
					raf = requestAnimationFrame(restore);
				}
			};
			restore();
		}
		layout();

		const observer = new ResizeObserver(layout);
		observer.observe(content);
		observer.observe(div);

		return () => {
			cancelAnimationFrame(raf);
			observer.disconnect();
			if (followRef.current || distanceFromBottom(div) <= 1) {
				savedPositions.delete(positionKey);
				return;
			}
			for (const item of itemsOf(div)) {
				if (item.offsetTop + item.offsetHeight > div.scrollTop) {
					savedPositions.set(positionKey, { itemIndex: item.dataset.itemIndex!, offset: div.scrollTop - item.offsetTop });
					break;
				}
			}
		};
	}, [threadId, scrollContainerRef, layout]);

	const onScroll = useCallback(() => {
		const div = scrollContainerRef.current;
		if (!div) {
			return;
		}
		followRef.current = nextFollow(followRef.current, lastScrollTopRef.current, div);
		lastScrollTopRef.current = div.scrollTop;
		updateJump();
	}, [scrollContainerRef, updateJump]);

	const onClickCapture = useCallback((event: React.MouseEvent) => {
		if ((event.target as HTMLElement).closest?.('[aria-expanded]')) {
			holdUntilRef.current = performance.now() + EXPAND_HOLD_MS;
		}
	}, []);

	// The window that hosts this can be hidden while a turn runs, and a hidden window reports no resizes.
	useEffect(() => {
		const doc = scrollContainerRef.current && getConnectedWindow(scrollContainerRef.current).document;
		doc?.addEventListener('visibilitychange', layout);
		return () => doc?.removeEventListener('visibilitychange', layout);
	}, [scrollContainerRef, layout]);

	return (
		<div className={`relative w-full flex-1 min-h-0 flex-col ${isHidden ? 'hidden' : 'flex'}`}>
			<div ref={scrollContainerRef} className={`relative ${className ?? ''}`} style={style} onScroll={onScroll} onClickCapture={onClickCapture} data-orbit-transcript>
				<div ref={contentRef} className='flex flex-col min-w-0'>
					{children}
				</div>
				{/* Outside the observed content, so sizing it does not trigger the observer again. */}
				<div ref={spacerRef} aria-hidden className='shrink-0 pointer-events-none' />
			</div>
			<button
				type='button'
				className='@@ot-jump'
				data-visible={showJump}
				onClick={jumpToLatest}
				aria-label='Jump to latest message'
				tabIndex={showJump ? 0 : -1}
				data-tooltip-id='void-tooltip'
				data-tooltip-content='Jump to latest'
				data-tooltip-place='top'
			>
				<ArrowDown size={14} aria-hidden />
			</button>
		</div>
	);
};
