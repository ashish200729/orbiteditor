/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

/*
 * What to ask a fill-in-the-middle model for, and how to turn its reply into a suggestion that fits the code around the cursor.
 * Pure: `prefix` and `suffix` are the whole file before and after the cursor, with '\n' line breaks.
 */

const MAX_MULTILINE_LINES = 15
const DECLARATION = /^\s*(?:(?:export|default|async|public|private|protected|static|abstract|pub|final|override)\s+)*(?:function|class|interface|struct|enum|impl|trait|def|fn|func|if|else|for|while|switch|try|catch)\b/
const ONLY_CLOSERS = /^[\s)\]}>'"`;,:]*$/

export type CursorContext = {
	prefix: string;
	suffix: string;
	before: string; // the line up to the cursor
	after: string; // the line from the cursor
}

export const cursorContext = (text: string, offset: number): CursorContext => {
	const prefix = text.slice(0, offset), suffix = text.slice(offset)
	const lineEnd = suffix.indexOf('\n')
	return { prefix, suffix, before: prefix.slice(prefix.lastIndexOf('\n') + 1), after: lineEnd === -1 ? suffix : suffix.slice(0, lineEnd) }
}

/** Suggestions in the middle of a word, in front of existing code on a line, or behind a finished statement are in the way more often than they help. */
export const canSuggest = ({ before, after }: CursorContext): boolean =>
	!/^[\w$]/.test(after) && !(before.trim() === '' && after.trim() !== '') && !(after.trim() === '' && /;\s*$/.test(before))

