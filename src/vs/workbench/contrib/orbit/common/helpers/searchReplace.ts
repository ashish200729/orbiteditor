/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import { splitLines } from './lineHunks.js';

export type SearchReplaceErrorReason = 'Not found' | 'Not unique' | 'Has overlap'
export class SearchReplaceError extends Error {
	constructor(readonly reason: SearchReplaceErrorReason, readonly orig: string) { super(reason) }
}

// Trims each line but keeps the line breaks, so line numbers stay the same.
const trimEachLine = (str: string): string => splitLines(str).map(l => l.trim()).join('\n')

const isLineAnchoredMatch = (contents: string, matchIdx: number, matchLen: number): boolean => {
	const endIdx = matchIdx + matchLen
	return (matchIdx === 0 || contents.charAt(matchIdx - 1) === '\n') && (endIdx === contents.length || contents.charAt(endIdx) === '\n')
}

// indexOf `needle`, but if lineAnchored, skip matches inside a line like `x = 1` in `let x = 1`
const indexOfInCode = (haystack: string, needle: string, from: number, lineAnchored: boolean): number => {
	let at = haystack.indexOf(needle, from)
	while (lineAnchored && at !== -1 && !isLineAnchoredMatch(haystack, at, needle.length)) at = haystack.indexOf(needle, at + 1)
	return at
}

/**
 * The first and last line (1-indexed) where `text` is in the file. Without an exact match, tries again ignoring indentation if allowed.
 * lineAnchored: the match must cover whole lines, for callers that replace whole lines.
 */
export const findTextInCode = (text: string, fileContents: string, canFallbackToRemoveWhitespace: boolean, { requireUnique, lineAnchored = false }: { requireUnique?: boolean, lineAnchored?: boolean } = {}): readonly [startLine: number, endLine: number] | 'Not found' | 'Not unique' => {
	const search = (needle: string, haystack: string, mustBeUnique: boolean) => {
		const idx = indexOfInCode(haystack, needle, 0, lineAnchored)
		if (idx === -1) return 'Not found' as const
		if (mustBeUnique && indexOfInCode(haystack, needle, idx + 1, lineAnchored) !== -1) return 'Not unique' as const
		const startLine = splitLines(haystack.substring(0, idx)).length
		return [startLine, startLine + splitLines(needle).length - 1] as const
	}
	const res = search(text, fileContents, !!requireUnique)
	if (res !== 'Not found' || !canFallbackToRemoveWhitespace) return res
	return search(trimEachLine(text), trimEachLine(fileContents), true)
}

/** Replaces the lines of every block. Throws a SearchReplaceError, and changes nothing, if a block does not match exactly one place. */
export const applySearchReplaceBlocks = (fileContents: string, blocks: readonly { orig: string, final: string }[]): string => {
	const replacements = blocks.map(({ orig, final }) => {
		const range = findTextInCode(orig, fileContents, true, { requireUnique: true, lineAnchored: true })
		if (typeof range === 'string') throw new SearchReplaceError(range, orig)
		return { startLine: range[0], endLine: range[1], orig, final }
	}).sort((a, b) => a.startLine - b.startLine)

	for (let i = 1; i < replacements.length; i++) {
		if (replacements[i].startLine <= replacements[i - 1].endLine) throw new SearchReplaceError('Has overlap', replacements[i].orig)
	}
	const lines = splitLines(fileContents)
	for (const { startLine, endLine, final } of replacements.reverse()) lines.splice(startLine - 1, endLine - startLine + 1, ...final === '' ? [] : splitLines(final))
	return lines.join('\n')
}

/** What the StrReplace tool does to the text of a file. The errors are written for the model that called it. */
export const strReplace = ({ text, oldString, newString, replaceAll, fileName }: { text: string, oldString: string, newString: string, replaceAll: boolean, fileName: string }): string => {
	if (oldString.length === 0) throw new Error('StrReplace: old_string must not be empty.')
	if (oldString === newString) throw new Error('StrReplace: old_string and new_string are identical — nothing to change.')

	// the text of a model is LF, whatever the file or the model that wrote these strings uses
	const search = oldString.replace(/\r\n/g, '\n'), replacement = newString.replace(/\r\n/g, '\n')
	const parts = text.split(search)
	if (parts.length === 1) throw new Error(`StrReplace: old_string not found in ${fileName}`)
	if (parts.length > 2 && !replaceAll) throw new Error(`StrReplace: old_string is not unique in ${fileName}. Either provide a larger string with more surrounding context to make it unique or use replace_all=true.`)
	return parts.join(replacement)
}
