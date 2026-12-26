/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import { mergeOpenAICompatibleToolName } from '../../common/openAICompatibleStream.js'
import { MALFORMED_TOOL_ARGS_KEY, RawToolCallObj, RawToolParamsObj } from '../../common/sendLLMMessageTypes.js'
import type { ToolName } from '../../common/toolsServiceTypes.js'
import { generateUuid } from '../../../../../base/common/uuid.js'
import { normalizeToolParams, parsePartialToolParams } from './parsePartialToolParams.js'

type StreamedToolCall = { id: string, name: string, args: string }

/** Fixes the JSON mistakes models make: raw newlines in strings, trailing commas, Python literals, text after the end, a missing last brace. */
const repairJSON = (s: string): string | undefined => {
	let out = '', inString = false
	const open: string[] = []
	for (let i = 0; i < s.length; i += 1) {
		const c = s[i]
		if (inString) {
			if (c === '\\') { out += c + (s[i + 1] ?? ''); i += 1; continue }
			if (c === '"') inString = false
			out += c === '\n' ? '\\n' : c === '\r' ? '\\r' : c === '\t' ? '\\t' : c
			continue
		}
		if (c === '"') inString = true
		if (c === '{' || c === '[') open.push(c === '{' ? '}' : ']')
		if (c === '}' || c === ']') {
			if (open.pop() !== c) return undefined
			out = out.replace(/,\s*$/, '') + c
			if (open.length === 0) return out
			continue
		}
		const literal = /^(True|False|None)\b/.exec(s.slice(i, i + 6))?.[1]
		if (literal) { out += literal === 'None' ? 'null' : literal.toLowerCase(); i += literal.length - 1; continue }
		out += c
	}
	// Inside a string the value itself is incomplete, and running a tool on half a value would do damage.
	if (inString || /[:,]\s*$/.test(out)) return undefined
	return out + open.reverse().join('')
}

/** Reads tool arguments as an object, or returns undefined if they cannot be trusted. */
export const parseToolArguments = (raw: string, opts?: { cutOff?: boolean }): Record<string, unknown> | undefined => {
	const trimmed = raw.trim()
	if (!trimmed) return {}
	const attempt = (s: string | undefined): Record<string, unknown> | undefined => {
		if (s === undefined) return undefined
		try {
			const value = JSON.parse(s)
			if (typeof value === 'string') return attempt(value) // encoded twice
			if (value && typeof value === 'object' && !Array.isArray(value)) return value
		} catch { /* fall through */ }
		return undefined
	}
	const direct = attempt(trimmed)
	if (direct || opts?.cutOff) return direct
	const unfenced = trimmed.replace(/^```(?:json)?\s*/, '').replace(/\s*```$/, '').replace(/^\{\}(?=\{)/, '') // some servers start with an empty object
	return attempt(repairJSON(unfenced))
}

/** Collects tool calls that arrive in pieces, from any provider. */
export class ToolCallCollector {
	private readonly calls: StreamedToolCall[] = []
	private readonly byKey = new Map<string | number, StreamedToolCall>()

	constructor(private readonly mcpToolNames: readonly string[] | undefined) { }

	get size() { return this.calls.length }

	start(key: string | number, call: { id?: string, name?: string, args?: string }): StreamedToolCall {
		const created = { id: call.id || `call_${generateUuid()}`, name: call.name ?? '', args: call.args ?? '' }
		this.byKey.set(key, created)
		this.calls.push(created)
		return created
	}

	get(key: string | number) { return this.byKey.get(key) }

	/** One entry of `delta.tool_calls`. Gateways repeat the id and name in every chunk, and some reuse an index for a second call. */
	addOpenAIDelta(delta: { index?: number, id?: string, function?: { name?: string, arguments?: string | object } }) {
		const key = delta.index ?? delta.id ?? this.calls.length - 1
		const name = delta.function?.name ?? ''
		const args = typeof delta.function?.arguments === 'object' && delta.function.arguments ? JSON.stringify(delta.function.arguments) : delta.function?.arguments as string | undefined ?? ''
		const current = this.byKey.get(key)
		const isNewCall = !current
			|| (delta.id && this.givenIds.has(current) && delta.id !== current.id)
			|| (current.args && name && !current.name.startsWith(name) && !name.startsWith(current.name))
		if (isNewCall) {
			const created = this.start(key, { id: delta.id, name, args })
			if (delta.id) this.givenIds.add(created)
			return
		}
		if (delta.id && !this.givenIds.has(current)) { current.id = delta.id; this.givenIds.add(current) }
		current.name = mergeOpenAICompatibleToolName(current.name, name)
		current.args += args
	}
	private readonly givenIds = new Set<StreamedToolCall>()

	/** For display while the arguments are still arriving. */
	partial(): RawToolCallObj[] {
		return this.calls.filter(c => c.name).map(c => {
			const { rawParams, doneParams, isDone } = parsePartialToolParams(c.args, c.name, this.mcpToolNames)
			return { id: c.id, name: c.name as ToolName, rawParams, doneParams: doneParams as RawToolCallObj['doneParams'], isDone }
		})
	}

	/** The calls to run. Arguments that cannot be read are marked, and the model is told so instead of the tool running on a guess. */
	final(opts?: { cutOff?: boolean }): RawToolCallObj[] {
		return this.calls.filter(c => c.name).map(c => {
			const parsed = parseToolArguments(c.args, opts)
			const rawParams: RawToolParamsObj = parsed ? normalizeToolParams(parsed, c.name, this.mcpToolNames)
				: { [MALFORMED_TOOL_ARGS_KEY]: c.args.slice(0, 2_000) } as RawToolParamsObj
			return { id: c.id, name: c.name as ToolName, rawParams, doneParams: Object.keys(rawParams) as RawToolCallObj['doneParams'], isDone: true }
		})
	}
}

/** `toolCall` is the first call; older code still reads it. */
export const toolCallFields = (toolCalls: RawToolCallObj[]): { toolCall?: RawToolCallObj, toolCalls?: RawToolCallObj[] } =>
	toolCalls.length ? { toolCall: toolCalls[0], toolCalls } : {}
