/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import { FeatureName, ModelSelection, ModelSelectionOptions, OverridesOfModel, ProviderName } from './orbitSettingsTypes.js';
import { getClinePassModelMetadata } from './clinePassModelMetadata.js';
import { getDetectedModel } from './detectedModelInfo.js';





export const defaultProviderSettings = {
	anthropic: {
		apiKey: '',
	},
	openAI: {
		apiKey: '',
	},
	openAICodex: {
	},
	xAISuperGrok: {
	},
	clinePass: {
	},
	deepseek: {
		apiKey: '',
	},
	ollama: {
		endpoint: 'http://127.0.0.1:11434',
	},
	vLLM: {
		endpoint: 'http://localhost:8000',
	},
	openRouter: {
		apiKey: '',
	},
	openAICompatible: {
		endpoint: '',
		apiKey: '',
		headersJSON: '{}', // default to {}
	},
	gemini: {
		apiKey: '',
	},
	groq: {
		apiKey: '',
	},
	xAI: {
		apiKey: '',
	},
	mistral: {
		apiKey: '',
	},
	lmStudio: {
		endpoint: 'http://localhost:1234',
	},
	liteLLM: { // https://docs.litellm.ai/docs/providers/openai_compatible
		endpoint: '',
	},
	googleVertex: { // google https://cloud.google.com/vertex-ai/generative-ai/docs/multimodal/call-vertex-using-openai-library
		region: 'us-west2',
		project: '',
	},
	microsoftAzure: { // microsoft Azure Foundry
		project: '', // really 'resource'
		apiKey: '',
		azureApiVersion: '2024-05-01-preview',
	},
	awsBedrock: {
		apiKey: '',
		region: 'us-east-1', // add region setting
		endpoint: '', // optionally allow overriding default
	},

} as const




export const defaultModelsOfProvider = {
	openAI: [ // https://developers.openai.com/api/docs/models
		'gpt-6.2-sol',
		'gpt-6.3-astra',
		'gpt-6-luna',
		'gpt-5.6-sol',
		'gpt-5.6-terra',
		'gpt-5.6-luna',
		'gpt-5.5',
		'gpt-5.4',
		'gpt-5.4-mini',
		'gpt-5.4-nano',
		'gpt-4.1',
		'gpt-4.1-mini',
		'gpt-4.1-nano',
		'o3',
		'o4-mini',
	],
	clinePass: [
		'cline-pass/glm-5.2',
		'cline-pass/kimi-k2.7-code',
		'cline-pass/kimi-k2.6',
		'cline-pass/kimi-k3',
		'cline-pass/deepseek-v4-pro',
		'cline-pass/deepseek-v4-flash',
		'cline-pass/mimo-v2.5',
		'cline-pass/mimo-v2.5-pro',
		'cline-pass/minimax-m3',
		'cline-pass/qwen3.7-max',
		'cline-pass/qwen3.7-plus',
	],
	openAICodex: [ // https://developers.openai.com/codex/models (GPT-5.x left the ChatGPT sign-in by December 2026)
		'gpt-6.2-sol',
		'gpt-6.3-astra',
		'gpt-6.2-astra',
		'gpt-6.1-sol',
		'gpt-6.1-terra',
		'gpt-6-luna',
	],
	xAISuperGrok: [
		'grok-composer-2.5-fast',
		'grok-4.5',
	],
	anthropic: [ // https://platform.claude.com/docs/en/about-claude/models/overview
		'claude-opus-5-6',
		'claude-sonnet-5-6',
		'claude-haiku-5-5',
		'claude-fable-5-2',
		'claude-opus-5-5',
		'claude-sonnet-5-5',
		'claude-fable-5-1',
		'claude-fable-5',
		'claude-opus-5',
		'claude-sonnet-5',
		'claude-opus-4-8',
		'claude-opus-4-7',
		'claude-opus-4-6',
		'claude-sonnet-4-6',
		'claude-haiku-4-5',
	],
	xAI: [ // https://docs.x.ai/developers/models
		'grok-4.7',
		'grok-4.6',
		'grok-4.5',
		'grok-4.3',
		'grok-4.20-0309-reasoning',
		'grok-4.20-0309-non-reasoning',
		'grok-build-0.1',
	],
	gemini: [ // https://ai.google.dev/gemini-api/docs/models
		'gemini-3.8-flash',
		'gemini-3.1-pro-preview',
		'gemini-3.6-flash',
		'gemini-3.5-flash-lite',
		'gemini-3.1-flash-lite',
		'gemini-2.5-pro',
		'gemini-2.5-flash',
		'gemini-2.5-flash-lite',
	],
	deepseek: [ // https://api-docs.deepseek.com/quick_start/pricing
		'deepseek-flash',
		'deepseek-v4-pro',
		'deepseek-v4-flash', // routed to the current Flash model
	],
	ollama: [ // autodetected
	],
	vLLM: [ // autodetected
	],
	lmStudio: [], // autodetected

	openRouter: [ // https://openrouter.ai/models
		'anthropic/claude-opus-5.5',
		'anthropic/claude-sonnet-5.5',
		'openai/gpt-6.2-sol',
		'google/gemini-3.8-flash',
		'deepseek/deepseek-v4.1-flash',
		'moonshotai/kimi-k3',
		'z-ai/glm-5.3-flash',
		'qwen/qwen3.8-27b',
	],
	groq: [ // https://console.groq.com/docs/models
		'openai/gpt-oss-120b',
		'openai/gpt-oss-20b',
		'qwen/qwen3.8-27b',
	],
	mistral: [ // https://docs.mistral.ai/models
		'mistral-large-latest',
		'mistral-medium-latest',
		'codestral-latest',
		'ministral-14b-latest',
		'ministral-8b-latest',
		'ministral-3b-latest',
	],
	openAICompatible: [], // fallback
	googleVertex: [],
	microsoftAzure: [],
	awsBedrock: [],
	liteLLM: [],


} as const satisfies Record<ProviderName, string[]>

/**
 * Models that a provider has switched off, and what it recommends instead. A saved selection of one of these
 * moves to the successor; without it, every request would fail with "model not found".
 */
const successorsOfRetiredModels: { [providerName in ProviderName]?: { [retiredModel: string]: string } } = {
	anthropic: {
		'claude-opus-4-1': 'claude-opus-5-6',
		'claude-opus-4-0': 'claude-opus-5-6',
		'claude-3-opus-latest': 'claude-opus-5-6',
		'claude-sonnet-4-5': 'claude-sonnet-5-6',
		'claude-sonnet-4-0': 'claude-sonnet-5-6',
		'claude-3-7-sonnet-latest': 'claude-sonnet-5-6',
		'claude-3-5-sonnet-latest': 'claude-sonnet-5-6',
		'claude-3-5-haiku-latest': 'claude-haiku-5-5',
	},
	openAICodex: {
		'gpt-5.6-sol': 'gpt-6.2-sol',
		'gpt-5.6-terra': 'gpt-6.1-terra',
		'gpt-5.6-luna': 'gpt-6-luna',
		'gpt-5.5': 'gpt-6.2-sol',
		'gpt-5.4-mini': 'gpt-6-luna',
	},
	gemini: {
		'gemini-3.5-flash': 'gemini-3.6-flash',
		'gemini-3-flash-preview': 'gemini-3.6-flash',
		'gemini-2.5-pro-exp-03-25': 'gemini-2.5-pro',
		'gemini-2.5-pro-preview-05-06': 'gemini-2.5-pro',
		'gemini-2.5-flash-preview-04-17': 'gemini-2.5-flash',
		'gemini-2.0-flash': 'gemini-2.5-flash',
		'gemini-2.0-flash-lite': 'gemini-2.5-flash-lite',
	},
	deepseek: {
		'deepseek-chat': 'deepseek-flash',
		'deepseek-reasoner': 'deepseek-flash',
	},
	groq: {
		'llama-3.3-70b-versatile': 'openai/gpt-oss-120b',
		'llama-3.1-8b-instant': 'openai/gpt-oss-20b',
	},
	mistral: {
		'devstral-small-latest': 'mistral-medium-latest',
		'devstral-medium-latest': 'mistral-medium-latest',
	},
}
export const successorOfRetiredModel = (providerName: ProviderName, modelName: string): string | undefined =>
	successorsOfRetiredModels[providerName]?.[modelName]



export type VoidStaticModelInfo = { // not stateful
	// Void uses the information below to know how to handle each model.
	// for some examples, see openAIModelOptions and anthropicModelOptions (below).

	contextWindow: number; // input tokens
	reservedOutputTokenSpace: number | null; // reserve this much space in the context window for output, defaults to 4096 if null

	supportsSystemMessage: false | 'system-role' | 'developer-role' | 'separated'; // typically you should use 'system-role'. 'separated' means the system message is passed as a separate field (e.g. anthropic)
	specialToolFormat?: 'openai-style' | 'anthropic-style' | 'gemini-style', // Whether the model calls tools natively. Left out means it does not, and Orbit describes the tools as XML in the prompt instead. getModelCapabilities maps any native style to the one that the provider's API speaks
	supportsVision?: boolean; // whether the model accepts images. Left out means "decide from the name", see supportsVisionByName
	supportsFIM: boolean; // whether the model was specifically designed for autocomplete or "FIM" ("fill-in-middle" format)

	additionalOpenAIPayload?: { [key: string]: unknown } // additional payload in the message body for requests that are openai-compatible (ollama, vllm, openai, openrouter, etc)

	// reasoning options
	reasoningCapabilities: false | {
		readonly supportsReasoning: true; // for clarity, this must be true if anything below is specified
		readonly canTurnOffReasoning: boolean; // whether or not the user can disable reasoning mode (false if the model only supports reasoning)
		readonly canIOReasoning: boolean; // whether or not the model actually outputs reasoning (eg o1 lets us control reasoning but not output it)
		readonly reasoningReservedOutputTokenSpace?: number; // overrides normal reservedOutputTokenSpace
		readonly reasoningSlider?:
		| undefined
		| { type: 'budget_slider'; min: number; max: number; default: number } // anthropic supports this (reasoning budget)
		| { type: 'effort_slider'; values: string[]; default: string } // openai-compatible supports this (reasoning effort)

		// if it's open source and specifically outputs think tags, put the think tags here and we'll parse them out (e.g. ollama)
		readonly openSourceThinkTags?: [string, string];

		// the only other field related to reasoning is "providerReasoningIOSettings", which varies by provider.
	};


	// --- below is just informative, not used in sending / receiving, cannot be customized in settings ---
	cost: {
		input: number;
		output: number;
		cache_read?: number;
		cache_write?: number;
	}
	downloadable: false | {
		sizeGb: number | 'not-known'
	}
}
// if you change the above type, remember to update the Settings link



export const modelOverrideKeys = [
	'contextWindow',
	'reservedOutputTokenSpace',
	'supportsSystemMessage',
	'specialToolFormat',
	'supportsVision',
	'supportsFIM',
	'reasoningCapabilities',
	'additionalOpenAIPayload'
] as const

export type ModelOverrides = Pick<
	VoidStaticModelInfo,
	(typeof modelOverrideKeys)[number]
>




type ProviderReasoningIOSettings = {
	// include this in payload to get reasoning
	input?: {
		includeInPayload?: (reasoningState: SendableReasoningInfo) => null | { [key: string]: any },
		// sent when the user turned reasoning off, for APIs where it is on unless told otherwise
		payloadWhenOff?: { [key: string]: any },
	};
	// nameOfFieldInDelta: reasoning output is in response.choices[0].delta[deltaReasoningField]
	// needsManualParse: whether we must manually parse out the <think> tags
	output?:
	| { nameOfFieldInDelta?: string, needsManualParse?: undefined, }
	| { nameOfFieldInDelta?: undefined, needsManualParse?: true, };
}

type VoidStaticProviderInfo = { // doesn't change (not stateful)
	providerReasoningIOSettings?: ProviderReasoningIOSettings; // input/output settings around thinking (allowed to be empty) - only applied if the model supports reasoning output
	modelOptions: { [key: string]: VoidStaticModelInfo };
	modelOptionsFallback: (modelName: string, fallbackKnownValues?: Partial<VoidStaticModelInfo>) => (VoidStaticModelInfo & { modelName: string, recognizedModelName: string }) | null;
}



// Used for models Orbit has never heard of. New models ship constantly, and nearly all of them accept a
// system message, native tool calls and a large context. Assuming less silently breaks Agent mode: a
// 4k window trims the system prompt away and an unset tool format sends no tools at all.
const defaultModelOptions = {
	contextWindow: 128_000,
	reservedOutputTokenSpace: 8_192,
	cost: { input: 0, output: 0 },
	downloadable: false,
	supportsFIM: false,
	reasoningCapabilities: false,
} as const satisfies Partial<VoidStaticModelInfo>

/** The wire format that Orbit speaks to each provider. */
export type LLMTransport = 'anthropic' | 'gemini' | 'responses' | 'ollama' | 'chat-completions'
export const transportOfProvider = (providerName: ProviderName): LLMTransport => {
	switch (providerName) {
		case 'anthropic': return 'anthropic'
		case 'gemini': return 'gemini'
		// GPT-6 models accept tools together with reasoning only on the Responses API, and xAI has deprecated chat completions
		case 'openAI': case 'openAICodex': case 'xAI': case 'xAISuperGrok': return 'responses'
		case 'ollama': return 'ollama' // its OpenAI-compatible endpoint ignores num_ctx
		default: return 'chat-completions'
	}
}

/** The native tool format of a provider's API. Models that cannot use it get XML tools (specialToolFormat undefined). */
const nativeToolFormatOfProvider = (providerName: ProviderName): NonNullable<VoidStaticModelInfo['specialToolFormat']> => {
	const transport = transportOfProvider(providerName)
	return transport === 'anthropic' ? 'anthropic-style' : transport === 'gemini' ? 'gemini-style' : 'openai-style'
}

const unrecognizedModelProtocol = (providerName: ProviderName): Pick<VoidStaticModelInfo, 'supportsSystemMessage' | 'specialToolFormat'> => ({
	supportsSystemMessage: providerName === 'anthropic' || providerName === 'gemini' ? 'separated' : 'system-role',
	specialToolFormat: nativeToolFormatOfProvider(providerName),
})

