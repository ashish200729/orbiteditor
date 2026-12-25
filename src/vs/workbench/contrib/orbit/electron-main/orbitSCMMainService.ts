/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import { promisify } from 'util'
import { execFile as _execFile } from 'child_process'
import { readFile, realpath, stat } from 'fs/promises'
import { basename, dirname, resolve, relative, isAbsolute, sep } from 'path'
import { Event } from '../../../../base/common/event.js'
import { IServerChannel } from '../../../../base/parts/ipc/common/ipc.js'
import { IWindowsMainService } from '../../../../platform/windows/electron-main/windows.js'
import { IWorkspacesManagementMainService } from '../../../../platform/workspaces/electron-main/workspacesManagementMainService.js'
import { isSingleFolderWorkspaceIdentifier, isWorkspaceIdentifier } from '../../../../platform/workspace/common/workspace.js'
import { Schemas } from '../../../../base/common/network.js'
import { IApplicationStorageMainService } from '../../../../platform/storage/electron-main/storageMainService.js'
import { StorageScope } from '../../../../platform/storage/common/storage.js'
import { URI } from '../../../../base/common/uri.js'
import { AGENT_PROJECT_WORKSPACES_STORAGE_KEY } from '../common/storageKeys.js'
import { getAuthorizedAgentFolders, parseAgentWorkspaceState } from '../common/agentWorkspaceHelpers.js'
import { applyAgentWorktree, createAgentWorktree, getAgentWorktreeState, removeAgentWorktree } from './agentWorktreeGit.js'

/**
 * Resolve `file` (arriving raw over IPC) against `root` and verify it stays inside `root`.
 * Prevents path traversal (`../../etc/passwd`) turning the diff panel into an arbitrary file-read
 * primitive. Returns the absolute path; throws if it escapes the repository root.
 */
function resolveInsideRoot(root: string, file: string): string {
	const abs = resolve(root, file)
	const rel = relative(root, abs)
	if (rel === '' || rel.startsWith('..' + sep) || rel === '..' || isAbsolute(rel)) {
		throw new Error(`Refusing to access path outside repository: ${file}`)
	}
	return abs
}
import {
	GitCommandResult,
	GitCommitOptions,
	GitCompareUrlOptions,
	GitCheckoutRemoteOptions,
	GitCommitSummary,
	GitContextDiff,
	GitContextDiffSpec,
	GitDiffOptions,
	GitFetchOptions,
	GitPushOptions,
	GitRepoStatus,
	IVoidSCMService,
} from '../common/orbitSCMTypes.js'
import { GitNumStat, parseGitNumStat, parseGitStatus } from '../common/gitHelpers.js'

const execFile = promisify(_execFile)

//8000 and 10 were chosen after some experimentation on small-to-moderately sized changes
const MAX_DIFF_LENGTH = 8000
const MAX_DIFF_FILES = 10
/** Largest diff handed to the renderer for a chat attachment. The attachment itself is capped lower. */
const MAX_CONTEXT_DIFF = 400_000
const MAX_STAT_LENGTH = 8000
const MAX_LISTED_FILES = 100
/** The tree without files. Stands in for HEAD before the first commit. */
const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904'
const MAX_BUFFER = 64 * 1024 * 1024 // 64MB — full-context diffs of large files
// Bounds every git invocation so a hung credential/GPG/hook prompt or a stalled
// network push can't wedge the renderer's commit/push button forever.
const GIT_TIMEOUT_MS = 120_000

interface RunResult { code: number; stdout: string; stderr: string }

/**
 * Run `git` with argument arrays (never string-interpolated) so paths with
 * spaces/quotes/globs are always safe. `core.quotePath=false` keeps unicode
 * paths readable and parseable. Non-zero exit is returned, not thrown, so
 * callers can distinguish "diff found changes" (exit 1) from a real failure.
 */
