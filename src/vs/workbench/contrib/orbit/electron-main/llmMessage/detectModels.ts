/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/
import type OpenAI from 'openai'
import { detectedFromAnthropicModel, detectedFromGeminiModel, detectedFromLMStudioModel, detectedFromOllama, detectedFromOpenAICompatibleModel, setDetectedModels } from '../../common/detectedModelInfo.js'
import { displayInfoOfProviderName, ProviderName, SettingsOfProvider } from '../../common/orbitSettingsTypes.js'
import type { DetectedModelInfo, OllamaModelResponse, OpenaiCompatibleModelResponse, TestConnectionResult } from '../../common/sendLLMMessageTypes.js'
import { getClinePassOAuthManager } from '../cline-pass/oauthManager.js'
import { getOpenAiCodexOAuthManager } from '../openai-codex/oauthManager.js'
import { getXAiGrokOAuthManager } from '../xai-grok/oauthManager.js'
import { describeError, errorOfResponse, LLMRequestError, normalizeError } from './llmErrors.js'
import { assertProviderEndpoint, guardedProviderFetch, newOpenAICompatibleSDK } from './openAIClient.js'

/** Asks each provider which models it has and what they can do. */

const TIMEOUT_MS = 20_000

const requestJSON = async (providerName: ProviderName, url: string, init: { headers?: Record<string, string>, body?: object, signal?: AbortSignal } = {}): Promise<any> => {
	const response = await guardedProviderFetch(providerName)(url, {
		method: init.body ? 'POST' : 'GET',
		headers: { ...(init.body ? { 'Content-Type': 'application/json' } : {}), ...init.headers },
		...(init.body ? { body: JSON.stringify(init.body) } : {}),
		signal: init.signal ?? AbortSignal.timeout(TIMEOUT_MS),
	} as any) as unknown as Response
	if (!response.ok) throw await errorOfResponse(response)
	return response.json()
}

const present = <T>(xs: (T | null)[]): T[] => xs.filter((x): x is T => x !== null)

// `/api/show` is slow and only changes with the model file, so it is asked once per digest
const ollamaShowByDigest = new Map<string, any>()

export const listOllamaModels = async (endpoint: string): Promise<{ models: OllamaModelResponse[], detected: DetectedModelInfo[] }> => {
	const base = assertProviderEndpoint(endpoint, 'ollama').replace(/\/+$/, '')
	const [tags, ps] = await Promise.all([
		requestJSON('ollama', `${base}/api/tags`),
		requestJSON('ollama', `${base}/api/ps`).catch(() => ({ models: [] })), // older servers do not have it
	])
	const models: OllamaModelResponse[] = tags.models ?? []
	const running = new Map<string, any>((ps.models ?? []).map((m: any) => [m.name, m]))
	const detected = await Promise.all(models.map(async m => {
		const key = `${m.name}@${m.digest}`
		if (!ollamaShowByDigest.has(key)) {
			const show = await requestJSON('ollama', `${base}/api/show`, { body: { model: m.name } }).catch(() => undefined)
			if (!show) return null
			ollamaShowByDigest.set(key, show)
		}
		return detectedFromOllama(m.name, ollamaShowByDigest.get(key), running.get(m.name))
	}))
	return { models, detected: present(detected) }
}

const listLMStudioDetails = async (endpoint: string): Promise<DetectedModelInfo[]> => {
	const base = assertProviderEndpoint(endpoint, 'lmStudio').replace(/\/+$/, '')
	for (const path of ['/api/v1/models', '/api/v0/models']) { // 0.4 and later, then older versions
		try {
			const body = await requestJSON('lmStudio', `${base}${path}`)
			const list = body.models ?? body.data
			if (Array.isArray(list)) return present(list.map(detectedFromLMStudioModel))
		} catch { /* try the older one */ }
	}
	return []
}

/** The models of any OpenAI-compatible server, with everything it says about them. */
export const listOpenAICompatibleModels = async (providerName: ProviderName, settingsOfProvider: SettingsOfProvider): Promise<{ models: OpenaiCompatibleModelResponse[], detected: DetectedModelInfo[] }> => {
	const client: OpenAI = await newOpenAICompatibleSDK({ providerName, settingsOfProvider })
	const models: any[] = []
	for await (const model of client.models.list({ timeout: TIMEOUT_MS })) models.push(model)
	const details = providerName === 'lmStudio' ? await listLMStudioDetails(settingsOfProvider.lmStudio.endpoint) : []
	const names = new Set(details.map(d => d.modelName))
	return { models, detected: [...details, ...present(models.map(detectedFromOpenAICompatibleModel)).filter(d => !names.has(d.modelName))] }
}

