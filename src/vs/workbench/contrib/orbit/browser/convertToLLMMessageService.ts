import { Disposable } from '../../../../base/common/lifecycle.js';
import { IModelService } from '../../../../editor/common/services/model.js';
import { registerSingleton, InstantiationType } from '../../../../platform/instantiation/common/extensions.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { ChatMessage } from '../common/chatThreadServiceTypes.js';
import { getIsReasoningEnabledState, getReservedOutputTokenSpace, getModelCapabilities } from '../common/modelCapabilities.js';
import { availableTools, chat_systemMessage, wrapUserMessages, xmlToolsPrompt } from '../common/prompt/prompts.js';
import { LLMChatMessage, LLMFIMMessage, ToolPolicy } from '../common/sendLLMMessageTypes.js';
import { IVoidSettingsService } from '../common/orbitSettingsService.js';
import { ChatMode, FeatureName, ModelSelection } from '../common/orbitSettingsTypes.js';
import { IDirectoryStrService } from '../common/directoryStrService.js';
import { ITerminalToolService } from './terminalToolService.js';
import { IVoidModelService } from '../common/orbitModelService.js';
import { URI } from '../../../../base/common/uri.js';
import { relativePath } from '../../../../base/common/resources.js';
import { EndOfLinePreference } from '../../../../editor/common/model.js';
import { withConfiguredToolsOnly } from '../common/webTools.js';
import { IMCPService } from '../common/mcpService.js';
import { prepareMessages, SimpleLLMMessage } from '../common/convertToLLMMessages.js';
import { charsPerToken } from '../common/tokenEstimate.js';
import { LRUCache } from '../../../../base/common/map.js';


/** What the editor looked like for one conversation. Frozen while the provider's prompt cache is warm. */
type ConversationSnapshot = {
	directoryStr: string;
	lastUsedAt: number;
	/** The <context> text sent with each user message, by message. It has to be the same every time it is resent. */
	contextOfMessage: Map<string, string>;
	latestContext: string;
}
// Anthropic and OpenAI drop an unused prompt cache after about 5 minutes. After that, refreshing the snapshot costs nothing.
const SNAPSHOT_MAX_IDLE_MS = 5 * 60_000


export interface IConvertToLLMMessageService {
	readonly _serviceBrand: undefined;
	prepareLLMSimpleMessages: (opts: { simpleMessages: SimpleLLMMessage[], systemMessage: string, modelSelection: ModelSelection | null, featureName: FeatureName }) => { messages: LLMChatMessage[], separateSystemMessage: string | undefined }
	prepareLLMChatMessages: (opts: { chatMessages: ChatMessage[], chatMode: ChatMode, modelSelection: ModelSelection | null, toolPolicy?: ToolPolicy, workspaceFolderPaths?: string[], threadId?: string, agentWorkspaceId?: string | null }) => Promise<{ messages: LLMChatMessage[], separateSystemMessage: string | undefined }>
	prepareFIMMessage(opts: { messages: LLMFIMMessage, metadata?: { fileName?: string, languageId?: string, enclosingContext?: string, importsContext?: string } }): { prefix: string, suffix: string, stopTokens: string[] }
}

export const IConvertToLLMMessageService = createDecorator<IConvertToLLMMessageService>('ConvertToLLMMessageService');


class ConvertToLLMMessageService extends Disposable implements IConvertToLLMMessageService {
	_serviceBrand: undefined;
	private readonly _snapshots = new LRUCache<string, ConversationSnapshot>(50)

	constructor(
		@IModelService private readonly modelService: IModelService,
		@IWorkspaceContextService private readonly workspaceContextService: IWorkspaceContextService,
		@IEditorService private readonly editorService: IEditorService,
		@IDirectoryStrService private readonly directoryStrService: IDirectoryStrService,
		@ITerminalToolService private readonly terminalToolService: ITerminalToolService,
		@IVoidSettingsService private readonly voidSettingsService: IVoidSettingsService,
		@IVoidModelService private readonly voidModelService: IVoidModelService,
		@IMCPService private readonly mcpService: IMCPService,
	) {
		super()
	}

