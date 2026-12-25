/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

/** An edit in the coordinates of the text before it, as offsets. */
export type OffsetChange = { offset: number, length: number, text: string }

const WORD = /[\w$]/
const IDENTIFIER = /^[A-Za-z_$][\w$]*$/
const DECLARES = /\b(?:const|let|var|function|class|interface|type|enum|struct|trait|def|fn|func|val|namespace|module)\s+$/

const wordAt = (text: string, offset: number) => {
	let start = offset, end = offset
	while (start > 0 && WORD.test(text[start - 1])) start -= 1
	while (end < text.length && WORD.test(text[end])) end += 1
	return { start, end, word: text.slice(start, end) }
}

/**
 * Notices that the user is renaming something, to suggest the same rename at its other occurrences. Only when the name was
 * changed where it is declared, or in the same way twice: one changed use says nothing about the others.
 */
export class RenameTracker {
	/** The word being edited: where it starts, and what it was. */
	private _current: { start: number, from: string, isDeclaration: boolean } | null = null
	/** The rename before the current one. */
	private _last: { from: string, to: string } | null = null

	onChange(before: string, after: string, changes: readonly OffsetChange[]) {
		if (changes.length !== 1) { this._reset(); return }
		const { offset, length, text } = changes[0]
		const isInWord = /^[\w$]*$/.test(text) && /^[\w$]*$/.test(before.slice(offset, offset + length))
		const old = wordAt(before, offset)
		if (!isInWord || offset + length > old.end) { this._settle(before); this._reset(); return }

		const continues = this._current && this._current.start === old.start
		if (!continues) {
			this._settle(before)
			if (!IDENTIFIER.test(old.word)) { this._current = null; return }
			const lineStart = before.lastIndexOf('\n', old.start - 1) + 1
			this._current = { start: old.start, from: old.word, isDeclaration: DECLARES.test(before.slice(lineStart, old.start)) }
		}
		if (wordAt(after, offset).start !== this._current!.start) this._reset() // it was joined with another word, or deleted
	}

	/** The user moved on from the current word. */
	private _settle(text: string) {
		if (!this._current) return
		const { from, start } = this._current
		const to = wordAt(text, start).word
		if (from !== to && IDENTIFIER.test(to)) this._last = { from, to }
	}
	private _reset() { this._current = null }

	/** The rename to go on with, given the text now. */
	private _rename(text: string): { from: string, to: string } | null {
		if (!this._current) return null
		const { from, start, isDeclaration } = this._current
		const { word: to, start: start2 } = wordAt(text, start)
		if (start2 !== start || to === from || from.length < 2 || !IDENTIFIER.test(to)) return null
		const isRepeated = this._last?.from === from && this._last.to === to
		return isDeclaration || isRepeated ? { from, to } : null
	}

	/** The user does not want this suggestion. */
	dismiss() { this._reset(); this._last = null }

	/** The next place to rename, looking down from the cursor first. `isCode` tells names from words in strings and comments. */
	next(text: string, cursor: number, isCode: (offset: number) => boolean = () => true): { from: string, to: string, offset: number } | null {
		const rename = this._rename(text)
		if (!rename) return null
		const { from, to } = rename
		const re = new RegExp(`(?<![\\w$.])${from.replace(/\$/g, '\\$')}(?![\\w$])`, 'g')
		let first: number | null = null
		for (let m = re.exec(text); m; m = re.exec(text)) {
			if (!isCode(m.index)) continue
			if (m.index >= cursor) return { from, to, offset: m.index }
			first ??= m.index
		}
		return first === null ? null : { from, to, offset: first }
	}
}
