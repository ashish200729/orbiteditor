/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import * as React from 'react';
import {
	GitBranch, ChevronDown, ChevronRight, Undo2, RefreshCw, Search, X, Check,
	Loader2, Sparkles, MoreHorizontal, PanelRight, ChevronsDownUp, ArrowUp,
	ExternalLink, FolderInput, SquareCheckBig, Trash2,
} from 'lucide-react';
import { URI } from '../../../../../../../../base/common/uri.js';
import { useAccessor, useAgentWorkspaceState } from '../../util/services.js';
import { useConnectedDocument } from '../../sidebar-tsx/contexts/ConnectedWindowContext.js';
import { VsCodeFileIcon } from '../../sidebar-tsx/utils/fileIcons.js';
import type { WorkspacePanelProps } from './workspaceTypes.js';
import { isMacintosh } from '../../../../../../../../base/common/platform.js';
import { onMenuArrowKeys } from '../AgentMenu.js';
import type { GitFileChange, GitRepoStatus } from '../../../../../common/orbitSCMTypes.js';
import { GitDiffView, DiffLayout } from './GitDiffView.js';
import { ChangesTree } from './ChangesTree.js';

/* ---------------------------------------------------------------------------- */

const splitPath = (p: string): { name: string; dir: string } => {
	const clean = p.replace(/\/+$/, '');
	const idx = clean.lastIndexOf('/');
	return idx >= 0 ? { name: clean.slice(idx + 1), dir: clean.slice(0, idx) } : { name: clean, dir: '' };
};

interface Badge { letter: string; kind: string; label: string }
/** Shared with ChangesTree so the diff-list badge and tree badge can't disagree. */
export const badgeFor = (f: GitFileChange): Badge => {
	if (f.conflicted) { return { letter: '!', kind: 'conflict', label: 'Conflict' }; }
	if (f.untracked) { return { letter: 'U', kind: 'untracked', label: 'Untracked' }; }
	const c = f.staged && !f.unstaged ? f.index : f.worktree !== ' ' && f.worktree !== '.' ? f.worktree : f.index;
	switch (c) {
		case 'A': return { letter: 'A', kind: 'add', label: 'Added' };
		case 'D': return { letter: 'D', kind: 'del', label: 'Deleted' };
		case 'R': return { letter: 'R', kind: 'rename', label: 'Renamed' };
		case 'C': return { letter: 'C', kind: 'rename', label: 'Copied' };
		default: return { letter: 'M', kind: 'mod', label: 'Modified' };
	}
};

/** A rename touches two paths; unstaging or discarding only the new one would leave the old one deleted. */
const pathsOf = (f: GitFileChange): string[] => f.origPath ? [f.origPath, f.path] : [f.path];

const mod = isMacintosh ? '⌘' : 'Ctrl+';

/** Rendering starts with this many files; the rest are a click away. */
const FILES_PER_PAGE = 200;

/* ---------------------------------------------------------------------------- */

const NO_TOTALS = { added: 0, removed: 0 };

/**
 * @param isActive whether the Changes tab is the visible one. The panel stays
 * mounted while another tab is showing, and the SCM watcher fires on every agent
 * edit — so while hidden we only remember that something changed and catch up
 * (one status read, one diff refresh per visible file) when the tab is shown again.
 */
const useGitStatus = (isActive: boolean, worktreeBaseCommit: string | undefined) => {
	const accessor = useAccessor();
	const gitService = accessor.get('IAgentGitService');

	const [root, setRoot] = React.useState<string | null | undefined>(undefined);
	const [roots, setRoots] = React.useState<string[]>([]);
	const [status, setStatus] = React.useState<GitRepoStatus | null>(null);
	const [totals, setTotals] = React.useState<{ added: number; removed: number }>(NO_TOTALS);
	const [worktreeCommits, setWorktreeCommits] = React.useState(0);
	const [error, setError] = React.useState<string | null>(null);
	const [refreshKey, setRefreshKey] = React.useState(0);
	const isActiveRef = React.useRef(isActive);
	isActiveRef.current = isActive;
	const staleWhileHiddenRef = React.useRef(false);

	const resolveRoots = React.useCallback(async () => {
		try {
			const all = await gitService.resolveRepoRoots();
			setRoots(all);
			setRoot(prev => {
				if (prev && all.includes(prev)) {
					return prev;
				}
				return all[0] ?? null;
			});
		} catch {
			setRoots([]);
			setRoot(null);
		}
	}, [gitService]);

	// Repo discovery only: status + diff refreshes are driven by the root-scoped
	// subscription below (this one used to bump `refreshKey` too, so every git
	// event refetched every visible diff twice).
	React.useEffect(() => {
		void resolveRoots();
		const sub = gitService.onDidChange(() => {
			if (!isActiveRef.current) {
				staleWhileHiddenRef.current = true;
				return;
			}
			void resolveRoots();
		});
		return () => sub.dispose();
	}, [gitService, resolveRoots]);

	// Guards against an in-flight reload's response landing after a newer one's
	// (e.g. a manual refresh fired right as a debounced onDidChange reload was
	// still in flight) and clobbering fresher status with stale data.
	const reloadSeq = React.useRef(0);
	const reload = React.useCallback(async (r: string) => {
		const seq = ++reloadSeq.current;
		try {
			const [s, t, w] = await Promise.all([
				gitService.getStatus(r),
				gitService.getTotals(r),
				worktreeBaseCommit ? gitService.getAgentWorktreeState(r, worktreeBaseCommit) : undefined,
			]);
			if (seq !== reloadSeq.current) { return; }
			setWorktreeCommits(w?.commits ?? 0);
			setStatus(s);
			setTotals(t);
			setError(null);
		} catch (e: any) {
			if (seq !== reloadSeq.current) { return; }
			setError(String(e?.message ?? e));
		}
	}, [gitService, worktreeBaseCommit]);

	React.useEffect(() => {
		if (!root) {
			setStatus(null);
			setTotals(NO_TOTALS);
			return;
		}
		// A different repository must not render the previous one's file list (and
		// fetch diffs for paths that do not exist in it) while its status loads.
		setStatus(null);
		setTotals(NO_TOTALS);
		setError(null);
		void reload(root);
		const sub = gitService.onDidChange(() => {
			if (!isActiveRef.current) {
				staleWhileHiddenRef.current = true;
				return;
			}
			void reload(root);
			setRefreshKey(k => k + 1);
		});
		return () => sub.dispose();
	}, [root, gitService, reload]);

	// Catch up on changes that happened while the tab was hidden.
	React.useEffect(() => {
		if (!isActive || !staleWhileHiddenRef.current) {
			return;
		}
		staleWhileHiddenRef.current = false;
		void resolveRoots();
		if (root) {
			void reload(root);
		}
		setRefreshKey(k => k + 1);
	}, [isActive, root, reload, resolveRoots]);

	const manualRefresh = React.useCallback(() => {
		void resolveRoots();
		if (root) { void reload(root); setRefreshKey(k => k + 1); }
	}, [root, reload, resolveRoots]);

	const selectRoot = React.useCallback((next: string) => {
		setRoot(next);
	}, []);

	return { gitService, root, roots, selectRoot, status, totals, worktreeCommits, error, refreshKey, manualRefresh };
};

