import { raceTimeout, SequencerByKey } from '../../../../base/common/async.js'
import { CancellationTokenSource } from '../../../../base/common/cancellation.js'
import { URI } from '../../../../base/common/uri.js'
import { basename, dirname, isEqual, isEqualOrParent } from '../../../../base/common/resources.js'
import { IFileService } from '../../../../platform/files/common/files.js'
import { IMainProcessService } from '../../../../platform/ipc/common/mainProcessService.js'
import { ICommandService } from '../../../../platform/commands/common/commands.js'
import { ILanguageService } from '../../../../editor/common/languages/language.js'
import { IExtensionService } from '../../../services/extensions/common/extensions.js'
import { EndOfLinePreference } from '../../../../editor/common/model.js'
import { EncodingMode, ITextFileService } from '../../../services/textfile/common/textfiles.js'

import { registerSingleton, InstantiationType } from '../../../../platform/instantiation/common/extensions.js'
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js'
import { ILogService } from '../../../../platform/log/common/log.js'
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js'
import { QueryBuilder } from '../../../services/search/common/queryBuilder.js'
import { ISearchService } from '../../../services/search/common/search.js'
import { IEditCodeService } from './editCodeServiceInterface.js'
import { ITerminalToolService } from './terminalToolService.js'
import { LintErrorItem, LintResult, BuiltinToolCallParams, IToolsService, ValidateBuiltinParams, CallBuiltinTool, BuiltinToolResultToString, BuiltinToolResultType } from '../common/toolsServiceTypes.js'
import { TodoWriteItem } from '../common/chatThreadServiceTypes.js'
import { IVoidModelService } from '../common/orbitModelService.js'
import { IVoidCommandBarService } from './orbitCommandBarService.js'

import { IMarkerService, MarkerSeverity } from '../../../../platform/markers/common/markers.js'
import { RawToolParamsObj } from '../common/sendLLMMessageTypes.js'
import { MIN_NOTIFY_DEBOUNCE_MS } from '../common/prompt/prompts.js'
import { extractPdfText } from '../common/pdfTextExtract.js'
import {
	assertNoParentTraversal,
	decodeFileText,
	detectTextEncoding,
	fileExtensionFromUri,
	FileLineWindow,
	formatNumberedFileLines,
	imageMimeFromExtension,
	READ_FILE_STREAM_BYTES,
	READ_IMAGE_MAX_BYTES,
	READ_PDF_MAX_BYTES,
	READ_IMAGE_EXTENSIONS,
	sliceFileLines,
	SliceFileLinesResult,
	validateReadToolParams,
} from '../common/readFileToolHelpers.js'
import { updatePlanSection, addTodoToChecklist, markTodoComplete, isValidSectionName, PlanSection, injectOverviewIntoPlan, validateTodos, TodoItem as PlanTodoItem } from '../common/planTemplate.js'
import {
	buildPlanContentFromDraft,
	buildCreatePlanResult,
	createPlanDraftFromParams,
	isPlanFilePath,
	resolvePlanModeEditDecision,
	syncPlanChecklistToThreadTodos,
	updateDraftFromPlanContent,
} from '../common/planDraftHelpers.js'
import { planFileLock } from '../common/planFileLock.js'
import { IChatThreadService } from './chatThreadService.js'
import { IAgentProjectWorkspaceService } from './agentProjectWorkspaceService.js'
import { resolveFoldersForThread } from '../common/agentWorkspaceContext.js'

import { encodeBase64, VSBuffer } from '../../../../base/common/buffer.js'
import { IVoidSettingsService } from '../common/orbitSettingsService.js'
import {
	validateAwaitShellParams,
	validateShellParams,
	stringOfAwaitShellResult,
	stringOfShellResult,
	resolveShellWorkingDirectory,
} from '../common/shellToolHelpers.js'
import { Emitter } from '../../../../base/common/event.js'
import { IMetricsService } from '../common/metricsService.js'
import { ISubAgentService } from './subAgentService.js'
import { getSubAgent, listSubAgents } from '../common/subAgentRegistry.js'
import { getSkill, listSkills } from '../common/skillRegistry.js'
import {
	finalizeGlobSearchResults,
	GLOB_MTIME_SORT_CAP,
	normalizeGlobPattern,
} from '../common/globToolHelpers.js'
import {
	escapeGlob,
	formatGrepOutput,
	getEffectiveGrepHeadLimit,
	grepTypeGlobMap,
	GREP_MAX_SEARCH_RESULTS,
	GREP_TIMEOUT_MS,
	parseGrepGlobs,
	toRecursiveGlob,
	selectGrepResults,
	uriMatchesAnyGrepGlob,
	validateGrepToolParams,
} from '../common/grepToolHelpers.js'
import { validateTodoWriteItems } from '../common/todoToolHelpers.js'
import { assertNoWorkspaceSymlinkTraversal, isMissingFileError } from '../common/agentPathSecurity.js'
import { ISemanticRetrievalService } from './semanticRetrievalService.js'
import { resolveToolPath, ToolPathRoot } from '../common/toolPathHelpers.js'
import { planStrReplace } from '../common/strReplaceHelpers.js'
import { loadAgentIgnore } from '../common/agentIgnore.js'
import { parseWebFetchUrl, stringOfWebFetchResult, stringOfWebSearchResult, WEB_TOOLS_CHANNEL, WebFetchResult, WebSearchRequest, WebSearchResult } from '../common/webTools.js'
import { IFileCheckpointService } from './fileCheckpointService.js'
import { DiagnosticsWaiter } from '../common/diagnosticsWaiter.js'
import {
	ASK_QUESTION_MAX_TITLE_LENGTH,
	formatAnswersForLLM,
	validateAskQuestionItems,
} from '../common/askQuestionToolHelpers.js'

const isFalsy = (u: unknown) => {
	return !u || u === 'null' || u === 'undefined'
}

const validateStr = (argName: string, value: unknown) => {
	if (value === null) throw new Error(`Invalid LLM output: ${argName} was null.`)
	if (typeof value !== 'string') throw new Error(`Invalid LLM output format: ${argName} must be a string, but its type is "${typeof value}". Full value: ${JSON.stringify(value)}.`)
	return value
}


const MAX_LINT_CHARS = 20_000

const validateOptionalStr = (argName: string, str: unknown) => {
	if (isFalsy(str)) return null
	return validateStr(argName, str)
}


const validateNumber = (numStr: unknown, opts: { default: number | null }) => {
	if (typeof numStr === 'number')
		return numStr
	if (isFalsy(numStr)) return opts.default

	if (typeof numStr === 'string') {
		const parsedInt = Number.parseInt(numStr + '')
		if (!Number.isInteger(parsedInt)) return opts.default
		return parsedInt
	}

	return opts.default
}

const validateBoolean = (b: unknown, opts: { default: boolean }) => {
	if (typeof b === 'string') {
		if (b === 'true') return true
		if (b === 'false') return false
	}
	if (typeof b === 'boolean') {
		return b
	}
	return opts.default
}

export class ToolsService implements IToolsService {

	readonly _serviceBrand: undefined;

	public validateParams: ValidateBuiltinParams;
	public callTool: CallBuiltinTool;
	public stringOfResult: BuiltinToolResultToString;

	private readonly _onShellNotify = new Emitter<{ shellId: string; threadId: string; matchedText: string; reason: string }>();
	public readonly onShellNotify = this._onShellNotify.event;

	/** Set by chatThreadService before Shell callTool so shells can be tied to a thread. */
	public currentShellThreadId: string | null = null;

	/**
	 * Set by chatThreadService around EVERY builtin tool invocation. Workspace
	 * folder resolution must key off the EXECUTING thread, not the UI-selected
	 * thread — agent loops keep running after the user switches threads, and
	 * resolving against `state.currentThreadId` makes a background thread's
	 * Glob/Grep/Shell run against whatever thread the user is now viewing.
	 */
	public currentToolThreadId: string | null = null;