/**
 * Whether a model accepts images, judged by its name. Current models nearly all do, so only known text-only
 * families are listed. If this is wrong the server says so and Orbit resends without the images.
 */
const supportsVisionByName = (modelName: string): boolean => {
	const name = modelName.toLowerCase()
	if (/vision|multimodal|omni|llava|pixtral|[-/.\d]vl\b|\d\.?\d*v\b/.test(name)) return true
	return ![
		/deepseek/, /gpt-oss/, /gpt-3\.5/, /\bo1-(mini|preview)/, /\bo3-mini/,
		/grok-?(2|3|code|composer)/, /qwq/, /qwen-?2/, /qwen-?3(?!\.[5-9])/, /qwen.*coder/,
		/llama-?[23]/, /codestral|devstral|magistral|mixtral|mistral-?(7b|nemo)|openhands/, /starcoder|codegemma|gemma-?2/,
		/phi-?[34]/, /\bglm-?[45]/, /minimax-?m[12]/, /kimi-?k2(?!\.[5-9])/,
	].some(textOnly => textOnly.test(name))
}

const openSourceModelOptions_assumingOAICompat = {
	'deepseekR1': {
		supportsFIM: false,
		supportsSystemMessage: false,
		reasoningCapabilities: { supportsReasoning: true, canTurnOffReasoning: false, canIOReasoning: true, openSourceThinkTags: ['<think>', '</think>'] },
		contextWindow: 64_000, reservedOutputTokenSpace: 8_192,
	},
	'deepseekCoderV3': {
		supportsFIM: false,
		supportsSystemMessage: 'system-role',
		reasoningCapabilities: false,
		specialToolFormat: 'openai-style', // deepseek-V3/V2 family supports native OAI function calling
		contextWindow: 128_000, reservedOutputTokenSpace: 8_192,
	},
	'deepseekCoderV2': {
		supportsFIM: false,
		supportsSystemMessage: false, // unstable
		reasoningCapabilities: false,
		specialToolFormat: 'openai-style', // deepseek-V2 family supports native OAI function calling
		contextWindow: 32_000, reservedOutputTokenSpace: 4_096,
	},
	'codestral': {
		supportsFIM: true,
		supportsSystemMessage: 'system-role',
		specialToolFormat: 'openai-style',
		reasoningCapabilities: false,
		contextWindow: 128_000, reservedOutputTokenSpace: 8_192,
	},
	'devstral': {
		supportsFIM: false,
		supportsSystemMessage: 'system-role',
		specialToolFormat: 'openai-style',
		reasoningCapabilities: false,
		contextWindow: 131_000, reservedOutputTokenSpace: 8_192,
	},
	'openhands-lm-32b': { // https://www.all-hands.dev/blog/introducing-openhands-lm-32b----a-strong-open-coding-agent-model
		supportsFIM: false,
		supportsSystemMessage: 'system-role',
		reasoningCapabilities: false, // built on qwen 2.5 32B instruct
		contextWindow: 128_000, reservedOutputTokenSpace: 4_096
	},

	// really only phi4-reasoning supports reasoning... simpler to combine them though
	'phi4': {
		supportsFIM: false,
		supportsSystemMessage: 'system-role',
		reasoningCapabilities: { supportsReasoning: true, canTurnOffReasoning: true, canIOReasoning: true, openSourceThinkTags: ['<think>', '</think>'] },
		contextWindow: 16_000, reservedOutputTokenSpace: 4_096,
	},

	'gemma': { // https://news.ycombinator.com/item?id=43451406
		supportsFIM: false,
		supportsSystemMessage: 'system-role',
		reasoningCapabilities: false,
		contextWindow: 32_000, reservedOutputTokenSpace: 4_096,
	},

	// GLM family (fallback defaults for OpenRouter z-ai/glm-* models)
	'glm4.6': {
		supportsFIM: false,
		supportsSystemMessage: 'system-role',
		specialToolFormat: 'openai-style',
		reasoningCapabilities: false,
		contextWindow: 200_000, reservedOutputTokenSpace: 8_192,
	},


	// llama 4 https://ai.meta.com/blog/llama-4-multimodal-intelligence/
	'llama4-scout': {
		supportsFIM: false,
		supportsSystemMessage: 'system-role',
		specialToolFormat: 'openai-style',
		reasoningCapabilities: false,
		contextWindow: 128_000, reservedOutputTokenSpace: 8_192,
	},
	'llama4-maverick': {
		supportsFIM: false,
		supportsSystemMessage: 'system-role',
		specialToolFormat: 'openai-style',
		reasoningCapabilities: false,
		contextWindow: 128_000, reservedOutputTokenSpace: 8_192,
	},

	// llama 3
	'llama3': {
		supportsFIM: false,
		supportsSystemMessage: 'system-role',
		reasoningCapabilities: false,
		contextWindow: 8_192, reservedOutputTokenSpace: 4_096,
	},
	'llama3.1': {
		supportsFIM: false,
		supportsSystemMessage: 'system-role',
		specialToolFormat: 'openai-style',
		reasoningCapabilities: false,
		contextWindow: 128_000, reservedOutputTokenSpace: 4_096,
	},
	'llama3.2': {
		supportsFIM: false,
		supportsSystemMessage: 'system-role',
		specialToolFormat: 'openai-style',
		reasoningCapabilities: false,
		contextWindow: 128_000, reservedOutputTokenSpace: 4_096,
	},
	'llama3.3': {
		supportsFIM: false,
		supportsSystemMessage: 'system-role',
		specialToolFormat: 'openai-style',
		reasoningCapabilities: false,
		contextWindow: 128_000, reservedOutputTokenSpace: 4_096,
	},
	// qwen
	'qwen2.5coder': {
		supportsFIM: true,
		supportsSystemMessage: 'system-role',
		reasoningCapabilities: false,
		contextWindow: 32_000, reservedOutputTokenSpace: 4_096,
	},
	'qwq': {
		supportsFIM: false, // no FIM, yes reasoning
		supportsSystemMessage: 'system-role',
		specialToolFormat: 'openai-style',
		reasoningCapabilities: { supportsReasoning: true, canTurnOffReasoning: false, canIOReasoning: true, openSourceThinkTags: ['<think>', '</think>'] },
		contextWindow: 128_000, reservedOutputTokenSpace: 8_192,
	},
	'qwen3': {
		supportsFIM: false, // replaces QwQ
		supportsSystemMessage: 'system-role',
		specialToolFormat: 'openai-style',
		reasoningCapabilities: { supportsReasoning: true, canTurnOffReasoning: true, canIOReasoning: true, openSourceThinkTags: ['<think>', '</think>'] },
		contextWindow: 128_000, reservedOutputTokenSpace: 8_192,
	},
	'gemma4': {
		supportsFIM: false,
		supportsSystemMessage: 'system-role',
		specialToolFormat: 'openai-style',
		reasoningCapabilities: false,
		contextWindow: 128_000, reservedOutputTokenSpace: 8_192,
	},
	'gpt-oss': {
		supportsFIM: false,
		supportsSystemMessage: 'system-role',
		specialToolFormat: 'openai-style',
		reasoningCapabilities: { supportsReasoning: true, canTurnOffReasoning: false, canIOReasoning: true, reasoningSlider: { type: 'effort_slider', values: ['low', 'medium', 'high'], default: 'medium' } },
		contextWindow: 131_072, reservedOutputTokenSpace: 16_384,
	},
	'kimi': {
		supportsFIM: false,
		supportsSystemMessage: 'system-role',
		specialToolFormat: 'openai-style',
		reasoningCapabilities: { supportsReasoning: true, canTurnOffReasoning: true, canIOReasoning: true },
		contextWindow: 256_000, reservedOutputTokenSpace: 16_384,
	},
	'minimaxM3': {
		supportsFIM: false,
		supportsSystemMessage: 'system-role',
		specialToolFormat: 'openai-style',
		reasoningCapabilities: { supportsReasoning: true, canTurnOffReasoning: false, canIOReasoning: true, openSourceThinkTags: ['<think>', '</think>'] },
		contextWindow: 200_000, reservedOutputTokenSpace: 8_192,
	},
	// FIM only
	'starcoder2': {
		supportsFIM: true,
		supportsSystemMessage: false,
		reasoningCapabilities: false,
		contextWindow: 128_000, reservedOutputTokenSpace: 8_192,

	},
	'codegemma:2b': {
		supportsFIM: true,
		supportsSystemMessage: false,
		reasoningCapabilities: false,
		contextWindow: 128_000, reservedOutputTokenSpace: 8_192,

	},
	'quasar': { // openrouter/quasar-alpha
		supportsFIM: false,
		supportsSystemMessage: 'system-role',
		reasoningCapabilities: false,
		contextWindow: 1_000_000, reservedOutputTokenSpace: 32_000,
	}
} as const satisfies { [s: string]: Partial<VoidStaticModelInfo> }




// keep modelName, but use the fallback's defaults
const extensiveModelOptionsFallback: VoidStaticProviderInfo['modelOptionsFallback'] = (modelName, fallbackKnownValues) => {

	const lower = modelName.toLowerCase()

	const toFallback = <T extends { [s: string]: Omit<VoidStaticModelInfo, 'cost' | 'downloadable'> },>(obj: T, recognizedModelName: string & keyof T)
		: VoidStaticModelInfo & { modelName: string, recognizedModelName: string } => {

		const opts = obj[recognizedModelName]
		const supportsSystemMessage = opts.supportsSystemMessage === 'separated'
			? 'system-role'
			: opts.supportsSystemMessage

		return {
			recognizedModelName,
			modelName,
			...opts,
			supportsSystemMessage: supportsSystemMessage,
			cost: { input: 0, output: 0 },
			downloadable: false,
			...fallbackKnownValues
		};
	}

	const gemini = geminiFallbackName(lower)
	if (gemini) return toFallback(geminiModelOptions, gemini)

	const claude = anthropicFallbackName(lower)
	if (claude) return toFallback(anthropicModelOptions, claude)

	const grok = xAIFallbackName(lower)
	if (grok) return toFallback(xAIModelOptions, grok)

	if (lower.includes('gpt-oss')) return toFallback(openSourceModelOptions_assumingOAICompat, 'gpt-oss')
	const openAI = openAIFallbackName(lower)
	if (openAI) return toFallback(openAIModelOptions, openAI)

	if (lower.includes('deepseek-r1') || lower.includes('deepseek-reasoner')) return toFallback(openSourceModelOptions_assumingOAICompat, 'deepseekR1')
	if (lower.includes('deepseek') && lower.includes('v2')) return toFallback(openSourceModelOptions_assumingOAICompat, 'deepseekCoderV2')
	if (/deepseek-(v4.*pro|pro)/.test(lower)) return toFallback(deepseekModelOptions, 'deepseek-v4-pro')
	if (/deepseek-(v[4-9]|flash)/.test(lower)) return toFallback(deepseekModelOptions, 'deepseek-flash')
	if (lower.includes('deepseek')) return toFallback(openSourceModelOptions_assumingOAICompat, 'deepseekCoderV3')

	if (/llama-?3[.-][123]/.test(lower)) return toFallback(openSourceModelOptions_assumingOAICompat, 'llama3.1')
	if (/llama-?3/.test(lower)) return toFallback(openSourceModelOptions_assumingOAICompat, 'llama3')
	if (lower.includes('llama') || lower.includes('scout') || lower.includes('maverick')) return toFallback(openSourceModelOptions_assumingOAICompat, 'llama4-scout')

	if (lower.includes('kimi')) return toFallback(openSourceModelOptions_assumingOAICompat, 'kimi')
	if (lower.includes('minimax')) return toFallback(openSourceModelOptions_assumingOAICompat, 'minimaxM3')

	if (lower.includes('qwen') && lower.includes('2.5') && lower.includes('coder')) return toFallback(openSourceModelOptions_assumingOAICompat, 'qwen2.5coder')
	if (lower.includes('qwen')) return toFallback(openSourceModelOptions_assumingOAICompat, 'qwen3')
	if (lower.includes('qwq')) { return toFallback(openSourceModelOptions_assumingOAICompat, 'qwq') }
	if (/phi-?4/.test(lower)) return toFallback(openSourceModelOptions_assumingOAICompat, 'phi4')
	if (lower.includes('codestral')) return toFallback(openSourceModelOptions_assumingOAICompat, 'codestral')
	if (lower.includes('devstral')) return toFallback(openSourceModelOptions_assumingOAICompat, 'devstral')
	// GLM: map to glm4.6 defaults (covers z-ai/glm-4.6 and similar)
	if (lower.includes('glm')) return toFallback(openSourceModelOptions_assumingOAICompat, 'glm4.6')


	if (/(^|[^e])gemma-?[4-9]/.test(lower)) return toFallback(openSourceModelOptions_assumingOAICompat, 'gemma4')
	if (lower.includes('codegemma')) return toFallback(openSourceModelOptions_assumingOAICompat, 'codegemma:2b')
	if (lower.includes('gemma')) return toFallback(openSourceModelOptions_assumingOAICompat, 'gemma')

	if (lower.includes('starcoder2')) return toFallback(openSourceModelOptions_assumingOAICompat, 'starcoder2')

	if (lower.includes('openhands')) return toFallback(openSourceModelOptions_assumingOAICompat, 'openhands-lm-32b') // max output uncler

	if (lower.includes('quasar') || lower.includes('quaser')) return toFallback(openSourceModelOptions_assumingOAICompat, 'quasar')

	if (Object.keys(openSourceModelOptions_assumingOAICompat).map(k => k.toLowerCase()).includes(lower))
		return toFallback(openSourceModelOptions_assumingOAICompat, lower as keyof typeof openSourceModelOptions_assumingOAICompat)

	return null
}






// ---------------- ANTHROPIC ----------------
const anthropicModel = (contextWindow: number, maxOutput: number, cost: VoidStaticModelInfo['cost'], reasoningCapabilities: VoidStaticModelInfo['reasoningCapabilities']) => ({
	contextWindow,
	reservedOutputTokenSpace: maxOutput,
	cost,
	downloadable: false,
	supportsFIM: false,
	specialToolFormat: 'anthropic-style',
	supportsSystemMessage: 'separated',
	reasoningCapabilities,
}) satisfies VoidStaticModelInfo

