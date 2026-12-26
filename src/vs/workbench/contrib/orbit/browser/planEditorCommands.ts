/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import { Codicon } from '../../../../base/common/codicons.js';
import { KeyCode, KeyMod } from '../../../../base/common/keyCodes.js';
import { localize2 } from '../../../../nls.js';
import { Action2, MenuId, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { KeybindingWeight } from '../../../../platform/keybinding/common/keybindingsRegistry.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { IChatThreadService } from './chatThreadService.js';
import { CONTEXT_VOID_PLAN_EDITOR_ACTIVE } from './planEditorConstants.js';
import { PlanEditorPane } from './planEditorPane.js';
import { IPlanService } from './planService.js';

registerAction2(class TogglePlanViewAction extends Action2 {
	constructor() {
		super({
			id: 'void.plan.toggleView',
			title: localize2('voidPlanToggleView', 'Toggle Plan Source'),
			f1: true,
			menu: {
				id: MenuId.EditorTitle,
				when: CONTEXT_VOID_PLAN_EDITOR_ACTIVE,
				group: 'navigation',
				order: 1
			},
			icon: Codicon.code,
			keybinding: {
				primary: KeyMod.CtrlCmd | KeyMod.Shift | KeyCode.KeyV,
				weight: KeybindingWeight.EditorContrib,
				when: CONTEXT_VOID_PLAN_EDITOR_ACTIVE
			},
			toggled: ContextKeyExpr.equals('voidPlanViewMode', 'markdown')
		});
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		const editorService = accessor.get(IEditorService);
		const activePane = editorService.activeEditorPane;

		if (activePane instanceof PlanEditorPane) {
			const currentMode = activePane.getViewMode();
			const newMode = currentMode === 'preview' ? 'markdown' : 'preview';
			activePane.setViewMode(newMode);
		}
	}
});

/** Registers a command that takes a thread id, or uses the current thread, and reports errors as a notification. */
const registerPlanCommand = (id: string, title: { value: string; original: string }, run: (planService: IPlanService, threadId: string) => Promise<unknown>) => {
	registerAction2(class extends Action2 {
		constructor() {
			super({ id, title, f1: false });
		}
		async run(accessor: ServicesAccessor, threadIdArg?: unknown): Promise<void> {
			const planService = accessor.get(IPlanService);
			const notificationService = accessor.get(INotificationService);
			const threadId = typeof threadIdArg === 'string' && threadIdArg ? threadIdArg : accessor.get(IChatThreadService).state.currentThreadId;
			try {
				await run(planService, threadId);
			} catch (error) {
				notificationService.error(error instanceof Error ? error.message : String(error));
			}
		}
	});
};

registerPlanCommand('orbit.plan.openDraft', localize2('orbitPlanOpenDraft', 'Orbit: Open Plan Draft'), (planService, threadId) => planService.open(threadId));
registerPlanCommand('orbit.plan.saveToWorkspace', localize2('orbitPlanSaveToWorkspace', 'Orbit: Save Plan to Workspace'), (planService, threadId) => planService.open(threadId));
registerPlanCommand('orbit.plan.buildFromDraft', localize2('orbitPlanBuildFromDraft', 'Orbit: Build Plan'), (planService, threadId) => planService.build(threadId));
