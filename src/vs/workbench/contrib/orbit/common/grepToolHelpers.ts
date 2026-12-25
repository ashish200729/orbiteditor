/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import { URI } from '../../../../base/common/uri.js';
import * as glob from '../../../../base/common/glob.js';
import { basename, relativePath } from '../../../../base/common/resources.js';
import { RawToolParamsObj } from './sendLLMMessageTypes.js';
import { resolveToolPath, ToolPathRoot } from './toolPathHelpers.js';
import { BuiltinToolCallParams, GrepContentLine, GrepFileResult, GrepOutputMode } from './toolsServiceTypes.js';
import { ITextSearchMatch, ITextSearchResult, resultIsMatch } from '../../../services/search/common/search.js';

const isFalsy = (u: unknown) => {
	return !u || u === 'null' || u === 'undefined'
}

const validateStr = (argName: string, value: unknown) => {
	if (value === null) throw new Error(`Invalid LLM output: ${argName} was null.`)
	if (typeof value !== 'string') throw new Error(`Invalid LLM output format: ${argName} must be a string, but its type is "${typeof value}". Full value: ${JSON.stringify(value)}.`)
	return value
}

const validateOptionalStr = (argName: string, str: unknown) => {
	if (isFalsy(str)) return null
	return validateStr(argName, str)
}

const validateNumber = (numStr: unknown, opts: { default: number | null }) => {
	if (typeof numStr === 'number')
		return numStr
	if (isFalsy(numStr)) return opts.default

	if (typeof numStr === 'string') {
		const parsedInt = Number.parseInt(numStr + '')
		if (!Number.isInteger(parsedInt)) return opts.default
		return parsedInt
	}

	return opts.default
}

const validateNonNegativeInteger = (argName: string, value: unknown, opts: { default: number | null }) => {
	const n = validateNumber(value, opts)
	if (n === null) return null
	if (!Number.isFinite(n) || !Number.isInteger(n)) {
		throw new Error(`Invalid ${argName}: must be a non-negative integer. Got: ${JSON.stringify(value)}.`)
	}
	if (n < 0) {
		throw new Error(`Invalid ${argName}: must be a non-negative integer. Got: ${JSON.stringify(value)}.`)
	}
	return n
}

const validateBoolean = (b: unknown, opts: { default: boolean }) => {
	if (typeof b === 'string') {
		if (b === 'true') return true
		if (b === 'false') return false
	}
	if (typeof b === 'boolean') {
		return b
	}
	return opts.default
}

const validateGrepOutputMode = (value: unknown): GrepOutputMode => {
	if (isFalsy(value)) return 'content'
	const outputMode = validateStr('output_mode', value).trim()
	if (outputMode === 'content' || outputMode === 'files_with_matches' || outputMode === 'count') {
		return outputMode
	}
	throw new Error(`Invalid output_mode: "${outputMode}". Must be one of: content, files_with_matches, count.`)
}

export const GREP_DEFAULT_CONTENT_HEAD_LIMIT = 500
export const GREP_DEFAULT_FILE_HEAD_LIMIT = 500
export const GREP_MAX_HEAD_LIMIT = 5_000
export const GREP_MAX_SEARCH_RESULTS = 20_000
export const GREP_MAX_CONTEXT_LINES = 200
export const GREP_TIMEOUT_MS = 30_000
/** Matches in minified files can be megabytes long; show enough of the line to recognize it. */
export const GREP_MAX_LINE_CHARS = 1_000
/** Cap on the characters returned by one Grep call. */
export const GREP_MAX_OUTPUT_CHARS = 100_000

export const getEffectiveGrepHeadLimit = (headLimit: number | null, outputMode: GrepOutputMode): number => {
	const defaultHeadLimit = outputMode === 'content' ? GREP_DEFAULT_CONTENT_HEAD_LIMIT : GREP_DEFAULT_FILE_HEAD_LIMIT
	return Math.min(headLimit && headLimit > 0 ? headLimit : defaultHeadLimit, GREP_MAX_HEAD_LIMIT)
}

export const grepTypeGlobMap: Record<string, string[]> = {
	c: ['*.c', '*.h'],
	cpp: ['*.cpp', '*.cc', '*.cxx', '*.hpp', '*.hh', '*.hxx'],
	csharp: ['*.cs'],
	css: ['*.css'],
	dart: ['*.dart'],
	go: ['*.go'],
	html: ['*.html', '*.htm'],
	java: ['*.java'],
	js: ['*.js', '*.jsx', '*.mjs', '*.cjs'],
	json: ['*.json'],
	kotlin: ['*.kt', '*.kts'],
	markdown: ['*.md', '*.markdown'],
	md: ['*.md', '*.markdown'],
	php: ['*.php'],
	py: ['*.py', '*.pyw'],
	python: ['*.py', '*.pyw'],
	rb: ['*.rb'],
	ruby: ['*.rb'],
	rust: ['*.rs'],
	rs: ['*.rs'],
	scss: ['*.scss'],
	sh: ['*.sh', '*.bash', '*.zsh'],
	shell: ['*.sh', '*.bash', '*.zsh'],
	swift: ['*.swift'],
	ts: ['*.ts', '*.tsx'],
	tsx: ['*.tsx'],
	txt: ['*.txt'],
	xml: ['*.xml'],
	yaml: ['*.yaml', '*.yml'],
	yml: ['*.yaml', '*.yml'],
}

