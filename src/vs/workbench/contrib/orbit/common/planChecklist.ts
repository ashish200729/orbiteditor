/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import { findLastIdx } from '../../../../base/common/arraysFind.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { deriveStableTodoId, getSectionContentBounds, PLAN_SECTION_MARKERS, updateFrontmatterTimestamp } from './planTemplate.js';

/**
 * Edits the "Implementation Checklist" section line by line. The agent, the plan tools and the user all write to it,
 * so an edit touches only the lines of the items it is about and leaves headings, notes and other items alone.
 */

export type ChecklistStatus = 'pending' | 'in_progress' | 'completed' | 'cancelled';
export type ChecklistItem = { readonly id: string; readonly content: string; readonly status: ChecklistStatus };

type TextLine = { kind: 'text'; text: string };
type ItemLine = { kind: 'item'; style: 'numbered' | 'checkbox'; indent: string; hasId: boolean; item: ChecklistItem };
type Line = TextLine | ItemLine;

const ITEM = /^(\s*)(?:\d+[.)]|[-*])\s+\[([^\]]{1,11})\]\s+(.+?)(?:\s*<!--\s*id:([A-Za-z0-9_-]+)\s*-->)?\s*$/;

const STATUS_OF_MARKER: Record<string, ChecklistStatus> = {
	'': 'pending', 'PENDING': 'pending',
	'IN_PROGRESS': 'in_progress', '~': 'in_progress', '/': 'in_progress',
	'\u2713': 'completed', 'X': 'completed', 'COMPLETED': 'completed',
	'CANCELLED': 'cancelled', '-': 'cancelled', 'C': 'cancelled',
};
const NUMBERED_MARKER: Record<ChecklistStatus, string> = { pending: 'PENDING', in_progress: 'IN_PROGRESS', completed: '\u2713', cancelled: 'CANCELLED' };
const CHECKBOX_MARKER: Record<ChecklistStatus, string> = { pending: ' ', in_progress: '/', completed: 'x', cancelled: '-' };

const parseLines = (section: string): Line[] => {
	const usedIds = new Set<string>();
	return section.split('\n').map((text): Line => {
		const match = ITEM.exec(text);
		const status = match && STATUS_OF_MARKER[match[2].trim().toUpperCase()];
		if (!match || !status) {
			return { kind: 'text', text };
		}
		const [, indent, , content, writtenId] = match;
		const hasId = !!writtenId && !usedIds.has(writtenId);
		if (hasId) {
			usedIds.add(writtenId);
		}
		const id = hasId ? writtenId : deriveStableTodoId(content, usedIds);
		return { kind: 'item', style: /^\s*\d/.test(text) ? 'numbered' : 'checkbox', indent, hasId, item: { id, content, status } };
	});
};

const renderLines = (lines: readonly Line[]): string => {
	let number = 0;
	return lines.map(line => {
		if (line.kind === 'text') {
			return line.text;
		}
		const { style, indent, hasId, item } = line;
		const bullet = style === 'numbered' ? `${++number}. [${NUMBERED_MARKER[item.status]}]` : `- [${CHECKBOX_MARKER[item.status]}]`;
		return `${indent}${bullet} ${item.content}${hasId ? ` <!-- id:${item.id} -->` : ''}`;
	}).join('\n');
};

const readSection = (plan: string): string => {
	const bounds = getSectionContentBounds(plan, 'checklist');
	return bounds ? plan.slice(bounds.start, bounds.end) : '';
};

const writeSection = (plan: string, lines: readonly Line[]): string => {
	const section = renderLines(lines).trim();
	const stamped = updateFrontmatterTimestamp(plan);
	const bounds = getSectionContentBounds(stamped, 'checklist');
	if (!bounds) {
		return `${stamped.trimEnd()}\n\n${PLAN_SECTION_MARKERS.checklist}\n\n${section}\n`;
	}
	const rest = stamped.slice(bounds.end);
	return `${stamped.slice(0, bounds.start)}\n${section}\n${rest ? `\n${rest}` : ''}`;
};

const itemsOf = (lines: readonly Line[]): ChecklistItem[] => lines.filter(l => l.kind === 'item').map(l => l.item);

