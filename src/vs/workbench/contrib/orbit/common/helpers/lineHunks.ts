/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import { DateTimeout } from '../../../../../editor/common/diff/defaultLinesDiffComputer/algorithms/diffAlgorithm.js';
import { MyersDiffAlgorithm } from '../../../../../editor/common/diff/defaultLinesDiffComputer/algorithms/myersDiffAlgorithm.js';
import { optimizeSequenceDiffs, removeVeryShortMatchingLinesBetweenDiffs } from '../../../../../editor/common/diff/defaultLinesDiffComputer/heuristicSequenceOptimizations.js';
import { LineSequence } from '../../../../../editor/common/diff/defaultLinesDiffComputer/lineSequence.js';

/*
 * The line arithmetic behind reviewing AI edits. Everything here is pure, and works on arrays of lines
 * that were split on '\n' (so a trailing newline shows up as a last, empty line and no byte is lost).
 */

export const splitLines = (text: string): string[] => text.split('\n')
export const joinLines = (lines: readonly string[]): string => lines.join('\n')
/** VS Code models treat `\r\n`, `\r` and `\n` all as line breaks, so text we compare against a model must too. */
export const toLF = (text: string): string => text.includes('\r') ? text.replace(/\r\n|\r/g, '\n') : text

/** Lines [origStart, origStart + origCount) of the baseline became lines [newStart, newStart + newCount) of the file. 1-indexed. */
export type Hunk = { origStart: number; origCount: number; newStart: number; newCount: number }

/** An edit to a file, in the coordinates of the file just before the edit. 1-indexed, `text` uses '\n'. */
export type TextChange = { startLine: number; startColumn: number; endLine: number; endColumn: number; text: string }

export type LineRange = { startLine: number; endLine: number }


const commonPrefixLength = (a: readonly string[], b: readonly string[]) => {
	const max = Math.min(a.length, b.length)
	let i = 0
	while (i < max && a[i] === b[i]) i += 1
	return i
}
const commonSuffixLength = (a: readonly string[], b: readonly string[], prefix: number) => {
	const max = Math.min(a.length, b.length) - prefix
	let i = 0
	while (i < max && a[a.length - 1 - i] === b[b.length - 1 - i]) i += 1
	return i
}

/**
 * Line diff. Lines outside the returned hunks are always identical. A diff that takes longer than
 * `timeoutMs` comes back as one large hunk, so a huge rewrite cannot freeze the editor.
 */
export const computeHunks = (origLines: readonly string[], newLines: readonly string[], timeoutMs = 300): Hunk[] => {
	const prefix = commonPrefixLength(origLines, newLines)
	if (prefix === origLines.length && prefix === newLines.length) return []
	const suffix = commonSuffixLength(origLines, newLines, prefix)

	// keep some equal lines around the change, so hunks can still be shifted to a natural boundary
	const CONTEXT = 32
	const start = Math.max(0, prefix - CONTEXT)
	const end = Math.max(0, suffix - CONTEXT)
	const a = origLines.slice(start, origLines.length - end)
	const b = newLines.slice(start, newLines.length - end)

	const idOfLine = new Map<string, number>()
	const hash = (line: string) => {
		let id = idOfLine.get(line)
		if (id === undefined) { id = idOfLine.size; idOfLine.set(line, id) }
		return id
	}
	const seqA = new LineSequence(a.map(hash), a)
	const seqB = new LineSequence(b.map(hash), b)
	let diffs = new MyersDiffAlgorithm().compute(seqA, seqB, new DateTimeout(timeoutMs)).diffs
	diffs = optimizeSequenceDiffs(seqA, seqB, diffs)
	diffs = removeVeryShortMatchingLinesBetweenDiffs(seqA, seqB, diffs)

	return diffs.map(d => ({
		origStart: start + d.seq1Range.start + 1,
		origCount: d.seq1Range.length,
		newStart: start + d.seq2Range.start + 1,
		newCount: d.seq2Range.length,
	}))
}

/** The baseline after accepting `hunk`. */
export const acceptHunk = (origLines: readonly string[], newLines: readonly string[], hunk: Hunk): string[] => [
	...origLines.slice(0, hunk.origStart - 1),
	...newLines.slice(hunk.newStart - 1, hunk.newStart - 1 + hunk.newCount),
	...origLines.slice(hunk.origStart - 1 + hunk.origCount),
]

