/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/
import type OpenAI from 'openai'
import type { AzureOpenAI } from 'openai'
import { getIsReasoningEnabledState, getModelCapabilities, getProviderCapabilities, reasoningPayload } from '../../common/modelCapabilities.js'
import { appendOpenAICompatibleStreamFrame, createOpenAICompatibleStreamAccumulator, textFromOpenAICompatibleContent } from '../../common/openAICompatibleStream.js'
import { availableTools, xmlToolsPrompt } from '../../common/prompt/prompts.js'
import type { AnthropicReasoning, LLMUsage, OnFinalMessage, OpenAILLMChatMessage } from '../../common/sendLLMMessageTypes.js'
import type { ProviderName } from '../../common/orbitSettingsTypes.js'
import { Adaptation, adaptationFor, adaptationsOf, adaptMessages } from './adaptations.js'
import { extractReasoningWrapper, extractXMLToolsWrapper } from './extractGrammar.js'
import { LLMRequestError, normalizeError } from './llmErrors.js'
import { newOpenAICompatibleSDK } from './openAIClient.js'
import type { SendChatParams_Internal } from './providerParams.js'
import { finishOrThrowIfEmpty, runStream, StreamContext, StreamInfo, timeoutsFor } from './runStream.js'
import { ToolCallCollector, toolCallFields } from './toolCallCollector.js'
import { schemaOfToolInfo } from './toolSchema.js'

export const openAITools = (params: Pick<SendChatParams_Internal, 'chatMode' | 'mcpTools' | 'toolPolicy'>): OpenAI.Chat.Completions.ChatCompletionTool[] =>
	(availableTools(params.chatMode, params.mcpTools, params.toolPolicy) ?? []).map(tool => ({
		type: 'function', function: { name: tool.name, description: tool.description, parameters: schemaOfToolInfo(tool) },
	}))

const usageOf = (u: any): LLMUsage => ({
	promptTokens: u.prompt_tokens,
	completionTokens: u.completion_tokens,
	totalTokens: u.total_tokens,
	cacheReadTokens: u.prompt_tokens_details?.cached_tokens ?? u.prompt_cache_hit_tokens, // the second name is DeepSeek's
})

/** Joins OpenRouter's streamed reasoning details, which come in pieces keyed by index and have to go back whole. */
const addReasoningDetails = (details: Record<string, any>[], pieces: Record<string, any>[]) => {
	for (const piece of pieces) {
		const last = details.find(d => d.index === piece.index && d.type === piece.type)
		if (!last || piece.index === undefined) { details.push({ ...piece }); continue }
		for (const [k, v] of Object.entries(piece)) {
			if ((k === 'text' || k === 'summary' || k === 'data') && typeof v === 'string') last[k] = (last[k] ?? '') + v
			else if (v !== null && v !== undefined) last[k] = v
		}
	}
}

/** Reads a chat-completions stream of any provider into the final message. */
export const readChatCompletionStream = async (chunks: AsyncIterable<any>, ctx: StreamContext, info: StreamInfo): Promise<Parameters<OnFinalMessage>[0]> => {
	const text = createOpenAICompatibleStreamAccumulator()
	const reasoning = createOpenAICompatibleStreamAccumulator()
	const tools = new ToolCallCollector(info.mcpToolNames)
	const reasoningDetails: Record<string, any>[] = []
	let usage: LLMUsage | undefined
	let finishReason: string | undefined

	for await (const chunk of chunks) {
		ctx.touch()
		if (chunk.error) throw new LLMRequestError(chunk.error.message ?? JSON.stringify(chunk.error), typeof chunk.error.code === 'number' ? chunk.error.code : undefined)
		if (chunk.usage) usage = usageOf(chunk.usage)
		const choice = chunk.choices?.[0]
		if (choice?.finish_reason) finishReason = choice.finish_reason
		const delta = choice?.delta ?? choice?.message // some gateways send a whole message even when asked to stream
		if (!delta) continue

		appendOpenAICompatibleStreamFrame(text, delta.content)
		if (Array.isArray(delta.content)) { // Mistral puts its reasoning in the content
			for (const part of delta.content) if (part?.type === 'thinking') appendOpenAICompatibleStreamFrame(reasoning, textFromOpenAICompatibleContent(part.thinking))
		}
		// the field has two names in the wild; servers that send both send the same text in each
		appendOpenAICompatibleStreamFrame(reasoning, delta.reasoning_content || (typeof delta.reasoning === 'string' ? delta.reasoning : ''))
		if (Array.isArray(delta.reasoning_details)) addReasoningDetails(reasoningDetails, delta.reasoning_details)
		for (const tool of delta.tool_calls ?? []) tools.addOpenAIDelta(tool)

		if (text.value || reasoning.value || tools.size) ctx.emit(() => ({ fullText: text.value, fullReasoning: reasoning.value, ...toolCallFields(tools.partial()) }))
	}

	const stopReason = finishReason === 'length' ? 'length' : finishReason === 'content_filter' ? 'filter' : undefined
	const saved: AnthropicReasoning[] | null = reasoningDetails.length ? [{ type: 'openrouter_reasoning', details: reasoningDetails }] : null
	return finishOrThrowIfEmpty(
		{ fullText: text.value, fullReasoning: reasoning.value, anthropicReasoning: saved, usage, ...toolCallFields(tools.final({ cutOff: stopReason === 'length' })) },
		{ ...info, stopReason },
	)
}

const wantsUsage = (providerName: ProviderName) => providerName !== 'awsBedrock' // a proxy of unknown age that hides which model rejects the option

/**
 * Sends a chat to a chat-completions endpoint. `open` makes the HTTP request; everything about the format is here, so
 * that all of these providers behave the same.
 */