export const isMultiline = ({ before, after }: CursorContext): boolean =>
	ONLY_CLOSERS.test(after) && (before.trim() === '' || /(?:[{([:]|=>)\s*$/.test(before) || (after.trim() === '' && DECLARATION.test(before)))

/** The part of the file to send, cut at line breaks. */
export const promptOf = ({ prefix, suffix }: CursorContext, maxPrefix = 6000, maxSuffix = 2500): { prefix: string, suffix: string } => {
	let start = Math.max(0, prefix.length - maxPrefix)
	if (start > 0) start = prefix.indexOf('\n', start) + 1 || start
	let end = Math.min(suffix.length, maxSuffix)
	if (end < suffix.length) end = suffix.lastIndexOf('\n', end) === -1 ? end : suffix.lastIndexOf('\n', end)
	return { prefix: prefix.slice(start), suffix: suffix.slice(0, end) }
}


const PAIRS: Record<string, string> = { ')': '(', ']': '[', '}': '{' }

/** The brackets left open by `code`, and how many it closes without opening them. Skips strings. */
const scanBrackets = (code: string): { open: string[], numUnmatchedClosers: number } => {
	const open: string[] = []
	let numUnmatchedClosers = 0
	let quote = ''
	for (let i = 0; i < code.length; i += 1) {
		const c = code[i]
		if (quote) {
			if (c === '\\') i += 1
			else if (c === quote || (c === '\n' && quote !== '`')) quote = ''
		}
		else if (c === '"' || c === '\'' || c === '`') quote = c
		else if (c === '(' || c === '[' || c === '{') open.push(c)
		else if (c in PAIRS) {
			if (open[open.length - 1] === PAIRS[c]) open.pop()
			else numUnmatchedClosers += 1
		}
	}
	return { open, numUnmatchedClosers }
}

/** Cuts the text at the first closing bracket that the code after the cursor already has. */
const withoutExtraClosers = (text: string, prefix: string, suffix: string): string => {
	const { open } = scanBrackets(prefix)
	let numNeeded = open.length - scanBrackets(suffix).numUnmatchedClosers
	const local: string[] = []
	let quote = ''
	for (let i = 0; i < text.length; i += 1) {
		const c = text[i]
		if (quote) {
			if (c === '\\') i += 1
			else if (c === quote || (c === '\n' && quote !== '`')) quote = ''
		}
		else if (c === '"' || c === '\'' || c === '`') quote = c
		else if (c === '(' || c === '[' || c === '{') local.push(c)
		else if (c in PAIRS) {
			if (local[local.length - 1] === PAIRS[c]) local.pop()
			else if (numNeeded > 0 && open.pop() === PAIRS[c]) numNeeded -= 1
			else return text.slice(0, i)
		}
	}
	return text
}

const indentOf = (line: string) => /^\s*/.exec(line)![0].replace(/\t/g, '    ').length

/** Keeps the lines that belong to the block at the cursor. */
const cutToBlock = (text: string, before: string): string => {
	const lines = text.split('\n')
	const baseIndent = indentOf(before)
	const opensBlock = before.trim() !== ''
	const res = [lines[0]]
	for (const line of lines.slice(1, MAX_MULTILINE_LINES)) {
		if (line.trim() !== '') {
			const indent = indentOf(line)
			if (indent < baseIndent) break
			if (opensBlock && indent === baseIndent) {
				if (!/^\s*[)\]}]/.test(line) && !/^\s*(else|elif|except|finally|catch)\b/.test(line)) break
				res.push(line)
				if (/[{([:]\s*$/.test(line)) continue // } else {
				break
			}
		}
		else if (!opensBlock) break // a new paragraph is not part of this suggestion
		res.push(line)
	}
	return res.join('\n')
}

const SPECIAL_TOKEN = /<\|(?:endoftext|end_of_text|eot_id|im_end|file_sep|repo_name|fim_\w+)\|>|<(?:EOT|file_sep|fim_prefix|fim_suffix|fim_middle)>/

const cleanReply = (reply: string): string => {
	let text = reply.replace(/\r\n?/g, '\n')
	const special = SPECIAL_TOKEN.exec(text)
	if (special) text = text.slice(0, special.index)
	const fence = /^\s*```[^\n]*\n([\s\S]*?)(?:\n```[\s\S]*|$)/.exec(text)
	if (fence) return fence[1]
	// an explanation instead of code
	const firstLine = text.trim().split('\n', 1)[0]
	return /^[A-Z][^{}();=<>[\]]*[.:?]$/.test(firstLine) && firstLine.split(/\s+/).length >= 5 ? '' : text
}

export type Suggestion = { text: string, replacesAfter: boolean }

/**
 * The suggestion to show for a model's reply, or null if nothing useful is left of it.
 * replacesAfter: the text ends with what is after the cursor on the line, and replaces it.
 */
export const suggestionOf = (reply: string, { prefix, suffix, before, after }: CursorContext, multiline: boolean): Suggestion | null => {
	let text = cleanReply(reply)
	const isBlankLine = before.trim() === '' && after.trim() === ''

	if (isBlankLine) text = text.replace(/^(?:[ \t]*\n)+/, '')
	if (/\s$/.test(before)) text = text.replace(/^[ \t]+/, '')
	text = multiline ? cutToBlock(text, before) : text.split('\n', 1)[0]

	// the model often goes on with code that is already there
	const linesBelow = suffix.slice(after.length).split('\n').map(l => l.trim()).filter(l => /[\w$]/.test(l)).slice(0, 3)
	if (linesBelow.length && (text.trim() === linesBelow[0] || (isBlankLine && text.split('\n', 1)[0].trim() === linesBelow[0]))) return null
	const lines = text.split('\n')
	const repeatAt = lines.findIndex((line, i) => i > 0 && linesBelow.length > 0 && line.trim() === linesBelow[0])
	if (repeatAt !== -1) text = lines.slice(0, repeatAt).join('\n')

	const rest = after.trimEnd()
	const lastLine = text.slice(text.lastIndexOf('\n') + 1)
	const replacesAfter = rest !== '' && lastLine.includes(rest)
	if (rest && !replacesAfter) {
		for (let k = Math.min(rest.length, text.length); k > 0; k -= 1) {
			if (text.endsWith(rest.slice(0, k))) { text = text.slice(0, -k); break }
		}
	}
	text = withoutExtraClosers(text, prefix, replacesAfter ? suffix.slice(after.length) : suffix).trimEnd()

	if (text.trim() === '' || (replacesAfter && text === rest)) return null
	return { text, replacesAfter: replacesAfter && text.includes(rest) }
}


/** A reply, and the place it was asked for. */
export type Reply = { offset: number, contextBefore: string, contextAfter: string, multiline: boolean, text: string }
const CONTEXT_LENGTH = 200
export const replyContext = ({ prefix, suffix }: CursorContext) => ({ offset: prefix.length, contextBefore: prefix.slice(-CONTEXT_LENGTH), contextAfter: suffix.slice(0, CONTEXT_LENGTH) })

/**
 * What is left of a reply after the user typed the first part of it, or null if the user typed something else or changed
 * the code around it. `text` may still be incomplete: null then only means that it does not fit so far.
 */
export const remainderOf = (reply: Reply, { prefix, suffix }: CursorContext): string | null => {
	const typedLength = prefix.length - reply.offset
	if (typedLength < 0) return null
	const typed = prefix.slice(reply.offset)
	if (!reply.text.startsWith(typed)) return null
	if (prefix.slice(0, reply.offset).slice(-CONTEXT_LENGTH) !== reply.contextBefore) return null
	// brackets and quotes that the editor closed while typing are new, and that is fine
	const closed = /^[)\]}'"`>]{0,3}/.exec(suffix)![0]
	const matches = [...Array(closed.length + 1).keys()].some(n => suffix.slice(n, n + CONTEXT_LENGTH).startsWith(reply.contextAfter.slice(0, CONTEXT_LENGTH - n)))
	return matches ? reply.text.slice(typedLength) : null
}
