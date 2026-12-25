/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import { VSBuffer } from '../../../../base/common/buffer.js';
import { basename, dirname, joinPath } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { IVoidSettingsService } from '../common/orbitSettingsService.js';
import { buildPlanImplementationMessage } from '../common/planBuildMessage.js';
import { preparePlanDraftSave, syncPlanChecklistToThreadTodos } from '../common/planDraftHelpers.js';
import { planFileLock } from '../common/planFileLock.js';
import { mergePlan } from '../common/planMerge.js';
import { parsePlanFile, syncPlanStatus } from '../common/planTemplate.js';
import { IChatThreadService } from './chatThreadService.js';
import { VOID_PLAN_EDITOR_ID } from './planEditorConstants.js';

export interface IPlanService {
	readonly _serviceBrand: undefined;
	/** Writes a thread's plan draft to the workspace, merging with edits made to the file since the last save. */
	saveDraft(threadId: string): Promise<URI>;
	/** Opens a thread's plan in the plan editor, saving the draft first. */
	open(threadId: string): Promise<void>;
	/** Hands a plan to the agent and waits for its run to end. Without `plan`, builds the thread's own plan. */
	build(threadId: string, plan?: URI): Promise<void>;
}

export const IPlanService = createDecorator<IPlanService>('orbitPlanService');

class PlanService implements IPlanService {
	declare readonly _serviceBrand: undefined;

	constructor(
		@IFileService private readonly fileService: IFileService,
		@IChatThreadService private readonly chatThreadService: IChatThreadService,
		@IVoidSettingsService private readonly settingsService: IVoidSettingsService,
		@IEditorService private readonly editorService: IEditorService,
		@ILogService private readonly logService: ILogService,
	) { }

	async saveDraft(threadId: string): Promise<URI> {
		const draft = this.chatThreadService.getThreadPlanDraft(threadId);
		if (!draft) {
			throw new Error('This chat has no plan to save.');
		}
		const folder = this.chatThreadService.getFolderUrisForThread(threadId)[0];
		if (!folder) {
			throw new Error('Open a folder first: plans are saved in the project, under .void/plans.');
		}

		const { content: draftContent, planUri } = preparePlanDraftSave(draft, folder, this.settingsService.state.modelSelectionOfFeature.Chat?.modelName);
		// One lock for the folder, so two drafts with the same name cannot pick the same free file name.
		const { plan, content } = await planFileLock.withLock(dirname(planUri).fsPath, async () => {
			const saved = draft.savedPlanPath ? URI.file(draft.savedPlanPath) : undefined;
			if (saved && await this.fileService.exists(saved)) {
				return planFileLock.withLock(saved.fsPath, async () => {
					const onDisk = (await this.fileService.readFile(saved)).value.toString().replace(/\r\n?/g, '\n');
					const merged = mergePlan(draft.savedContent ?? onDisk, onDisk, draftContent).content;
					// A draft saved before `savedContent` existed has no base to merge from; the file is newer.
					const content = draft.savedContent === undefined ? onDisk : merged;
					if (content !== onDisk) {
						await this.write(saved, content);
					}
					return { plan: saved, content };
				});
			}
			const free = await this.freeName(planUri);
			await this.write(free, draftContent);
			return { plan: free, content: draftContent };
		});

		this.chatThreadService.setLinkedPlanPath(threadId, plan.fsPath);
		this.chatThreadService.setThreadTodoList(threadId, syncPlanChecklistToThreadTodos(content));
		this.chatThreadService.setThreadPlanDraft(threadId, { ...draft, savedPlanPath: plan.fsPath, savedContent: draftContent });
		return plan;
	}

	async open(threadId: string): Promise<void> {
		const linked = this.chatThreadService.state.allThreads[threadId]?.linkedPlanPath;
		if (!linked && !this.chatThreadService.getThreadPlanDraft(threadId)) {
			throw new Error('This chat has no plan.');
		}
		const plan = this.chatThreadService.getThreadPlanDraft(threadId) ? await this.saveDraft(threadId) : URI.file(linked!);
		await this.editorService.openEditor({ resource: plan, options: { override: VOID_PLAN_EDITOR_ID, pinned: true } });
	}

	async build(threadId: string, plan?: URI): Promise<void> {
		if (this.chatThreadService.getPlanBuildState(threadId) === 'building') {
			return;
		}
		this.chatThreadService.setPlanBuildState(threadId, 'building');
		let isStarted = false;
		try {
			const target = plan ?? await this.planOfThread(threadId);
			const content = (await this.fileService.readFile(target)).value.toString();
			const { metadata, sections } = parsePlanFile(content);
			const todos = syncPlanChecklistToThreadTodos(content);
			if (todos.length === 0) {
				throw new Error('The plan has no steps to build. Add steps to its checklist first.');
			}

			this.chatThreadService.setLinkedPlanPath(threadId, target.fsPath);
			this.chatThreadService.setThreadTodoList(threadId, todos);
			await this.settingsService.setGlobalSetting('chatMode', 'agent');
			await this.updateStatus(target);

			const { displayContent, llmContent } = buildPlanImplementationMessage(metadata.title, sections.overview, todos);
			await this.chatThreadService.abortRunning(threadId); // start now instead of queueing behind another run
			isStarted = true;
			await this.chatThreadService.addUserMessageAndStreamResponse({ userMessage: displayContent, llmInstructions: llmContent, threadId });
			// From here on the file is the plan.
			this.chatThreadService.clearThreadPlanDraft(threadId);
			await this.chatThreadService.waitForThreadAgentRunEnd(threadId);
			this.chatThreadService.setPlanBuildState(threadId, this.chatThreadService.streamState[threadId]?.error ? 'failed' : 'built');
		} catch (error) {
			// Nothing ran, so there is no failed build to show.
			this.chatThreadService.setPlanBuildState(threadId, isStarted ? 'failed' : 'idle');
			throw error;
		}
	}

	private async planOfThread(threadId: string): Promise<URI> {
		if (this.chatThreadService.getThreadPlanDraft(threadId)) {
			return this.saveDraft(threadId);
		}
		const linked = this.chatThreadService.state.allThreads[threadId]?.linkedPlanPath;
		if (!linked) {
			throw new Error('This chat has no plan to build.');
		}
		return URI.file(linked);
	}

	private async updateStatus(plan: URI): Promise<void> {
		try {
			await planFileLock.withLock(plan.fsPath, async () => {
				const content = (await this.fileService.readFile(plan)).value.toString();
				const updated = syncPlanStatus(content);
				if (updated !== content) {
					await this.write(plan, updated);
				}
			});
		} catch (error) {
			this.logService.warn('[Plan] Could not update the status of the plan', error); // cosmetic, so build anyway
		}
	}

	private async write(plan: URI, content: string): Promise<void> {
		await this.fileService.writeFile(plan, VSBuffer.fromString(content), { atomic: { postfix: '.orbittmp' } });
	}

	private async freeName(plan: URI): Promise<URI> {
		const stem = basename(plan).replace(/\.md$/, '');
		let candidate = plan;
		for (let i = 2; await this.fileService.exists(candidate); i++) {
			candidate = joinPath(dirname(plan), `${stem}-${i}.md`);
		}
		return candidate;
	}
}

registerSingleton(IPlanService, PlanService, InstantiationType.Delayed);