/** The checklist items of a plan file, in numbered (`1. [PENDING]`) or checkbox (`- [ ]`) form, with or without ids. */
export const readChecklist = (plan: string): ChecklistItem[] => itemsOf(parseLines(readSection(plan)));

/** Marks an item completed, or pending again. */
export const toggleChecklistItem = (plan: string, id: string): string => {
	const lines = parseLines(readSection(plan));
	if (!lines.some(l => l.kind === 'item' && l.item.id === id)) {
		return plan;
	}
	return writeSection(plan, lines.map(l => l.kind === 'item' && l.item.id === id
		? { ...l, item: { ...l.item, status: l.item.status === 'completed' ? 'pending' : 'completed' } }
		: l));
};

const insertAfter = (lines: Line[], index: number, item: ChecklistItem): void => {
	const neighbor = lines[index];
	const like: ItemLine = neighbor?.kind === 'item' ? neighbor : { kind: 'item', style: 'numbered', indent: '', hasId: true, item };
	lines.splice(index + 1, 0, { ...like, hasId: true, item });
};

const lastItemIndex = (lines: readonly Line[]): number => {
	const index = findLastIdx(lines, l => l.kind === 'item');
	return index === -1 ? lines.length - 1 : index;
};

export const addChecklistItem = (plan: string, content: string, id = generateUuid()): string => {
	const lines = parseLines(readSection(plan));
	insertAfter(lines, lastItemIndex(lines), { id, content: content.trim().replace(/\s*\n\s*/g, ' '), status: 'pending' });
	return writeSection(plan, lines);
};

const isSame = (a: ChecklistItem, b: ChecklistItem) => a.status === b.status && a.content === b.content;
const normalized = (text: string) => text.trim().toLowerCase().replace(/\s+/g, ' ');

/** Gives an incoming item the id of the item with the same text, for a model that made up new ids for old steps. */
export const reuseChecklistIds = (current: readonly ChecklistItem[], incoming: readonly ChecklistItem[]): ChecklistItem[] => {
	const free = current.filter(c => !incoming.some(i => i.id === c.id));
	return incoming.map(item => {
		if (current.some(c => c.id === item.id)) {
			return item;
		}
		const index = free.findIndex(c => normalized(c.content) === normalized(item.content));
		return index === -1 ? item : { ...item, id: free.splice(index, 1)[0].id };
	});
};

/**
 * Three-way merge of a new item list into the checklist of `plan`. `base` is the list `incoming` was derived from.
 * A field changed only on one side takes that side's value; `incoming` wins when both changed it. Items one side added
 * stay, and an item one side removed goes unless the other side changed it.
 */
export const mergeChecklist = (plan: string, base: readonly ChecklistItem[], incoming: readonly ChecklistItem[]): string => {
	const lines = parseLines(readSection(plan));
	const before = renderLines(lines);
	const baseById = new Map(base.map(i => [i.id, i]));
	const incomingById = new Map(incoming.map(i => [i.id, i]));

	const merged = lines.filter(l => {
		if (l.kind === 'text' || incomingById.has(l.item.id)) {
			return true;
		}
		const was = baseById.get(l.item.id);
		return !was || !isSame(was, l.item);
	}).map((l): Line => {
		const next = l.kind === 'item' ? incomingById.get(l.item.id) : undefined;
		if (l.kind === 'text' || !next) {
			return l;
		}
		const was = baseById.get(next.id);
		return {
			...l,
			hasId: true,
			item: {
				id: next.id,
				status: was && was.status === next.status ? l.item.status : next.status,
				content: was && was.content === next.content ? l.item.content : next.content,
			},
		};
	});

	let previous = -1;
	for (const next of incoming) {
		const at = merged.findIndex(l => l.kind === 'item' && l.item.id === next.id);
		if (at !== -1) {
			previous = at;
			continue;
		}
		const was = baseById.get(next.id);
		if (was && isSame(was, next)) {
			continue; // removed from the file meanwhile
		}
		const after = previous === -1 ? lastItemIndex(merged) : previous;
		insertAfter(merged, after, next);
		previous = after + 1;
	}
	return renderLines(merged) === before ? plan : writeSection(plan, merged);
};
