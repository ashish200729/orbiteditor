/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import { EventLLMMessageOnTextParams, EventLLMMessageOnErrorParams, EventLLMMessageOnFinalMessageParams, ServiceSendLLMMessageParams, MainSendLLMMessageParams, MainLLMMessageAbortParams, ServiceModelListParams, EventModelListOnSuccessParams, EventModelListOnErrorParams, MainModelListParams, MainClinePassProviderListParams, OllamaModelResponse, OpenaiCompatibleModelResponse, ClinePassModelResponse, ClinePassServiceModelListParams, TestConnectionResult, DetectedModelInfo, } from './sendLLMMessageTypes.js';

import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { registerSingleton, InstantiationType } from '../../../../platform/instantiation/common/extensions.js';
import { IChannel } from '../../../../base/parts/ipc/common/ipc.js';
import { IMainProcessService } from '../../../../platform/ipc/common/mainProcessService.js';
import { withConfiguredToolsOnly } from './webTools.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { Event } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { IVoidSettingsService } from './orbitSettingsService.js';
import { ProviderName } from './orbitSettingsTypes.js';
import { setDetectedModels } from './detectedModelInfo.js';
import { learnCharsPerToken } from './tokenEstimate.js';
import { availableTools, InternalToolInfo } from './prompt/prompts.js';
import { getModelCapabilities } from './modelCapabilities.js';
import { IMCPService } from './mcpService.js';
import { safeForLog } from './helpers/sanitizeForLog.js';

// calls channel to implement features
export const ILLMMessageService = createDecorator<ILLMMessageService>('llmMessageService');

export interface ILLMMessageService {
	readonly _serviceBrand: undefined;
	sendLLMMessage: (params: ServiceSendLLMMessageParams) => string | null;
	abort: (requestId: string) => void;
	ollamaList: (params: ServiceModelListParams<OllamaModelResponse>) => void;
	openAICompatibleList: (params: ServiceModelListParams<OpenaiCompatibleModelResponse>) => void;
	clinePassProviderList: (params: ClinePassServiceModelListParams<ClinePassModelResponse>) => void;
	/** Checks the saved settings of a provider with a small real request. Never rejects. */
	testConnection(providerName: ProviderName): Promise<TestConnectionResult>;
	/** Asks a provider what its models can do and uses the answer from then on. Returns the models. */
	detectModels(providerName: ProviderName): Promise<DetectedModelInfo[]>;
}


// open this file side by side with llmMessageChannel
export class LLMMessageService extends Disposable implements ILLMMessageService {

	readonly _serviceBrand: undefined;
	private readonly channel: IChannel // LLMMessageChannel

	// sendLLMMessage
	private readonly llmMessageHooks = {
		onText: {} as { [eventId: string]: ((params: EventLLMMessageOnTextParams) => void) },
		onFinalMessage: {} as { [eventId: string]: ((params: EventLLMMessageOnFinalMessageParams) => void) },
		onError: {} as { [eventId: string]: ((params: EventLLMMessageOnErrorParams) => void) },
		onAbort: {} as { [eventId: string]: (() => void) }, // NOT sent over the channel, result is instant when we call .abort()
	}

	// list hooks
	private readonly listHooks = {
		ollama: {
			success: {} as { [eventId: string]: ((params: EventModelListOnSuccessParams<OllamaModelResponse>) => void) },
			error: {} as { [eventId: string]: ((params: EventModelListOnErrorParams<OllamaModelResponse>) => void) },
		},
		openAICompat: {
			success: {} as { [eventId: string]: ((params: EventModelListOnSuccessParams<OpenaiCompatibleModelResponse>) => void) },
			error: {} as { [eventId: string]: ((params: EventModelListOnErrorParams<OpenaiCompatibleModelResponse>) => void) },
		},
		clinePass: {
			success: {} as { [eventId: string]: ((params: EventModelListOnSuccessParams<ClinePassModelResponse>) => void) },
			error: {} as { [eventId: string]: ((params: EventModelListOnErrorParams<ClinePassModelResponse>) => void) },
		},
	} satisfies {
		[providerName in 'ollama' | 'openAICompat' | 'clinePass']: {
			success: { [eventId: string]: ((params: EventModelListOnSuccessParams<any>) => void) },
			error: { [eventId: string]: ((params: EventModelListOnErrorParams<any>) => void) },
		}
	}