	/** Edits to one file run one after another; edits to different files, and shell commands, do not wait for each other. */
	private readonly _fileEdits = new SequencerByKey<string>();
	private readonly _diagnostics: DiagnosticsWaiter;

	// Lazily resolved to avoid a circular DI dependency:
	// ChatThreadService → ToolsService → ChatThreadService
	private _chatThreadService: IChatThreadService | null = null;
	private get chatThreadService(): IChatThreadService {
		if (!this._chatThreadService) {
			this._chatThreadService = this._instantiationService.invokeFunction(
				accessor => accessor.get(IChatThreadService)
			);
		}
		return this._chatThreadService!;
	}

	private _getCurrentThreadId(): string | null {
		return this.currentToolThreadId ?? this.chatThreadService.state.currentThreadId;
	}

	private _resolveActivePlanPath(): string | null {
		const threadId = this._getCurrentThreadId();
		if (!threadId) {
			return null;
		}
		const thread = this.chatThreadService.state.allThreads[threadId];
		if (thread?.planDraft && !thread.planDraft.savedPlanPath) {
			return null;
		}
		return thread?.linkedPlanPath ?? thread?.planDraft?.savedPlanPath ?? null;
	}

	private _isPlanMode(): boolean {
		return this.voidSettingsService.state.globalSettings.chatMode === 'plan';
	}

	private _applyPlanDraftEdit(
		threadId: string,
		mutate: (content: string) => string,
	): { lintErrors: LintErrorItem[] | null } {
		const existingDraft = this.chatThreadService.getThreadPlanDraft(threadId);
		if (!existingDraft) {
			throw new Error('No active plan draft to edit.');
		}
		const currentContent = buildPlanContentFromDraft(existingDraft);
		const updatedContent = mutate(currentContent);
		const updatedDraft = updateDraftFromPlanContent(updatedContent, existingDraft);
		this.chatThreadService.setThreadPlanDraft(threadId, updatedDraft);
		if (this._isPlanMode()) {
			const threadTodos = syncPlanChecklistToThreadTodos(updatedContent);
			this.chatThreadService.setThreadTodoList(threadId, threadTodos);
		}
		return { lintErrors: null };
	}

	private _syncPlanContentToThread(threadId: string, content: string): void {
		const threadTodos = syncPlanChecklistToThreadTodos(content);
		this.chatThreadService.setThreadTodoList(threadId, threadTodos);
		const existingDraft = this.chatThreadService.getThreadPlanDraft(threadId);
		if (existingDraft) {
			this.chatThreadService.setThreadPlanDraft(threadId, updateDraftFromPlanContent(content, existingDraft));
		}
	}

	private async _syncSavedPlanFileToThread(threadId: string, path: URI): Promise<void> {
		if (!this._isPlanMode()) {
			return;
		}
		try {
			await this.voidModelService.initializeModel(path);
			const { model } = await this.voidModelService.getModelSafe(path);
			const content = model?.getValue();
			if (content) {
				this._syncPlanContentToThread(threadId, content);
			}
		} catch {
			// non-fatal
		}
	}

