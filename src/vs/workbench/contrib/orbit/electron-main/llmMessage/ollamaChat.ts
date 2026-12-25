/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/
import { getIsReasoningEnabledState, getModelCapabilities, getSendableReasoningInfo } from '../../common/modelCapabilities.js'
import { getDetectedModel, setDetectedModels } from '../../common/detectedModelInfo.js'
import type { DetectedModelInfo, OpenAILLMChatMessage } from '../../common/sendLLMMessageTypes.js'
import { errorOfResponse } from './llmErrors.js'
import { sendChatCompletions } from './chatCompletions.js'
import { assertProviderEndpoint, guardedProviderFetch } from './openAIClient.js'
import type { SendChatParams_Internal } from './providerParams.js'
import { readLines } from './runStream.js'
import { listOllamaModels } from './detectModels.js'

/**
 * Ollama's own chat API. Its OpenAI-compatible endpoint has no way to set the context length, so a long prompt is cut
 * to the server's default (4096 tokens on most machines) without an error. The native one takes `num_ctx`.
 */

const toOllamaMessages = (messages: OpenAILLMChatMessage[]): object[] => {
	const nameOfId = new Map<string, string>()
	return messages.map(m => {
		if (m.role === 'tool') return { role: 'tool', content: m.content, tool_name: nameOfId.get(m.tool_call_id) }
		if (m.role === 'assistant') {
			for (const t of m.tool_calls ?? []) nameOfId.set(t.id, t.function.name)
			return {
				role: 'assistant',
				content: typeof m.content === 'string' ? m.content : '',
				...(m.reasoning ? { thinking: m.reasoning } : {}),
				...(m.tool_calls?.length ? { tool_calls: m.tool_calls.map(t => ({ function: { name: t.function.name, arguments: JSON.parse(t.function.arguments || '{}') } })) } : {}),
			}
		}
		if (typeof m.content === 'string') return { role: m.role === 'developer' ? 'system' : m.role, content: m.content }
		return {
			role: 'user',
			content: m.content.flatMap(p => p.type === 'text' ? [p.text] : []).join('\n\n'),
			images: m.content.flatMap(p => p.type === 'image_url' ? [p.image_url.url.replace(/^data:[^,]*,/, '')] : []),
		}
	})
}

/** Presents a line of Ollama's stream as a chat-completions chunk, so both go through the same reader. */
const toChatCompletionChunk = (line: any) => ({
	error: line.error ? { message: line.error } : undefined,
	choices: [{
		delta: {
			content: line.message?.content,
			reasoning: line.message?.thinking,
			// each entry is a whole call, and calls in later lines are further calls
			tool_calls: line.message?.tool_calls?.map((t: any) => ({ function: { name: t.function?.name, arguments: t.function?.arguments ?? {} } })),
		},
		finish_reason: line.done_reason,
	}],
	usage: line.done && line.prompt_eval_count !== undefined
		? { prompt_tokens: line.prompt_eval_count, completion_tokens: line.eval_count, total_tokens: line.prompt_eval_count + (line.eval_count ?? 0) } : undefined,
})

/** Makes sure the context length is known in this process before the first request, not only after the settings page has polled. */
export const ensureOllamaModelDetected = async (endpoint: string, modelName: string): Promise<DetectedModelInfo | undefined> => {
	const known = getDetectedModel('ollama', modelName)
	if (known) return known
	try { setDetectedModels('ollama', (await listOllamaModels(endpoint)).detected) } catch { /* the chat request reports the real problem */ }
	return getDetectedModel('ollama', modelName)
}

export const sendOllamaChat = async (params: SendChatParams_Internal) => {
	const { providerName, modelName: userModelName, settingsOfProvider, modelSelectionOptions, overridesOfModel } = params
	if (!settingsOfProvider.ollama.endpoint) throw new Error(`The Ollama endpoint is empty. Set it in Orbit's Settings.`)
	const endpoint = assertProviderEndpoint(settingsOfProvider.ollama.endpoint, providerName).replace(/\/+$/, '')
	const detected = await ensureOllamaModelDetected(endpoint, userModelName)
	const { contextWindow, reasoningCapabilities } = getModelCapabilities(providerName, userModelName, overridesOfModel)

	// `think` is an error for a model that cannot think, so it is only sent when the server says that it can.
	const isReasoning = getIsReasoningEnabledState('Chat', providerName, userModelName, modelSelectionOptions, overridesOfModel)
	const reasoningInfo = getSendableReasoningInfo('Chat', providerName, userModelName, modelSelectionOptions, overridesOfModel)
	const think = !detected?.supportsReasoning || !reasoningCapabilities ? undefined
		: reasoningInfo?.type === 'effort_slider_value' ? reasoningInfo.reasoningEffort : isReasoning

	await sendChatCompletions(params, {
		endpoint,
		open: async (body, ctx) => {
			const response = await guardedProviderFetch(providerName)(`${endpoint}/api/chat`, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					model: body.model,
					messages: toOllamaMessages(body.messages as OpenAILLMChatMessage[]),
					...(body.tools ? { tools: body.tools } : {}),
					...(think === undefined ? {} : { think }),
					stream: true,
					keep_alive: '30m', // loading the model again and rereading the prompt takes far longer than a pause between two messages
					options: { num_ctx: contextWindow },
				}),
				signal: ctx.signal,
			} as any) as unknown as Response
			if (!response.ok) throw await errorOfResponse(response)
			return (async function* () {
				let calls = 0
				for await (const line of readLines(response, ctx)) {
					if (!line.trim()) continue
					const chunk = toChatCompletionChunk(JSON.parse(line))
					for (const t of chunk.choices[0].delta.tool_calls ?? []) t.index = calls++
					yield chunk
				}
			})()
		},
	})
}