/** The file after rejecting `hunk`. */
export const rejectHunk = (origLines: readonly string[], newLines: readonly string[], hunk: Hunk): string[] => [
	...newLines.slice(0, hunk.newStart - 1),
	...origLines.slice(hunk.origStart - 1, hunk.origStart - 1 + hunk.origCount),
	...newLines.slice(hunk.newStart - 1 + hunk.newCount),
]

/** Reverts the edit zones of a file, giving the baseline of the whole file. Zones must not overlap. */
export const wholeFileBaseline = (fileLines: readonly string[], zones: readonly (LineRange & { originalCode: string })[]): string[] => {
	const res = [...fileLines]
	for (const zone of [...zones].sort((z1, z2) => z2.startLine - z1.startLine)) {
		res.splice(zone.startLine - 1, zone.endLine - zone.startLine + 1, ...splitLines(zone.originalCode))
	}
	return res
}

/** The edits that turn `oldLines` into `newLines` by only touching the lines that differ. Sorted, not overlapping, in the coordinates of `oldLines`. */
export const editsBetween = (oldLines: readonly string[], newLines: readonly string[], hunks: readonly Hunk[] = computeHunks(oldLines, newLines)): TextChange[] => hunks.map((h): TextChange => {
	const text = joinLines(newLines.slice(h.newStart - 1, h.newStart - 1 + h.newCount))
	const firstOld = h.origStart, lastOld = h.origStart + h.origCount - 1
	const endColOf = (line: number) => oldLines[line - 1].length + 1

	if (h.origCount > 0 && h.newCount > 0) {
		return { startLine: firstOld, startColumn: 1, endLine: lastOld, endColumn: endColOf(lastOld), text }
	}
	// insertion
	if (h.origCount === 0) {
		if (firstOld <= oldLines.length) return { startLine: firstOld, startColumn: 1, endLine: firstOld, endColumn: 1, text: text + '\n' }
		const last = oldLines.length
		return { startLine: last, startColumn: endColOf(last), endLine: last, endColumn: endColOf(last), text: '\n' + text }
	}
	// deletion: take the line break after the lines with them, or the one before when they end the file
	if (lastOld < oldLines.length) return { startLine: firstOld, startColumn: 1, endLine: lastOld + 1, endColumn: 1, text: '' }
	return { startLine: firstOld - 1, startColumn: endColOf(firstOld - 1), endLine: lastOld, endColumn: endColOf(lastOld), text: '' }
})

/** Where the lines of `range` are after `change`. A range always keeps at least one line. */
export const realignRange = (range: LineRange, change: Pick<TextChange, 'startLine' | 'endLine' | 'text'>): LineRange => {
	const newHeight = splitLines(change.text).length
	const delta = newHeight - (change.endLine - change.startLine + 1)

	if (range.endLine < change.startLine) return range // change is below
	if (change.endLine < range.startLine) return { startLine: range.startLine + delta, endLine: range.endLine + delta } // change is above

	// they overlap: the new range covers the changed lines and whatever remains of the old range
	const startLine = Math.min(range.startLine, change.startLine)
	const endLine = Math.max(range.endLine, change.endLine) + delta
	if (range.startLine < change.startLine || change.endLine < range.endLine) return { startLine, endLine: Math.max(startLine, endLine) }
	return { startLine: change.startLine, endLine: change.startLine + newHeight - 1 }
}

export type BaselineState = { baseline: string[]; hunks: Hunk[] }

/**
 * Applies `change` to the file that `state` describes. Text typed outside every hunk is the user's own, so it
 * also goes into the baseline: it never shows up as an AI change and survives "undo all". A change that
 * touches a hunk becomes part of that hunk and leaves the baseline alone.
 */
