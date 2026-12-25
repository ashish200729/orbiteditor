/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import { ThemeIcon } from '../../../../base/common/themables.js'
import { CancellationToken, CancellationTokenSource } from '../../../../base/common/cancellation.js'
import { isEqual } from '../../../../base/common/resources.js'
import { URI } from '../../../../base/common/uri.js'
import { localize, localize2 } from '../../../../nls.js'
import { ICommandService } from '../../../../platform/commands/common/commands.js'
import { Action2, MenuId, registerAction2 } from '../../../../platform/actions/common/actions.js'
import { ContextKeyExpr, IContextKey, IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js'
import { ISCMService } from '../../scm/common/scm.js'
import { ProxyChannel } from '../../../../base/parts/ipc/common/ipc.js'
import { IVoidSCMService } from '../common/orbitSCMTypes.js'
import { IMainProcessService } from '../../../../platform/ipc/common/mainProcessService.js'
import { IVoidSettingsService } from '../common/orbitSettingsService.js'
import { IConvertToLLMMessageService } from './convertToLLMMessageService.js'
import { ILLMMessageService } from '../common/sendLLMMessageService.js'
import { ModelSelection, OverridesOfModel, ModelSelectionOptions } from '../common/orbitSettingsTypes.js'
import { gitCommitMessage_systemMessage, gitCommitMessage_userMessage } from '../common/prompt/prompts.js'
import { getErrorMessage, LLMChatMessage } from '../common/sendLLMMessageTypes.js'
import { extractCommitMessage } from '../common/gitHelpers.js'
import { VOID_OPEN_SETTINGS_ACTION_ID } from './orbitSettingsPane.js'
import { CancellationError, isCancellationError } from '../../../../base/common/errors.js'
import { registerSingleton, InstantiationType } from '../../../../platform/instantiation/common/extensions.js'
import { createDecorator, ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js'
import { Disposable } from '../../../../base/common/lifecycle.js'
import { INotificationService, Severity } from '../../../../platform/notification/common/notification.js'
import { INativeHostService } from '../../../../platform/native/common/native.js'

export interface IGenerateCommitMessageService {
	readonly _serviceBrand: undefined
	/** Writes a message for the staged changes, or for all changes when nothing is staged, into the input box of the repository. */
	generateCommitMessage(rootUri?: URI, token?: CancellationToken): Promise<void>
	abort(): void
}

export const IGenerateCommitMessageService = createDecorator<IGenerateCommitMessageService>('voidGenerateCommitMessageService');

const loadingContextKey = 'voidSCMGenerateCommitMessageLoading'

class GenerateCommitMessageService extends Disposable implements IGenerateCommitMessageService {
	readonly _serviceBrand: undefined;
	private current: CancellationTokenSource | undefined
	private voidSCM: IVoidSCMService
	private loadingContextKey: IContextKey<boolean>

	constructor(
		@ISCMService private readonly scmService: ISCMService,
		@IMainProcessService mainProcessService: IMainProcessService,
		@IVoidSettingsService private readonly voidSettingsService: IVoidSettingsService,
		@IConvertToLLMMessageService private readonly convertToLLMMessageService: IConvertToLLMMessageService,
		@ILLMMessageService private readonly llmMessageService: ILLMMessageService,
		@IContextKeyService private readonly contextKeyService: IContextKeyService,
		@INotificationService private readonly notificationService: INotificationService,
		@ICommandService private readonly commandService: ICommandService,
		@INativeHostService nativeHostService: INativeHostService,
	) {
		super()
		this.loadingContextKey = this.contextKeyService.createKey(loadingContextKey, false)
		this.voidSCM = ProxyChannel.toService<IVoidSCMService>(mainProcessService.getChannel('void-channel-scm'), { context: nativeHostService.windowId })
	}

	async generateCommitMessage(rootUri?: URI, token: CancellationToken = CancellationToken.None) {
		this.abort()
		const run = this.current = new CancellationTokenSource(token)
		this.loadingContextKey.set(true)
		let restoreInput: (() => void) | undefined
		try {
			const { modelSelectionOfFeature, optionsOfModelSelection, overridesOfModel } = this.voidSettingsService.state
			const modelSelection = modelSelectionOfFeature['SCM']
			if (!modelSelection) {
				this.showNoModel()
				return
			}
			const { path, input } = this.gitRepoInfo(rootUri)
			const [stat, sampledDiffs, branch, log] = await Promise.all([
				this.voidSCM.gitStat(path),
				this.voidSCM.gitSampledDiffs(path),
				this.voidSCM.gitBranch(path),
				this.voidSCM.gitLog(path)
			])
			if (run.token.isCancellationRequested) return
			if (!stat && !sampledDiffs) throw new Error('There are no changes to describe.')

			const { messages, separateSystemMessage } = this.convertToLLMMessageService.prepareLLMSimpleMessages({
				simpleMessages: [{ role: 'user', content: gitCommitMessage_userMessage(stat, sampledDiffs, branch, log) }],
				systemMessage: gitCommitMessage_systemMessage,
				modelSelection,
				featureName: 'SCM',
			})

			const before = input.value
			restoreInput = () => input.setValue(before, false)
			const answer = await this.sendLLMMessage({
				messages,
				separateSystemMessage,
				modelSelection,
				modelSelectionOptions: optionsOfModelSelection['SCM'][modelSelection.providerName]?.[modelSelection.modelName],
				overridesOfModel,
			}, partial => {
				const message = extractCommitMessage(partial, false)
				if (message) input.setValue(message, false)
			}, run.token)
			const message = extractCommitMessage(answer, true)
			if (!message) throw new Error('The model did not return a commit message.')
			input.setValue(message, false)
		} catch (error) {
			restoreInput?.() // do not leave half a message in place of what the user had typed
			if (!isCancellationError(error)) {
				const message = getErrorMessage(error)
				console.error('[Orbit] Commit message:', error)
				this.notificationService.error(localize('orbitCommitMessageFailed', "Could not generate a commit message. {0}", message))
			}
		} finally {
			if (this.current === run) {
				this.current = undefined
				this.loadingContextKey.set(false)
			}
			run.dispose()
		}
	}

	abort() {
		this.current?.cancel()
	}

	private showNoModel() {
		this.notificationService.prompt(
			Severity.Info,
			localize('orbitCommitMessageNoModel', "Choose a model for commit messages first."),
			[{ label: localize('orbitOpenSettings', "Open Orbit Settings"), run: () => this.commandService.executeCommand(VOID_OPEN_SETTINGS_ACTION_ID) }],
		)
	}

	/** The repository whose input box was used, otherwise the first one. */
	private gitRepoInfo(rootUri: URI | undefined) {
		const repos = [...this.scmService.repositories].filter(repo => repo.provider.contextValue === 'git')
		const repo = repos.find(repo => isEqual(repo.provider.rootUri, rootUri)) ?? repos[0]
		if (!repo?.provider.rootUri) { throw new Error('No git repository is open.') }
		return { path: repo.provider.rootUri.fsPath, input: repo.input }
	}

	private sendLLMMessage(
		request: { messages: LLMChatMessage[], separateSystemMessage: string | undefined, modelSelection: ModelSelection, modelSelectionOptions: ModelSelectionOptions | undefined, overridesOfModel: OverridesOfModel },
		onPartial: (fullText: string) => void,
		token: CancellationToken,
	): Promise<string> {
		return new Promise((resolve, reject) => {
			const requestId = this.llmMessageService.sendLLMMessage({
				...request,
				messagesType: 'chatMessages',
				chatMode: null,
				onText: ({ fullText }) => { if (!token.isCancellationRequested) onPartial(fullText) },
				onFinalMessage: ({ fullText }) => resolve(fullText),
				onError: ({ message, fullError }) => reject(fullError ?? new Error(message)),
				onAbort: () => reject(new CancellationError()),
				logging: { loggingName: 'VoidSCM - Commit Message' },
			})
			token.onCancellationRequested(() => {
				if (requestId) this.llmMessageService.abort(requestId)
				reject(new CancellationError())
			})
		})
	}
}

class GenerateCommitMessageAction extends Action2 {
	constructor() {
		super({
			id: 'void.generateCommitMessageAction',
			title: localize2('voidCommitMessagePrompt', 'Orbit: Generate Commit Message'),
			icon: ThemeIcon.fromId('sparkle'),
			tooltip: localize2('voidCommitMessagePromptTooltip', 'Orbit: Generate Commit Message'),
			f1: true,
			menu: [{
				id: MenuId.SCMInputBox,
				when: ContextKeyExpr.and(ContextKeyExpr.equals('scmProvider', 'git'), ContextKeyExpr.equals(loadingContextKey, false)),
				group: 'inline'
			}]
		})
	}

	async run(accessor: ServicesAccessor, rootUri?: URI, _context?: unknown, token?: CancellationToken): Promise<void> {
		const generateCommitMessageService = accessor.get(IGenerateCommitMessageService)
		await generateCommitMessageService.generateCommitMessage(rootUri, token)
	}
}

class LoadingGenerateCommitMessageAction extends Action2 {
	constructor() {
		super({
			id: 'void.loadingGenerateCommitMessageAction',
			title: localize2('voidCommitMessagePromptCancel', 'Orbit: Cancel Commit Message Generation'),
			icon: ThemeIcon.fromId('stop-circle'),
			tooltip: localize2('voidCommitMessagePromptCancelTooltip', 'Orbit: Cancel Commit Message Generation'),
			f1: false, //Having a cancel command in the command palette is more confusing than useful.
			menu: [{
				id: MenuId.SCMInputBox,
				when: ContextKeyExpr.and(ContextKeyExpr.equals('scmProvider', 'git'), ContextKeyExpr.equals(loadingContextKey, true)),
				group: 'inline'
			}]
		})
	}
	async run(accessor: ServicesAccessor): Promise<void> {
		const generateCommitMessageService = accessor.get(IGenerateCommitMessageService)
		generateCommitMessageService.abort()
	}
}

registerAction2(GenerateCommitMessageAction)
registerAction2(LoadingGenerateCommitMessageAction)
registerSingleton(IGenerateCommitMessageService, GenerateCommitMessageService, InstantiationType.Delayed)
