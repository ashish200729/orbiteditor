/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import * as React from 'react';
import { Check, ChevronDown, FolderGit2, GitBranch, Loader2, Plus, Trash2 } from 'lucide-react';
import { getProjectId } from '../../../../common/agentWorkspaceHelpers.js';
import { useAccessor, useAgentWorkspaceState } from '../util/services.js';
import { AgentMenu } from './AgentMenu.js';

const shortBranch = (branch: string) => branch.replace(/^orbit\//, '');

/** Where a new agent works: in the project's own checkout, or in a Git worktree of its own. */
export const AgentCheckoutPicker = () => {
	const accessor = useAccessor();
	const worktreeService = accessor.get('IAgentWorktreeService');
	const workspaceService = accessor.get('IAgentProjectWorkspaceService');
	const notificationService = accessor.get('INotificationService');
	const { activeWorkspaceId, workspaces } = useAgentWorkspaceState();

	const anchorRef = React.useRef<HTMLButtonElement | null>(null);
	const [open, setOpen] = React.useState(false);
	const [busy, setBusy] = React.useState(false);
	/** null while checking. */
	const [unavailable, setUnavailable] = React.useState<string | undefined | null>(null);
	const close = React.useCallback(() => setOpen(false), []);

	const active = activeWorkspaceId ? workspaces[activeWorkspaceId] : undefined;
	const projectId = getProjectId(activeWorkspaceId, workspaces) ?? null;
	const worktrees = projectId ? workspaceService.getWorktrees(projectId) : [];

	React.useEffect(() => {
		let cancelled = false;
		setUnavailable(null);
		void worktreeService.getUnavailableReason(projectId).then(reason => { if (!cancelled) { setUnavailable(reason); } });
		return () => { cancelled = true; };
		// Checked again on opening: the user may have run `git init` in the meantime.
	}, [worktreeService, projectId, open]);

	if (!projectId) {
		return null;
	}

	const act = (run: () => Promise<void>) => {
		setOpen(false);
		setBusy(true);
		run().catch(e => notificationService.error(String((e as Error)?.message ?? e))).finally(() => setBusy(false));
	};

	const label = active?.worktree ? shortBranch(active.worktree.branch) : 'Local';
	return (
		<>
			<button
				ref={anchorRef}
				type="button"
				className={`agent-workspace-header-btn agent-workspace-header-btn--primary${open ? ' is-open' : ''}`}
				onClick={() => setOpen(v => !v)}
				disabled={busy}
				title={active?.worktree ? `Works in the worktree ${active.worktree.path}` : 'Works in the project folder'}
				aria-haspopup="menu"
				aria-expanded={open}
				aria-label={`Works in: ${label}`}
			>
				{busy ? <Loader2 size={13} strokeWidth={1.75} className="agent-git-spin agent-workspace-header-btn-icon" aria-hidden />
					: active?.worktree ? <GitBranch size={13} strokeWidth={1.75} className="agent-workspace-header-btn-icon" aria-hidden />
						: <FolderGit2 size={13} strokeWidth={1.75} className="agent-workspace-header-btn-icon" aria-hidden />}
				<span className="agent-workspace-header-btn-label">{busy ? 'Creating…' : label}</span>
				<ChevronDown size={12} strokeWidth={2} className="agent-workspace-header-btn-chevron" aria-hidden />
			</button>
			{open && (
				<AgentMenu anchorRef={anchorRef} onClose={close} width={300} label="Where the agent works">
					<div className="agent-workspace-picker-body">
						<MenuRow icon={<FolderGit2 size={14} strokeWidth={1.75} />} label="Local" detail="Edits your project folder"
							checked={!active?.worktree} onSelect={() => act(() => worktreeService.moveCurrentChatTo(projectId))} />
						<MenuRow icon={<Plus size={14} strokeWidth={1.75} />} label="New worktree"
							detail={unavailable ?? 'Own copy, from your last commit'}
							disabled={unavailable !== undefined} onSelect={() => act(() => worktreeService.createForCurrentChat())} />
						{worktrees.length > 0 && (
							<div className="agent-workspace-picker-section agent-menu-section">
								<div className="agent-workspace-picker-section-label">Worktrees</div>
								{worktrees.map(ws => (
									<MenuRow
										key={ws.id}
										icon={<GitBranch size={14} strokeWidth={1.75} />}
										label={shortBranch(ws.worktree!.branch)}
										detail={ws.worktree!.baseBranch ? `from ${ws.worktree!.baseBranch}` : undefined}
										checked={ws.id === activeWorkspaceId}
										onSelect={() => act(() => worktreeService.moveCurrentChatTo(ws.id))}
										onDiscard={() => { setOpen(false); worktreeService.discard(ws.id).catch(e => notificationService.error(String(e?.message ?? e))); }}
									/>
								))}
							</div>
						)}
					</div>
				</AgentMenu>
			)}
		</>
	);
};

const MenuRow = ({ icon, label, detail, checked, disabled, onSelect, onDiscard }: {
	icon: React.ReactNode;
	label: string;
	detail?: string;
	checked?: boolean;
	disabled?: boolean;
	onSelect: () => void;
	onDiscard?: () => void;
}) => (
	<div className="agent-menu-row">
		<button
			type="button"
			role={checked === undefined ? 'menuitem' : 'menuitemradio'}
			aria-checked={checked}
			className="agent-workspace-picker-item"
			disabled={disabled}
			onClick={onSelect}
		>
			<span className="agent-workspace-picker-item-icon" aria-hidden>{icon}</span>
			<span className="agent-menu-text">
				<span className="agent-workspace-picker-item-label">{label}</span>
				{detail && <span className="agent-menu-detail" title={detail}>{detail}</span>}
			</span>
			{checked && <Check size={14} strokeWidth={2.25} className="agent-workspace-picker-check" aria-hidden />}
		</button>
		{onDiscard && (
			<button type="button" role="menuitem" className="agent-git-iconbtn agent-menu-discard" title="Discard worktree" aria-label={`Discard worktree ${label}`} onClick={onDiscard}>
				<Trash2 size={14} strokeWidth={1.75} />
			</button>
		)}
	</div>
);
