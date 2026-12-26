/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { HeadTailBuffer, looksLikeInteractivePrompt, renderTerminalOutput, ShellMarkParser, toSingleLineCommand } from '../../common/shellOutput.js';
import { parseNotifyOnOutput, stringOfShellResult, validateShellParams } from '../../common/shellToolHelpers.js';

suite('Shell output', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	// Recorded from bash with VS Code's shell integration.
	const session = '\x1b[?2004l\r\x1b]633;E;(exit 3);n\x07\x1b]633;C\x07hi\r\n\x1b]633;D;3\x07\x1b]633;P;Cwd=/tmp/a\\x20b\x07\x1b[?2004h\x1b]633;A\x07$ \x1b]633;B\x07';

	test('finds output, exit code and directory, however the stream is cut', () => {
		const summarize = (chunks: string[]) => {
			const parser = new ShellMarkParser();
			let data = '';
			const marks: string[] = [];
			for (const mark of chunks.flatMap(chunk => parser.push(chunk))) {
				if (mark.type === 'data') { data += mark.data; } else { marks.push(mark.type === 'finished' ? `finished ${mark.exitCode}` : mark.type === 'cwd' ? `cwd ${mark.cwd}` : mark.type); }
			}
			return { data, marks };
		};
		const expected = { data: '\x1b[?2004l\rhi\r\n\x1b[?2004h$ ', marks: ['executed', 'finished 3', 'cwd /tmp/a b', 'promptReady'] };
		assert.deepStrictEqual(summarize([session]), expected);
		assert.deepStrictEqual(summarize([...session]), expected);
	});

	test('a finished command without an exit code is reported as such', () => {
		assert.deepStrictEqual(new ShellMarkParser().push('\x1b]633;D\x07'), [{ type: 'finished', exitCode: undefined }]);
	});

	test('renders what a user would see', () => {
		assert.strictEqual(renderTerminalOutput('\x1b[31mred\x1b[0m\r\nplain\r\n'), 'red\nplain');
		assert.strictEqual(renderTerminalOutput('10%\r50%\r100%\r\ndone'), '100%\ndone');
		assert.strictEqual(renderTerminalOutput('downloading\r\x1b[Kok\r\n'), 'ok');
		assert.strictEqual(renderTerminalOutput('a: 1\nb: 1\n\x1b[2Aa: 2\nb: 2\n'), 'a: 2\nb: 2');
		assert.strictEqual(renderTerminalOutput('abc\b\bX'), 'aXc');
		assert.strictEqual(renderTerminalOutput('\x1b]0;title\x07text'), 'text');
	});

	test('keeps the start and the end of huge output in bounded memory', () => {
		const buffer = new HeadTailBuffer(1_000);
		for (let i = 0; i < 100_000; i++) { buffer.push(`line ${i}\n`); }
		const text = buffer.render(4_000);
		assert.ok(text.startsWith('line 0\n') && text.endsWith('line 99999'));
		assert.match(text, /more characters were not kept/);
		assert.ok(text.length < 4_200);
	});

	test('recognizes a command that waits for an answer', () => {
		for (const prompt of ['Ok to proceed? (y)?', 'Overwrite? [y/N]', 'Password:', 'Enter passphrase for key \'/k\':', 'Are you sure you want to continue connecting (yes/no/[fingerprint])?', 'Press any key to continue...']) {
			assert.ok(looksLikeInteractivePrompt(`building\n${prompt} `), prompt);
		}
		for (const output of ['', 'Compiled successfully.', 'Listening on http://localhost:3000']) {
			assert.ok(!looksLikeInteractivePrompt(output), output);
		}
	});

	test('folds a multi-line command for shells that cannot take a paste', () => {
		assert.strictEqual(toSingleLineCommand('echo \'a\'\necho \\b', 'bash'), `eval $'echo \\'a\\'\\necho \\\\b'`);
		assert.strictEqual(toSingleLineCommand('$x = "1"\n$x', 'pwsh'), 'Invoke-Expression "`$x = `"1`"`n`$x"');
		assert.strictEqual(toSingleLineCommand('ls', 'bash'), 'ls');
	});

	test('tells the model how to stop a command that waits for input', () => {
		const params = validateShellParams({ command: 'npm init' });
		assert.match(stringOfShellResult(params, { kind: 'timeout', result: 'package name: (app)?', shellId: 'id' }), /waiting for an answer[\s\S]*kill: true/);
		assert.match(stringOfShellResult(params, { kind: 'done', result: '', shellId: 'id' }), /did not report an exit code/);
	});

	test('accepts notify_on_output as an object', () => {
		assert.deepStrictEqual(parseNotifyOnOutput({ pattern: 'ready', reason: 'up' }), { pattern: 'ready', debounceMs: 1000, reason: 'up' });
	});
});