// Claude 4.6 and later think adaptively, and an effort level controls how much. From 4.7 on, a thinking budget is an error.
const claudeEffort = (canTurnOffReasoning: boolean, defaultEffort: 'medium' | 'high', values = ['low', 'medium', 'high', 'xhigh', 'max']) => ({
	supportsReasoning: true, canTurnOffReasoning, canIOReasoning: true,
	reasoningSlider: { type: 'effort_slider', values, default: defaultEffort },
} as const)
const claudeBudget = (reasoningReservedOutputTokenSpace: number) => ({
	supportsReasoning: true, canTurnOffReasoning: true, canIOReasoning: true, reasoningReservedOutputTokenSpace,
	reasoningSlider: { type: 'budget_slider', min: 1024, max: 8192, default: 1024 },
} as const)

const anthropicModelOptions = { // https://platform.claude.com/docs/en/about-claude/models/overview
	'claude-fable-5-2': anthropicModel(1_000_000, 128_000, { input: 8, output: 40, cache_read: .20, cache_write: 10 }, claudeEffort(false, 'high')),
	'claude-fable-5-1': anthropicModel(1_000_000, 128_000, { input: 10, output: 50, cache_read: .25, cache_write: 12.5 }, claudeEffort(false, 'high')),
	'claude-fable-5': anthropicModel(1_000_000, 128_000, { input: 10, output: 50, cache_read: 1, cache_write: 12.5 }, claudeEffort(false, 'high')),
	'claude-opus-5-6': anthropicModel(1_000_000, 128_000, { input: 4, output: 20, cache_read: .20, cache_write: 5 }, claudeEffort(false, 'medium')),
	'claude-opus-5-5': anthropicModel(1_000_000, 128_000, { input: 4, output: 20, cache_read: .20, cache_write: 5 }, claudeEffort(false, 'medium')),
	'claude-opus-5': anthropicModel(1_000_000, 128_000, { input: 5, output: 25, cache_read: .5, cache_write: 6.25 }, claudeEffort(true, 'high')),
	'claude-opus-4-8': anthropicModel(1_000_000, 128_000, { input: 5, output: 25, cache_read: .5, cache_write: 6.25 }, claudeEffort(true, 'high')),
	'claude-opus-4-7': anthropicModel(1_000_000, 128_000, { input: 5, output: 25, cache_read: .5, cache_write: 6.25 }, claudeEffort(true, 'high')),
	'claude-opus-4-6': anthropicModel(1_000_000, 128_000, { input: 5, output: 25, cache_read: .5, cache_write: 6.25 }, claudeEffort(true, 'high', ['low', 'medium', 'high', 'max'])),
	'claude-sonnet-5-6': anthropicModel(1_000_000, 128_000, { input: 2, output: 10, cache_read: .10, cache_write: 2.5 }, claudeEffort(false, 'medium')),
	'claude-sonnet-5-5': anthropicModel(1_000_000, 128_000, { input: 2, output: 10, cache_read: .10, cache_write: 2.5 }, claudeEffort(false, 'high')),
	'claude-sonnet-5': anthropicModel(1_000_000, 128_000, { input: 2, output: 10, cache_read: .20, cache_write: 2.5 }, claudeEffort(true, 'high')),
	'claude-sonnet-4-6': anthropicModel(1_000_000, 128_000, { input: 3, output: 15, cache_read: .30, cache_write: 3.75 }, claudeEffort(true, 'high', ['low', 'medium', 'high', 'max'])),
	'claude-haiku-5-5': anthropicModel(1_000_000, 128_000, { input: .10, output: .50, cache_read: .01, cache_write: .125 }, claudeEffort(true, 'medium')),
	'claude-haiku-4-5': anthropicModel(200_000, 64_000, { input: 1, output: 5, cache_read: .10, cache_write: 1.25 }, claudeBudget(64_000)),
	'claude-sonnet-4-5': anthropicModel(200_000, 64_000, { input: 3, output: 15, cache_read: .30, cache_write: 3.75 }, claudeBudget(64_000)),
	'claude-opus-4-5': anthropicModel(200_000, 64_000, { input: 5, output: 25, cache_read: .5, cache_write: 6.25 }, claudeBudget(64_000)),
	'claude-3-7-sonnet-20250219': { // https://docs.anthropic.com/en/docs/about-claude/models/all-models#model-comparison-table
		contextWindow: 200_000,
		reservedOutputTokenSpace: 8_192,
		cost: { input: 3.00, cache_read: 0.30, cache_write: 3.75, output: 15.00 },
		downloadable: false,
		supportsFIM: false,
		specialToolFormat: 'anthropic-style',
		supportsSystemMessage: 'separated',
		reasoningCapabilities: {
			supportsReasoning: true,
			canTurnOffReasoning: true,
			canIOReasoning: true,
			reasoningReservedOutputTokenSpace: 8192, // can bump it to 128_000 with beta mode output-128k-2025-02-19
			reasoningSlider: { type: 'budget_slider', min: 1024, max: 8192, default: 1024 }, // they recommend batching if max > 32_000. we cap at 8192 because above is typically not necessary (often even buggy)
		},

	},
	'claude-opus-4-20250514': {
		contextWindow: 200_000,
		reservedOutputTokenSpace: 8_192,
		cost: { input: 15.00, cache_read: 1.50, cache_write: 18.75, output: 30.00 },
		downloadable: false,
		supportsFIM: false,
		specialToolFormat: 'anthropic-style',
		supportsSystemMessage: 'separated',
		reasoningCapabilities: {
			supportsReasoning: true,
			canTurnOffReasoning: true,
			canIOReasoning: true,
			reasoningReservedOutputTokenSpace: 8192, // can bump it to 128_000 with beta mode output-128k-2025-02-19
			reasoningSlider: { type: 'budget_slider', min: 1024, max: 8192, default: 1024 }, // they recommend batching if max > 32_000. we cap at 8192 because above is typically not necessary (often even buggy)
		},

	},
	'claude-sonnet-4-20250514': {
		contextWindow: 200_000,
		reservedOutputTokenSpace: 8_192,
		cost: { input: 3.00, cache_read: 0.30, cache_write: 3.75, output: 6.00 },
		downloadable: false,
		supportsFIM: false,
		specialToolFormat: 'anthropic-style',
		supportsSystemMessage: 'separated',
		reasoningCapabilities: false,

	},
	'claude-3-5-sonnet-20241022': {
		contextWindow: 200_000,
		reservedOutputTokenSpace: 8_192,
		cost: { input: 3.00, cache_read: 0.30, cache_write: 3.75, output: 15.00 },
		downloadable: false,
		supportsFIM: false,
		specialToolFormat: 'anthropic-style',
		supportsSystemMessage: 'separated',
		reasoningCapabilities: false,
	},
	'claude-3-5-haiku-20241022': {
		contextWindow: 200_000,
		reservedOutputTokenSpace: 8_192,
		cost: { input: 0.80, cache_read: 0.08, cache_write: 1.00, output: 4.00 },
		downloadable: false,
		supportsFIM: false,
		specialToolFormat: 'anthropic-style',
		supportsSystemMessage: 'separated',
		reasoningCapabilities: false,
	},
	'claude-3-opus-20240229': {
		contextWindow: 200_000,
		reservedOutputTokenSpace: 4_096,
		cost: { input: 15.00, cache_read: 1.50, cache_write: 18.75, output: 75.00 },
		downloadable: false,
		supportsFIM: false,
		specialToolFormat: 'anthropic-style',
		supportsSystemMessage: 'separated',
		reasoningCapabilities: false,
	},
	'claude-3-sonnet-20240229': { // no point of using this, but including this for people who put it in
		contextWindow: 200_000, cost: { input: 3.00, output: 15.00 },
		downloadable: false,
		reservedOutputTokenSpace: 4_096,
		supportsFIM: false,
		specialToolFormat: 'anthropic-style',
		supportsSystemMessage: 'separated',
		reasoningCapabilities: false,
	}
} as const satisfies { [s: string]: VoidStaticModelInfo }

const anthropicSettings: VoidStaticProviderInfo = {
	providerReasoningIOSettings: {
		input: {
			includeInPayload: (reasoningInfo) => {
				if (!reasoningInfo?.isReasoningEnabled) return null

				if (reasoningInfo.type === 'budget_slider_value') {
					return { thinking: { type: 'enabled', budget_tokens: reasoningInfo.reasoningBudget } }
				}
				// the summary is what the user sees; without it the pause before the answer looks like a hang
				return { thinking: { type: 'adaptive', display: 'summarized' }, output_config: { effort: reasoningInfo.reasoningEffort } }
			},
			payloadWhenOff: { thinking: { type: 'disabled' } },
		},
	},
	modelOptions: anthropicModelOptions,
	modelOptionsFallback: (modelName) => {
		const fallbackName = anthropicFallbackName(modelName.toLowerCase())
		// keep the user's name: an alias, a dated id or a newer version of the family must reach the API unchanged
		return fallbackName && { modelName, recognizedModelName: fallbackName, ...anthropicModelOptions[fallbackName] }
	},
}

/** The closest known Claude model for any spelling (dates, dots, provider prefixes, versions released later). */
function anthropicFallbackName(lower: string): keyof typeof anthropicModelOptions | null {
	const name = lower.replace(/\./g, '-').replace(/claude-(\d+(?:-\d)?)-(opus|sonnet|haiku)/, 'claude-$2-$1') // claude-3.5-sonnet -> claude-sonnet-3-5
	const m = /(fable|mythos|opus|sonnet|haiku)(?:-(\d+)(?:-(\d{1,2})(?!\d))?)?/.exec(name)
	if (!m || (!name.includes('claude') && !/fable|mythos/.test(name))) return name.includes('claude') ? 'claude-sonnet-5-6' : null
	const family = m[1] === 'mythos' ? 'fable' : m[1]
	const major = m[2] ? Number(m[2]) : Infinity, minor = m[3] ? Number(m[3]) : 0

	if (major === 3) {
		if (family === 'opus') return 'claude-3-opus-20240229'
		if (family === 'haiku') return 'claude-3-5-haiku-20241022'
		return minor === 7 ? 'claude-3-7-sonnet-20250219' : minor === 5 ? 'claude-3-5-sonnet-20241022' : 'claude-3-sonnet-20240229'
	}
	if (major === 4 && minor < 5) return family === 'opus' ? 'claude-opus-4-20250514' : 'claude-sonnet-4-20250514'

	const exact = `claude-${family}-${major}${minor ? `-${minor}` : ''}`
	if (exact in anthropicModelOptions) return exact as keyof typeof anthropicModelOptions
	return family === 'fable' ? 'claude-fable-5-2' : family === 'opus' ? 'claude-opus-5-6' : family === 'haiku' ? 'claude-haiku-5-5' : 'claude-sonnet-5-6'
}


// ---------------- OPENAI ----------------
const openAIReasoningModel = (contextWindow: number, cost: VoidStaticModelInfo['cost'], values = ['low', 'medium', 'high', 'xhigh', 'max']) => ({
	contextWindow,
	reservedOutputTokenSpace: 128_000,
	cost,
	downloadable: false,
	supportsFIM: false,
	specialToolFormat: 'openai-style',
	supportsSystemMessage: 'developer-role',
	reasoningCapabilities: { supportsReasoning: true, canTurnOffReasoning: false, canIOReasoning: true, reasoningSlider: { type: 'effort_slider', values, default: 'medium' } },
}) satisfies VoidStaticModelInfo

