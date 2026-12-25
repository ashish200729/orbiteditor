/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import { URI } from '../../../../base/common/uri.js';
import { dirname } from '../../../../base/common/resources.js';
import { Disposable, DisposableStore } from '../../../../base/common/lifecycle.js';
import { registerSingleton, InstantiationType } from '../../../../platform/instantiation/common/extensions.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { IPathService } from '../../../services/path/common/pathService.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { IProductService } from '../../../../platform/product/common/productService.js';
import { Sequencer, ThrottledDelayer } from '../../../../base/common/async.js';
import { equals } from '../../../../base/common/objects.js';
import { parse } from '../../../../base/common/json.js';
import { sep } from '../../../../base/common/path.js';
import { VSBuffer } from '../../../../base/common/buffer.js';
import { IChannel } from '../../../../base/parts/ipc/common/ipc.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { IMainProcessService } from '../../../../platform/ipc/common/mainProcessService.js';
import { MCPServerOfName, MCPConfigFileJSON, MCPConfigFileEntryJSON, MCPServer, MCPServersOfWindow, MCPToolCallParams, RawMCPToolCall, MCPServerEventResponse, fingerprintProjectMcpServer, mergeMcpConfigsForProjects, projectMcpApprovalKey, removeMCPToolNamePrefix } from './mcpServiceTypes.js';
import { coerceMcpArguments, expandMcpVariables, mcpShortHash, parseMcpConfig, toProviderSchema } from './mcpProtocolHelpers.js';
import { Event, Emitter } from '../../../../base/common/event.js';
import { InternalToolInfo } from './prompt/prompts.js';
import { IVoidSettingsService } from './orbitSettingsService.js';
import { MCPUserStateOfName } from './orbitSettingsTypes.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { AGENT_PROJECT_WORKSPACES_STORAGE_KEY } from './storageKeys.js';
import { parseAgentWorkspaceState } from './agentWorkspaceHelpers.js';
import { IWorkspaceTrustManagementService } from '../../../../platform/workspace/common/workspaceTrust.js';


/** Scope of an MCP server: global (user) config or the current workspace's `.orbit/mcp.json`. */
export type MCPScope = 'user' | 'project';

type MCPServiceState = {
	mcpServerOfName: MCPServerOfName,
	// scope of each server by name (user vs project). Project overrides user on name collision.
	scopeOfName: { [serverName: string]: MCPScope },
	// For project-scoped servers in a multi-root agent workspace, records the
	// workspace-folder URI string whose `.orbit/mcp.json` contributed the
	// winning entry on a name collision. `undefined` for user-scoped servers
	// and for project servers sourced from the IDE's first workspace folder
	// (legacy path). Lets the UI attribute a server to its source folder
	// instead of collapsing every project server to a bare 'project' label. #9.
	projectFolderOfName: { [serverName: string]: string | undefined },
	// merged enable state: user servers read from settings, project servers from workspace storage.
	isOnOfName: { [serverName: string]: boolean },
	/** Tools the user turned off, by server name. The names are as the server reports them. */
	disabledToolsOfName: { [serverName: string]: string[] },
	/** Problems in mcp.json files, one per line. The other servers keep working. */
	error: string | undefined,
}

export interface IMCPService {
	readonly _serviceBrand: undefined;
	/** Opens the mcp.json for the given scope (defaults to user) in the editor. */
	revealMCPConfigFile(scope?: MCPScope, projectFolderUri?: string): Promise<void>;
	/** Turning on a server that is on but has failed starts it again. */
	toggleServerIsOn(serverName: string, isOn: boolean): Promise<void>;
	/** Offer or withhold one tool. `toolName` may be the prefixed or the plain name. */
	setToolEnabled(serverName: string, toolName: string, enabled: boolean): void;
	isToolEnabled(serverName: string, toolName: string): boolean;
	/** Run the OAuth login for a remote server that reported 'needs-auth'. */
	authenticateMCPServer(serverName: string): Promise<{ ok: boolean; error?: string }>;

	/** True if the current workspace has a folder we can write a project mcp.json into. */
	hasWorkspaceFolder(): boolean;

	/** Add a server to the given scope's mcp.json (creating the file if needed). */
	addMCPServer(name: string, entry: MCPConfigFileEntryJSON, scope: MCPScope, projectFolderUri?: string): Promise<void>;
	/** Remove a server from the given scope's mcp.json. Returns the removed entry, so that the removal can be undone. */
	removeMCPServer(name: string, scope: MCPScope, projectFolderUri?: string): Promise<MCPConfigFileEntryJSON | undefined>;
	/** Update an existing server's entry in the given scope's mcp.json. */
	updateMCPServer(name: string, entry: MCPConfigFileEntryJSON, scope: MCPScope, projectFolderUri?: string): Promise<void>;
	/** True when a server with this name already exists in the given scope. */
	serverExists(name: string, scope: MCPScope, projectFolderUri?: string): Promise<boolean>;

	readonly state: MCPServiceState; // NOT persisted
	onDidChangeState: Event<void>;

