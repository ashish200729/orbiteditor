/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/
/* eslint-disable */
import Anthropic from '@anthropic-ai/sdk';
/* eslint-enable */
import { getIsReasoningEnabledState, getModelCapabilities, getReservedOutputTokenSpace, reasoningPayload } from '../../common/modelCapabilities.js'
import { availableTools } from '../../common/prompt/prompts.js'
import { TEXT_BLOCK_SEPARATOR } from '../../common/convertToLLMMessages.js'
import type { AnthropicLLMChatMessage, AnthropicReasoning, AnthropicThinkingBlock, LLMUsage, OnFinalMessage } from '../../common/sendLLMMessageTypes.js'
import { extractXMLToolsWrapper } from './extractGrammar.js'
import { LLMRequestError, normalizeError } from './llmErrors.js'
import { guardedProviderFetch } from './openAIClient.js'
import type { SendChatParams_Internal } from './providerParams.js'
import { finishOrThrowIfEmpty, runStream, StreamContext, StreamInfo, timeoutsFor } from './runStream.js'
import { ToolCallCollector, toolCallFields } from './toolCallCollector.js'
import { schemaOfToolInfo } from './toolSchema.js'

// Tool inputs that hold whole files are streamed as they are written instead of in one burst at the end.
const EAGER_TOOLS = new Set(['Write', 'StrReplace', 'create_plan'])

const ephemeral = { type: 'ephemeral' as const }

/**
 * Claude caches the request up to each of at most four markers: after the tools, after the system prompt, and after
 * the last two user turns. The second-to-last one is where the previous request ended, so it is found in the cache.
 */
const withCacheMarkers = (messages: AnthropicLLMChatMessage[]): object[] => {
	const userIdxs = messages.flatMap((m, i) => m.role === 'user' ? [i] : []).slice(-2)
	return messages.map((m, i) => {
		if (!userIdxs.includes(i)) return m
		const blocks = typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : m.content
		return { ...m, content: blocks.map((b, j) => j === blocks.length - 1 ? { ...b, cache_control: ephemeral } : b) }
	})
}

export const readAnthropicStream = async (events: AsyncIterable<any>, ctx: StreamContext, info: StreamInfo): Promise<Parameters<OnFinalMessage>[0]> => {
	let text = '', reasoning = ''
	let stopReason: string | undefined, refusalDetail: string | undefined
	let isComplete = false
	const usage: Record<string, number> = {}
	const tools = new ToolCallCollector(info.mcpToolNames)
	const thinking: AnthropicThinkingBlock[] = []
	const order: Extract<AnthropicReasoning, { type: 'anthropic_order' }>['order'] = []

	for await (const e of events) {
		ctx.touch()
		if (e.type === 'message_start') Object.assign(usage, e.message?.usage)
		else if (e.type === 'content_block_start') {
			const b = e.content_block
			if (b.type === 'text') {
				if (text) text += TEXT_BLOCK_SEPARATOR
				text += b.text ?? ''
				order.push({ text: (b.text ?? '').length })
			}
			else if (b.type === 'thinking') {
				if (reasoning && b.thinking) reasoning += '\n\n'
				reasoning += b.thinking ?? ''
				order.push({ thinking: thinking.push({ type: 'thinking', thinking: b.thinking ?? '', signature: b.signature ?? '' }) - 1 })
			}
			else if (b.type === 'redacted_thinking') order.push({ thinking: thinking.push({ type: 'redacted_thinking', data: b.data }) - 1 })
			else if (b.type === 'tool_use') {
				tools.start(e.index, { id: b.id, name: b.name })
				order.push({ tool: b.id })
			}
		}
		else if (e.type === 'content_block_delta') {
			const d = e.delta, block = order[order.length - 1]
			if (d.type === 'text_delta') {
				text += d.text
				if (block && 'text' in block) block.text += d.text.length
			}
			else if (d.type === 'thinking_delta' || d.type === 'signature_delta') {
				const t = block && 'thinking' in block ? thinking[block.thinking] : undefined
				if (t?.type !== 'thinking') continue
				if (d.type === 'signature_delta') { t.signature += d.signature; continue }
				if (reasoning && !t.thinking && d.thinking) reasoning += '\n\n' // a new thinking block
				t.thinking += d.thinking
				reasoning += d.thinking
			}
			else if (d.type === 'input_json_delta') {
				const call = tools.get(e.index)
				if (call) call.args += d.partial_json ?? ''
			}
		}
		else if (e.type === 'message_delta') {
			stopReason = e.delta?.stop_reason ?? stopReason
			refusalDetail = e.delta?.stop_details?.explanation ?? refusalDetail
			Object.assign(usage, Object.fromEntries(Object.entries(e.usage ?? {}).filter(([, v]) => typeof v === 'number')))
		}
		else if (e.type === 'message_stop') isComplete = true
		else if (e.type === 'error') throw new LLMRequestError(e.error?.message ?? 'The response failed.', e.error?.type === 'overloaded_error' ? 529 : undefined)

		if (text || reasoning || tools.size) ctx.emit(() => ({ fullText: text, fullReasoning: reasoning, ...toolCallFields(tools.partial()) }))
	}
	if (!isComplete) throw new LLMRequestError('The connection was closed before the answer was complete (terminated).')

	if (stopReason === 'refusal' || stopReason === 'schema_enforcement_failed') throw new LLMRequestError(
		`${info.modelName} stopped: ${stopReason === 'refusal' ? 'its safety filter declined this request' : 'its tool call did not match the schema'}.${refusalDetail ? ` ${refusalDetail}` : ''} Rephrase the request, or pick another model.`, undefined, {}, 'final')

	// input_tokens leaves out the cached part, but all of it fills the context window
	const cached = (usage.cache_read_input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0)
	const promptTokens = usage.input_tokens === undefined ? undefined : usage.input_tokens + cached
	const llmUsage: LLMUsage | undefined = promptTokens === undefined ? undefined : {
		promptTokens,
		completionTokens: usage.output_tokens,
		totalTokens: promptTokens + (usage.output_tokens ?? 0),
		cacheReadTokens: usage.cache_read_input_tokens,
		cacheWriteTokens: usage.cache_creation_input_tokens,
	}
	return finishOrThrowIfEmpty({
		fullText: text, fullReasoning: reasoning, usage: llmUsage,
		anthropicReasoning: thinking.length ? [...thinking, { type: 'anthropic_order', order }] : null,
		...toolCallFields(tools.final({ cutOff: stopReason === 'max_tokens' })),
	}, { ...info, stopReason: stopReason === 'max_tokens' ? 'length' : undefined })
}

