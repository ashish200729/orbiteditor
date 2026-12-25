/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import { execFileSync } from 'child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { applyAgentWorktree, createAgentWorktree, getAgentWorktreeState, removeAgentWorktree } from '../../electron-main/agentWorktreeGit.js';
import { parseAgentWorkspaceState } from '../../common/agentWorkspaceHelpers.js';
import { VoidSCMService } from '../../electron-main/orbitSCMMainService.js';

suite('agentWorktreeGit', function () {
	this.timeout(20_000);
	ensureNoDisposablesAreLeakedInTestSuite();

	let base: string, repo: string, home: string;
	const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8' }).trim();
	const read = (root: string, file: string) => readFileSync(join(root, file), 'utf8');
	const status = (root: string) => git(root, 'status', '--porcelain', '--untracked-files=all').split('\n').filter(Boolean).map(l => l.trim()).sort();

	setup(() => {
		base = mkdtempSync(join(tmpdir(), 'orbit-wt-test-'));
		repo = join(base, 'my repo');
		home = join(base, 'home');
		mkdirSync(join(repo, 'src'), { recursive: true });
		writeFileSync(join(repo, 'src/a.ts'), Array.from({ length: 20 }, (_, i) => `line ${i + 1}`).join('\n') + '\n');
		writeFileSync(join(repo, 'gone.txt'), 'bye\n');
		git(repo, 'init', '-q', '-b', 'main');
		git(repo, 'add', '-A');
		git(repo, 'commit', '-qm', 'init');
	});
	teardown(() => rmSync(base, { recursive: true, force: true }));

	const create = async () => {
		const r = await createAgentWorktree(repo, home);
		assert.ok(r.ok, JSON.stringify(r));
		return r;
	};

	test('creates an isolated checkout of the current branch on its own orbit/ branch', async () => {
		writeFileSync(join(repo, 'src/a.ts'), 'local edit\n');
		const w = await create();
		assert.strictEqual(w.baseBranch, 'main');
		assert.strictEqual(git(w.path, 'branch', '--show-current'), w.branch);
		assert.ok(read(w.path, 'src/a.ts').startsWith('line 1\n'), 'uncommitted local edits stay local');
		assert.strictEqual(git(repo, 'branch', '--show-current'), 'main');
	});

	test('explains why a repository without commits cannot have a worktree', async () => {
		const empty = join(base, 'empty');
		mkdirSync(empty);
		git(empty, 'init', '-q');
		const r = await createAgentWorktree(empty, home);
		assert.ok(!r.ok && /no commits yet/.test(r.error));
	});

	test('apply brings commits, edits, new, deleted and non-UTF-8 files into local, keeping local edits', async () => {
		const w = await create();
		const edit = (root: string, n: number, text: string) => {
			const l = read(root, 'src/a.ts').split('\n'); l[n - 1] = text; writeFileSync(join(root, 'src/a.ts'), l.join('\n'));
		};
		edit(repo, 2, 'local change');
		edit(w.path, 18, 'committed by agent');
		git(w.path, 'commit', '-qam', 'agent');
		edit(w.path, 10, 'uncommitted by agent');
		mkdirSync(join(w.path, 'new dir'));
		writeFileSync(join(w.path, 'new dir/ünï.txt'), 'new\n');
		const latin1 = Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a]);
		writeFileSync(join(w.path, 'latin1.txt'), latin1);
		writeFileSync(join(w.path, 'img.bin'), Buffer.from([0, 1, 2, 255, 0]));
		rmSync(join(w.path, 'gone.txt'));
		assert.deepStrictEqual(await getAgentWorktreeState(w.path, w.baseCommit), { uncommittedFiles: 5, commits: 1 });

		const r = await applyAgentWorktree(repo, w.path, w.baseCommit, home);
		assert.deepStrictEqual({ ok: r.ok, error: r.error, files: [...r.files].sort() }, { ok: true, error: undefined, files: ['gone.txt', 'img.bin', 'latin1.txt', 'new dir/ünï.txt', 'src/a.ts'] });
		const a = read(repo, 'src/a.ts').split('\n');
		assert.deepStrictEqual([a[1], a[9], a[17]], ['local change', 'uncommitted by agent', 'committed by agent']);
		assert.deepStrictEqual(readFileSync(join(repo, 'latin1.txt')), latin1);
		assert.ok(!existsSync(join(repo, 'gone.txt')));
		assert.strictEqual(git(repo, 'diff', '--cached', '--name-only'), '', 'nothing is staged for the user');

		assert.deepStrictEqual(await applyAgentWorktree(repo, w.path, w.baseCommit, home), { ok: true, files: [], conflicts: [] });
		writeFileSync(join(w.path, 'later.txt'), 'x\n');
		assert.deepStrictEqual((await applyAgentWorktree(repo, w.path, w.baseCommit, home)).files, ['later.txt'], 'a second apply adds only what is new');
	});

	test('apply changes nothing when both sides edited the same line', async () => {
		const w = await create();
		writeFileSync(join(repo, 'src/a.ts'), read(repo, 'src/a.ts').replace('line 5', 'mine'));
		writeFileSync(join(w.path, 'src/a.ts'), read(w.path, 'src/a.ts').replace('line 5', 'theirs'));
		writeFileSync(join(w.path, 'other.txt'), 'x\n');
		const r = await applyAgentWorktree(repo, w.path, w.baseCommit, home);
		assert.deepStrictEqual({ ok: r.ok, conflicts: r.conflicts }, { ok: false, conflicts: ['src/a.ts'] });
		assert.deepStrictEqual(status(repo), ['M src/a.ts']);
	});

	test('discard refuses to lose uncommitted or unmerged work until forced', async () => {
		const w = await create();
		writeFileSync(join(w.path, 'draft.txt'), 'x\n');
		let r = await removeAgentWorktree(repo, w.path, w.branch, false, home);
		assert.deepStrictEqual(r, { ok: false, uncommittedFiles: 1, unmergedCommits: 0, alreadyInLocal: false });
		git(w.path, 'add', '-A');
		git(w.path, 'commit', '-qm', 'agent');
		r = await removeAgentWorktree(repo, w.path, w.branch, false, home);
		assert.deepStrictEqual(r, { ok: false, uncommittedFiles: 0, unmergedCommits: 1, alreadyInLocal: false });
		assert.ok(existsSync(join(w.path, 'draft.txt')));

		await applyAgentWorktree(repo, w.path, w.baseCommit, home);
		assert.strictEqual((await removeAgentWorktree(repo, w.path, w.branch, false, home)).alreadyInLocal, true);

		assert.ok((await removeAgentWorktree(repo, w.path, w.branch, true, home)).ok);
		assert.ok(!existsSync(w.path));
		assert.strictEqual(git(repo, 'branch', '--list', 'orbit/*'), '');
	});

	test('discard cleans up without asking when there is nothing to lose, or the folder is already gone', async () => {
		const clean = await create();
		assert.ok((await removeAgentWorktree(repo, clean.path, clean.branch, false, home)).ok);
		const deleted = await create();
		rmSync(deleted.path, { recursive: true, force: true });
		assert.ok((await removeAgentWorktree(repo, deleted.path, deleted.branch, false, home)).ok);
		assert.strictEqual(git(repo, 'worktree', 'list').split('\n').length, 1);
		assert.strictEqual(git(repo, 'branch', '--list', 'orbit/*'), '');
	});

	test('never removes a worktree or folder that Orbit did not create', async () => {
		const own = join(base, 'users-own');
		git(repo, 'worktree', 'add', '-q', '-b', 'feature', own);
		const r = await removeAgentWorktree(repo, own, 'feature', true, home);
		assert.ok(!r.ok && r.error);
		assert.ok(existsSync(own));
	});

	test('status lists each file of a new folder, and a rename diffs as a rename', async () => {
		const scm = new VoidSCMService();
		mkdirSync(join(repo, 'feature'));
		writeFileSync(join(repo, 'feature/one.ts'), '1\n');
		writeFileSync(join(repo, 'feature/two.ts'), '2\n');
		assert.deepStrictEqual((await scm.getStatus(repo)).files.map(f => f.path), ['feature/one.ts', 'feature/two.ts']);
		assert.deepStrictEqual(await scm.getTotals(repo), { added: 2, removed: 0 }, 'new files count too');
		git(repo, 'mv', 'src/a.ts', 'src/b.ts');
		const renamed = (await scm.getStatus(repo)).files.find(f => f.path === 'src/b.ts')!;
		const diff = await scm.getDiff(repo, { file: renamed.path, origPath: renamed.origPath, staged: true });
		assert.ok(/^rename from src\/a\.ts$/m.test(diff) && !/^\+line 1$/m.test(diff), diff);
	});

	test('worktree metadata survives a reload and malformed metadata is dropped', () => {
		const ws = (worktree: unknown) => ({ id: 'w', name: 'p', folders: [{ uri: 'file:///w', name: 'p' }], environment: 'local', createdAt: '', lastUsedAt: '', worktree });
		const info = { parentWorkspaceId: 'p', repoRoot: '/r', path: '/w', branch: 'orbit/x', baseBranch: 'main', baseCommit: 'abc' };
		const parse = (worktree: unknown) => parseAgentWorkspaceState(JSON.stringify({ activeWorkspaceId: 'w', recents: [], workspaces: { w: ws(worktree) } })).workspaces['w'].worktree;
		assert.deepStrictEqual(parse(info), info);
		assert.strictEqual(parse({ ...info, path: 3 }), undefined);
	});
});