	getMCPTools(agentWorkspaceId?: string | null): InternalToolInfo[] | undefined;
	callMCPTool(toolData: MCPToolCallParams, token?: CancellationToken, agentWorkspaceId?: string | null): Promise<{ result: RawMCPToolCall }>;
	stringifyResult(result: RawMCPToolCall): string
}

export const IMCPService = createDecorator<IMCPService>('mcpConfigService');



const MCP_CONFIG_FILE_NAME = 'mcp.json';
// Default mcp.json written when the user has no config. The built-in
// `orbit-ide-browser` server (Browser Automation toggle in Settings) covers
// the common case of agent-driven browser automation without needing an
// external stdio server, so we no longer ship `chrome-devtools` by default.
const MCP_CONFIG_SAMPLE = {
	mcpServers: {}
};
const MCP_CONFIG_SAMPLE_STRING = JSON.stringify(MCP_CONFIG_SAMPLE, null, 2);

// Workspace-scoped storage key holding the enable map for project MCP servers,
// so toggling a `.orbit/mcp.json` server in one folder does not affect another.
const PROJECT_MCP_APPROVALS_KEY = 'orbit.mcp.projectApprovals.v2';
const IDE_MCP_CONTEXT = 'ide';
const PROJECT_RUNTIME_PREFIX = 'orbit-project:';

const agentMcpContext = (workspaceId: string | null): string => `agent:${workspaceId ?? 'no-repo'}`;
// User servers keep their plain name, so that OAuth tokens saved under it continue to resolve.
const runtimeUserName = (name: string): string => name;
// Windows share the main process: the folder keeps two projects' servers of the same name apart.
const runtimeProjectName = (folderUri: string, name: string): string => `${PROJECT_RUNTIME_PREFIX}${mcpShortHash(folderUri)}:${encodeURIComponent(name)}`;

const DISABLED_TOOLS_KEY = 'orbit.mcp.disabledTools.v1';
/** Per folder, later files win. `.cursor/mcp.json` is read so that a repository set up for Cursor works, but new servers never go there. */
const PROJECT_CONFIG_DIRS = ['.cursor', '.orbit'];

class MCPService extends Disposable implements IMCPService {
	_serviceBrand: undefined;


	private readonly channel: IChannel // MCPChannel

	// list of MCP servers pulled from mcpChannel
	state: MCPServiceState = {
		mcpServerOfName: {},
		scopeOfName: {},
		projectFolderOfName: {},
		isOnOfName: {},
		disabledToolsOfName: {},
		error: undefined,
	}
	private readonly runtimeServerOfName: MCPServerOfName = {};
	private readonly builtinNames = new Set<string>();
	private sentServers: MCPServersOfWindow = {};
	private readonly refreshQueue = new Sequencer();
	private readonly refreshDelayer = this._register(new ThrottledDelayer<void>(150));
	/** A file that is broken while the user edits it must not stop servers that work. */
	private readonly lastGoodConfig = new Map<string, MCPConfigFileJSON>();
	private configProblems: string[] = [];
	private runtimeProblem: string | undefined;
	private readonly logicalRuntimeNameByContext = new Map<string, Record<string, string>>();
	private readonly scopeOfNameByContext = new Map<string, Record<string, MCPScope>>();
	private readonly projectFolderOfNameByContext = new Map<string, Record<string, string | undefined>>();
	private readonly isOnOfNameByContext = new Map<string, Record<string, boolean>>();
	private readonly projectFingerprintOfNameByContext = new Map<string, Record<string, string>>();

	// Emitters for server events
	private readonly _onDidChangeState = new Emitter<void>();
	public readonly onDidChangeState = this._onDidChangeState.event;