/** Models with whatever the provider reports about them. Throws a normalized error when the provider cannot be reached. */
export const detectModels = async (providerName: ProviderName, settingsOfProvider: SettingsOfProvider): Promise<DetectedModelInfo[]> => {
	const detect = async (): Promise<DetectedModelInfo[]> => {
		switch (providerName) {
			case 'anthropic': {
				const body = await requestJSON(providerName, 'https://api.anthropic.com/v1/models?limit=1000', { headers: { 'x-api-key': settingsOfProvider.anthropic.apiKey.trim(), 'anthropic-version': '2023-06-01' } })
				return present((body.data ?? []).map(detectedFromAnthropicModel))
			}
			case 'gemini': {
				const body = await requestJSON(providerName, 'https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000', { headers: { 'x-goog-api-key': settingsOfProvider.gemini.apiKey.trim() } })
				return present((body.models ?? []).map(detectedFromGeminiModel))
			}
			case 'ollama':
				return (await listOllamaModels(settingsOfProvider.ollama.endpoint)).detected
			// sign-in services and clouds without a model list
			case 'openAICodex': case 'xAISuperGrok': case 'clinePass': case 'googleVertex': case 'microsoftAzure':
				return []
			default:
				return (await listOpenAICompatibleModels(providerName, settingsOfProvider)).detected
		}
	}
	const models = await detect()
	if (models.length) setDetectedModels(providerName, models)
	return models
}

/** Checks that a provider can be used with the current settings, with the cheapest request that needs the key. */
export const testProviderConnection = async (providerName: ProviderName, settingsOfProvider: SettingsOfProvider): Promise<TestConnectionResult> => {
	const settings = settingsOfProvider[providerName]
	const { title } = displayInfoOfProviderName(providerName)
	const endpoint = 'endpoint' in settings ? settings.endpoint : undefined
	const startedAt = Date.now()
	const ok = (modelCount?: number): TestConnectionResult => ({ ok: true, latencyMs: Date.now() - startedAt, ...(modelCount ? { modelCount } : {}) })
	const firstModel = settings.models.find(m => !m.isHidden)?.modelName ?? settings.models[0]?.modelName

	const sendOneToken = async () => {
		if (!firstModel) return { ok: false as const, message: `${title} has no way to list its models. Add a model name first, then test again.` }
		const client: OpenAI = await newOpenAICompatibleSDK({ providerName, settingsOfProvider })
		if (providerName === 'microsoftAzure') (client as any).deploymentName = firstModel
		await client.chat.completions.create({ model: firstModel, messages: [{ role: 'user', content: 'Hi' }], max_completion_tokens: 16 }, { timeout: TIMEOUT_MS })
		return ok()
	}

	try {
		switch (providerName) {
			case 'openAICodex': await getOpenAiCodexOAuthManager().getAccessToken(); return ok()
			case 'xAISuperGrok': await getXAiGrokOAuthManager().getAccessToken(); return ok()
			case 'clinePass': await getClinePassOAuthManager().getAccessToken(); return ok()
			case 'googleVertex': case 'microsoftAzure': return await sendOneToken()
			case 'openRouter': // its model list is public, so only this request proves the key
				await requestJSON(providerName, 'https://openrouter.ai/api/v1/key', { headers: { Authorization: `Bearer ${settingsOfProvider.openRouter.apiKey.trim()}` } })
				return ok((await detectModels(providerName, settingsOfProvider).catch(() => [])).length)
			default:
				try { return ok((await detectModels(providerName, settingsOfProvider)).length) }
				catch (e) {
					const { status } = normalizeError(e)
					if (providerName !== 'gemini' && providerName !== 'anthropic' && (status === 404 || status === 405 || status === 501)) return await sendOneToken()
					throw e
				}
		}
	}
	catch (e) {
		let error = normalizeError(e)
		if (/api key not valid/i.test(error.message)) error = new LLMRequestError(error.message, 401)
		if (/timed? ?out|aborted/i.test(error.message) && error.status === undefined) return { ok: false, message: `${title} did not answer within ${TIMEOUT_MS / 1000} seconds.` }
		return { ok: false, message: describeError(error, providerName, firstModel ?? 'this model', endpoint) }
	}
}