export const sendAnthropicChat = async (params: SendChatParams_Internal) => {
	const { providerName, modelName: userModelName, settingsOfProvider, modelSelectionOptions, overridesOfModel, chatMode, mcpTools, toolPolicy, separateSystemMessage } = params
	const { modelName, specialToolFormat } = getModelCapabilities(providerName, userModelName, overridesOfModel)
	const isReasoning = getIsReasoningEnabledState('Chat', providerName, userModelName, modelSelectionOptions, overridesOfModel)
	const maxTokens = getReservedOutputTokenSpace(providerName, userModelName, { isReasoningEnabled: isReasoning, overridesOfModel }) ?? 32_000

	const tools: object[] = (specialToolFormat && availableTools(chatMode, mcpTools, toolPolicy) || []).map((t, i, all) => ({
		name: t.name,
		description: t.description,
		input_schema: schemaOfToolInfo(t),
		...(EAGER_TOOLS.has(t.name) && !t.mcpServerName ? { eager_input_streaming: true } : {}),
		...(i === all.length - 1 ? { cache_control: ephemeral } : {}),
	}))

	const { thinking, ...otherReasoning } = reasoningPayload(providerName, userModelName, modelSelectionOptions, overridesOfModel)
	const isAdaptive = thinking?.type === 'adaptive'
	const messages = params.messages as AnthropicLLMChatMessage[]
	const last = messages[messages.length - 1]
	const isAfterTool = last?.role === 'user' && typeof last.content !== 'string' && last.content.some(c => c.type === 'tool_result')

	const body = (bindThinking: boolean) => ({
		model: modelName,
		max_tokens: maxTokens,
		...(separateSystemMessage ? { system: [{ type: 'text', text: separateSystemMessage, cache_control: ephemeral }] } : {}),
		messages: withCacheMarkers(messages),
		...(tools.length ? { tools, tool_choice: { type: 'auto' } } : {}),
		// Claude ties each thinking block to the exact conversation before it. If something earlier did change, such as
		// after a compaction or a switch of mode, let it forget that thinking instead of failing the request.
		...(thinking ? { thinking: isAdaptive && bindThinking ? { ...thinking, block_binding: { prefix_mismatch_behavior: 'drop_block' } } : thinking } : {}),
		...otherReasoning,
		stream: true,
	})

	const client = new Anthropic({
		apiKey: settingsOfProvider.anthropic.apiKey.trim(),
		dangerouslyAllowBrowser: true,
		maxRetries: 0, // runStream retries
		fetch: guardedProviderFetch(providerName) as any,
	})

	const { onText, onFinalMessage } = params
	const wrap = () => specialToolFormat ? { newOnText: onText, newOnFinalMessage: onFinalMessage } : extractXMLToolsWrapper(onText, onFinalMessage, chatMode, mcpTools, toolPolicy)
	let wrapped = wrap()

	await runStream({
		...params,
		modelName,
		timeouts: timeoutsFor(providerName, isReasoning),
		onText: p => wrapped.newOnText(p),
		onFinalMessage: p => wrapped.newOnFinalMessage(p),
		run: async ctx => {
			wrapped = wrap()
			const send = (bindThinking: boolean) => client.messages.create(body(bindThinking) as any, {
				signal: ctx.signal,
				...(isAdaptive && bindThinking ? { headers: { 'anthropic-beta': 'thinking-binding-controls-2026-08-01' } } : {}),
			}) as unknown as Promise<AsyncIterable<any>>
			let events: AsyncIterable<any>
			try { events = await send(true) }
			catch (e) {
				if (!isAdaptive || !/block_binding|thinking-binding/.test(normalizeError(e).message)) throw e
				events = await send(false)
			}
			ctx.touch()
			return readAnthropicStream(events, ctx, { modelName, mcpToolNames: mcpTools?.map(t => t.name), isAfterTool, isChat: chatMode !== null })
		},
	})
}