	constructor(
		@IFileService private readonly fileService: IFileService,
		@IPathService private readonly pathService: IPathService,
		@IProductService private readonly productService: IProductService,
		@IEditorService private readonly editorService: IEditorService,
		@IMainProcessService private readonly mainProcessService: IMainProcessService,
		@IVoidSettingsService private readonly voidSettingsService: IVoidSettingsService,
		@IStorageService private readonly storageService: IStorageService,
		@IWorkspaceContextService private readonly workspaceContextService: IWorkspaceContextService,
		@IWorkspaceTrustManagementService private readonly workspaceTrustService: IWorkspaceTrustManagementService,
	) {
		super();
		this.channel = this.mainProcessService.getChannel('void-channel-mcp')


		this._register((this.channel.listen('onServer') satisfies Event<MCPServerEventResponse>)(({ response: { name, newServer, isBuiltin } }) => {
			if (isBuiltin) { this.builtinNames.add(name); }
			// Servers of other windows are announced too.
			else if (!(name in this.sentServers)) { return; }
			this._setRuntimeMCPServerState(name, newServer);
		}));

		let browserAutomationEnabled: boolean | undefined;
		// Sync the Browser Automation setting to the main-process MCP channel so
		// the built-in `orbit-ide-browser` server enables/disables live.
		this._register(voidSettingsService.onDidChangeState(() => {
			const enabled = voidSettingsService.state.globalSettings.browserAutomationEnabled;
			if (enabled === browserAutomationEnabled) { return; }
			browserAutomationEnabled = enabled;
			this.channel.call('setBrowserAutomationEnabled', { enabled }).then(
				() => {
					// Clear a prior sync error once the toggle succeeds again.
					if (this.runtimeProblem) { this._setHasError(undefined); }
				},
				(err: unknown) => {
					const message = err instanceof Error ? err.message : String(err);
					console.error('Error syncing browser automation enabled flag:', err);
					this._setHasError(
						`Browser Automation could not be ${enabled ? 'enabled' : 'disabled'}: ${message}. Check MCP / main-process logs, then toggle again.`,
					);
				},
			);
		}));

		// Re-merge when the workspace folders change (e.g. opening a project folder
		// makes its .orbit/mcp.json available). Also rebuild the per-file watchers so the
		// new project config file is observed for live edits.
		this._register(this.workspaceContextService.onDidChangeWorkspaceFolders(() => {
			this._refreshMCPConfigFileWatchers();
			this._scheduleRefresh();
		}));
		this._register(this.workspaceTrustService.onDidChangeTrust(() => {
			this._scheduleRefresh();
		}));
		this._register(this.workspaceTrustService.onDidChangeTrustedFolders(() => {
			this._scheduleRefresh();
		}));

		// Agent-window workspace switches persist to APPLICATION storage — re-merge MCP.
		this._register(this.storageService.onDidChangeValue(StorageScope.APPLICATION, AGENT_PROJECT_WORKSPACES_STORAGE_KEY, this._store)(() => {
			this._refreshMCPConfigFileWatchers();
			this._scheduleRefresh();
		}));

		this._initialize();
	}


	private async _initialize() {
		try {
			await this.voidSettingsService.waitForInitState;

			// Create the USER mcp.json if it doesn't exist (project file is only
			// created lazily on first project-scoped add).
			const userConfigUri = await this._getMCPConfigFilePath('user');
			const fileExists = userConfigUri ? await this._configFileExists(userConfigUri) : false;
			if (userConfigUri && !fileExists) {
				await this._createMCPConfigFile(userConfigUri);
				console.log('MCP Config file created:', userConfigUri.toString());
			}
			await this._addMCPConfigFileWatcher();
			await this._refreshMCPServers();
			// Sync Browser Automation BEFORE emitting built-in servers.
			try {
				const enabled = this.voidSettingsService.state.globalSettings.browserAutomationEnabled;
				await this.channel.call('setBrowserAutomationEnabled', { enabled });
			} catch (error) {
				console.error('Error syncing browser automation enabled flag:', error);
				const message = error instanceof Error ? error.message : String(error);
				this._setHasError(
					`Browser Automation could not be synced on startup: ${message}. Toggle it in Settings to retry.`,
				);
			}
			try {
				await this.channel.call('emitBuiltinServers', {});
			} catch (error) {
				console.error('Error emitting built-in MCP servers:', error);
				const message = error instanceof Error ? error.message : String(error);
				this._setHasError(
					`Built-in MCP servers failed to start: ${message}. Open Settings → MCP and refresh, or restart Orbit.`,
				);
			}
		} catch (error) {
			console.error('Error initializing MCPService:', error);
			const message = error instanceof Error ? error.message : String(error);
			this._setHasError(`MCP failed to initialize: ${message}`);
		}
	}

	private _publishIDEState(): void {
		const mapping = this.logicalRuntimeNameByContext.get(IDE_MCP_CONTEXT) ?? {};
		const mcpServerOfName: MCPServerOfName = {};
		for (const [logicalName, runtimeName] of Object.entries(mapping)) {
			const server = this.runtimeServerOfName[runtimeName];
			if (server) mcpServerOfName[logicalName] = server;
		}
		for (const name of this.builtinNames) {
			const server = this.runtimeServerOfName[name];
			if (server) mcpServerOfName[name] = server;
		}
		const disabledTools = this._readDisabledTools();
		const disabledToolsOfName: Record<string, string[]> = {};
		for (const logicalName of Object.keys(mcpServerOfName)) {
			const disabled = disabledTools[mapping[logicalName] ?? logicalName];
			if (disabled?.length) disabledToolsOfName[logicalName] = disabled;
		}
		this.state = {
			...this.state,
			mcpServerOfName,
			scopeOfName: { ...(this.scopeOfNameByContext.get(IDE_MCP_CONTEXT) ?? {}) },
			projectFolderOfName: { ...(this.projectFolderOfNameByContext.get(IDE_MCP_CONTEXT) ?? {}) },
			isOnOfName: { ...(this.isOnOfNameByContext.get(IDE_MCP_CONTEXT) ?? {}) },
			disabledToolsOfName,
		};
		this._onDidChangeState.fire();
	}

	private readonly _setRuntimeMCPServerState = async (serverName: string, newServer: MCPServer | undefined) => {
		if (newServer === undefined) {
			delete this.runtimeServerOfName[serverName];
		} else {
			this.runtimeServerOfName[serverName] = newServer;
		}
		this._publishIDEState();
	}

	private _setHasError(problem: string | undefined): void {
		this.runtimeProblem = problem;
		this._publishProblems();
	}