	constructor(
		@IFileService fileService: IFileService,
		@IWorkspaceContextService workspaceContextService: IWorkspaceContextService,
		@ISearchService searchService: ISearchService,
		@IInstantiationService private readonly _instantiationService: IInstantiationService,
		@IVoidModelService private readonly voidModelService: IVoidModelService,
		@IEditCodeService editCodeService: IEditCodeService,
		@ITerminalToolService private readonly terminalToolService: ITerminalToolService,
		@IVoidCommandBarService private readonly commandBarService: IVoidCommandBarService,
		@IMarkerService private readonly markerService: IMarkerService,
		@IVoidSettingsService private readonly voidSettingsService: IVoidSettingsService,
		@IMetricsService private readonly _metricsService: IMetricsService,
		@ISubAgentService private readonly _subAgentService: ISubAgentService,
		@ILogService private readonly logService: ILogService,
		@ISemanticRetrievalService private readonly semanticRetrievalService: ISemanticRetrievalService,
		@IAgentProjectWorkspaceService private readonly _agentProjectWorkspaceService: IAgentProjectWorkspaceService,
		@ITextFileService private readonly _textFileService: ITextFileService,
		@ILanguageService private readonly _languageService: ILanguageService,
		@IExtensionService private readonly _extensionService: IExtensionService,
		@ICommandService private readonly _commandService: ICommandService,
		@IFileCheckpointService private readonly _fileCheckpointService: IFileCheckpointService,
		@IMainProcessService mainProcessService: IMainProcessService,
	) {
		this._diagnostics = new DiagnosticsWaiter(this.markerService);
		const webTools = mainProcessService.getChannel(WEB_TOOLS_CHANNEL);
		const queryBuilder = this._instantiationService.createInstance(QueryBuilder);

		const getEffectiveWorkspaceFolders = (): URI[] => {
			// Prefer the executing thread (set around every builtin callTool);
			// fall back to the UI-selected thread only for direct/external calls.
			const threadId = this.currentToolThreadId ?? this._getCurrentThreadId();
			const thread = threadId ? this.chatThreadService.state.allThreads[threadId] : undefined;
			if (thread && thread.agentWorkspaceId !== undefined) {
				return resolveFoldersForThread(thread.agentWorkspaceId, this._agentProjectWorkspaceService);
			}
			return workspaceContextService.getWorkspace().folders.map(f => f.uri);
		};
		const pathRoots = (): ToolPathRoot[] => {
			const nameOf = new Map(workspaceContextService.getWorkspace().folders.map(folder => [folder.uri.toString(), folder.name]));
			return getEffectiveWorkspaceFolders().map(uri => ({ uri, name: nameOf.get(uri.toString()) ?? basename(uri) }));
		};
		const pathToURI = (raw: unknown, argName: string) => resolveToolPath(raw, argName, pathRoots());

		/**
		 * Must be called synchronously at the start of a tool: `currentToolThreadId` belongs to this call
		 * only until the first await.
		 */
		const guardPaths = () => {
			const folders = getEffectiveWorkspaceFolders();
			return {
				folders,
				assertSafe: async (uri: URI, opts?: { allowMissingLeaf?: boolean; isDirectory?: boolean }) => {
					await assertNoWorkspaceSymlinkTraversal(uri, folders, candidate => fileService.stat(candidate), opts?.allowMissingLeaf);
					const hiddenBy = (await loadAgentIgnore(fileService, folders))(uri, opts?.isDirectory);
					if (hiddenBy) throw new Error(`${uri.fsPath} is hidden from the agent by ${hiddenBy}. Do not try to read or change it another way.`);
				},
			};
		};
		const notFoundMessage = (toolName: string, uri: URI, folders: readonly URI[]) =>
			`${toolName}: file not found: ${uri.fsPath}.${folders.length ? ` The workspace is ${folders.map(folder => folder.fsPath).join(', ')}.` : ''} Use Glob to find the right path.`;

		/** The text the user sees: unsaved editor content when there is some, otherwise the file on disk. */
		const readText = async (uri: URI): Promise<string> => {
			const openModel = this._textFileService.isDirty(uri) ? this._textFileService.files.get(uri)?.textEditorModel : undefined;
			if (openModel) return openModel.getValue(EndOfLinePreference.LF);
			const text = decodeFileText((await fileService.readFile(uri)).value.buffer);
			if (text === undefined) {
				throw new Error(`Read: file appears to be binary (contains NUL bytes): ${uri.fsPath}. Reading it as text would produce garbage; use shell tools if you need its raw contents.`);
			}
			return text;
		};

		/** Loads a file for editing, with changes that other programs made on disk and in its real encoding. */
		const loadForEdit = async (uri: URI, toolName: string) => {
			await voidModelService.initializeModel(uri);
			const fileModel = this._textFileService.files.get(uri);
			if (fileModel && !fileModel.isDirty()) {
				await fileModel.resolve();
				if (fileModel.textEditorModel?.getValue().includes('\uFFFD') && detectTextEncoding((await fileService.readFile(uri)).value.buffer) === 'windows-1252') {
					// Saving text that was decoded as UTF-8 would destroy every accented character.
					await fileModel.setEncoding('windows1252', EncodingMode.Decode);
				}
			}
			const { model } = await voidModelService.getModelSafe(uri);
			if (!model) throw new Error(`${toolName}: could not open ${uri.fsPath} as text.`);
			if (this.commandBarService.getStreamState(uri) === 'streaming') {
				throw new Error(`Another LLM is currently making changes to this file. Please stop streaming for now and ask the user to resume later.`);
			}
			return model;
		};
		const assertSaved = (uri: URI, toolName: string) => {
			if (this._textFileService.isDirty(uri)) {
				throw new Error(`${toolName}: the change was made in the editor but ${uri.fsPath} could not be saved. The file may be read-only, or another program changed it. Ask the user to resolve this.`);
			}
		};

		/** Plan mode only lets the agent change the plan. Returns true when the edit was applied to the plan draft. */
		const applyInPlanMode = (threadId: string | null, path: URI, mutate: (content: string) => string): boolean => {
			if (!this._isPlanMode()) return false;
			const draft = threadId ? this.chatThreadService.getThreadPlanDraft(threadId) : undefined;
			const linkedPath = threadId ? (this.chatThreadService.state.allThreads[threadId]?.linkedPlanPath ?? null) : null;
			const decision = resolvePlanModeEditDecision(path.fsPath, !!(draft && !draft.savedPlanPath), linkedPath);
			if (decision === 'blocked') {
				throw new Error('Plan mode only allows editing the plan. Switch to Agent mode to edit code.');
			}
			if (decision !== 'draft') return false;
			this._applyPlanDraftEdit(threadId!, mutate);
			return true;
		};
		const noLintErrors = async (): Promise<LintResult> => ({ lintErrors: null });
		const finishEdit = async (path: URI, threadId: string | null) => {
			const lint = this.voidSettingsService.state.globalSettings.includeToolLintErrors
				? await this._readFreshLintErrors(path)
				: this._getLintErrors(path);
			if (threadId && this._isPlanMode() && isPlanFilePath(path.fsPath, this.chatThreadService.state.allThreads[threadId]?.linkedPlanPath)) {
				await this._syncSavedPlanFileToThread(threadId, path);
			}
			return lint;
		};

		this.validateParams = {
			Read: (params: RawToolParamsObj) => {
				return validateReadToolParams(params, pathRoots())
			},
			Glob: (params: RawToolParamsObj) => {
				const {
					glob_pattern: globUnknown,
					target_directory: dirUnknown,
				} = params

				const globPattern = validateStr('glob_pattern', globUnknown)
				const targetDirectory = isFalsy(dirUnknown)
					? null
					: pathToURI(dirUnknown, 'target_directory')

				return { globPattern, targetDirectory }
			},
			Grep: (params: RawToolParamsObj) => validateGrepToolParams(params, pathRoots()),
			CodebaseSearch: (params: RawToolParamsObj) => {
				const query = validateStr('query', params.query).trim()
				if (!query) throw new Error('CodebaseSearch query must not be empty.')
				const path = isFalsy(params.path) ? null : pathToURI(params.path, 'path')
				const parsedTopK = params.top_k === undefined ? 8 : Number(params.top_k)
				if (!Number.isInteger(parsedTopK) || parsedTopK < 1 || parsedTopK > 20) throw new Error('CodebaseSearch top_k must be an integer from 1 to 20.')
				return { query, path, topK: parsedTopK }
			},

			read_lint_errors: (params: RawToolParamsObj) => {
				return { uri: pathToURI(params.uri ?? params.path, 'uri') }
			},

			// ---

			StrReplace: (params: RawToolParamsObj) => {
				const { path: pathUnknown, old_string: oldStringUnknown, new_string: newStringUnknown, replace_all: replaceAllUnknown } = params
				// Mirror the Read tool's traversal guard so a `..` segment can't
				// steer a write outside the workspace under auto-accept.
				assertNoParentTraversal(pathUnknown)
				const path = pathToURI(pathUnknown, 'path')
				const oldString = validateStr('old_string', oldStringUnknown)
				const newString = validateStr('new_string', newStringUnknown)
				if (oldString.length === 0) {
					throw new Error('StrReplace: old_string must not be empty.')
				}
				if (oldString === newString) {
					throw new Error('StrReplace: old_string and new_string must be different.')
				}
				const replaceAll = validateBoolean(replaceAllUnknown, { default: false })
				return { path, oldString, newString, replaceAll }
			},

			Write: (params: RawToolParamsObj) => {
				const { path: pathUnknown, contents: contentsUnknown } = params
				assertNoParentTraversal(pathUnknown)
				const path = pathToURI(pathUnknown, 'path')
				const contents = validateStr('contents', contentsUnknown)
				return { path, contents }
			},

			Delete: (params: RawToolParamsObj) => {
				assertNoParentTraversal(params.path)
				return { path: pathToURI(params.path, 'path') }
			},

			// ---

			WebFetch: (params: RawToolParamsObj) => ({ url: parseWebFetchUrl(params.url) }),
			WebSearch: (params: RawToolParamsObj) => {
				const query = validateStr('query', params.query).trim()
				if (!query) throw new Error('WebSearch: query must not be empty.')
				return { query }
			},

			// ---

			Shell: (params: RawToolParamsObj) => {
				const shell = validateShellParams(params)
				return { ...shell, workingDirectory: shell.workingDirectory && resolveShellWorkingDirectory(shell.workingDirectory, getEffectiveWorkspaceFolders()[0]?.fsPath) }
			},
			AwaitShell: (params: RawToolParamsObj) => validateAwaitShellParams(params),

			AskQuestion: (params: RawToolParamsObj): BuiltinToolCallParams['AskQuestion'] => {
				if (params.title !== null && params.title !== undefined && typeof params.title !== 'string') {
					throw new Error('title must be a string');
				}
				const title = params.title ? params.title.trim() || null : null;
				if (title && title.length > ASK_QUESTION_MAX_TITLE_LENGTH) {
					throw new Error(`title must be ${ASK_QUESTION_MAX_TITLE_LENGTH} characters or fewer`);
				}

				let rawQuestions: unknown;
				if (typeof params.questions === 'string') {
					try {
						rawQuestions = JSON.parse(params.questions);
					} catch (e: any) {
						throw new Error(`Invalid questions parameter: must be valid JSON. ${e?.message ?? e}`);
					}
				} else if (Array.isArray(params.questions)) {
					rawQuestions = params.questions;
				} else {
					throw new Error('questions must be a JSON array string or array');
				}

				const validation = validateAskQuestionItems(rawQuestions);
				if (!validation.valid) {
					throw new Error(validation.error);
				}
				return { title, questions: validation.items };
			},

			TodoWrite: (params: RawToolParamsObj): BuiltinToolCallParams['TodoWrite'] => {
				let todos: TodoWriteItem[];
				if (typeof params.todos === 'string') {
					try {
						todos = JSON.parse(params.todos);
					} catch (e) {
						throw new Error(`Invalid todos parameter: must be valid JSON array. ${e}`);
					}
				} else if (Array.isArray(params.todos)) {
					todos = params.todos;
				} else {
					throw new Error('todos must be a JSON array string or array');
				}

				const merge = validateBoolean(params.merge, { default: false });
				const validation = validateTodoWriteItems(todos, { merge });
				if (!validation.valid) {
					throw new Error(validation.error);
				}

				return { todos: validation.todos, merge };
			},

			// --- Plan tools ---

			create_plan: (params: RawToolParamsObj): BuiltinToolCallParams['create_plan'] => {
				const name = validateOptionalStr('name', params.name);
				const overview = validateOptionalStr('overview', params.overview);
				const plan = validateStr('plan', params.plan);
				let todos: PlanTodoItem[] = [];

				if (params.todos) {
					if (typeof params.todos === 'string') {
						try {
							todos = JSON.parse(params.todos);
						} catch (e) {
							throw new Error(`Invalid todos parameter: must be valid JSON array. ${e}`);
						}
					} else if (Array.isArray(params.todos)) {
						todos = params.todos;
					}

					// Validate todo structure
					if (!Array.isArray(todos)) {
						throw new Error('Todos must be an array');
					}
					for (const todo of todos) {
						if (!todo.id || typeof todo.id !== 'string') {
							throw new Error('Each todo must have an "id" field (string)');
						}
						if (!todo.content || typeof todo.content !== 'string') {
							throw new Error('Each todo must have a "content" field (string)');
						}
					}

					const todosValidation = validateTodos(todos);
					if (!todosValidation.valid) {
						throw new Error(todosValidation.error);
					}
				}

				return { name, overview, plan, todos };
			},

			read_plan: (_params: RawToolParamsObj): BuiltinToolCallParams['read_plan'] => {
				return {};
			},

			update_plan_section: (params: RawToolParamsObj): BuiltinToolCallParams['update_plan_section'] => {
				const sectionName = validateStr('section_name', params.section_name);
				if (!isValidSectionName(sectionName)) {
					throw new Error(`Invalid section name: "${sectionName}". Must be one of: overview, files, steps, checklist, testing, notes`);
				}
				const content = validateStr('content', params.content);
				return { sectionName, content };
			},

			add_plan_todo: (params: RawToolParamsObj): BuiltinToolCallParams['add_plan_todo'] => {
				const todoText = validateStr('todo_text', params.todo_text);
				const category = validateOptionalStr('category', params.category);
				return { todoText, category };
			},

			mark_plan_item_complete: (params: RawToolParamsObj): BuiltinToolCallParams['mark_plan_item_complete'] => {
				const itemIndex = validateNumber(params.item_index, { default: null });
				if (itemIndex === null || itemIndex < 1) {
					throw new Error(`Invalid item_index: "${params.item_index}". Must be a positive integer (1-based).`);
				}
				return { itemIndex };
			},

			task: (params: RawToolParamsObj): BuiltinToolCallParams['task'] => {
				const subagent_type = typeof params.subagent_type === 'string' ? params.subagent_type.trim() : '';
				if (!subagent_type) throw new Error('subagent_type is required');
				const agent = getSubAgent(subagent_type);
				if (!agent) throw new Error(`Unknown agent type '${subagent_type}'. Available: ${listSubAgents().filter(a => a.enabled).map(a => a.agentType).join(', ')}`);
				if (!agent.enabled) throw new Error(`Agent '${subagent_type}' is disabled. Enable it in Settings > Agents.`);
				const description = typeof params.description === 'string' ? params.description.trim() : '';
				if (!description) throw new Error('description is required');
				const prompt = typeof params.prompt === 'string' ? params.prompt.trim() : '';
				if (!prompt) throw new Error('prompt is required');
				const model = typeof params.model === 'string' && params.model.trim() ? params.model.trim() : undefined;
				const run_in_background = params.run_in_background === 'true' || String(params.run_in_background) === 'true';
				return { subagent_type, description, prompt, model, run_in_background };
			},

			skill: (params: RawToolParamsObj): BuiltinToolCallParams['skill'] => {
				const name = typeof params.name === 'string' ? params.name.trim() : '';
				if (!name) throw new Error('skill name is required');
				return { name };
			},

		}


		this.callTool = {
			Read: async ({ uri, offset, limit }) => {
				const { folders, assertSafe } = guardPaths()
				try {
					await assertSafe(uri)
				} catch (error) {
					throw isMissingFileError(error) ? new Error(notFoundMessage('Read', uri, folders)) : error
				}
				const ext = fileExtensionFromUri(uri)

				if (READ_IMAGE_EXTENSIONS.has(ext)) {
					const stat = await fileService.stat(uri)
					if (typeof stat.size === 'number' && stat.size > READ_IMAGE_MAX_BYTES) {
						throw new Error(`Read: image is too large (${stat.size} bytes, max ${READ_IMAGE_MAX_BYTES}). Resize or crop the image before reading it.`)
					}
					const data = await fileService.readFile(uri)
					const mime = imageMimeFromExtension(ext)
					if (!mime) {
						throw new Error(`Unsupported image format: .${ext}`)
					}
					return {
						result: {
							kind: 'image',
							mime,
							base64: encodeBase64(data.value),
							sizeBytes: data.value.byteLength,
						},
					}
				}

				if (ext === 'pdf') {
					const stat = await fileService.stat(uri)
					if (typeof stat.size === 'number' && stat.size > READ_PDF_MAX_BYTES) {
						throw new Error(`Read: PDF is too large (${stat.size} bytes, max ${READ_PDF_MAX_BYTES}). Use shell tools to extract the pages you need.`)
					}
					const data = await fileService.readFile(uri)
					const { textContent, totalPages } = await extractPdfText(data.value)
					return { result: { kind: 'pdf', textContent, totalPages } }
				}

				let stat
				try {
					stat = await fileService.stat(uri)
				} catch (error) {
					throw isMissingFileError(error) ? new Error(notFoundMessage('Read', uri, folders)) : error
				}
				if (stat.isDirectory) {
					throw new Error(`Read: ${uri.fsPath} is a folder. Use Glob with target_directory to list it.`)
				}
				if (typeof stat.size === 'number' && stat.size > READ_FILE_STREAM_BYTES) {
					const { contentLines, startLineIndex, totalNumLines } = await this._readLargeFile(fileService, uri, offset, limit)
					return { result: { kind: 'text', fileContents: contentLines.join('\n'), totalNumLines, firstLineNumber: startLineIndex + 1 } }
				}
				const raw = await readText(uri)
				if (raw.length === 0) {
					return { result: { kind: 'text', fileContents: '', totalNumLines: 0, firstLineNumber: 1 } }
				}

				const { contentLines, startLineIndex, totalNumLines } = sliceFileLines(raw, offset, limit)
				if (contentLines.length === 0) {
					throw new Error(`Read: offset ${offset} is past the end of ${uri.fsPath}, which has ${totalNumLines} lines.`)
				}
				return {
					result: {
						kind: 'text',
						fileContents: contentLines.join('\n'),
						totalNumLines,
						firstLineNumber: startLineIndex + 1,
					},
				}
			},

			Glob: async ({ globPattern, targetDirectory }) => {
				const { folders, assertSafe } = guardPaths()
				const searchFolders = targetDirectory ? [targetDirectory] : folders
				if (searchFolders.length === 0) {
					throw new Error('Glob requires either a workspace folder or an explicit target_directory. Select a workspace in the Agents window, or open a folder in the IDE.')
				}
				const tokenSource = new CancellationTokenSource()
				const search = async () => {
					for (const folder of searchFolders) await assertSafe(folder, { isDirectory: true })
					// Push the glob to ripgrep via includePattern so matching happens at the engine level (fast).
					const query = queryBuilder.file(searchFolders, {
						includePattern: normalizeGlobPattern(globPattern),
						ignoreSymlinks: true,
					})
					const [data, isIgnored] = await Promise.all([
						searchService.fileSearch(query, tokenSource.token),
						loadAgentIgnore(fileService, folders),
					])
					const rawUris = data.results.map(({ resource }) => resource).filter(uri => !isIgnored(uri))
					return finalizeGlobSearchResults(fileService, rawUris)
				}
				return { result: search().finally(() => tokenSource.dispose()), interruptTool: () => tokenSource.cancel() }
			},

			Grep: async ({ pattern, path, glob: globPattern, outputMode, beforeContext, afterContext, caseInsensitive, type, headLimit, offset, multiline }) => {
				const { folders, assertSafe } = guardPaths()
				const tokenSource = new CancellationTokenSource()
				const search = async () => {
					let searchFolders = folders
					let exactFile: URI | null = null
					if (path) {
						await assertSafe(path)
						try {
							const stat = await fileService.stat(path)
							exactFile = stat.isDirectory ? null : path
							searchFolders = [stat.isDirectory ? path : dirname(path)]
						} catch (statError) {
							throw new Error(`Grep: cannot stat path "${path.fsPath}": ${statError instanceof Error ? statError.message : String(statError)}`)
						}
					}
					if (searchFolders.length === 0) {
						throw new Error('Grep requires either a workspace folder or an explicit path. Select a workspace in the Agents window, or open a folder in the IDE.')
					}

					const typeGlobs = type ? grepTypeGlobMap[type] : []
					const { include, exclude } = parseGrepGlobs(globPattern ?? '')
					const includeGlobs = exactFile ? [] : include.length ? include : typeGlobs
					const effectiveHeadLimit = getEffectiveGrepHeadLimit(headLimit, outputMode)
					const query = queryBuilder.text({
						// (?s:...) enables dotall (. matches newline); isMultiline sets ripgrep multiline ^/$ behavior.
						pattern: multiline ? `(?s:${pattern})` : pattern,
						isRegExp: true,
						isCaseSensitive: !caseInsensitive,
						isMultiline: multiline,
					}, searchFolders, {
						includePattern: exactFile ? [escapeGlob(basename(exactFile))] : includeGlobs.length ? includeGlobs.map(toRecursiveGlob) : undefined,
						excludePattern: exclude.length ? [{ pattern: exclude.map(toRecursiveGlob) }] : undefined,
						maxResults: outputMode === 'content' ? Math.min(offset + effectiveHeadLimit + 1, GREP_MAX_SEARCH_RESULTS) : GREP_MAX_SEARCH_RESULTS,
						surroundingContext: outputMode === 'content' ? Math.max(beforeContext, afterContext) || undefined : undefined,
						ignoreSymlinks: true,
					})

					const [data, isIgnored] = await Promise.all([
						searchService.textSearch(query, tokenSource.token),
						loadAgentIgnore(fileService, folders),
					])
					const files = data.results
						.filter(({ resource }) => {
							if (isIgnored(resource)) return false
							if (exactFile) return resource.fsPath === exactFile.fsPath
							return uriMatchesAnyGrepGlob(resource, searchFolders, include) && uriMatchesAnyGrepGlob(resource, searchFolders, typeGlobs)
						})
						.map(({ resource, results }) => ({ uri: resource, results: results ?? [] }))
					const { results, hasMore, ...counts } = selectGrepResults(files, { outputMode, headLimit: effectiveHeadLimit, offset, beforeContext, afterContext })
					const truncated = !!data.limitHit || hasMore
					return {
						output: formatGrepOutput(results, outputMode, truncated),
						results,
						...counts,
						shownFileCount: results.length,
						truncated,
						outputMode,
					}
				}
				// ripgrep itself cannot backtrack, but a broad pattern on a slow disk can still run for minutes.
				let timedOut = false
				const timer = setTimeout(() => { timedOut = true; tokenSource.cancel() }, GREP_TIMEOUT_MS)
				const result = search().then(value => {
					if (timedOut) throw new Error(`Grep: stopped after ${GREP_TIMEOUT_MS / 1000} seconds. Narrow the search with path, glob or type.`)
					return value
				}).finally(() => { clearTimeout(timer); tokenSource.dispose() })
				return { result, interruptTool: () => tokenSource.cancel() }
			},

			CodebaseSearch: async ({ query, path, topK }) => {
				const controller = new AbortController()
				const { folders: folderRoots, assertSafe } = guardPaths()
				if (path) await assertSafe(path)
				return {
					result: this.semanticRetrievalService.search(query, {
						path,
						topK,
						signal: controller.signal,
						// Always pass folderRoots so No Repo (empty) fails closed.
						// An explicit `path` narrows within those roots — it must not
						// escape confinement by omitting folderRoots.
						folderRoots,
					}),
					interruptTool: () => controller.abort(),
				}
			},

			read_lint_errors: async ({ uri }) => {
				const { folders, assertSafe } = guardPaths()
				await assertSafe(uri, { allowMissingLeaf: true })
				if (!(await fileService.exists(uri))) throw new Error(notFoundMessage('read_lint_errors', uri, folders))
				return { result: this._readFreshLintErrors(uri) }
			},

			// ---

			StrReplace: async ({ path, oldString, newString, replaceAll }) => {
				const threadId = this._getCurrentThreadId();
				const { folders, assertSafe } = guardPaths();
				this._assertMayChangeThings('StrReplace');
				if (applyInPlanMode(threadId, path, content => planStrReplace(content, oldString, newString, replaceAll, 'the plan').newContent)) {
					return { result: noLintErrors() };
				}
				const occurrences = await this._fileEdits.queue(path.toString(), async () => {
					await assertSafe(path, { allowMissingLeaf: true });
					if (!(await fileService.exists(path))) throw new Error(notFoundMessage('StrReplace', path, folders));
					if ((await fileService.stat(path)).isDirectory) throw new Error(`StrReplace: path is a directory, not a file: ${path.fsPath}`);
					const model = await loadForEdit(path, 'StrReplace');
					// Find the edit before touching anything, so that a mismatch leaves the file, its undo stack and its diffs alone.
					const plan = planStrReplace(model.getValue(EndOfLinePreference.LF), oldString, newString, replaceAll, path.fsPath);
					this._diagnostics.willEdit(path);
					await editCodeService.callBeforeApplyOrEdit(path);
					if (plan.occurrences > 20) {
						await editCodeService.instantlyWriteFile({ uri: path, contents: plan.newContent });
					} else {
						await editCodeService.instantlyApplyStrReplace({ uri: path, oldString: plan.oldString, newString: plan.newString, replaceAll });
					}
					assertSaved(path, 'StrReplace');
					return plan.occurrences;
				});
				const result: BuiltinToolResultType['StrReplace'] = finishEdit(path, threadId).then(lint => ({ ...lint, occurrences }));
				return { result };
			},

			Write: async ({ path, contents }) => {
				const threadId = this._getCurrentThreadId();
				const { assertSafe } = guardPaths();
				this._assertMayChangeThings('Write');
				if (applyInPlanMode(threadId, path, () => contents)) {
					return { result: noLintErrors() };
				}
				const didCreateFile = await this._fileEdits.queue(path.toString(), async () => {
					await assertSafe(path, { allowMissingLeaf: true });
					const exists = await fileService.exists(path);
					if (exists && (await fileService.stat(path)).isDirectory) throw new Error(`Write: path is a directory, not a file: ${path.fsPath}`);
					if (!exists) await fileService.createFile(path, VSBuffer.fromString('')); // also creates missing parent folders
					try {
						await loadForEdit(path, 'Write');
						this._diagnostics.willEdit(path);
						await editCodeService.callBeforeApplyOrEdit(path);
						await editCodeService.instantlyWriteFile({ uri: path, contents });
						assertSaved(path, 'Write');
					} catch (writeError) {
						// Don't leave a stray empty file behind.
						if (!exists) await fileService.del(path).catch(() => { /* best-effort cleanup */ });
						throw writeError;
					}
					return !exists;
				});
				const result: BuiltinToolResultType['Write'] = finishEdit(path, threadId).then(lint => ({ ...lint, didCreateFile }));
				return { result };
			},

			Delete: async ({ path }) => {
				const { folders, assertSafe } = guardPaths();
				this._assertMayChangeThings('Delete');
				if (this._isPlanMode()) throw new Error('Plan mode only allows editing the plan. Switch to Agent mode to delete files.');
				const isInside = folders.some(folder => isEqualOrParent(path, folder) && !isEqual(path, folder));
				if (!isInside) throw new Error(`Delete: ${path.fsPath} is outside the workspace. Only files inside the workspace can be deleted.`);
				return {
					result: await this._fileEdits.queue(path.toString(), async () => {
						await assertSafe(path, { allowMissingLeaf: true });
						if (!(await fileService.exists(path))) throw new Error(notFoundMessage('Delete', path, folders));
						if ((await fileService.stat(path)).isDirectory) throw new Error(`Delete: ${path.fsPath} is a folder. This tool deletes one file at a time.`);
						return { movedToTrash: await this._fileCheckpointService.deleteFile(path) };
					}),
				};
			},

			// ---

			WebFetch: async ({ url }) => {
				const tokenSource = new CancellationTokenSource();
				return {
					result: webTools.call<WebFetchResult>('fetch', url, tokenSource.token)
						.catch(error => { throw new Error(`WebFetch: could not read ${url}. ${error instanceof Error ? error.message : String(error)}`); })
						.finally(() => tokenSource.dispose()),
					interruptTool: () => tokenSource.cancel(),
				};
			},

			WebSearch: async ({ query }) => {
				const { webSearchProvider: provider, webSearchApiKey: apiKey } = this.voidSettingsService.state.globalSettings;
				const tokenSource = new CancellationTokenSource();
				return {
					result: webTools.call<WebSearchResult>('search', { provider, apiKey, query } satisfies WebSearchRequest, tokenSource.token)
						.finally(() => tokenSource.dispose()),
					interruptTool: () => tokenSource.cancel(),
				};
			},

			// ---

			Shell: async (params) => {
				this._assertMayChangeThings('Shell');
				// Defense in depth: Shell is not offered in plan mode, but a stray call must never change the system.
				if (this._isPlanMode()) throw new Error('Plan mode does not allow running shell commands. Switch to Agent mode to execute.');
				const threadId = this.currentShellThreadId;
				if (!threadId) throw new Error('Shell requires an active chat thread.');
				const { folders, assertSafe } = guardPaths();
				const defaultDirectory = folders[0]?.fsPath ?? null;
				if (params.workingDirectory) await assertSafe(URI.file(params.workingDirectory), { isDirectory: true });
				if (!params.workingDirectory && !defaultDirectory && this.chatThreadService.state.allThreads[threadId]?.agentWorkspaceId !== undefined) {
					throw new Error('Select a workspace to run shell commands. Use the workspace picker in the Agents window.');
				}

				const { shellId, pid } = await this.terminalToolService.getOrCreateShellForThread({
					threadId,
					proposedShellId: params.shellId,
					workingDirectory: params.workingDirectory,
					defaultDirectory,
				});
				const { notifyOnOutput } = params;
				const watcher = notifyOnOutput && this.terminalToolService.addNotifyWatcher(shellId, {
					pattern: notifyOnOutput.pattern,
					debounceMs: Math.max(MIN_NOTIFY_DEBOUNCE_MS, notifyOnOutput.debounceMs),
					reason: notifyOnOutput.reason,
					onMatch: matchedText => this._onShellNotify.fire({ shellId, threadId, matchedText, reason: notifyOnOutput.reason }),
				});
				const interruptTool = () => this.terminalToolService.interruptShell(shellId);

				if (params.blockUntilMs === 0) {
					// Failures of a background command show up in its terminal and through AwaitShell.
					this.terminalToolService.runShell(shellId, params.command, { blockUntilMs: 0 }).catch(error => this.logService.warn('[Shell] background command failed to start:', error));
					return { result: { kind: 'backgrounded' as const, shellId, pid: pid ?? undefined }, interruptTool };
				}

				const run = async () => {
					const outcome = await this.terminalToolService.runShell(shellId, params.command, { blockUntilMs: params.blockUntilMs });
					// The model has seen the output of a finished command; a wake-up would only repeat it.
					if (outcome.kind === 'done') watcher?.dispose();
					return { ...outcome, pid: outcome.pid ?? pid ?? undefined };
				};
				return { result: run(), interruptTool };
			},

			AwaitShell: async (params) => {
				this._assertMayChangeThings('AwaitShell');
				if (this._isPlanMode()) throw new Error('Plan mode does not allow awaiting shell commands. Switch to Agent mode to execute.');
				const threadId = this._getCurrentThreadId();
				return {
					result: this.terminalToolService.awaitShell(params.shellId, threadId, { blockUntilMs: params.blockUntilMs, pattern: params.pattern, kill: params.kill }),
					interruptTool: () => this.terminalToolService.releaseShellWait(params.shellId),
				};
			},

			AskQuestion: async (_params: BuiltinToolCallParams['AskQuestion']) => {
				throw new Error('AskQuestion requires user interaction — finalize via submitAskQuestionAnswer or skipAskQuestion in the chat thread service');
			},

			TodoWrite: async (params: BuiltinToolCallParams['TodoWrite']) => {
				const { todos, merge } = params;

				this._metricsService.capture('TodoWrite', {
					todosCount: todos.length,
					completedCount: todos.filter(t => t.status === 'completed').length,
					isMerge: merge,
				});

				// The actual merge logic is handled in chatThreadService
				// This tool just validates and returns success
				const result = {
					success: true,
					todosCount: todos.length,
					mergeMode: merge
				};

				return { result };
			},

			// --- Plan tools ---

			create_plan: async (params: BuiltinToolCallParams['create_plan']) => {
				const { name, overview, plan, todos } = params;

				const folders = getEffectiveWorkspaceFolders();
				if (folders.length === 0) {
					throw new Error('No workspace folder open. Select a workspace in the Agents window, or open a folder in the IDE to create a plan.');
				}

				// Fix #5: a plan draft is meaningless without a thread to pin it to —
				// the sidebar PlanCard, the build path, and the sync watcher all key off
				// the threadId. Previously this returned success with an orphan draft;
				// now it fails as a real tool error so the agent doesn't assume a draft
				// exists that the UI can never render.
				const threadId = this._getCurrentThreadId();
				if (!threadId) {
					throw new Error('No active chat thread. create_plan requires an open chat to attach the plan draft to.');
				}

				const existingDraft = this.chatThreadService.getThreadPlanDraft(threadId);
				const planBody = injectOverviewIntoPlan(plan, overview);

				let draft;
				try {
					draft = createPlanDraftFromParams(
						name,
						overview,
						planBody,
						todos,
						existingDraft,
						this.voidSettingsService.state.modelSelectionOfFeature.Chat?.modelName,
					);
					buildPlanContentFromDraft(draft, 'planning', this.voidSettingsService.state.modelSelectionOfFeature.Chat?.modelName);
				} catch (error) {
					const message = error instanceof Error ? error.message : String(error);
					throw new Error(message);
				}

				const fullContent = buildPlanContentFromDraft(
					draft,
					'planning',
					this.voidSettingsService.state.modelSelectionOfFeature.Chat?.modelName,
				);
				const syncedDraft = updateDraftFromPlanContent(fullContent, draft);
				this.chatThreadService.setThreadPlanDraft(threadId, syncedDraft);
				const executionTodos = syncPlanChecklistToThreadTodos(fullContent);
				this.chatThreadService.setThreadTodoList(threadId, executionTodos);

				this._metricsService.capture('Create Plan', {
					planName: draft.name,
					todosCount: todos.length,
					reusedExistingPlan: false,
					isDraft: true,
				});

				return {
					result: buildCreatePlanResult(draft, overview, todos),
				};
			},

			read_plan: async (_params: BuiltinToolCallParams['read_plan']) => {
				const threadId = this._getCurrentThreadId();
				const draft = threadId ? this.chatThreadService.getThreadPlanDraft(threadId) : undefined;
				if (draft && !draft.savedPlanPath && !this.chatThreadService.state.allThreads[threadId ?? '']?.linkedPlanPath) {
					const planContent = buildPlanContentFromDraft(
						draft,
						'planning',
						this.voidSettingsService.state.modelSelectionOfFeature.Chat?.modelName,
					);
					return {
						result: {
							planContent,
							planPath: '',
							exists: true,
						}
					};
				}

				const activePlanPath = this._resolveActivePlanPath();
				if (!activePlanPath) {
					return {
						result: {
							planContent: 'No active plan. Use create_plan to create a new implementation plan.',
							planPath: '',
							exists: false,
						}
					};
				}

				const planUri = URI.file(activePlanPath);

				try {
					const content = await fileService.readFile(planUri);
					const planContent = content.value.toString();

					return {
						result: {
							planContent,
							planPath: activePlanPath,
							exists: true,
						}
					};
				} catch {
					// File might have been deleted
					// Clear the link on the thread that is executing this tool, not whichever thread the
					// IDE sidebar happens to be showing (they differ for Agents-window chats).
					const threadId = this._getCurrentThreadId();
					if (threadId) {
						this.chatThreadService.clearLinkedPlanPath(threadId);
					}
					return {
						result: {
							planContent: 'Active plan file no longer exists. Use create_plan to create a new plan.',
							planPath: '',
							exists: false,
						}
					};
				}
			},

			update_plan_section: async (params: BuiltinToolCallParams['update_plan_section']) => {
				const { sectionName, content } = params;

				const activePlanPath = this._resolveActivePlanPath();
				if (!activePlanPath) {
					throw new Error('No active plan. Use create_plan first to create a plan.');
				}

				const planUri = URI.file(activePlanPath);

				await planFileLock.withLock(activePlanPath, async () => {
					const fileContent = await fileService.readFile(planUri);
					const currentContent = fileContent.value.toString();
					const updatedContent = updatePlanSection(currentContent, sectionName as PlanSection, content);
					await fileService.writeFile(planUri, VSBuffer.fromString(updatedContent));
				});

				this._metricsService.capture('Update Plan Section', {
					sectionName,
					contentLength: content.length,
				});

				return {
					result: {
						success: true,
						updatedSection: sectionName,
					}
				};
			},

			add_plan_todo: async (params: BuiltinToolCallParams['add_plan_todo']) => {
				const { todoText, category } = params;

				const activePlanPath = this._resolveActivePlanPath();
				if (!activePlanPath) {
					throw new Error('No active plan. Use create_plan first to create a plan.');
				}

				const planUri = URI.file(activePlanPath);
				let todoCount = 0;

				await planFileLock.withLock(activePlanPath, async () => {
					const fileContent = await fileService.readFile(planUri);
					const currentContent = fileContent.value.toString();
					const result = addTodoToChecklist(currentContent, todoText, category ?? undefined);
					todoCount = result.todoCount;
					await fileService.writeFile(planUri, VSBuffer.fromString(result.content));
				});

				this._metricsService.capture('Add Plan Todo', {
					hasCategory: !!category,
					todoCount,
				});

				return {
					result: {
						success: true,
						todoCount,
					}
				};
			},

			mark_plan_item_complete: async (params: BuiltinToolCallParams['mark_plan_item_complete']) => {
				const { itemIndex } = params;

				const activePlanPath = this._resolveActivePlanPath();
				if (!activePlanPath) {
					throw new Error('No active plan. Use create_plan first to create a plan.');
				}

				const planUri = URI.file(activePlanPath);
				let completedItem = '';

				await planFileLock.withLock(activePlanPath, async () => {
					const fileContent = await fileService.readFile(planUri);
					const currentContent = fileContent.value.toString();
					const result = markTodoComplete(currentContent, itemIndex);
					completedItem = result.completedItem;
					await fileService.writeFile(planUri, VSBuffer.fromString(result.content));
				});

				this._metricsService.capture('Mark Plan Item Complete', {
					itemIndex,
					completedItem,
				});

				return {
					result: {
						success: true,
						completedItem,
					}
				};
			},

			task: async ({ subagent_type, description, prompt, model, run_in_background, internalToolId, internalThreadId }: BuiltinToolCallParams['task']) => {
				if (this._isPlanMode() && subagent_type !== 'explore') {
					throw new Error(`Plan mode only allows the 'explore' subagent for read-only research. Got '${subagent_type}'.`);
				}
				const agent = getSubAgent(subagent_type)!;
				const toolId = internalToolId;
				const threadId = internalThreadId;
				if (!toolId || !threadId) {
					throw new Error('Internal error: task tool is missing chat thread context.');
				}
				const abortRef: { current: (() => void) | null } = { current: null };
				const result = this._subAgentService.runSubAgent({ agent, prompt, description, toolId, threadId, modelOverride: model, runInBackground: run_in_background, abortRef });
				return {
					result,
					interruptTool: () => abortRef.current?.(),
				};
			},

			skill: async ({ name }: BuiltinToolCallParams['skill']) => {
				const skill = getSkill(name);
				if (!skill) {
					const available = listSkills().filter(s => s.enabled).map(s => s.name).join(', ') || '(none)';
					return { result: { content: `Skill "${name}" not found. Available skills: ${available}.`, skillName: name } };
				}
				if (!skill.enabled) {
					return { result: { content: `Skill "${name}" is currently disabled. Enable it in Settings → Skills to use it.`, skillName: name } };
				}
				return { result: { content: skill.body, skillName: skill.name } };
			},
		}


		const stringifyLintErrors = (lintErrors: LintErrorItem[]) => {
			return lintErrors
				.map((e, i) => `Error ${i + 1}:\nLines Affected: ${e.startLineNumber}-${e.endLineNumber}\nError message: ${e.message}`)
				.join('\n\n')
				.substring(0, MAX_LINT_CHARS)
		}

		const PENDING_NOTE = 'The type checker is still starting. Call read_lint_errors later to check this file.'
		const lintNote = (uri: URI, { lintErrors, isPending }: LintResult) => {
			if (!this.voidSettingsService.state.globalSettings.includeToolLintErrors) return ''
			if (lintErrors) return ` Lint errors found after change:\n${stringifyLintErrors(lintErrors)}\nIf this is related to a change made while calling this tool, you might want to fix the error.`
			if (isPending) return ` ${PENDING_NOTE}`
			return this._diagnostics.hasChecker(uri) ? ' No lint errors found.' : '' // nothing checked it, so claim nothing
		}

		// given to the LLM after the call for successful tool calls
		this.stringOfResult = {
			Read: (params, result) => {
				if (result.kind === 'image') {
					return `[Image: ${params.uri.fsPath} (${result.mime}, ${(result.sizeBytes / 1024).toFixed(1)} KB)]`
				}
				if (result.kind === 'pdf') {
					const numbered = formatNumberedFileLines(result.textContent.split('\n'), 1)
					const pageNote = result.totalPages > 0 ? ` (${result.totalPages} page${result.totalPages !== 1 ? 's' : ''})` : ''
					return `${params.uri.fsPath}${pageNote}\n\`\`\`\n${numbered}\n\`\`\``
				}
				if (result.totalNumLines === 0 && result.fileContents === '') {
					return 'File is empty.'
				}
				const lines = result.fileContents.split('\n')
				const numbered = formatNumberedFileLines(lines, result.firstLineNumber)
				let out = `${params.uri.fsPath}\n\`\`\`\n${numbered}\n\`\`\``
				const returnedLines = lines.length
				if (returnedLines > 0 && result.firstLineNumber + returnedLines - 1 < result.totalNumLines) {
					out += `\n[Showing lines ${result.firstLineNumber}-${result.firstLineNumber + returnedLines - 1} of ${result.totalNumLines}. Use offset to read more.]`
				}
				return out
			},
			Glob: (_params, result) => {
				const paths = result.uris.map(uri => uri.fsPath).join('\n')
				const notes: string[] = []
				if (result.hasNextPage) {
					notes.push(`[Showing first ${result.uris.length} of ${result.totalMatches} matches. Refine your glob_pattern (e.g. add a directory prefix) to narrow the results.]`)
				}
				if (result.mtimeSortTruncated) {
					notes.push(`[Found ${result.totalMatches} matches; mtime sorting applied to the first ${GLOB_MTIME_SORT_CAP}. Narrow your glob_pattern for faster, complete results.]`)
				}
				if (notes.length === 0) {
					return paths
				}
				return paths ? `${paths}\n\n${notes.join('\n')}` : notes.join('\n')
			},
		Grep: (_params, result) => {
			return result.output
			},
			CodebaseSearch: (_params, result) => {
				if (!result.matches.length) return result.message ?? 'No semantic matches found. Try a broader query or use Grep and Glob.'
				return result.matches.map((match, index) => {
					const symbol = match.symbolName ? ` — ${match.symbolName}` : ''
					return `${index + 1}. ${match.uri.fsPath}:${match.startLine}-${match.endLine}${symbol}\n\`\`\`\n${match.content}\n\`\`\``
				}).join('\n\n')
			},
			read_lint_errors: (params, result) => {
				if (result.lintErrors) return stringifyLintErrors(result.lintErrors)
				if (result.isPending) return PENDING_NOTE
				return this._diagnostics.hasChecker(params.uri) ? 'No lint errors found.' : 'No lint errors were reported, but no linter or type checker seems to be active for this type of file.'
			},
			// ---
			StrReplace: (params, result) => {
				const count = result.occurrences && result.occurrences > 1 ? ` ${result.occurrences} occurrences were replaced.` : ''
				return `Change successfully made to ${params.path.fsPath}.${count}${lintNote(params.path, result)}`
			},
			Write: (params, result) => {
				return `Successfully ${result.didCreateFile ? 'created' : 'wrote'} ${params.path.fsPath}.${lintNote(params.path, result)}`
			},
			Delete: (params, result) => {
				return `Deleted ${params.path.fsPath}.${result.movedToTrash ? ' It is in the trash.' : ''} The user can restore it from the chat.`
			},
			// ---
			WebFetch: (_params, result) => stringOfWebFetchResult(result),
			WebSearch: (_params, result) => stringOfWebSearchResult(result),
			// ---
			Shell: stringOfShellResult,
			AwaitShell: stringOfAwaitShellResult,

			AskQuestion: (params, result) => {
				return formatAnswersForLLM(params.title, params.questions, result.answers, result.wasSkipped);
			},

			TodoWrite: (params, result) => {
				const mergeStr = result.mergeMode ? ' (merged)' : ' (replaced)';
				return `Successfully updated TODO list with ${result.todosCount} items${mergeStr}.`;
			},

			// --- Plan tools ---

			create_plan: (params, result) => {
				const todoNote = params.todos.length > 0
					? `\nIncluded ${params.todos.length} implementation todo(s) in the plan checklist.`
					: '';
				if (result.isDraft) {
					return `Plan "${result.planName}" is ready for review as an ephemeral draft.${todoNote}\nThe user can Save to workspace, edit the draft in the Plan Editor, or click Build to start execution. Calling create_plan again replaces the draft before save. You cannot edit the draft directly — if the plan needs changes, call create_plan again with the updated content.`;
				}
				return `Plan "${result.planName}" created successfully at ${result.planPath}.${todoNote}\nThe user can edit the saved plan file in the Plan Editor. You cannot edit it directly — if the plan needs changes, call create_plan again.`;
			},

			read_plan: (params, result) => {
				if (!result.exists) {
					return result.planContent;
				}
				return `Plan file at ${result.planPath}:\n\n${result.planContent}`;
			},

			update_plan_section: (params, result) => {
				return `Successfully updated the "${result.updatedSection}" section of the plan.`;
			},

			add_plan_todo: (params, result) => {
				return `Successfully added TODO item. The plan now has ${result.todoCount} checklist item(s).`;
			},

			mark_plan_item_complete: (params, result) => {
				return `Successfully marked item as complete: "${result.completedItem}"`;
			},

			task: (_params, result) => {
				if (result.status === 'background_launched') {
					return result.output;
				}
				if (result.status === 'failed' || result.status === 'cancelled') {
					const meta = `[Agent: ${result.agentType} | Status: ${result.status} | Tools used: ${result.toolUseCount} | Duration: ${result.durationMs < 1000 ? `${result.durationMs}ms` : `${(result.durationMs / 1000).toFixed(1)}s`}]`;
					return `${result.output}\n\n${meta}`;
				}
				const meta = `[Agent: ${result.agentType} | Tools used: ${result.toolUseCount} | Duration: ${result.durationMs < 1000 ? `${result.durationMs}ms` : `${(result.durationMs / 1000).toFixed(1)}s`}]`;
				return `${result.output}\n\n${meta}`;
			},

			skill: (_params, result) => {
				return result.content;
			},
		}



	}


