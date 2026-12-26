/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import { transportOfProvider, VoidStaticModelInfo } from './modelCapabilities.js'
import type { ProviderName } from './orbitSettingsTypes.js'
import { reParsedToolXMLString } from './prompt/prompts.js'
import type { AnthropicLLMChatMessage, AnthropicReasoning, AnthropicThinkingBlock, GeminiLLMChatMessage, LLMChatMessage, OpenAILLMChatMessage, OpenAIReasoningItem, RawToolParamsObj } from './sendLLMMessageTypes.js'
import type { ToolName } from './toolsServiceTypes.js'
import { TOKENS_PER_IMAGE } from './tokenEstimate.js'

/**
 * Turns a chat thread into the messages of one request. Everything here is pure, and must stay
 * deterministic: as a conversation grows, the messages already sent have to come out byte for byte the same.
 * Prompt caches match on that prefix, and Claude rejects replayed thinking if it changed.
 */

export const EMPTY_MESSAGE = '(empty message)'

export type SimpleLLMMessage = {
	role: 'tool';
	content: string;
	id: string;
	name: ToolName;
	rawParams: RawToolParamsObj;
} | {
	role: 'user';
	content: string;
	images?: string[]; // data URIs or URLs
} | {
	role: 'assistant';
	content: string;
	reasoning?: string;
	anthropicReasoning: AnthropicReasoning[] | null;
}

type ToolMessage = Extract<SimpleLLMMessage, { role: 'tool' }>
type AssistantMessage = Extract<SimpleLLMMessage, { role: 'assistant' }>
type UserMessage = Extract<SimpleLLMMessage, { role: 'user' }>


// ---------------- fit into the context window ----------------

const argsLength = (m: ToolMessage) => JSON.stringify(m.rawParams ?? {}).length

/** Characters a message adds to the request, with images converted at the token estimate. */
export const sendLengthOfMessage = (m: SimpleLLMMessage, charsPerToken: number): number =>
	m.role === 'tool' ? m.content.length + argsLength(m) + m.name.length
		: m.role === 'user' ? m.content.length + (m.images?.length ?? 0) * TOKENS_PER_IMAGE * charsPerToken
			: m.content.length + reasoningLength(m)

const reasoningLength = (m: AssistantMessage): number => (m.anthropicReasoning ?? []).reduce((n, r) =>
	n + (r.type === 'thinking' ? String(r.thinking ?? '').length
		: r.type === 'openai_reasoning' ? r.encrypted_content.length
			: r.type === 'openrouter_reasoning' ? JSON.stringify(r.details).length : 0), 0)

const KEEP = 400
const RECENT_MESSAGES = 6

const truncateMiddle = (s: string, max: number): string => {
	if (s.length <= max) return s
	const note = `\n\n[... ${(s.length - max).toLocaleString('en-US')} characters omitted to fit the context window ...]\n\n`
	const room = Math.max(0, max - note.length)
	return s.slice(0, Math.ceil(room * .6)) + note + s.slice(s.length - Math.floor(room * .4))
}

/**
 * Shrinks a conversation to `budget` characters. Old tool results go first, then large old tool arguments, then
 * old text, always oldest first, and the message says what was removed so the model can fetch it again. Each step
 * frees a full tenth of the budget at once, so the next few requests keep the same prefix instead of each one
 * trimming a little more and missing the prompt cache.
 */
