/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import { match } from '../../../../base/common/glob.js';

/**
 * Parsing and selection of project rules: `.cursor/rules` and `.orbit/rules` files, `AGENTS.md`, `CLAUDE.md`,
 * `.cursorrules` and `.orbitrules`. Pure, so it can be tested without a workbench. Paths are workspace-relative and
 * use `/`.
 */

/** Files larger than this are not rules someone wrote for a prompt. */
export const MAX_RULE_FILE_BYTES = 256 * 1024;
/** Budget for all rule bodies in one request, about 15k tokens. */
export const MAX_RULES_CHARS = 60_000;

/**
 * - `always`: in every request.
 * - `glob`: when a file in context matches `globs`.
 * - `agent`: the model sees the description and reads the file when it is relevant.
 * - `manual`: only when the user attaches the file.
 */
export type RuleActivation = 'always' | 'glob' | 'agent' | 'manual';

export type ProjectRule = {
	/** Shown to the model and the user, usually workspace-relative. */
	readonly path: string;
	/** Absolute path, so the model can read the file from any folder. */
	readonly filePath: string;
	readonly source: 'user' | 'project';
	/** Workspace-relative folder the rule governs; '' is the workspace root. */
	readonly scope: string;
	readonly activation: RuleActivation;
	readonly description: string;
	readonly globs: readonly string[];
	readonly body: string;
};

export type RuleLocation = Pick<ProjectRule, 'path' | 'filePath' | 'source' | 'scope'>;

export type SelectedRules = { active: readonly ProjectRule[]; requestable: readonly ProjectRule[] };

type RuleFrontmatter = { description: string; globs: string[]; alwaysApply: boolean };

const unquote = (value: string): string => {
	const v = value.trim();
	return v.length >= 2 && (v[0] === '"' || v[0] === '\'') && v[v.length - 1] === v[0] ? v.slice(1, -1) : v;
};

/** Splits `a, *.{ts,tsx}` on the commas outside braces. */
const splitGlobs = (value: string): string[] => {
	const list = value.trim().replace(/^\[([\s\S]*)\]$/, '$1');
	const parts: string[] = [];
	let depth = 0;
	let start = 0;
	for (let i = 0; i <= list.length; i++) {
		const c = list[i];
		if (c === '{') { depth++; }
		else if (c === '}') { depth = Math.max(0, depth - 1); }
		else if (i === list.length || (c === ',' && depth === 0)) {
			parts.push(unquote(list.slice(start, i)));
			start = i + 1;
		}
	}
	return parts.filter(p => p.length > 0);
};

/**
 * Splits a rule file into frontmatter and body. Lenient where people's files are: CRLF, a byte order mark, unquoted
 * globs (invalid YAML that Cursor writes itself), and a block whose closing `---` is missing.
 */