const runGit = async (root: string, args: string[], input?: string): Promise<RunResult> => {
	// --literal-pathspecs: a file may be called `*` or `:(top)`, and must not select other files.
	const fullArgs = ['--literal-pathspecs', '-c', 'core.quotePath=false', ...args]
	// GIT_TERMINAL_PROMPT=0 makes a missing-credential push/fetch fail fast
	// instead of hanging on an interactive prompt nothing can answer; the
	// timeout is a backstop for stalled networks, GPG, or pre-commit hooks.
	// GIT_OPTIONAL_LOCKS=0: read-only commands (status, diff, ...) must not opportunistically
	// rewrite the index. Besides racing the user's own git commands, those writes (and the
	// index.lock churn) are file-system events that would re-trigger the Changes panel's refresh.
	const env = { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' }
	try {
		if (input !== undefined) {
			// promisified execFile doesn't stream stdin; use the callback form.
			return await new Promise<RunResult>((resolve) => {
				const child = _execFile('git', fullArgs, { cwd: root, env, maxBuffer: MAX_BUFFER, timeout: GIT_TIMEOUT_MS }, (err, stdout, stderr) => {
					resolve({ code: err ? (typeof (err as any).code === 'number' ? (err as any).code : 1) : 0, stdout: stdout ?? '', stderr: stderr ?? '' })
				})
				child.stdin?.end(input)
			})
		}
		const { stdout, stderr } = await execFile('git', fullArgs, { cwd: root, env, maxBuffer: MAX_BUFFER, timeout: GIT_TIMEOUT_MS })
		return { code: 0, stdout: stdout ?? '', stderr: stderr ?? '' }
	} catch (err: any) {
		const timedOut = err?.killed && err?.signal
		return {
			code: typeof err?.code === 'number' ? err.code : 1,
			stdout: err?.stdout ?? '',
			stderr: timedOut ? `git command timed out after ${GIT_TIMEOUT_MS / 1000}s` : (err?.stderr ?? String(err?.message ?? err)),
		}
	}
}

/** Wrap a mutation run into the panel's uniform result shape. */
const toResult = (r: RunResult): GitCommandResult =>
	r.code === 0
		? { ok: true, stdout: r.stdout }
		: { ok: false, stdout: r.stdout, error: (r.stderr || r.stdout || 'git command failed').trim() }

const hasStagedChanges = async (root: string): Promise<boolean> => {
	const r = await runGit(root, ['diff', '--staged', '--name-only'])
	return r.stdout.trim().length > 0
}

const hasCommits = async (root: string): Promise<boolean> => (await runGit(root, ['rev-parse', '--verify', '-q', 'HEAD'])).code === 0

const getNumStat = async (root: string, useStagedChanges: boolean): Promise<GitNumStat[]> =>
	parseGitNumStat((await runGit(root, ['diff', '--numstat', '-z', ...(useStagedChanges ? ['--staged'] : [])])).stdout)

const getUntrackedFiles = async (root: string): Promise<string[]> =>
	(await runGit(root, ['ls-files', '--others', '--exclude-standard', '-z'])).stdout.split('\0').filter(Boolean)

// `file` may be attacker-controlled (a filename inside a cloned repo the user
// opens) — it MUST reach git as its own argv element, never interpolated into
// a shell string, or a name like `$(touch pwned).txt` executes arbitrary code.
const getSampledDiff = async (file: string, root: string, useStagedChanges: boolean): Promise<string> => {
	const args = ['diff', '--unified=0', '--no-color']
	if (useStagedChanges) { args.push('--staged') }
	args.push('--', file)
	const r = await runGit(root, args)
	return r.stdout.slice(0, MAX_DIFF_LENGTH)
}

/** Reject branch names git would otherwise parse as an option (e.g. `-D`, `--orphan`). */
const isSafeRefName = (name: string): boolean => /^[^\s\-~^:?*\\[\]][^\s~^:?*\\[\]]*$/.test(name)

/** Reject remote names that git would parse as options (e.g. `--upload-pack=…`). */
const isSafeRemoteName = (name: string): boolean => /^[^\s\-~^:?*\\[\]][^\s~^:?*\\[\]]*$/.test(name)

export class VoidSCMService implements IVoidSCMService {
	readonly _serviceBrand: undefined

	/* ---------------- existing read-only summaries ---------------- */

	// Both describe what a commit would contain: the staged changes, or everything when nothing is staged.
	async gitStat(path: string): Promise<string> {
		const useStagedChanges = await hasStagedChanges(path)
		const r = await runGit(path, ['diff', '--stat', ...(useStagedChanges ? ['--staged'] : [])])
		if (r.code !== 0) { throw new Error((r.stderr || 'git diff --stat failed').trim()) }
		const untracked = useStagedChanges ? [] : await getUntrackedFiles(path)
		const newFiles = untracked.slice(0, MAX_LISTED_FILES).map(file => ` ${file} (new file)`)
		if (untracked.length > newFiles.length) { newFiles.push(` ... and ${untracked.length - newFiles.length} more new files`) }
		return [r.stdout.trimEnd().slice(0, MAX_STAT_LENGTH), ...newFiles].filter(Boolean).join('\n')
	}

	async gitSampledDiffs(path: string): Promise<string> {
		const useStagedChanges = await hasStagedChanges(path)
		const numStatList = await getNumStat(path, useStagedChanges)
		const topFiles = numStatList
			.sort((a, b) => (b.added + b.removed) - (a.added + a.removed))
			.slice(0, MAX_DIFF_FILES)
		const diffs = await Promise.all(topFiles.map(async ({ file }) => ({ file, diff: await getSampledDiff(file, path, useStagedChanges) })))
		if (!useStagedChanges && diffs.length < MAX_DIFF_FILES) {
			const newFiles = (await getUntrackedFiles(path)).slice(0, MAX_DIFF_FILES - diffs.length)
			diffs.push(...await Promise.all(newFiles.map(async file => ({ file, diff: (await this.getDiff(path, { file, untracked: true })).slice(0, MAX_DIFF_LENGTH) }))))
		}
		return diffs.map(({ file, diff }) => `==== ${file} ====\n${diff}`).join('\n\n')
	}

	async gitBranch(path: string): Promise<string> {
		const r = await runGit(path, ['branch', '--show-current'])
		if (r.code !== 0) { throw new Error((r.stderr || 'git branch failed').trim()) }
		return r.stdout.trim()
	}

	async gitLog(path: string): Promise<string> {
		if (!(await hasCommits(path))) { return '' }
		const r = await runGit(path, ['log', '--pretty=format:%h|%s|%ad', '--date=short', '--no-merges', '-n', '10'])
		if (r.code !== 0) { throw new Error((r.stderr || 'git log failed').trim()) }
		return r.stdout.trim()
	}

	/* ---------------- Changes panel: state ---------------- */

	async getRepoRoot(path: string): Promise<string | null> {
		const r = await runGit(path, ['rev-parse', '--show-toplevel'])
		if (r.code !== 0) { return null }
		const root = r.stdout.trim()
		return root || null
	}

	async getStatus(root: string): Promise<GitRepoStatus> {
		const r = await runGit(root, ['status', '--porcelain=v2', '--branch', '-z', '--untracked-files=all'])
		if (r.code !== 0) {
			throw new Error((r.stderr || 'git status failed').trim())
		}
		const status = parseGitStatus(root, r.stdout)
		const remotes = await runGit(root, ['remote'])
		status.hasRemote = remotes.code === 0 && remotes.stdout.trim().length > 0
		return status
	}

	async getDiff(root: string, options: GitDiffOptions): Promise<string> {
		const context = options.contextLines ?? 3
		const ws = options.ignoreWhitespace ? ['-w'] : []
		if (options.untracked) {
			// Untracked files have no index/HEAD version — diff against /dev/null.
			// `--no-index` bypasses git's repo-membership check, so validate containment ourselves.
			resolveInsideRoot(root, options.file)
			const r = await runGit(root, ['diff', '--no-color', `--unified=${context}`, ...ws, '--no-index', '--', '/dev/null', options.file])
			// exit 1 = differences found (expected); >1 = error
			return r.stdout
		}
		const args = ['diff', '--no-color', `--unified=${context}`, ...ws]
		if (options.staged) { args.push('--staged') }
		if (options.origPath) { args.push('-M') }
		args.push('--', ...(options.origPath ? [options.origPath] : []), options.file)
		const r = await runGit(root, args)
		return r.stdout
	}

	async getFileContent(root: string, file: string, staged?: boolean): Promise<string> {
		if (staged) {
			const r = await runGit(root, ['show', `:${file}`])
			return r.code === 0 ? r.stdout : ''
		}
		try {
			return await readFile(resolveInsideRoot(root, file), 'utf8')
		} catch {
			return ''
		}
	}

	async getTotals(root: string): Promise<{ added: number; removed: number }> {
		const r = await runGit(root, ['diff', await hasCommits(root) ? 'HEAD' : EMPTY_TREE, '--numstat', '-z'])
		let added = 0
		let removed = 0
		if (r.code === 0) {
			for (const file of parseGitNumStat(r.stdout)) {
				added += file.added
				removed += file.removed
			}
		}
		// New files are part of the change but not of `git diff`. Bounded: a build output that is not
		// ignored can hold thousands of them.
		const untracked = (await runGit(root, ['ls-files', '--others', '--exclude-standard', '-z'])).stdout.split('\0').filter(Boolean).slice(0, 200)
		for (const file of untracked) {
			try {
				const abs = resolveInsideRoot(root, file)
				if ((await stat(abs)).size > 1_000_000) { continue }
				const content = await readFile(abs)
				if (!content.includes(0)) { added += content.toString('latin1').split('\n').length - (content[content.length - 1] === 10 ? 1 : 0) }
			} catch { /* gone since listing */ }
		}
		return { added, removed }
	}

	async getBranches(root: string): Promise<string[]> {
		const r = await runGit(root, [
			'for-each-ref',
			'--format=%(refname:short)',
			'--sort=-committerdate',
			'refs/heads',
			'refs/remotes/origin',
		])
		if (r.code !== 0) { return [] }
		const current = (await runGit(root, ['branch', '--show-current'])).stdout.trim()
		const names = [...new Set(r.stdout.split('\n')
			.map(s => s.trim())
			.filter(name => !!name && name !== 'origin/HEAD')
			.map(name => name.replace(/^origin\//, '')))]
		if (current && names.includes(current)) {
			return [current, ...names.filter(n => n !== current)]
		}
		return names
	}

	async getRemoteBranches(root: string): Promise<string[]> {
		const remote = await this.resolveConfiguredRemote(root)
		if (!remote) { return [] }
		const r = await runGit(root, ['ls-remote', '--heads', '--', remote])
		if (r.code !== 0) { return [] }
		return [...new Set(r.stdout.split('\n')
			.map(line => line.trim().split(/\s+/)[1] ?? '')
			.filter(ref => ref.startsWith('refs/heads/'))
			.map(ref => ref.slice('refs/heads/'.length)))]
	}

	async getRemoteBranchCommit(root: string, branch: string): Promise<string | null> {
		if (!isSafeRefName(branch)) { return null }
		const remote = await this.resolveConfiguredRemote(root)
		if (!remote) { return null }
		const r = await runGit(root, ['ls-remote', '--heads', '--', remote, `refs/heads/${branch}`])
		const commit = r.stdout.trim().split(/\s+/)[0] ?? ''
		return r.code === 0 && /^[0-9a-f]{40}$/i.test(commit) ? commit : null
	}

	async getHeadCommit(root: string): Promise<string | null> {
		const r = await runGit(root, ['rev-parse', '--verify', 'HEAD^{commit}'])
		const commit = r.stdout.trim()
		return r.code === 0 && /^[0-9a-f]{40}$/i.test(commit) ? commit : null
	}

	/* ---------------- chat context ---------------- */

	async getContextDiff(root: string, spec: GitContextDiffSpec): Promise<GitContextDiff> {
		const done = (text: string, base: string | null = null): GitContextDiff => ({ text: text.slice(0, MAX_CONTEXT_DIFF), fullLength: text.length, base })
		if (spec.kind === 'commit') {
			if (!/^[0-9a-f]{4,40}$/i.test(spec.hash)) { throw new Error('Invalid commit.') }
			const r = await runGit(root, ['show', '--no-color', '--no-ext-diff', '--stat', '--patch', spec.hash])
			if (r.code !== 0) { throw new Error(r.stderr.trim() || 'git show failed') }
			return done(r.stdout.trim())
		}
		let from = await this.getHeadCommit(root)
		let base: string | null = null
		if (spec.kind === 'branch') {
			base = await this.resolveBaseBranch(root)
			if (!base) { return done('') }
			const r = await runGit(root, ['merge-base', base, 'HEAD'])
			if (r.code !== 0) { throw new Error(`This branch shares no history with ${base}.`) }
			from = r.stdout.trim()
		}
		const tracked = await runGit(root, ['diff', '--no-color', '--no-ext-diff', ...(from ? [from] : ['--cached'])])
		if (tracked.code !== 0) { throw new Error(tracked.stderr.trim() || 'git diff failed') }
		const parts = [tracked.stdout.trimEnd()]
		let length = parts[0].length
		const untracked = (await runGit(root, ['ls-files', '--others', '--exclude-standard', '-z'])).stdout.split('\0').filter(Boolean)
		for (const file of untracked.slice(0, 50)) {
			if (length > MAX_CONTEXT_DIFF) { break }
			const diff = (await this.getDiff(root, { file, untracked: true })).trimEnd()
			parts.push(diff)
			length += diff.length
		}
		if (untracked.length > 50) { parts.push(`# ${untracked.length - 50} more untracked files are not shown`) }
		return done(parts.filter(Boolean).join('\n'), base)
	}

	/** The branch this repository merges into: what origin points at, else a local main or master. */
	private async resolveBaseBranch(root: string): Promise<string | null> {
		const remoteHead = await runGit(root, ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD'])
		const candidates = [remoteHead.stdout.trim(), 'origin/main', 'origin/master', 'main', 'master'].filter(Boolean)
		for (const name of candidates) {
			if ((await runGit(root, ['rev-parse', '--verify', '--quiet', `${name}^{commit}`])).code === 0) { return name }
		}
		return null
	}

	async getRecentCommits(root: string, limit: number): Promise<GitCommitSummary[]> {
		const r = await runGit(root, ['log', '-n', String(Math.max(1, Math.min(100, Math.floor(limit) || 1))), '--pretty=format:%h%x1f%s%x1f%an%x1f%ar'])
		if (r.code !== 0) { return [] } // no commits yet
		return r.stdout.split('\n').filter(Boolean).map(line => {
			const [hash, subject, author, when] = line.split('\x1f')
			return { hash, subject, author, when }
		})
	}

	/* ---------------- Changes panel: mutations ---------------- */

	async stage(root: string, files: string[]): Promise<GitCommandResult> {
		if (files.length === 0) { return { ok: true, stdout: '' } }
		return toResult(await runGit(root, ['add', '--', ...files]))
	}

	async unstage(root: string, files: string[]): Promise<GitCommandResult> {
		if (files.length === 0) { return { ok: true, stdout: '' } }
		return toResult(await runGit(root, await hasCommits(root)
			? ['reset', '-q', 'HEAD', '--', ...files]
			: ['rm', '--cached', '-r', '-q', '--', ...files]))
	}

	async stageAll(root: string): Promise<GitCommandResult> {
		return toResult(await runGit(root, ['add', '-A']))
	}

	async unstageAll(root: string): Promise<GitCommandResult> {
		// `git reset HEAD` clears the whole index staging area. Avoid a trailing
		// bare `--` which some git builds treat as an empty pathspec error.
		return toResult(await runGit(root, await hasCommits(root) ? ['reset', '-q', 'HEAD'] : ['rm', '--cached', '-r', '-q', '.']))
	}

	async discard(root: string, files: string[], untrackedFiles: string[]): Promise<GitCommandResult> {
		let last: RunResult = { code: 0, stdout: '', stderr: '' }
		if (files.length > 0) {
			// Unstage first (non-destructive/reversible) — needed so the HEAD-membership
			// check below and the mutating batches after it see accurate tracked state.
			await this.unstage(root, files)
			// Split into tracked-in-HEAD vs newly-added *before* mutating anything, so a
			// staged-new file (no HEAD blob) can't make a single `checkout HEAD --` call
			// fail for every other file. Each category is then reverted as one batch
			// instead of file-by-file, so a mid-batch failure can't leave some files
			// already irreversibly reverted while others silently weren't attempted.
			const trackedFiles: string[] = []
			const newFiles: string[] = []
			for (const file of files) {
				const inHead = (await runGit(root, ['cat-file', '-e', `HEAD:${file}`])).code === 0
				if (inHead) { trackedFiles.push(file) } else { newFiles.push(file) }
			}
			if (trackedFiles.length > 0) {
				last = await runGit(root, ['checkout', 'HEAD', '--', ...trackedFiles])
				if (last.code !== 0) { return toResult(last) }
			}
			if (newFiles.length > 0) {
				last = await runGit(root, ['clean', '-fdq', '--', ...newFiles])
				if (last.code !== 0) { return toResult(last) }
			}
		}
		if (untrackedFiles.length > 0) {
			last = await runGit(root, ['clean', '-fdq', '--', ...untrackedFiles])
		}
		return toResult(last)
	}

	async applyPatch(root: string, patch: string, opts: { cached?: boolean; reverse?: boolean }): Promise<GitCommandResult> {
		// Cap the patch fed to `git apply` on stdin so a runaway/hostile patch can't
		// pin memory in the main process (the whole string is buffered here and again
		// in the child's stdin pipe).
		const MAX_PATCH_BYTES = 50 * 1024 * 1024
		if (Buffer.byteLength(patch, 'utf8') > MAX_PATCH_BYTES) {
			return { ok: false, stdout: '', error: 'Patch exceeds the maximum size (50MB).' }
		}
		const args = ['apply', '--whitespace=nowarn']
		if (opts.cached) { args.push('--cached') }
		if (opts.reverse) { args.push('--reverse') }
		args.push('-')
		const normalized = patch.endsWith('\n') ? patch : patch + '\n'
		return toResult(await runGit(root, args, normalized))
	}

	async commit(root: string, message: string, options?: GitCommitOptions): Promise<GitCommandResult> {
		const args = ['commit', '-m', message]
		if (options?.amend) { args.push('--amend') }
		return toResult(await runGit(root, args))
	}

	async createBranch(root: string, name: string, checkout = true): Promise<GitCommandResult> {
		if (!isSafeRefName(name)) { return { ok: false, stdout: '', error: `Invalid branch name: "${name}"` } }
		// `-b` always takes the very next argv element as the branch name, so it
		// can't be misread as another flag; plain `branch <name>` can, so pin it
		// as a positional arg with `--`.
		return toResult(await runGit(root, checkout ? ['checkout', '-b', name] : ['branch', '--', name]))
	}

	async checkoutBranch(root: string, name: string): Promise<GitCommandResult> {
		if (!isSafeRefName(name)) { return { ok: false, stdout: '', error: `Invalid branch name: "${name}"` } }
		return toResult(await runGit(root, ['checkout', name]))
	}

	async push(root: string, options?: GitPushOptions): Promise<GitCommandResult> {
		const args = ['push']
		if (options?.force) { args.push('--force-with-lease') }
		if (options?.setUpstream) {
			const branch = options.branch || (await runGit(root, ['branch', '--show-current'])).stdout.trim()
			if (!branch) { return { ok: false, stdout: '', error: 'Cannot set upstream from a detached HEAD — check out a branch first.' } }
			const remote = options.remote || 'origin'
			if (!isSafeRemoteName(remote) || !isSafeRefName(branch)) {
				return { ok: false, stdout: '', error: 'Invalid remote or branch name.' }
			}
			args.push('-u', remote, branch)
		} else {
			if (options?.remote) {
				if (!isSafeRemoteName(options.remote)) { return { ok: false, stdout: '', error: 'Invalid remote name.' } }
				args.push(options.remote)
			}
			if (options?.branch) {
				if (!isSafeRefName(options.branch)) { return { ok: false, stdout: '', error: 'Invalid branch name.' } }
				args.push(options.branch)
			}
		}
		return toResult(await runGit(root, args))
	}

	async fetch(root: string, options?: GitFetchOptions): Promise<GitCommandResult> {
		const remote = options?.remote || 'origin'
		if (!isSafeRemoteName(remote)) {
			return { ok: false, stdout: '', error: `Invalid remote name: "${remote}"` }
		}
		const args = ['fetch', remote]
		if (options?.ref) {
			if (!isSafeRefName(options.ref)) {
				return { ok: false, stdout: '', error: `Invalid ref: "${options.ref}"` }
			}
			args.push(options.ref)
		}
		return toResult(await runGit(root, args))
	}

	async checkoutRemoteBranch(root: string, options: GitCheckoutRemoteOptions): Promise<GitCommandResult> {
		const remoteBranch = options.remoteBranch
		const localBranch = options.localBranch || remoteBranch
		if (!isSafeRefName(remoteBranch) || !isSafeRefName(localBranch)) {
			return { ok: false, stdout: '', error: `Invalid branch name: "${remoteBranch}" / "${localBranch}"` }
		}
		const remoteRef = `refs/remotes/origin/${remoteBranch}`
		const fetchSpec = `+refs/heads/${remoteBranch}:${remoteRef}`
		const fetchResult = toResult(await runGit(root, ['fetch', 'origin', fetchSpec]))
		if (!fetchResult.ok) {
			return fetchResult
		}
		const tracking = `origin/${remoteBranch}`
		if (options.createWorktreePath) {
			const path = options.createWorktreePath
			// Reject NUL bytes and paths git would parse as an option (leading dash),
			// or a leading space. A hyphen anywhere else is fine — worktree paths
			// like ".../orbit-editor-orbit-branch" legitimately contain hyphens.
			if (!path || path.includes('\0') || /^[\s-]/.test(path)) {
				return { ok: false, stdout: '', error: 'Invalid worktree path.' }
			}
			const expectedPrefix = `${basename(resolve(root))}-orbit-`
			if (dirname(resolve(path)) !== dirname(resolve(root)) || !basename(resolve(path)).startsWith(expectedPrefix)) {
				return { ok: false, stdout: '', error: `Worktree path must be a sibling named ${expectedPrefix}…` }
			}
			return toResult(await runGit(root, ['worktree', 'add', '-B', localBranch, path, tracking]))
		}
		return toResult(await runGit(root, ['checkout', '-B', localBranch, tracking]))
	}

	async getPullRequestUrl(root: string): Promise<string | null> {
		// Prefer the GitHub CLI when available (creates the PR); otherwise build a
		// compare URL the panel can open in the browser.
		const branch = (await runGit(root, ['branch', '--show-current'])).stdout.trim()
		if (!branch) { return null }
		const remoteUrl = (await runGit(root, ['remote', 'get-url', 'origin'])).stdout.trim()
		const httpUrl = normalizeRemoteToHttps(remoteUrl)
		if (!httpUrl) { return null }
		return `${httpUrl}/compare/${encodeURIComponent(branch)}?expand=1`
	}

	async getCompareUrl(root: string, options: GitCompareUrlOptions): Promise<string | null> {
		if (!isSafeRefName(options.base) || !isSafeRefName(options.head)) {
			return null
		}
		const remoteUrl = (await runGit(root, ['remote', 'get-url', 'origin'])).stdout.trim()
		const httpUrl = normalizeRemoteToHttps(remoteUrl)
		if (!httpUrl) { return null }
		const base = encodeURIComponent(options.base)
		const head = encodeURIComponent(options.head)
		// Never strip namespace prefixes (orbit/, cursor/) — required for correct PR head.
		if (/gitlab\.com/i.test(httpUrl)) {
			return `${httpUrl}/-/compare/${base}...${head}`
		}
		return `${httpUrl}/compare/${base}...${head}?expand=1`
	}

	async getRemoteHttpsUrl(root: string, remote = 'origin'): Promise<string | null> {
		const raw = await this.getRemoteUrl(root, remote)
		if (!raw) { return null }
		// Never silently convert SSH → HTTPS for runner clone paths (E3).
		if (/^git@/i.test(raw) || /^ssh:\/\//i.test(raw)) {
			return null
		}
		return normalizeRemoteToHttps(raw)
	}

	async getRemoteUrl(root: string, remote = 'origin'): Promise<string | null> {
		const remoteName = await this.resolveConfiguredRemote(root, remote)
		if (!remoteName) { return null }
		const r = await runGit(root, ['remote', 'get-url', '--', remoteName])
		if (r.code !== 0) { return null }
		const url = r.stdout.trim()
		return url || null
	}

	/**
	 * Prefer `origin` (or an explicit preferred name), else the first configured remote.
	 * Rejects names that git would treat as options.
	 */
	private async resolveConfiguredRemote(root: string, preferred = 'origin'): Promise<string | null> {
		if (!isSafeRemoteName(preferred)) { return null }
		const list = await runGit(root, ['remote'])
		if (list.code !== 0) { return null }
		const remotes = list.stdout.trim().split('\n').map(s => s.trim()).filter(Boolean)
		if (remotes.includes(preferred)) { return preferred }
		const first = remotes.find(name => isSafeRemoteName(name))
		return first ?? null
	}

	/* ---------------- worktree agents ---------------- */

	createAgentWorktree(root: string) { return createAgentWorktree(root) }
	getAgentWorktreeState(worktreeRoot: string, baseCommit: string) { return getAgentWorktreeState(worktreeRoot, baseCommit) }
	applyAgentWorktree(root: string, worktreePath: string, baseCommit: string) { return applyAgentWorktree(root, worktreePath, baseCommit) }
	removeAgentWorktree(root: string, worktreePath: string, branch: string, force: boolean) { return removeAgentWorktree(root, worktreePath, branch, force) }
}

const SCM_IPC_COMMANDS = new Set([
	'gitStat', 'gitSampledDiffs', 'gitBranch', 'gitLog', 'getRepoRoot', 'getStatus',
	'getDiff', 'getFileContent', 'getTotals', 'getBranches', 'getRemoteBranches',
	'getRemoteBranchCommit', 'getHeadCommit', 'getContextDiff', 'getRecentCommits', 'stage', 'unstage', 'stageAll',
	'unstageAll', 'discard', 'applyPatch', 'commit', 'createBranch', 'checkoutBranch',
	'push', 'fetch', 'checkoutRemoteBranch', 'getPullRequestUrl', 'getCompareUrl',
	'getRemoteHttpsUrl', 'getRemoteUrl',
	'createAgentWorktree', 'getAgentWorktreeState', 'applyAgentWorktree', 'removeAgentWorktree',
])

/**
 * Renderer-facing SCM channel. The old generic proxy accepted any renderer-
 * supplied cwd, turning the main process into a Git/file oracle for unrelated
 * repositories. Resolve roots from the calling window and reject every command
 * whose target is not that window's actual repository root.
 */
export class OrbitSCMChannel implements IServerChannel {
	constructor(
		private readonly service: IVoidSCMService,
		private readonly windowsMainService: IWindowsMainService,
		private readonly workspacesManagementMainService: IWorkspacesManagementMainService,
		private readonly applicationStorageMainService: IApplicationStorageMainService,
	) { }

	listen<T>(): Event<T> {
		throw new Error('SCM channel does not expose events.')
	}

	async call<T>(ctx: unknown, command: string, arg?: unknown): Promise<T> {
		if (!SCM_IPC_COMMANDS.has(command)) {
			throw new Error(`Unknown SCM command: ${command}`)
		}
		const args = Array.isArray(arg) ? arg : [arg]
		const windowId = this.toWindowId(ctx)
		const firstArgIsContext = typeof args[0] === 'number'
		if (firstArgIsContext && args[0] !== windowId) {
			throw new Error('SCM request window context does not match its IPC connection.')
		}
		const methodArgs = firstArgIsContext ? args.slice(1) : args
		const target = String(methodArgs[0] ?? '')
		if (command === 'getRepoRoot') {
			await this.assertPathInsideWindowWorkspace(windowId, target)
		} else {
			await this.assertRepositoryRootForWindow(windowId, target)
		}
		const method = (this.service as unknown as Record<string, (...values: unknown[]) => unknown>)[command]
		return await method.apply(this.service, methodArgs) as T
	}

	private toWindowId(ctx: unknown): number {
		if (typeof ctx === 'string' && /^window:\d+$/.test(ctx)) return Number(ctx.slice('window:'.length))
		throw new Error('SCM request has no valid window context.')
	}

	private async workspaceFolders(windowId: number): Promise<string[]> {
		const window = this.windowsMainService.getWindowById(windowId)
		if (!window) throw new Error('SCM request came from an unknown window.')
		const result: string[] = []
		const opened = window.remoteAuthority ? undefined : window.openedWorkspace
		if (opened && isSingleFolderWorkspaceIdentifier(opened)) {
			if (opened.uri.scheme !== Schemas.file) { throw new Error('SCM requires a local file workspace.') }
			result.push(await realpath(opened.uri.fsPath))
		}
		if (opened && isWorkspaceIdentifier(opened)) {
			const resolvedWorkspace = await this.workspacesManagementMainService.resolveLocalWorkspace(opened.configPath)
			const folders = resolvedWorkspace?.folders.filter(folder => folder.uri.scheme === Schemas.file) ?? []
			result.push(...await Promise.all(folders.map(folder => realpath(folder.uri.fsPath))))
		}
		// The Agents window shares the IDE window's connection but has its own project, which is
		// usually not the folder the IDE has open. Scope it to the project the user selected there
		// (and the checkout a worktree came from), never every workspace saved in application storage.
		await this.applicationStorageMainService.whenReady
		const saved = parseAgentWorkspaceState(this.applicationStorageMainService.get(
			AGENT_PROJECT_WORKSPACES_STORAGE_KEY,
			StorageScope.APPLICATION,
		))
		for (const folder of getAuthorizedAgentFolders(saved)) {
			try {
				const uri = URI.parse(folder)
				if (uri.scheme === Schemas.file) result.push(await realpath(uri.fsPath))
			} catch { /* stale saved folder */ }
		}
		const unique = [...new Set(result)]
		if (unique.length === 0) throw new Error('SCM commands require an authorized local workspace folder.')
		return unique
	}

	private isEqualOrInside(parent: string, candidate: string): boolean {
		const rel = relative(parent, candidate)
		return rel === '' || (!rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel))
	}

	private async assertPathInsideWindowWorkspace(windowId: number, candidate: string): Promise<void> {
		if (!candidate || candidate.includes('\0')) { throw new Error('Invalid SCM path.') }
		const actual = await realpath(candidate)
		const folders = await this.workspaceFolders(windowId)
		if (!folders.some(folder => this.isEqualOrInside(folder, actual))) {
			throw new Error('SCM path is outside the calling window workspace.')
		}
	}

	private async assertRepositoryRootForWindow(windowId: number, candidate: string): Promise<void> {
		if (!candidate || candidate.includes('\0')) { throw new Error('Invalid SCM repository root.') }
		const actualCandidate = await realpath(candidate)
		const folders = await this.workspaceFolders(windowId)
		// The other direction covers a project that is a subfolder of its repository.
		if (!folders.some(folder => this.isEqualOrInside(folder, actualCandidate) || this.isEqualOrInside(actualCandidate, folder))) {
			throw new Error('SCM repository is outside the calling window workspace.')
		}
		const discoveredRoot = await this.service.getRepoRoot(actualCandidate)
		if (!discoveredRoot || await realpath(discoveredRoot) !== actualCandidate) {
			throw new Error('SCM repository is not associated with the calling window workspace.')
		}
	}
}

/** Turn a git remote (ssh or https, with/without .git) into an https browse URL. */
const normalizeRemoteToHttps = (remote: string): string | null => {
	if (!remote) { return null }
	let url = remote.trim()
	// git@github.com:owner/repo.git  ->  https://github.com/owner/repo
	const sshMatch = url.match(/^git@([^:]+):(.+)$/)
	if (sshMatch) {
		url = `https://${sshMatch[1]}/${sshMatch[2]}`
	} else if (url.startsWith('ssh://')) {
		url = url.replace(/^ssh:\/\/git@/, 'https://').replace(/^ssh:\/\//, 'https://')
	}
	try {
		const parsed = new URL(url)
		if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') { return null }
		parsed.protocol = 'https:'
		parsed.username = ''
		parsed.password = ''
		parsed.search = ''
		parsed.hash = ''
		parsed.pathname = parsed.pathname.replace(/\.git$/, '')
		return parsed.toString().replace(/\/$/, '')
	} catch {
		return null
	}
}