export const fitMessagesToBudget = (messages: SimpleLLMMessage[], budget: number, charsPerToken: number): SimpleLLMMessage[] => {
	const sizes = messages.map(m => sendLengthOfMessage(m, charsPerToken))
	let total = sizes.reduce((a, b) => a + b, 0)
	if (total <= budget) return messages

	const out = messages.slice()
	const step = Math.max(1, Math.floor(budget / 10))
	const target = total - Math.ceil((total - budget) / step) * step
	const replace = (i: number, m: SimpleLLMMessage) => {
		const size = sendLengthOfMessage(m, charsPerToken)
		if (size >= sizes[i]) return
		total += size - sizes[i]
		sizes[i] = size
		out[i] = m
	}

	const firstUserIdx = messages.findIndex(m => m.role === 'user')
	const end = Math.max(0, messages.length - RECENT_MESSAGES)
	const passes: ((m: SimpleLLMMessage) => SimpleLLMMessage)[] = [
		m => m.role === 'tool' && m.content.length > KEEP
			? { ...m, content: `[This earlier ${m.name} result (${m.content.length.toLocaleString('en-US')} characters) was removed to save context. Run the tool again if you still need it.]` } : m,
		m => m.role === 'tool' && argsLength(m) > KEEP
			? { ...m, rawParams: Object.fromEntries(Object.entries(m.rawParams).map(([k, v]) => [k, typeof v === 'string' ? truncateMiddle(v, KEEP) : v])) as RawToolParamsObj } : m,
		m => m.role === 'user' && m.images?.length ? { ...m, images: undefined, content: `${m.content}\n[${m.images.length} image(s) removed to save context]` } : m,
		m => m.role !== 'tool' && m.content.length > KEEP ? { ...m, content: truncateMiddle(m.content, KEEP) } : m,
	]
	for (const pass of passes) {
		for (let i = 0; i < end && total > target; i += 1) {
			if (i !== firstUserIdx) replace(i, pass(out[i]))
		}
	}

	// Only recent messages are left. Cut the middle out of the largest ones until the request fits.
	for (let guard = 0; total > budget && guard < messages.length * 2; guard += 1) {
		const i = sizes.indexOf(Math.max(...sizes))
		const m = out[i]
		const keep = Math.max(KEEP, m.content.length - (total - budget) - 100)
		if (m.content.length <= KEEP) {
			if (m.role !== 'tool') break
			replace(i, passes[1](m))
			if (argsLength(m) <= KEEP || out[i] === m) break
			continue
		}
		replace(i, { ...m, content: truncateMiddle(m.content, keep) } as SimpleLLMMessage)
		if (out[i] === m) break
	}
	return out
}


// ---------------- shared pieces ----------------

type AnthropicImageMimeType = 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp'
const parseDataURI = (dataUri: string): { mimeType: AnthropicImageMimeType; data: string } | null => {
	const match = dataUri.match(/^data:([^;,]+)[^,]*;base64,(.+)$/s)
	if (!match) return null
	const mime = match[1].toLowerCase()
	const mimeType = mime === 'image/png' || mime === 'image/gif' || mime === 'image/webp' ? mime : 'image/jpeg'
	return { mimeType, data: match[2] }
}

export const omittedImagesNote = (n: number) => `[${n} image${n === 1 ? '' : 's'} omitted: this model does not support image input]`

/** One assistant turn and the results of the tools it called. A thread that lost its assistant message yields `assistant: undefined`. */
type Turn = { user: UserMessage } | { assistant: AssistantMessage | undefined, tools: ToolMessage[] }

const turnsOf = (messages: SimpleLLMMessage[]): Turn[] => {
	const turns: Turn[] = []
	for (let i = 0; i < messages.length;) {
		const m = messages[i]
		if (m.role === 'user') { turns.push({ user: m }); i += 1; continue }
		const assistant = m.role === 'assistant' ? m : undefined
		if (assistant) i += 1

		// A tool can appear twice (a placeholder, then its result). Servers reject duplicate ids, so the last one wins.
		const byId = new Map<string, ToolMessage>()
		for (; i < messages.length; i += 1) {
			const t = messages[i]
			if (t.role !== 'tool') break
			if (t.id === 'dummy') continue
			const id = t.id?.trim() || `call_orbit_replay_${turns.length}_${byId.size}`
			byId.set(id, { ...t, id })
		}
		const tools = [...byId.values()]
		if (assistant || tools.length > 0) turns.push({ assistant, tools })
	}
	return turns
}

