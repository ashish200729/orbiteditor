/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import { generateUuid } from '../../../../../base/common/uuid.js'
import { endsWithAnyPrefixOf } from '../../common/helpers/extractCodeFromResult.js'
import { availableTools, InternalToolInfo } from '../../common/prompt/prompts.js'
import { OnFinalMessage, OnText, RawToolCallObj, RawToolParamsObj, ToolPolicy } from '../../common/sendLLMMessageTypes.js'
import { ToolName, ToolParamName } from '../../common/toolsServiceTypes.js'
import { ChatMode } from '../../common/orbitSettingsTypes.js'


// =============== reasoning ===============

/** The text without a trailing piece that may turn out to be the start of `tag`. */
const withoutPartialTagAtEnd = (text: string, tag: string): string => {
	const partial = endsWithAnyPrefixOf(text, tag)
	return partial && partial !== tag ? text.slice(0, -partial.length) : text
}

/** Splits "<think>...</think>answer". Some chat templates write the opening tag themselves, so the text may only have the closing one. */
const splitReasoning = (fullText: string, [open, close]: [string, string], isFinal: boolean): { text: string, reasoning: string } => {
	const start = fullText.length - fullText.trimStart().length
	const isOpen = fullText.startsWith(open, start)
	const closeIdx = fullText.indexOf(close, start)
	if (!isOpen && closeIdx === -1) {
		const mayStillOpen = !isFinal && open.startsWith(fullText.slice(start))
		return { text: mayStillOpen ? '' : fullText, reasoning: '' }
	}
	const from = isOpen ? start + open.length : start
	if (closeIdx === -1) return { text: '', reasoning: isFinal ? fullText.slice(from) : withoutPartialTagAtEnd(fullText.slice(from), close) }
	return { text: fullText.slice(closeIdx + close.length).replace(/^\s*\n/, ''), reasoning: fullText.slice(from, closeIdx) }
}

/** Moves the thinking that a model wrote inside think tags out of its text. */
export const extractReasoningWrapper = (
	onText: OnText, onFinalMessage: OnFinalMessage, thinkTags: [string, string]
): { newOnText: OnText, newOnFinalMessage: OnFinalMessage } => {
	if (!thinkTags[0] || !thinkTags[1]) throw new Error(`thinkTags must not be empty if provided. Got ${JSON.stringify(thinkTags)}.`)
	const split = <T extends { fullText: string, fullReasoning: string }>(params: T, isFinal: boolean): T => {
		const { text, reasoning } = splitReasoning(params.fullText, thinkTags, isFinal)
		return { ...params, fullText: text, fullReasoning: reasoning || params.fullReasoning }
	}
	return {
		newOnText: params => onText(split(params, false)),
		newOnFinalMessage: params => onFinalMessage(split(params, true)),
	}
}


// =============== tools (XML) ===============



const findPartiallyWrittenToolTagAtEnd = (fullText: string, toolTags: string[]) => {
	for (const toolTag of toolTags) {
		const foundPrefix = endsWithAnyPrefixOf(fullText, toolTag)
		if (foundPrefix) {
			return [foundPrefix, toolTag] as const
		}
	}
	return false
}

const findNextToolTag = (fullText: string, toolTags: string[], startIdx: number) => {
	let earliestMatch: readonly [number, string] | null = null
	for (const toolTag of toolTags) {
		const idx = fullText.indexOf(toolTag, startIdx)
		if (idx === -1) continue
		if (earliestMatch === null || idx < earliestMatch[0]) {
			earliestMatch = [idx, toolTag] as const
		}
	}
	return earliestMatch
}


type ToolOfToolName = { [toolName: string]: InternalToolInfo | undefined }
const parseXMLPrefixToToolCall = <T extends ToolName,>(toolName: T, toolId: string, str: string, toolOfToolName: ToolOfToolName): RawToolCallObj => {
	const paramsObj: RawToolParamsObj = {}
	const doneParams: ToolParamName<T>[] = []
	let isDone = false

	const getAnswer = (): RawToolCallObj => {
		// trim off all whitespace at and before first \n and after last \n for each param
		for (const p in paramsObj) {
			const paramName = p as ToolParamName<T>
			const orig = paramsObj[paramName]
			if (orig === undefined) continue
			paramsObj[paramName] = trimBeforeAndAfterNewLines(orig)
		}

		// return tool call
		const ans: RawToolCallObj = {
			name: toolName,
			rawParams: paramsObj,
			doneParams: doneParams,
			isDone: isDone,
			id: toolId,
		}
		return ans
	}

	// find first toolName tag
	const openToolTag = `<${toolName}>`
	let i = str.indexOf(openToolTag)
	if (i === -1) return getAnswer()
	let j = str.indexOf(`</${toolName}>`, i)
	if (j === -1) j = Infinity
	else isDone = true


	str = str.substring(i + openToolTag.length, j)
	const tool = toolOfToolName[toolName]
	const allowedParams = Object.keys({ ...tool?.params, ...tool?.inputSchema?.properties }) as ToolParamName<T>[]

	// Models write the parameters in any order, so take whichever opening tag comes next. A value ends at its own closing tag.
	for (let pos = 0; pos < str.length;) {
		let next: { name: ToolParamName<T>, at: number } | undefined
		for (const name of allowedParams) {
			const at = str.indexOf(`<${name}>`, pos)
			if (at !== -1 && (!next || at < next.at)) next = { name, at }
		}
		if (!next) break
		const from = next.at + next.name.length + 2
		const closeTag = `</${next.name}>`
		const to = str.indexOf(closeTag, from)
		if (to === -1) {
			paramsObj[next.name] = withoutPartialTagAtEnd(str.slice(from), closeTag)
			break
		}
		paramsObj[next.name] = str.slice(from, to)
		doneParams.push(next.name)
		pos = to + closeTag.length
	}
	return getAnswer()
}