	/**
	 * Chat mode is read-only. These tools are not offered to the model there, but a hallucinated call
	 * would otherwise validate and run.
	 */
	private _assertMayChangeThings(toolName: string): void {
		if (this.voidSettingsService.state.globalSettings.chatMode === 'normal') {
			throw new Error(`${toolName} is not available in Chat mode (read-only). Ask the user to switch to Agent mode to make changes.`);
		}
	}

	private async _readLargeFile(fileService: IFileService, uri: URI, offset: number, limit: number): Promise<SliceFileLinesResult> {
		const { value: stream } = await fileService.readFileStream(uri);
		const window = new FileLineWindow(offset, limit);
		let decoder: TextDecoder | undefined;
		return new Promise((resolve, reject) => {
			stream.on('data', chunk => {
				if (!decoder) {
					const encoding = detectTextEncoding(chunk.buffer, true);
					if (!encoding) {
						stream.destroy();
						reject(new Error(`Read: file appears to be binary (contains NUL bytes): ${uri.fsPath}.`));
						return;
					}
					decoder = new TextDecoder(encoding);
				}
				window.push(decoder.decode(chunk.buffer, { stream: true }));
			});
			stream.on('error', reject);
			stream.on('end', () => resolve(window.finish()));
		});
	}

	/** Diagnostics that reflect the current text. A file that no editor shows is loaded first, so that its language server checks it. */
	private async _readFreshLintErrors(uri: URI): Promise<LintResult> {
		const wasLoaded = !!this.voidModelService.getModel(uri).model;
		await this.voidModelService.initializeModel(uri).catch(() => { /* binary or unreadable: no diagnostics */ });
		await this._startChecker(uri);
		const isFresh = await this._diagnostics.waitUntilFresh(uri, { justOpened: !wasLoaded });
		const { lintErrors } = this._getLintErrors(uri);
		return { lintErrors, isPending: !isFresh && !lintErrors };
	}

