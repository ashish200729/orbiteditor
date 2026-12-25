/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

// disable foreign import complaints
/* eslint-disable */
import { MistralCore } from '@mistralai/mistralai/core.js';
import { fimComplete } from '@mistralai/mistralai/funcs/fimComplete.js';
/* eslint-enable */

import { ModelListParams, OllamaModelResponse, OnError, OpenaiCompatibleModelResponse } from '../../common/sendLLMMessageTypes.js';
import { ProviderName } from '../../common/orbitSettingsTypes.js';
import { getModelCapabilities, defaultProviderSettings } from '../../common/modelCapabilities.js';
import { setDetectedModels } from '../../common/detectedModelInfo.js';
import { sendAnthropicChat } from './anthropicChat.js';
import { sendOpenAICompatibleChat } from './chatCompletions.js';
import { sendClinePassProviderChat } from './clinePassProviderChat.js';
import { clinePassProviderList } from './clinePassProviderList.js';
import { listOllamaModels, listOpenAICompatibleModels } from './detectModels.js';
import { sendGeminiChat } from './geminiChat.js';
import { describeError, errorOfResponse, normalizeError } from './llmErrors.js';
import { ensureOllamaModelDetected, sendOllamaChat } from './ollamaChat.js';
import { assertProviderEndpoint, guardedProviderFetch, newOpenAICompatibleSDK } from './openAIClient.js';
import type { SendChatParams_Internal, SendFIMParams_Internal } from './providerParams.js';
import { sendResponsesChat } from './responsesApi.js';

export type ListParams_Internal<ModelResponse> = ModelListParams<ModelResponse>

const onFailure = (providerName: ProviderName, modelName: string, onError: OnError) => (e: unknown) => {
	const error = normalizeError(e)
	onError({ message: describeError(error, providerName, modelName), fullError: error })
}

// ------------ OPENAI-COMPATIBLE ------------

const sendOpenAICompatibleFIM = async ({ messages: { prefix, suffix, stopTokens }, onFinalMessage, onError, settingsOfProvider, modelName: modelName_, _setAborter, providerName, overridesOfModel }: SendFIMParams_Internal) => {

	const {
		modelName,
		supportsFIM,
	} = getModelCapabilities(providerName, modelName_, overridesOfModel)

	if (!supportsFIM) {
		if (modelName === modelName_)
			onError({ message: `Model ${modelName} does not support FIM.`, fullError: null })
		else
			onError({ message: `Model ${modelName_} (${modelName}) does not support FIM.`, fullError: null })
		return
	}

	const openai = await newOpenAICompatibleSDK({ providerName, settingsOfProvider })
	const controller = new AbortController()
	_setAborter(() => controller.abort())
	openai.completions
		.create({
			model: modelName,
			prompt: prefix,
			suffix: suffix,
			stop: stopTokens,
			max_tokens: 300,
		}, { signal: controller.signal })
		.then(async response => {
			const fullText = response.choices[0]?.text ?? ''
			onFinalMessage({ fullText, fullReasoning: '', anthropicReasoning: null });
		})
		.catch(onFailure(providerName, modelName, onError))
}

const openAICompatibleList = ({ onSuccess, onError, settingsOfProvider, providerName }: ListParams_Internal<OpenaiCompatibleModelResponse>) => {
	listOpenAICompatibleModels(providerName, settingsOfProvider).then(({ models, detected }) => {
		setDetectedModels(providerName, detected)
		onSuccess({ models, detected })
	}).catch(e => onError({ error: normalizeError(e).message }))
}


// ------------ MISTRAL ------------
// https://docs.mistral.ai/api/#tag/fim
const sendMistralFIM = ({ messages, onFinalMessage, onError, settingsOfProvider, overridesOfModel, modelName: modelName_, _setAborter, providerName }: SendFIMParams_Internal) => {
	const { modelName, supportsFIM } = getModelCapabilities(providerName, modelName_, overridesOfModel)
	if (!supportsFIM) {
		if (modelName === modelName_)
			onError({ message: `Model ${modelName} does not support FIM.`, fullError: null })
		else
			onError({ message: `Model ${modelName_} (${modelName}) does not support FIM.`, fullError: null })
		return
	}

	const mistral = new MistralCore({ apiKey: settingsOfProvider.mistral.apiKey })
	// Abort support: cancel the HTTP request via fetchOptions.signal, and a settled flag
	// so a late resolve/reject after abort can't fire a spurious callback.
	const controller = new AbortController()
	let settled = false
	_setAborter(() => { settled = true; controller.abort() })
	fimComplete(mistral,
		{
			model: modelName,
			prompt: messages.prefix,
			suffix: messages.suffix,
			stream: false,
			maxTokens: 300,
			stop: messages.stopTokens,
		},
		{ fetchOptions: { signal: controller.signal } })
		.then(async response => {
			if (settled) return;

			let content = response?.ok ? response.value.choices?.[0]?.message?.content ?? '' : '';
			const fullText = typeof content === 'string' ? content
				: content.map(chunk => (chunk.type === 'text' ? chunk.text : '')).join('')

			onFinalMessage({ fullText, fullReasoning: '', anthropicReasoning: null });
		})
		.catch(error => {
			if (settled) return;
			onFailure(providerName, modelName, onError)(error);
		})
}


// ------------ OLLAMA ------------
const ollamaList = ({ onSuccess, onError, settingsOfProvider }: ListParams_Internal<OllamaModelResponse>) => {
	listOllamaModels(settingsOfProvider.ollama.endpoint).then(({ models, detected }) => {
		setDetectedModels('ollama', detected)
		onSuccess({ models, detected })
	}).catch(e => onError({ error: normalizeError(e).message }))
}

