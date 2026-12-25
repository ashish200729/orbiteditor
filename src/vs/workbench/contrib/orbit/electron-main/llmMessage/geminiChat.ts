/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/
import { getIsReasoningEnabledState, getModelCapabilities, getSendableReasoningInfo } from '../../common/modelCapabilities.js'
import { availableTools, InternalToolInfo } from '../../common/prompt/prompts.js'
import type { AnthropicReasoning, GeminiLLMChatMessage, JsonToolSchema, LLMUsage, OnFinalMessage } from '../../common/sendLLMMessageTypes.js'
import { extractXMLToolsWrapper } from './extractGrammar.js'
import { errorOfResponse, LLMRequestError } from './llmErrors.js'
import { guardedProviderFetch } from './openAIClient.js'
import type { SendChatParams_Internal } from './providerParams.js'
import { finishOrThrowIfEmpty, readSSE, runStream, StreamContext, StreamInfo, timeoutsFor } from './runStream.js'
import { ToolCallCollector, toolCallFields } from './toolCallCollector.js'
import { schemaOfToolInfo } from './toolSchema.js'

export const GEMINI_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta'

/** Gemini's schema dialect: upper-case types, no keywords it does not know, and every array needs `items`. */
export const toGeminiSchema = (schema: JsonToolSchema): object => {
	const type = (Array.isArray(schema.type) ? schema.type.find((t: string) => t !== 'null') : schema.type) ?? (schema.properties ? 'object' : 'string')
	return {
		type: type.toUpperCase(),
		...(schema.description ? { description: schema.description } : {}),
		...(schema.enum?.length && type === 'string' ? { enum: schema.enum.map(String) } : {}),
		...(type === 'array' ? { items: toGeminiSchema(schema.items ?? { type: 'string' }) } : {}),
		...(schema.properties && Object.keys(schema.properties).length ? {
			properties: Object.fromEntries(Object.entries(schema.properties).map(([k, v]) => [k, toGeminiSchema(v)])),
			...(schema.required?.length ? { required: schema.required.filter(r => r in schema.properties!) } : {}),
		} : {}),
	}
}

const toGeminiTool = (t: InternalToolInfo) => {
	const schema = schemaOfToolInfo(t)
	return { name: t.name, description: t.description, ...(Object.keys(schema.properties ?? {}).length ? { parameters: toGeminiSchema(schema) } : {}) }
}

export const readGeminiStream = async (chunks: AsyncIterable<any>, ctx: StreamContext, info: StreamInfo): Promise<Parameters<OnFinalMessage>[0]> => {
	let text = '', reasoning = ''
	let usage: LLMUsage | undefined
	let finishReason: string | undefined, blockReason: string | undefined
	const tools = new ToolCallCollector(info.mcpToolNames)
	const signatures: Extract<AnthropicReasoning, { type: 'gemini_signature' }>[] = []

	for await (const chunk of chunks) {
		if (chunk.error) throw new LLMRequestError(chunk.error.message ?? 'The response failed.', chunk.error.code)
		const u = chunk.usageMetadata
		if (u) usage = { promptTokens: u.promptTokenCount, completionTokens: (u.candidatesTokenCount ?? 0) + (u.thoughtsTokenCount ?? 0), totalTokens: u.totalTokenCount, cacheReadTokens: u.cachedContentTokenCount }
		blockReason = chunk.promptFeedback?.blockReason ?? blockReason
		const candidate = chunk.candidates?.[0]
		finishReason = candidate?.finishReason ?? finishReason

		for (const part of candidate?.content?.parts ?? []) {
			let toolId: string | undefined
			if (part.functionCall) toolId = tools.start(tools.size, { id: part.functionCall.id, name: part.functionCall.name, args: JSON.stringify(part.functionCall.args ?? {}) }).id
			else if (part.thought) reasoning += part.text ?? ''
			else text += part.text ?? ''
			if (part.thoughtSignature && !part.thought) signatures.push({ type: 'gemini_signature', signature: part.thoughtSignature, ...(toolId ? { toolId } : {}) })
		}
		if (text || reasoning || tools.size) ctx.emit(() => ({ fullText: text, fullReasoning: reasoning, ...toolCallFields(tools.partial()) }))
	}

	// the model wrote a tool call that Gemini could not read; asking again usually works
	if (finishReason === 'MALFORMED_FUNCTION_CALL' && !text && !tools.size) throw new LLMRequestError(`${info.modelName} wrote an invalid tool call. Try again.`, undefined, {}, 'empty')
	const stopReason = finishReason === 'MAX_TOKENS' ? 'length'
		: blockReason || /SAFETY|RECITATION|BLOCKLIST|PROHIBITED_CONTENT|SPII/.test(finishReason ?? '') ? 'filter' : undefined
	return finishOrThrowIfEmpty({
		fullText: text, fullReasoning: reasoning, usage,
		anthropicReasoning: signatures.length ? signatures : null,
		...toolCallFields(tools.final()),
	}, { ...info, stopReason })
}