	constructor(
		@IMainProcessService private readonly mainProcessService: IMainProcessService, // used as a renderer (only usable on client side)
		@IVoidSettingsService private readonly voidSettingsService: IVoidSettingsService,
		// @INotificationService private readonly notificationService: INotificationService,
		@IMCPService private readonly mcpService: IMCPService,
	) {
		super()

		// const service = ProxyChannel.toService<LLMMessageChannel>(mainProcessService.getChannel('void-channel-sendLLMMessage')); // lets you call it like a service
		// see llmMessageChannel.ts
		this.channel = this.mainProcessService.getChannel('void-channel-llmMessage')

		// .listen sets up an IPC channel and takes a few ms, so we set up listeners immediately and add hooks to them instead
		// llm
		this._register((this.channel.listen('onText_sendLLMMessage') satisfies Event<EventLLMMessageOnTextParams>)(e => {
			this.llmMessageHooks.onText[e.requestId]?.(e)
		}))
		this._register((this.channel.listen('onFinalMessage_sendLLMMessage') satisfies Event<EventLLMMessageOnFinalMessageParams>)(e => {
			this.llmMessageHooks.onFinalMessage[e.requestId]?.(e);
			this._clearChannelHooks(e.requestId)
		}))
		this._register((this.channel.listen('onError_sendLLMMessage') satisfies Event<EventLLMMessageOnErrorParams>)(e => {
			this.llmMessageHooks.onError[e.requestId]?.(e);
			this._clearChannelHooks(e.requestId);
			// Phase 2.9 (H8) fix: strip sensitive fields (apiKey, Authorization, etc.)
			// from the error payload before logging, so we don't leak provider
			// credentials into DevTools or the renderer log.
			console.error('Error in LLMMessageService:', JSON.stringify(safeForLog(e), null, 2))
		}))
		// .list()
		this._register((this.channel.listen('onSuccess_list_ollama') satisfies Event<EventModelListOnSuccessParams<OllamaModelResponse>>)(e => {
			this.listHooks.ollama.success[e.requestId]?.(e)
			this._clearChannelHooks(e.requestId)
		}))
		this._register((this.channel.listen('onError_list_ollama') satisfies Event<EventModelListOnErrorParams<OllamaModelResponse>>)(e => {
			this.listHooks.ollama.error[e.requestId]?.(e)
			this._clearChannelHooks(e.requestId)
		}))
		this._register((this.channel.listen('onSuccess_list_openAICompatible') satisfies Event<EventModelListOnSuccessParams<OpenaiCompatibleModelResponse>>)(e => {
			this.listHooks.openAICompat.success[e.requestId]?.(e)
			this._clearChannelHooks(e.requestId)
		}))
		this._register((this.channel.listen('onError_list_openAICompatible') satisfies Event<EventModelListOnErrorParams<OpenaiCompatibleModelResponse>>)(e => {
			this.listHooks.openAICompat.error[e.requestId]?.(e)
			this._clearChannelHooks(e.requestId)
		}))
		this._register((this.channel.listen('onSuccess_list_clinePass') satisfies Event<EventModelListOnSuccessParams<ClinePassModelResponse>>)(e => {
			this.listHooks.clinePass.success[e.requestId]?.(e)
			this._clearChannelHooks(e.requestId)
		}))
		this._register((this.channel.listen('onError_list_clinePass') satisfies Event<EventModelListOnErrorParams<ClinePassModelResponse>>)(e => {
			this.listHooks.clinePass.error[e.requestId]?.(e)
			this._clearChannelHooks(e.requestId)
		}))

	}

	sendLLMMessage(params: ServiceSendLLMMessageParams) {
		const { onText, onFinalMessage, onError, onAbort, modelSelection, mcpToolsOverride, ...proxyParams } = params;

		// throw an error if no model/provider selected (this should usually never be reached, the UI should check this first, but might happen in cases like Apply where we haven't built much UI/checks yet, good practice to have check logic on backend)
		if (modelSelection === null) {
			const message = `Please add a provider in Orbit's Settings.`
			onError({ message, fullError: null })
			return null
		}

		if (params.messagesType === 'chatMessages' && (params.messages?.length ?? 0) === 0) {
			const message = `No messages detected.`
			onError({ message, fullError: null })
			return null
		}

		const { settingsOfProvider, } = this.voidSettingsService.state

		const mcpTools = mcpToolsOverride ?? this.mcpService.getMCPTools()

		// add state for request id
		const requestId = generateUuid();
		this.llmMessageHooks.onText[requestId] = onText
		this.llmMessageHooks.onFinalMessage[requestId] = (final) => {
			const promptChars = this._promptChars(params, mcpTools)
			if (promptChars !== undefined) learnCharsPerToken(modelSelection, promptChars, final.usage?.promptTokens)
			onFinalMessage(final)
		}
		this.llmMessageHooks.onError[requestId] = onError
		this.llmMessageHooks.onAbort[requestId] = onAbort // used internally only

		// params will be stripped of all its functions over the IPC channel
		this.channel.call('sendLLMMessage', {
			...proxyParams,
			toolPolicy: withConfiguredToolsOnly(proxyParams.toolPolicy, this.voidSettingsService.state.globalSettings),
			requestId,
			settingsOfProvider,
			modelSelection,
			mcpTools,
		} satisfies MainSendLLMMessageParams);

		return requestId
	}