/* ---------------------------------------------------------------------------- */

type CommitAction = 'commit' | 'commit-push' | 'commit-pr' | 'branch-commit';

export const ChangesPanel = ({ openInWorkspace, isActive }: WorkspacePanelProps) => {
	const accessor = useAccessor();
	const notificationService = accessor.get('INotificationService');
	const openerService = accessor.get('IOpenerService');
	const dialogService = accessor.get('IDialogService');
	const agentProjectWorkspaceService = accessor.get('IAgentProjectWorkspaceService');
	const doc = useConnectedDocument();
	const agentWorkspaceState = useAgentWorkspaceState();
	const workspace = agentWorkspaceState.activeWorkspaceId ? agentWorkspaceState.workspaces[agentWorkspaceState.activeWorkspaceId] : undefined;
	const worktree = workspace?.worktree;
	const worktreeService = accessor.get('IAgentWorktreeService');
	const { gitService, root, roots, selectRoot, status, totals, worktreeCommits, error, refreshKey, manualRefresh } = useGitStatus(isActive, worktree?.baseCommit);

	const [busy, setBusy] = React.useState<string | null>(null);
	const [message, setMessage] = React.useState('');
	const [layout, setLayout] = React.useState<DiffLayout>('unified');
	const [wordWrap, setWordWrap] = React.useState(false);
	const [ignoreWhitespace, setIgnoreWhitespace] = React.useState(false);
	const [treeVisible, setTreeVisible] = React.useState(false);
	const [collapsedFiles, setCollapsedFiles] = React.useState<Set<string>>(new Set());
	const [statsByFile, setStatsByFile] = React.useState<Record<string, { added: number; removed: number }>>({});
	const [findOpen, setFindOpen] = React.useState(false);
	const [findText, setFindText] = React.useState('');
	const [activePath, setActivePath] = React.useState<string | null>(null);

	const [overflowOpen, setOverflowOpen] = React.useState(false);
	const [layoutSubOpen, setLayoutSubOpen] = React.useState(false);
	const [commitMenuOpen, setCommitMenuOpen] = React.useState(false);
	const [branchMenuOpen, setBranchMenuOpen] = React.useState(false);
	const [repoMenuOpen, setRepoMenuOpen] = React.useState(false);
	const [branches, setBranches] = React.useState<string[]>([]);

	const panelRef = React.useRef<HTMLDivElement | null>(null);
	const overflowRef = React.useRef<HTMLDivElement | null>(null);
	const commitRef = React.useRef<HTMLDivElement | null>(null);
	const branchRef = React.useRef<HTMLDivElement | null>(null);
	const repoRef = React.useRef<HTMLDivElement | null>(null);
	const listRef = React.useRef<HTMLDivElement | null>(null);
	const sectionRefs = React.useRef<Record<string, HTMLDivElement | null>>({});

	const repoName = React.useMemo(() => {
		if (root) {
			const agent = agentProjectWorkspaceService.getActiveWorkspace();
			const match = agent?.folders.find(f => {
				try {
					const fs = URI.parse(f.uri).fsPath;
					return root === fs || root.startsWith(fs.endsWith('/') || fs.endsWith('\\') ? fs : fs + (root.includes('\\') ? '\\' : '/'));
				} catch {
					return false;
				}
			});
			if (match) {
				return match.name;
			}
			return splitPath(root).name;
		}
		const agent = agentProjectWorkspaceService.getActiveWorkspace();
		if (agent?.folders[0]) {
			return agent.folders[0].name;
		}
		return 'repo';
	}, [agentProjectWorkspaceService, root]);

	const files = React.useMemo(() => (status?.files ?? []).slice().sort((a, b) => a.path.localeCompare(b.path)), [status]);
	const visibleFiles = React.useMemo(() => {
		const q = findText.trim().toLowerCase();
		return q ? files.filter(f => f.path.toLowerCase().includes(q)) : files;
	}, [files, findText]);
	const count = files.length;
	// `status` is null from the moment a repo is picked until its first read lands —
	// without this the panel claimed "No uncommitted changes" for a repo it had not
	// looked at yet.
	const statusLoading = status === null && !error;
	const allCollapsed = count > 0 && collapsedFiles.size >= count;
	const allFullyStaged = count > 0 && files.every(f => f.staged && !f.unstaged);
	const stagedCount = files.filter(f => f.staged).length;
	const anyStaged = stagedCount > 0;
	const canPush = !!status?.hasRemote && !!status.branch && (status.upstream ? status.ahead > 0 : count === 0);
	const commitBlocked = busy ? 'Working…' : files.some(f => f.conflicted) ? 'Resolve the conflicts first' : !message.trim() ? 'Write a commit message first' : undefined;
	const [limit, setLimit] = React.useState(FILES_PER_PAGE);
	const anyUnstaged = files.some(f => f.unstaged || f.untracked || !f.staged);

	const notifyResult = React.useCallback((label: string, ok: boolean, err?: string) => {
		if (!ok) { notificationService.error(`${label} failed: ${err ?? 'unknown error'}`); }
	}, [notificationService]);

	const run = React.useCallback(async (key: string, fn: () => Promise<void>) => {
		setBusy(key);
		try { await fn(); } finally { setBusy(null); }
	}, []);

	/* ------- close menus on outside click ------- */
	React.useEffect(() => {
		if (!overflowOpen && !commitMenuOpen && !branchMenuOpen && !repoMenuOpen) { return; }
		const onDown = (e: MouseEvent) => {
			const t = e.target as Node;
			if (overflowRef.current?.contains(t) || commitRef.current?.contains(t) || branchRef.current?.contains(t) || repoRef.current?.contains(t)) { return; }
			setOverflowOpen(false); setLayoutSubOpen(false); setCommitMenuOpen(false); setBranchMenuOpen(false); setRepoMenuOpen(false);
		};
		const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { setOverflowOpen(false); setLayoutSubOpen(false); setCommitMenuOpen(false); setBranchMenuOpen(false); setRepoMenuOpen(false); } };
		doc.addEventListener('mousedown', onDown, true);
		doc.addEventListener('keydown', onKey, true);
		return () => { doc.removeEventListener('mousedown', onDown, true); doc.removeEventListener('keydown', onKey, true); };
	}, [overflowOpen, commitMenuOpen, branchMenuOpen, repoMenuOpen, doc]);

	/* ------- keyboard: ⌘F find, ⌘R refresh ------- */
	// Panels stay MOUNTED (display:none) while another tab is active — gate on
	// isActive or this hidden panel would hijack ⌘F/⌘R from the Editor/Files/
	// Browser tab the user is actually looking at. The listener is document-wide,
	// so also require the keystroke to originate inside this panel; otherwise ⌘F
	// typed in the chat composer opened "Find in changes" instead.
	const isActiveRef = React.useRef(isActive);
	isActiveRef.current = isActive;
	React.useEffect(() => {
		const onKey = (e: KeyboardEvent) => {
			if (!isActiveRef.current) { return; }
			const target = e.target as Node | null;
			if (!target || !panelRef.current?.contains(target)) { return; }
			if ((e.metaKey || e.ctrlKey) && e.key === 'f') { e.preventDefault(); setFindOpen(true); }
			if ((e.metaKey || e.ctrlKey) && e.key === 'r') { e.preventDefault(); manualRefresh(); }
		};
		doc.addEventListener('keydown', onKey);
		return () => doc.removeEventListener('keydown', onKey);
	}, [doc, manualRefresh]);

	// Menus are lists of div[role=menuitem*]: Enter/Space activate, arrows move, and focus goes inside on open.
	const onMenuKeyDown = React.useCallback((e: React.KeyboardEvent<HTMLElement>) => {
		if (e.key === 'Enter' || e.key === ' ') {
			e.preventDefault();
			(e.target as HTMLElement).click();
		} else {
			onMenuArrowKeys(e);
		}
	}, []);
	const focusFirstMenuItem = React.useCallback((el: HTMLElement | null) => {
		el?.querySelector<HTMLElement>('[role^="menuitem"]:not([aria-disabled="true"])')?.focus();
	}, []);

	/* ------- prune per-file caches when a file leaves the change set ------- */
	React.useEffect(() => {
		const current = new Set(files.map(f => f.path));
		setStatsByFile(prev => {
			const staleKeys = Object.keys(prev).filter(k => !current.has(k));
			if (staleKeys.length === 0) { return prev; }
			const next = { ...prev };
			for (const k of staleKeys) { delete next[k]; }
			return next;
		});
		for (const k of Object.keys(sectionRefs.current)) {
			if (!current.has(k)) { delete sectionRefs.current[k]; }
		}
	}, [files]);

	/* ------- actions ------- */
	const toggleFile = (path: string) => setCollapsedFiles(prev => {
		const next = new Set(prev);
		if (next.has(path)) { next.delete(path); } else { next.add(path); }
		return next;
	});
	const collapseAll = () => setCollapsedFiles(allCollapsed ? new Set() : new Set(files.map(f => f.path)));
	const reportStats = React.useCallback((path: string, added: number, removed: number) => {
		setStatsByFile(prev => (prev[path]?.added === added && prev[path]?.removed === removed ? prev : { ...prev, [path]: { added, removed } }));
	}, []);

	const openFileTab = (f: GitFileChange) => root && openInWorkspace('files', URI.file(`${root}/${f.path}`).toString());

	const toggleStage = (f: GitFileChange) => root && run(`stage:${f.path}`, async () => {
		const isStaged = f.staged && !f.unstaged;
		const res = isStaged ? await gitService.unstage(root, pathsOf(f)) : await gitService.stage(root, [f.path]);
		notifyResult(isStaged ? 'Unstage' : 'Stage', res.ok, res.error);
	});
	const discardFile = (f: GitFileChange) => root && run(`discard:${f.path}`, async () => {
		const confirmed = await dialogService.confirm({ type: 'warning', message: `Discard changes to ${splitPath(f.path).name}?`, detail: f.untracked ? 'The file is new and will be deleted. This cannot be undone.' : 'The file goes back to the last commit. This cannot be undone.', primaryButton: 'Discard' });
		if (!confirmed.confirmed) { return; }
		const res = await gitService.discard(root, f.untracked ? [] : pathsOf(f), f.untracked ? [f.path] : []);
		notifyResult('Discard', res.ok, res.error);
	});

	const stageAll = () => root && run('stageAll', async () => {
		if (allFullyStaged) {
			const res = await gitService.unstageAll(root);
			notifyResult('Unstage all', res.ok, res.error);
			if (res.ok) { gitService.refresh(); }
			return;
		}
		const res = await gitService.stageAll(root);
		notifyResult('Stage all', res.ok, res.error);
		if (res.ok) { gitService.refresh(); }
	});
	const discardAll = () => root && run('discardAll', async () => {
		const confirmed = await dialogService.confirm({ type: 'warning', message: `Discard all changes in ${count} file${count === 1 ? '' : 's'}?`, detail: 'New files are deleted and the rest go back to the last commit. This cannot be undone.', primaryButton: 'Discard All' });
		if (!confirmed.confirmed) { return; }
		const tracked = files.filter(f => !f.untracked).flatMap(pathsOf);
		const untracked = files.filter(f => f.untracked).map(f => f.path);
		const res = await gitService.discard(root, tracked, untracked);
		notifyResult('Discard all', res.ok, res.error);
	});

	const generateMessage = () => root && run('generate', async () => {
		try {
			const msg = await gitService.generateCommitMessage(root);
			if (msg) { setMessage(msg); }
		} catch (e: any) {
			notificationService.error(`Could not write a commit message: ${String(e?.message ?? e)}`);
		}
	});

	const promptBranch = async (): Promise<string | null> => {
		const result = await dialogService.input({
			type: 'none', message: 'Create new branch', primaryButton: 'Create',
			inputs: [{ placeholder: 'feature/my-change' }],
		});
		if (!result.confirmed) { return null; }
		const v = (result.values?.[0] ?? '').trim();
		return v || null;
	};

	const push = async (): Promise<boolean> => {
		const p = await gitService.push(root!, { setUpstream: !status?.upstream });
		notifyResult('Push', p.ok, p.error);
		return p.ok;
	};

	const doCommit = (action: CommitAction) => {
		setCommitMenuOpen(false);
		const msg = message.trim();
		if (!root || !msg || count === 0 || commitBlocked) { return; }
		run(`commit:${action}`, async () => {
			let createdBranch: string | null = null;
			if (action === 'branch-commit') {
				const name = await promptBranch();
				if (!name) { return; }
				const b = await gitService.createBranch(root, name, true);
				if (!b.ok) { notifyResult('Create branch', false, b.error); return; }
				createdBranch = name;
			}
			// A later failure leaves the user silently switched onto the new
			// branch — say so, so the state isn't a surprise.
			const branchNote = createdBranch ? ` Note: branch "${createdBranch}" was created and checked out.` : '';
			// Commit staged; if nothing staged, stage everything first (commit-all).
			if (!anyStaged) {
				const s = await gitService.stageAll(root);
				if (!s.ok) { notifyResult('Stage all', false, `${s.error ?? 'unknown error'}.${branchNote}`); return; }
			}
			const c = await gitService.commit(root, msg);
			// Staging everything was part of the commit; undo it with it.
			if (!c.ok && !anyStaged) { await gitService.unstageAll(root); }
			if (!c.ok) { notifyResult('Commit', false, `${c.error ?? 'unknown error'}.${branchNote}`); return; }
			// Only now: a failed commit (hook, missing identity) must not eat the message.
			setMessage('');
			if (action === 'commit' || action === 'branch-commit' || !(await push())) { return; }
			if (action === 'commit-pr') {
				const url = await gitService.getPullRequestUrl(root);
				if (url) { void openerService.open(URI.parse(url)); }
				else { notificationService.info('No GitHub remote found to open a pull request.'); }
			}
		});
	};

	const openBranchMenu = async () => {
		if (!root) { return; }
		const willOpen = !branchMenuOpen;
		setBranchMenuOpen(willOpen);
		if (willOpen) { try { setBranches(await gitService.getBranches(root)); } catch { /* ignore */ } }
	};
	const checkoutBranch = (name: string) => root && run(`checkout:${name}`, async () => {
		setBranchMenuOpen(false);
		const res = await gitService.checkoutBranch(root, name);
		// Pass git's own message through — a dirty-tree conflict as "unknown
		// error" gives the user nothing to act on.
		notifyResult('Checkout', res.ok, res.error);
	});
	const createBranchFromMenu = () => root && run('newbranch', async () => {
		setBranchMenuOpen(false);
		const name = await promptBranch();
		if (!name) { return; }
		const res = await gitService.createBranch(root, name, true);
		notifyResult('Create branch', res.ok, res.error);
	});

	const scrollToFile = (path: string) => {
		setActivePath(path);
		setCollapsedFiles(prev => { const n = new Set(prev); n.delete(path); return n; });
		requestAnimationFrame(() => sectionRefs.current[path]?.scrollIntoView({ block: 'start', behavior: 'smooth' }));
	};

	/* ------- render ------- */
	if (root === undefined) {
		return <div className="agent-git-empty"><Loader2 size={20} className="agent-git-spin" /><div className="agent-git-empty-label">Loading…</div></div>;
	}
	if (root === null) {
		return (
			<div className="agent-git-empty">
				<GitBranch size={22} strokeWidth={1.5} className="agent-git-empty-icon" />
				<div className="agent-git-empty-label">{workspace ? 'No Git repository' : 'No project selected'}</div>
				<div className="agent-git-empty-detail">{workspace ? `${workspace.name} has no Git repository. Run git init in the terminal to track changes.` : 'Select a project to see its changes here.'}</div>
				{workspace
					? <button type="button" className="agent-git-btn" onClick={() => openInWorkspace('terminal')}>Open Terminal</button>
					: <button type="button" className="agent-git-btn" onClick={() => agentProjectWorkspaceService.requestOpenPicker()}>Select Project</button>}
			</div>
		);
	}

	return (
		<div className="agent-git" ref={panelRef} tabIndex={-1}>
			{/* row 1 — scope / repo / branch / … / primary */}
			<div className="agent-git-topbar">
				{roots.length > 1 && (
					<div className="agent-git-branch-wrap" ref={repoRef}>
						<button
							type="button"
							className="agent-git-repo agent-git-branch"
							onClick={() => { setRepoMenuOpen(v => !v); setBranchMenuOpen(false); setOverflowOpen(false); setCommitMenuOpen(false); }}
							title="Switch repository"
						>
							<span className="agent-git-branch-name">{repoName}</span>
							<ChevronDown size={11} strokeWidth={2} className="agent-git-branch-caret" />
						</button>
						{repoMenuOpen && (
							<div className="agent-git-menu" role="menu" ref={focusFirstMenuItem} onKeyDown={onMenuKeyDown}>
								{roots.map(r => (
									<div
										key={r}
										className={`agent-git-menu-item${r === root ? ' active' : ''}`}
										role="menuitem"
										tabIndex={0}
										onClick={() => { selectRoot(r); setRepoMenuOpen(false); }}
									>
										<GitBranch size={13} strokeWidth={1.5} className="agent-git-menu-lead" />
										<span className="agent-git-menu-label">{splitPath(r).name}</span>
										{r === root && <Check size={13} strokeWidth={2.5} className="agent-git-menu-check" />}
									</div>
								))}
							</div>
						)}
					</div>
				)}
				<div className="agent-git-branch-wrap" ref={branchRef}>
					<button type="button" className="agent-git-branch" onClick={openBranchMenu} aria-haspopup="menu" aria-expanded={branchMenuOpen} title={worktree ? `Worktree ${worktree.path}` : `Switch branch in ${repoName}`}>
						<GitBranch size={13} strokeWidth={1.75} className="agent-git-branch-caret" />
						<span className="agent-git-branch-name">{status?.branch ?? (status?.detachedHead ? status.detachedHead : '…')}</span>
						<ChevronDown size={11} strokeWidth={2} className="agent-git-branch-caret" />
					</button>
					{branchMenuOpen && (
						<div className="agent-git-menu" role="menu" ref={focusFirstMenuItem} onKeyDown={onMenuKeyDown}>
							<div className="agent-git-menu-item" role="menuitem" tabIndex={0} onClick={createBranchFromMenu}><GitBranch size={13} strokeWidth={2} className="agent-git-menu-lead" /><span className="agent-git-menu-label">Create new branch…</span></div>
							<div className="agent-git-menu-sep" />
							{branches.map(b => (
								<div key={b} className={`agent-git-menu-item${b === status?.branch ? ' active' : ''}`} role="menuitem" tabIndex={0} onClick={() => checkoutBranch(b)}>
									<GitBranch size={13} strokeWidth={1.5} className="agent-git-menu-lead" /><span className="agent-git-menu-label">{b}</span>{b === status?.branch && <Check size={13} strokeWidth={2.5} className="agent-git-menu-check" />}
								</div>
							))}
						</div>
					)}
				</div>
				<span className="agent-git-topbar-spacer" />
				{canPush && (
					<button type="button" className="agent-git-btn" disabled={!!busy} onClick={() => run('push', async () => { await push(); })}
						title={status?.upstream ? `Push to ${status.upstream}` : 'Push this branch and track it on the remote'}>
						{busy === 'push' ? <Loader2 size={13} className="agent-git-spin" /> : <ArrowUp size={13} strokeWidth={2} />}
						{status?.upstream ? `Push ${status.ahead}` : 'Publish'}
					</button>
				)}
				{workspace && worktree && (
					<button type="button" className="agent-git-btn" disabled={!!busy || (count === 0 && worktreeCommits === 0)} onClick={() => run('apply', () => worktreeService.applyToLocal(workspace.id))}
						title={count === 0 && worktreeCommits === 0 ? 'The worktree has no changes yet' : 'Bring this worktree\'s work into your project folder as uncommitted changes'}>
						{busy === 'apply' ? <Loader2 size={13} className="agent-git-spin" /> : <FolderInput size={13} strokeWidth={1.75} />}
						Apply to Local
					</button>
				)}
				<div className="agent-git-overflow-wrap" ref={overflowRef}>
					<button type="button" className="agent-git-iconbtn" title="More actions" aria-label="More actions" aria-haspopup="menu" aria-expanded={overflowOpen} onClick={() => { setOverflowOpen(v => !v); setLayoutSubOpen(false); }}><MoreHorizontal size={16} strokeWidth={2} /></button>
					{overflowOpen && (
						<div className="agent-git-menu right wide" role="menu" ref={focusFirstMenuItem} onKeyDown={onMenuKeyDown}>
							{workspace && worktree && (
								<>
									<div className="agent-git-menu-item" role="menuitem" tabIndex={0} onClick={() => { setOverflowOpen(false); void worktreeService.openInNewWindow(workspace.id); }}>
										<span className="agent-git-menu-label">Open Worktree in New Window</span><ExternalLink size={13} strokeWidth={1.75} className="agent-git-menu-trail" />
									</div>
									<div className="agent-git-menu-item" role="menuitem" tabIndex={0} onClick={() => { setOverflowOpen(false); run('discardWorktree', () => worktreeService.discard(workspace.id)); }}>
										<span className="agent-git-menu-label">Discard Worktree…</span><Trash2 size={13} strokeWidth={1.75} className="agent-git-menu-trail" />
									</div>
									<div className="agent-git-menu-sep" />
								</>
							)}
							<div
								className={`agent-git-menu-item has-sub${layoutSubOpen ? ' open' : ''}`}
								role="menuitem"
								tabIndex={0}
								aria-haspopup="menu"
								aria-expanded={layoutSubOpen}
								onClick={(e) => { e.stopPropagation(); setLayoutSubOpen(v => !v); }}
							>
								<span className="agent-git-menu-label">Layout</span>
								<span className="agent-git-menu-value">{layout === 'unified' ? 'Unified' : 'Split'} <ChevronRight size={12} strokeWidth={2} className={layoutSubOpen ? 'sub-chevron-open' : ''} /></span>
							</div>
							{layoutSubOpen && (
								<>
									<div className="agent-git-menu-item submenu-entry" role="menuitem" tabIndex={0} onClick={(e) => { e.stopPropagation(); setLayout('unified'); setOverflowOpen(false); setLayoutSubOpen(false); }}>
										<span className="agent-git-menu-label">Unified</span>{layout === 'unified' && <Check size={13} strokeWidth={2.5} className="agent-git-menu-check" />}
									</div>
									<div className="agent-git-menu-item submenu-entry" role="menuitem" tabIndex={0} onClick={(e) => { e.stopPropagation(); setLayout('split'); setOverflowOpen(false); setLayoutSubOpen(false); }}>
										<span className="agent-git-menu-label">Split</span>{layout === 'split' && <Check size={13} strokeWidth={2.5} className="agent-git-menu-check" />}
									</div>
								</>
							)}
							<div className="agent-git-menu-item" role="menuitemcheckbox" aria-checked={ignoreWhitespace} tabIndex={0} onClick={() => setIgnoreWhitespace(v => !v)}>
								<span className="agent-git-menu-label">Ignore Whitespace</span><span className={`agent-git-toggle${ignoreWhitespace ? ' on' : ''}`} aria-hidden="true" />
							</div>
							<div className="agent-git-menu-item" role="menuitemcheckbox" aria-checked={wordWrap} tabIndex={0} onClick={() => setWordWrap(v => !v)}>
								<span className="agent-git-menu-label">Word Wrap</span><span className={`agent-git-toggle${wordWrap ? ' on' : ''}`} aria-hidden="true" />
							</div>
							<div className="agent-git-menu-sep" />
							<div className="agent-git-menu-item" role="menuitem" tabIndex={0} onClick={() => { if (count === 0) { return; } stageAll(); setOverflowOpen(false); }} aria-disabled={count === 0}>
								<span className="agent-git-menu-label">{allFullyStaged ? 'Unstage All Changes' : 'Stage All Changes'}</span>
								<SquareCheckBig size={13} strokeWidth={1.75} className="agent-git-menu-trail" />
							</div>
							<div className="agent-git-menu-item" role="menuitem" tabIndex={0} onClick={() => { setFindOpen(true); setOverflowOpen(false); }}>
								<span className="agent-git-menu-label">Find in Changes</span><span className="agent-git-menu-kbd">{mod}F</span>
							</div>
							<div className="agent-git-menu-item" role="menuitem" tabIndex={0} onClick={() => { collapseAll(); setOverflowOpen(false); }}>
								<span className="agent-git-menu-label">{allCollapsed ? 'Expand All' : 'Collapse All'}</span>
							</div>
							<div className="agent-git-menu-item" role="menuitem" tabIndex={0} onClick={() => { manualRefresh(); setOverflowOpen(false); }}>
								<span className="agent-git-menu-label">Refresh Changes</span><span className="agent-git-menu-kbd">{mod}R</span>
							</div>
						</div>
					)}
				</div>
			</div>

			{/* row 2 — summary */}
			<div className="agent-git-summary">
				<span className="agent-git-summary-count">{statusLoading ? 'Checking for changes…' : `${count} file${count === 1 ? '' : 's'} changed`}</span>
				<span className="agent-git-summary-totals">
					{totals.added > 0 && <span className="add">+{totals.added}</span>}
					{totals.removed > 0 && <span className="del">-{totals.removed}</span>}
				</span>
				{worktree && worktreeCommits > 0 && (
					<span className="agent-git-summary-commits" title={`Committed on ${worktree.branch} since it left ${worktree.baseBranch ?? worktree.baseCommit.slice(0, 7)}`}>
						{worktreeCommits} commit{worktreeCommits === 1 ? '' : 's'}
					</span>
				)}
				<span className="agent-git-topbar-spacer" />
				<button
					type="button"
					className={`agent-git-stageall${allFullyStaged ? ' on' : ''}${anyStaged && anyUnstaged ? ' partial' : ''}`}
					title={allFullyStaged ? 'Unstage all changes' : 'Stage all changes'}
					aria-pressed={allFullyStaged}
					onClick={stageAll}
					disabled={count === 0 || busy === 'stageAll'}
				>
					<span className="agent-git-stageall-box" aria-hidden="true">
						{allFullyStaged ? <Check size={11} strokeWidth={3} /> : (anyStaged && anyUnstaged) ? <span className="agent-git-check-dash" /> : null}
					</span>
					<span className="agent-git-stageall-label">{allFullyStaged ? 'Unstage All' : 'Stage All'}</span>
				</button>
				<button type="button" className="agent-git-iconbtn" title="Refresh" aria-label="Refresh" onClick={manualRefresh} disabled={busy === 'stageAll'}><RefreshCw size={13} strokeWidth={1.75} /></button>
				<button type="button" className="agent-git-iconbtn danger" title="Discard all changes" aria-label="Discard all changes" onClick={discardAll} disabled={count === 0}><Undo2 size={13} strokeWidth={1.75} /></button>
				<button type="button" className={`agent-git-iconbtn${allCollapsed ? ' active' : ''}`} title={allCollapsed ? 'Expand all' : 'Collapse all'} aria-label={allCollapsed ? 'Expand all' : 'Collapse all'} onClick={collapseAll} disabled={count === 0}><ChevronsDownUp size={14} strokeWidth={1.75} /></button>
				<button type="button" className={`agent-git-iconbtn${treeVisible ? ' active' : ''}`} title="Toggle file tree" aria-label="Toggle file tree" onClick={() => setTreeVisible(v => !v)} disabled={count === 0}><PanelRight size={14} strokeWidth={1.75} /></button>
			</div>

			{findOpen && (
				<div className="agent-git-find">
					<Search size={13} strokeWidth={1.75} />
					<input autoFocus className="agent-git-find-input" placeholder="Find files in changes…" value={findText} onChange={(e) => setFindText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Escape') { setFindOpen(false); setFindText(''); } }} />
					<button type="button" className="agent-git-iconbtn sm" title="Close" onClick={() => { setFindOpen(false); setFindText(''); }}><X size={13} strokeWidth={2} /></button>
				</div>
			)}

			{error && <div className="agent-git-error" role="alert"><span>{error}</span><button type="button" className="agent-git-btn" onClick={manualRefresh}>Retry</button></div>}

			<div className="agent-git-body">
				<div className="agent-git-difflist" ref={listRef}>
					{statusLoading && (
						<div className="agent-git-clean agent-git-loading"><Loader2 size={16} className="agent-git-spin" /> Loading changes…</div>
					)}
					{count === 0 && !error && !statusLoading && (
						<div className="agent-git-clean"><Check size={18} strokeWidth={1.75} /> No uncommitted changes</div>
					)}
					{count > 0 && visibleFiles.length === 0 && <div className="agent-git-clean">No changed file matches “{findText.trim()}”</div>}
					{visibleFiles.slice(0, limit).map(f => (
						<FileDiffSection
							key={f.path}
							ref={(el) => { sectionRefs.current[f.path] = el; }}
							f={f}
							root={root}
							collapsed={collapsedFiles.has(f.path)}
							active={activePath === f.path}
							stats={statsByFile[f.path]}
							refreshKey={refreshKey}
							layout={layout}
							wordWrap={wordWrap}
							ignoreWhitespace={ignoreWhitespace}
							onToggle={() => toggleFile(f.path)}
							onStats={(a, r) => reportStats(f.path, a, r)}
							onOpenTab={() => openFileTab(f)}
							onToggleStage={() => toggleStage(f)}
							onDiscard={() => discardFile(f)}
							onChanged={manualRefresh}
						/>
					))}
					{visibleFiles.length > limit && (
						<button type="button" className="agent-git-more" onClick={() => setLimit(l => l + FILES_PER_PAGE)}>
							Show {Math.min(FILES_PER_PAGE, visibleFiles.length - limit)} more of {visibleFiles.length} files
						</button>
					)}
				</div>

				{treeVisible && count > 0 && (
					<aside className="agent-git-tree-pane" aria-label="Changed files">
						{/* Mirror the find filter — clicking a tree entry whose section is
						    filtered out of the diff list would silently no-op. */}
						<ChangesTree files={visibleFiles} root={root} activePath={activePath} onSelect={scrollToFile} />
					</aside>
				)}
			</div>

			{count > 0 && (
				<div className="agent-git-commit">
					<div className="agent-git-commit-box">
						<textarea
							className="agent-git-commit-input"
							rows={Math.min(8, Math.max(2, message.split('\n').length))}
							placeholder={`Commit message (${mod}Enter to commit)`}
							aria-label="Commit message"
							value={message}
							onChange={(e) => setMessage(e.target.value)}
							onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); doCommit('commit'); } }}
						/>
						<button type="button" className="agent-git-iconbtn sm agent-git-commit-ai" title="Write a message from the changes" aria-label="Write a commit message from the changes" disabled={!!busy} onClick={generateMessage}>
							{busy === 'generate' ? <Loader2 size={14} className="agent-git-spin" /> : <Sparkles size={14} strokeWidth={1.75} />}
						</button>
					</div>
					<div className="agent-git-primary" ref={commitRef}>
						<button type="button" className="agent-git-primary-btn" onClick={() => doCommit('commit')} disabled={!!commitBlocked} title={commitBlocked}>
							{busy?.startsWith('commit') && <Loader2 size={13} className="agent-git-spin" />}
							{anyStaged ? `Commit ${stagedCount} Staged` : 'Commit All'}
						</button>
						<button type="button" className="agent-git-primary-caret" onClick={() => setCommitMenuOpen(v => !v)} disabled={!!commitBlocked} title={commitBlocked ?? 'More ways to commit'} aria-label="More ways to commit" aria-haspopup="menu" aria-expanded={commitMenuOpen}><ChevronDown size={13} strokeWidth={2} /></button>
						{commitMenuOpen && (
							<div className="agent-git-menu right up" role="menu" ref={focusFirstMenuItem} onKeyDown={onMenuKeyDown}>
								<div className="agent-git-menu-item" role="menuitem" tabIndex={0} aria-disabled={!status?.hasRemote} title={status?.hasRemote ? undefined : 'This repository has no remote'} onClick={() => doCommit('commit-push')}><span className="agent-git-menu-label">Commit &amp; Push</span></div>
								<div className="agent-git-menu-item" role="menuitem" tabIndex={0} aria-disabled={!status?.hasRemote} title={status?.hasRemote ? undefined : 'This repository has no remote'} onClick={() => doCommit('commit-pr')}><span className="agent-git-menu-label">Commit, Push &amp; Create PR</span></div>
								<div className="agent-git-menu-item" role="menuitem" tabIndex={0} onClick={() => doCommit('branch-commit')}><span className="agent-git-menu-label">Commit to New Branch…</span></div>
							</div>
						)}
					</div>
				</div>
			)}
		</div>
	);
};

