/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import { URI } from '../../../../base/common/uri.js';
import { settleUnfinishedTools, TOOL_LOST_TEXT } from './agentLoopHelpers.js';
import { ChatMessage, CheckpointEntry } from './chatThreadServiceTypes.js';

// Every chat is stored under its own key. Saving one chat never rewrites the others, one damaged
// value costs at most one chat, and two windows never overwrite each other's chats.

/** Longest string kept in the stored copy of a message (tool results repeat whole files). */
export const PERSIST_STRING_CAP = 24_000;
const TRUNCATED_SUFFIX = '\n…[truncated for storage]';
/** A checkpoint snapshot is written back to disk on restore, so it is stored whole or not at all. */
const MAX_SNAPSHOT_CHARS = 1_000_000;

/** The parts of a thread this module relies on. */
export type StoredThread = {
	id: string;
	createdAt: string;
	lastModified: string;
	messages: ChatMessage[];
	sessionKind?: string;
	isPinned?: boolean;
	title?: string;
	todoList?: unknown;
	planDraft?: unknown;
	linkedPlanPath?: string;
	state: { mountedInfo?: unknown; focusedMessageIdx?: number; currCheckpointIdx: number | null; stagingSelections: unknown[]; linksOfMessageIdx: object };
};

const isMediaString = (value: string) => value.length > 256 && (value.startsWith('data:image/') || value.startsWith('data:application/'));

/** Drops what a restored chat does not need. Screenshots and images are up to 1 MB each. */
function dropMedia(key: string, value: unknown): unknown {
	if (key === 'screenshot') { return null; }
	if (key === 'images' && Array.isArray(value)) { return []; }
	if (typeof value === 'string' && isMediaString(value)) { return ''; }
	return value;
}

export function storageStringifyReplacer(key: string, value: unknown): unknown {
	const kept = dropMedia(key, value);
	if (typeof kept === 'string' && kept.length > PERSIST_STRING_CAP) {
		return kept.slice(0, PERSIST_STRING_CAP) + TRUNCATED_SUFFIX;
	}
	return kept;
}

function serializeCheckpoint(m: CheckpointEntry): string {
	return JSON.stringify(m, (key, value) => {
		const code = (value as { entireFileCode?: unknown } | null | undefined)?.entireFileCode;
		return typeof code === 'string' && code.length > MAX_SNAPSHOT_CHARS ? undefined : value;
	});
}

function serializeMessage(m: ChatMessage): string {
	if (m.role === 'checkpoint') { return serializeCheckpoint(m); }
	// A request that is approved after a restart runs with these params. Truncating them would write a truncated file.
	if (m.role === 'tool' && m.type === 'tool_request') { return JSON.stringify(m, dropMedia); }
	return JSON.stringify(m, storageStringifyReplacer);
}

/** Messages are replaced, never mutated, so each one has to be serialized once. */
const serializedMessages = new WeakMap<ChatMessage, string>();

/** Which window wrote a stored chat, and when. */
export type StoredThreadAuthor = { windowId: string; savedAt: number };

export function authorOfStoredThread(serialized: string | undefined): StoredThreadAuthor | undefined {
	const m = serialized?.slice(-120).match(/"savedBy":\{"windowId":"([^"]+)","savedAt":(\d+)\}\}$/);
	return m ? { windowId: m[1], savedAt: Number(m[2]) } : undefined;
}

export function serializeThread(thread: StoredThread, savedBy?: StoredThreadAuthor): string {
	const { messages, ...rest } = thread;
	const { mountedInfo: _m, ...state } = rest.state;
	const head = JSON.stringify({ ...rest, state }, storageStringifyReplacer);
	const body = messages.map(m => {
		let s = serializedMessages.get(m);
		if (s === undefined) {
			s = serializeMessage(m);
			serializedMessages.set(m, s);
		}
		return s;
	}).join(',');
	return `${head.slice(0, -1)},"messages":[${body}]${savedBy ? `,"savedBy":${JSON.stringify(savedBy)}` : ''}}`;
}

/** JSON.parse that restores marshalled URIs. */
export function parseStorageData<T>(serialized: string): T {
	return JSON.parse(serialized, (_key, value) => value && typeof value === 'object' && value.$mid === 1 ? URI.revive(value) : value);
}

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** Older builds stored truncated snapshots. Restoring one would destroy the file it belongs to. */
function dropTruncatedSnapshots(m: CheckpointEntry): CheckpointEntry {
	const clean = (snapshots: CheckpointEntry['voidFileSnapshotOfURI'] | undefined) => Object.fromEntries(
		Object.entries(snapshots ?? {}).filter(([, s]) => !!s && typeof s.entireFileCode === 'string' && !s.entireFileCode.endsWith(TRUNCATED_SUFFIX)));
	return { ...m, voidFileSnapshotOfURI: clean(m.voidFileSnapshotOfURI), userModifications: { voidFileSnapshotOfURI: clean(m.userModifications?.voidFileSnapshotOfURI) } };
}

const MESSAGE_ROLES = new Set(['user', 'assistant', 'tool', 'interrupted_streaming_tool', 'checkpoint']);

