/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import { joinPath, relativePath } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { INativeHostService } from '../../../../platform/native/common/native.js';
import { INotificationService, Severity } from '../../../../platform/notification/common/notification.js';
import type { AgentWorkspaceConfig } from '../common/agentProjectWorkspaceTypes.js';
import { getProjectId } from '../common/agentWorkspaceHelpers.js';
import { IAgentGitService } from './agentGitService.js';
import { IAgentProjectWorkspaceService } from './agentProjectWorkspaceService.js';
import { IAgentWindowTerminalStore } from './agentWindowTerminalStore.js';
import { IChatThreadService } from './chatThreadService.js';

export const IAgentWorktreeService = createDecorator<IAgentWorktreeService>('agentWorktreeService');

/**
 * Agents that work in their own Git worktree. A worktree is a normal agent workspace whose folder is the
 * worktree, so the agent's tools, terminal, files and changes follow without special cases.
 */
export interface IAgentWorktreeService {
	readonly _serviceBrand: undefined;

	/** Why the project cannot have worktrees, or undefined when it can. */
	getUnavailableReason(projectId: string | null): Promise<string | undefined>;

	/** Create a worktree of the selected project and move the open, still empty chat into it. */
	createForCurrentChat(): Promise<void>;

	/** Move the open, still empty chat to a project or worktree. A worktree left unused is removed. */
	moveCurrentChatTo(workspaceId: string): Promise<void>;

	/** Merge the worktree's work into the local checkout as uncommitted changes. */
	applyToLocal(workspaceId: string): Promise<void>;

	openInNewWindow(workspaceId: string): Promise<void>;

	/** Delete the worktree and its branch. Asks first when that would lose work. Its chats move to Local. */
	discard(workspaceId: string): Promise<void>;
}

const plural = (n: number, noun: string) => `${n} ${noun}${n === 1 ? '' : 's'}`;

class AgentWorktreeService implements IAgentWorktreeService {
	declare readonly _serviceBrand: undefined;

	constructor(
		@IAgentGitService private readonly gitService: IAgentGitService,
		@IAgentProjectWorkspaceService private readonly workspaceService: IAgentProjectWorkspaceService,
		@IChatThreadService private readonly chatThreadService: IChatThreadService,
		@IAgentWindowTerminalStore private readonly terminalStore: IAgentWindowTerminalStore,
		@IDialogService private readonly dialogService: IDialogService,
		@INotificationService private readonly notificationService: INotificationService,
		@INativeHostService private readonly nativeHostService: INativeHostService,
	) { }

	async getUnavailableReason(projectId: string | null): Promise<string | undefined> {
		const folders = projectId ? this.workspaceService.getWorkspaceFolders(projectId) : [];
		if (folders.length === 0) {
			return 'Select a project first';
		}
		if (folders.length > 1) {
			return 'Not available for projects with several folders';
		}
		const root = await this.gitService.resolveRepoRootFromPath(folders[0].fsPath).catch(() => null);
		return root ? undefined : 'This project is not a Git repository';
	}

	async createForCurrentChat(): Promise<void> {
		const { activeWorkspaceId, workspaces } = this.workspaceService.getState();
		const projectId = getProjectId(activeWorkspaceId, workspaces);
		const folder = projectId ? this.workspaceService.getWorkspaceFolders(projectId)[0] : undefined;
		const repoRoot = folder && await this.gitService.resolveRepoRootFromPath(folder.fsPath);
		if (!projectId || !folder || !repoRoot) {
			this.notificationService.error('Could not create a worktree: this project is not a Git repository.');
			return;
		}
		const created = await this.gitService.createAgentWorktree(repoRoot);
		if (!created.ok) {
			this.notificationService.error(`Could not create a worktree: ${created.error}`);
			return;
		}
		// The project may be a subfolder of its repository; the agent works in the same subfolder.
		const subPath = relativePath(URI.file(repoRoot), folder);
		const worktreeFolder = subPath ? joinPath(URI.file(created.path), subPath) : URI.file(created.path);
		const threadId = this.emptyCurrentChat();
		// No await between selecting the worktree and moving the chat, or the window opens another chat there.
		const workspace = this.workspaceService.addWorktree({
			parentWorkspaceId: projectId,
			repoRoot,
			path: created.path,
			branch: created.branch,
			baseBranch: created.baseBranch,
			baseCommit: created.baseCommit,
		}, worktreeFolder);
		this.placeChat(threadId, workspace.id);
	}

	async moveCurrentChatTo(workspaceId: string): Promise<void> {
		const previous = this.workspaceService.getActiveWorkspace();
		if (previous?.id === workspaceId) {
			return;
		}
		const threadId = this.emptyCurrentChat();
		this.workspaceService.setActiveWorkspace(workspaceId);
		this.placeChat(threadId, workspaceId);
		if (previous?.worktree && threadId && this.chatsIn(previous.id).length === 0) {
			// Never used. Without force this keeps the worktree if there is anything in it.
			const { repoRoot, path, branch } = previous.worktree;
			const removed = await this.gitService.removeAgentWorktree(repoRoot, path, branch, false).catch(() => undefined);
			if (removed?.ok) {
				await this.forget(previous);
			}
		}
	}

