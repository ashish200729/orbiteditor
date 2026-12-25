/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import { ChatMessage, ToolMessage } from './chatThreadServiceTypes.js';
import { getThreadTitle } from './agentHistoryListHelpers.js';
import { ToolName } from './toolsServiceTypes.js';

const TOOL_STATE: Partial<Record<ToolMessage<ToolName>['type'], string>> = {
	tool_error: ' (failed)', invalid_params: ' (failed)', rejected: ' (cancelled)', tool_request: ' (waiting for approval)', running_now: ' (running)',
};

/** The one argument that says what a call did. */
function toolSubject(m: ToolMessage<ToolName>): string {
	const p = m.rawParams as Record<string, unknown>;
	for (const key of ['path', 'command', 'pattern', 'glob_pattern', 'query', 'description', 'title', 'name']) {
		const v = p?.[key];
		if (typeof v === 'string' && v.trim()) {
			const line = v.trim().split('\n')[0];
			return ' ' + inlineCode(line.length > 160 ? line.slice(0, 160) + '…' : line);
		}
	}
	return '';
}

function inlineCode(s: string): string {
	const longest = Math.max(0, ...[...s.matchAll(/`+/g)].map(m => m[0].length));
	const fence = '`'.repeat(longest + 1);
	return longest ? `${fence} ${s} ${fence}` : fence + s + fence;
}

/** A chat as a readable document: who said what, and one line per tool call. */
export function chatToMarkdown(thread: { title?: string; messages: readonly ChatMessage[] }): string {
	const title = getThreadTitle(thread).split('\n')[0].trim();
	const parts: string[] = [`# ${title}`];
	let speaker: 'user' | 'agent' | undefined;
	const say = (who: 'user' | 'agent') => {
		if (speaker !== who) { parts.push(who === 'user' ? '## User' : '## Agent'); }
		speaker = who;
	};
	let tools: string[] = [];
	const flushTools = () => { if (tools.length) { parts.push(tools.join('\n')); tools = []; } };

	for (const m of thread.messages) {
		if (m.role === 'tool') {
			say('agent');
			tools.push(`- ${m.name}${toolSubject(m)}${TOOL_STATE[m.type] ?? ''}`);
			continue;
		}
		if (m.role !== 'user' && m.role !== 'assistant') { continue; }
		const text = m.displayContent.trim();
		if (!text) { continue; }
		flushTools();
		say(m.role === 'user' ? 'user' : 'agent');
		parts.push(text);
	}
	flushTools();
	return parts.join('\n\n') + '\n';
}

/** A file name for an exported chat that is valid on every platform. */
export function markdownFileName(title: string): string {
	const name = title.split('\n')[0].replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60).replace(/[. ]+$/, '');
	return `${name || 'chat'}.md`;
}
