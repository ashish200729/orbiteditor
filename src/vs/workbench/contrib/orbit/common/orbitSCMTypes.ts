/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';

/** One changed path in a git working tree, as surfaced to the Changes panel. */
export interface GitFileChange {
	/** Repo-relative path, forward slashes. */
	path: string;
	/** For renames/copies: the original path. */
	origPath?: string;
	/** Index (staged) status char: M A D R C U ? or ' '. */
	index: string;
	/** Worktree (unstaged) status char: M A D U ? or ' '. */
	worktree: string;
	/** True when the file has staged content in the index. */
	staged: boolean;
	/** True when the file has unstaged working-tree changes. */
	unstaged: boolean;
	/** True when the file is untracked. */
	untracked: boolean;
	/** True for merge-conflicted (unmerged) entries. */
	conflicted: boolean;
}

/** Snapshot of a git repository's state for the Changes panel. */
export interface GitRepoStatus {
	/** Absolute repo root path. */
	root: string;
	/** Current branch name, or null when detached. */
	branch: string | null;
	/** Short detached-HEAD commit when branch is null. */
	detachedHead: string | null;
	/** Configured upstream ref (e.g. origin/main), or null. */
	upstream: string | null;
	/** Commits ahead of upstream. */
	ahead: number;
	/** Commits behind upstream. */
	behind: number;
	/** True when at least one remote is configured. */
	hasRemote: boolean;
	/** All changed files (staged, unstaged, untracked, conflicted). */
	files: GitFileChange[];
}

export interface GitDiffOptions {
	/** Repo-relative path (forward slashes). */
	file: string;
	/** Diff the staged (index) version instead of the working tree. */
	staged?: boolean;
	/** True when the file is untracked (diffed against /dev/null). */
	untracked?: boolean;
	/** Context lines. Pass a large value for full-file diffs. */
	contextLines?: number;
	/** Pass -w to ignore whitespace-only changes. */
	ignoreWhitespace?: boolean;
	/** For a rename: the old path, so git reports a rename instead of a new file. */
	origPath?: string;
}

export interface GitCommitOptions {
	amend?: boolean;
}

export interface GitPushOptions {
	/** Push and set upstream (-u) for the current branch. */
	setUpstream?: boolean;
	remote?: string;
	branch?: string;
	force?: boolean;
}

export interface GitFetchOptions {
	remote?: string;
	/** Optional ref to fetch (branch name). When omitted, fetches the default remote heads. */
	ref?: string;
}

export interface GitCheckoutRemoteOptions {
	/** Remote branch name, e.g. orbit/aaaaaaaa (without origin/). */
	remoteBranch: string;
	/** Local branch name to create/update. Defaults to remoteBranch. */
	localBranch?: string;
	/**
	 * When set, create an isolated worktree at this path instead of switching
	 * the current working tree (Cursor-like isolation when local is dirty).
	 */
	createWorktreePath?: string;
}

/** What to attach to a chat message as a diff. */
export type GitContextDiffSpec =
	| { kind: 'uncommitted' }
	/** Everything this branch changes against its base branch, uncommitted work included. */
	| { kind: 'branch' }
	| { kind: 'commit'; hash: string };

export interface GitContextDiff {
	text: string;
	/** Length before the transfer cap. */
	fullLength: number;
	/** The base branch, for `kind: 'branch'`. Null when the repository has none. */
	base: string | null;
}

export interface GitCommitSummary {
	hash: string;
	subject: string;
	author: string;
	/** Relative, e.g. "3 days ago". */
	when: string;
}

export interface GitCompareUrlOptions {
	base: string;
	head: string;
}

export interface GitCommandResult {
	ok: boolean;
	/** Combined stdout; present on success and failure. */
	stdout: string;
	/** Error text when ok is false. */
	error?: string;
}

export type AgentWorktreeCreateResult =
	| { ok: true; path: string; branch: string; baseBranch: string | null; baseCommit: string }
	| { ok: false; error: string };

export interface AgentWorktreeState {
	uncommittedFiles: number;
	/** Commits made since the worktree was created. */
	commits: number;
}

export interface AgentWorktreeApplyResult {
	ok: boolean;
	/** Files changed in the local checkout. Empty with `ok` when it already had everything. */
	files: string[];
	/** Files both sides changed in the same place. Nothing was applied. */
	conflicts: string[];
	error?: string;
}

export interface AgentWorktreeRemoveResult {
	/** False without `error` means the worktree holds work that is not on another branch; retry with `force`. */
	ok: boolean;
	uncommittedFiles: number;
	unmergedCommits: number;
	/** The local checkout already has all of that work (it was applied). */
	alreadyInLocal?: boolean;
	error?: string;
}

export interface IVoidSCMService {
	readonly _serviceBrand: undefined;