/** Tool results whose call was lost. Every API rejects a result without its call, so they are replayed as plain context. */
const orphanedToolResults = (tools: ToolMessage[]) => tools.map(t => `<orphaned_tool_result name="${t.name || 'tool'}">\n${t.content}\n</orphaned_tool_result>`).join('\n\n')


// ---------------- OpenAI ----------------

const openAIUserContent = (m: UserMessage): string | ({ type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } })[] =>
	!m.images?.length ? m.content || EMPTY_MESSAGE
		: [...(m.content ? [{ type: 'text' as const, text: m.content }] : []), ...m.images.map(url => ({ type: 'image_url' as const, image_url: { url } }))]

/**
 * What a chat-completions server wants back of its own reasoning. DeepSeek fails a tool loop without it, Groq,
 * Mistral and Azure fail with a field they do not know, and the rest use it to keep their train of thought.
 */
const reasoningToReplay = (m: AssistantMessage, providerName: ProviderName): Partial<Extract<OpenAILLMChatMessage, { role: 'assistant' }>> => {
	if (transportOfProvider(providerName) === 'responses') {
		const items = (m.anthropicReasoning ?? []).filter((r): r is OpenAIReasoningItem => r.type === 'openai_reasoning' && r.providerName === providerName)
		return items.length ? { responsesReasoning: items } : {}
	}
	if (providerName === 'openRouter') {
		const saved = (m.anthropicReasoning ?? []).find(r => r.type === 'openrouter_reasoning')
		if (saved?.type === 'openrouter_reasoning') return { reasoning_details: saved.details }
		return m.reasoning ? { reasoning: m.reasoning } : {}
	}
	if (!m.reasoning) return {}
	switch (providerName) {
		case 'groq': case 'ollama': return { reasoning: m.reasoning }
		case 'vLLM': return { reasoning: m.reasoning, reasoning_content: m.reasoning } // the field was renamed in 0.23
		case 'deepseek': case 'openAICompatible': case 'liteLLM': case 'clinePass': return { reasoning_content: m.reasoning }
		default: return {}
	}
}

const toOpenAIMessages = (messages: SimpleLLMMessage[], providerName: ProviderName): OpenAILLMChatMessage[] =>
	turnsOf(messages).flatMap((turn): OpenAILLMChatMessage[] => {
		if ('user' in turn) return [{ role: 'user', content: openAIUserContent(turn.user) } as OpenAILLMChatMessage]
		const { assistant, tools } = turn
		if (!assistant) return [{ role: 'user', content: orphanedToolResults(tools) }]
		return [
			{
				role: 'assistant',
				content: assistant.content || (tools.length ? '' : EMPTY_MESSAGE),
				...reasoningToReplay(assistant, providerName),
				...(tools.length ? { tool_calls: tools.map(t => ({ type: 'function' as const, id: t.id, function: { name: t.name, arguments: JSON.stringify(t.rawParams) } })) } : {}),
			},
			...tools.map(t => ({ role: 'tool' as const, tool_call_id: t.id, content: t.content })),
		]
	})


// ---------------- Anthropic ----------------

type AnthropicUserPart = Exclude<Extract<AnthropicLLMChatMessage, { role: 'user' }>['content'], string>[number]
type AnthropicAssistantPart = Exclude<Extract<AnthropicLLMChatMessage, { role: 'assistant' }>['content'], string>[number]

const anthropicUserParts = (m: UserMessage): AnthropicUserPart[] => {
	const parts: AnthropicUserPart[] = m.content ? [{ type: 'text', text: m.content }] : []
	for (const image of m.images ?? []) {
		const parsed = parseDataURI(image)
		parts.push(parsed
			? { type: 'image', source: { type: 'base64', media_type: parsed.mimeType, data: parsed.data } }
			: { type: 'text', text: '[image omitted: remote image URLs are not supported for this provider]' })
	}
	return parts.length ? parts : [{ type: 'text', text: EMPTY_MESSAGE }]
}

