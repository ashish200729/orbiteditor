/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import { ChatMessage } from './chatThreadServiceTypes.js';
import { getThreadTitle } from './agentHistoryListHelpers.js';

export type ChatSearchSnippet = { before: string; match: string; after: string };
export type ChatSearchHit<T> = { thread: T; inTitle: boolean; snippet: ChatSearchSnippet | undefined };

const SNIPPET_BEFORE = 16;
const SNIPPET_AFTER = 80;

const textOfMessage = (m: ChatMessage): string => m.role === 'user' || m.role === 'assistant' ? m.displayContent : '';

/** Lower-cased text per message. Messages are never mutated, so typing in the search box reads each one once. */
const loweredText = new WeakMap<ChatMessage, string>();
function lowered(m: ChatMessage): string {
	let s = loweredText.get(m);
	if (s === undefined) { loweredText.set(m, s = textOfMessage(m).toLowerCase()); }
	return s;
}

function snippetAt(text: string, index: number, length: number): ChatSearchSnippet {
	const oneLine = (s: string) => s.replace(/[*`#|]+|(?<=^|\s)-(?=\s)/g, '').replace(/\s+/g, ' ');
	const start = Math.max(0, index - SNIPPET_BEFORE);
	return {
		before: start > 0 ? '…' + oneLine(text.slice(start, index).replace(/^\S*\s+/, '')) : oneLine(text.slice(0, index)),
		match: oneLine(text.slice(index, index + length)),
		after: oneLine(text.slice(index + length, index + length + SNIPPET_AFTER)),
	};
}

/** Chats whose title or messages contain `query`. Title matches come first; the given order is kept otherwise. */
export function searchChats<T extends { title?: string; messages: readonly ChatMessage[] }>(threads: readonly T[], query: string): ChatSearchHit<T>[] {
	const q = query.trim().toLowerCase();
	if (!q) { return threads.map(thread => ({ thread, inTitle: false, snippet: undefined })); }
	const inTitle: ChatSearchHit<T>[] = [];
	const inText: ChatSearchHit<T>[] = [];
	for (const thread of threads) {
		if (getThreadTitle(thread).toLowerCase().includes(q)) {
			inTitle.push({ thread, inTitle: true, snippet: undefined });
			continue;
		}
		for (const m of thread.messages) {
			const index = lowered(m).indexOf(q);
			if (index < 0) { continue; }
			inText.push({ thread, inTitle: false, snippet: snippetAt(textOfMessage(m), index, q.length) });
			break;
		}
	}
	return [...inTitle, ...inText];
}

/** Splits `text` around the first match of `query`, for highlighting. */
export function splitAtMatch(text: string, query: string): ChatSearchSnippet | undefined {
	const q = query.trim();
	const index = q ? text.toLowerCase().indexOf(q.toLowerCase()) : -1;
	return index < 0 ? undefined : { before: text.slice(0, index), match: text.slice(index, index + q.length), after: text.slice(index + q.length) };
}
