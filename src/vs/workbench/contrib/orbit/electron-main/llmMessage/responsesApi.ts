/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/
import { StringSHA1 } from '../../../../../base/common/hash.js'
import product from '../../../../../platform/product/common/product.js'
import { getIsReasoningEnabledState, getModelCapabilities, getSendableReasoningInfo } from '../../common/modelCapabilities.js'
import { availableTools } from '../../common/prompt/prompts.js'
import type { LLMUsage, OnFinalMessage, OpenAILLMChatMessage, OpenAIReasoningItem } from '../../common/sendLLMMessageTypes.js'
import type { ProviderName } from '../../common/orbitSettingsTypes.js'
import { getOpenAiCodexOAuthManager } from '../openai-codex/oauthManager.js'
import { OPENAI_CODEX_OAUTH_CONFIG } from '../openai-codex/oauthConfig.js'
import { getXAiGrokOAuthManager } from '../xai-grok/oauthManager.js'
import { XAI_GROK_OAUTH_CONFIG } from '../xai-grok/oauthConfig.js'
import { isLastMessageToolResult } from './chatCompletions.js'
import { errorOfResponse, LLMRequestError } from './llmErrors.js'
import { buildOpenAiCodexRequestHeaders } from './openAiCodexRequestHeaders.js'
import { guardedProviderFetch } from './openAIClient.js'
import type { SendChatParams_Internal } from './providerParams.js'
import { finishOrThrowIfEmpty, readSSE, runStream, StreamContext, StreamInfo, timeoutsFor } from './runStream.js'
import { ToolCallCollector, toolCallFields } from './toolCallCollector.js'
import { schemaOfToolInfo } from './toolSchema.js'

/** The Responses API, as spoken by OpenAI, ChatGPT Codex, xAI and SuperGrok. */

type ResponsesProvider = Extract<ProviderName, 'openAI' | 'openAICodex' | 'xAI' | 'xAISuperGrok'>

// ---------------- request ----------------

type InputContent = { type: 'input_text' | 'output_text', text: string } | { type: 'input_image', image_url: string, detail: 'auto' }
type InputItem =
	| { role: 'user' | 'assistant', content: InputContent[] }
	| { type: 'reasoning', summary: { type: 'summary_text', text: string }[], encrypted_content: string }
	| { type: 'function_call', name: string, arguments: string, call_id: string }
	| { type: 'function_call_output', call_id: string, output: string }

const inputContent = (role: 'user' | 'assistant', content: OpenAILLMChatMessage['content']): InputContent[] => {
	const textType = role === 'assistant' ? 'output_text' : 'input_text'
	if (typeof content === 'string') return content ? [{ type: textType, text: content }] : []
	return content.flatMap((part): InputContent[] =>
		part.type === 'text' ? (part.text ? [{ type: textType, text: part.text }] : [])
			: part.type === 'image_url' ? [{ type: 'input_image', image_url: part.image_url.url, detail: 'auto' }] : [])
}

export const buildResponsesInput = (messages: OpenAILLMChatMessage[], separateSystemMessage: string | undefined): { input: InputItem[], instructions: string | undefined } => {
	const instructions: string[] = []
	const input: InputItem[] = []
	const reasoningItem = (r: OpenAIReasoningItem): InputItem => ({ type: 'reasoning', summary: r.summary, encrypted_content: r.encrypted_content })

	for (const m of messages) {
		if (m.role === 'system' || m.role === 'developer') instructions.push(typeof m.content === 'string' ? m.content : '')
		else if (m.role === 'tool') input.push({ type: 'function_call_output', call_id: m.tool_call_id, output: m.content })
		else if (m.role === 'user') input.push({ role: 'user', content: inputContent('user', m.content) })
		else if (m.role === 'assistant') {
			// The order matters: a reasoning item belongs directly in front of what it led to.
			const reasoning = m.responsesReasoning ?? []
			const toolIds = new Set(m.tool_calls?.map(t => t.id))
			input.push(...reasoning.filter(r => !r.beforeToolId || !toolIds.has(r.beforeToolId)).map(reasoningItem))
			const content = inputContent('assistant', m.content)
			if (content.length) input.push({ role: 'assistant', content })
			for (const t of m.tool_calls ?? []) {
				input.push(...reasoning.filter(r => r.beforeToolId === t.id).map(reasoningItem))
				input.push({ type: 'function_call', name: t.function.name, arguments: t.function.arguments, call_id: t.id })
			}
		}
	}
	if (separateSystemMessage) instructions.push(separateSystemMessage) // added by the caller, on top of the prompt
	return { input, instructions: instructions.filter(Boolean).join('\n\n') || undefined }
}