	// Read .orbitrules files from workspace folders
	private _getOrbitRulesFileContents(workspaceFolderPaths?: string[]): string {
		try {
			const workspaceFolders = workspaceFolderPaths === undefined
				? this.workspaceContextService.getWorkspace().folders.map(folder => folder.uri)
				: workspaceFolderPaths.map(path => URI.file(path));
			let orbitRules = '';
			for (const folder of workspaceFolders) {
				const uri = URI.joinPath(folder, '.orbitrules')
				const { model } = this.voidModelService.getModel(uri)
				if (!model) continue
				orbitRules += model.getValue(EndOfLinePreference.LF) + '\n\n';
			}
			return orbitRules.trim();
		}
		catch (e) {
			return ''
		}
	}

	// Get combined AI instructions from settings and .orbitrules files
	private _getCombinedAIInstructions(workspaceFolderPaths?: string[]): string {
		const globalAIInstructions = this.voidSettingsService.state.globalSettings.aiInstructions;
		const orbitRulesFileContent = this._getOrbitRulesFileContents(workspaceFolderPaths);

		const ans: string[] = []
		if (globalAIInstructions) ans.push(globalAIInstructions)
		if (orbitRulesFileContent) ans.push(orbitRulesFileContent)
		return ans.join('\n\n')
	}


	// ---------------- what the editor looks like ----------------

	private async _directoryStr(chatMode: ChatMode, workspaceFolderPaths: string[] | undefined): Promise<string> {
		return this.directoryStrService.getAllDirectoriesStr({
			cutOffMessage: chatMode === 'normal' ? `...cut off, ask the user for more if necessary...` : `...cut off, use Glob to see more...`,
			// Pass through even when empty so No Repo does not leak IDE directory trees.
			folderUris: workspaceFolderPaths?.map(p => URI.file(p)),
		})
	}

	/** The parts of the editor state that change between messages. */
	private _editorContext(chatMode: ChatMode, workspaceFolderPaths: string[] | undefined, threadId: string | undefined, agentWorkspaceId: string | null | undefined): string {
		const workspaceFolders = workspaceFolderPaths ?? this.workspaceContextService.getWorkspace().folders.map(f => f.uri.fsPath)
		const isAgentThread = agentWorkspaceId !== undefined;
		const agentRoots = isAgentThread ? workspaceFolders.map(path => URI.file(path)) : [];
		const isVisible = (uri: URI): boolean => uri.scheme === 'file' && (!isAgentThread || agentRoots.some(root => relativePath(root, uri) !== undefined));

		const activeURI = this.editorService.activeEditor?.resource;
		const openPaths = this.modelService.getModels().filter(m => m.isAttachedToEditor() && isVisible(m.uri)).map(m => m.uri.fsPath);
		const shellIds = chatMode === 'normal' || chatMode === 'plan' ? []
			: !isAgentThread ? this.terminalToolService.listShellIds()
				: threadId ? this.terminalToolService.listShellIdsForThread(threadId) : []

		return [
			`Date: ${new Date().toLocaleDateString('en-US', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })}`,
			activeURI && isVisible(activeURI) && `Active file: ${activeURI.fsPath}`,
			openPaths.length > 0 && `Open files: ${openPaths.join(', ')}`,
			shellIds.length > 0 && `Running shells: ${shellIds.join(', ')}`,
		].filter(Boolean).join('\n')
	}

	private async _snapshotOf(key: string, chatMessages: ChatMessage[], chatMode: ChatMode, workspaceFolderPaths: string[] | undefined): Promise<ConversationSnapshot> {
		const existing = this._snapshots.get(key)
		const isNewUserTurn = chatMessages[chatMessages.length - 1]?.role === 'user'
		if (existing && !(isNewUserTurn && Date.now() - existing.lastUsedAt > SNAPSHOT_MAX_IDLE_MS)) {
			existing.lastUsedAt = Date.now()
			return existing
		}
		const snapshot: ConversationSnapshot = {
			directoryStr: await this._directoryStr(chatMode, workspaceFolderPaths),
			lastUsedAt: Date.now(),
			contextOfMessage: existing?.contextOfMessage ?? new Map(),
			latestContext: existing?.latestContext ?? '',
		}
		this._snapshots.set(key, snapshot)
		return snapshot
	}



