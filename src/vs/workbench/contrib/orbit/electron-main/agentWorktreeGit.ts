/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import { execFile } from 'child_process';
import { createHash, randomBytes } from 'crypto';
import { copyFile, mkdir, mkdtemp, realpath, rm, stat, utimes } from 'fs/promises';
import { homedir, tmpdir } from 'os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'path';
import type { AgentWorktreeApplyResult, AgentWorktreeCreateResult, AgentWorktreeRemoveResult, AgentWorktreeState } from '../common/orbitSCMTypes.js';

const TIMEOUT_MS = 180_000;
const MAX_BUFFER = 256 * 1024 * 1024;

type GitResult = { code: number; stdout: string; stderr: string };

/** `bytes` keeps patches byte-exact: files are not always UTF-8. */
type GitOptions = { input?: string; env?: Record<string, string>; bytes?: boolean };

const git = (cwd: string, args: string[], opts: GitOptions = {}): Promise<GitResult> =>
	new Promise(resolvePromise => {
		const child = execFile(
			'git',
			['-c', 'core.quotePath=false', ...args],
			{ cwd, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', ...opts.env }, maxBuffer: MAX_BUFFER, timeout: TIMEOUT_MS, encoding: opts.bytes ? 'latin1' : 'utf8' },
			(err, stdout, stderr) => {
				const code = err ? (typeof err.code === 'number' ? err.code : 1) : 0;
				resolvePromise({ code, stdout, stderr: err?.killed ? `git ${args[0]} timed out` : (stderr || err?.message || '') });
			},
		);
		child.stdin?.on('error', () => { /* git exited before reading all input; its exit code reports that */ });
		child.stdin?.end(opts.input ?? '', opts.bytes ? 'latin1' : 'utf8');
	});

/** Run git and return trimmed stdout, or throw git's own message. */
const gitOrThrow = async (cwd: string, args: string[], opts?: GitOptions): Promise<string> => {
	const r = await git(cwd, args, opts);
	if (r.code !== 0) {
		throw new Error((r.stderr || r.stdout || `git ${args[0]} failed`).trim());
	}
	return r.stdout.trim();
};

const lines = (s: string): string[] => s.split('\n').map(l => l.trim()).filter(Boolean);

/** Every worktree Orbit creates lives below this folder, and nothing outside it is ever removed. */
export const defaultWorktreesHome = (): string => join(homedir(), '.orbit', 'worktrees');

const isInside = (parent: string, child: string): boolean => {
	const rel = relative(parent, child);
	return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
};

const realpathOrSelf = (p: string): Promise<string> => realpath(p).catch(() => resolve(p));

const listWorktreePaths = async (root: string): Promise<string[]> =>
	Promise.all(lines(await gitOrThrow(root, ['worktree', 'list', '--porcelain']))
		.filter(line => line.startsWith('worktree '))
		.map(line => realpathOrSelf(line.slice('worktree '.length))));

/** Throws unless `path` is a worktree of `root` that Orbit created. */
const assertOrbitWorktree = async (root: string, path: string, home: string): Promise<string> => {
	const actual = await realpathOrSelf(path);
	if (!isInside(await realpathOrSelf(home), actual) || !(await listWorktreePaths(root)).includes(actual)) {
		throw new Error('This folder is not a worktree that Orbit created for this repository.');
	}
	return actual;
};

export const createAgentWorktree = async (root: string, home = defaultWorktreesHome()): Promise<AgentWorktreeCreateResult> => {
	try {
		const baseCommit = await gitOrThrow(root, ['rev-parse', '--verify', 'HEAD^{commit}']).catch(() => {
			throw new Error('This repository has no commits yet. Make a first commit, then create a worktree.');
		});
		const baseBranch = (await git(root, ['branch', '--show-current'])).stdout.trim() || null;
		const repoDir = `${basename(root)}-${createHash('sha256').update(await realpathOrSelf(root)).digest('hex').slice(0, 8)}`;
		const slug = `agent-${randomBytes(3).toString('hex')}`;
		const branch = `orbit/${slug}`;
		const path = join(home, repoDir, slug);
		await mkdir(dirname(path), { recursive: true });
		await gitOrThrow(root, ['worktree', 'add', '-b', branch, path, baseCommit]);
		return { ok: true, path: await realpathOrSelf(path), branch, baseBranch, baseCommit };
	} catch (err) {
		return { ok: false, error: (err as Error).message };
	}
};

export const getAgentWorktreeState = async (worktree: string, baseCommit: string): Promise<AgentWorktreeState> => {
	const [status, ahead] = await Promise.all([
		gitOrThrow(worktree, ['status', '--porcelain', '--untracked-files=all']),
		git(worktree, ['rev-list', '--count', `${baseCommit}..HEAD`]),
	]);
	return { uncommittedFiles: lines(status).length, commits: ahead.code === 0 ? Number(ahead.stdout.trim()) || 0 : 0 };
};

/**
 * Write the full working tree (staged, unstaged and untracked files) as a commit object without touching
 * the user's index, branch or files: the work happens in a throwaway copy of the index.
 */
type Snapshot = { tree: string; commit: string };

const snapshot = async (cwd: string): Promise<Snapshot> => {
	if (lines(await gitOrThrow(cwd, ['ls-files', '--unmerged'])).length > 0) {
		throw new Error(`${basename(cwd)} has unresolved merge conflicts. Resolve them first.`);
	}
	const dir = await mkdtemp(join(tmpdir(), 'orbit-worktree-'));
	try {
		const env = { GIT_INDEX_FILE: join(dir, 'index') };
		const realIndex = resolve(cwd, await gitOrThrow(cwd, ['rev-parse', '--git-path', 'index']));
		try {
			await copyFile(realIndex, env.GIT_INDEX_FILE);
			// Git trusts a cached file state only if it is older than the index file. A fresh timestamp on the
			// copy would hide edits made right after the index was written.
			const { atime, mtime } = await stat(realIndex);
			await utimes(env.GIT_INDEX_FILE, atime, mtime);
		} catch {
			await gitOrThrow(cwd, ['read-tree', 'HEAD'], { env });
		}
		await gitOrThrow(cwd, ['add', '-A'], { env });
		const tree = await gitOrThrow(cwd, ['write-tree'], { env });
		const commit = await gitOrThrow(cwd, ['-c', 'user.name=Orbit', '-c', 'user.email=orbit@localhost', '-c', 'commit.gpgSign=false', 'commit-tree', tree, '-p', 'HEAD', '-m', 'Orbit snapshot']);
		return { tree, commit };
	} finally {
		await rm(dir, { recursive: true, force: true }).catch(() => { /* temp dir */ });
	}
};

/** Three-way merge of two snapshots. No tree and no conflicts means this git cannot merge trees. */
const mergeIntoLocal = async (root: string, local: Snapshot, theirs: Snapshot): Promise<{ tree?: string; conflicts: string[] }> => {
	const merge = await git(root, ['merge-tree', '--write-tree', '--name-only', '--no-messages', local.commit, theirs.commit]);
	const [tree, ...conflicts] = lines(merge.stdout);
	return merge.code === 0 ? { tree, conflicts: [] } : { conflicts: merge.code === 1 ? [...new Set(conflicts)] : [] };
};

/**
 * Bring everything the worktree has (commits and uncommitted work) into the local checkout as plain,
 * unstaged changes. It is a three-way merge of both working trees, so local edits survive and applying
 * again after more agent work only adds what is new. On conflict nothing is changed.
 */
export const applyAgentWorktree = async (root: string, path: string, baseCommit: string, home = defaultWorktreesHome()): Promise<AgentWorktreeApplyResult> => {
	try {
		const worktree = await assertOrbitWorktree(root, path, home);
		const local = await snapshot(root);
		const theirs = await snapshot(worktree);

		const merge = await mergeIntoLocal(root, local, theirs);
		if (merge.conflicts.length > 0) {
			return { ok: false, files: [], conflicts: merge.conflicts };
		}
		// git before 2.38 cannot merge trees. A plain patch still works when both sides touched different code.
		const range = merge.tree ? [local.tree, merge.tree] : [baseCommit, theirs.tree];
		const files = (await gitOrThrow(root, ['diff', '--name-only', '--no-renames', '-z', ...range])).split('\0').filter(Boolean);
		if (files.length === 0) {
			return { ok: true, files: [], conflicts: [] };
		}
		const patch = await git(root, ['diff', '--binary', '--full-index', '--no-renames', '--no-ext-diff', '--no-textconv', '--no-color', ...range], { bytes: true });
		if (patch.code !== 0) {
			throw new Error(patch.stderr);
		}
		await gitOrThrow(root, ['apply', '--whitespace=nowarn', '-'], { input: patch.stdout, bytes: true });
		return { ok: true, files, conflicts: [] };
	} catch (err) {
		return { ok: false, files: [], conflicts: [], error: (err as Error).message };
	}
};

/**
 * Remove a worktree and its branch. Without `force` this refuses while the worktree holds work that exists
 * nowhere else, and says how much, so the caller can ask.
 */
export const removeAgentWorktree = async (root: string, path: string, branch: string, force: boolean, home = defaultWorktreesHome()): Promise<AgentWorktreeRemoveResult> => {
	try {
		const worktree = await realpathOrSelf(path);
		if (!isInside(await realpathOrSelf(home), worktree)) {
			throw new Error('This folder is not a worktree that Orbit created.');
		}
		const onDisk = (await git(worktree, ['rev-parse', '--git-dir']).catch(() => undefined))?.code === 0;
		if (onDisk) {
			await assertOrbitWorktree(root, worktree, home);
		}
		const uncommittedFiles = onDisk ? lines(await gitOrThrow(worktree, ['status', '--porcelain', '--untracked-files=all'])).length : 0;
		// Commits reachable from this branch and from no other branch or remote.
		const only = await git(root, ['rev-list', '--count', `refs/heads/${branch}`, '--not', `--exclude=${branch}`, '--branches', '--remotes']);
		const unmergedCommits = only.code === 0 ? Number(only.stdout.trim()) || 0 : 0;
		if (!force && (uncommittedFiles > 0 || unmergedCommits > 0)) {
			let alreadyInLocal = false;
			if (onDisk) {
				try {
					const local = await snapshot(root);
					alreadyInLocal = (await mergeIntoLocal(root, local, await snapshot(worktree))).tree === local.tree;
				} catch { /* unknown: treat as not applied */ }
			}
			return { ok: false, uncommittedFiles, unmergedCommits, alreadyInLocal };
		}
		if (onDisk) {
			await gitOrThrow(root, ['worktree', 'remove', '--force', worktree]);
		}
		await git(root, ['worktree', 'prune']);
		// The worktree may have switched branches; only the branch Orbit created is Orbit's to delete.
		if (branch.startsWith('orbit/') && only.code === 0) {
			await gitOrThrow(root, ['branch', '-D', '--', branch]);
		}
		return { ok: true, uncommittedFiles, unmergedCommits };
	} catch (err) {
		return { ok: false, uncommittedFiles: 0, unmergedCommits: 0, error: (err as Error).message };
	}
};