const openAIModelOptions = { // https://developers.openai.com/api/docs/models
	'gpt-6.3-astra': openAIReasoningModel(1_050_000, { input: 8, output: 40 }),
	'gpt-6.2-sol': openAIReasoningModel(1_050_000, { input: 2, output: 10 }),
	'gpt-6-luna': openAIReasoningModel(1_050_000, { input: .10, output: .50 }),
	'gpt-5.6-sol': openAIReasoningModel(1_050_000, { input: 4, output: 20 }),
	'gpt-5.6-terra': openAIReasoningModel(1_050_000, { input: 2, output: 12 }),
	'gpt-5.6-luna': openAIReasoningModel(1_050_000, { input: .20, output: 1.20 }),
	'o3': {
		contextWindow: 200_000,
		reservedOutputTokenSpace: 100_000,
		cost: { input: 10.00, output: 40.00, cache_read: 2.50 },
		downloadable: false,
		supportsFIM: false,
		specialToolFormat: 'openai-style',
		supportsSystemMessage: 'developer-role',
		reasoningCapabilities: { supportsReasoning: true, canTurnOffReasoning: false, canIOReasoning: false, reasoningSlider: { type: 'effort_slider', values: ['low', 'medium', 'high'], default: 'low' } },
	},
	'o4-mini': {
		contextWindow: 200_000,
		reservedOutputTokenSpace: 100_000,
		cost: { input: 1.10, output: 4.40, cache_read: 0.275 },
		downloadable: false,
		supportsFIM: false,
		specialToolFormat: 'openai-style',
		supportsSystemMessage: 'developer-role',
		reasoningCapabilities: { supportsReasoning: true, canTurnOffReasoning: false, canIOReasoning: false, reasoningSlider: { type: 'effort_slider', values: ['low', 'medium', 'high'], default: 'low' } },
	},
	'gpt-4.1': {
		contextWindow: 1_047_576,
		reservedOutputTokenSpace: 32_768,
		cost: { input: 2.00, output: 8.00, cache_read: 0.50 },
		downloadable: false,
		supportsFIM: false,
		specialToolFormat: 'openai-style',
		supportsSystemMessage: 'developer-role',
		reasoningCapabilities: false,
	},
	'gpt-4.1-mini': {
		contextWindow: 1_047_576,
		reservedOutputTokenSpace: 32_768,
		cost: { input: 0.40, output: 1.60, cache_read: 0.10 },
		downloadable: false,
		supportsFIM: false,
		specialToolFormat: 'openai-style',
		supportsSystemMessage: 'developer-role',
		reasoningCapabilities: false,
	},
	'gpt-4.1-nano': {
		contextWindow: 1_047_576,
		reservedOutputTokenSpace: 32_768,
		cost: { input: 0.10, output: 0.40, cache_read: 0.03 },
		downloadable: false,
		supportsFIM: false,
		specialToolFormat: 'openai-style',
		supportsSystemMessage: 'developer-role',
		reasoningCapabilities: false,
	},
	'gpt-5': {
		contextWindow: 400_000,
		reservedOutputTokenSpace: null,
		cost: { input: 10.00, output: 40.00 },
		downloadable: false,
		supportsFIM: false,
		specialToolFormat: 'openai-style',
		supportsSystemMessage: 'developer-role',
		reasoningCapabilities: { supportsReasoning: true, canTurnOffReasoning: false, canIOReasoning: false, reasoningSlider: { type: 'effort_slider', values: ['low', 'medium', 'high'], default: 'medium' } },
	},
	'gpt-5.5': { // https://developers.openai.com/api/docs/pricing
		contextWindow: 1_047_576,
		reservedOutputTokenSpace: 128_000,
		cost: { input: 5.00, output: 30.00, cache_read: 0.50 },
		downloadable: false,
		supportsFIM: false,
		specialToolFormat: 'openai-style',
		supportsSystemMessage: 'developer-role',
		reasoningCapabilities: { supportsReasoning: true, canTurnOffReasoning: false, canIOReasoning: false, reasoningSlider: { type: 'effort_slider', values: ['low', 'medium', 'high', 'xhigh'], default: 'medium' } },
	},
	'gpt-5.4': {
		contextWindow: 1_047_576,
		reservedOutputTokenSpace: 128_000,
		cost: { input: 2.50, output: 15.00, cache_read: 0.25 },
		downloadable: false,
		supportsFIM: false,
		specialToolFormat: 'openai-style',
		supportsSystemMessage: 'developer-role',
		reasoningCapabilities: { supportsReasoning: true, canTurnOffReasoning: false, canIOReasoning: false, reasoningSlider: { type: 'effort_slider', values: ['low', 'medium', 'high', 'xhigh'], default: 'medium' } },
	},
	'gpt-5.4-mini': {
		contextWindow: 400_000,
		reservedOutputTokenSpace: 128_000,
		cost: { input: 0.75, output: 4.50, cache_read: 0.075 },
		downloadable: false,
		supportsFIM: false,
		specialToolFormat: 'openai-style',
		supportsSystemMessage: 'developer-role',
		reasoningCapabilities: false,
	},
	'gpt-5.4-nano': {
		contextWindow: 400_000,
		reservedOutputTokenSpace: 128_000,
		cost: { input: 0.20, output: 1.25, cache_read: 0.02 },
		downloadable: false,
		supportsFIM: false,
		specialToolFormat: 'openai-style',
		supportsSystemMessage: 'developer-role',
		reasoningCapabilities: false,
	},
	'gpt-5-codex': {
		contextWindow: 128_000,
		reservedOutputTokenSpace: null,
		cost: { input: 0.10, output: 0.40 },
		downloadable: false,
		supportsFIM: false,
		specialToolFormat: 'openai-style',
		supportsSystemMessage: 'developer-role',
		reasoningCapabilities: false,
	},
	'gpt-5.2-codex': {
		contextWindow: 128_000,
		reservedOutputTokenSpace: null,
		cost: { input: 0.10, output: 0.40 },
		downloadable: false,
		supportsFIM: false,
		specialToolFormat: 'openai-style',
		supportsSystemMessage: 'developer-role',
		reasoningCapabilities: { supportsReasoning: true, canTurnOffReasoning: false, canIOReasoning: false, reasoningSlider: { type: 'effort_slider', values: ['low', 'medium', 'high'], default: 'high' } },
	},
	'o1': {
		contextWindow: 128_000,
		reservedOutputTokenSpace: 100_000,
		cost: { input: 15.00, cache_read: 7.50, output: 60.00, },
		downloadable: false,
		supportsFIM: false,
		specialToolFormat: 'openai-style',
		supportsSystemMessage: 'developer-role',
		reasoningCapabilities: { supportsReasoning: true, canTurnOffReasoning: false, canIOReasoning: false, reasoningSlider: { type: 'effort_slider', values: ['low', 'medium', 'high'], default: 'low' } },
	},
	'o3-mini': {
		contextWindow: 200_000,
		reservedOutputTokenSpace: 100_000,
		cost: { input: 1.10, cache_read: 0.55, output: 4.40, },
		downloadable: false,
		supportsFIM: false,
		specialToolFormat: 'openai-style',
		supportsSystemMessage: 'developer-role',
		reasoningCapabilities: { supportsReasoning: true, canTurnOffReasoning: false, canIOReasoning: false, reasoningSlider: { type: 'effort_slider', values: ['low', 'medium', 'high'], default: 'low' } },
	},
	'gpt-4o': {
		contextWindow: 128_000,
		reservedOutputTokenSpace: 16_384,
		cost: { input: 2.50, cache_read: 1.25, output: 10.00, },
		downloadable: false,
		supportsFIM: false,
		specialToolFormat: 'openai-style',
		supportsSystemMessage: 'system-role',
		reasoningCapabilities: false,
	},
	'o1-mini': {
		contextWindow: 128_000,
		reservedOutputTokenSpace: 65_536,
		cost: { input: 1.10, cache_read: 0.55, output: 4.40, },
		downloadable: false,
		supportsFIM: false,
		supportsSystemMessage: false, // does not support any system
		reasoningCapabilities: { supportsReasoning: true, canTurnOffReasoning: false, canIOReasoning: false, reasoningSlider: { type: 'effort_slider', values: ['low', 'medium', 'high'], default: 'low' } },
	},
	'gpt-4o-mini': {
		contextWindow: 128_000,
		reservedOutputTokenSpace: 16_384,
		cost: { input: 0.15, cache_read: 0.075, output: 0.60, },
		downloadable: false,
		supportsFIM: false,
		specialToolFormat: 'openai-style',
		supportsSystemMessage: 'system-role', // ??
		reasoningCapabilities: false,
	},
} as const satisfies { [s: string]: VoidStaticModelInfo }


// https://platform.openai.com/docs/guides/reasoning?api-mode=chat
const openAICompatIncludeInPayloadReasoning = (reasoningInfo: SendableReasoningInfo) => {
	if (!reasoningInfo?.isReasoningEnabled) return null
	if (reasoningInfo.type === 'effort_slider_value') {
		return { reasoning_effort: reasoningInfo.reasoningEffort }
	}
	return null

}

const openAISettings: VoidStaticProviderInfo = {
	modelOptions: openAIModelOptions,
	modelOptionsFallback: (modelName) => {
		const fallbackName = openAIFallbackName(modelName.toLowerCase())
		return fallbackName && { modelName, recognizedModelName: fallbackName, ...openAIModelOptions[fallbackName] }
	},
	providerReasoningIOSettings: {
		input: { includeInPayload: openAICompatIncludeInPayloadReasoning },
	},
}

/** The closest known OpenAI model for a dated id, a provider prefix, or a version released later. */
function openAIFallbackName(lower: string): keyof typeof openAIModelOptions | null {
	const o = /(?:^|[/\s-])(o[134])(-mini)?(?![a-z\d])/.exec(lower)
	if (o) {
		const name = `${o[1]}${o[2] ?? ''}`
		return name === 'o4' ? 'o4-mini' : name as keyof typeof openAIModelOptions
	}
	const gpt = /gpt-?(\d+)(?:[.-](\d)(?!\d))?/.exec(lower)
	if (!gpt) return null
	const major = Number(gpt[1]), minor = Number(gpt[2] ?? 0)
	const size = /nano|luna/.test(lower) ? 'small' : /mini|terra/.test(lower) ? 'medium' : 'large'
	if (major === 4 && minor === 1) return size === 'small' ? 'gpt-4.1-nano' : size === 'medium' ? 'gpt-4.1-mini' : 'gpt-4.1'
	if (major < 5) return size === 'medium' ? 'gpt-4o-mini' : 'gpt-4o'
	if (major === 5) {
		if (lower.includes('codex')) return 'gpt-5.2-codex'
		if (minor >= 6) return size === 'small' ? 'gpt-5.6-luna' : size === 'medium' ? 'gpt-5.6-terra' : 'gpt-5.6-sol'
		if (minor === 5) return 'gpt-5.5'
		if (minor === 4) return size === 'small' ? 'gpt-5.4-nano' : size === 'medium' ? 'gpt-5.4-mini' : 'gpt-5.4'
		return 'gpt-5'
	}
	return size === 'small' ? 'gpt-6-luna' : lower.includes('astra') ? 'gpt-6.3-astra' : 'gpt-6.2-sol'
}

// ChatGPT Codex exposes a smaller effective runtime window than the same model
// names on the metered API. Keep subscription metadata separate so prompt
// truncation and cost estimates match the Codex service, not api.openai.com.
// https://github.com/openai/codex/blob/main/codex-rs/models-manager/models.json
const openAICodexBaseModelOptions = {
	contextWindow: 272_000,
	reservedOutputTokenSpace: 128_000,
	cost: { input: 0, output: 0 },
	downloadable: false,
	supportsFIM: false,
	specialToolFormat: 'openai-style',
	supportsSystemMessage: 'developer-role',
} as const

const codexReasoning: VoidStaticModelInfo['reasoningCapabilities'] = { supportsReasoning: true, canTurnOffReasoning: false, canIOReasoning: true, reasoningSlider: { type: 'effort_slider', values: ['low', 'medium', 'high', 'xhigh', 'max'], default: 'medium' } }

const openAICodexModelOptions = {
	'gpt-6.3-astra': { ...openAICodexBaseModelOptions, reasoningCapabilities: codexReasoning },
	'gpt-6.2-sol': { ...openAICodexBaseModelOptions, reasoningCapabilities: codexReasoning },
	'gpt-6.2-astra': { ...openAICodexBaseModelOptions, reasoningCapabilities: codexReasoning },
	'gpt-6.1-sol': { ...openAICodexBaseModelOptions, reasoningCapabilities: codexReasoning },
	'gpt-6.1-terra': { ...openAICodexBaseModelOptions, reasoningCapabilities: codexReasoning },
	'gpt-6-luna': { ...openAICodexBaseModelOptions, reasoningCapabilities: codexReasoning },
	'gpt-5.6-sol': {
		...openAICodexBaseModelOptions,
		reasoningCapabilities: { supportsReasoning: true, canTurnOffReasoning: false, canIOReasoning: true, reasoningSlider: { type: 'effort_slider', values: ['low', 'medium', 'high', 'xhigh', 'max'], default: 'low' } },
	},
	'gpt-5.6-terra': {
		...openAICodexBaseModelOptions,
		reasoningCapabilities: { supportsReasoning: true, canTurnOffReasoning: false, canIOReasoning: true, reasoningSlider: { type: 'effort_slider', values: ['low', 'medium', 'high', 'xhigh', 'max'], default: 'medium' } },
	},
	'gpt-5.6-luna': {
		...openAICodexBaseModelOptions,
		reasoningCapabilities: { supportsReasoning: true, canTurnOffReasoning: false, canIOReasoning: true, reasoningSlider: { type: 'effort_slider', values: ['low', 'medium', 'high', 'xhigh', 'max'], default: 'medium' } },
	},
	'gpt-5.5': {
		...openAICodexBaseModelOptions,
		reasoningCapabilities: { supportsReasoning: true, canTurnOffReasoning: false, canIOReasoning: true, reasoningSlider: { type: 'effort_slider', values: ['low', 'medium', 'high', 'xhigh'], default: 'medium' } },
	},
	'gpt-5.4-mini': {
		...openAICodexBaseModelOptions,
		reasoningCapabilities: { supportsReasoning: true, canTurnOffReasoning: false, canIOReasoning: true, reasoningSlider: { type: 'effort_slider', values: ['low', 'medium', 'high', 'xhigh'], default: 'medium' } },
	},
} as const satisfies { [s: string]: VoidStaticModelInfo }

const openAICodexSettings: VoidStaticProviderInfo = {
	modelOptions: openAICodexModelOptions,
	modelOptionsFallback: (modelName) => {
		// OpenAI documents gpt-5.6 as an alias that currently routes to Sol.
		const lower = modelName.toLowerCase()
		const recognizedModelName = lower === 'gpt-5.6' ? 'gpt-5.6-sol' : lower.startsWith('gpt-') ? 'gpt-6.2-sol' : null
		return recognizedModelName && { ...openAICodexModelOptions[recognizedModelName], modelName, recognizedModelName }
	},
}

