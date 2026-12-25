/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

// The chats that are open as tabs in the IDE chat panel. Pure list operations; the active tab is the current thread.

/** `threadId` becomes the active tab. It takes the place of `replaceId` (an empty chat nobody used) when given. */
export function openTab(ids: readonly string[], threadId: string, replaceId?: string): readonly string[] {
	if (ids.includes(threadId)) {
		return ids;
	}
	if (replaceId !== undefined && ids.includes(replaceId)) {
		return ids.map(id => id === replaceId ? threadId : id);
	}
	return [...ids, threadId];
}

/** The tab to show after closing `closedId`: its right neighbour, else its left one. */
export function neighbourOfTab(ids: readonly string[], closedId: string): string | undefined {
	const i = ids.indexOf(closedId);
	return i < 0 ? undefined : ids[i + 1] ?? ids[i - 1];
}

export function moveTab(ids: readonly string[], threadId: string, toIndex: number): readonly string[] {
	const from = ids.indexOf(threadId);
	if (from < 0 || from === toIndex || toIndex < 0 || toIndex >= ids.length) { return ids; }
	const next = ids.filter(id => id !== threadId);
	next.splice(toIndex, 0, threadId);
	return next;
}

/** Drops tabs whose chat is gone. Same array when nothing changed. */
export function keepTabs(ids: readonly string[], exists: (id: string) => boolean): readonly string[] {
	const next = ids.filter(exists);
	return next.length === ids.length ? ids : next;
}

export function parseOpenTabs(raw: string | undefined): { ids: string[]; activeId: string | undefined } {
	try {
		const v = JSON.parse(raw ?? '{}') as { ids?: unknown; activeId?: unknown };
		const ids = Array.isArray(v.ids) ? [...new Set(v.ids.filter((id): id is string => typeof id === 'string'))] : [];
		return { ids, activeId: typeof v.activeId === 'string' ? v.activeId : undefined };
	} catch {
		return { ids: [], activeId: undefined };
	}
}
