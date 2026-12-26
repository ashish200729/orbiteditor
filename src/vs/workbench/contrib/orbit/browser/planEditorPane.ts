/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import { Dimension } from '../../../../base/browser/dom.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { DisposableStore, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { IContextKey, IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { IEditorOptions } from '../../../../platform/editor/common/editor.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { ITelemetryService } from '../../../../platform/telemetry/common/telemetry.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { EditorPane } from '../../../browser/parts/editor/editorPane.js';
import { IEditorOpenContext } from '../../../common/editor.js';
import { EditorInput } from '../../../common/editor/editorInput.js';
import { IEditorGroup } from '../../../services/editor/common/editorGroupsService.js';
import { IChatThreadService } from './chatThreadService.js';
import { ILazyReactMount, mountReactLazily } from './helpers/mountReactLazily.js';
import { PlanEditorBreadcrumbActionsMount, PlanEditorTitleActionsState } from './planEditorBreadcrumbActions.js';
import { CONTEXT_VOID_PLAN_EDITOR_ACTIVE, CONTEXT_VOID_PLAN_VIEW_MODE, VOID_PLAN_EDITOR_ID } from './planEditorConstants.js';
import { PlanEditorInput } from './planEditorInput.js';
import { IPlanService } from './planService.js';

type PlanViewMode = 'preview' | 'markdown';

export class PlanEditorPane extends EditorPane {
	static readonly ID = VOID_PLAN_EDITOR_ID;

	private container!: HTMLElement;
	private viewMode: PlanViewMode = 'preview';
	private readonly shown = this._register(new MutableDisposable<DisposableStore>());
	private render: () => void = () => { };
	private readonly editorActive: IContextKey<boolean>;
	private readonly viewModeKey: IContextKey<string>;

	constructor(
		group: IEditorGroup,
		@ITelemetryService telemetryService: ITelemetryService,
		@IThemeService themeService: IThemeService,
		@IStorageService storageService: IStorageService,
		@IContextKeyService contextKeyService: IContextKeyService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@INotificationService private readonly notificationService: INotificationService,
		@IChatThreadService private readonly chatThreadService: IChatThreadService,
		@IPlanService private readonly planService: IPlanService,
	) {
		super(PlanEditorPane.ID, group, telemetryService, themeService, storageService);
		this.editorActive = CONTEXT_VOID_PLAN_EDITOR_ACTIVE.bindTo(contextKeyService);
		this.viewModeKey = CONTEXT_VOID_PLAN_VIEW_MODE.bindTo(contextKeyService);
	}

	protected override createEditor(parent: HTMLElement): void {
		this.container = document.createElement('div');
		this.container.classList.add('plan-editor-container');
		this.container.tabIndex = -1;
		this.container.style.overflow = 'hidden';
		parent.appendChild(this.container);
	}

	override async setInput(input: EditorInput, options: IEditorOptions | undefined, context: IEditorOpenContext, token: CancellationToken): Promise<void> {
		await super.setInput(input, options, context, token);
		if (!(input instanceof PlanEditorInput)) {
			throw new Error('PlanEditorPane requires PlanEditorInput');
		}
		await input.load(); // a failure shows the editor's own error page, which offers a retry
		if (!token.isCancellationRequested) {
			this.show(input);
		}
	}

	private show(input: PlanEditorInput): void {
		const store = new DisposableStore();
		this.shown.value = store;

		const root = document.createElement('div');
		root.style.height = '100%';
		this.container.replaceChildren(root);

		let mount: ILazyReactMount | undefined;
		this.render = () => {
			const props = {
				content: input.getContent(),
				viewMode: this.viewMode,
				isReadonly: input.isReadonly() !== false,
				onContentChange: (content: string) => { input.updateContent(content); this.render(); },
			};
			if (mount) {
				mount.rerender(props);
			} else {
				mount = store.add(mountReactLazily(this.instantiationService, root, async () => (await import('./react/out/plan-editor-tsx/index.js')).mountPlanEditor, props));
			}
		};
		this.render();
		store.add(input.onDidMergeContent(() => this.render()));
		store.add(input.onDidFailToSave(reason => this.notificationService.error(`The plan could not be saved: ${reason}`)));
		store.add(input.onDidFindConflict(sections => this.notificationService.warn(`The plan file changed while you were editing the same part (${sections.join(', ')}). Your version was kept.`)));

		const actions = store.add(new PlanEditorBreadcrumbActionsMount(this.instantiationService));
		actions.scheduleMount(this.container, input, this.titleState(input));
		const update = () => actions.updateState(this.titleState(input));
		store.add(this.chatThreadService.onDidChangeThreadPlanDraft(update));
		store.add(this.chatThreadService.onDidChangeThreadLinkedPlanPath(update));
		store.add(this.chatThreadService.onDidChangePlanBuildState(update));

		this.editorActive.set(true);
		this.viewModeKey.set(this.viewMode);
	}

	private titleState(input: PlanEditorInput): PlanEditorTitleActionsState {
		return { threadId: this.threadOfPlan(input), onBuild: () => this.build(input) };
	}

	/** The chat this plan belongs to, preferring the one on screen. */
	private threadOfPlan(input: PlanEditorInput): string | undefined {
		const { allThreads, currentThreadId } = this.chatThreadService.state;
		const isLinked = (id: string) => [allThreads[id]?.linkedPlanPath, allThreads[id]?.planDraft?.savedPlanPath].includes(input.resource.fsPath);
		return isLinked(currentThreadId) ? currentThreadId : Object.keys(allThreads).find(isLinked);
	}

	private async build(input: PlanEditorInput): Promise<void> {
		if (!await input.save()) {
			return; // the save already reported why
		}
		const { currentThreadId } = this.chatThreadService.state;
		const threadId = this.threadOfPlan(input) ?? currentThreadId;
		if (threadId !== currentThreadId) {
			this.chatThreadService.switchToThread(threadId);
		}
		try {
			await this.planService.build(threadId, input.resource);
		} catch (error) {
			this.notificationService.error(error instanceof Error ? error.message : String(error));
		}
	}

	override clearInput(): void {
		this.shown.clear();
		this.render = () => { };
		this.editorActive.set(false);
		super.clearInput();
	}

	override layout(dimension: Dimension): void {
		this.container.style.width = `${dimension.width}px`;
		this.container.style.height = `${dimension.height}px`;
	}

	override focus(): void {
		super.focus();
		(this.container.querySelector<HTMLElement>('textarea') ?? this.container).focus();
	}

	getViewMode(): PlanViewMode {
		return this.viewMode;
	}

	setViewMode(mode: PlanViewMode): void {
		this.viewMode = mode;
		this.viewModeKey.set(mode);
		this.render();
	}
}