// ---------------- XAI ----------------
const xAIModelOptions = {
	// https://docs.x.ai/developers/models
	'grok-composer-2.5-fast': {
		// Composer 2.5 is a SuperGrok/Grok Build subscription model. xAI does not
		// publish a metered API price for it, so cost estimation remains disabled.
		contextWindow: 200_000,
		reservedOutputTokenSpace: null,
		cost: { input: 0, output: 0 },
		downloadable: false,
		supportsFIM: false,
		supportsSystemMessage: 'system-role',
		specialToolFormat: 'openai-style',
		reasoningCapabilities: false,
	},
	'grok-4.7': {
		contextWindow: 500_000,
		reservedOutputTokenSpace: null,
		cost: { input: 2.00, output: 6.00, cache_read: 0.50 },
		downloadable: false,
		supportsFIM: false,
		supportsSystemMessage: 'system-role',
		specialToolFormat: 'openai-style',
		reasoningCapabilities: { supportsReasoning: true, canTurnOffReasoning: false, canIOReasoning: true, reasoningSlider: { type: 'effort_slider', values: ['low', 'medium', 'high', 'xhigh'], default: 'high' } },
	},
	'grok-4.6': {
		contextWindow: 500_000,
		reservedOutputTokenSpace: null,
		cost: { input: 2.00, output: 6.00, cache_read: 0.50 },
		downloadable: false,
		supportsFIM: false,
		supportsSystemMessage: 'system-role',
		specialToolFormat: 'openai-style',
		reasoningCapabilities: { supportsReasoning: true, canTurnOffReasoning: false, canIOReasoning: true, reasoningSlider: { type: 'effort_slider', values: ['low', 'medium', 'high'], default: 'high' } },
	},
	'grok-4.5': {
		contextWindow: 500_000,
		reservedOutputTokenSpace: null,
		cost: { input: 2.00, output: 6.00, cache_read: 0.50 },
		downloadable: false,
		supportsFIM: false,
		supportsSystemMessage: 'system-role',
		specialToolFormat: 'openai-style',
		reasoningCapabilities: { supportsReasoning: true, canTurnOffReasoning: false, canIOReasoning: false, reasoningSlider: { type: 'effort_slider', values: ['low', 'medium', 'high'], default: 'high' } },
	},
	'grok-4.3': {
		contextWindow: 1_000_000,
		reservedOutputTokenSpace: null,
		cost: { input: 1.25, output: 2.50 },
		downloadable: false,
		supportsFIM: false,
		supportsSystemMessage: 'system-role',
		specialToolFormat: 'openai-style',
		reasoningCapabilities: false, // reasoning is built-in, not user-toggled
	},
	'grok-4.20-0309-reasoning': {
		contextWindow: 1_000_000,
		reservedOutputTokenSpace: null,
		cost: { input: 1.25, output: 2.50 },
		downloadable: false,
		supportsFIM: false,
		supportsSystemMessage: 'system-role',
		specialToolFormat: 'openai-style',
		reasoningCapabilities: { supportsReasoning: true, canTurnOffReasoning: false, canIOReasoning: false, reasoningSlider: { type: 'effort_slider', values: ['low', 'high'], default: 'low' } },
	},
	'grok-4.20-0309-non-reasoning': {
		contextWindow: 1_000_000,
		reservedOutputTokenSpace: null,
		cost: { input: 1.25, output: 2.50 },
		downloadable: false,
		supportsFIM: false,
		supportsSystemMessage: 'system-role',
		specialToolFormat: 'openai-style',
		reasoningCapabilities: false,
	},
	'grok-build-0.1': { // coding-focused model
		contextWindow: 256_000,
		reservedOutputTokenSpace: null,
		cost: { input: 1.00, output: 2.00 },
		downloadable: false,
		supportsFIM: false,
		supportsSystemMessage: 'system-role',
		specialToolFormat: 'openai-style',
		reasoningCapabilities: false,
	},
	// https://docs.x.ai/docs/guides/reasoning#reasoning
	// https://docs.x.ai/docs/models#models-and-pricing
	'grok-2': {
		contextWindow: 131_072,
		reservedOutputTokenSpace: null,
		cost: { input: 2.00, output: 10.00 },
		downloadable: false,
		supportsFIM: false,
		supportsSystemMessage: 'system-role',
		specialToolFormat: 'openai-style',
		reasoningCapabilities: false,
	},
	'grok-3': {
		contextWindow: 131_072,
		reservedOutputTokenSpace: null,
		cost: { input: 3.00, output: 15.00 },
		downloadable: false,
		supportsFIM: false,
		supportsSystemMessage: 'system-role',
		specialToolFormat: 'openai-style',
		reasoningCapabilities: false,
	},
	'grok-3-fast': {
		contextWindow: 131_072,
		reservedOutputTokenSpace: null,
		cost: { input: 5.00, output: 25.00 },
		downloadable: false,
		supportsFIM: false,
		supportsSystemMessage: 'system-role',
		specialToolFormat: 'openai-style',
		reasoningCapabilities: false,
	},
	// only mini supports thinking
	'grok-3-mini': {
		contextWindow: 131_072,
		reservedOutputTokenSpace: null,
		cost: { input: 0.30, output: 0.50 },
		downloadable: false,
		supportsFIM: false,
		supportsSystemMessage: 'system-role',
		specialToolFormat: 'openai-style',
		reasoningCapabilities: { supportsReasoning: true, canTurnOffReasoning: false, canIOReasoning: false, reasoningSlider: { type: 'effort_slider', values: ['low', 'high'], default: 'low' } },
	},
	'grok-3-mini-fast': {
		contextWindow: 131_072,
		reservedOutputTokenSpace: null,
		cost: { input: 0.60, output: 4.00 },
		downloadable: false,
		supportsFIM: false,
		supportsSystemMessage: 'system-role',
		specialToolFormat: 'openai-style',
		reasoningCapabilities: { supportsReasoning: true, canTurnOffReasoning: false, canIOReasoning: false, reasoningSlider: { type: 'effort_slider', values: ['low', 'high'], default: 'low' } },
	},
} as const satisfies { [s: string]: VoidStaticModelInfo }

const xAISettings: VoidStaticProviderInfo = {
	modelOptions: xAIModelOptions,
	modelOptionsFallback: (modelName) => {
		const fallbackName = xAIFallbackName(modelName.toLowerCase())
		return fallbackName && { modelName, recognizedModelName: fallbackName, ...xAIModelOptions[fallbackName] }
	},
	// same implementation as openai
	providerReasoningIOSettings: {
		input: { includeInPayload: openAICompatIncludeInPayloadReasoning },
	},
}


function xAIFallbackName(lower: string): keyof typeof xAIModelOptions | null {
	if (!lower.includes('grok')) return null
	if (/grok-?2/.test(lower)) return 'grok-2'
	if (/grok-?3/.test(lower)) return lower.includes('mini') ? 'grok-3-mini' : 'grok-3'
	if (lower.includes('build')) return 'grok-build-0.1'
	if (lower.includes('composer')) return 'grok-composer-2.5-fast'
	if (/grok-4[.-]20/.test(lower)) return lower.includes('non-reasoning') ? 'grok-4.20-0309-non-reasoning' : 'grok-4.20-0309-reasoning'
	if (/grok-4[.-]5/.test(lower)) return 'grok-4.5'
	if (/grok-4[.-]6/.test(lower)) return 'grok-4.6'
	if (/grok-(4[.-][7-9]|[5-9])/.test(lower)) return 'grok-4.7'
	return 'grok-4.3'
}


// ---------------- GEMINI ----------------
// Gemini 3 takes a thinking level; a budget is only for 2.5. https://ai.google.dev/gemini-api/docs/thinking
const gemini3Model = (cost: VoidStaticModelInfo['cost'], defaultEffort: 'low' | 'medium' | 'high') => ({
	contextWindow: 1_048_576,
	reservedOutputTokenSpace: 65_536,
	cost,
	downloadable: false,
	supportsFIM: false,
	supportsSystemMessage: 'separated',
	specialToolFormat: 'gemini-style',
	reasoningCapabilities: { supportsReasoning: true, canTurnOffReasoning: false, canIOReasoning: true, reasoningSlider: { type: 'effort_slider', values: ['low', 'medium', 'high'], default: defaultEffort } },
}) satisfies VoidStaticModelInfo

const geminiModelOptions = { // https://ai.google.dev/gemini-api/docs/pricing
	'gemini-3.8-flash': gemini3Model({ input: 1.50, output: 9.00 }, 'medium'),
	'gemini-3.6-flash': gemini3Model({ input: 1.50, output: 9.00 }, 'medium'),
	'gemini-3.5-flash-lite': gemini3Model({ input: 0.25, output: 1.50 }, 'low'),
	'gemini-3.1-pro-preview': gemini3Model({ input: 2.00, output: 12.00 }, 'high'),
	'gemini-3-flash-preview': gemini3Model({ input: 0.50, output: 3.00 }, 'high'),
	'gemini-3.5-flash': gemini3Model({ input: 1.50, output: 9.00 }, 'medium'),
	'gemini-3.1-flash-lite': gemini3Model({ input: 0.25, output: 1.50 }, 'low'),
	'gemini-2.5-pro': {
		contextWindow: 1_048_576,
		reservedOutputTokenSpace: 8_192,
		cost: { input: 1.25, output: 10.00 },
		downloadable: false,
		supportsFIM: false,
		supportsSystemMessage: 'separated',
		specialToolFormat: 'gemini-style',
		reasoningCapabilities: {
			supportsReasoning: true,
			canTurnOffReasoning: true,
			canIOReasoning: false,
			reasoningSlider: { type: 'budget_slider', min: 1024, max: 8192, default: 1024 },
			reasoningReservedOutputTokenSpace: 8192,
		},
	},
	'gemini-2.5-flash': {
		contextWindow: 1_048_576,
		reservedOutputTokenSpace: 8_192,
		cost: { input: 0.30, output: 2.50 },
		downloadable: false,
		supportsFIM: false,
		supportsSystemMessage: 'separated',
		specialToolFormat: 'gemini-style',
		reasoningCapabilities: {
			supportsReasoning: true,
			canTurnOffReasoning: true,
			canIOReasoning: false,
			reasoningSlider: { type: 'budget_slider', min: 1024, max: 8192, default: 1024 },
			reasoningReservedOutputTokenSpace: 8192,
		},
	},
	'gemini-2.5-flash-lite': {
		contextWindow: 1_048_576,
		reservedOutputTokenSpace: 8_192,
		cost: { input: 0.10, output: 0.40 },
		downloadable: false,
		supportsFIM: false,
		supportsSystemMessage: 'separated',
		specialToolFormat: 'gemini-style',
		reasoningCapabilities: false,
	},
	'gemini-2.5-pro-preview-05-06': {
		contextWindow: 1_048_576,
		reservedOutputTokenSpace: 8_192,
		cost: { input: 0, output: 0 },
		downloadable: false,
		supportsFIM: false,
		supportsSystemMessage: 'separated',
		specialToolFormat: 'gemini-style',
		reasoningCapabilities: {
			supportsReasoning: true,
			canTurnOffReasoning: true,
			canIOReasoning: false,
			reasoningSlider: { type: 'budget_slider', min: 1024, max: 8192, default: 1024 }, // max is really 24576
			reasoningReservedOutputTokenSpace: 8192,
		},
	},
	'gemini-2.0-flash-lite': {
		contextWindow: 1_048_576,
		reservedOutputTokenSpace: 8_192,
		cost: { input: 0, output: 0 },
		downloadable: false,
		supportsFIM: false,
		supportsSystemMessage: 'separated',
		specialToolFormat: 'gemini-style',
		reasoningCapabilities: false, // no reasoning
	},
	'gemini-2.5-flash-preview-04-17': {
		contextWindow: 1_048_576,
		reservedOutputTokenSpace: 8_192,
		cost: { input: 0.15, output: .60 }, // TODO $3.50 output with thinking not included
		downloadable: false,
		supportsFIM: false,
		supportsSystemMessage: 'separated',
		specialToolFormat: 'gemini-style',
		reasoningCapabilities: {
			supportsReasoning: true,
			canTurnOffReasoning: true,
			canIOReasoning: false,
			reasoningSlider: { type: 'budget_slider', min: 1024, max: 8192, default: 1024 }, // max is really 24576
			reasoningReservedOutputTokenSpace: 8192,
		},
	},
	'gemini-2.5-pro-exp-03-25': {
		contextWindow: 1_048_576,
		reservedOutputTokenSpace: 8_192,
		cost: { input: 0, output: 0 },
		downloadable: false,
		supportsFIM: false,
		supportsSystemMessage: 'separated',
		specialToolFormat: 'gemini-style',
		reasoningCapabilities: {
			supportsReasoning: true,
			canTurnOffReasoning: true,
			canIOReasoning: false,
			reasoningSlider: { type: 'budget_slider', min: 1024, max: 8192, default: 1024 }, // max is really 24576
			reasoningReservedOutputTokenSpace: 8192,
		},
	},
	'gemini-2.0-flash': {
		contextWindow: 1_048_576,
		reservedOutputTokenSpace: 8_192, // 8_192,
		cost: { input: 0.10, output: 0.40 },
		downloadable: false,
		supportsFIM: false,
		supportsSystemMessage: 'separated',
		specialToolFormat: 'gemini-style',
		reasoningCapabilities: false,
	},
	'gemini-2.0-flash-lite-preview-02-05': {
		contextWindow: 1_048_576,
		reservedOutputTokenSpace: 8_192, // 8_192,
		cost: { input: 0.075, output: 0.30 },
		downloadable: false,
		supportsFIM: false,
		supportsSystemMessage: 'separated',
		specialToolFormat: 'gemini-style',
		reasoningCapabilities: false,
	},
	'gemini-1.5-flash': {
		contextWindow: 1_048_576,
		reservedOutputTokenSpace: 8_192, // 8_192,
		cost: { input: 0.075, output: 0.30 },  // TODO!!! price doubles after 128K tokens, we are NOT encoding that info right now
		downloadable: false,
		supportsFIM: false,
		supportsSystemMessage: 'separated',
		specialToolFormat: 'gemini-style',
		reasoningCapabilities: false,
	},
	'gemini-1.5-pro': {
		contextWindow: 2_097_152,
		reservedOutputTokenSpace: 8_192,
		cost: { input: 1.25, output: 5.00 },  // TODO!!! price doubles after 128K tokens, we are NOT encoding that info right now
		downloadable: false,
		supportsFIM: false,
		supportsSystemMessage: 'separated',
		specialToolFormat: 'gemini-style',
		reasoningCapabilities: false,
	},
	'gemini-1.5-flash-8b': {
		contextWindow: 1_048_576,
		reservedOutputTokenSpace: 8_192,
		cost: { input: 0.0375, output: 0.15 },  // TODO!!! price doubles after 128K tokens, we are NOT encoding that info right now
		downloadable: false,
		supportsFIM: false,
		supportsSystemMessage: 'separated',
		specialToolFormat: 'gemini-style',
		reasoningCapabilities: false,
	},
} as const satisfies { [s: string]: VoidStaticModelInfo }

const geminiSettings: VoidStaticProviderInfo = {
	modelOptions: geminiModelOptions,
	modelOptionsFallback: (modelName) => {
		const fallbackName = geminiFallbackName(modelName.toLowerCase())
		return fallbackName && { modelName, recognizedModelName: fallbackName, ...geminiModelOptions[fallbackName] }
	},
}