export const applyUserChange = (state: BaselineState, change: TextChange): BaselineState => {
	const { baseline, hunks } = state
	const { startLine, startColumn, endLine, endColumn, text } = change
	const newParts = splitLines(text)
	const delta = newParts.length - 1 - (endLine - startLine)

	/** baseline line that shows the unchanged file line `line` */
	const origLineOf = (line: number) => {
		let offset = 0
		for (const h of hunks) {
			if (h.newStart + h.newCount > line) break
			offset += h.origCount - h.newCount
		}
		return line + offset
	}
	const isInHunk = (line: number) => hunks.some(h => line >= h.newStart && line < h.newStart + h.newCount)

	// the file lines whose content really changes, [first, last]; empty when whole lines are inserted before `first`
	let first = startLine, last = endLine
	let insertedLines: string[] | null = null // set when the change only replaces whole lines
	if (startColumn === 1 && endColumn === 1 && (text.endsWith('\n') || (text === '' && endLine > startLine))) {
		last = endLine - 1
		insertedLines = newParts.slice(0, -1)
	}
	else if ((text.startsWith('\n') || (text === '' && endLine > startLine))
		&& !isInHunk(startLine) && startColumn === (baseline[origLineOf(startLine) - 1]?.length ?? -1) + 1
		&& (startLine === endLine || (!isInHunk(endLine) && endColumn === (baseline[origLineOf(endLine) - 1]?.length ?? -1) + 1))) {
		first = startLine + 1
		insertedLines = newParts.slice(1)
	}

	const isInsertion = last < first // whole lines inserted before `first`
	const touched = hunks.filter(h => {
		const hunkEnd = h.newStart + h.newCount // exclusive
		if (isInsertion) return h.newStart < first && first < hunkEnd
		if (h.newCount === 0) return first < h.newStart && h.newStart <= last
		return first < hunkEnd && h.newStart <= last
	})

	if (touched.length === 0) {
		const origFirst = isInsertion
			// at the border of a hunk, a line typed below it belongs below it in the baseline too
			? (first > 1 ? (isInHunk(first - 1) ? origEndOfHunkAt(hunks, first - 1) : origLineOf(first - 1) + 1) : 1)
			: origLineOf(first)
		const origCount = last - first + 1
		let replacement = insertedLines
		if (replacement === null) {
			const before = baseline[origFirst - 1] ?? '', after = baseline[origFirst - 1 + origCount - 1] ?? ''
			replacement = splitLines(before.slice(0, startColumn - 1) + text + after.slice(endColumn - 1))
		}
		return {
			baseline: [...baseline.slice(0, origFirst - 1), ...replacement, ...baseline.slice(origFirst - 1 + origCount)],
			hunks: hunks.map(h => h.origStart >= origFirst + origCount && h.newStart >= first + origCount
				? { ...h, origStart: h.origStart + delta, newStart: h.newStart + delta } : h),
		}
	}

	return { baseline, hunks: growHunks(hunks, touched, first, last, delta) }
}

const origEndOfHunkAt = (hunks: readonly Hunk[], line: number) => {
	const h = hunks.find(h => line >= h.newStart && line < h.newStart + h.newCount)!
	return h.origStart + h.origCount
}

const growHunks = (hunks: readonly Hunk[], touched: readonly Hunk[], first: number, last: number, delta: number): Hunk[] => {
	const h0 = touched[0], h1 = touched[touched.length - 1]
	const newStart = Math.min(first, h0.newStart)
	const newEnd = Math.max(last + 1, h1.newStart + h1.newCount) // exclusive
	const origStart = h0.origStart - (h0.newStart - newStart)
	const origEnd = h1.origStart + h1.origCount + (newEnd - (h1.newStart + h1.newCount)) // exclusive
	const merged: Hunk = { origStart, origCount: origEnd - origStart, newStart, newCount: newEnd - newStart + delta }
	const res: Hunk[] = []
	for (const h of hunks) {
		if (h === h0) res.push(merged)
		else if (touched.includes(h)) continue
		else if (h.newStart >= newEnd) res.push({ ...h, newStart: h.newStart + delta })
		else res.push(h)
	}
	return res
}

/**
 * What to show while a model is still writing the replacement of `origLines`: the text so far, then the original
 * lines it has not reached yet.
 */
export const streamedText = (origLines: readonly string[], textSoFar: string): string => {
	if (!textSoFar) return joinLines(origLines)
	const soFar = splitLines(textSoFar)
	const hunks = computeHunks(origLines, soFar)
	const last = hunks[hunks.length - 1]
	// while the model repeats the original, the last hunk is the part of the original it has not written yet
	if (!last || last.origStart + last.origCount - 1 < origLines.length) return textSoFar
	const written = soFar[soFar.length - 1] === '' ? soFar.slice(0, -1) : soFar // a line that has just been started has nothing to show yet
	return joinLines([...written, ...origLines.slice(last.origStart - 1)])
}