	private _publishProblems(): void {
		const error = [...this.configProblems, ...(this.runtimeProblem ? [this.runtimeProblem] : [])].join('\n') || undefined;
		if (error === this.state.error) { return; }
		this.state = { ...this.state, error };
		this._onDidChangeState.fire();
	}

	private _scheduleRefresh(): void {
		this.refreshDelayer.trigger(() => this._refreshMCPServers()).catch(err => console.error('Error refreshing MCP servers:', err));
	}

	// Create the file/directory if it doesn't exist
	private async _createMCPConfigFile(mcpConfigUri: URI): Promise<void> {
		await this.fileService.createFile(mcpConfigUri.with({ path: mcpConfigUri.path }));
		const buffer = VSBuffer.fromString(MCP_CONFIG_SAMPLE_STRING);
		await this.fileService.writeFile(mcpConfigUri, buffer);
	}


	// Holds the current per-file config watchers. Replaced wholesale on workspace-folder
	// changes so the new project config file is watched and stale handles are released.
	private readonly _configWatcherStore = this._register(new DisposableStore());

	private async _addMCPConfigFileWatcher(): Promise<void> {
		this._refreshMCPConfigFileWatchers();
	}

	private async _refreshMCPConfigFileWatchers(): Promise<void> {
		this._configWatcherStore.clear();
		// Watch user + IDE projects + every configured agent workspace project.
		const userUri = await this._getMCPConfigFilePath('user');
		const projectUris = await this._getEveryProjectMCPConfigUri();
		const watched = [userUri, ...projectUris].filter((u): u is URI => !!u);
		for (const uri of watched) {
			this._configWatcherStore.add(this.fileService.watch(uri));
		}

		this._configWatcherStore.add(this.fileService.onDidFilesChange(e => {
			const changed = watched.some(uri => e.contains(uri));
			if (changed) { this._scheduleRefresh(); }
		}));
	}

	private _getAgentProjectUrisByContext(): Map<string, URI[]> {
		const result = new Map<string, URI[]>();
		const raw = this.storageService.get(AGENT_PROJECT_WORKSPACES_STORAGE_KEY, StorageScope.APPLICATION);
		const state = parseAgentWorkspaceState(raw);
		result.set(agentMcpContext(null), []);
		for (const [workspaceId, workspace] of Object.entries(state.workspaces)) {
			const uris: URI[] = [];
			for (const folder of workspace.folders) {
				try { uris.push(...PROJECT_CONFIG_DIRS.map(dir => URI.joinPath(URI.parse(folder.uri), dir, MCP_CONFIG_FILE_NAME))); } catch { /* skip */ }
			}
			result.set(agentMcpContext(workspaceId), uris);
		}
		return result;
	}

	private async _getEveryProjectMCPConfigUri(): Promise<URI[]> {
		const all = [...await this._getAllProjectMCPConfigUris()];
		for (const uris of this._getAgentProjectUrisByContext().values()) all.push(...uris);
		const seen = new Set<string>();
		return all.filter(uri => {
			const key = uri.toString();
			if (seen.has(key)) return false;
			seen.add(key);
			return true;
		});
	}

	// Client-side functions

	public hasWorkspaceFolder(): boolean {
		return this.workspaceContextService.getWorkspace().folders.length > 0;
	}

	public async revealMCPConfigFile(scope: MCPScope = 'user', projectFolderUri?: string): Promise<void> {
		try {
			let mcpConfigUri = await this._getMCPConfigFilePath(scope, projectFolderUri);
			if (!mcpConfigUri) return;
			// Create-on-reveal for project scope so the user gets an editable file.
			if (scope === 'project' && !(await this._configFileExists(mcpConfigUri))) {
				await this._createMCPConfigFile(mcpConfigUri);
			}
			await this.editorService.openEditor({
				resource: mcpConfigUri,
				options: {
					pinned: true,
					revealIfOpened: true,
				}
			});
		} catch (error) {
			console.error('Error opening MCP config file:', error);
		}
	}

	public getMCPTools(agentWorkspaceId?: string | null): InternalToolInfo[] | undefined {
		const allTools: InternalToolInfo[] = []
		const context = agentWorkspaceId === undefined ? IDE_MCP_CONTEXT : agentMcpContext(agentWorkspaceId);
		const mapping = this.logicalRuntimeNameByContext.get(context) ?? {};
		const servers: [logicalName: string, runtimeName: string][] = [...Object.entries(mapping), ...[...this.builtinNames].map((name): [string, string] => [name, name])];
		const disabledTools = this._readDisabledTools();
		for (const [serverName, runtimeName] of servers) {
			for (const tool of this.runtimeServerOfName[runtimeName]?.tools ?? []) {
				if (disabledTools[runtimeName]?.includes(removeMCPToolNamePrefix(tool.name))) continue;
				const inputSchema = toProviderSchema(tool.inputSchema);
				allTools.push({
					description: tool.description || '',
					params: Object.fromEntries(Object.entries(inputSchema.properties ?? {}).map(([name, property]) => [name, { description: property.description ?? '' }])),
					inputSchema,
					name: tool.name,
					mcpServerName: serverName,
					annotations: tool.annotations,
				})
			}
		}
		if (allTools.length === 0) return undefined
		return allTools
	}

