/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ChatMessage } from '../../common/chatThreadServiceTypes.js';
import { createIncrementalLexer, createIncrementalLineMapper } from '../../browser/react/src/markdown/incremental.js';
import { parseCodeFenceInfo, parseFileReference, splitTextWithFileReferences } from '../../browser/react/src/markdown/markdownStyleHelpers.js';
import { chatToMarkdown, groupTranscript, responseToMarkdown } from '../../browser/react/src/sidebar-tsx/utils/transcript.js';
import { formatExploredSummary } from '../../browser/react/src/sidebar-tsx/utils/explorationTools.js';
import { nextFollow, turnSpacerHeight } from '../../browser/react/src/sidebar-tsx/utils/scrollUtils.js';
import { describeChatError } from '../../browser/react/src/sidebar-tsx/utils/chatError.js';
import { sumDiffLines } from '../../browser/react/src/sidebar-tsx/utils/reviewStats.js';

const user = (text: string): ChatMessage => ({ role: 'user', content: text, displayContent: text, selections: null, state: { stagingSelections: [], isBeingEdited: false } });
const assistant = (text: string, reasoning = ''): ChatMessage => ({ role: 'assistant', displayContent: text, reasoning, anthropicReasoning: null });
const checkpoint: ChatMessage = { role: 'checkpoint', type: 'user_edit', voidFileSnapshotOfURI: {}, userModifications: { voidFileSnapshotOfURI: {} } };
const tool = (name: string, rawParams: Record<string, string> = {}, type: 'success' | 'tool_error' = 'success'): ChatMessage & { role: 'tool' } => ({
	role: 'tool', type, name, id: `${name}-${JSON.stringify(rawParams)}`, content: '', rawParams, mcpServerName: undefined, params: {}, result: '',
} as unknown as ChatMessage & { role: 'tool' });