const isThinkingBlock = (r: AnthropicReasoning): r is AnthropicThinkingBlock => r.type === 'thinking' || r.type === 'redacted_thinking'

/** Puts the blocks of an assistant turn back in the order Claude wrote them: thinking can sit between text and tool calls. */
const anthropicAssistantParts = (m: AssistantMessage, tools: ToolMessage[]): AnthropicAssistantPart[] => {
	const thinking = (m.anthropicReasoning ?? []).filter(isThinkingBlock)
	const toolParts = tools.map(t => ({ type: 'tool_use' as const, id: t.id, name: t.name, input: t.rawParams }))
	const inDefaultOrder = [...thinking, ...(m.content.trim() ? [{ type: 'text' as const, text: m.content }] : []), ...toolParts]

	const saved = (m.anthropicReasoning ?? []).find(r => r.type === 'anthropic_order')
	if (saved?.type !== 'anthropic_order') return inDefaultOrder

	const parts: AnthropicAssistantPart[] = []
	let textPos = 0
	for (const ref of saved.order) {
		if ('thinking' in ref) {
			if (!thinking[ref.thinking]) return inDefaultOrder
			parts.push(thinking[ref.thinking])
		}
		else if ('text' in ref) {
			const text = m.content.slice(textPos, textPos + ref.text)
			textPos += ref.text + TEXT_BLOCK_SEPARATOR.length
			if (text.trim()) parts.push({ type: 'text', text })
		}
		else {
			const tool = toolParts.find(t => t.id === ref.tool)
			if (!tool) return inDefaultOrder
			parts.push(tool)
		}
	}
	const textIsUnchanged = textPos === 0 ? !m.content.trim() : textPos - TEXT_BLOCK_SEPARATOR.length === m.content.length
	const hasEveryTool = parts.filter(p => p.type === 'tool_use').length === toolParts.length
	return textIsUnchanged && hasEveryTool ? parts : inDefaultOrder
}
/** Joins the text blocks of one Anthropic response into the message that the user sees. */
export const TEXT_BLOCK_SEPARATOR = '\n\n'

const toAnthropicMessages = (messages: SimpleLLMMessage[], replayThinking: boolean): AnthropicLLMChatMessage[] =>
	turnsOf(messages).flatMap((turn): AnthropicLLMChatMessage[] => {
		if ('user' in turn) return [{ role: 'user', content: turn.user.images?.length ? anthropicUserParts(turn.user) : turn.user.content || EMPTY_MESSAGE }]
		const { assistant, tools } = turn
		if (!assistant) return [{ role: 'user', content: orphanedToolResults(tools) }]
		const parts = anthropicAssistantParts(replayThinking ? assistant : { ...assistant, anthropicReasoning: null }, tools)
		const message: AnthropicLLMChatMessage = { role: 'assistant', content: parts.length ? parts : EMPTY_MESSAGE }
		return tools.length === 0 ? [message]
			: [message, { role: 'user', content: tools.map(t => ({ type: 'tool_result' as const, tool_use_id: t.id, content: t.content })) }]
	})


// ---------------- Gemini ----------------

// Gemini 3 rejects a function call without the signature it was issued with. Calls made by another model never had one,
// and this documented value stands in for it. https://ai.google.dev/gemini-api/docs/generate-content/thought-signatures
const GEMINI_FOREIGN_CALL_SIGNATURE = 'context_engineering_is_the_way_to_go'