	/** The size of what was sent, to compare with the tokens the provider counted. Undefined when images make that meaningless. */
	private _promptChars(params: ServiceSendLLMMessageParams, mcpTools: InternalToolInfo[] | undefined): number | undefined {
		if (params.messagesType !== 'chatMessages' || !params.modelSelection) return undefined
		const messages = JSON.stringify(params.messages)
		if (/"(image_url|image|inlineData)":|"type":"image"/.test(messages)) return undefined
		const { providerName, modelName } = params.modelSelection
		const { specialToolFormat } = getModelCapabilities(providerName, modelName, params.overridesOfModel)
		const tools = specialToolFormat ? availableTools(params.chatMode, mcpTools, params.toolPolicy) ?? [] : []
		return messages.length + (params.separateSystemMessage?.length ?? 0)
			+ tools.reduce((n, t) => n + t.name.length + t.description.length + JSON.stringify(t.inputSchema ?? t.params).length, 0)
	}

	async testConnection(providerName: ProviderName): Promise<TestConnectionResult> {
		try { return await this.channel.call<TestConnectionResult>('testConnection', { providerName, settingsOfProvider: this.voidSettingsService.state.settingsOfProvider }) }
		catch (e) { return { ok: false, message: e instanceof Error ? e.message : `${e}` } }
	}

	async detectModels(providerName: ProviderName): Promise<DetectedModelInfo[]> {
		const models = await this.channel.call<DetectedModelInfo[]>('detectModels', { providerName, settingsOfProvider: this.voidSettingsService.state.settingsOfProvider })
		if (models.length) setDetectedModels(providerName, models)
		return models
	}

	abort(requestId: string) {
		this.llmMessageHooks.onAbort[requestId]?.() // calling the abort hook here is instant (doesn't go over a channel)
		this.channel.call('abort', { requestId } satisfies MainLLMMessageAbortParams);
		this._clearChannelHooks(requestId)
	}


	ollamaList = (params: ServiceModelListParams<OllamaModelResponse>) => {
		const { onSuccess, onError, ...proxyParams } = params

		const { settingsOfProvider } = this.voidSettingsService.state

		// add state for request id
		const requestId_ = generateUuid();
		this.listHooks.ollama.success[requestId_] = onSuccess
		this.listHooks.ollama.error[requestId_] = onError

		this.channel.call('ollamaList', {
			...proxyParams,
			settingsOfProvider,
			providerName: 'ollama',
			requestId: requestId_,
		} satisfies MainModelListParams<OllamaModelResponse>)
	}


	openAICompatibleList = (params: ServiceModelListParams<OpenaiCompatibleModelResponse>) => {
		const { onSuccess, onError, ...proxyParams } = params

		const { settingsOfProvider } = this.voidSettingsService.state

		// add state for request id
		const requestId_ = generateUuid();
		this.listHooks.openAICompat.success[requestId_] = onSuccess
		this.listHooks.openAICompat.error[requestId_] = onError

		this.channel.call('openAICompatibleList', {
			...proxyParams,
			settingsOfProvider,
			requestId: requestId_,
		} satisfies MainModelListParams<OpenaiCompatibleModelResponse>)
	}

	clinePassProviderList = (params: ClinePassServiceModelListParams<ClinePassModelResponse>) => {
		const { onSuccess, onError, ...proxyParams } = params

		const { settingsOfProvider } = this.voidSettingsService.state

		const requestId_ = generateUuid();
		this.listHooks.clinePass.success[requestId_] = onSuccess
		this.listHooks.clinePass.error[requestId_] = onError

		this.channel.call('clinePassProviderList', {
			...proxyParams,
			settingsOfProvider,
			providerName: 'clinePass',
			requestId: requestId_,
		} satisfies MainClinePassProviderListParams<ClinePassModelResponse>)
	}

	private _clearChannelHooks(requestId: string) {
		delete this.llmMessageHooks.onText[requestId]
		delete this.llmMessageHooks.onFinalMessage[requestId]
		delete this.llmMessageHooks.onError[requestId]
		delete this.llmMessageHooks.onAbort[requestId] // was never cleared — leaked one closure per request

		delete this.listHooks.ollama.success[requestId]
		delete this.listHooks.ollama.error[requestId]

		delete this.listHooks.openAICompat.success[requestId]
		delete this.listHooks.openAICompat.error[requestId]

		delete this.listHooks.clinePass.success[requestId]
		delete this.listHooks.clinePass.error[requestId]
	}
}

registerSingleton(ILLMMessageService, LLMMessageService, InstantiationType.Eager);
