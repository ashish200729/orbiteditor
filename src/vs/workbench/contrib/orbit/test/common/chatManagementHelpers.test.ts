/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { classifyToolCalls, messagesForFork } from '../../common/agentLoopHelpers.js';
import { getThreadTitle, groupThreads } from '../../common/agentHistoryListHelpers.js';
import { chatToMarkdown, markdownFileName } from '../../common/chatMarkdown.js';
import { searchChats } from '../../common/chatSearch.js';
import { ChatMessage } from '../../common/chatThreadServiceTypes.js';
import { titleFromModelReply } from '../../common/chatTitleHelpers.js';
import { llmRetryDelayMs } from '../../common/llmRetryPolicy.js';

const user = (text: string): ChatMessage => ({ role: 'user', content: text, displayContent: text, selections: [], state: { stagingSelections: [], isBeingEdited: false } });
const agent = (text: string): ChatMessage => ({ role: 'assistant', displayContent: text, reasoning: '', anthropicReasoning: null });
const tool = (name: string, type: string, rawParams = {}): ChatMessage => ({ role: 'tool', type, name, id: name, content: '', result: null, params: {}, rawParams, mcpServerName: undefined } as unknown as ChatMessage);

suite('Chat management helpers', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('title: given name, else the first message on one line', () => {
		assert.strictEqual(getThreadTitle({ messages: [user('fix\n  this')] }), 'fix this');
		assert.strictEqual(getThreadTitle({ title: 'Named', messages: [user('fix this')] }), 'Named');
		assert.strictEqual(getThreadTitle({ title: ' ', messages: [] }), 'New Chat');
	});

	test('title: model replies are cleaned, and answers are not titles', () => {
		assert.strictEqual(titleFromModelReply('<think>hm</think>\n## Title: "Fix divide by zero."\n'), 'Fix divide by zero');
		assert.strictEqual(titleFromModelReply('  '), undefined);
		assert.strictEqual(titleFromModelReply('I looked through the project. '.repeat(20)), undefined);
	});

	test('search finds message text with a snippet, title matches first', () => {
		const a = { messages: [user('hello'), agent('We should escape the\nquery string here.')] };
		const b = { title: 'Query planner', messages: [user('x')] };
		const hits = searchChats([a, b, { messages: [user('nothing')] }], ' QUERY ');
		assert.deepStrictEqual(hits.map(h => h.thread), [b, a]);
		assert.deepStrictEqual(hits[1].snippet, { before: 'We should escape the ', match: 'query', after: ' string here.' });
		assert.strictEqual(searchChats([a, b], '  ').length, 2);
	});

	test('pinned chats come first in every grouping', () => {
		const now = new Date().toISOString();
		for (const grouping of ['updated', 'none', 'workspace'] as const) {
			const { order, groups } = groupThreads([{ id: 1, lastModified: now, agentWorkspaceId: null }, { id: 2, lastModified: '2020-01-01', agentWorkspaceId: null, isPinned: true }], grouping, {});
			assert.strictEqual(order[0], 'Pinned');
			assert.deepStrictEqual(groups['Pinned'].map(t => t.id), [2]);
			assert.strictEqual(order.length, 2);
		}
	});

	test('markdown export', () => {
		const md = chatToMarkdown({ messages: [user('Fix it'), agent('On it.'), tool('Read', 'success', { path: 'src/a.ts' }), tool('Shell', 'rejected', { command: 'echo `x`\nrm' }), agent('Done.'), agent('')] });
		assert.strictEqual(md, '# Fix it\n\n## User\n\nFix it\n\n## Agent\n\nOn it.\n\n- Read `src/a.ts`\n- Shell `` echo `x` `` (cancelled)\n\nDone.\n');
		assert.strictEqual(markdownFileName('Fix a/b: "why?"\nmore'), 'Fix a b why.md');
		assert.strictEqual(markdownFileName('...'), 'chat.md');
	});

	test('a fork keeps the results of the chosen message and has no live tools', () => {
		const messages = [user('q'), agent('a'), tool('Read', 'success'), tool('Shell', 'running_now'), agent('b'), user('q2')];
		assert.deepStrictEqual(messagesForFork(messages, 1).map(m => m.role === 'tool' ? m.type : m.role), ['user', 'assistant', 'success', 'rejected']);
		assert.strictEqual(messagesForFork(messages, 4).length, 5);
		assert.strictEqual(messagesForFork(messages, 99).length, 6);
	});

	test('tool calls: reads together, the rest in order, ids unique', () => {
		const call = (name: string, id: string, rawParams = {}) => ({ name, id, rawParams, doneParams: [], isDone: true }) as any;
		const mcp = [{ name: 'lookup', annotations: { readOnly: true } }, { name: 'post' }] as any;
		const c = classifyToolCalls([call('Read', '1'), call('Shell', '1'), call('', ''), call('nope', '2'), call('lookup', ''), call('post', '3'), call('add_plan_todo', '4'), call('task', '5', { subagent_type: 'explore' }), call('task', '6', { subagent_type: 'general' })], mcp);
		const names = (xs: any[]) => xs.map(x => x.name);
		assert.deepStrictEqual([names(c.parallel), names(c.sequential), names(c.unknown), names(c.hidden)], [['Read', 'lookup', 'task'], ['Shell', 'post', 'task'], ['nope'], ['add_plan_todo']]);
		const ids = [...c.parallel, ...c.sequential].map(x => x.id);
		assert.ok(ids.every(Boolean) && new Set(ids).size === ids.length);
	});

	test('retries: transient errors only, a few times, and never a long silent wait', () => {
		const error = (message: string, status?: number, headers?: object) => ({ message, fullError: Object.assign(new Error(message), { status, headers }) });
		assert.strictEqual(llmRetryDelayMs(error('x', 503), 1), 2_500);
		assert.strictEqual(llmRetryDelayMs(error('x', 503), 2), 5_000);
		assert.strictEqual(llmRetryDelayMs(error('x', 503), 3), null);
		assert.strictEqual(llmRetryDelayMs(error('x', 401), 1), null);
		assert.strictEqual(llmRetryDelayMs(error('x', 429, { 'retry-after': '7' }), 1), 7_000);
		assert.strictEqual(llmRetryDelayMs(error('x', 429, { 'retry-after': '600' }), 1), null);
		assert.strictEqual(llmRetryDelayMs(error('Please try again in 20ms'), 1), 20);
		assert.strictEqual(llmRetryDelayMs(error('Please try again in 5 minutes'), 1), null);
		assert.strictEqual(llmRetryDelayMs(error('Invalid API key'), 1), null);
	});
});