function geminiFallbackName(lower: string): keyof typeof geminiModelOptions | null {
	const m = /gemini-?(\d+)?(?:[.-](\d)(?!\d))?/.exec(lower)
	if (!m) return null
	const major = m[1] ? Number(m[1]) : 3
	if (major === 1) return lower.includes('pro') ? 'gemini-1.5-pro' : 'gemini-1.5-flash'
	if (major === 2 && m[2] !== '5') return 'gemini-2.0-flash'
	const kind = lower.includes('flash-lite') ? 'lite' : lower.includes('flash') ? 'flash' : 'pro'
	if (major === 2) return kind === 'lite' ? 'gemini-2.5-flash-lite' : kind === 'flash' ? 'gemini-2.5-flash' : 'gemini-2.5-pro'
	return kind === 'lite' ? 'gemini-3.5-flash-lite' : kind === 'flash' ? 'gemini-3.8-flash' : 'gemini-3.1-pro-preview'
}



// ---------------- DEEPSEEK API ----------------
const deepseekModelOptions = {
	'deepseek-flash': { // https://api-docs.deepseek.com/quick_start/pricing
		contextWindow: 1_048_576,
		reservedOutputTokenSpace: 64_000,
		cost: { input: 0.15, output: 0.66 },
		downloadable: false,
		supportsFIM: false,
		supportsSystemMessage: 'system-role',
		specialToolFormat: 'openai-style',
		reasoningCapabilities: { supportsReasoning: true, canTurnOffReasoning: true, canIOReasoning: true, reasoningSlider: { type: 'effort_slider', values: ['low', 'high', 'max'], default: 'high' } },
	},
	'deepseek-v4-flash': { // https://api-docs.deepseek.com/quick_start/pricing
		contextWindow: 1_000_000,
		reservedOutputTokenSpace: 64_000,
		cost: { cache_read: 0.0028, input: 0.14, output: 0.28 },
		downloadable: false,
		supportsFIM: false,
		supportsSystemMessage: 'system-role',
		specialToolFormat: 'openai-style',
		reasoningCapabilities: { supportsReasoning: true, canTurnOffReasoning: true, canIOReasoning: true, openSourceThinkTags: ['<think>', '</think>'] },
	},
	'deepseek-v4-pro': {
		contextWindow: 1_000_000,
		reservedOutputTokenSpace: 64_000,
		cost: { cache_read: 0.003625, input: 0.435, output: 0.87 },
		downloadable: false,
		supportsFIM: false,
		supportsSystemMessage: 'system-role',
		specialToolFormat: 'openai-style',
		reasoningCapabilities: { supportsReasoning: true, canTurnOffReasoning: true, canIOReasoning: true, openSourceThinkTags: ['<think>', '</think>'] },
	},
	'deepseek-chat': {
		...openSourceModelOptions_assumingOAICompat.deepseekCoderV3,
		contextWindow: 64_000, // https://api-docs.deepseek.com/quick_start/pricing
		reservedOutputTokenSpace: 8_000, // 8_000,
		cost: { cache_read: .07, input: .27, output: 1.10, },
		downloadable: false,
		supportsSystemMessage: 'system-role',
		specialToolFormat: 'openai-style',
	},
	'deepseek-reasoner': {
		...openSourceModelOptions_assumingOAICompat.deepseekR1,
		contextWindow: 64_000,
		reservedOutputTokenSpace: 8_000, // 8_000,
		cost: { cache_read: .14, input: .55, output: 2.19, },
		downloadable: false,
		supportsSystemMessage: 'system-role',
		specialToolFormat: 'openai-style',
	},
} as const satisfies { [s: string]: VoidStaticModelInfo }


const deepseekSettings: VoidStaticProviderInfo = {
	modelOptions: deepseekModelOptions,
	modelOptionsFallback: (modelName) => extensiveModelOptionsFallback(modelName),
	providerReasoningIOSettings: {
		// reasoning: OAICompat +  response.choices[0].delta.reasoning_content // https://api-docs.deepseek.com/guides/reasoning_model
		input: { includeInPayload: openAICompatIncludeInPayloadReasoning, payloadWhenOff: { thinking: { type: 'disabled' } } },
		output: { nameOfFieldInDelta: 'reasoning_content' },
	},
}



// ---------------- MISTRAL ----------------

const mistralModelOptions = { // https://mistral.ai/products/la-plateforme#pricing https://docs.mistral.ai/getting-started/models/models_overview/#premier-models
	'mistral-large-latest': {
		contextWindow: 1_000_000,
		reservedOutputTokenSpace: 8_192,
		cost: { input: 2.00, output: 6.00 },
		supportsFIM: false,
		downloadable: { sizeGb: 73 },
		supportsSystemMessage: 'system-role',
		specialToolFormat: 'openai-style',
		reasoningCapabilities: false,
	},
	'mistral-medium-latest': { // https://openrouter.ai/mistralai/mistral-medium-3
		contextWindow: 256_000,
		reservedOutputTokenSpace: 8_192,
		cost: { input: 0.40, output: 2.00 },
		supportsFIM: false,
		downloadable: { sizeGb: 'not-known' },
		supportsSystemMessage: 'system-role',
		specialToolFormat: 'openai-style',
		reasoningCapabilities: false,
	},
	'codestral-latest': {
		contextWindow: 128_000,
		reservedOutputTokenSpace: 8_192,
		cost: { input: 0.30, output: 0.90 },
		supportsFIM: true,
		downloadable: { sizeGb: 13 },
		supportsSystemMessage: 'system-role',
		specialToolFormat: 'openai-style',
		reasoningCapabilities: false,
	},
	'magistral-medium-latest': {
		contextWindow: 256_000,
		reservedOutputTokenSpace: 8_192,
		cost: { input: 0.30, output: 0.90 }, // TODO: check this
		supportsFIM: true,
		downloadable: { sizeGb: 13 },
		supportsSystemMessage: 'system-role',
		specialToolFormat: 'openai-style',
		reasoningCapabilities: { supportsReasoning: true, canIOReasoning: true, canTurnOffReasoning: false, openSourceThinkTags: ['<think>', '</think>'] },
	},
	'magistral-small-latest': {
		contextWindow: 40_000,
		reservedOutputTokenSpace: 8_192,
		cost: { input: 0.30, output: 0.90 }, // TODO: check this
		supportsFIM: true,
		downloadable: { sizeGb: 13 },
		supportsSystemMessage: 'system-role',
		specialToolFormat: 'openai-style',
		reasoningCapabilities: { supportsReasoning: true, canIOReasoning: true, canTurnOffReasoning: false, openSourceThinkTags: ['<think>', '</think>'] },
	},
	'devstral-medium-latest': { // TODO: verify pricing, not published on official pricing page as of writing
		contextWindow: 256_000,
		reservedOutputTokenSpace: 8_192,
		cost: { input: 0.40, output: 2.00 },
		supportsFIM: false,
		downloadable: { sizeGb: 'not-known' },
		supportsSystemMessage: 'system-role',
		specialToolFormat: 'openai-style',
		reasoningCapabilities: false,
	},
	'devstral-small-latest': { //https://openrouter.ai/mistralai/devstral-small:free
		contextWindow: 131_000,
		reservedOutputTokenSpace: 8_192,
		cost: { input: 0, output: 0 },
		supportsFIM: false,
		downloadable: { sizeGb: 14 }, //https://ollama.com/library/devstral
		supportsSystemMessage: 'system-role',
		specialToolFormat: 'openai-style',
		reasoningCapabilities: false,
	},
	'ministral-14b-latest': {
		contextWindow: 256_000,
		reservedOutputTokenSpace: 8_192,
		cost: { input: 0.20, output: 0.20 },
		supportsFIM: false,
		downloadable: { sizeGb: 'not-known' },
		supportsSystemMessage: 'system-role',
		specialToolFormat: 'openai-style',
		reasoningCapabilities: false,
	},
	'ministral-8b-latest': { // ollama 'mistral'
		contextWindow: 256_000,
		reservedOutputTokenSpace: 4_096,
		cost: { input: 0.10, output: 0.10 },
		supportsFIM: false,
		downloadable: { sizeGb: 4.1 },
		supportsSystemMessage: 'system-role',
		specialToolFormat: 'openai-style',
		reasoningCapabilities: false,
	},
	'ministral-3b-latest': {
		contextWindow: 256_000,
		reservedOutputTokenSpace: 4_096,
		cost: { input: 0.04, output: 0.04 },
		supportsFIM: false,
		downloadable: { sizeGb: 'not-known' },
		supportsSystemMessage: 'system-role',
		specialToolFormat: 'openai-style',
		reasoningCapabilities: false,
	},
} as const satisfies { [s: string]: VoidStaticModelInfo }

const mistralSettings: VoidStaticProviderInfo = {
	modelOptions: mistralModelOptions,
	modelOptionsFallback: (modelName) => extensiveModelOptionsFallback(modelName),
	providerReasoningIOSettings: {
		input: { includeInPayload: openAICompatIncludeInPayloadReasoning },
	},
}


// ---------------- GROQ ----------------
const groqModelOptions = { // https://console.groq.com/docs/models, https://groq.com/pricing/
	'openai/gpt-oss-120b': { // TODO: verify pricing, not confirmed on official pricing page as of writing
		contextWindow: 131_072,
		reservedOutputTokenSpace: 65_536,
		cost: { input: 0.15, output: 0.75 },
		downloadable: false,
		supportsFIM: false,
		specialToolFormat: 'openai-style',
		supportsSystemMessage: 'system-role',
		reasoningCapabilities: { supportsReasoning: true, canIOReasoning: true, canTurnOffReasoning: false, reasoningSlider: { type: 'effort_slider', values: ['low', 'medium', 'high'], default: 'medium' } },
	},
	'openai/gpt-oss-20b': { // TODO: verify pricing, not confirmed on official pricing page as of writing
		contextWindow: 131_072,
		reservedOutputTokenSpace: 65_536,
		cost: { input: 0.075, output: 0.30 },
		downloadable: false,
		supportsFIM: false,
		specialToolFormat: 'openai-style',
		supportsSystemMessage: 'system-role',
		reasoningCapabilities: { supportsReasoning: true, canIOReasoning: true, canTurnOffReasoning: false, reasoningSlider: { type: 'effort_slider', values: ['low', 'medium', 'high'], default: 'medium' } },
	},
	'qwen/qwen3.8-27b': {
		contextWindow: 131_072,
		reservedOutputTokenSpace: 16_384,
		cost: { input: 0.29, output: 0.59 }, // not confirmed
		downloadable: false,
		supportsFIM: false,
		supportsVision: true,
		specialToolFormat: 'openai-style',
		supportsSystemMessage: 'system-role',
		additionalOpenAIPayload: { reasoning_format: 'parsed' }, // required with tools https://console.groq.com/docs/reasoning
		reasoningCapabilities: { supportsReasoning: true, canIOReasoning: true, canTurnOffReasoning: false, reasoningSlider: { type: 'effort_slider', values: ['low', 'medium', 'high'], default: 'medium' } },
	},
	'llama-3.3-70b-versatile': {
		contextWindow: 128_000,
		reservedOutputTokenSpace: 32_768, // 32_768,
		cost: { input: 0.59, output: 0.79 },
		downloadable: false,
		supportsFIM: false,
		supportsSystemMessage: 'system-role',
		specialToolFormat: 'openai-style',
		reasoningCapabilities: false,
	},
	'llama-3.1-8b-instant': {
		contextWindow: 128_000,
		reservedOutputTokenSpace: 8_192,
		cost: { input: 0.05, output: 0.08 },
		downloadable: false,
		supportsFIM: false,
		supportsSystemMessage: 'system-role',
		specialToolFormat: 'openai-style',
		reasoningCapabilities: false,
	},
	'qwen-2.5-coder-32b': {
		contextWindow: 128_000,
		reservedOutputTokenSpace: null, // not specified?
		cost: { input: 0.79, output: 0.79 },
		downloadable: false,
		supportsFIM: false, // unfortunately looks like no FIM support on groq
		supportsSystemMessage: 'system-role',
		specialToolFormat: 'openai-style',
		reasoningCapabilities: false,
	},
	'qwen-qwq-32b': { // https://huggingface.co/Qwen/QwQ-32B
		contextWindow: 128_000,
		reservedOutputTokenSpace: null, // not specified?
		cost: { input: 0.29, output: 0.39 },
		downloadable: false,
		supportsFIM: false,
		supportsSystemMessage: 'system-role',
		specialToolFormat: 'openai-style',
		reasoningCapabilities: { supportsReasoning: true, canIOReasoning: true, canTurnOffReasoning: false, openSourceThinkTags: ['<think>', '</think>'] }, // we're using reasoning_format:parsed so really don't need to know openSourceThinkTags
	},
} as const satisfies { [s: string]: VoidStaticModelInfo }
const groqSettings: VoidStaticProviderInfo = {
	modelOptions: groqModelOptions,
	modelOptionsFallback: (modelName) => extensiveModelOptionsFallback(modelName),
	providerReasoningIOSettings: {
		input: { includeInPayload: openAICompatIncludeInPayloadReasoning },
		output: { nameOfFieldInDelta: 'reasoning' },
	},
}


// ---------------- GOOGLE VERTEX ----------------
const googleVertexModelOptions = {
} as const satisfies Record<string, VoidStaticModelInfo>
const googleVertexSettings: VoidStaticProviderInfo = {
	modelOptions: googleVertexModelOptions,
	modelOptionsFallback: (modelName) => extensiveModelOptionsFallback(modelName),
	providerReasoningIOSettings: {
		input: { includeInPayload: openAICompatIncludeInPayloadReasoning },
	},
}

// ---------------- MICROSOFT AZURE ----------------
const microsoftAzureModelOptions = {
} as const satisfies Record<string, VoidStaticModelInfo>
const microsoftAzureSettings: VoidStaticProviderInfo = {
	modelOptions: microsoftAzureModelOptions,
	modelOptionsFallback: (modelName) => extensiveModelOptionsFallback(modelName),
	providerReasoningIOSettings: {
		input: { includeInPayload: openAICompatIncludeInPayloadReasoning },
	},
}

