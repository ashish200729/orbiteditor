/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import type { KeyboardEvent, RefObject } from 'react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CancellationTokenSource } from '../../../../../../../../base/common/cancellation.js';
import { generateUuid } from '../../../../../../../../base/common/uuid.js';
import type { StagingSelectionItem } from '../../../../../common/chatThreadServiceTypes.js';
import { useAnchoredMenu } from '../anchoredMenu.js';
import type { useAccessor } from '../services.js';
import { replaceTextareaRange } from '../textareaEdit.js';
import { endMentionSession, listMentions, MentionCategoryId, MentionContext, MentionItem, rankMentions } from './mentionSources.js';

const LOOKUP_DELAY_MS = 100;

export type MentionMenu = ReturnType<typeof useMentionMenu>;

/** The `@` menu. What the user types after `@` stays in the text box and is the search, so IME, paste and caret keys behave normally. */
export const useMentionMenu = ({ accessor, enabled, textAreaRef, threadId, addSelection, isStaged }: {
	accessor: ReturnType<typeof useAccessor>;
	enabled: boolean;
	textAreaRef: RefObject<HTMLTextAreaElement | null>;
	threadId: string | undefined;
	addSelection: (selection: StagingSelectionItem) => void;
	isStaged: (selection: StagingSelectionItem) => boolean;
}) => {
	const [ctx, setCtx] = useState<MentionContext | null>(null); // non-null while open
	const [category, setCategory] = useState<MentionCategoryId | null>(null);
	const [query, setQuery] = useState('');
	const [activeIdx, setActiveIdx] = useState(0);
	const [found, setFound] = useState<{ key: string; items: MentionItem[]; done: boolean }>({ key: '', items: [], done: true });
	const [notice, setNotice] = useState<string | null>(null);
	const [isPicking, setIsPicking] = useState(false);
	const triggerRef = useRef(-1);
	const isOpen = ctx !== null;

	const close = useCallback(() => {
		setCtx(current => {
			if (current) endMentionSession(current);
			return null;
		});
		setIsPicking(false);
		triggerRef.current = -1;
	}, []);

	useEffect(() => close, [close]);

	const open = useCallback((triggerIdx: number) => {
		if (!enabled) return;
		triggerRef.current = triggerIdx;
		const folders = threadId
			? accessor.get('IChatThreadService').getFolderUrisForThread(threadId)
			: accessor.get('IWorkspaceContextService').getWorkspace().folders.map(f => f.uri);
		setCategory(null);
		setQuery('');
		setActiveIdx(0);
		setNotice(null);
		setFound({ key: '', items: [], done: true });
		setCtx({ accessor, threadId, folders, cacheKey: `orbitMention:${generateUuid()}` });
	}, [accessor, enabled, threadId]);

	const key = `${category ?? ''}\n${query}`;
	const listed = useMemo(() => ctx ? listMentions(ctx, category, query) : null, [ctx, category, query]);

	useEffect(() => {
		if (!listed) return;
		if (listed.lookups.length === 0) {
			setFound({ key, items: [], done: true });
			return;
		}
		const source = new CancellationTokenSource();
		const timer = setTimeout(() => {
			let left = listed.lookups.length;
			// Each lookup shows up when it is ready. A slow language server does not hold back files.
			for (const lookup of listed.lookups) {
				lookup(source.token).catch((): MentionItem[] => []).then(items => {
					if (source.token.isCancellationRequested) return;
					left--;
					setFound(prev => ({ key, items: prev.key === key ? [...prev.items, ...items] : items, done: left === 0 }));
				});
			}
		}, query ? LOOKUP_DELAY_MS : 0);
		return () => {
			clearTimeout(timer);
			source.dispose(true);
		};
	}, [listed, key, query]);

	// Until the new results arrive, results of the previous query that still match stay on screen.
	const items = useMemo(() => {
		const now = listed?.now ?? [];
		return !query.trim() && category === null ? now : rankMentions(query, [...now, ...found.items]);
	}, [listed, found, query, category]);
	const isLoading = !!listed && (found.key !== key || !found.done);

	useEffect(() => { setActiveIdx(0); setNotice(null); }, [key]);
	const active = Math.min(activeIdx, Math.max(0, items.length - 1));

	// "@name and then the rest of a sentence" is prose, not a search.
	useEffect(() => {
		if (isOpen && !isLoading && items.length === 0 && /\s/.test(query) && !allowsSpaces(category)) close();
	}, [isOpen, isLoading, items.length, query, category, close]);

	const sync = useCallback(() => {
		const ta = textAreaRef.current;
		const trigger = triggerRef.current;
		if (!ta || trigger < 0) return;
		const caret = ta.selectionStart;
		const text = ta.value.slice(trigger + 1, caret);
		if (ta.value[trigger] !== '@' || caret <= trigger || ta.selectionEnd !== caret || /^\s|\n/.test(text)) close();
		else setQuery(text);
	}, [textAreaRef, close]);

	const setSearchText = useCallback((text: string) => {
		const ta = textAreaRef.current;
		if (ta && triggerRef.current >= 0) replaceTextareaRange(ta, triggerRef.current + 1, ta.selectionStart, text);
	}, [textAreaRef]);

	const enterCategory = useCallback((id: MentionCategoryId | null) => {
		setCategory(id);
		setSearchText('');
	}, [setSearchText]);

	const pick = useCallback(async (item: MentionItem) => {
		if (item.category) {
			enterCategory(item.category);
			return;
		}
		const trigger = triggerRef.current;
		setNotice(null);
		setIsPicking(true);
		let result;
		try {
			result = await item.pick();
		} catch (e) {
			result = { notice: e instanceof Error ? e.message : String(e) };
		}
		setIsPicking(false);
		if (triggerRef.current !== trigger) return; // closed while it was loading
		if ('notice' in result) {
			setNotice(result.notice);
			return;
		}
		const ta = textAreaRef.current;
		if (ta) {
			const end = ta.selectionStart;
			close();
			replaceTextareaRange(ta, trigger, end, '');
		}
		addSelection(result.selection);
		const placeholder = result.selection;
		void result.later?.then(selection => { if (selection && isStaged(placeholder)) addSelection(selection); });
	}, [addSelection, close, enterCategory, isStaged, textAreaRef]);

	/** Returns true when the menu used the key. */
	const onKeyDown = useCallback((e: KeyboardEvent<HTMLTextAreaElement>): boolean => {
		if (!isOpen || e.ctrlKey || e.metaKey || e.altKey) return false;
		const used = () => { e.preventDefault(); e.stopPropagation(); return true; };
		const n = items.length;
		const item = items[active];
		switch (e.key) {
			case 'ArrowDown': if (n) setActiveIdx((active + 1) % n); return used();
			case 'ArrowUp': if (n) setActiveIdx((active - 1 + n) % n); return used();
			case 'PageDown': if (n) setActiveIdx(Math.min(n - 1, active + 8)); return used();
			case 'PageUp': if (n) setActiveIdx(Math.max(0, active - 8)); return used();
			case 'Escape': close(); return used();
			case 'Enter':
				if (e.shiftKey) return false;
			// falls through
			case 'Tab':
				if (item) { if (!isPicking) void pick(item); return used(); }
				if (isLoading) return used();
				close();
				return false; // nothing matches, so the text is just text
			case 'ArrowRight':
				if (item?.category && !query) { enterCategory(item.category); return used(); }
				return false;
			case 'ArrowLeft':
			case 'Backspace':
				if (category && !query) { enterCategory(null); return used(); }
				return false;
			default: return false;
		}
	}, [isOpen, items, active, isPicking, isLoading, query, category, pick, close, enterCategory]);

	const placement = useAnchoredMenu({ isOpen, anchor: textAreaRef, onClose: close, width: w => Math.min(380, Math.max(260, w)) });

	return { isOpen, open, close, sync, onKeyDown, items, activeIdx: active, setActiveIdx, pick, category, leaveCategory: () => enterCategory(null), query, isLoading, isPicking, notice, placement };
};

/** In these lists a query with spaces is normal, so an empty result keeps the menu open. */
const allowsSpaces = (category: MentionCategoryId | null) => category === 'chats' || category === 'git' || category === 'files';