function normalizeMessage(m: ChatMessage): ChatMessage {
	if (m.role === 'user') {
		return { ...m, content: m.content ?? '', displayContent: m.displayContent ?? '', state: { stagingSelections: m.state?.stagingSelections ?? [], isBeingEdited: false } };
	}
	if (m.role === 'assistant') {
		return { ...m, displayContent: m.displayContent ?? '', reasoning: m.reasoning ?? '' };
	}
	if (m.role === 'checkpoint') { return dropTruncatedSnapshots(m); }
	if (m.role === 'tool' && m.type === 'success' && (m.result as { status?: string } | null)?.status === 'background_launched') {
		// the background agent died with the window that started it
		return { ...m, content: TOOL_LOST_TEXT, result: { ...(m.result as object), status: 'cancelled', output: TOOL_LOST_TEXT } } as ChatMessage;
	}
	return m;
}

/** Makes any stored thread safe to use, whatever build wrote it. Returns undefined when it is not a thread. */
export function normalizeThread<T extends StoredThread>(value: unknown, id: string): T | undefined {
	if (!isRecord(value) || !Array.isArray(value.messages)) { return undefined; }
	const messages = (value.messages as unknown[])
		.filter((m): m is ChatMessage => isRecord(m) && MESSAGE_ROLES.has(m.role as string))
		.map(normalizeMessage);
	const state = isRecord(value.state) ? value.state as StoredThread['state'] : undefined;
	const { mountedInfo: _m, ...storedState } = state ?? { mountedInfo: undefined };
	const { savedBy: _savedBy, ...fields } = value;
	const createdAt = typeof value.createdAt === 'string' ? value.createdAt : new Date(0).toISOString();
	const checkpointIdx = state?.currCheckpointIdx;
	return {
		...fields,
		id,
		createdAt,
		lastModified: typeof value.lastModified === 'string' ? value.lastModified : createdAt,
		messages: settleUnfinishedTools(messages, { runningText: TOOL_LOST_TEXT, keepPendingRequests: true }),
		filesWithUserChanges: new Set<string>(),
		state: {
			...storedState,
			currCheckpointIdx: typeof checkpointIdx === 'number' && messages[checkpointIdx]?.role === 'checkpoint' ? checkpointIdx : null,
			stagingSelections: Array.isArray(state?.stagingSelections) ? state.stagingSelections : [],
			focusedMessageIdx: undefined,
			linksOfMessageIdx: isRecord(state?.linksOfMessageIdx) ? state.linksOfMessageIdx : {},
		},
	} as unknown as T;
}

export function parseThread<T extends StoredThread>(serialized: string, id: string): T | undefined {
	try {
		return normalizeThread<T>(parseStorageData(serialized), id);
	} catch {
		return undefined;
	}
}

/** Reads the single-value format older builds used. When the JSON is damaged, keeps every chat that is still whole. */
export function parseLegacyThreads<T extends StoredThread>(serialized: string): { threads: T[]; isDamaged: boolean } {
	const threads: T[] = [];
	const add = (value: unknown, id: string) => { const t = normalizeThread<T>(value, id); if (t) { threads.push(t); } };
	try {
		for (const [id, value] of Object.entries(parseStorageData<Record<string, unknown>>(serialized) ?? {})) { add(value, id); }
		return { threads, isDamaged: false };
	} catch {
		for (const [id, raw] of wholeTopLevelObjects(serialized)) {
			const t = parseThread<T>(raw, id);
			if (t) { threads.push(t); }
		}
		return { threads, isDamaged: true };
	}
}

/** Finds each complete `"key":{...}` pair at the top level of a JSON object that may be cut off or damaged. */
function* wholeTopLevelObjects(s: string): Iterable<[string, string]> {
	const entry = /"([0-9a-f]{8}-[0-9a-f-]{27})"\s*:\s*\{/gi;
	let match: RegExpExecArray | null;
	while ((match = entry.exec(s))) {
		const start = entry.lastIndex - 1;
		const end = endOfObject(s, start);
		if (end === undefined) { continue; }
		yield [match[1], s.slice(start, end)];
		entry.lastIndex = end;
	}
}

function endOfObject(s: string, start: number): number | undefined {
	let depth = 0;
	let inString = false;
	for (let i = start; i < s.length; i++) {
		const c = s[i];
		if (inString) {
			if (c === '\\') { i++; } else if (c === '"') { inString = false; }
		}
		else if (c === '"') { inString = true; }
		else if (c === '{') { depth++; }
		else if (c === '}' && --depth === 0) { return i + 1; }
	}
	return undefined;
}

/** Empty chats are not worth keeping, and side chats only live as long as the window. */
export function isWorthStoring(thread: StoredThread): boolean {
	return thread.sessionKind !== 'side-chat'
		&& (thread.messages.length > 0 || !!thread.planDraft || !!thread.linkedPlanPath || !!thread.todoList || !!thread.title);
}

/** True when `next` holds something `prev` (the version last written) does not. */
export function needsStoring(prev: StoredThread | undefined, next: StoredThread): boolean {
	if (!prev) { return true; }
	if (prev === next) { return false; }
	const differs = (a: object, b: object, ignored: string) => {
		const x = a as Record<string, unknown>, y = b as Record<string, unknown>;
		return [...new Set([...Object.keys(x), ...Object.keys(y)])].some(k => k !== ignored && x[k] !== y[k]);
	};
	return differs(prev, next, 'state') || differs(prev.state, next.state, 'mountedInfo');
}

/** Ids of the oldest chats beyond `max`. Pinned chats do not count and are never dropped. */
export function threadIdsBeyondLimit(threads: readonly StoredThread[], max: number): string[] {
	return threads
		.filter(t => !t.isPinned)
		.sort((a, b) => b.lastModified.localeCompare(a.lastModified))
		.slice(max)
		.map(t => t.id);
}