	// --- LLM Chat messages ---

	private _chatMessagesToSimpleMessages(chatMessages: ChatMessage[]): SimpleLLMMessage[] {
		const simpleLLMMessages: SimpleLLMMessage[] = []

		for (const m of chatMessages) {
			if (m.role === 'checkpoint') continue
			if (m.role === 'interrupted_streaming_tool') continue
			if (m.role === 'assistant') {
				simpleLLMMessages.push({
					role: m.role,
					content: m.displayContent,
					reasoning: m.reasoning,
					anthropicReasoning: m.anthropicReasoning,
				})
			}
			else if (m.role === 'tool') {
				// Only terminal tool states carry a real result. Non-terminal states (still awaiting
				// approval, or mid-execution) hold placeholder content like "(Loading...)" — never
				// forward that to the model as a result; send a neutral interrupted marker instead.
				const isTerminalToolState = m.type === 'success' || m.type === 'tool_error' || m.type === 'rejected' || m.type === 'invalid_params'
				simpleLLMMessages.push({
					role: m.role,
					content: isTerminalToolState ? m.content : '(interrupted)',
					name: m.name,
					id: m.id,
					rawParams: m.rawParams,
				})
			}
			else if (m.role === 'user') {
				simpleLLMMessages.push({
					role: m.role,
					content: m.content,
					images: m.images,
				})
			}
		}
		return simpleLLMMessages
	}

	prepareLLMSimpleMessages: IConvertToLLMMessageService['prepareLLMSimpleMessages'] = ({ simpleMessages, systemMessage, modelSelection, featureName }) => {
		if (modelSelection === null) return { messages: [], separateSystemMessage: undefined }
		return this._prepare({ messages: simpleMessages, systemMessage, aiInstructions: this._getCombinedAIInstructions(), modelSelection, featureName, toolDefinitionChars: 0 })
	}

	private _prepare({ messages, systemMessage, aiInstructions, modelSelection, featureName, toolDefinitionChars }: { messages: SimpleLLMMessage[], systemMessage: string, aiInstructions: string, modelSelection: ModelSelection, featureName: FeatureName, toolDefinitionChars: number }) {
		const { overridesOfModel, optionsOfModelSelection } = this.voidSettingsService.state
		const { providerName, modelName } = modelSelection
		const modelSelectionOptions = optionsOfModelSelection[featureName][providerName]?.[modelName]
		const isReasoningEnabled = getIsReasoningEnabledState(featureName, providerName, modelName, modelSelectionOptions, overridesOfModel)
		return prepareMessages({
			messages,
			systemMessage,
			aiInstructions,
			providerName,
			capabilities: getModelCapabilities(providerName, modelName, overridesOfModel),
			reservedOutputTokenSpace: getReservedOutputTokenSpace(providerName, modelName, { isReasoningEnabled, overridesOfModel }),
			toolDefinitionChars,
			charsPerToken: charsPerToken(modelSelection),
		})
	}