const toGeminiMessages = (messages: SimpleLLMMessage[], needsSignatures: boolean): GeminiLLMChatMessage[] =>
	turnsOf(messages).flatMap((turn): GeminiLLMChatMessage[] => {
		if ('user' in turn) return [{
			role: 'user', parts: anthropicUserParts(turn.user).map(p => p.type === 'image' ? { inlineData: { mimeType: p.source.media_type, data: p.source.data } }
				: { text: p.type === 'text' ? p.text : '' })
		}]
		const { assistant, tools } = turn
		if (!assistant) return [{ role: 'user', parts: [{ text: orphanedToolResults(tools) }] }]

		const signatures = (assistant.anthropicReasoning ?? []).flatMap(r => r.type === 'gemini_signature' ? [r] : [])
		const textSignature = signatures.find(s => !s.toolId)?.signature
		const anyToolSigned = tools.some(t => signatures.some(s => s.toolId === t.id))
		const parts: Extract<GeminiLLMChatMessage, { role: 'model' }>['parts'] = []
		if (assistant.content || !tools.length) parts.push({ text: assistant.content || EMPTY_MESSAGE, ...(textSignature ? { thoughtSignature: textSignature } : {}) })
		tools.forEach((t, i) => {
			const thoughtSignature = signatures.find(s => s.toolId === t.id)?.signature
				?? (needsSignatures && i === 0 && !anyToolSigned ? GEMINI_FOREIGN_CALL_SIGNATURE : undefined)
			parts.push({ functionCall: { id: t.id, name: t.name, args: t.rawParams as Record<string, unknown> }, ...(thoughtSignature ? { thoughtSignature } : {}) })
		})
		return [
			{ role: 'model', parts },
			...(tools.length ? [{ role: 'user' as const, parts: tools.map(t => ({ functionResponse: { id: t.id, name: t.name, response: { output: t.content } } })) }] : []),
		]
	})


// ---------------- XML tools, for models without native tool calls ----------------

/** Rewrites tool calls and their results as text. The model sees its own calls in the format the prompt asks for. */
const withToolsAsXML = (messages: SimpleLLMMessage[]): SimpleLLMMessage[] => {
	const out: SimpleLLMMessage[] = []
	const pushUser = (content: string, images?: string[]) => {
		const last = out[out.length - 1]
		if (last?.role !== 'user') { out.push({ role: 'user', content, ...(images?.length ? { images } : {}) }); return }
		last.content = last.content ? `${last.content}\n\n${content}` : content
		if (images?.length) last.images = [...(last.images ?? []), ...images]
	}
	for (const turn of turnsOf(messages)) {
		if ('user' in turn) { pushUser(turn.user.content, turn.user.images); continue }
		if (turn.assistant) {
			const calls = turn.tools.map(t => reParsedToolXMLString(t.name, t.rawParams)).join('\n')
			out.push({ role: 'assistant', content: [turn.assistant.content, calls].filter(Boolean).join('\n\n'), reasoning: turn.assistant.reasoning, anthropicReasoning: null })
		}
		if (turn.tools.length) pushUser(turn.tools.map(t => `<${t.name}_result>\n${t.content}\n</${t.name}_result>`).join('\n\n'))
	}
	return out
}

/** The same rewrite for a request that is already in OpenAI format: used when a server turns out not to support native tools. */
export const openAIMessagesWithToolsAsXML = (messages: OpenAILLMChatMessage[], xmlToolsPrompt: string): OpenAILLMChatMessage[] => {
	const nameOfId = new Map<string, string>()
	const out: OpenAILLMChatMessage[] = []
	let addedPrompt = false
	for (const m of messages) {
		if (m.role === 'system' || m.role === 'developer') {
			out.push(addedPrompt ? m : { ...m, content: `${m.content}\n\n${xmlToolsPrompt}` } as OpenAILLMChatMessage)
			addedPrompt = true
		}
		else if (m.role === 'assistant') {
			const { tool_calls, ...rest } = m
			for (const c of tool_calls ?? []) nameOfId.set(c.id, c.function.name)
			const calls = (tool_calls ?? []).map(c => {
				let args: object
				try { args = JSON.parse(c.function.arguments) } catch { args = {} }
				return reParsedToolXMLString(c.function.name as ToolName, args as RawToolParamsObj)
			}).join('\n')
			out.push({ ...rest, content: [typeof m.content === 'string' ? m.content : '', calls].filter(Boolean).join('\n\n') || EMPTY_MESSAGE })
		}
		else {
			const name = m.role === 'tool' ? nameOfId.get(m.tool_call_id) ?? 'tool' : ''
			const content = m.role === 'tool' ? `<${name}_result>\n${m.content}\n</${name}_result>` : m.content
			const last = out[out.length - 1]
			// results of one step go in one user message; servers with strict chat templates reject two in a row
			if (last?.role === 'user' && typeof last.content === 'string' && typeof content === 'string') last.content += `\n\n${content}`
			else out.push({ role: 'user', content } as OpenAILLMChatMessage)
		}
	}
	return addedPrompt ? out : [{ role: 'system', content: xmlToolsPrompt }, ...out]
}