export const sendChatCompletions = async (params: SendChatParams_Internal, { endpoint, open }: {
	endpoint?: string,
	open: (body: Record<string, unknown>, ctx: StreamContext) => Promise<AsyncIterable<any>>,
}) => {
	const { providerName, modelName: userModelName, modelSelectionOptions, overridesOfModel, chatMode, mcpTools, toolPolicy, separateSystemMessage } = params
	const { modelName, specialToolFormat, reasoningCapabilities, additionalOpenAIPayload } = getModelCapabilities(providerName, userModelName, overridesOfModel)
	const reasoningParams = reasoningPayload(providerName, userModelName, modelSelectionOptions, overridesOfModel)
	const tools = openAITools(params)
	const adaptations = adaptationsOf(`${providerName}|${endpoint ?? ''}|${modelName}`)

	let messages = params.messages as OpenAILLMChatMessage[]
	if (separateSystemMessage) { // instructions a caller added on top of the prompt, such as a sub-agent's own
		const first = messages[0]
		messages = first?.role === 'system' || first?.role === 'developer'
			? [{ ...first, content: `${first.content}\n\n${separateSystemMessage}` } as OpenAILLMChatMessage, ...messages.slice(1)]
			: [{ role: 'system', content: separateSystemMessage }, ...messages]
	}

	// Think tags are parsed out of the text wherever a model may write them, because the server may or may not do it.
	const { openSourceThinkTags = undefined } = reasoningCapabilities || {}
	const parsesThinkTags = !!openSourceThinkTags && !!getProviderCapabilities(providerName).providerReasoningIOSettings?.output?.needsManualParse

	let { onText, onFinalMessage } = params
	const wrap = (useXMLTools: boolean) => {
		({ onText, onFinalMessage } = params)
		if (useXMLTools) {
			const { newOnText, newOnFinalMessage } = extractXMLToolsWrapper(onText, onFinalMessage, chatMode, mcpTools, toolPolicy)
			onText = newOnText; onFinalMessage = newOnFinalMessage
		}
		if (parsesThinkTags || useXMLTools) { // a model may think about a tool before it calls it, so thinking is taken out first
			const { newOnText, newOnFinalMessage } = extractReasoningWrapper(onText, onFinalMessage, openSourceThinkTags ?? ['<think>', '</think>'])
			onText = newOnText; onFinalMessage = newOnFinalMessage
		}
	}

	const buildBody = (applied: ReadonlySet<Adaptation>): Record<string, unknown> => ({
		model: modelName,
		messages: adaptMessages(messages, applied, () => xmlToolsPrompt(chatMode, mcpTools, toolPolicy)),
		stream: true,
		...(wantsUsage(providerName) && !applied.has('no-stream-usage') ? { stream_options: { include_usage: true } } : {}),
		...(specialToolFormat && tools.length && !applied.has('xml-tools') ? { tools } : {}),
		...(applied.has('no-reasoning-params') ? {} : reasoningParams),
		// Claude caches nothing unless asked. OpenRouter then moves the cache point along as the conversation grows.
		...(providerName === 'openRouter' && modelName.includes('claude') ? { cache_control: { type: 'ephemeral' } } : {}),
		...additionalOpenAIPayload,
	})
	const isAfterTool = isLastMessageToolResult(messages)

	await runStream({
		...params,
		endpoint,
		modelName,
		timeouts: timeoutsFor(providerName, getIsReasoningEnabledState('Chat', providerName, userModelName, modelSelectionOptions, overridesOfModel)),
		onText: p => onText(p),
		onFinalMessage: p => onFinalMessage(p),
		run: async ctx => {
			let chunks: AsyncIterable<any>
			while (true) {
				try { chunks = await open(buildBody(adaptations), ctx); break }
				catch (e) {
					const error = normalizeError(e)
					const next = adaptationFor(error, adaptations, {
						hasTools: !!specialToolFormat && tools.length > 0,
						hasImages: messages.some(m => m.role === 'user' && typeof m.content !== 'string'),
						hasReasoningParams: Object.keys(reasoningParams).length > 0,
						hasReasoningReplay: messages.some(m => m.role === 'assistant' && (m.reasoning_content || m.reasoning || m.reasoning_details)),
						hasDeveloperRole: messages.some(m => m.role === 'developer'),
					})
					if (!next || ctx.signal.aborted) throw error
					console.warn(`[Orbit] ${providerName}/${modelName} rejected the request (${error.message.slice(0, 200)}). Sending it again with: ${next}`)
					adaptations.add(next)
				}
			}
			wrap(!specialToolFormat || adaptations.has('xml-tools'))
			ctx.touch()
			return readChatCompletionStream(chunks, ctx, { modelName, mcpToolNames: mcpTools?.map(t => t.name), isAfterTool, isChat: chatMode !== null })
		},
	})
}

export const isLastMessageToolResult = (messages: readonly { role: string, content?: unknown }[]): boolean => {
	const last = messages[messages.length - 1]
	return last?.role === 'tool' || (typeof last?.content === 'string' && /_result>\s*$/.test(last.content))
}

export const sendOpenAICompatibleChat = async (params: SendChatParams_Internal) => {
	const { providerName, settingsOfProvider } = params
	const client = await newOpenAICompatibleSDK({ providerName, settingsOfProvider })
	const endpoint = 'endpoint' in settingsOfProvider[providerName] ? settingsOfProvider[providerName].endpoint : undefined
	await sendChatCompletions(params, {
		endpoint,
		open: async (body, ctx) => {
			if (providerName === 'microsoftAzure') (client as AzureOpenAI).deploymentName = body.model as string // selects the model
			return client.chat.completions.create(body as unknown as OpenAI.Chat.Completions.ChatCompletionCreateParamsStreaming, { signal: ctx.signal })
		},
	})
}
