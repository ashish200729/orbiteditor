/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import type { ProviderName } from './orbitSettingsTypes.js'
import type { DetectedModelInfo } from './sendLLMMessageTypes.js'

/**
 * What each provider's API said about its models. It outranks Orbit's built-in table, so a model released
 * after this build, or a local server started with an unusual context length, is still used correctly.
 * Module state, one copy per process; not persisted.
 */
const detectedByProvider = new Map<ProviderName, Map<string, DetectedModelInfo>>()

/** Returns true when something changed. */
export const setDetectedModels = (providerName: ProviderName, models: DetectedModelInfo[]): boolean => {
	const next = new Map(models.map(m => [m.modelName.toLowerCase(), m]))
	const changed = JSON.stringify([...next]) !== JSON.stringify([...(detectedByProvider.get(providerName) ?? [])])
	detectedByProvider.set(providerName, next)
	return changed
}

export const getDetectedModel = (providerName: ProviderName, modelName: string): DetectedModelInfo | undefined =>
	detectedByProvider.get(providerName)?.get(modelName.toLowerCase())

export const clearDetectedModels = () => detectedByProvider.clear()


// ---------------- parsing what each server returns ----------------

type Json = { [key: string]: any }

const positiveInt = (v: unknown): number | undefined => {
	const n = typeof v === 'string' ? Number(v) : v
	return typeof n === 'number' && Number.isFinite(n) && n > 0 ? Math.floor(n) : undefined
}
const bool = (v: unknown): boolean | undefined => typeof v === 'boolean' ? v : undefined

const withoutUndefined = (m: DetectedModelInfo): DetectedModelInfo =>
	Object.fromEntries(Object.entries(m).filter(([, v]) => v !== undefined)) as DetectedModelInfo

/** Entries of an OpenAI-style `GET /models` list, including the extra fields that vLLM, Groq, Mistral and OpenRouter add. */
export const detectedFromOpenAICompatibleModel = (raw: Json): DetectedModelInfo | null => {
	if (typeof raw?.id !== 'string') return null
	const params: string[] | undefined = Array.isArray(raw.supported_parameters) ? raw.supported_parameters : undefined
	const modalities: string[] | undefined = Array.isArray(raw.architecture?.input_modalities) ? raw.architecture.input_modalities : undefined
	return withoutUndefined({
		modelName: raw.id,
		contextWindow: positiveInt(raw.max_model_len) // vLLM
			?? positiveInt(raw.context_window) // Groq
			?? positiveInt(raw.max_context_length) // Mistral
			?? positiveInt(raw.context_length), // OpenRouter
		maxOutputTokens: positiveInt(raw.max_completion_tokens) ?? positiveInt(raw.top_provider?.max_completion_tokens),
		supportsTools: params?.includes('tools') ?? bool(raw.capabilities?.function_calling),
		supportsVision: modalities?.includes('image') ?? bool(raw.capabilities?.vision),
		supportsReasoning: params?.includes('reasoning'),
		supportsFIM: bool(raw.capabilities?.completion_fim),
	})
}

/** An entry of Anthropic's `GET /v1/models`. */
export const detectedFromAnthropicModel = (raw: Json): DetectedModelInfo | null => {
	if (typeof raw?.id !== 'string') return null
	return withoutUndefined({
		modelName: raw.id,
		contextWindow: positiveInt(raw.max_input_tokens),
		maxOutputTokens: positiveInt(raw.max_tokens),
		supportsVision: bool(raw.capabilities?.image_input?.supported),
		supportsReasoning: bool(raw.capabilities?.thinking?.supported),
	})
}

/** An entry of Gemini's `GET /v1beta/models`. */
export const detectedFromGeminiModel = (raw: Json): DetectedModelInfo | null => {
	if (typeof raw?.name !== 'string') return null
	if (Array.isArray(raw.supportedGenerationMethods) && !raw.supportedGenerationMethods.includes('generateContent')) return null
	return withoutUndefined({
		modelName: raw.name.replace(/^models\//, ''),
		contextWindow: positiveInt(raw.inputTokenLimit),
		maxOutputTokens: positiveInt(raw.outputTokenLimit),
		supportsReasoning: bool(raw.thinking),
	})
}

/** Entries of LM Studio's `GET /api/v1/models` (0.4+) or `GET /api/v0/models` (older). */
export const detectedFromLMStudioModel = (raw: Json): DetectedModelInfo | null => {
	const modelName = raw?.key ?? raw?.id
	if (typeof modelName !== 'string' || raw.type === 'embedding' || raw.type === 'embeddings') return null
	const loaded: unknown[] = Array.isArray(raw.loaded_instances) ? raw.loaded_instances : []
	const loadedLengths = loaded.map(i => positiveInt((i as Json)?.config?.context_length)).filter(n => n !== undefined)
	const max = positiveInt(raw.max_context_length)
	return withoutUndefined({
		modelName,
		// The loaded window is the real limit. A model that is not loaded yet gets loaded on the first request.
		contextWindow: loadedLengths.length > 0 ? Math.min(...loadedLengths)
			: positiveInt(raw.loaded_context_length) ?? (max === undefined ? undefined : Math.min(max, LOCAL_DEFAULT_CONTEXT)),
		supportsVision: bool(raw.capabilities?.vision) ?? (raw.type === 'vlm' ? true : undefined),
		supportsTools: bool(raw.capabilities?.trained_for_tool_use)
			?? (Array.isArray(raw.capabilities) ? raw.capabilities.includes('tool_use') : undefined),
	})
}

/**
 * The window Orbit asks a local server for when the user has not chosen one. An agent prompt needs room, but
 * asking for a model's full 256k would make it spill out of GPU memory. Users can raise it per model in Settings.
 */
export const LOCAL_DEFAULT_CONTEXT = 32_768

/** One model from Ollama: `POST /api/show`, plus its `GET /api/ps` entry when it is loaded. */
export const detectedFromOllama = (modelName: string, show: Json, running: Json | undefined): DetectedModelInfo => {
	const info: Json = show?.model_info ?? {}
	const lengthKey = Object.keys(info).find(k => k.endsWith('.context_length'))
	const max = lengthKey ? positiveInt(info[lengthKey]) : undefined
	const configured = positiveInt(/^\s*num_ctx\s+(\d+)/m.exec(typeof show?.parameters === 'string' ? show.parameters : '')?.[1])
	// A window the user already set on the server (OLLAMA_CONTEXT_LENGTH) shows up on the loaded model.
	const loaded = positiveInt(running?.context_length)
	const capabilities: string[] | undefined = Array.isArray(show?.capabilities) ? show.capabilities : undefined
	return withoutUndefined({
		modelName,
		contextWindow: configured ?? Math.min(max ?? Infinity, Math.max(loaded ?? 0, LOCAL_DEFAULT_CONTEXT)),
		supportsTools: capabilities?.includes('tools'),
		supportsVision: capabilities?.includes('vision'),
		supportsReasoning: capabilities?.includes('thinking'),
		supportsFIM: capabilities?.includes('insert'),
	})
}