	// ---- tools turned off by the user ---------------------------------------------------

	private _readDisabledTools(): Record<string, string[] | undefined> {
		try {
			return JSON.parse(this.storageService.get(DISABLED_TOOLS_KEY, StorageScope.APPLICATION) ?? '{}');
		} catch {
			return {};
		}
	}

	private _runtimeNameOf(serverName: string): string {
		return this.logicalRuntimeNameByContext.get(IDE_MCP_CONTEXT)?.[serverName] ?? serverName;
	}

	private _plainToolName(serverName: string, toolName: string): string {
		const isPrefixed = this.runtimeServerOfName[this._runtimeNameOf(serverName)]?.tools?.some(tool => tool.name === toolName);
		return isPrefixed ? removeMCPToolNamePrefix(toolName) : toolName;
	}

	isToolEnabled(serverName: string, toolName: string): boolean {
		return !this._readDisabledTools()[this._runtimeNameOf(serverName)]?.includes(this._plainToolName(serverName, toolName));
	}

	setToolEnabled(serverName: string, toolName: string, enabled: boolean): void {
		const all = this._readDisabledTools();
		const runtimeName = this._runtimeNameOf(serverName);
		const plainName = this._plainToolName(serverName, toolName);
		const others = (all[runtimeName] ?? []).filter(name => name !== plainName);
		const next = enabled ? others : [...others, plainName];
		if (next.length > 0) { all[runtimeName] = next; } else { delete all[runtimeName]; }
		this.storageService.store(DISABLED_TOOLS_KEY, JSON.stringify(all), StorageScope.APPLICATION, StorageTarget.MACHINE);
		this._publishIDEState();
	}

	// Returns the config file URI for the given scope, or undefined if unavailable
	// (project scope with no workspace folder open).
	private async _getMCPConfigFilePath(scope: MCPScope, projectFolderUri?: string): Promise<URI | undefined> {
		if (scope === 'user') {
			const appName = this.productService.dataFolderName
			const userHome = await this.pathService.userHome();
			return URI.joinPath(userHome, appName, MCP_CONFIG_FILE_NAME)
		}
		if (projectFolderUri) {
			try { return URI.joinPath(URI.parse(projectFolderUri), '.orbit', MCP_CONFIG_FILE_NAME); } catch { return undefined; }
		}
		// project scope: <first IDE workspace folder>/.orbit/mcp.json
		const folders = this.workspaceContextService.getWorkspace().folders;
		if (folders.length === 0) return undefined;
		return URI.joinPath(folders[0].uri, '.orbit', MCP_CONFIG_FILE_NAME);
	}

	private async _configFileExists(mcpConfigUri: URI): Promise<boolean> {
		try {
			await this.fileService.stat(mcpConfigUri);
			return true;
		} catch (error) {
			return false;
		}
	}


	/** Reads one file for an edit by the user interface. Throws rather than letting a broken file be overwritten. */
	private async _readConfigForEdit(uri: URI): Promise<MCPConfigFileJSON> {
		if (!(await this._configFileExists(uri))) return { mcpServers: {} };
		const contents = (await this.fileService.readFile(uri)).value.toString();
		const { config, problems } = parseMcpConfig(contents);
		if (!config) throw new Error(`${uri.fsPath} cannot be changed because it is not valid: ${problems[0]} Fix the file first.`);
		// Keep entries and keys that Orbit does not understand.
		const raw = contents.trim() ? parse(contents, undefined, { allowTrailingComma: true }) : {};
		return { ...raw, mcpServers: { ...raw.mcpServers } };
	}

	private async _parseMCPConfigFileAtUri(uri: URI, problems: string[]): Promise<MCPConfigFileJSON | null> {
		let contents: string;
		try {
			contents = (await this.fileService.readFile(uri)).value.toString();
		} catch {
			this.lastGoodConfig.delete(uri.toString());
			return null; // no such file
		}
		const { config, problems: found } = parseMcpConfig(contents);
		problems.push(...found.map(problem => `${uri.fsPath}: ${problem}`));
		if (config) this.lastGoodConfig.set(uri.toString(), config);
		return config ?? this.lastGoodConfig.get(uri.toString()) ?? null;
	}

	/** All IDE project-scope mcp.json URIs. Agent contexts are loaded separately. */
	private async _getAllProjectMCPConfigUris(): Promise<URI[]> {
		const uris: URI[] = [];
		const seen = new Set<string>();
		const push = (uri: URI) => {
			const key = uri.toString().toLowerCase();
			if (seen.has(key)) {
				return;
			}
			seen.add(key);
			uris.push(uri);
		};

		for (const folder of this.workspaceContextService.getWorkspace().folders) {
			for (const dir of PROJECT_CONFIG_DIRS) push(URI.joinPath(folder.uri, dir, MCP_CONFIG_FILE_NAME));
		}
		return uris;
	}

