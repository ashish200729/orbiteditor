/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { canSuggest, cursorContext, isMultiline, promptOf, remainderOf, Reply, replyContext, suggestionOf } from '../../browser/autocomplete/completionText.js';
import { RenameTracker } from '../../browser/autocomplete/renameTracker.js';

/** The cursor is at `|`. */
const at = (code: string) => cursorContext(code.replace('|', ''), code.indexOf('|'));
/** The line of the cursor, and what follows it, after taking the suggestion for `reply`. */
const accept = (code: string, reply: string): string | null => {
	const cursor = at(code);
	const s = suggestionOf(reply, cursor, isMultiline(cursor));
	return s && cursor.before + s.text + (s.replacesAfter ? '' : cursor.after) + cursor.suffix.slice(cursor.after.length);
};

suite('Tab suggestions', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('no suggestion inside a word, in front of code, or behind a finished statement', () => {
		assert.strictEqual(canSuggest(at('foo();|')), false);
		assert.strictEqual(canSuggest(at('foo|bar')), false);
		assert.strictEqual(canSuggest(at('  |return x')), false);
		assert.strictEqual(canSuggest(at('foo|')), true);
		assert.strictEqual(canSuggest(at('foo(|)')), true);
	});

	test('brackets that are already there are not doubled', () => {
		assert.strictEqual(accept('add(|)', '1, 2)'), 'add(1, 2)');
		assert.strictEqual(accept('add(|)', '1, 2);'), 'add(1, 2);');
		assert.strictEqual(accept('add(|);', '1, 2);'), 'add(1, 2);');
		assert.strictEqual(accept('const s = "|"', 'hello"'), 'const s = "hello"');
		assert.strictEqual(accept('if (a) {\n\t|\n}', 'b();\n}'), '\tb();\n}');
		assert.strictEqual(accept('f(function () {|})', '\n\treturn 1;\n})'), 'f(function () {\n\treturn 1;\n})');
	});

	test('brackets that are missing are kept', () => {
		assert.strictEqual(accept('function mul|', '(a, b) {\n\treturn a * b;\n}\n\nfunction other() {}'), 'function mul(a, b) {\n\treturn a * b;\n}');
		assert.strictEqual(accept('class A {\n\tm() {|\n}', '\n\t\treturn 1;\n\t}'), '\tm() {\n\t\treturn 1;\n\t}\n}');
	});

	test('a suggestion for one line stays on that line', () => {
		assert.strictEqual(accept('const a = |', '1;\nconst b = 2;'), 'const a = 1;');
		assert.strictEqual(accept('const a = 1 |', '\nconst b = 2;'), null);
	});

	test('a block ends where its indentation ends, and else belongs to it', () => {
		assert.strictEqual(accept('\tif (a) {|', '\n\t\tb();\n\t} else {\n\t\tc();\n\t}\n\td();\n}'), '\tif (a) {\n\t\tb();\n\t} else {\n\t\tc();\n\t}');
		assert.strictEqual(accept('def f(x):|', '\n    return x\n\ndef g():\n    pass'), 'def f(x):\n    return x');
	});

	test('code that is already below is not suggested again', () => {
		assert.strictEqual(accept('a();\n|\nb();\nc();', 'b();\nc();'), null);
		assert.strictEqual(accept('a();\n|\nc();', 'b();\nc();'), 'b();\nc();');
	});

	test('fences, tokens and explanations are removed', () => {
		assert.strictEqual(accept('const a = |', '```ts\n1;\n```'), 'const a = 1;');
		assert.strictEqual(accept('const a = |', '1;<|endoftext|>junk'), 'const a = 1;');
		assert.strictEqual(accept('const a = |', 'Here is the code you asked for:'), null);
		assert.strictEqual(accept('const a = |', '   '), null);
	});

	test('a leading space is not doubled, and is kept when needed', () => {
		assert.strictEqual(accept('return |', ' x;'), 'return x;');
		assert.strictEqual(accept('return|', ' x;'), 'return x;');
	});

	const reply = (code: string, text: string): Reply => ({ ...replyContext(at(code)), multiline: true, text });
	test('typing along keeps the suggestion, typing something else drops it', () => {
		const r = reply('const greet|\nend', 'ing = 1;');
		assert.strictEqual(remainderOf(r, at('const greeting |\nend')), '= 1;');
		assert.strictEqual(remainderOf(r, at('const greet|\nend')), 'ing = 1;');
		assert.strictEqual(remainderOf(r, at('const greeter|\nend')), null);
		assert.strictEqual(remainderOf(r, at('const gree|\nend')), null);
		assert.strictEqual(remainderOf(r, at('let greeting|\nend')), null);
		assert.strictEqual(remainderOf(r, at('const greeting|\nchanged')), null);
	});
	test('a bracket that the editor closes while typing along does not drop the suggestion', () => {
		assert.strictEqual(remainderOf(reply('call|\nend', '(a, b)'), at('call(|)\nend')), 'a, b)');
	});

	test('the prompt is cut at line breaks', () => {
		const line = 'x'.repeat(99) + '\n';
		const { prefix, suffix } = promptOf({ prefix: line.repeat(100), suffix: line.repeat(100), before: '', after: '' }, 1050, 1050);
		assert.strictEqual(prefix, line.repeat(10));
		assert.strictEqual(suffix, line.repeat(10).trimEnd());
	});

	/** Edits the text like a user, and tells the tracker. */
	const editor = (initial: string) => {
		const tracker = new RenameTracker();
		let text = initial;
		const replace = (offset: number, length: number, s: string) => {
			const before = text;
			text = before.slice(0, offset) + s + before.slice(offset + length);
			tracker.onChange(before, text, [{ offset, length, text: s }]);
		};
		const type = (offset: number, s: string) => { for (const [i, c] of [...s].entries()) replace(offset + i, 0, c) };
		return { tracker, replace, type, text: () => text };
	};
	test('renaming a declaration suggests the rename at each use', () => {
		const e = editor('const total = 1;\nlog(total);\nsubtotal + total;');
		e.replace(6, 5, 's'); // select the word and type
		e.type(7, 'um');
		const next = e.tracker.next(e.text(), 9);
		assert.deepStrictEqual(next, { from: 'total', to: 'sum', offset: e.text().indexOf('total') });
		e.replace(next!.offset, 5, 'sum'); // Tab
		assert.deepStrictEqual(e.tracker.next(e.text(), next!.offset), { from: 'total', to: 'sum', offset: e.text().lastIndexOf('total') });
		e.replace(e.text().lastIndexOf('total'), 5, 'sum');
		assert.strictEqual(e.tracker.next(e.text(), 0), null);
		assert.strictEqual(e.text(), 'const sum = 1;\nlog(sum);\nsubtotal + sum;');
	});
	test('changing one use suggests nothing until it is done twice', () => {
		const e = editor('f(aa); g(aa); h(aa);');
		e.replace(2, 2, 'bb');
		assert.strictEqual(e.tracker.next(e.text(), 4), null);
		e.replace(9, 2, 'bb');
		assert.strictEqual(e.tracker.next(e.text(), 11)?.offset, 16);
	});
	test('other edits end a rename', () => {
		const e = editor('const total = 1;\nlog(total);');
		e.replace(6, 5, 'sum');
		e.type(14, '\n');
		assert.strictEqual(e.tracker.next(e.text(), 15), null);
		const e2 = editor('const total = 1;\nlog(total);');
		e2.replace(6, 5, 'sum');
		e2.tracker.dismiss();
		assert.strictEqual(e2.tracker.next(e2.text(), 9), null);
	});
});
