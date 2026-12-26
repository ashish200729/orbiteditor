/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import { getDateBucket } from './chatHistoryHelpers.js';

/** Workspace scope for which threads appear in the Agents history list. */
export type AgentHistoryFilterMode = 'scoped' | 'all' | 'unassigned';

/** How section headers are formed in the Agents history list. */
export type AgentHistoryGrouping = 'updated' | 'created' | 'workspace' | 'none';

/** Sort key for threads within each group (always newest / A→Z first). */
export type AgentHistoryOrdering = 'updated' | 'created' | 'name';

export type AgentHistoryListPrefs = {
	filterMode: AgentHistoryFilterMode;
	grouping: AgentHistoryGrouping;
	ordering: AgentHistoryOrdering;
};

/** The Agents window watches several projects at once, so it lists all of them by default. */
export const DEFAULT_AGENT_HISTORY_LIST_PREFS: AgentHistoryListPrefs = {
	filterMode: 'all',
	grouping: 'workspace',
	ordering: 'updated',
};

/** The IDE's own chat history. It has no Organize menu. */
export const IDE_HISTORY_LIST_PREFS: AgentHistoryListPrefs = {
	filterMode: 'scoped',
	grouping: 'updated',
	ordering: 'updated',
};

/** Pinned chats sit above every other group, whatever the grouping. */
export const PINNED_BUCKET = 'Pinned';

export const DATE_BUCKET_ORDER = ['Today', 'Yesterday', 'Last 7 Days', 'Older'] as const;

export const WORKSPACE_BUCKET_NO_REPO = 'No Repo';
export const WORKSPACE_BUCKET_UNASSIGNED = 'Unassigned';

export function parseAgentHistoryListPrefs(raw: string | undefined | null): AgentHistoryListPrefs {
	if (!raw) {
		return { ...DEFAULT_AGENT_HISTORY_LIST_PREFS };
	}
	try {
		const parsed = JSON.parse(raw) as Partial<AgentHistoryListPrefs>;
		return {
			filterMode: isFilterMode(parsed.filterMode) ? parsed.filterMode : DEFAULT_AGENT_HISTORY_LIST_PREFS.filterMode,
			grouping: isGrouping(parsed.grouping) ? parsed.grouping : DEFAULT_AGENT_HISTORY_LIST_PREFS.grouping,
			ordering: isOrdering(parsed.ordering) ? parsed.ordering : DEFAULT_AGENT_HISTORY_LIST_PREFS.ordering,
		};
	} catch {
		return { ...DEFAULT_AGENT_HISTORY_LIST_PREFS };
	}
}

function isFilterMode(v: unknown): v is AgentHistoryFilterMode {
	return v === 'scoped' || v === 'all' || v === 'unassigned';
}

function isGrouping(v: unknown): v is AgentHistoryGrouping {
	return v === 'updated' || v === 'created' || v === 'workspace' || v === 'none';
}

function isOrdering(v: unknown): v is AgentHistoryOrdering {
	return v === 'updated' || v === 'created' || v === 'name';
}

/** The given or generated title, else the first message on one line. */
export function getThreadTitle(thread: { title?: string; messages: ReadonlyArray<{ role: string; displayContent?: string }> }): string {
	if (thread.title?.trim()) {
		return thread.title.trim();
	}
	const firstUser = thread.messages.find(m => m.role === 'user');
	const content = firstUser && firstUser.role === 'user' ? (firstUser.displayContent || '') : '';
	return content.replace(/\s+/g, ' ').trim() || 'New Chat';
}

export function compareThreadsByOrdering<T extends {
	lastModified?: string;
	createdAt?: string;
	title?: string;
	messages: ReadonlyArray<{ role: string; displayContent?: string }>;
}>(a: T, b: T, ordering: AgentHistoryOrdering): number {
	if (ordering === 'name') {
		const titleA = getThreadTitle(a).toLocaleLowerCase();
		const titleB = getThreadTitle(b).toLocaleLowerCase();
		const cmp = titleA.localeCompare(titleB);
		if (cmp !== 0) {
			return cmp;
		}
		// Stable secondary: newest updated first
		return timeDesc(a.lastModified, b.lastModified);
	}
	if (ordering === 'created') {
		return timeDesc(a.createdAt, b.createdAt);
	}
	return timeDesc(a.lastModified, b.lastModified);
}

