/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import { RunOnceScheduler } from '../../../../base/common/async.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { basename, relativePath } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { INativeEnvironmentService } from '../../../../platform/environment/common/environment.js';
import { FileOperationError, FileOperationResult, IFileService, IFileStat } from '../../../../platform/files/common/files.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { IWorkspaceTrustManagementService } from '../../../../platform/workspace/common/workspaceTrust.js';
import { ChatMessage } from '../common/chatThreadServiceTypes.js';
import { ancestorFolders, formatRules, MAX_RULE_FILE_BYTES, parseRuleFile, plainRule, ProjectRule, RuleLocation, SelectedRules, selectRules } from '../common/projectRules.js';

export interface IProjectRulesService {
	readonly _serviceBrand: undefined;
	/** Rules for a chat request, chosen from the files the conversation has touched. Defaults to this window's folders. */
	getInstructions(opts: { folderPaths?: readonly string[]; chatMessages?: readonly ChatMessage[] }): Promise<string>;
	/** Rules that always apply to this window's folders, from the last load. For callers that cannot wait. */
	getAlwaysInstructions(): string;
}

export const IProjectRulesService = createDecorator<IProjectRulesService>('orbitProjectRulesService');

const RULE_FOLDERS = ['.cursor/rules', '.orbit/rules'];
const MEMORY_FILES = ['AGENTS.md', 'CLAUDE.md'];
const ROOT_FILES = ['.cursorrules', '.orbitrules', ...MEMORY_FILES];
const RULES_PATH = /(^|\/)(AGENTS\.md|CLAUDE\.md|\.cursorrules|\.orbitrules|\.(cursor|orbit)(\/rules(\/.*)?)?)$/;

const MAX_FILES_PER_FOLDER = 200;
const MAX_FOLDER_DEPTH = 4;
const MAX_NESTED_FOLDERS = 60;
/** File events clear the cache; this bounds staleness for folders nothing watches, like a worktree. */
const CACHE_MS = 5_000;

/** Whether files in `folder` may instruct the agent. The Agents window also works on folders outside this window. */
export const isFolderTrusted = async (folder: URI, workspaceContextService: IWorkspaceContextService, trustService: IWorkspaceTrustManagementService): Promise<boolean> =>
	workspaceContextService.getWorkspaceFolder(folder)
		? trustService.isWorkspaceTrusted()
		: (await trustService.getUriTrustInfo(folder)).trusted;

/** The files a conversation is about: attachments, and files the agent read, searched or edited. */
const contextUrisOf = (messages: readonly ChatMessage[]): URI[] => {
	const uris: URI[] = [];
	for (const m of messages) {
		if (m.role === 'user') {
			for (const s of m.selections ?? []) {
				if (s.type !== 'BrowserElement') { uris.push(URI.revive(s.uri)); }
			}
		} else if (m.role === 'tool' && m.type !== 'invalid_params') {
			const { uri, path } = m.params as { uri?: unknown; path?: unknown };
			for (const value of [uri, path]) {
				if (value && typeof value === 'object' && 'scheme' in value) { uris.push(URI.revive(value as URI)); }
			}
		}
	}
	return uris;
};

class ProjectRulesService extends Disposable implements IProjectRulesService {
	declare readonly _serviceBrand: undefined;

	private readonly cache = new Map<string, { at: number; rules: Promise<ProjectRule[]> }>();
	private alwaysInstructions = '';
	private readonly refreshScheduler = this._register(new RunOnceScheduler(() => this.refreshAlwaysInstructions(), 300));

	constructor(
		@IFileService private readonly fileService: IFileService,
		@INativeEnvironmentService private readonly environmentService: INativeEnvironmentService,
		@IWorkspaceContextService private readonly workspaceContextService: IWorkspaceContextService,
		@IWorkspaceTrustManagementService private readonly trustService: IWorkspaceTrustManagementService,
		@ILogService private readonly logService: ILogService,
	) {
		super();
		const reset = () => {
			this.cache.clear();
			this.refreshScheduler.schedule();
		};
		this._register(this.trustService.onDidChangeTrust(reset));
		this._register(this.workspaceContextService.onDidChangeWorkspaceFolders(reset));
		this._register(this.fileService.onDidFilesChange(e => {
			if ([...e.rawAdded, ...e.rawUpdated, ...e.rawDeleted].some(uri => RULES_PATH.test(uri.path))) { reset(); }
		}));
		this.refreshScheduler.schedule(0);
	}

	async getInstructions({ folderPaths, chatMessages = [] }: { folderPaths?: readonly string[]; chatMessages?: readonly ChatMessage[] }): Promise<string> {
		try {
			const folders = folderPaths?.map(p => URI.file(p)) ?? this.workspaceContextService.getWorkspace().folders.map(f => f.uri);
			return formatRules(await this.select(folders, contextUrisOf(chatMessages)));
		} catch (error) {
			// A broken rules folder must not stop the chat.
			this.logService.error('[ProjectRules] Could not load rules', error);
			return '';
		}
	}

	getAlwaysInstructions(): string {
		return this.alwaysInstructions;
	}

