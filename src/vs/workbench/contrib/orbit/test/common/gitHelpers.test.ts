/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import { execFileSync } from 'child_process';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, existsSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { extractCommitMessage, parseGitNumStat, parseGitStatus } from '../../common/gitHelpers.js';
import { VoidSCMService } from '../../electron-main/orbitSCMMainService.js';

suite('Git', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('reads the commit message while it streams, and without tags', () => {
		assert.strictEqual(extractCommitMessage('<output>Fix lo', false), 'Fix lo');
		assert.strictEqual(extractCommitMessage('<output>Fix login</outp', false), 'Fix login');
		assert.strictEqual(extractCommitMessage('<outp', false), '');
		assert.strictEqual(extractCommitMessage('<output>\nFix login\n\nBody</output>\n<reasoning>why</reasoning>', true), 'Fix login\n\nBody');
		assert.strictEqual(extractCommitMessage('<think>hm</think>"Fix login"', true), 'Fix login');
		assert.strictEqual(extractCommitMessage('Fix login', false), '');
	});

	test('parses renames and unusual names', () => {
		assert.deepStrictEqual(parseGitNumStat('1\t2\ta.ts\0-\t-\tb.png\x003\t0\t\0old name\0new\tname\0'), [
			{ file: 'a.ts', added: 1, removed: 2 }, { file: 'b.png', added: 0, removed: 0 }, { file: 'new\tname', added: 3, removed: 0 },
		]);
		const status = parseGitStatus('/r', '# branch.oid (initial)\0# branch.head main\0# branch.ab +2 -1\x002 R. N... 100644 100644 100644 a b R100 new "x".ts\0old.ts\0? un tracked\0');
		assert.deepStrictEqual([status.branch, status.detachedHead, status.ahead, status.behind], ['main', null, 2, 1]);
		assert.deepStrictEqual(status.files.map(file => [file.path, file.origPath, file.staged, file.untracked]), [['new "x".ts', 'old.ts', true, false], ['un tracked', undefined, false, true]]);
	});

	suite('real repository', () => {
		const service = new VoidSCMService();
		let root: string;
		const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], { cwd: root, encoding: 'utf8' });
		const write = (file: string, text: string) => writeFileSync(join(root, file), text);

		setup(() => {
			root = mkdtempSync(join(tmpdir(), 'orbit-git-'));
			git('init', '-q', '-b', 'main');
		});
		teardown(() => rmSync(root, { recursive: true, force: true }));

		test('works before the first commit', async () => {
			mkdirSync(join(root, 'dir'));
			write('dir/a.ts', 'one\n');
			assert.strictEqual(await service.gitLog(root), '');
			assert.match(await service.gitStat(root), /dir\/a\.ts \(new file\)/);
			assert.match(await service.gitSampledDiffs(root), /\+one/);
			assert.deepStrictEqual((await service.getStatus(root)).files.map(file => file.path), ['dir/a.ts']);
			assert.ok((await service.stageAll(root)).ok);
			assert.deepStrictEqual(await service.getTotals(root), { added: 1, removed: 0 });
			assert.deepStrictEqual(await service.unstage(root, ['dir/a.ts']), { ok: true, stdout: '' });
			assert.ok((await service.getStatus(root)).files[0].untracked);
		});

		test('describes only the staged changes when there are some', async () => {
			write('a.ts', 'a\n'); write('b.ts', 'b\n');
			git('add', '-A'); git('commit', '-qm', 'feat: start');
			write('a.ts', 'a2\n'); write('b.ts', 'b2\n'); write('c.ts', 'c\n');
			assert.match(await service.gitSampledDiffs(root), /\+a2[\s\S]*\+b2[\s\S]*\+c/);
			git('add', 'a.ts');
			const diff = await service.gitSampledDiffs(root);
			assert.ok(diff.includes('+a2') && !diff.includes('+b2') && !diff.includes('c.ts'));
			assert.match(await service.gitLog(root), /feat: start/);
		});

		test('handles renames, a detached HEAD and names that look like patterns', async () => {
			write('old.ts', 'line 1\nline 2\nline 3\nline 4\n'); write('*', 'star\n'); write('keep.ts', 'keep\n');
			git('add', '-A'); git('commit', '-qm', 'one');
			git('checkout', '-q', '--detach');
			git('mv', 'old.ts', 'new.ts');
			write('new.ts', 'line 1\nline 2\nline 3\nline 4\nline 5\n');
			git('add', 'new.ts');
			const status = await service.getStatus(root);
			assert.strictEqual(status.branch, null);
			assert.strictEqual(status.detachedHead?.length, 7);
			assert.strictEqual(status.files[0].origPath, 'old.ts');
			assert.match(await service.gitSampledDiffs(root), /==== new\.ts ====\n[\s\S]*line 5/);

			write('*', 'changed\n'); write('keep.ts', 'changed\n');
			assert.ok((await service.discard(root, ['*'], [])).ok);
			assert.ok((await service.getStatus(root)).files.some(file => file.path === 'keep.ts'), 'discarding "*" must not touch other files');
			write('untracked.ts', 'x'); write('[a].ts', 'x');
			assert.ok((await service.discard(root, [], ['[a].ts'])).ok);
			assert.ok(existsSync(join(root, 'untracked.ts')) && !existsSync(join(root, '[a].ts')));
		});
	});
});