	/* ---- read-only summaries (used by commit-message generation) ---- */
	/** Get git diff --stat. */
	gitStat(path: string): Promise<string>
	/** Get sampled diffs for the top-changed files. */
	gitSampledDiffs(path: string): Promise<string>
	/** Get the current git branch. */
	gitBranch(path: string): Promise<string>
	/** Get the last 10 commits excluding merges. Empty before the first commit. */
	gitLog(path: string): Promise<string>

	/* ---- Changes panel: state ---- */
	/** Resolve the repo root that contains `path`, or null when not a repo. */
	getRepoRoot(path: string): Promise<string | null>
	/** Full working-tree status snapshot. */
	getStatus(root: string): Promise<GitRepoStatus>
	/** Unified diff text for one file. */
	getDiff(root: string, options: GitDiffOptions): Promise<string>
	/**
	 * Full content of the "new" side of a file, used to expand collapsed
	 * unmodified regions in the inline diff. `staged` reads the index version;
	 * otherwise the working-tree file.
	 */
	getFileContent(root: string, file: string, staged?: boolean): Promise<string>
	/** Total +added / -removed across all uncommitted tracked changes (vs HEAD). */
	getTotals(root: string): Promise<{ added: number; removed: number }>
	/** Local branch names (current first). */
	getBranches(root: string): Promise<string[]>
	/** Branches known to exist on origin, suitable for a self-hosted runner clone. */
	getRemoteBranches(root: string): Promise<string[]>
	/** Immutable commit currently recorded for origin/<branch>. */
	getRemoteBranchCommit(root: string, branch: string): Promise<string | null>
	getHeadCommit(root: string): Promise<string | null>
	/** Diff text for attaching to a chat message. */
	getContextDiff(root: string, spec: GitContextDiffSpec): Promise<GitContextDiff>
	getRecentCommits(root: string, limit: number): Promise<GitCommitSummary[]>

	/* ---- Changes panel: mutations ---- */
	stage(root: string, files: string[]): Promise<GitCommandResult>
	unstage(root: string, files: string[]): Promise<GitCommandResult>
	stageAll(root: string): Promise<GitCommandResult>
	unstageAll(root: string): Promise<GitCommandResult>
	/** Discard working-tree changes for tracked files and delete untracked ones. */
	discard(root: string, files: string[], untrackedFiles: string[]): Promise<GitCommandResult>
	/** Apply a unified-diff patch. `cached` stages it; `reverse` unstages/discards. */
	applyPatch(root: string, patch: string, opts: { cached?: boolean; reverse?: boolean }): Promise<GitCommandResult>
	commit(root: string, message: string, options?: GitCommitOptions): Promise<GitCommandResult>
	createBranch(root: string, name: string, checkout?: boolean): Promise<GitCommandResult>
	checkoutBranch(root: string, name: string): Promise<GitCommandResult>
	push(root: string, options?: GitPushOptions): Promise<GitCommandResult>
	/** Fetch from a remote (optionally a single ref). */
	fetch(root: string, options?: GitFetchOptions): Promise<GitCommandResult>
	/**
	 * Fetch a remote branch and check it out locally, or create a worktree.
	 * Does not force-overwrite a dirty working tree when createWorktreePath is unset —
	 * callers should check status first.
	 */
	checkoutRemoteBranch(root: string, options: GitCheckoutRemoteOptions): Promise<GitCommandResult>
	/** Open a GitHub compare/PR URL for the pushed branch, or run `gh pr create`. */
	getPullRequestUrl(root: string): Promise<string | null>
	/**
	 * Build a compare URL for base...head without checking out locally.
	 * GitHub: /compare/base...head?expand=1 ; GitLab: /-/compare/base...head
	 */
	getCompareUrl(root: string, options: GitCompareUrlOptions): Promise<string | null>
	/**
	 * HTTPS URL for a named remote (default `origin`), suitable for Orbit Runner clone.
	 * Returns null when missing or not GitHub/GitLab-compatible.
	 * Does **not** convert SSH remotes — use {@link getRemoteUrl} + runner helpers for that check.
	 */
	getRemoteHttpsUrl(root: string, remote?: string): Promise<string | null>
	/**
	 * Raw `git remote get-url` for a named remote (default `origin`).
	 * SSH remotes are returned as-is so callers can reject them for runner v1.
	 */
	getRemoteUrl(root: string, remote?: string): Promise<string | null>

	/* ---- Worktree agents ---- */
	/** Create a worktree on a new `orbit/` branch at HEAD, below `~/.orbit/worktrees`. */
	createAgentWorktree(root: string): Promise<AgentWorktreeCreateResult>
	getAgentWorktreeState(worktreeRoot: string, baseCommit: string): Promise<AgentWorktreeState>
	/** Merge the worktree's commits and uncommitted work into the local checkout as unstaged changes. */
	applyAgentWorktree(root: string, worktreePath: string, baseCommit: string): Promise<AgentWorktreeApplyResult>
	removeAgentWorktree(root: string, worktreePath: string, branch: string, force: boolean): Promise<AgentWorktreeRemoveResult>
}

export const IVoidSCMService = createDecorator<IVoidSCMService>('voidSCMService')