export const sendGeminiChat = async (params: SendChatParams_Internal) => {
	const { providerName, modelName: userModelName, settingsOfProvider, modelSelectionOptions, overridesOfModel, chatMode, mcpTools, toolPolicy, separateSystemMessage } = params
	const { modelName, specialToolFormat, reasoningCapabilities } = getModelCapabilities(providerName, userModelName, overridesOfModel)
	const reasoningInfo = getSendableReasoningInfo('Chat', providerName, userModelName, modelSelectionOptions, overridesOfModel)
	const isReasoning = getIsReasoningEnabledState('Chat', providerName, userModelName, modelSelectionOptions, overridesOfModel)
	const thinkingConfig = reasoningInfo?.type === 'effort_slider_value' ? { thinkingLevel: reasoningInfo.reasoningEffort, includeThoughts: true }
		: reasoningInfo?.type === 'budget_slider_value' ? { thinkingBudget: reasoningInfo.reasoningBudget, includeThoughts: true }
			: reasoningCapabilities && !isReasoning && !modelName.includes('pro') ? { thinkingBudget: 0 } // Pro cannot stop thinking
				: undefined

	const tools = specialToolFormat ? (availableTools(chatMode, mcpTools, toolPolicy) ?? []).map(toGeminiTool) : []
	const messages = params.messages as GeminiLLMChatMessage[]
	const lastMessage = messages[messages.length - 1]
	const isAfterTool = lastMessage?.role === 'user' && lastMessage.parts.some(p => 'functionResponse' in p)
	const body = JSON.stringify({
		...(separateSystemMessage ? { systemInstruction: { parts: [{ text: separateSystemMessage }] } } : {}),
		contents: messages,
		...(tools.length ? { tools: [{ functionDeclarations: tools }] } : {}),
		...(thinkingConfig ? { generationConfig: { thinkingConfig } } : {}),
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
		// Called directly and not through Google's SDK: the version Orbit ships drops the thought signatures that Gemini 3 requires.
		run: async ctx => {
			wrapped = wrap()
			const response = await guardedProviderFetch(providerName)(`${GEMINI_BASE_URL}/models/${encodeURIComponent(modelName)}:streamGenerateContent?alt=sse`, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json', 'x-goog-api-key': settingsOfProvider.gemini.apiKey.trim() },
				body,
				signal: ctx.signal,
			} as any) as unknown as Response
			if (!response.ok) {
				const error = await errorOfResponse(response)
				throw /api key not valid|api_key_invalid/i.test(error.message) ? new LLMRequestError(error.message, 401) : error // Gemini answers 400
			}
			ctx.touch()
			const chunks = (async function* () { for await (const data of readSSE(response, ctx)) yield JSON.parse(data) })()
			return readGeminiStream(chunks, ctx, { modelName, mcpToolNames: mcpTools?.map(t => t.name), isAfterTool, isChat: chatMode !== null })
		},
	})
}