export const normalizeGrepGlob = (pattern: string) => {
	const trimmed = pattern.trim()
	if (trimmed.startsWith('.')) return `*${trimmed}`
	return trimmed
}

/**
 * The search service anchors a glob at the search folder unless it starts with a double star, so `*.ts`
 * would only find top-level files. Match at any depth, as `rg --glob` does.
 */
export const toRecursiveGlob = (pattern: string) => pattern.startsWith('**') ? pattern : `**/${pattern.replace(/^\.?\//, '')}`

/** A glob for one file name. Special characters, as in `[id].tsx`, become `?`; the caller compares the full path anyway. */
export const escapeGlob = (name: string) => name.replace(/[[\]*?{}!]/g, '?')

/** Split `*.ts,*.tsx` and `!`-negated globs the way the model writes them. Commas inside braces are kept. */
export const parseGrepGlobs = (raw: string): { include: string[]; exclude: string[] } => {
	const parts: string[] = []
	let depth = 0
	let current = ''
	for (const char of raw) {
		if (char === '{') depth++
		if (char === '}') depth = Math.max(0, depth - 1)
		if (char === ',' && depth === 0) {
			parts.push(current)
			current = ''
		} else {
			current += char
		}
	}
	parts.push(current)
	const globs = parts.map(normalizeGrepGlob).filter(Boolean)
	return {
		include: globs.filter(glob => !glob.startsWith('!')),
		exclude: globs.filter(glob => glob.startsWith('!')).map(glob => normalizeGrepGlob(glob.slice(1))).filter(Boolean),
	}
}

export const uriMatchesAnyGrepGlob = (uri: URI, roots: URI[], patterns: string[]) => {
	if (patterns.length === 0) return true
	const normalizedPatterns = patterns.map(normalizeGrepGlob).filter(Boolean)
	const candidates = new Set<string>([uri.fsPath.replace(/\\/g, '/'), basename(uri)])
	for (const root of roots) {
		const rel = relativePath(root, uri)?.replace(/\\/g, '/')
		if (rel) candidates.add(rel)
	}

	for (const pattern of normalizedPatterns) {
		const patternWithAnyPrefix = pattern.includes('/') || pattern.startsWith('**/') ? pattern : `**/${pattern}`
		for (const candidate of candidates) {
			if (glob.match(pattern, candidate) || glob.match(patternWithAnyPrefix, candidate)) {
				return true
			}
		}
	}
	return false
}

const clipLine = (text: string) => text.length > GREP_MAX_LINE_CHARS
	? `${text.slice(0, GREP_MAX_LINE_CHARS)}… [line truncated: ${text.length} chars total]`
	: text

/** The matched lines (1-based) with the requested context. Search ranges are 0-based, context lines 1-based. */
const contentLinesOf = (matches: readonly ITextSearchMatch[], all: readonly ITextSearchResult[], beforeContext: number, afterContext: number): GrepContentLine[] => {
	const lines = new Map<number, GrepContentLine>()
	const spans: { start: number; end: number }[] = []
	for (const match of matches) {
		const ranges = match.rangeLocations.map(location => location.source)
		if (ranges.length === 0) continue
		const start = Math.min(...ranges.map(range => range.startLineNumber)) + 1
		const text = match.previewText.replace(/\r?\n$/, '').split(/\r?\n/)
		text.forEach((line, i) => lines.set(start + i, { lineNumber: start + i, text: clipLine(line), isMatch: true }))
		spans.push({ start, end: start + text.length - 1 })
	}
	if (beforeContext > 0 || afterContext > 0) {
		for (const result of all) {
			if (resultIsMatch(result) || lines.has(result.lineNumber)) continue
			if (spans.some(({ start, end }) => result.lineNumber >= start - beforeContext && result.lineNumber <= end + afterContext)) {
				lines.set(result.lineNumber, { lineNumber: result.lineNumber, text: clipLine(result.text.replace(/\r$/, '')), isMatch: false })
			}
		}
	}
	return [...lines.values()].sort((a, b) => a.lineNumber - b.lineNumber)
}

export type GrepSelection = {
	results: GrepFileResult[];
	totalMatchCount: number;
	shownMatchCount: number;
	totalFileCount: number;
	/** More matches (content) or files (other modes) exist past this window. */
	hasMore: boolean;
}