export const extractXMLToolsWrapper = (
	onText: OnText,
	onFinalMessage: OnFinalMessage,
	chatMode: ChatMode | null,
	mcpTools: InternalToolInfo[] | undefined,
	toolPolicy?: ToolPolicy,
): { newOnText: OnText, newOnFinalMessage: OnFinalMessage } => {

	if (!chatMode) return { newOnText: onText, newOnFinalMessage: onFinalMessage }
	const tools = availableTools(chatMode, mcpTools, toolPolicy)
	if (!tools) return { newOnText: onText, newOnFinalMessage: onFinalMessage }

	const toolOfToolName: ToolOfToolName = {}
	const toolOpenTags = tools.map(t => `<${t.name}>`)
	for (const t of tools) { toolOfToolName[t.name] = t }

	// detect <availableTools[0]></availableTools[0]>, etc
	let fullText = '';
	let latestToolCall: RawToolCallObj | undefined = undefined
	let latestToolCalls: RawToolCallObj[] | undefined = undefined
	const toolIdsByOrder: string[] = []

	let lastParsingSource = ''
	let cachedDisplayText = ''
	let cachedParsedToolCalls: RawToolCallObj[] = []
	let cachedSearchFrom = 0

	const newOnText = (params: Parameters<OnText>[0], isFinal = false) => {
		const trueFullText = params.fullText
		const partialToolTag = !isFinal && findPartiallyWrittenToolTagAtEnd(trueFullText, toolOpenTags)
		const parsingSource = partialToolTag ? trueFullText.slice(0, -partialToolTag[0].length) : trueFullText

		const hasIncompleteCachedTool = cachedParsedToolCalls.some(t => !t.isDone)
		const canIncremental = !partialToolTag
			&& !hasIncompleteCachedTool
			&& parsingSource.length >= lastParsingSource.length
			&& parsingSource.startsWith(lastParsingSource)
			&& lastParsingSource.length > 0

		let displayText = canIncremental ? cachedDisplayText : ''
		const parsedToolCalls: RawToolCallObj[] = canIncremental ? [...cachedParsedToolCalls] : []
		let searchFrom = canIncremental ? cachedSearchFrom : 0

		while (searchFrom < parsingSource.length) {
			const nextToolTag = findNextToolTag(parsingSource, toolOpenTags, searchFrom)
			if (!nextToolTag) {
				displayText += parsingSource.substring(searchFrom)
				searchFrom = parsingSource.length // consumed; the next chunk resumes from here
				break
			}

			const [toolStartIdx, toolTag] = nextToolTag
			const toolName = toolTag.substring(1, toolTag.length - 1) as ToolName
			displayText += parsingSource.substring(searchFrom, toolStartIdx)

			const toolOrder = parsedToolCalls.length
			if (!toolIdsByOrder[toolOrder]) {
				toolIdsByOrder[toolOrder] = generateUuid()
			}

			const parsedToolCall = parseXMLPrefixToToolCall(
				toolName,
				toolIdsByOrder[toolOrder],
				parsingSource.substring(toolStartIdx),
				toolOfToolName,
			)
			parsedToolCalls.push(parsedToolCall)

			if (!parsedToolCall.isDone) {
				searchFrom = parsingSource.length
				break
			}

			const closeTag = `</${toolName}>`
			const closeTagIdx = parsingSource.indexOf(closeTag, toolStartIdx)
			if (closeTagIdx === -1) {
				searchFrom = parsingSource.length
				break
			}

			searchFrom = closeTagIdx + closeTag.length
		}

		fullText = displayText
		if (parsedToolCalls.length > 0) {
			latestToolCalls = parsedToolCalls
		}
		latestToolCall = latestToolCalls?.[0]

		lastParsingSource = parsingSource
		cachedDisplayText = displayText
		cachedParsedToolCalls = parsedToolCalls
		cachedSearchFrom = searchFrom

		onText({
			...params,
			fullText,
			toolCall: latestToolCall,
			toolCalls: latestToolCalls,
		});
	};


	const newOnFinalMessage: OnFinalMessage = (params) => {
		// treat like just got text before calling onFinalMessage (or else we sometimes miss the final chunk that's new to finalMessage)
		newOnText(params, true)
		// A call that was cut off must not run on half a value. A missing closing tag of the tool itself does no harm.
		const toolCalls = latestToolCalls?.filter(t => t.isDone || (t.doneParams.length > 0 && t.doneParams.length === Object.keys(t.rawParams).length)).map(t => ({ ...t, isDone: true }))
		onFinalMessage({ ...params, fullText: fullText.trimEnd(), toolCall: toolCalls?.[0], toolCalls: toolCalls?.length ? toolCalls : undefined })
	}
	return { newOnText: params => newOnText(params), newOnFinalMessage };
}



// trim all whitespace up until the first newline, and all whitespace up until the last newline
const trimBeforeAndAfterNewLines = (s: string) => {
	if (!s) return s;

	const firstNewLineIndex = s.indexOf('\n');

	if (firstNewLineIndex !== -1 && s.substring(0, firstNewLineIndex).trim() === '') {
		s = s.substring(firstNewLineIndex + 1, Infinity)
	}

	const lastNewLineIndex = s.lastIndexOf('\n');
	if (lastNewLineIndex !== -1 && s.substring(lastNewLineIndex + 1, Infinity).trim() === '') {
		s = s.substring(0, lastNewLineIndex)
	}

	return s
}