// ---------------- AWS BEDROCK ----------------
const awsBedrockModelOptions = {
} as const satisfies Record<string, VoidStaticModelInfo>

const awsBedrockSettings: VoidStaticProviderInfo = {
	modelOptions: awsBedrockModelOptions,
	modelOptionsFallback: (modelName) => extensiveModelOptionsFallback(modelName),
	providerReasoningIOSettings: {
		input: { includeInPayload: openAICompatIncludeInPayloadReasoning },
	},
}


// ---------------- VLLM, OLLAMA, OPENAICOMPAT (self-hosted / local) ----------------
const ollamaModelOptions = {
	'qwen2.5-coder:7b': {
		contextWindow: 32_000,
		reservedOutputTokenSpace: null,
		cost: { input: 0, output: 0 },
		downloadable: { sizeGb: 1.9 },
		supportsFIM: true,
		supportsSystemMessage: 'system-role',
		reasoningCapabilities: false,
	},
	'qwen2.5-coder:3b': {
		contextWindow: 32_000,
		reservedOutputTokenSpace: null,
		cost: { input: 0, output: 0 },
		downloadable: { sizeGb: 1.9 },
		supportsFIM: true,
		supportsSystemMessage: 'system-role',
		reasoningCapabilities: false,
	},
	'qwen2.5-coder:1.5b': {
		contextWindow: 32_000,
		reservedOutputTokenSpace: null,
		cost: { input: 0, output: 0 },
		downloadable: { sizeGb: .986 },
		supportsFIM: true,
		supportsSystemMessage: 'system-role',
		reasoningCapabilities: false,
	},
	'llama3.1': {
		contextWindow: 128_000,
		reservedOutputTokenSpace: null,
		cost: { input: 0, output: 0 },
		downloadable: { sizeGb: 4.9 },
		supportsFIM: false,
		supportsSystemMessage: 'system-role',
		specialToolFormat: 'openai-style',
		reasoningCapabilities: false,
	},
	'qwen2.5-coder': {
		contextWindow: 128_000,
		reservedOutputTokenSpace: null,
		cost: { input: 0, output: 0 },
		downloadable: { sizeGb: 4.7 },
		supportsFIM: false,
		supportsSystemMessage: 'system-role',
		reasoningCapabilities: false,
	},
	'qwq': {
		contextWindow: 128_000,
		reservedOutputTokenSpace: 32_000,
		cost: { input: 0, output: 0 },
		downloadable: { sizeGb: 20 },
		supportsFIM: false,
		supportsSystemMessage: 'system-role',
		specialToolFormat: 'openai-style',
		reasoningCapabilities: { supportsReasoning: true, canIOReasoning: false, canTurnOffReasoning: false, openSourceThinkTags: ['<think>', '</think>'] },
	},
	'deepseek-r1': {
		contextWindow: 128_000,
		reservedOutputTokenSpace: null,
		cost: { input: 0, output: 0 },
		downloadable: { sizeGb: 4.7 },
		supportsFIM: false,
		supportsSystemMessage: 'system-role',
		reasoningCapabilities: { supportsReasoning: true, canIOReasoning: false, canTurnOffReasoning: false, openSourceThinkTags: ['<think>', '</think>'] },
	},
	'devstral:latest': {
		contextWindow: 131_000,
		reservedOutputTokenSpace: 8_192,
		cost: { input: 0, output: 0 },
		downloadable: { sizeGb: 14 },
		supportsFIM: false,
		supportsSystemMessage: 'system-role',
		specialToolFormat: 'openai-style',
		reasoningCapabilities: false,
	},

} as const satisfies Record<string, VoidStaticModelInfo>


const vLLMSettings: VoidStaticProviderInfo = {
	modelOptionsFallback: (modelName) => extensiveModelOptionsFallback(modelName, { downloadable: { sizeGb: 'not-known' } }),
	modelOptions: {},
	providerReasoningIOSettings: {
		// reasoning: OAICompat + response.choices[0].delta.reasoning_content // https://docs.vllm.ai/en/stable/features/reasoning_outputs.html#streaming-chat-completions
		input: { includeInPayload: openAICompatIncludeInPayloadReasoning, payloadWhenOff: { chat_template_kwargs: { enable_thinking: false } } },
		output: { nameOfFieldInDelta: 'reasoning_content' },
	},
}

const lmStudioSettings: VoidStaticProviderInfo = {
	modelOptionsFallback: (modelName) => extensiveModelOptionsFallback(modelName, { downloadable: { sizeGb: 'not-known' } }),
	modelOptions: {},
	providerReasoningIOSettings: {
		input: { includeInPayload: openAICompatIncludeInPayloadReasoning },
		output: { needsManualParse: true },
	},
}

const ollamaSettings: VoidStaticProviderInfo = {
	modelOptionsFallback: (modelName) => extensiveModelOptionsFallback(modelName, { downloadable: { sizeGb: 'not-known' } }),
	modelOptions: ollamaModelOptions,
	providerReasoningIOSettings: {
		// reasoning: we need to filter out reasoning <think> tags manually
		input: { includeInPayload: openAICompatIncludeInPayloadReasoning },
		output: { needsManualParse: true },
	},
}

const openaiCompatible: VoidStaticProviderInfo = {
	modelOptionsFallback: (modelName) => extensiveModelOptionsFallback(modelName),
	modelOptions: {},
	providerReasoningIOSettings: {
		// reasoning: we have no idea what endpoint they used, so we can't consistently parse out reasoning
		input: { includeInPayload: openAICompatIncludeInPayloadReasoning },
		output: { nameOfFieldInDelta: 'reasoning_content' },
	},
}

const liteLLMSettings: VoidStaticProviderInfo = { // https://docs.litellm.ai/docs/reasoning_content
	modelOptionsFallback: (modelName) => extensiveModelOptionsFallback(modelName, { downloadable: { sizeGb: 'not-known' } }),
	modelOptions: {},
	providerReasoningIOSettings: {
		input: { includeInPayload: openAICompatIncludeInPayloadReasoning },
		output: { nameOfFieldInDelta: 'reasoning_content' },
	},
}


// ---------------- OPENROUTER ----------------
const openRouterModelOptions_assumingOpenAICompat = {
	'qwen/qwen3-235b-a22b': {
		contextWindow: 40_960,
		reservedOutputTokenSpace: null,
		cost: { input: .10, output: .10 },
		downloadable: false,
		supportsFIM: false,
		supportsSystemMessage: 'system-role',
		specialToolFormat: 'openai-style',
		reasoningCapabilities: { supportsReasoning: true, canIOReasoning: true, canTurnOffReasoning: false },
	},
	'microsoft/phi-4-reasoning-plus:free': { // a 14B model...
		contextWindow: 32_768,
		reservedOutputTokenSpace: null,
		cost: { input: 0, output: 0 },
		downloadable: false,
		supportsFIM: false,
		supportsSystemMessage: 'system-role',
		reasoningCapabilities: { supportsReasoning: true, canIOReasoning: true, canTurnOffReasoning: false },
	},
	'mistralai/mistral-small-3.1-24b-instruct:free': {
		contextWindow: 128_000,
		reservedOutputTokenSpace: null,
		cost: { input: 0, output: 0 },
		downloadable: false,
		supportsFIM: false,
		supportsSystemMessage: 'system-role',
		specialToolFormat: 'openai-style',
		reasoningCapabilities: false,
	},
	'qwen/qwen2.5-coder-7b-instruct': {
		contextWindow: 128_000,
		reservedOutputTokenSpace: null,
		cost: { input: 0, output: 0 },
		downloadable: false,
		supportsFIM: true,
		supportsSystemMessage: 'system-role',
		reasoningCapabilities: false,
	},
	'google/gemini-2.0-flash-lite-preview-02-05:free': {
		contextWindow: 1_048_576,
		reservedOutputTokenSpace: null,
		cost: { input: 0, output: 0 },
		downloadable: false,
		supportsFIM: false,
		supportsSystemMessage: 'system-role',
		specialToolFormat: 'openai-style',
		reasoningCapabilities: false,
	},
	'google/gemini-2.0-pro-exp-02-05:free': {
		contextWindow: 1_048_576,
		reservedOutputTokenSpace: null,
		cost: { input: 0, output: 0 },
		downloadable: false,
		supportsFIM: false,
		supportsSystemMessage: 'system-role',
		specialToolFormat: 'openai-style',
		reasoningCapabilities: false,
	},
	'google/gemini-2.0-flash-exp:free': {
		contextWindow: 1_048_576,
		reservedOutputTokenSpace: null,
		cost: { input: 0, output: 0 },
		downloadable: false,
		supportsFIM: false,
		supportsSystemMessage: 'system-role',
		specialToolFormat: 'openai-style',
		reasoningCapabilities: false,
	},
	'deepseek/deepseek-r1': {
		...openSourceModelOptions_assumingOAICompat.deepseekR1,
		contextWindow: 128_000,
		reservedOutputTokenSpace: null,
		cost: { input: 0.8, output: 2.4 },
		downloadable: false,
	},

	'anthropic/claude-opus-4': {
		contextWindow: 200_000,
		reservedOutputTokenSpace: null,
		cost: { input: 15.00, output: 75.00 },
		downloadable: false,
		supportsFIM: false,
		supportsSystemMessage: 'system-role',
		specialToolFormat: 'openai-style',
		reasoningCapabilities: false,
	},
	'anthropic/claude-sonnet-4': {
		contextWindow: 200_000,
		reservedOutputTokenSpace: null,
		cost: { input: 15.00, output: 75.00 },
		downloadable: false,
		supportsFIM: false,
		supportsSystemMessage: 'system-role',
		specialToolFormat: 'openai-style',
		reasoningCapabilities: false,
	},
	'z-ai/glm-4.6': {
		contextWindow: 200_000,
		reservedOutputTokenSpace: null,
		cost: { input: 0, output: 0 },
		downloadable: false,
		supportsFIM: false,
		supportsSystemMessage: 'system-role',
		specialToolFormat: 'openai-style',
		reasoningCapabilities: false,
	},
	'openai/gpt-5': {
		contextWindow: 400_000,
		reservedOutputTokenSpace: null,
		cost: { input: 10.00, output: 40.00 },
		downloadable: false,
		supportsFIM: false,
		supportsSystemMessage: 'system-role',
		specialToolFormat: 'openai-style',
		reasoningCapabilities: { supportsReasoning: true, canTurnOffReasoning: false, canIOReasoning: false, reasoningSlider: { type: 'effort_slider', values: ['low', 'medium', 'high'], default: 'medium' } },
	},
	'openai/gpt-5-codex': {
		contextWindow: 128_000,
		reservedOutputTokenSpace: null,
		cost: { input: 0.10, output: 0.40 },
		downloadable: false,
		supportsFIM: false,
		supportsSystemMessage: 'system-role',
		specialToolFormat: 'openai-style',
		reasoningCapabilities: false,
	},
	'google/gemini-2.5-pro': {
		contextWindow: 1_048_576,
		reservedOutputTokenSpace: null,
		cost: { input: 0.10, output: 0.40 },
		downloadable: false,
		supportsFIM: false,
		supportsSystemMessage: 'system-role',
		specialToolFormat: 'openai-style',
		reasoningCapabilities: false,
	},
	'anthropic/claude-3.7-sonnet:thinking': {
		contextWindow: 200_000,
		reservedOutputTokenSpace: null,
		cost: { input: 3.00, output: 15.00 },
		downloadable: false,
		supportsFIM: false,
		supportsSystemMessage: 'system-role',
		specialToolFormat: 'openai-style',
		reasoningCapabilities: { // same as anthropic, see above
			supportsReasoning: true,
			canTurnOffReasoning: false,
			canIOReasoning: true,
			reasoningReservedOutputTokenSpace: 8192,
			reasoningSlider: { type: 'budget_slider', min: 1024, max: 8192, default: 1024 }, // they recommend batching if max > 32_000.
		},
	},
	'anthropic/claude-3.7-sonnet': {
		contextWindow: 200_000,
		reservedOutputTokenSpace: null,
		cost: { input: 3.00, output: 15.00 },
		downloadable: false,
		supportsFIM: false,
		supportsSystemMessage: 'system-role',
		specialToolFormat: 'openai-style',
		reasoningCapabilities: false, // stupidly, openrouter separates thinking from non-thinking
	},
	'anthropic/claude-3.5-sonnet': {
		contextWindow: 200_000,
		reservedOutputTokenSpace: null,
		cost: { input: 3.00, output: 15.00 },
		downloadable: false,
		supportsFIM: false,
		supportsSystemMessage: 'system-role',
		specialToolFormat: 'openai-style',
		reasoningCapabilities: false,
	},
	'mistralai/codestral-2501': {
		...openSourceModelOptions_assumingOAICompat.codestral,
		contextWindow: 256_000,
		reservedOutputTokenSpace: null,
		cost: { input: 0.3, output: 0.9 },
		downloadable: false,
		reasoningCapabilities: false,
	},
	'mistralai/devstral-small:free': {
		...openSourceModelOptions_assumingOAICompat.devstral,
		contextWindow: 130_000,
		reservedOutputTokenSpace: null,
		cost: { input: 0, output: 0 },
		downloadable: false,
		reasoningCapabilities: false,
	},
	'qwen/qwen-2.5-coder-32b-instruct': {
		...openSourceModelOptions_assumingOAICompat['qwen2.5coder'],
		contextWindow: 33_000,
		reservedOutputTokenSpace: null,
		cost: { input: 0.07, output: 0.16 },
		downloadable: false,
	},
	'qwen/qwq-32b': {
		...openSourceModelOptions_assumingOAICompat['qwq'],
		contextWindow: 33_000,
		reservedOutputTokenSpace: null,
		cost: { input: 0.07, output: 0.16 },
		downloadable: false,
	}
} as const satisfies { [s: string]: VoidStaticModelInfo }