/** Apply offset/head_limit to raw search results: matches in content mode, files in the other modes. */
export const selectGrepResults = (
	files: readonly { uri: URI; results: readonly ITextSearchResult[] }[],
	{ outputMode, headLimit, offset, beforeContext, afterContext }: Pick<BuiltinToolCallParams['Grep'], 'outputMode' | 'offset' | 'beforeContext' | 'afterContext'> & { headLimit: number },
): GrepSelection => {
	const matched = files
		.map(file => ({ ...file, matches: file.results.filter(resultIsMatch) }))
		.filter(file => file.matches.length > 0)
		.sort((a, b) => a.uri.path < b.uri.path ? -1 : a.uri.path > b.uri.path ? 1 : 0) // stable paging
	const totalMatchCount = matched.reduce((total, file) => total + file.matches.length, 0)
	const totalFileCount = matched.length

	if (outputMode !== 'content') {
		const shown = matched.slice(offset, offset + headLimit)
		return {
			results: shown.map(file => ({ uri: file.uri, matchCount: file.matches.length })),
			totalMatchCount,
			shownMatchCount: shown.reduce((total, file) => total + file.matches.length, 0),
			totalFileCount,
			hasMore: totalFileCount > offset + shown.length,
		}
	}

	const results: GrepFileResult[] = []
	let skip = offset
	let remaining = headLimit
	let chars = 0
	for (const file of matched) {
		if (remaining <= 0 || chars >= GREP_MAX_OUTPUT_CHARS) break
		if (skip >= file.matches.length) {
			skip -= file.matches.length
			continue
		}
		const selected: ITextSearchMatch[] = []
		for (const match of file.matches.slice(skip, skip + remaining)) {
			if (chars >= GREP_MAX_OUTPUT_CHARS) break
			chars += Math.min(match.previewText.length, GREP_MAX_LINE_CHARS)
			selected.push(match)
		}
		skip = 0
		remaining -= selected.length
		results.push({ uri: file.uri, matchCount: file.matches.length, lines: contentLinesOf(selected, file.results, beforeContext, afterContext) })
	}
	const shownMatchCount = Math.max(0, headLimit - remaining)
	return { results, totalMatchCount, shownMatchCount, totalFileCount, hasMore: totalMatchCount > offset + shownMatchCount }
}

export const formatGrepOutput = (results: GrepFileResult[], outputMode: GrepOutputMode, truncated: boolean) => {
	let output = ''
	if (outputMode === 'files_with_matches') {
		output = results.map(result => result.uri.fsPath).join('\n')
	} else if (outputMode === 'count') {
		output = results.map(result => `${result.uri.fsPath}:${result.matchCount}`).join('\n')
	} else {
		output = results.map(result => {
			const lines = result.lines ?? []
			if (lines.length === 0) return result.uri.fsPath
			const formatted: string[] = [result.uri.fsPath]
			const hasContext = lines.some(line => !line.isMatch)
			let previous = lines[0].lineNumber
			for (const line of lines) {
				// Like ripgrep: separate blocks of context that do not touch.
				if (hasContext && line.lineNumber > previous + 1) formatted.push('--')
				formatted.push(`${line.lineNumber}${line.isMatch ? ':' : '-'}${line.text}`)
				previous = line.lineNumber
			}
			return formatted.join('\n')
		}).join('\n\n')
	}

	if (!output) {
		if (truncated) {
			return 'Results truncated; narrow the search or use offset/head_limit to page through more results.'
		}
		return 'No matches found.'
	}
	if (truncated) output += '\n\nResults truncated; narrow the search or use offset/head_limit to page through more results.'
	return output
}

export const validateGrepToolParams = (params: RawToolParamsObj, roots: readonly ToolPathRoot[] = []): BuiltinToolCallParams['Grep'] => {
	const pattern = validateStr('pattern', params.pattern)
	if (!pattern) {
		throw new Error('Invalid LLM output format: pattern must be a non-empty string.')
	}

	const path = isFalsy(params.path) ? null : resolveToolPath(params.path, 'path', roots)
	const glob = validateOptionalStr('glob', params.glob)
	const outputMode = validateGrepOutputMode(params.output_mode)
	// Ripgrep: when -C is set, -B and -A are ignored.
	const context = validateNonNegativeInteger('-C', params['-C'], { default: null })
	let beforeContext: number
	let afterContext: number
	if (context !== null) {
		beforeContext = context
		afterContext = context
	} else {
		beforeContext = validateNonNegativeInteger('-B', params['-B'], { default: 0 }) ?? 0
		afterContext = validateNonNegativeInteger('-A', params['-A'], { default: 0 }) ?? 0
	}
	const caseInsensitive = validateBoolean(params['-i'], { default: false })
	const type = validateOptionalStr('type', params.type)?.trim().toLowerCase() ?? null
	if (type && !grepTypeGlobMap[type]) {
		throw new Error(`Unsupported Grep type "${type}". Supported common types: ${Object.keys(grepTypeGlobMap).sort().join(', ')}.`)
	}

	if (Math.max(beforeContext, afterContext) > GREP_MAX_CONTEXT_LINES) {
		throw new Error(`Invalid context: at most ${GREP_MAX_CONTEXT_LINES} lines before and after each match. Use Read to see more of a file.`)
	}

	const headLimit = validateNonNegativeInteger('head_limit', params.head_limit, { default: null })
	const offset = validateNonNegativeInteger('offset', params.offset, { default: 0 }) ?? 0
	const multiline = validateBoolean(params.multiline, { default: false })

	return { pattern, path, glob, outputMode, beforeContext, afterContext, caseInsensitive, type, headLimit, offset, multiline }
}