// ---------------- everything together ----------------

export const prepareMessages = ({ messages: messages_, systemMessage, aiInstructions, providerName, capabilities, reservedOutputTokenSpace, toolDefinitionChars = 0, charsPerToken }: {
	messages: SimpleLLMMessage[],
	systemMessage: string,
	aiInstructions: string,
	providerName: ProviderName,
	capabilities: Pick<VoidStaticModelInfo, 'supportsSystemMessage' | 'specialToolFormat' | 'supportsVision' | 'contextWindow'> & { modelName: string },
	reservedOutputTokenSpace: number | null | undefined,
	/** Size of the native tool schemas, which the server counts as input too. */
	toolDefinitionChars?: number,
	charsPerToken: number,
}): { messages: LLMChatMessage[], separateSystemMessage: string | undefined } => {
	const { contextWindow, specialToolFormat, supportsSystemMessage, supportsVision } = capabilities

	let system = [
		aiInstructions && `GUIDELINES (from the user's settings and rule files; when they conflict, later ones win):\n${aiInstructions}`,
		systemMessage,
	].filter(Boolean).join('\n\n').trim()

	// leave room for the answer, but at most a quarter of the window
	const reserved = Math.min(Math.max(reservedOutputTokenSpace ?? 4_096, 1_024), Math.max(1_024, Math.floor(contextWindow / 4)))
	const inputBudget = Math.max((contextWindow - reserved) * charsPerToken - toolDefinitionChars, 5_000)
	system = truncateMiddle(system, Math.floor(inputBudget * .7))

	let messages = messages_.map((m): SimpleLLMMessage => m.role === 'user' ? { ...m, content: m.content.trim() } : { ...m })
	if (!supportsVision) messages = messages.map(m => m.role !== 'user' || !m.images?.length ? m
		: { role: 'user', content: [m.content, omittedImagesNote(m.images.length)].filter(Boolean).join('\n\n') })
	messages = fitMessagesToBudget(messages, inputBudget - system.length, charsPerToken)
	if (!specialToolFormat) messages = withToolsAsXML(messages)

	const transport = transportOfProvider(providerName)
	if (!supportsSystemMessage && system) {
		const block = `<SYSTEM_MESSAGE>\n${system}\n</SYSTEM_MESSAGE>`
		const first = messages[0]
		messages = first?.role === 'user' ? [{ ...first, content: `${block}\n${first.content}` }, ...messages.slice(1)] : [{ role: 'user', content: block }, ...messages]
		system = ''
	}

	if (transport === 'gemini')
		return { messages: toGeminiMessages(messages, !/gemini-(1|2)/.test(capabilities.modelName)), separateSystemMessage: system || undefined }
	if (transport === 'anthropic')
		return { messages: toAnthropicMessages(messages, true), separateSystemMessage: system || undefined }

	const openAIMessages = toOpenAIMessages(messages, providerName)
	if (system) openAIMessages.unshift({ role: supportsSystemMessage === 'developer-role' ? 'developer' : 'system', content: system })
	return { messages: openAIMessages, separateSystemMessage: undefined }
}