	prepareLLMChatMessages: IConvertToLLMMessageService['prepareLLMChatMessages'] = async ({ chatMessages, chatMode, modelSelection, toolPolicy: requestedToolPolicy, workspaceFolderPaths, threadId, agentWorkspaceId }) => {
		const toolPolicy = withConfiguredToolsOnly(requestedToolPolicy, this.voidSettingsService.state.globalSettings)
		if (modelSelection === null) return { messages: [], separateSystemMessage: undefined }

		const { specialToolFormat } = getModelCapabilities(modelSelection.providerName, modelSelection.modelName, this.voidSettingsService.state.overridesOfModel)
		const simpleMessages = this._chatMessagesToSimpleMessages(chatMessages)

		// A sub-agent shares its parent's thread id but has its own first message, so both are in the key.
		const firstUserMessage = simpleMessages.find(m => m.role === 'user')?.content ?? ''
		const snapshot = await this._snapshotOf(`${threadId}|${workspaceFolderPaths?.join('|')}|${firstUserMessage.slice(0, 500)}`, chatMessages, chatMode, workspaceFolderPaths)

		const seen = new Map<string, number>()
		const lastUserIdx = simpleMessages.map(m => m.role).lastIndexOf('user')
		const messages = wrapUserMessages(simpleMessages, (m, idx) => {
			const nth = seen.get(m.content) ?? 0 // the same text can be sent twice
			seen.set(m.content, nth + 1)
			const key = `${nth}|${m.content}`
			let context = snapshot.contextOfMessage.get(key)
			if (context === undefined) {
				// Only the newest message can be described now. For older ones, sent before a restart, there is nothing to say.
				const current = idx === lastUserIdx ? this._editorContext(chatMode, workspaceFolderPaths, threadId, agentWorkspaceId) : ''
				context = current === snapshot.latestContext ? '' : current
				if (current) snapshot.latestContext = current
				snapshot.contextOfMessage.set(key, context)
			}
			return context
		})

		const mcpTools = this.mcpService.getMCPTools(agentWorkspaceId)
		const systemMessage = this.voidSettingsService.state.globalSettings.disableSystemMessage ? (specialToolFormat ? '' : xmlToolsPrompt(chatMode, mcpTools, toolPolicy)) : chat_systemMessage({
			workspaceFolders: workspaceFolderPaths ?? this.workspaceContextService.getWorkspace().folders.map(f => f.uri.fsPath),
			directoryStr: snapshot.directoryStr,
			chatMode,
			mcpTools,
			includeXMLToolDefinitions: !specialToolFormat,
			modelInfo: modelSelection,
			toolPolicy,
		})
		const toolDefinitionChars = !specialToolFormat ? 0
			: (availableTools(chatMode, mcpTools, toolPolicy) ?? []).reduce((n, t) => n + t.name.length + t.description.length + JSON.stringify(t.inputSchema ?? t.params).length, 0)

		return this._prepare({ messages, systemMessage, aiInstructions: this._getCombinedAIInstructions(workspaceFolderPaths), modelSelection, featureName: 'Chat', toolDefinitionChars })
	}


	// --- FIM ---

	prepareFIMMessage: IConvertToLLMMessageService['prepareFIMMessage'] = ({ messages, metadata }) => {
		// Enhanced FIM prompt following best practices from GitHub Copilot and Cursor
		// Key insight: Keep instructions minimal and use natural code context
		// The model should "fill in the blank" naturally, not follow complex instructions

		// Prepend imports context if available (critical for understanding available modules/types)
		const importsSection = metadata?.importsContext ? `${metadata.importsContext}\n\n` : '';

		// Simple, effective prompt structure:
		// 1. Show imports (what's available)
		// 2. Show code before cursor
		// 3. Model completes naturally
		// 4. Show code after cursor

		let prefix = messages.prefix;
		let suffix = messages.suffix;

		// Only add metadata as comments if it's a complex file (more than just simple completion)
		if (metadata?.fileName && metadata?.enclosingContext) {
			const fileComment = `# ${metadata.fileName}` // Single line comment
			const contextComment = metadata.enclosingContext ? `# ${metadata.enclosingContext}` : '';

			// Add minimal context header only if we have enclosing context
			prefix = `${fileComment}\n${contextComment ? contextComment + '\n' : ''}${importsSection}${prefix}`;
		} else if (importsSection) {
			// Just add imports if no complex context
			prefix = `${importsSection}${prefix}`;
		}

		const stopTokens = messages.stopTokens;
		return { prefix, suffix, stopTokens }
	}


}


registerSingleton(IConvertToLLMMessageService, ConvertToLLMMessageService, InstantiationType.Eager);
