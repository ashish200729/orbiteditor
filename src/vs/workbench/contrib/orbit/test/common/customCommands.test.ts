/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import { getBuiltinCommand } from '../../common/slashCommands/builtinCommands.js';
import { commandNameOfFile, getSlashCommandTemplate, listCustomCommands, parseCommandFile, setCustomCommands } from '../../common/slashCommands/customCommands.js';
import { parseSlashTokenNames } from '../../common/slashCommands/slashTokens.js';

const command = (file: string, content: string, source: 'user' | 'project' = 'project') => parseCommandFile(file, content, { source, filePath: `/${source}/${file}` })!;

suite('CustomCommands', () => {
	teardown(() => setCustomCommands([]));

	test('turns a file name into a token that chat recognizes', () => {
		for (const [file, name] of [['Code Review.md', 'code-review'], ['a_b.MD', 'a_b'], ['--x--.md', 'x'], ['v1.2.md', 'v1-2']]) {
			assert.strictEqual(commandNameOfFile(file), name);
			assert.deepStrictEqual(parseSlashTokenNames(`/${name} now`), [name]);
		}
		assert.strictEqual(commandNameOfFile('中文.md'), undefined);
	});

	test('takes the description from frontmatter, or else from the first line', () => {
		assert.strictEqual(command('a.md', '---\ndescription: Ship it\n---\nDo things').description, 'Ship it');
		assert.strictEqual(command('a.md', '\r\n# Review the diff\r\n\r\nSteps').description, 'Review the diff');
		assert.strictEqual(command('a.md', '---\ndescription: Ship it\n---\nDo things').template, 'Do things');
	});

	test('skips a file without a prompt', () => {
		assert.strictEqual(parseCommandFile('a.md', '---\ndescription: x\n---\n', { source: 'user', filePath: '' }), undefined);
	});

	test('a project command wins over a user command, and both win over a built-in one', () => {
		const builtin = getBuiltinCommand('fix')!.template;
		assert.strictEqual(getSlashCommandTemplate('fix'), builtin);
		setCustomCommands([command('fix.md', 'user fix', 'user'), command('fix.md', 'project fix')]);
		assert.strictEqual(getSlashCommandTemplate('fix'), 'project fix');
		assert.strictEqual(listCustomCommands().length, 1);
		setCustomCommands([]);
		assert.strictEqual(getSlashCommandTemplate('fix'), builtin);
	});
});