	async applyToLocal(workspaceId: string): Promise<void> {
		const worktree = this.workspaceService.getState().workspaces[workspaceId]?.worktree;
		if (!worktree) {
			return;
		}
		const result = await this.gitService.applyAgentWorktree(worktree.repoRoot, worktree.path, worktree.baseCommit);
		if (result.conflicts.length > 0) {
			await this.dialogService.info(
				`Local and the worktree both changed ${result.conflicts.length === 1 ? 'the same lines' : `the same lines in ${result.conflicts.length} files`}`,
				`${result.conflicts.join('\n')}\n\nNothing was applied. Commit the worktree and merge its branch ${worktree.branch}, or ask the agent to redo its change on top of Local.`,
			);
		} else if (!result.ok) {
			this.notificationService.error(`Could not apply to Local: ${result.error}`);
		} else if (result.files.length === 0) {
			this.notificationService.info('Local already has every change from this worktree.');
		} else {
			this.notificationService.notify({
				severity: Severity.Info,
				message: `Applied ${plural(result.files.length, 'file')} to Local as uncommitted changes.`,
			});
		}
	}

	async openInNewWindow(workspaceId: string): Promise<void> {
		const folder = this.workspaceService.getWorkspaceFolders(workspaceId)[0];
		if (folder) {
			await this.nativeHostService.openWindow([{ folderUri: folder }], { forceNewWindow: true });
		}
	}

	async discard(workspaceId: string): Promise<void> {
		const workspace = this.workspaceService.getState().workspaces[workspaceId];
		const worktree = workspace?.worktree;
		if (!worktree) {
			return;
		}
		if (this.chatThreadService.hasRunningThreadInWorkspace(workspaceId)) {
			await this.dialogService.info('An agent is still working in this worktree', 'Stop it first, then discard the worktree.');
			return;
		}
		let result = await this.gitService.removeAgentWorktree(worktree.repoRoot, worktree.path, worktree.branch, false);
		if (!result.ok && !result.error) {
			const lost = [
				...result.uncommittedFiles > 0 ? [plural(result.uncommittedFiles, 'uncommitted file')] : [],
				...result.unmergedCommits > 0 ? [`${plural(result.unmergedCommits, 'commit')} that no other branch has`] : [],
			].join(' and ');
			const { confirmed } = await this.dialogService.confirm({
				type: 'warning',
				message: `Discard the worktree ${worktree.branch}?`,
				detail: result.alreadyInLocal
					? `It has ${lost}. All of it is already in Local.`
					: `It has ${lost}. This work will be deleted and cannot be recovered.`,
				primaryButton: 'Discard Worktree',
			});
			if (!confirmed) {
				return;
			}
			await this.terminalStore.killWorkspaceTerminals(workspaceId);
			result = await this.gitService.removeAgentWorktree(worktree.repoRoot, worktree.path, worktree.branch, true);
		} else if (result.error) {
			// Windows cannot delete a folder that a shell is open in.
			await this.terminalStore.killWorkspaceTerminals(workspaceId);
			result = await this.gitService.removeAgentWorktree(worktree.repoRoot, worktree.path, worktree.branch, false);
		}
		if (!result.ok) {
			this.notificationService.error(`Could not discard the worktree: ${result.error}`);
			return;
		}
		await this.forget(workspace);
	}

	private async forget(workspace: AgentWorkspaceConfig): Promise<void> {
		const { workspaces } = this.workspaceService.getState();
		const parentId = workspace.worktree?.parentWorkspaceId;
		const target = parentId && workspaces[parentId] ? parentId : null;
		await this.terminalStore.killWorkspaceTerminals(workspace.id);
		for (const threadId of this.chatsIn(workspace.id, true)) {
			this.chatThreadService.moveThreadToAgentWorkspace(threadId, target);
		}
		this.workspaceService.forgetWorkspace(workspace.id);
	}

	/** The chat on screen, when nothing was sent in it yet (it can still change place, draft included). */
	private emptyCurrentChat(): string | undefined {
		const threadId = this.chatThreadService.getSelectedThreadId(true);
		return threadId && this.chatThreadService.getThread(threadId)?.messages.length === 0 ? threadId : undefined;
	}

	private placeChat(threadId: string | undefined, workspaceId: string): void {
		if (threadId) {
			this.chatThreadService.moveThreadToAgentWorkspace(threadId, workspaceId);
		} else {
			this.chatThreadService.openNewThread({ agentWorkspaceId: workspaceId });
		}
	}

	private chatsIn(workspaceId: string, includeEmpty = false): string[] {
		return Object.values(this.chatThreadService.state.allThreads)
			.filter(t => !!t && t.agentWorkspaceId === workspaceId && (includeEmpty || t.messages.length > 0))
			.map(t => t!.id);
	}
}

registerSingleton(IAgentWorktreeService, AgentWorktreeService, InstantiationType.Delayed);
