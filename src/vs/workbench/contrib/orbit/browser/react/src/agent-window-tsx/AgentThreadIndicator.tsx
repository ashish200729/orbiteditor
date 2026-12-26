/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import * as React from 'react';
import { CircleAlert, GitBranch } from 'lucide-react';
import type { AgentWorkspaceState } from '../../../../common/agentProjectWorkspaceTypes.js';
import { useAccessor, useChatThreadsStreamState } from '../util/services.js';

/** Threads that finished, failed or need approval since the user last looked at them. */
export const useUnreadThreads = (): ReadonlySet<string> => {
	const attention = useAccessor().get('IAgentAttentionService');
	const [unread, setUnread] = React.useState(attention.unread);
	React.useEffect(() => {
		setUnread(attention.unread);
		const sub = attention.onDidChange(() => setUnread(attention.unread));
		return () => sub.dispose();
	}, [attention]);
	return unread;
};

const ErrorOr = ({ threadId, children }: { threadId: string; children: React.ReactNode }) => {
	const error = useChatThreadsStreamState(threadId)?.error;
	return error
		? <CircleAlert size={12} className="agent-thread-failed" aria-label={`Stopped with an error: ${error.message}`} />
		: <>{children}</>;
};

/** Shows an error icon in place of `children` when the thread's last run failed. */
export const FailedThreadIcon = ({ threadId, isRunning, children }: { threadId: string; isRunning: boolean; children: React.ReactNode }) =>
	// A running thread changes state with every token; only idle ones need to look for an error.
	isRunning ? <>{children}</> : <ErrorOr threadId={threadId}>{children}</ErrorOr>;

/** Up/Down/Home/End move the focus through the rows of the agent list. Enter opens the focused one. */
export const onAgentListKeyDown = (e: React.KeyboardEvent<HTMLElement>): void => {
	const rows = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('[data-agent-row]'));
	const current = rows.findIndex(row => row.contains(e.target as Node));
	const next = e.key === 'ArrowDown' ? Math.min(current + 1, rows.length - 1)
		: e.key === 'ArrowUp' ? Math.max(current - 1, 0)
			: e.key === 'Home' ? 0
				: e.key === 'End' ? rows.length - 1
					: undefined;
	if (next !== undefined && current !== -1) {
		e.preventDefault();
		rows[next].focus();
	}
};

export const ThreadUnreadDot = () => <span className="agent-thread-unread" role="img" aria-label="New activity" />;

/** Marks an agent that works in its own worktree. */
export const ThreadWorktreeIcon = ({ workspaceId, workspaces }: { workspaceId: string | null | undefined; workspaces: AgentWorkspaceState['workspaces'] }) => {
	const worktree = workspaceId ? workspaces[workspaceId]?.worktree : undefined;
	return worktree
		? <span className="agent-thread-worktree" title={`Worktree ${worktree.branch}`}><GitBranch size={12} strokeWidth={1.75} aria-label={`Worktree ${worktree.branch}`} /></span>
		: null;
};
