/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import { VSBuffer } from '../../../../base/common/buffer.js';
import { URI } from '../../../../base/common/uri.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { INativeEnvironmentService } from '../../../../platform/environment/common/environment.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IQuickInputService, IQuickPickItem } from '../../../../platform/quickinput/common/quickInput.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { RuleActivation } from '../common/projectRules.js';
import { commandNameOfFile } from '../common/slashCommands/customCommands.js';

const categoryOrbit = localize2('orbit', 'Orbit');

type LocationItem = IQuickPickItem & { root: URI };

/** Asks where the file goes when there is a choice: the project folders, or the home folder for every project. */
const pickRoot = async (quickInput: IQuickInputService, workspace: IWorkspaceContextService, home: URI, subfolder: string): Promise<URI | undefined> => {
	const items: LocationItem[] = [
		...workspace.getWorkspace().folders.map(f => ({ label: f.name, description: localize('orbit.projectConfig.project', "This project"), detail: `${f.name}/${subfolder}`, root: f.uri })),
		{ label: localize('orbit.projectConfig.user', "All my projects"), detail: `~/${subfolder}`, root: home },
	];
	return items.length === 1 ? items[0].root : (await quickInput.pick(items, { placeHolder: localize('orbit.projectConfig.where', "Where should it apply?") }))?.root;
};

/** Writes the file unless it exists, then opens it with the cursor at the end. */
const createAndOpen = async (fileService: IFileService, editorService: IEditorService, uri: URI, content: string): Promise<void> => {
	if (!await fileService.exists(uri)) {
		await fileService.writeFile(uri, VSBuffer.fromString(content));
	}
	const lines = content.split('\n');
	await editorService.openEditor({ resource: uri, options: { pinned: true, selection: { startLineNumber: lines.length, startColumn: lines[lines.length - 1].length + 1 } } });
};

const ruleTemplate: Record<RuleActivation, string> = {
	always: '---\nalwaysApply: true\n---\n\n',
	glob: '---\nglobs: **/*.ts, **/*.tsx\nalwaysApply: false\n---\n\n',
	agent: '---\ndescription: When this rule is useful, in one sentence.\nalwaysApply: false\n---\n\n',
	manual: '---\nalwaysApply: false\n---\n\n',
};

registerAction2(class extends Action2 {
	constructor() {
		super({ id: 'orbit.action.newRule', title: localize2('orbit.newRule', 'New Rule...'), category: categoryOrbit, f1: true });
	}
	async run(accessor: ServicesAccessor): Promise<void> {
		const quickInput = accessor.get(IQuickInputService);
		const workspace = accessor.get(IWorkspaceContextService);
		const { userHome } = accessor.get(INativeEnvironmentService);
		const fileService = accessor.get(IFileService);
		const editorService = accessor.get(IEditorService);

		const root = await pickRoot(quickInput, workspace, userHome, '.orbit/rules');
		if (!root) { return; }
		const kinds: (IQuickPickItem & { activation: RuleActivation })[] = [
			{ activation: 'always', label: localize('orbit.rule.always', "Always apply"), detail: localize('orbit.rule.alwaysDetail', "Included in every request") },
			{ activation: 'glob', label: localize('orbit.rule.glob', "Apply to specific files"), detail: localize('orbit.rule.globDetail', "Included when a file in context matches a pattern") },
			{ activation: 'agent', label: localize('orbit.rule.agent', "Let the agent decide"), detail: localize('orbit.rule.agentDetail', "The agent sees a description and reads the rule when it is relevant") },
			{ activation: 'manual', label: localize('orbit.rule.manual', "Apply manually"), detail: localize('orbit.rule.manualDetail', "Only when you attach the file with @") },
		];
		const kind = await quickInput.pick(kinds, { placeHolder: localize('orbit.rule.kind', "When should the rule apply?") });
		if (!kind) { return; }
		const name = await quickInput.input({
			prompt: localize('orbit.rule.name', "Name of the rule"),
			placeHolder: 'code-style',
			validateInput: async value => value && !commandNameOfFile(value) ? localize('orbit.projectConfig.badName', "Use at least one letter or digit.") : undefined,
		});
		const fileName = name && commandNameOfFile(name);
		if (fileName) {
			await createAndOpen(fileService, editorService, URI.joinPath(root, '.orbit', 'rules', `${fileName}.mdc`), ruleTemplate[kind.activation]);
		}
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({ id: 'orbit.action.newSlashCommand', title: localize2('orbit.newSlashCommand', 'New Slash Command...'), category: categoryOrbit, f1: true });
	}
	async run(accessor: ServicesAccessor): Promise<void> {
		const quickInput = accessor.get(IQuickInputService);
		const workspace = accessor.get(IWorkspaceContextService);
		const { userHome } = accessor.get(INativeEnvironmentService);
		const fileService = accessor.get(IFileService);
		const editorService = accessor.get(IEditorService);

		const root = await pickRoot(quickInput, workspace, userHome, '.orbit/commands');
		if (!root) { return; }
		const name = await quickInput.input({
			prompt: localize('orbit.command.name', "Name of the command. You will type it as /name in chat."),
			placeHolder: 'review-changes',
			validateInput: async value => value && !commandNameOfFile(value) ? localize('orbit.projectConfig.badName', "Use at least one letter or digit.") : undefined,
		});
		const fileName = name && commandNameOfFile(name);
		if (fileName) {
			await createAndOpen(fileService, editorService, URI.joinPath(root, '.orbit', 'commands', `${fileName}.md`), '---\ndescription: Shown in the slash menu.\n---\n\n');
		}
	}
});