	// Merge user + all project mcp.json files (agent multi-root). Later project files win on name collision.
	// Tracks which workspace-folder URI contributed each project server so the UI
	// can attribute a server to its source folder in a multi-root workspace. #9.
	private async _loadMergedConfig(projectUris: URI[], problems: string[]): Promise<{
		merged: MCPConfigFileJSON,
		scopeOfName: { [name: string]: MCPScope },
		projectFolderOfName: { [name: string]: string | undefined },
	}> {
		const userUri = await this._getMCPConfigFilePath('user');
		const userConfig = userUri ? await this._parseMCPConfigFileAtUri(userUri, problems) : null;
		const projects: Array<{ config: MCPConfigFileJSON | null; folderUri: string }> = [];
		for (const uri of projectUris) {
			const folderUri = dirname(dirname(uri));
			const trust = await this.workspaceTrustService.getUriTrustInfo(folderUri);
			// Project MCP configuration is executable. Never even merge it into the
			// agent-visible registry unless its exact source folder is trusted.
			const projectConfig = trust.trusted ? await this._parseMCPConfigFileAtUri(uri, problems) : null;
			projects.push({ config: projectConfig, folderUri: folderUri.toString() });
		}
		const { mcpServers, scopeOfName, projectFolderOfName } = mergeMcpConfigsForProjects(userConfig, projects);
		return { merged: { mcpServers }, scopeOfName, projectFolderOfName };
	}

	// ---- workspace-scoped enable map (project servers) --------------------------------