const sendOllamaFIM = async ({ messages, onFinalMessage, onError, settingsOfProvider, modelName, providerName, overridesOfModel, _setAborter }: SendFIMParams_Internal) => {
	// if the endpoint is empty we want this to fail - the user should type it in
	const { endpoint } = settingsOfProvider.ollama
	if (!endpoint) throw new Error(`The Ollama endpoint is empty. Set it in Orbit's Settings (the default is ${defaultProviderSettings.ollama.endpoint}).`)
	const controller = new AbortController()
	_setAborter(() => controller.abort())
	try {
		const base = assertProviderEndpoint(endpoint, 'ollama').replace(/\/+$/, '')
		await ensureOllamaModelDetected(base, modelName)
		const response = await guardedProviderFetch('ollama')(`${base}/api/generate`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({
				model: modelName,
				prompt: messages.prefix,
				suffix: messages.suffix,
				raw: true,
				stream: false,
				options: {
					stop: messages.stopTokens,
					num_predict: 300, // max tokens
					// the same as for chat: Ollama loads the model again whenever this changes
					num_ctx: getModelCapabilities(providerName, modelName, overridesOfModel).contextWindow,
				},
			}),
			signal: controller.signal,
		} as any) as unknown as Response
		if (!response.ok) throw await errorOfResponse(response)
		const body = await response.json() as { response?: string }
		onFinalMessage({ fullText: body.response ?? '', fullReasoning: '', anthropicReasoning: null })
	}
	catch (e) { onFailure(providerName, modelName, onError)(e) }
}


type CallFnOfProvider = {
	[providerName in ProviderName]: {
		sendChat: (params: SendChatParams_Internal) => Promise<void>;
		sendFIM: ((params: SendFIMParams_Internal) => void) | null;
		list: ((params: ListParams_Internal<any>) => void) | null;
	}
}

export const sendLLMMessageToProviderImplementation = {
	anthropic: {
		sendChat: sendAnthropicChat,
		sendFIM: null,
		list: null,
	},
	openAI: {
		sendChat: sendResponsesChat,
		sendFIM: null,
		list: null,
	},
	openAICodex: {
		sendChat: sendResponsesChat,
		sendFIM: null,
		list: null,
	},
	xAISuperGrok: {
		sendChat: sendResponsesChat,
		sendFIM: null,
		list: null,
	},
	clinePass: {
		sendChat: sendClinePassProviderChat,
		sendFIM: null,
		list: clinePassProviderList,
	},
	xAI: {
		sendChat: sendResponsesChat,
		sendFIM: null,
		list: null,
	},
	gemini: {
		sendChat: sendGeminiChat,
		sendFIM: null,
		list: null,
	},
	mistral: {
		sendChat: sendOpenAICompatibleChat,
		sendFIM: sendMistralFIM,
		list: null,
	},
	ollama: {
		sendChat: sendOllamaChat,
		sendFIM: sendOllamaFIM,
		list: ollamaList,
	},
	openAICompatible: {
		sendChat: sendOpenAICompatibleChat,
		sendFIM: sendOpenAICompatibleFIM,
		list: null,
	},
	openRouter: {
		sendChat: sendOpenAICompatibleChat,
		sendFIM: sendOpenAICompatibleFIM,
		list: null,
	},
	vLLM: {
		sendChat: sendOpenAICompatibleChat,
		sendFIM: sendOpenAICompatibleFIM,
		list: openAICompatibleList,
	},
	deepseek: {
		sendChat: sendOpenAICompatibleChat,
		sendFIM: null,
		list: null,
	},
	groq: {
		sendChat: sendOpenAICompatibleChat,
		sendFIM: null,
		list: null,
	},

	lmStudio: {
		// lmStudio has no suffix parameter in /completions, so sendFIM might not work
		sendChat: sendOpenAICompatibleChat,
		sendFIM: sendOpenAICompatibleFIM,
		list: openAICompatibleList,
	},
	liteLLM: {
		sendChat: sendOpenAICompatibleChat,
		sendFIM: sendOpenAICompatibleFIM,
		list: null,
	},
	googleVertex: {
		sendChat: sendOpenAICompatibleChat,
		sendFIM: null,
		list: null,
	},
	microsoftAzure: {
		sendChat: sendOpenAICompatibleChat,
		sendFIM: null,
		list: null,
	},
	awsBedrock: {
		sendChat: sendOpenAICompatibleChat,
		sendFIM: null,
		list: null,
	},

} satisfies CallFnOfProvider




/*
FIM info (this may be useful in the future with vLLM, but in most cases the only way to use FIM is if the provider explicitly supports it):

qwen2.5-coder https://ollama.com/library/qwen2.5-coder/blobs/e94a8ecb9327
<|fim_prefix|>{{ .Prompt }}<|fim_suffix|>{{ .Suffix }}<|fim_middle|>

codestral https://ollama.com/library/codestral/blobs/51707752a87c
[SUFFIX]{{ .Suffix }}[PREFIX] {{ .Prompt }}

deepseek-coder-v2 https://ollama.com/library/deepseek-coder-v2/blobs/22091531faf0
<｜fim▁begin｜>{{ .Prompt }}<｜fim▁hole｜>{{ .Suffix }}<｜fim▁end｜>

starcoder2 https://ollama.com/library/starcoder2/blobs/3b190e68fefe
<file_sep>
<fim_prefix>
{{ .Prompt }}<fim_suffix>{{ .Suffix }}<fim_middle>
<|end_of_text|>

codegemma https://ollama.com/library/codegemma:2b/blobs/48d9a8140749
<|fim_prefix|>{{ .Prompt }}<|fim_suffix|>{{ .Suffix }}<|fim_middle|>

*/