	private async refreshAlwaysInstructions(): Promise<void> {
		try {
			const { active } = await this.select(this.workspaceContextService.getWorkspace().folders.map(f => f.uri), []);
			this.alwaysInstructions = formatRules({ active, requestable: [] });
		} catch (error) {
			this.logService.error('[ProjectRules] Could not load rules', error);
		}
	}

	private async select(folders: readonly URI[], contextUris: readonly URI[]): Promise<SelectedRules> {
		const allPaths: string[] = [];
		const perFolder = await Promise.all(folders.map(async folder => {
			const paths = contextUris.map(uri => relativePath(folder, uri)).filter((p): p is string => !!p && !p.startsWith('..'));
			allPaths.push(...paths);
			if (!await isFolderTrusted(folder, this.workspaceContextService, this.trustService)) {
				return { active: [], requestable: [] };
			}
			const isMultiRoot = folders.length > 1;
			const rules = await Promise.all([
				this.cached(`root ${folder}`, () => this.loadRoot(folder, isMultiRoot)),
				...ancestorFolders(paths).slice(0, MAX_NESTED_FOLDERS).map(scope =>
					this.cached(`nested ${folder} ${scope}`, () => this.loadScope(folder, scope, MEMORY_FILES, isMultiRoot))),
			]);
			return selectRules(rules.flat(), paths);
		}));
		const userFolder = URI.joinPath(this.environmentService.userHome, '.orbit', 'rules');
		const user = selectRules(await this.cached('user', () => this.loadRulesFolder(userFolder, uri => ({ path: uri.fsPath, filePath: uri.fsPath, source: 'user', scope: '' }))), allPaths);
		return {
			active: [user, ...perFolder].flatMap(s => s.active),
			requestable: [user, ...perFolder].flatMap(s => s.requestable),
		};
	}

	private cached(key: string, load: () => Promise<ProjectRule[]>): Promise<ProjectRule[]> {
		const hit = this.cache.get(key);
		if (hit && Date.now() - hit.at < CACHE_MS) {
			return hit.rules;
		}
		const rules = load();
		this.cache.set(key, { at: Date.now(), rules });
		return rules;
	}

	private loadRoot(folder: URI, isMultiRoot: boolean): Promise<ProjectRule[]> {
		return this.loadScope(folder, '', ROOT_FILES, isMultiRoot);
	}

	private async loadScope(folder: URI, scope: string, fileNames: readonly string[], isMultiRoot: boolean): Promise<ProjectRule[]> {
		const base = scope ? URI.joinPath(folder, scope) : folder;
		const locate = (uri: URI): RuleLocation => {
			const path = relativePath(folder, uri) ?? uri.path;
			return { path: isMultiRoot ? `${basename(folder)}/${path}` : path, filePath: uri.fsPath, source: 'project', scope };
		};
		const [folders, files] = await Promise.all([
			Promise.all(RULE_FOLDERS.map(f => this.loadRulesFolder(URI.joinPath(base, f), locate))),
			Promise.all(fileNames.map(async name => {
				const uri = URI.joinPath(base, name);
				const content = await this.read(uri);
				return content === undefined ? undefined : { name, rule: plainRule(content, locate(uri)) };
			})),
		]);
		const found = files.filter(f => !!f);
		// A CLAUDE.md that only imports AGENTS.md adds nothing.
		const hasAgents = found.some(f => f.name === 'AGENTS.md' && f.rule);
		const memory = found.filter(f => !(hasAgents && f.name === 'CLAUDE.md' && f.rule?.body === '@AGENTS.md')).map(f => f.rule);
		return [...memory.filter(r => !!r), ...folders.flat()];
	}

	private async loadRulesFolder(folder: URI, locate: (uri: URI) => RuleLocation, depth = 0): Promise<ProjectRule[]> {
		let stat: IFileStat;
		try {
			stat = await this.fileService.resolve(folder);
		} catch {
			return []; // most folders have no rules
		}
		const children = [...stat.children ?? []].sort((a, b) => a.name.localeCompare(b.name)).slice(0, MAX_FILES_PER_FOLDER);
		const loaded = await Promise.all(children.map(async child => {
			if (child.isDirectory) {
				return depth < MAX_FOLDER_DEPTH && !child.isSymbolicLink ? this.loadRulesFolder(child.resource, locate, depth + 1) : [];
			}
			if (!/\.mdc?$/i.test(child.name)) {
				return [];
			}
			const content = await this.read(child.resource);
			const rule = content === undefined ? undefined : parseRuleFile(content, locate(child.resource));
			return rule ? [rule] : [];
		}));
		return loaded.flat();
	}

	private async read(uri: URI): Promise<string | undefined> {
		try {
			return (await this.fileService.readFile(uri, { limits: { size: MAX_RULE_FILE_BYTES } })).value.toString();
		} catch (error) {
			if (!(error instanceof FileOperationError && error.fileOperationResult === FileOperationResult.FILE_NOT_FOUND)) {
				this.logService.warn(`[ProjectRules] Skipped ${uri.fsPath}: ${error instanceof Error ? error.message : error}`);
			}
			return undefined;
		}
	}
}

registerSingleton(IProjectRulesService, ProjectRulesService, InstantiationType.Delayed);