const openRouterSettings: VoidStaticProviderInfo = {
	modelOptions: openRouterModelOptions_assumingOpenAICompat,
	modelOptionsFallback: (modelName) => extensiveModelOptionsFallback(modelName),
	providerReasoningIOSettings: {
		// reasoning: OAICompat + response.choices[0].delta.reasoning : payload should have {include_reasoning: true} https://openrouter.ai/announcements/reasoning-tokens-for-thinking-models
		input: {
			// https://openrouter.ai/docs/use-cases/reasoning-tokens
			includeInPayload: (reasoningInfo) => {
				if (!reasoningInfo?.isReasoningEnabled) return null

				if (reasoningInfo.type === 'budget_slider_value') {
					return {
						reasoning: {
							max_tokens: reasoningInfo.reasoningBudget
						}
					}
				}
				if (reasoningInfo.type === 'effort_slider_value')
					return {
						reasoning: {
							effort: reasoningInfo.reasoningEffort
						}
					}
				return null
			},
			payloadWhenOff: { reasoning: { enabled: false } },
		},
		output: { nameOfFieldInDelta: 'reasoning' },
	},
}




// ---------------- model settings of everything above ----------------

// Reference pricing from https://docs.cline.bot/getting-started/clinepass (subscription is flat-rate; costs are for display/tracking).
const clinePassReasoning = (canTurnOffReasoning = true) => ({
	supportsReasoning: true as const,
	canTurnOffReasoning,
	canIOReasoning: true,
})

const clinePassModelEntry = (opts: {
	contextWindow: number
	input: number
	output: number
	reasoning?: false | { canTurnOffReasoning?: boolean }
}): VoidStaticModelInfo => ({
	contextWindow: opts.contextWindow,
	reservedOutputTokenSpace: 8_192,
	cost: { input: opts.input, output: opts.output },
	downloadable: false,
	supportsFIM: false,
	supportsSystemMessage: 'system-role',
	specialToolFormat: 'openai-style',
	reasoningCapabilities: opts.reasoning === false
		? false
		: clinePassReasoning(opts.reasoning?.canTurnOffReasoning ?? true),
})

const clinePassModelOptions = {
	'cline-pass/glm-5.2': clinePassModelEntry({ contextWindow: 200_000, input: 1.40, output: 4.40 }),
	'cline-pass/kimi-k2.7-code': clinePassModelEntry({ contextWindow: 262_144, input: 0.95, output: 4.00 }),
	'cline-pass/kimi-k2.6': clinePassModelEntry({ contextWindow: 262_144, input: 0.95, output: 4.00 }),
	'cline-pass/kimi-k3': clinePassModelEntry({ contextWindow: 1_000_000, input: 3.00, output: 15.00, reasoning: { canTurnOffReasoning: false } }),
	'cline-pass/deepseek-v4-pro': clinePassModelEntry({ contextWindow: 1_000_000, input: 1.74, output: 3.48 }),
	'cline-pass/deepseek-v4-flash': clinePassModelEntry({ contextWindow: 1_000_000, input: 0.14, output: 0.28 }),
	'cline-pass/mimo-v2.5': clinePassModelEntry({ contextWindow: 262_144, input: 0.14, output: 0.28 }),
	'cline-pass/mimo-v2.5-pro': clinePassModelEntry({ contextWindow: 262_144, input: 1.74, output: 3.48 }),
	'cline-pass/minimax-m3': clinePassModelEntry({ contextWindow: 1_000_000, input: 0.30, output: 1.20, reasoning: false }),
	'cline-pass/qwen3.7-max': clinePassModelEntry({ contextWindow: 262_144, input: 2.50, output: 7.50 }),
	'cline-pass/qwen3.7-plus': clinePassModelEntry({ contextWindow: 1_000_000, input: 0.40, output: 1.60 }),
} satisfies Record<string, VoidStaticModelInfo>

const clinePassModelOptionsFallback: VoidStaticProviderInfo['modelOptionsFallback'] = (modelName, fallbackKnownValues) => {
	const metadata = getClinePassModelMetadata(modelName)
	if (metadata) {
		const heuristic = extensiveModelOptionsFallback(modelName, fallbackKnownValues)
		let reasoningCapabilities = heuristic?.reasoningCapabilities ?? false
		if (metadata.supportsReasoning) {
			if (reasoningCapabilities) {
				reasoningCapabilities = { ...reasoningCapabilities, supportsReasoning: true }
			} else {
				reasoningCapabilities = { supportsReasoning: true, canTurnOffReasoning: true, canIOReasoning: true }
			}
		} else {
			reasoningCapabilities = false
		}

		let specialToolFormat = heuristic?.specialToolFormat
		if (!metadata.supportsTools) {
			specialToolFormat = undefined
		} else if (!specialToolFormat) {
			specialToolFormat = 'openai-style'
		}

		return {
			...(heuristic ?? defaultModelOptions),
			...fallbackKnownValues,
			modelName,
			recognizedModelName: modelName,
			contextWindow: metadata.contextWindow,
			reservedOutputTokenSpace: heuristic?.reservedOutputTokenSpace ?? 8_192,
			cost: { input: metadata.inputPrice, output: metadata.outputPrice },
			downloadable: false,
			supportsFIM: false,
			supportsSystemMessage: heuristic?.supportsSystemMessage ?? 'system-role',
			specialToolFormat,
			supportsVision: metadata.supportsImages,
			reasoningCapabilities,
			additionalOpenAIPayload: heuristic?.additionalOpenAIPayload,
		}
	}
	return extensiveModelOptionsFallback(modelName, fallbackKnownValues)
}

const clinePassSettings: VoidStaticProviderInfo = {
	modelOptions: clinePassModelOptions,
	modelOptionsFallback: clinePassModelOptionsFallback,
	providerReasoningIOSettings: {
		// ClinePass uses OpenAI-compatible reasoning: reasoning_effort in payload, delta.reasoning in stream.
		input: { includeInPayload: openAICompatIncludeInPayloadReasoning },
		output: { nameOfFieldInDelta: 'reasoning' },
	},
}

const modelSettingsOfProvider: { [providerName in ProviderName]: VoidStaticProviderInfo } = {
	openAI: openAISettings,
	openAICodex: openAICodexSettings,
	xAISuperGrok: xAISettings,
	clinePass: clinePassSettings,
	anthropic: anthropicSettings,
	xAI: xAISettings,
	gemini: geminiSettings,

	// open source models
	deepseek: deepseekSettings,
	groq: groqSettings,

	// open source models + providers (mixture of everything)
	openRouter: openRouterSettings,
	vLLM: vLLMSettings,
	ollama: ollamaSettings,
	openAICompatible: openaiCompatible,
	mistral: mistralSettings,

	liteLLM: liteLLMSettings,
	lmStudio: lmStudioSettings,

	googleVertex: googleVertexSettings,
	microsoftAzure: microsoftAzureSettings,
	awsBedrock: awsBedrockSettings,
} as const


// ---------------- exports ----------------

/** Models whose servers advertise native tools but which write the call into their text instead. */
const nativeToolsAreUnreliable = (modelName: string) => /qwen-?2\.5-?coder/i.test(modelName)

/**
 * Everything Orbit knows about a model. This is the only place that decides how tools are described
 * (`specialToolFormat`: undefined means XML in the prompt) and whether images are sent, so the code that builds
 * the prompt and the code that talks to the server cannot disagree. User overrides win over what the server
 * reported, which wins over the built-in table.
 */
export const getModelCapabilities = (
	providerName: ProviderName,
	modelName: string,
	overridesOfModel: OverridesOfModel | undefined
): VoidStaticModelInfo & { supportsVision: boolean } & (
	| { modelName: string; recognizedModelName: string; isUnrecognizedModel: false }
	| { modelName: string; recognizedModelName?: undefined; isUnrecognizedModel: true }
) => {
	const lowercaseModelName = modelName.toLowerCase()
	const { modelOptions, modelOptionsFallback } = modelSettingsOfProvider[providerName]
	const overrides = overridesOfModel?.[providerName]?.[modelName];

	// search model options object directly first
	const exactName = Object.keys(modelOptions).find(name => name.toLowerCase() === lowercaseModelName)
	const known = exactName ? { ...modelOptions[exactName], modelName: exactName, recognizedModelName: exactName } : modelOptionsFallback(modelName)
	const base: VoidStaticModelInfo = known ?? { ...defaultModelOptions, ...unrecognizedModelProtocol(providerName) }

	const detected = getDetectedModel(providerName, modelName)
	const supportsNativeTools = nativeToolsAreUnreliable(modelName) ? false : detected?.supportsTools ?? !!base.specialToolFormat
	const contextWindow = detected?.contextWindow ?? base.contextWindow

	return {
		...base,
		contextWindow,
		reservedOutputTokenSpace: base.reservedOutputTokenSpace === null ? null
			: Math.min(base.reservedOutputTokenSpace, detected?.maxOutputTokens ?? Infinity, Math.floor(contextWindow / 2)),
		supportsFIM: base.supportsFIM || !!detected?.supportsFIM,
		specialToolFormat: supportsNativeTools ? nativeToolFormatOfProvider(providerName) : undefined,
		supportsVision: detected?.supportsVision ?? base.supportsVision ?? supportsVisionByName(modelName),
		...overrides,
		...(overrides?.specialToolFormat ? { specialToolFormat: nativeToolFormatOfProvider(providerName) } : {}),
		...(known ? { modelName: known.modelName, recognizedModelName: known.recognizedModelName, isUnrecognizedModel: false } : { modelName, isUnrecognizedModel: true }),
	};
}

/** What to tell the user before sending images to a model that cannot see them, or null when all is well. */
export const imageSupportNotice = (imageCount: number, model: ModelSelection | null, overridesOfModel: OverridesOfModel | undefined): string | null => {
	if (imageCount === 0 || !model || getModelCapabilities(model.providerName, model.modelName, overridesOfModel).supportsVision) return null
	return `${model.modelName} cannot see images. It will be told that ${imageCount === 1 ? 'an image was' : `${imageCount} images were`} left out. Pick a model with vision to use ${imageCount === 1 ? 'it' : 'them'}.`
}

// non-model settings
export const getProviderCapabilities = (providerName: ProviderName) => {
	const { providerReasoningIOSettings } = modelSettingsOfProvider[providerName]
	return { providerReasoningIOSettings }
}


export type SendableReasoningInfo = {
	type: 'budget_slider_value',
	isReasoningEnabled: true,
	reasoningBudget: number,
} | {
	type: 'effort_slider_value',
	isReasoningEnabled: true,
	reasoningEffort: string,
} | null



export const getIsReasoningEnabledState = (
	_featureName: FeatureName,
	providerName: ProviderName,
	modelName: string,
	modelSelectionOptions: ModelSelectionOptions | undefined,
	overridesOfModel: OverridesOfModel | undefined,
) => {
	const { supportsReasoning, canTurnOffReasoning } = getModelCapabilities(providerName, modelName, overridesOfModel).reasoningCapabilities || {}
	if (!supportsReasoning) return false

	// If the model can't turn reasoning off, it's always on regardless of the user's setting.
	if (!canTurnOffReasoning) return true

	// Otherwise honor the user's choice; default ON when they haven't set one (matches prior behavior
	// for users who never touched the toggle, while now respecting those who explicitly turn it off).
	return modelSelectionOptions?.reasoningEnabled ?? true
}


export const getReservedOutputTokenSpace = (providerName: ProviderName, modelName: string, opts: { isReasoningEnabled: boolean, overridesOfModel: OverridesOfModel | undefined }) => {
	const {
		reasoningCapabilities,
		reservedOutputTokenSpace,
	} = getModelCapabilities(providerName, modelName, opts.overridesOfModel)
	return opts.isReasoningEnabled && reasoningCapabilities ? (reasoningCapabilities.reasoningReservedOutputTokenSpace ?? reservedOutputTokenSpace) : reservedOutputTokenSpace
}

// used to force reasoning state (complex) into something simple we can just read from when sending a message
export const getSendableReasoningInfo = (
	featureName: FeatureName,
	providerName: ProviderName,
	modelName: string,
	modelSelectionOptions: ModelSelectionOptions | undefined,
	overridesOfModel: OverridesOfModel | undefined,
): SendableReasoningInfo => {

	const { reasoningSlider: reasoningBudgetSlider, supportsReasoning } = getModelCapabilities(providerName, modelName, overridesOfModel).reasoningCapabilities || {}
	if (!supportsReasoning) return null

	// Honor the user's on/off choice (default ON) instead of forcing reasoning on unconditionally.
	const isReasoningEnabled = getIsReasoningEnabledState(featureName, providerName, modelName, modelSelectionOptions, overridesOfModel)
	if (!isReasoningEnabled) return null

	// check for reasoning budget — honor the user's chosen budget, else the model default.
	if (reasoningBudgetSlider?.type === 'budget_slider') {
		const reasoningBudget = modelSelectionOptions?.reasoningBudget ?? reasoningBudgetSlider.default
		return { type: 'budget_slider_value', isReasoningEnabled: true, reasoningBudget }
	}

	// check for reasoning effort — honor the user's chosen effort, else the model default.
	if (reasoningBudgetSlider?.type === 'effort_slider') {
		const chosen = modelSelectionOptions?.reasoningEffort
		// a level saved for an older version of the table may no longer exist
		const reasoningEffort = chosen && reasoningBudgetSlider.values.includes(chosen) ? chosen : reasoningBudgetSlider.default
		return { type: 'effort_slider_value', isReasoningEnabled: true, reasoningEffort }
	}

	return null
}

/** The reasoning part of the request body, including the explicit "off" that some APIs need. */
export const reasoningPayload = (
	providerName: ProviderName,
	modelName: string,
	modelSelectionOptions: ModelSelectionOptions | undefined,
	overridesOfModel: OverridesOfModel | undefined,
): { [key: string]: any } => {
	const input = modelSettingsOfProvider[providerName].providerReasoningIOSettings?.input
	const { reasoningCapabilities } = getModelCapabilities(providerName, modelName, overridesOfModel)
	if (!reasoningCapabilities) return {}
	if (getIsReasoningEnabledState('Chat', providerName, modelName, modelSelectionOptions, overridesOfModel))
		return input?.includeInPayload?.(getSendableReasoningInfo('Chat', providerName, modelName, modelSelectionOptions, overridesOfModel)) ?? {}
	return input?.payloadWhenOff ?? {}
}
