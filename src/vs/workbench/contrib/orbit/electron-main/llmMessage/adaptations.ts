/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/
import type { OpenAILLMChatMessage } from '../../common/sendLLMMessageTypes.js'
import { omittedImagesNote, openAIMessagesWithToolsAsXML } from '../../common/convertToLLMMessages.js'
import type { LLMRequestError } from './llmErrors.js'

/**
 * "OpenAI-compatible" servers accept different subsets of the API. When one rejects something it does not support,
 * Orbit leaves that out, sends the request again, and remembers it for the rest of the session.
 */
export type Adaptation =
	| 'xml-tools' // describe the tools in the prompt instead of sending `tools`
	| 'no-images'
	| 'no-stream-usage'
	| 'no-reasoning-params'
	| 'no-reasoning-replay'
	| 'no-developer-role'
	| 'no-system-role'

const rejected = /not (?:currently )?support|n't support|unsupported|unknown|unrecogni[sz]ed|unexpected|not permitted|not allowed|extra inputs?|additional propert|invalid|requires|not enabled|no endpoints found|not a multimodal|only .*supported/i

/** Which adaptation would get past this error, or undefined when the error is about something else. */
export const adaptationFor = (error: LLMRequestError, applied: ReadonlySet<Adaptation>, request: { hasTools: boolean, hasImages: boolean, hasReasoningParams: boolean, hasReasoningReplay: boolean, hasDeveloperRole: boolean }): Adaptation | undefined => {
	if (error.status === undefined || ![400, 404, 415, 422, 500, 501].includes(error.status)) return undefined
	const message = error.message.toLowerCase()
	if (!rejected.test(message)) return undefined

	const candidates: [Adaptation, boolean][] = [
		['no-stream-usage', /stream_options|include_usage/.test(message)],
		['no-images', request.hasImages && /image|vision|multimodal|multi-modal/.test(message) && !/too large|too big|could not process|corrupt|base64|format/.test(message)],
		// "must be passed back" is DeepSeek asking for the reasoning, not refusing it
		['no-reasoning-replay', request.hasReasoningReplay && /reasoning_content|reasoning_details|\breasoning\b/.test(message) && /messages|property|input|field/.test(message) && !/passed back|effort/.test(message)],
		['no-reasoning-params', request.hasReasoningParams && /reasoning|thinking|chat_template_kwargs|effort/.test(message) && !/passed back/.test(message)],
		// a complaint about how a tool result is paired with its call is a bug in the history, not a missing feature
		['xml-tools', request.hasTools && /\btools?\b|tool_choice|tool use|function/.test(message) && !/tool_call_id|tool message|role ['"`]?tool|preceding|must be followed|tool_calls\b.*respon/.test(message)],
		['no-developer-role', request.hasDeveloperRole && /developer/.test(message)],
		['no-system-role', /system/.test(message) && /role|message/.test(message)],
	]
	return candidates.find(([adaptation, matches]) => matches && !applied.has(adaptation))?.[0]
}

/** Rewrites the messages of a request for everything the server is known to reject. */
export const adaptMessages = (messages: OpenAILLMChatMessage[], applied: ReadonlySet<Adaptation>, xmlToolsPrompt: () => string): OpenAILLMChatMessage[] => {
	let out = messages
	if (applied.has('no-reasoning-replay')) out = out.map(m => {
		if (m.role !== 'assistant') return m
		const { reasoning_content: _a, reasoning: _b, reasoning_details: _c, ...rest } = m
		return rest
	})
	if (applied.has('no-images')) out = out.map(m => {
		if (m.role !== 'user' || typeof m.content === 'string') return m
		const images = m.content.filter(p => p.type === 'image_url').length
		return { role: 'user', content: [...m.content.flatMap(p => p.type === 'text' ? [p.text] : []), omittedImagesNote(images)].join('\n\n') }
	})
	if (applied.has('xml-tools')) out = openAIMessagesWithToolsAsXML(out, xmlToolsPrompt())
	if (applied.has('no-developer-role')) out = out.map(m => m.role === 'developer' ? { role: 'system', content: m.content } as OpenAILLMChatMessage : m)
	if (applied.has('no-system-role')) {
		const system = out.filter(m => m.role === 'system' || m.role === 'developer').map(m => m.content).join('\n\n')
		const rest = out.filter(m => m.role !== 'system' && m.role !== 'developer')
		const block = `<SYSTEM_MESSAGE>\n${system}\n</SYSTEM_MESSAGE>`
		const first = rest[0]
		out = !system ? rest : first?.role === 'user' && typeof first.content === 'string'
			? [{ role: 'user', content: `${block}\n${first.content}` }, ...rest.slice(1)]
			: [{ role: 'user', content: block }, ...rest]
	}
	return out
}

const appliedByServer = new Map<string, Set<Adaptation>>()
/** The adaptations of one model on one server. The set is live: adding to it applies to later requests. */
export const adaptationsOf = (key: string): Set<Adaptation> => {
	let applied = appliedByServer.get(key)
	if (!applied) appliedByServer.set(key, applied = new Set())
	return applied
}