function timeDesc(a: string | undefined, b: string | undefined): number {
	const ta = a ? new Date(a).getTime() : 0;
	const tb = b ? new Date(b).getTime() : 0;
	return tb - ta;
}

export function getWorkspaceGroupLabel(
	agentWorkspaceId: string | null | undefined,
	workspaceNames: Readonly<Record<string, { name?: string } | undefined>>,
): string {
	if (agentWorkspaceId === undefined) {
		return WORKSPACE_BUCKET_UNASSIGNED;
	}
	if (agentWorkspaceId === null) {
		return WORKSPACE_BUCKET_NO_REPO;
	}
	return workspaceNames[agentWorkspaceId]?.name?.trim() || 'Workspace';
}

export function getThreadGroupKey<T extends {
	lastModified?: string;
	createdAt?: string;
	agentWorkspaceId?: string | null;
	isPinned?: boolean;
}>(
	thread: T,
	grouping: AgentHistoryGrouping,
	workspaceNames: Readonly<Record<string, { name?: string } | undefined>>,
): string {
	if (thread.isPinned) {
		return PINNED_BUCKET;
	}
	if (grouping === 'none') {
		return '';
	}
	if (grouping === 'workspace') {
		return getWorkspaceGroupLabel(thread.agentWorkspaceId, workspaceNames);
	}
	const iso = grouping === 'created' ? thread.createdAt : thread.lastModified;
	const ts = iso ? new Date(iso).getTime() : 0;
	return getDateBucket(ts);
}

/**
 * Returns group keys in display order for the current grouping mode.
 * Date buckets use fixed chronology; workspace groups are A→Z with No Repo / Unassigned last.
 */
export function orderGroupKeys(keys: Iterable<string>, grouping: AgentHistoryGrouping): string[] {
	const all = [...new Set(keys)].filter(k => k !== undefined && k !== null) as string[];
	if (all.includes(PINNED_BUCKET)) {
		return [PINNED_BUCKET, ...orderGroupKeys(all.filter(k => k !== PINNED_BUCKET), grouping)];
	}
	const unique = all;
	if (grouping === 'none') {
		return unique.includes('') ? [''] : [];
	}
	if (grouping === 'updated' || grouping === 'created') {
		return DATE_BUCKET_ORDER.filter(b => unique.includes(b));
	}
	// workspace
	const special = new Set([WORKSPACE_BUCKET_NO_REPO, WORKSPACE_BUCKET_UNASSIGNED]);
	const named = unique
		.filter(k => k && !special.has(k))
		.sort((a, b) => a.localeCompare(b));
	const ordered = [...named];
	if (unique.includes(WORKSPACE_BUCKET_NO_REPO)) {
		ordered.push(WORKSPACE_BUCKET_NO_REPO);
	}
	if (unique.includes(WORKSPACE_BUCKET_UNASSIGNED)) {
		ordered.push(WORKSPACE_BUCKET_UNASSIGNED);
	}
	return ordered;
}

export function groupThreads<T extends {
	lastModified?: string;
	createdAt?: string;
	agentWorkspaceId?: string | null;
	isPinned?: boolean;
}>(
	threads: T[],
	grouping: AgentHistoryGrouping,
	workspaceNames: Readonly<Record<string, { name?: string } | undefined>>,
): { order: string[]; groups: Record<string, T[]> } {
	const groups: Record<string, T[]> = {};
	for (const thread of threads) {
		const key = getThreadGroupKey(thread, grouping, workspaceNames);
		if (!groups[key]) {
			groups[key] = [];
		}
		groups[key].push(thread);
	}
	return {
		order: orderGroupKeys(Object.keys(groups), grouping),
		groups,
	};
}

export const GROUPING_LABELS: Record<AgentHistoryGrouping, string> = {
	updated: 'Updated',
	created: 'Created',
	workspace: 'Project',
	none: 'None',
};

export const ORDERING_LABELS: Record<AgentHistoryOrdering, string> = {
	updated: 'Updated',
	created: 'Created',
	name: 'Name',
};

export const SHOW_LABELS: Record<AgentHistoryFilterMode, string> = {
	scoped: 'Current project',
	all: 'All projects',
	unassigned: 'IDE chats',
};

/** Compact labels for the parent Organize menu value column. */
export const SHOW_SHORT_LABELS: Record<AgentHistoryFilterMode, string> = {
	scoped: 'Current',
	all: 'All',
	unassigned: 'IDE chats',
};