	private _readProjectApprovalMap(): Record<string, string> {
		try {
			const raw = this.storageService.get(PROJECT_MCP_APPROVALS_KEY, StorageScope.APPLICATION);
			if (!raw) return {};
			const parsed = JSON.parse(raw) as Record<string, unknown>;
			return Object.fromEntries(Object.entries(parsed).filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
		} catch {
			return {};
		}
	}

	private _writeProjectApprovalMap(map: Record<string, string>): void {
		this.storageService.store(PROJECT_MCP_APPROVALS_KEY, JSON.stringify(map), StorageScope.APPLICATION, StorageTarget.MACHINE);
	}

	// Builds the combined enable map: user servers from settings, project servers
	// from workspace storage (default on).
	private async _buildIsOnOfName(
		config: MCPConfigFileJSON,
		scopeOfName: { [name: string]: MCPScope },
		projectFolderOfName: { [name: string]: string | undefined },
	): Promise<{ enabled: Record<string, boolean>; projectFingerprints: Record<string, string> }> {
		const approvals = this._readProjectApprovalMap();
		const isOnOfName: { [name: string]: boolean } = {};
		const projectFingerprints: Record<string, string> = {};
		for (const [name, scope] of Object.entries(scopeOfName)) {
			if (scope === 'project') {
				const folderUri = projectFolderOfName[name];
				const entry = config.mcpServers[name];
				if (!folderUri || !entry) {
					isOnOfName[name] = false;
					continue;
				}
				const fingerprint = await fingerprintProjectMcpServer(folderUri, name, entry);
				projectFingerprints[name] = fingerprint;
				isOnOfName[name] = approvals[projectMcpApprovalKey(folderUri, name)] === fingerprint;
			} else {
				isOnOfName[name] = this.voidSettingsService.state.mcpUserStateOfName[name]?.isOn ?? true;
			}
		}
		return { enabled: isOnOfName, projectFingerprints };
	}

	/** Reads every configuration file and tells the main process which servers this window wants. */
	private _refreshMCPServers(): Promise<void> {
		return this.refreshQueue.queue(() => this._doRefreshMCPServers());
	}

	private async _doRefreshMCPServers(): Promise<void> {
		const problems: string[] = [];
		const userHome = (await this.pathService.userHome()).fsPath;
		const contexts = new Map<string, URI[]>();
		contexts.set(IDE_MCP_CONTEXT, await this._getAllProjectMCPConfigUris());
		for (const [context, uris] of this._getAgentProjectUrisByContext()) contexts.set(context, uris);

		const servers: MCPServersOfWindow = {};
		const nextMappings = new Map<string, Record<string, string>>();
		const nextScopes = new Map<string, Record<string, MCPScope>>();
		const nextFolders = new Map<string, Record<string, string | undefined>>();
		const nextEnabled = new Map<string, Record<string, boolean>>();
		const nextProjectFingerprints = new Map<string, Record<string, string>>();
		for (const [context, projectUris] of contexts) {
			const { merged, scopeOfName, projectFolderOfName } = await this._loadMergedConfig(projectUris, problems);
			const logicalToRuntime: Record<string, string> = {};
			const { enabled: logicalEnabled, projectFingerprints } = await this._buildIsOnOfName(merged, scopeOfName, projectFolderOfName);
			for (const [logicalName, entry] of Object.entries(merged.mcpServers)) {
				// `${workspaceFolder}` in a user entry means the project that is open, so such a server runs per project.
				const usesFolder = JSON.stringify(entry).includes('${workspaceFolder');
				const folderUri = projectFolderOfName[logicalName] ?? (usesFolder && projectUris.length ? dirname(dirname(projectUris[0])).toString() : undefined);
				const runtimeName = folderUri ? runtimeProjectName(folderUri, logicalName) : runtimeUserName(logicalName);
				const folderPath = folderUri ? URI.parse(folderUri).fsPath : undefined;
				const { entry: expanded } = expandMcpVariables(entry, name => {
					switch (name) {
						case 'workspaceFolder': return folderPath;
						case 'workspaceFolderBasename': return folderPath?.split(/[\\/]/).filter(Boolean).pop();
						case 'userHome': return userHome;
						case 'pathSeparator': case '/': return sep;
						default: return undefined; // `${env:NAME}` is filled in by the main process
					}
				});
				logicalToRuntime[logicalName] = runtimeName;
				servers[runtimeName] = {
					entry: scopeOfName[logicalName] === 'project' && !expanded.url && folderPath ? { ...expanded, cwd: expanded.cwd ?? folderPath } : expanded,
					isOn: logicalEnabled[logicalName] ?? true,
				};
			}
			nextMappings.set(context, logicalToRuntime);
			nextScopes.set(context, scopeOfName);
			nextFolders.set(context, projectFolderOfName);
			nextEnabled.set(context, logicalEnabled);
			nextProjectFingerprints.set(context, projectFingerprints);
		}

		const oldUserNames = Object.entries(this.state.scopeOfName).filter(([, scope]) => scope === 'user').map(([name]) => name);
		const ideScopes = nextScopes.get(IDE_MCP_CONTEXT) ?? {};
		const newUserNames = Object.entries(ideScopes).filter(([, scope]) => scope === 'user').map(([name]) => name);
		const addedLogicalUserNames = newUserNames.filter(name => !oldUserNames.includes(name));
		const removedLogicalUserNames = oldUserNames.filter(name => !newUserNames.includes(name));

		this.logicalRuntimeNameByContext.clear();
		this.scopeOfNameByContext.clear();
		this.projectFolderOfNameByContext.clear();
		this.isOnOfNameByContext.clear();
		this.projectFingerprintOfNameByContext.clear();
		for (const [key, value] of nextMappings) this.logicalRuntimeNameByContext.set(key, value);
		for (const [key, value] of nextScopes) this.scopeOfNameByContext.set(key, value);
		for (const [key, value] of nextFolders) this.projectFolderOfNameByContext.set(key, value);
		for (const [key, value] of nextEnabled) this.isOnOfNameByContext.set(key, value);
		for (const [key, value] of nextProjectFingerprints) this.projectFingerprintOfNameByContext.set(key, value);
		this._publishIDEState();

		// set isOn to any new USER servers in the config (project enable lives in workspace storage)
		const addedUserStateOfName: MCPUserStateOfName = {}
		for (const name of addedLogicalUserNames) {
			addedUserStateOfName[name] = { isOn: true }
		}
		await this.voidSettingsService.addMCPUserStateOfNames(addedUserStateOfName);

		// delete isOn for any user servers that no longer show up in the config
		await this.voidSettingsService.removeMCPUserStateOfNames(removedLogicalUserNames);

		for (const [name, { entry }] of Object.entries(this.sentServers)) {
			if (entry.url && String(servers[name]?.entry.url ?? '') !== String(entry.url)) {
				void this.channel.call('forgetSignIn', { serverName: name, url: String(entry.url) });
			}
			if (!(name in servers)) delete this.runtimeServerOfName[name];
		}
		this.configProblems = problems.filter((problem, i) => problems.indexOf(problem) === i);
		this._publishProblems();
		if (equals(servers, this.sentServers)) { return; }
		this.sentServers = servers;
		await this.channel.call('setServers', servers);
	}

	stringifyResult(result: RawMCPToolCall): string {
		let toolResultStr: string
		if (result.event === 'text') {
			toolResultStr = result.text
		} else if (result.event === 'image') {
			toolResultStr = result.text?.trim()
				? result.text
				: `[Image: ${result.image.mimeType}]`
		} else if (result.event === 'audio') {
			toolResultStr = `[Audio content]`
		} else if (result.event === 'resource') {
			toolResultStr = `[Resource content]`
		} else {
			toolResultStr = JSON.stringify(result)
		}
		return toolResultStr
	}

	// toggle MCP server and persist isOn in the right store for its scope
	public async toggleServerIsOn(serverName: string, isOn: boolean): Promise<void> {
		const scope = this.state.scopeOfName[serverName] ?? 'user';
		if (scope === 'project') {
			const folderUri = this.state.projectFolderOfName[serverName];
			const fingerprint = this.projectFingerprintOfNameByContext.get(IDE_MCP_CONTEXT)?.[serverName];
			if (!folderUri || !fingerprint) {
				throw new Error(`Cannot enable project MCP server "${serverName}" without a trusted source folder and current configuration fingerprint.`);
			}
			const map = this._readProjectApprovalMap();
			const key = projectMcpApprovalKey(folderUri, serverName);
			if (isOn) map[key] = fingerprint;
			else delete map[key];
			this._writeProjectApprovalMap(map);
		} else {
			await this.voidSettingsService.setMCPServerState(serverName, { isOn });
		}
		const hadFailed = this.state.mcpServerOfName[serverName]?.status === 'error';
		await this._refreshMCPServers();
		if (isOn && hadFailed) await this.channel.call('restartServer', { serverName: this._runtimeNameOf(serverName) });
	}

	// ---- config file mutation (marketplace + Add dialog) ------------------------------

	/** The file that defines a server. New project servers go to `.orbit/mcp.json`. */
	private async _configFileOf(name: string, scope: MCPScope, projectFolderUri?: string): Promise<URI> {
		const preferred = await this._getMCPConfigFilePath(scope, projectFolderUri);
		if (!preferred) throw new Error(`No ${scope} MCP config path available (open a workspace folder first).`);
		if (scope === 'project' && !(await this._readConfigForEdit(preferred)).mcpServers[name]) {
			const cursorFile = URI.joinPath(dirname(dirname(preferred)), '.cursor', MCP_CONFIG_FILE_NAME);
			const cursorConfig = await this._parseMCPConfigFileAtUri(cursorFile, []);
			if (cursorConfig?.mcpServers[name]) return cursorFile;
		}
		return preferred;
	}

	private async _writeConfig(uri: URI, json: MCPConfigFileJSON): Promise<void> {
		const buffer = VSBuffer.fromString(JSON.stringify(json, null, 2));
		await this.fileService.writeFile(uri, buffer);
		await this._refreshMCPServers();
	}

	public async serverExists(name: string, scope: MCPScope, projectFolderUri?: string): Promise<boolean> {
		const uri = await this._getMCPConfigFilePath(scope, projectFolderUri);
		return !!uri && !!(await this._parseMCPConfigFileAtUri(uri, []))?.mcpServers[name];
	}

	public async addMCPServer(name: string, entry: MCPConfigFileEntryJSON, scope: MCPScope, projectFolderUri?: string): Promise<void> {
		const uri = await this._getMCPConfigFilePath(scope, projectFolderUri);
		if (!uri) throw new Error(`No ${scope} MCP config path available (open a workspace folder first).`);
		const json = await this._readConfigForEdit(uri);
		json.mcpServers[name] = entry;
		await this._writeConfig(uri, json);
	}

	public async updateMCPServer(name: string, entry: MCPConfigFileEntryJSON, scope: MCPScope, projectFolderUri?: string): Promise<void> {
		const uri = await this._configFileOf(name, scope, projectFolderUri);
		const json = await this._readConfigForEdit(uri);
		json.mcpServers[name] = entry;
		await this._writeConfig(uri, json);
	}

	public async removeMCPServer(name: string, scope: MCPScope, projectFolderUri?: string): Promise<MCPConfigFileEntryJSON | undefined> {
		const uri = await this._configFileOf(name, scope, projectFolderUri);
		const json = await this._readConfigForEdit(uri);
		const removed = json.mcpServers[name];
		if (!removed) return undefined;
		delete json.mcpServers[name];
		// Remove the exact folder/name approval so a later re-add always starts
		// disabled, even if it happens to recreate the old configuration.
		if (scope === 'project') {
			const map = this._readProjectApprovalMap();
			delete map[projectMcpApprovalKey(dirname(dirname(uri)).toString(), name)];
			this._writeProjectApprovalMap(map);
		}
		await this._writeConfig(uri, json);
		return removed;
	}


	public async authenticateMCPServer(serverName: string): Promise<{ ok: boolean; error?: string }> {
		if (this.state.isOnOfName[serverName] !== true) {
			return { ok: false, error: 'Enable this MCP server before authenticating it.' };
		}
		const runtimeName = this.logicalRuntimeNameByContext.get(IDE_MCP_CONTEXT)?.[serverName] ?? serverName;
		// Reflect the in-flight state immediately; the channel will emit the final state.
		this._setRuntimeMCPServerState(runtimeName, { status: 'loading', tools: [] });
		try {
			const result = await this.channel.call<{ ok: boolean; error?: string }>('authenticateMCPServer', { serverName: runtimeName });
			return result ?? { ok: false, error: 'Authentication failed.' };
		} catch (err) {
			return { ok: false, error: `${err}` };
		}
	}

	public async callMCPTool(toolData: MCPToolCallParams, token?: CancellationToken, agentWorkspaceId?: string | null): Promise<{ result: RawMCPToolCall }> {
		const context = agentWorkspaceId === undefined ? IDE_MCP_CONTEXT : agentMcpContext(agentWorkspaceId);
		const runtimeName = this.logicalRuntimeNameByContext.get(context)?.[toolData.serverName] ?? toolData.serverName;
		const schema = this.runtimeServerOfName[runtimeName]?.tools?.find(tool => tool.name === toolData.toolName)?.inputSchema;
		const params = coerceMcpArguments(toolData.params, toProviderSchema(schema));
		const result = await this.channel.call<RawMCPToolCall>('callTool', { ...toolData, params, serverName: runtimeName }, token);
		if (result.event === 'error') {
			throw new Error(result.text)
		}
		return { result };
	}
}

registerSingleton(IMCPService, MCPService, InstantiationType.Eager);