	/** Language servers start, and TypeScript only reports, for files that a tab shows. Ask for the files that the agent edits too. */
	private async _startChecker(uri: URI): Promise<void> {
		const languageId = this.voidModelService.getModel(uri).model?.getLanguageId();
		if (!languageId) return;
		this._languageService.requestRichLanguageFeatures(languageId);
		if (['typescript', 'typescriptreact', 'javascript', 'javascriptreact'].includes(languageId)) {
			this._diagnostics.willStartChecker(uri);
			const start = this._extensionService.activateByEvent(`onLanguage:${languageId}`)
				.then(() => this._commandService.executeCommand('_typescript.validateWithoutTab', uri));
			await raceTimeout(start.catch(error => this.logService.debug('[tools] TypeScript diagnostics are not available:', error)), 5_000);
		}
	}

	private _getLintErrors(uri: URI): { lintErrors: LintErrorItem[] | null } {
		const lintErrors = this.markerService
			.read({ resource: uri })
			.filter(l => l.severity === MarkerSeverity.Error || l.severity === MarkerSeverity.Warning)
			.slice(0, 100)
			.map(l => ({
				code: typeof l.code === 'string' ? l.code : l.code?.value || '',
				message: (l.severity === MarkerSeverity.Error ? '(error) ' : '(warning) ') + l.message,
				startLineNumber: l.startLineNumber,
				endLineNumber: l.endLineNumber,
			} satisfies LintErrorItem))

		if (!lintErrors.length) return { lintErrors: null }
		return { lintErrors, }
	}

}

registerSingleton(IToolsService, ToolsService, InstantiationType.Delayed);
