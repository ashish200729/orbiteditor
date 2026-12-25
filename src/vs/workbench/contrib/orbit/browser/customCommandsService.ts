/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import { RunOnceScheduler } from '../../../../base/common/async.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import { INativeEnvironmentService } from '../../../../platform/environment/common/environment.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { IWorkspaceTrustManagementService } from '../../../../platform/workspace/common/workspaceTrust.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { IAgentProjectWorkspaceService } from './agentProjectWorkspaceService.js';
import { isFolderTrusted } from './projectRulesService.js';
import { CustomCommand, MAX_COMMAND_FILE_BYTES, parseCommandFile, setCustomCommands } from '../common/slashCommands/customCommands.js';

const COMMAND_FOLDERS = ['.cursor/commands', '.orbit/commands'];
const MAX_COMMANDS_PER_FOLDER = 200;

/** Keeps the slash command registry in step with the command files of the home folder and the trusted project. */
class CustomCommandsContribution extends Disposable implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.orbitCustomCommands';

	private readonly reloadScheduler = this._register(new RunOnceScheduler(() => this.reload(), 300));
	private latestReload = 0;

	constructor(
		@IFileService private readonly fileService: IFileService,
		@INativeEnvironmentService private readonly environmentService: INativeEnvironmentService,
		@IWorkspaceContextService private readonly workspaceContextService: IWorkspaceContextService,
		@IWorkspaceTrustManagementService private readonly trustService: IWorkspaceTrustManagementService,
		@IAgentProjectWorkspaceService private readonly agentWorkspaceService: IAgentProjectWorkspaceService,
	) {
		super();
		// Project folders are covered by the workspace watcher.
		for (const folder of this.userFolders()) {
			this._register(this.fileService.watch(folder));
		}
		this._register(this.fileService.onDidFilesChange(e => {
			if ([...this.userFolders(), ...this.projectFolders().flatMap(f => this.commandFoldersOf(f))].some(f => e.affects(f))) { this.reloadScheduler.schedule(); }
		}));
		this._register(this.agentWorkspaceService.onDidChangeState(() => this.reloadScheduler.schedule()));
		this._register(this.trustService.onDidChangeTrust(() => this.reloadScheduler.schedule()));
		this._register(this.workspaceContextService.onDidChangeWorkspaceFolders(() => this.reloadScheduler.schedule()));
		this.reload();
	}

	private userFolders(): URI[] {
		return this.commandFoldersOf(this.environmentService.userHome);
	}

	/** The project open in the Agents window, then this window's folders, which win on a name clash. */
	private projectFolders(): URI[] {
		return [...this.agentWorkspaceService.getActiveFolders(), ...this.workspaceContextService.getWorkspace().folders.map(w => w.uri)];
	}

	private commandFoldersOf(folder: URI): URI[] {
		return COMMAND_FOLDERS.map(f => URI.joinPath(folder, f));
	}

	private async reload(): Promise<void> {
		const reload = ++this.latestReload;
		const commands = await Promise.all([
			...this.userFolders().map(f => this.loadFolder(f, 'user')),
			...this.projectFolders().map(async folder => await isFolderTrusted(folder, this.workspaceContextService, this.trustService)
				? (await Promise.all(this.commandFoldersOf(folder).map(f => this.loadFolder(f, 'project')))).flat()
				: []),
		]);
		if (reload === this.latestReload) {
			setCustomCommands(commands.flat());
		}
	}

	private async loadFolder(folder: URI, source: CustomCommand['source']): Promise<CustomCommand[]> {
		try {
			const files = ((await this.fileService.resolve(folder)).children ?? []).filter(c => c.isFile && /\.md$/i.test(c.name)).slice(0, MAX_COMMANDS_PER_FOLDER);
			const commands = await Promise.all(files.map(async file => {
				try {
					const content = (await this.fileService.readFile(file.resource, { limits: { size: MAX_COMMAND_FILE_BYTES } })).value.toString();
					return parseCommandFile(file.name, content, { source, filePath: file.resource.fsPath });
				} catch {
					return undefined; // too large, or deleted meanwhile
				}
			}));
			return commands.filter(c => !!c);
		} catch {
			return []; // no such folder
		}
	}
}

registerWorkbenchContribution2(CustomCommandsContribution.ID, CustomCommandsContribution, WorkbenchPhase.AfterRestored);