/* ---------------------------------------------------------------------------- */

const FileDiffSection = React.forwardRef<HTMLDivElement, {
	f: GitFileChange;
	root: string;
	collapsed: boolean;
	active: boolean;
	stats?: { added: number; removed: number };
	refreshKey: number;
	layout: DiffLayout;
	wordWrap: boolean;
	ignoreWhitespace: boolean;
	onToggle: () => void;
	onStats: (added: number, removed: number) => void;
	onOpenTab: () => void;
	onToggleStage: () => void;
	onDiscard: () => void;
	onChanged: () => void;
}>((props, ref) => {
	const { f, root, collapsed, active, stats, refreshKey, layout, wordWrap, ignoreWhitespace,
		onToggle, onStats, onOpenTab, onToggleStage, onDiscard, onChanged } = props;
	const badge = badgeFor(f);
	const { name, dir } = splitPath(f.path);
	const fileUri = URI.file(`${root}/${f.path}`);
	const staged = f.staged && !f.unstaged;
	const partial = f.staged && f.unstaged;
	const side = (f.unstaged || f.untracked) ? 'unstaged' : 'staged';

	return (
		<div className={`agent-git-file${active ? ' active' : ''}`} ref={ref}>
			<div className="agent-git-file-head">
				<button type="button" className="agent-git-file-expand" onClick={onToggle} title={collapsed ? 'Expand' : 'Collapse'} aria-label={`${collapsed ? 'Expand' : 'Collapse'} ${name}`} aria-expanded={!collapsed}>
					{collapsed ? <ChevronRight size={13} strokeWidth={2} /> : <ChevronDown size={13} strokeWidth={2} />}
				</button>
				<button type="button" className="agent-git-file-name" onClick={onOpenTab} title={f.origPath ? `${f.origPath} → ${f.path}` : f.path}>
					<span className="agent-git-file-icon"><VsCodeFileIcon uri={fileUri} filename={name} size={14} /></span>
					<span className="agent-git-file-basename">{name}</span>
					{dir && <span className="agent-git-file-dir">{dir}</span>}
				</button>
				{stats && (stats.added > 0 || stats.removed > 0) && (
					<span className="agent-git-file-stats">
						{stats.added > 0 && <span className="add">+{stats.added}</span>}
						{stats.removed > 0 && <span className="del">-{stats.removed}</span>}
					</span>
				)}
				<div className="agent-git-file-actions">
					<button type="button" className="agent-git-iconbtn sm danger" title="Discard changes" aria-label={`Discard changes to ${name}`} onClick={onDiscard}><Undo2 size={12} strokeWidth={1.75} /></button>
				</div>
				<button
					type="button"
					className={`agent-git-check${staged ? ' on' : ''}${partial ? ' partial' : ''}`}
					title={f.conflicted ? 'Mark as resolved' : staged ? 'Unstage file' : 'Stage file'}
					aria-label={`${staged ? 'Unstage' : 'Stage'} ${name}`}
					aria-pressed={staged}
					onClick={onToggleStage}
				>
					{staged ? <Check size={12} strokeWidth={3} /> : partial ? <span className="agent-git-check-dash" /> : null}
				</button>
				<span className={`agent-git-file-badge ${badge.kind === 'add' ? 'add' : badge.kind === 'del' ? 'del' : badge.kind === 'mod' ? 'mod' : badge.kind === 'rename' ? 'rename' : badge.kind === 'conflict' ? 'conflict' : 'untracked'}`} title={badge.label}>{badge.letter}</span>
			</div>
			{!collapsed && (
				<div className="agent-git-file-diff">
					<GitDiffView
						root={root}
						file={f.path}
						staged={side === 'staged'}
						untracked={side === 'unstaged' && f.untracked}
						origPath={side === 'staged' ? f.origPath : undefined}
						refreshKey={refreshKey}
						layout={layout}
						wordWrap={wordWrap}
						ignoreWhitespace={ignoreWhitespace}
						onStats={onStats}
						onChanged={onChanged}
					/>
				</div>
			)}
		</div>
	);
});