suite('Orbit transcript', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('reads and searches fold into one item across steps that wrote nothing', () => {
		const turns = groupTranscript([
			checkpoint, user('go'), assistant('Looking.'), tool('Read'), tool('Grep'), assistant(''), tool('Read'), checkpoint, assistant('Found it.'), tool('Read'), tool('Shell'),
		]);
		assert.deepStrictEqual(
			turns.map(turn => ({ userIndex: turn.userIndex, answerIndex: turn.answerIndex, items: turn.items.map(item => item.type === 'explored' ? item.tools.map(t => t.index) : item.index) })),
			[{ userIndex: 1, answerIndex: 8, items: [1, 2, [3, 4, 6], 8, [9], 10] }],
		);
	});

	test('a step with only thinking is kept, and a new question starts a new turn', () => {
		const turns = groupTranscript([user('a'), assistant('', 'Hmm'), user('b'), assistant('B')]);
		assert.deepStrictEqual(turns.map(turn => [turn.userIndex, turn.answerIndex, turn.items.length]), [[0, undefined, 2], [2, 3, 2]]);
	});

	test('the summary counts files once and names failures', () => {
		assert.strictEqual(formatExploredSummary([tool('Read', { path: '/a' }), tool('Read', { path: '/a' }), tool('Read', { path: '/b' }), tool('Grep'), tool('Glob')]), 'Read 2 files, searched 2 times');
		assert.strictEqual(formatExploredSummary([tool('Grep', {}, 'tool_error')]), 'Searched once (1 failed)');
	});

	test('copying takes the text of one answer, or the chat with its speakers', () => {
		const messages = [user('one'), assistant('A'), tool('Read'), assistant(''), assistant('B'), user('two'), assistant('C')];
		assert.strictEqual(responseToMarkdown(messages, 4), 'A\n\nB');
		assert.strictEqual(responseToMarkdown(messages, 6), 'C');
		assert.strictEqual(chatToMarkdown(messages), '**You**\n\none\n\n**Orbit**\n\nA\n\nB\n\n**You**\n\ntwo\n\n**Orbit**\n\nC\n');
	});

	test('following stops when the user scrolls up and starts again at the bottom', () => {
		const at = (scrollTop: number, scrollHeight = 1000) => ({ scrollTop, scrollHeight, clientHeight: 400 });
		assert.strictEqual(nextFollow(true, 600, at(500)), false);
		assert.strictEqual(nextFollow(false, 300, at(450)), false, 'scrolling down part of the way');
		assert.strictEqual(nextFollow(false, 500, at(590)), true, 'near the bottom');
		assert.strictEqual(nextFollow(true, 600, at(600, 1400)), true, 'content grew under the view');
	});

	test('the room under a turn shrinks to nothing as the answer grows', () => {
		assert.deepStrictEqual([0, 100, 400, 900].map(height => turnSpacerHeight(400, height)), [400, 300, 0, 0]);
	});

	test('file references carry their lines', () => {
		assert.deepStrictEqual(parseFileReference('src/a.ts:12-20'), { path: 'src/a.ts', suffix: ':12-20', lines: [12, 20] });
		assert.deepStrictEqual(parseFileReference('src/a.ts:12:5')?.lines, [12, 12], 'line and column');
		assert.deepStrictEqual(parseFileReference('a.md#L3-L9')?.lines, [3, 9]);
		assert.strictEqual(parseFileReference('divide()'), undefined);
		assert.deepStrictEqual(splitTextWithFileReferences('In src/a.ts:3, not e.g. here.').map(s => [s.type, s.value]), [['text', 'In '], ['file', 'src/a.ts:3'], ['text', ', not e.g. here.']]);
	});

	test('code fences name their file in every form models use', () => {
		assert.deepStrictEqual(parseCodeFenceInfo('ts src/math.ts'), { lang: 'ts', path: 'src/math.ts', startLine: undefined });
		assert.deepStrictEqual(parseCodeFenceInfo('12:20:src/math.ts'), { lang: '', path: 'src/math.ts', startLine: 12 });
		assert.strictEqual(parseCodeFenceInfo('ts:src/math.ts').path, 'src/math.ts');
		assert.strictEqual(parseCodeFenceInfo('tsx title="src/App.tsx"').path, 'src/App.tsx');
		assert.deepStrictEqual(parseCodeFenceInfo('bash'), { lang: 'bash' });
		assert.deepStrictEqual(parseCodeFenceInfo(undefined), { lang: '' });
	});

	test('only the lines after a change are mapped again, with the state in front of them', () => {
		const seen: string[] = [];
		const map = createIncrementalLineMapper(0, (line, depth: number) => {
			seen.push(line);
			return { value: { line, depth }, endState: depth + 1 };
		});
		const first = map(['a', 'b', 'c']);
		seen.length = 0;
		const second = map(['a', 'b', 'cd', 'e']);
		assert.deepStrictEqual(seen, ['cd', 'e']);
		assert.strictEqual(second[0], first[0], 'unchanged lines keep their identity');
		assert.deepStrictEqual(second.map(v => v.depth), [0, 1, 2, 3]);
		assert.deepStrictEqual(map(['x']).map(v => v.line), ['x']);
	});

	test('a growing document lexes its tail and gives the same blocks as lexing it whole', () => {
		// Blocks split on blank lines, and a list joins the list before it: the case that needs an unstable tail.
		const lex = (source: string) => (source.match(/(?:- [^\n]*(?:\n+|$))+|[^\n]+(?:\n+|$)/g) ?? []).map(raw => ({ raw }));
		const text = Array.from({ length: 30 }, (_, i) => i % 3 ? `Line ${i}\n\n` : `- item ${i}\n\n- more ${i}\n\n`).join('');
		let lexed = 0;
		const incremental = createIncrementalLexer(source => { lexed += source.length; return lex(source); });
		let whole = 0;
		for (let end = 1; end <= text.length; end += 7) {
			whole += end;
			assert.deepStrictEqual(incremental(text.slice(0, end)), lex(text.slice(0, end)));
		}
		assert.ok(lexed < whole / 3, `lexed ${lexed} of ${whole} characters`);
		assert.deepStrictEqual(incremental('Other'), [{ raw: 'Other' }]);
	});

	test('errors say what happened and whether settings can fix it', () => {
		const error = (status: number, message: string) => ({ status, error: { message } }) as unknown as Error;
		const auth = describeChatError('Invalid vLLM API key.', error(401, 'bad key'));
		assert.deepStrictEqual([auth.title, auth.isSettingsProblem], ['The provider did not accept your key', true]);
		const rate = describeChatError('Error: 429 slow down', error(429, 'slow down'));
		assert.deepStrictEqual([rate.title, rate.isSettingsProblem], ['Rate limit reached', false]);
		assert.strictEqual(describeChatError('Error: 400 {"error":{"message":"max_tokens is too large"}}', null).explanation, 'max_tokens is too large.');
		assert.strictEqual(describeChatError('Error: 503 overloaded', null).title, 'The provider had a problem');
		assert.strictEqual(describeChatError('TypeError: fetch failed', null).title, 'No connection to the provider');
	});

	test('review counts the lines of each kind of change', () => {
		assert.deepStrictEqual(sumDiffLines([
			{ type: 'insertion', code: 'a\nb\n', originalStartLine: 1, startLine: 1, endLine: 2 },
			{ type: 'deletion', originalCode: 'c', originalStartLine: 1, originalEndLine: 1, startLine: 1 },
			{ type: 'edit', originalCode: 'd\ne', code: 'f', originalStartLine: 1, originalEndLine: 2, startLine: 1, endLine: 1 },
		]), { additions: 3, deletions: 3 });
	});
});
