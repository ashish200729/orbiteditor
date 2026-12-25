/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { extractQuickEditCode } from '../../common/helpers/extractCodeFromResult.js';
import { applySearchReplaceBlocks, findTextInCode, SearchReplaceError, strReplace } from '../../common/helpers/searchReplace.js';
import { extractTerminalCommand } from '../../common/prompt/quickEditPrompts.js';

suite('Quick edit replies', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const code = (text: string, original = 'x') => extractQuickEditCode({ text, midTag: 'SELECTION', original });

	test('takes the code out of the tags, with or without a fence and prose', () => {
		assert.strictEqual(code('<SELECTION>a\nb</SELECTION>'), 'a\nb');
		assert.strictEqual(code('```ts\n<SELECTION>a\n\tb</SELECTION>\n```'), 'a\n\tb');
		assert.strictEqual(code('Sure:\n<SELECTION>\na\nb\n</SELECTION>\nDone.'), 'a\nb');
		assert.strictEqual(code('```ts\n<SELECTION>a\n```'), 'a');
		assert.strictEqual(code('Here:\n```ts\na\nb\n```\nDone.'), 'a\nb');
		assert.strictEqual(code('<SELECTION></SELECTION>'), '');
	});
	test('keeps the blank lines of the selection', () => {
		assert.strictEqual(code('<SELECTION>\na\n</SELECTION>', '\nz\n'), '\na\n');
	});
	test('prose is never code', () => {
		assert.strictEqual(code('I cannot do that.'), null);
		assert.strictEqual(code(''), null);
	});
	test('while streaming, neither tag shows up in the code', () => {
		const full = '```ts\n<SELECTION>const a = 1;\nconst b = a < 2;</SELECTION>\n```';
		for (let i = 0; i <= full.length; i += 1) {
			const c = code(full.slice(0, i));
			assert.ok(c === null || c === '' || 'const a = 1;\nconst b = a < 2;'.startsWith(c), `${i}: ${c}`);
		}
	});

	test('search and replace blocks', () => {
		const file = 'let x = 1\nfoo\n\tbar\nfoo\nx = 1';
		assert.deepStrictEqual(findTextInCode('x = 1', file, true, { requireUnique: true, lineAnchored: true }), [5, 5]);
		assert.strictEqual(findTextInCode('foo', file, true, { requireUnique: true, lineAnchored: true }), 'Not unique');
		assert.deepStrictEqual(findTextInCode('foo\nbar', file, true, { requireUnique: true, lineAnchored: true }), [2, 3]);
		assert.strictEqual(applySearchReplaceBlocks(file, [{ orig: 'x = 1', final: 'x = 2\ny = 3' }, { orig: '\tbar', final: '' }]), 'let x = 1\nfoo\nfoo\nx = 2\ny = 3');
		assert.throws(() => applySearchReplaceBlocks(file, [{ orig: 'foo\n\tbar', final: '' }, { orig: '\tbar\nfoo', final: '' }]), (e: unknown) => e instanceof SearchReplaceError && e.reason === 'Has overlap');
	});

	test('StrReplace works on tiny files, and tells the model what is wrong', () => {
		const run = (text: string, oldString: string, newString: string, replaceAll = false) => strReplace({ text, oldString, newString, replaceAll, fileName: 'f' });
		assert.strictEqual(run('ab', 'b', 'ab'), 'aab'); // the inserted text equals the whole file
		assert.strictEqual(run('a\nb', 'a\r\nb', 'x\r\ny'), 'x\ny');
		assert.strictEqual(run('a a', 'a', '$&', true), '$& $&');
		assert.throws(() => run('a a', 'a', 'b'), /not unique/);
		assert.throws(() => run('a', 'z', 'b'), /not found/);
		assert.throws(() => run('a', 'a', 'a'), /identical/);
	});

	test('a terminal command is one line without decoration', () => {
		assert.strictEqual(extractTerminalCommand('```bash\nls -la\n```'), 'ls -la');
		assert.strictEqual(extractTerminalCommand('$ git status'), 'git status');
		assert.strictEqual(extractTerminalCommand('`pwd`'), 'pwd');
		assert.strictEqual(extractTerminalCommand('# list\ndocker run \\\n  -it x'), 'docker run -it x');
		assert.strictEqual(extractTerminalCommand('echo a\nrm -rf b'), 'echo a');
		assert.strictEqual(extractTerminalCommand(''), '');
	});
});
