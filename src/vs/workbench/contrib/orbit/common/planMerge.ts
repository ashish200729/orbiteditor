/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import { mergeChecklist, readChecklist } from './planChecklist.js';
import { PLAN_SECTION_MARKERS } from './planTemplate.js';

type Part = { readonly key: string; readonly text: string };

const FRONTMATTER = 'frontmatter';

/** Cuts a plan into frontmatter, the text before the first `## ` heading, and one part per heading. */
const splitPlan = (plan: string): Part[] => {
	const parts: Part[] = [];
	let rest = plan;
	const frontmatter = /^---\n[\s\S]*?\n---\n*/.exec(plan)?.[0];
	if (frontmatter) {
		parts.push({ key: FRONTMATTER, text: frontmatter });
		rest = plan.slice(frontmatter.length);
	}
	const seen = new Map<string, number>();
	let isInFence = false;
	let key = '';
	let lines: string[] = [];
	const flush = () => {
		if (lines.length > 0) {
			const count = seen.get(key) ?? 0;
			seen.set(key, count + 1);
			parts.push({ key: count ? `${key} (${count + 1})` : key, text: lines.join('\n') });
		}
	};
	for (const line of rest.split('\n')) {
		if (/^\s*(```|~~~)/.test(line)) {
			isInFence = !isInFence;
		}
		if (!isInFence && line.startsWith('## ')) {
			flush();
			key = line.trim();
			lines = [];
		}
		lines.push(line);
	}
	flush();
	return parts;
};

const joinPlan = (parts: readonly Part[]): string => {
	const [first, ...rest] = parts;
	const body = first?.key === FRONTMATTER ? rest : parts;
	return (first?.key === FRONTMATTER ? first.text : '') + body.map(p => p.text).join('\n');
};

/** The agent owns the status and the timestamp; the user owns the rest. */
const mergeFrontmatter = (mine: string, theirs: string): string => {
	let merged = mine;
	for (const field of ['status', 'updated']) {
		const line = new RegExp(`^${field}:.*$`, 'm');
		const value = line.exec(theirs)?.[0];
		if (value) {
			merged = merged.replace(line, () => value);
		}
	}
	return merged;
};

/**
 * Three-way merge of a plan the user edits while the agent works on it. Different sections merge without loss, and so
 * do changes to different checklist items. When both sides changed one section, `mine` is kept and the section is
 * named in `conflicts`.
 */
export const mergePlan = (base: string, mine: string, theirs: string): { content: string; conflicts: string[] } => {
	if (mine === theirs || theirs === base) {
		return { content: mine, conflicts: [] };
	}
	if (mine === base) {
		return { content: theirs, conflicts: [] };
	}

	const conflicts: string[] = [];
	const partsOf = (plan: string) => new Map(splitPlan(plan).map(p => [p.key, p.text]));
	const inBase = partsOf(base);
	const inTheirs = partsOf(theirs);
	const mineParts = splitPlan(mine);
	const same = (a: string | undefined, b: string | undefined) => a?.trim() === b?.trim();

	const merged: Part[] = [];
	for (const { key, text } of mineParts) {
		const was = inBase.get(key);
		const other = inTheirs.get(key);
		if (same(text, other) || same(other, was)) {
			merged.push({ key, text });
		} else if (same(text, was)) {
			if (other !== undefined) {
				merged.push({ key, text: other });
			}
		} else if (key === FRONTMATTER) {
			merged.push({ key, text: mergeFrontmatter(text, other ?? text) });
		} else if (key === PLAN_SECTION_MARKERS.checklist) {
			merged.push({ key, text: mergeChecklist(text, readChecklist(was ?? ''), readChecklist(other ?? '')) });
		} else {
			merged.push({ key, text });
			conflicts.push(key.replace(/^#+\s*/, '') || 'Introduction');
		}
	}
	const mineKeys = new Set(mineParts.map(p => p.key));
	for (const [key, text] of inTheirs) {
		if (!mineKeys.has(key) && !same(text, inBase.get(key))) {
			merged.push({ key, text }); // added by them, or changed by them and removed by me
		}
	}
	return { content: joinPlan(merged), conflicts };
};