export const parseRuleFrontmatter = (content: string): { meta: RuleFrontmatter | undefined; body: string } => {
	const lines = content.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split('\n');
	const text = () => lines.join('\n').trim();
	if (lines[0]?.trim() !== '---') {
		return { meta: undefined, body: text() };
	}

	let end = lines.findIndex((l, i) => i > 0 && l.trim() === '---');
	const isClosed = end !== -1;
	if (!isClosed) {
		end = 1;
		while (end < lines.length && /^\s*(description|globs|alwaysApply)\s*:/i.test(lines[end])) {
			end++;
		}
	}

	const meta: RuleFrontmatter = { description: '', globs: [], alwaysApply: false };
	for (let i = 1; i < end; i++) {
		const entry = /^\s*(description|globs|alwaysApply)\s*:(.*)$/i.exec(lines[i]);
		if (!entry) {
			continue;
		}
		const key = entry[1].toLowerCase();
		let value = entry[2].trim();
		const block: string[] = [];
		// Continuation lines: a YAML list, or a folded or literal scalar.
		while (i + 1 < end && /^\s*-\s|^\s+\S/.test(lines[i + 1])) {
			block.push(lines[++i].trim());
		}
		if (key === 'alwaysapply') {
			meta.alwaysApply = /^true$/i.test(unquote(value.replace(/\s+#.*$/, '')));
		} else if (key === 'globs') {
			meta.globs = [...splitGlobs(value), ...block.flatMap(l => splitGlobs(l.replace(/^-\s+/, '')))];
		} else {
			if (/^[|>][+-]?$/.test(value)) { value = ''; }
			meta.description = unquote([value, ...block].filter(Boolean).join(' '));
		}
	}
	return { meta, body: lines.slice(isClosed ? end + 1 : end).join('\n').trim() };
};

const activationOf = (meta: RuleFrontmatter | undefined): RuleActivation => {
	// No frontmatter at all: a plain markdown note someone put in the rules folder, so it applies.
	if (!meta || meta.alwaysApply) { return 'always'; }
	if (meta.globs.length > 0) { return 'glob'; }
	return meta.description ? 'agent' : 'manual';
};

/** Returns undefined for a file with no instructions in it. */
export const parseRuleFile = (content: string, at: RuleLocation): ProjectRule | undefined => {
	const { meta, body } = parseRuleFrontmatter(content);
	return body ? { ...at, activation: activationOf(meta), description: meta?.description ?? '', globs: meta?.globs ?? [], body } : undefined;
};

/** `AGENTS.md`, `CLAUDE.md` and the single-file formats have no frontmatter: they always apply within their folder. */
export const plainRule = (content: string, at: RuleLocation): ProjectRule | undefined => {
	const body = content.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim();
	return body ? { ...at, activation: 'always', description: '', globs: [], body } : undefined;
};

const isInScope = (path: string, scope: string): boolean => scope === '' || path === scope || path.startsWith(scope + '/');

const normalizeGlob = (glob: string): string => {
	let g = glob.trim().replace(/^\.?\/+/, '');
	if (g.endsWith('/')) { g += '**'; }
	// Like .gitignore and Cursor, a pattern without a slash matches a file name at any depth.
	return g.includes('/') ? g : `**/${g}`;
};

/** Whether `path` matches one of `globs`, relative to the rule's folder or to the workspace root. `!glob` excludes. */
export const ruleMatchesPath = (rule: Pick<ProjectRule, 'globs' | 'scope'>, path: string): boolean => {
	if (!isInScope(path, rule.scope)) {
		return false;
	}
	const inScope = rule.scope ? path.slice(rule.scope.length + 1) : path;
	const matches = (glob: string) => {
		const pattern = normalizeGlob(glob);
		return match(pattern, inScope) || match(pattern, path);
	};
	return rule.globs.some(g => !g.startsWith('!') && matches(g))
		&& !rule.globs.some(g => g.startsWith('!') && matches(g.slice(1)));
};

const isActive = (rule: ProjectRule, contextPaths: readonly string[]): boolean => {
	switch (rule.activation) {
		case 'always': return rule.scope === '' || contextPaths.some(p => isInScope(p, rule.scope));
		case 'glob': return contextPaths.some(p => ruleMatchesPath(rule, p));
		case 'agent':
		case 'manual': return false;
	}
};

const depthOf = (rule: ProjectRule): number => rule.scope === '' ? 0 : rule.scope.split('/').length;

/**
 * Picks the rules for one request. General rules come first and specific ones last: user, project root, then nested
 * folders by depth. Two files with the same text in one folder (`CLAUDE.md` copied from `AGENTS.md`) count once.
 */
export const selectRules = (rules: readonly ProjectRule[], contextPaths: readonly string[]): SelectedRules => {
	const seen = new Set<string>();
	const active = rules
		.filter(r => isActive(r, contextPaths))
		.sort((a, b) => (a.source === b.source ? depthOf(a) - depthOf(b) : a.source === 'user' ? -1 : 1))
		.filter(r => {
			const key = `${r.scope}\n${r.body}`;
			return seen.has(key) ? false : (seen.add(key), true);
		});
	const requestable = rules.filter(r => r.description !== '' && (r.activation === 'agent' || r.activation === 'glob') && !active.includes(r));
	return { active, requestable };
};

/** Renders rules for the system prompt, in the given order. When they exceed `maxChars`, the last ones win. */
export const formatRules = ({ active, requestable }: SelectedRules, maxChars = MAX_RULES_CHARS): string => {
	const omitted: string[] = [];
	const rendered: string[] = [];
	let budget = maxChars;
	for (const rule of [...active].reverse()) {
		if (budget <= 0) {
			omitted.unshift(rule.filePath);
			continue;
		}
		const isCut = rule.body.length > budget;
		const where = rule.scope ? ` (for files in ${rule.scope}/)` : '';
		rendered.unshift(`# ${rule.path}${where}\n${isCut ? `${rule.body.slice(0, budget)}\n[Cut: read ${rule.filePath} for the rest.]` : rule.body}`);
		budget -= rule.body.length;
	}

	const parts = [...rendered];
	if (omitted.length > 0) {
		parts.push(`These rules did not fit. Read them if they are relevant: ${omitted.join(', ')}`);
	}
	if (requestable.length > 0) {
		parts.push(`More rules are available. When a description fits the task, read the file before you start and follow it:\n${requestable.map(r => `- ${r.filePath}: ${r.description}`).join('\n')}`);
	}
	return parts.join('\n\n');
};

/** Folders between the workspace root and each path, without the root: `a/b/c.ts` gives `a` and `a/b`. */
export const ancestorFolders = (paths: readonly string[]): string[] => {
	const folders = new Set<string>();
	for (const path of paths) {
		const segments = path.split('/');
		for (let i = 1; i < segments.length; i++) {
			folders.add(segments.slice(0, i).join('/'));
		}
	}
	return [...folders];
};
