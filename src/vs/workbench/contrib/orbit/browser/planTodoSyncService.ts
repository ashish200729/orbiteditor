/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import { disposableTimeout } from '../../../../base/common/async.js';
import { VSBuffer } from '../../../../base/common/buffer.js';
import { Disposable, DisposableMap } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { TodoItem } from '../common/chatThreadServiceTypes.js';
import { readChecklist, reuseChecklistIds } from '../common/planChecklist.js';
import { planFileLock } from '../common/planFileLock.js';
import { buildPlanContentFromTodos, isFullTodoIdTurnover, shouldNotifyPlanSyncFailureOnce } from '../common/planTodoSyncHelpers.js';
import { normalizeTodoList, stableTodoListKey } from '../common/todoToolHelpers.js';
import { IChatThreadService } from './chatThreadService.js';

const SYNC_DELAY_MS = 500;

/**
 * Writes an agent's progress into the plan file its thread is linked to. The file can change at the same time, in the
 * plan editor or through a plan tool, so each write merges with what is on disk.
 */
export class PlanTodoSyncContribution extends Disposable implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.orbitPlanTodoSync';

	private readonly pending = this._register(new DisposableMap<string>());
	/** The list each thread last wrote: the base for merging the next one. */
	private readonly lastSynced = new Map<string, readonly TodoItem[]>();
	private readonly failures = new Map<string, { count: number; notified: boolean }>();

	constructor(
		@IFileService private readonly fileService: IFileService,
		@IChatThreadService private readonly chatThreadService: IChatThreadService,
		@INotificationService private readonly notificationService: INotificationService,
		@ILogService private readonly logService: ILogService,
	) {
		super();
		// What a thread holds at startup is what it wrote before, so edits made to the file since then are not undone.
		for (const [threadId, thread] of Object.entries(this.chatThreadService.state.allThreads)) {
			if (thread?.linkedPlanPath && thread.todoList) {
				this.lastSynced.set(threadId, normalizeTodoList(thread.todoList));
			}
		}
		this._register(this.chatThreadService.onDidChangeThreadTodoList(({ threadId }) => {
			if (this.chatThreadService.state.allThreads[threadId]?.linkedPlanPath) {
				this.pending.set(threadId, disposableTimeout(() => this.sync(threadId), SYNC_DELAY_MS));
			}
		}));
	}

	private async sync(threadId: string): Promise<void> {
		const thread = this.chatThreadService.state.allThreads[threadId];
		if (!thread?.linkedPlanPath) {
			return;
		}
		const threadTodos = normalizeTodoList(thread.todoList ?? []);
		const base = this.lastSynced.get(threadId);
		if (base && stableTodoListKey(base) === stableTodoListKey(threadTodos)) {
			return;
		}

		const plan = URI.file(thread.linkedPlanPath);
		try {
			let isNewList = false;
			await planFileLock.withLock(plan.fsPath, async () => {
				const content = (await this.fileService.readFile(plan)).value.toString().replace(/\r\n?/g, '\n');
				const onDisk = readChecklist(content);
				const todos = reuseChecklistIds(onDisk, threadTodos);
				isNewList = isFullTodoIdTurnover(onDisk.map(i => i.id), todos);
				if (isNewList && this.chatThreadService.getPlanBuildState(threadId) !== 'building') {
					return; // the thread moved on to other work; the plan keeps its record
				}
				const updated = buildPlanContentFromTodos(content, todos, base ?? onDisk);
				if (updated !== content) {
					await this.fileService.writeFile(plan, VSBuffer.fromString(updated), { atomic: { postfix: '.orbittmp' } });
				}
				this.lastSynced.set(threadId, todos);
			});
			this.failures.delete(threadId);
			if (isNewList && this.chatThreadService.getPlanBuildState(threadId) === 'building') {
				this.notificationService.warn('The agent replaced the steps of this plan with its own. Review the plan file to confirm they still match your intent.');
			}
		} catch (error) {
			this.logService.error(`[PlanTodoSync] Could not update ${plan.fsPath}`, error);
			const { count, notified } = this.failures.get(threadId) ?? { count: 0, notified: false };
			const notify = shouldNotifyPlanSyncFailureOnce(count + 1, notified);
			this.failures.set(threadId, { count: count + 1, notified: notified || notify });
			if (notify) {
				this.notificationService.warn('Orbit could not write the agent\'s progress to the plan file. Check that the file still exists and is writable.');
			}
		}
	}
}

registerWorkbenchContribution2(PlanTodoSyncContribution.ID, PlanTodoSyncContribution, WorkbenchPhase.AfterRestored);
