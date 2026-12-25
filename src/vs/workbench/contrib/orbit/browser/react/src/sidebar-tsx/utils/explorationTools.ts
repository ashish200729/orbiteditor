/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import { ChatMessage } from '../../../../../common/chatThreadServiceTypes.js';
import { isABuiltinToolName } from '../../../../../common/prompt/prompts.js';
import { resolveLegacyToolName } from '../constants/legacyToolNameMap.js';

/** Built-in tools that only look at the project. Runs of them fold into one line. */
export const EXPLORATION_TOOL_NAMES = ['Read', 'Glob', 'Grep', 'CodebaseSearch', 'read_lint_errors'] as const;
export type ExplorationToolName = typeof EXPLORATION_TOOL_NAMES[number];

const EXPLORATION_TOOL_SET = new Set<string>(EXPLORATION_TOOL_NAMES);

export const resolveExplorationToolName = (name: string): ExplorationToolName | undefined => {
	const resolved = resolveLegacyToolName(name);
	if (EXPLORATION_TOOL_SET.has(resolved)) {
		return resolved as ExplorationToolName;
	}
	return undefined;
};

export const isExplorationToolMessage = (msg: ChatMessage): boolean => {
	return msg.role === 'tool'
		&& msg.type !== 'invalid_params'
		&& msg.type !== 'tool_request'
		&& !msg.mcpServerName
		&& isABuiltinToolName(msg.name)
		&& EXPLORATION_TOOL_SET.has(msg.name);
};

const times = (n: number): string => n === 1 ? 'once' : `${n} times`;

/** "Read 3 files, searched 2 times", with failures and skips in brackets. */
export const formatExploredSummary = (tools: readonly (ChatMessage & { role: 'tool' })[]): string => {
	const files = new Set<string>();
	let searches = 0;
	let lints = 0;
	let failed = 0;
	let canceled = 0;

	for (const tool of tools) {
		if (tool.type === 'tool_error' || tool.type === 'invalid_params') {
			failed++;
		} else if (tool.type === 'rejected') {
			canceled++;
		}
		if (tool.name === 'Read') {
			files.add(String(tool.rawParams?.path ?? tool.rawParams?.uri ?? tool.id));
		} else if (tool.name === 'read_lint_errors') {
			lints++;
		} else {
			searches++;
		}
	}

	const parts: string[] = [];
	if (files.size > 0) {
		parts.push(`read ${files.size} file${files.size === 1 ? '' : 's'}`);
	}
	if (searches > 0) {
		parts.push(`searched ${times(searches)}`);
	}
	if (lints > 0) {
		parts.push(`checked problems ${times(lints)}`);
	}
	const summary = parts.join(', ');
	const notes = [failed > 0 ? `${failed} failed` : '', canceled > 0 ? `${canceled} canceled` : ''].filter(Boolean).join(', ');
	return summary.charAt(0).toUpperCase() + summary.slice(1) + (notes ? ` (${notes})` : '');
};