/** The same for every step of a conversation, so that its requests reach a server that has the prompt in its cache. */
const conversationKey = (messages: OpenAILLMChatMessage[]): string => {
	const sha = new StringSHA1()
	sha.update(JSON.stringify(messages.find(m => m.role === 'user')?.content ?? '').slice(0, 20_000))
	const hex = sha.digest()
	return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`
}


// ---------------- response ----------------

export const readResponsesStream = async (events: AsyncIterable<any>, ctx: StreamContext, { providerName, ...info }: StreamInfo & { providerName: ProviderName }): Promise<Parameters<OnFinalMessage>[0]> => {
	let text = '', reasoning = ''
	let usage: LLMUsage | undefined
	let incompleteReason: string | undefined
	let isComplete = false
	const tools = new ToolCallCollector(info.mcpToolNames)
	const finishedTools = new Set<string>()
	const reasoningItems: OpenAIReasoningItem[] = []

	const emit = () => ctx.emit(() => ({ fullText: text, fullReasoning: reasoning, ...toolCallFields(tools.partial()) }))

	for await (const event of events) {
		switch (event?.type) {
			case 'response.output_text.delta':
			case 'response.refusal.delta':
				text += event.delta ?? ''
				emit()
				break
			case 'response.reasoning_summary_part.added':
				if (reasoning) reasoning += '\n\n'
				break
			case 'response.reasoning_text.delta':
			case 'response.reasoning_summary_text.delta':
				reasoning += event.delta ?? ''
				emit()
				break
			case 'response.output_item.added':
				if (event.item?.type === 'function_call') {
					tools.start(event.item.id ?? event.output_index, { id: event.item.call_id ?? event.item.id, name: event.item.name, args: event.item.arguments })
					emit()
				}
				else if (event.item?.type === 'message' && text) text += '\n\n'
				break
			case 'response.function_call_arguments.delta': {
				const call = tools.get(event.item_id) ?? tools.get(event.output_index)
				if (call) { call.args += event.delta ?? ''; emit() }
				break
			}
			case 'response.output_item.done': {
				const item = event.item
				if (item?.type === 'function_call') {
					const key = item.id ?? event.output_index
					const call = tools.get(key) ?? tools.start(key, { id: item.call_id, name: item.name })
					if (typeof item.arguments === 'string') call.args = item.arguments
					finishedTools.add(call.id)
					for (const r of reasoningItems) if (r.beforeToolId === '') r.beforeToolId = call.id
					emit()
				}
				else if (item?.type === 'message') {
					// the reasoning collected so far led to this text, not to a tool call
					for (const r of reasoningItems) if (r.beforeToolId === '') delete r.beforeToolId
					if (!text) text = (item.content ?? []).map((c: any) => c.text ?? c.refusal ?? '').join('')
				}
				else if (item?.type === 'reasoning' && item.encrypted_content) {
					reasoningItems.push({ type: 'openai_reasoning', providerName, encrypted_content: item.encrypted_content, summary: item.summary ?? [], beforeToolId: '' })
				}
				break
			}
			case 'response.incomplete':
				incompleteReason = event.response?.incomplete_details?.reason ?? 'unknown'
			// falls through
			case 'response.done':
			case 'response.completed': {
				isComplete = true
				const u = event.response?.usage
				if (u) usage = { promptTokens: u.input_tokens, completionTokens: u.output_tokens, totalTokens: u.total_tokens, cacheReadTokens: u.input_tokens_details?.cached_tokens }
				break
			}
			case 'error':
			case 'response.failed': {
				const error = event.response?.error ?? event.error ?? event
				const status = /rate_limit/.test(error.code ?? '') ? 429 : /server_error|overloaded/.test(error.code ?? '') ? 500 : undefined
				throw new LLMRequestError(error.message ?? 'The response failed.', status)
			}
		}
	}
	if (!isComplete) throw new LLMRequestError('The connection was closed before the answer was complete (terminated).')

	for (const r of reasoningItems) if (r.beforeToolId === '') delete r.beforeToolId
	const stopReason = incompleteReason === 'max_output_tokens' ? 'length' : incompleteReason === 'content_filter' ? 'filter' : undefined
	return finishOrThrowIfEmpty({
		fullText: text, fullReasoning: reasoning, usage,
		anthropicReasoning: reasoningItems.length ? reasoningItems : null,
		...toolCallFields(tools.final({ cutOff: !!incompleteReason }).filter(t => finishedTools.has(t.id))),
	}, { ...info, stopReason })
}


// ---------------- the four services ----------------

type Connection = { url: string, headers: (conversationId: string) => Promise<Record<string, string>>, onUnauthorized?: () => Promise<void> }

const connectionOf = (params: SendChatParams_Internal, providerName: ResponsesProvider): Connection => {
	const apiKeyConnection = (baseURL: string, apiKey: string): Connection => ({
		url: `${baseURL}/responses`,
		headers: async () => ({ Authorization: `Bearer ${apiKey.trim()}`, 'Content-Type': 'application/json', Accept: 'text/event-stream' }),
	})
	if (providerName === 'openAI') return apiKeyConnection('https://api.openai.com/v1', params.settingsOfProvider.openAI.apiKey)
	if (providerName === 'xAI') return apiKeyConnection('https://api.x.ai/v1', params.settingsOfProvider.xAI.apiKey)
	if (providerName === 'xAISuperGrok') return {
		url: `${XAI_GROK_OAUTH_CONFIG.apiBaseUrl}/responses`,
		headers: async () => ({
			Authorization: `Bearer ${await getXAiGrokOAuthManager().getAccessToken()}`,
			'Content-Type': 'application/json',
			Accept: 'text/event-stream',
			'User-Agent': 'orbit-editor',
		}),
		onUnauthorized: async () => { await getXAiGrokOAuthManager().forceRefreshAccessToken() },
	}
	return {
		url: 'https://chatgpt.com/backend-api/codex/responses',
		headers: async conversationId => {
			const manager = getOpenAiCodexOAuthManager()
			return buildOpenAiCodexRequestHeaders({
				accessToken: await manager.getAccessToken(),
				accountId: manager.getAccountId?.(),
				originator: OPENAI_CODEX_OAUTH_CONFIG.originatorHeader,
				sessionId: conversationId,
				clientVersion: product.version,
			})
		},
		onUnauthorized: async () => { await getOpenAiCodexOAuthManager().forceRefreshAccessToken() },
	}
}

const signOut = (providerName: ResponsesProvider) => (providerName === 'xAISuperGrok' ? getXAiGrokOAuthManager() : getOpenAiCodexOAuthManager()).clearCredentials()

/** Parameters that a service or account turned out not to accept, by provider and model, for this session. */
const unsupportedParams = new Map<string, Set<'summary' | 'effort' | 'cache_key'>>()

export const sendResponsesChat = async (params: SendChatParams_Internal) => {
	const { modelName: userModelName, overridesOfModel, modelSelectionOptions, chatMode, mcpTools, toolPolicy, separateSystemMessage } = params
	const providerName = params.providerName as ResponsesProvider
	const { modelName, specialToolFormat, supportsVision } = getModelCapabilities(providerName, userModelName, overridesOfModel)
	const reasoningInfo = getSendableReasoningInfo('Chat', providerName, userModelName, modelSelectionOptions, overridesOfModel)
	const isReasoning = getIsReasoningEnabledState('Chat', providerName, userModelName, modelSelectionOptions, overridesOfModel)
	const messages = params.messages as OpenAILLMChatMessage[]

	const { input, instructions } = buildResponsesInput(messages, separateSystemMessage)
	const tools = specialToolFormat ? (availableTools(chatMode, mcpTools, toolPolicy) ?? []).map(t => ({ type: 'function', name: t.name, description: t.description, parameters: schemaOfToolInfo(t), strict: false })) : []
	const conversationId = conversationKey(messages)
	const key = `${providerName}/${modelName}`
	const unsupported = unsupportedParams.get(key) ?? new Set()
	unsupportedParams.set(key, unsupported)

	const body = () => JSON.stringify({
		model: modelName,
		...(instructions ? { instructions } : {}),
		input,
		...(tools.length ? { tools, tool_choice: 'auto', parallel_tool_calls: true } : {}),
		...(reasoningInfo?.type === 'effort_slider_value' && !unsupported.has('effort')
			? { reasoning: { effort: reasoningInfo.reasoningEffort, ...(providerName === 'xAI' || providerName === 'xAISuperGrok' || unsupported.has('summary') ? {} : { summary: 'auto' }) } } : {}),
		...(isReasoning ? { include: ['reasoning.encrypted_content'] } : {}),
		...(unsupported.has('cache_key') ? {} : { prompt_cache_key: conversationId }),
		stream: true,
		store: false,
	})

	const connection = connectionOf(params, providerName)
	const fetchProvider = guardedProviderFetch(providerName)
	const open = async (ctx: StreamContext): Promise<Response> => {
		let refreshed = false
		while (true) {
			const response = await fetchProvider(connection.url, { method: 'POST', headers: await connection.headers(conversationId), body: body(), signal: ctx.signal } as any) as unknown as Response
			if (response.ok) return response

			const error = await errorOfResponse(response)
			if (response.status === 401 && connection.onUnauthorized) {
				if (!refreshed) {
					refreshed = true
					try { await connection.onUnauthorized(); continue }
					catch (e) { await signOut(providerName); throw e }
				}
				await signOut(providerName)
				throw new LLMRequestError(`Your ${providerName === 'xAISuperGrok' ? 'SuperGrok' : 'ChatGPT'} sign-in has expired. Sign in again in Orbit's Settings.`, 401, {}, 'final')
			}
			if (/not included in your plan/i.test(error.message)) throw new LLMRequestError(providerName === 'xAISuperGrok'
				? 'Grok API access is not included in this xAI plan. Use an eligible SuperGrok or X Premium plan, or connect an xAI API key instead.'
				: 'OpenAI Codex usage is not enabled for this workspace or plan. Select a workspace with Codex access or upgrade your plan.', response.status, {}, 'final')
			if (response.status === 400) {
				const m = error.message.toLowerCase()
				const drop = m.includes('summar') ? 'summary' : m.includes('prompt_cache_key') ? 'cache_key' : /reasoning.?effort|reasoning\.effort/.test(m) ? 'effort' : undefined
				if (drop && !unsupported.has(drop)) { unsupported.add(drop); continue }
			}
			throw error
		}
	}

	if (!supportsVision && input.some(i => 'content' in i && i.content.some(c => c.type === 'input_image'))) {
		params.onError({ message: `${modelName} does not support image input. Remove the image or switch to a model that does.`, fullError: null })
		return
	}

	await runStream({
		...params,
		modelName,
		timeouts: timeoutsFor(providerName, isReasoning),
		run: async ctx => {
			const response = await open(ctx)
			ctx.touch()
			const events = (async function* () {
				for await (const data of readSSE(response, ctx)) {
					if (data === '[DONE]') return
					try { yield JSON.parse(data) } catch { /* a keep-alive or comment */ }
				}
			})()
			return readResponsesStream(events, ctx, { providerName, modelName, mcpToolNames: mcpTools?.map(t => t.name), isAfterTool: isLastMessageToolResult(messages), isChat: chatMode !== null })
		},
	})
}
