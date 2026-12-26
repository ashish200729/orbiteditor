/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

export type StrReplacePlan = {
	/** The text to search for, exactly as it appears in the (LF-normalized) file. */
	oldString: string;
	newString: string;
	occurrences: number;
	newContent: string;
};

const MAX_SNIPPET_CHARS = 2_000;
const toLF = (text: string) => text.replace(/\r\n?/g, '\n');

/** Offsets of every non-overlapping occurrence. */
function findAll(content: string, search: string): number[] {
	const offsets: number[] = [];
	for (let at = content.indexOf(search); at !== -1; at = content.indexOf(search, at + search.length)) {
		offsets.push(at);
	}
	return offsets;
}

/** 1-based line numbers of ascending offsets. */
function lineNumbersAt(content: string, offsets: readonly number[]): number[] {
	const result: number[] = [];
	let line = 1;
	let at = 0;
	for (const offset of offsets) {
		for (; at < offset; at++) {
			if (content.charCodeAt(at) === 10) {
				line++;
			}
		}
		result.push(line);
	}
	return result;
}

/** Read prefixes each line with `12|`. Models sometimes paste that prefix back into old_string. */
function stripLineNumberPrefixes(text: string): string | undefined {
	const lines = text.split('\n');
	return lines.every(line => /^\s*\d+\|/.test(line))
		? lines.map(line => line.replace(/^\s*\d+\|/, '')).join('\n')
		: undefined;
}

/** Collapses the differences a model cannot see in its own output: whitespace runs and smart punctuation. */
const looseLine = (line: string) => line
	.replace(/[\u2018\u2019]/g, '\'')
	.replace(/[\u201c\u201d]/g, '"')
	.replace(/[\u2013\u2014]/g, '-')
	.replace(/\s+/g, ' ')
	.trim();

function snippet(lines: readonly string[]): string {
	const text = lines.join('\n');
	return text.length > MAX_SNIPPET_CHARS ? `${text.slice(0, MAX_SNIPPET_CHARS)}\n...` : text;
}

/** Explains a failed match so that the model can correct old_string without guessing. */
function describeMismatch(content: string, oldString: string): string {
	const fileLines = content.split('\n');
	const looseFile = fileLines.map(looseLine);
	const wanted = oldString.split('\n').map(looseLine);
	while (wanted.length && !wanted[0]) { wanted.shift(); }
	while (wanted.length && !wanted[wanted.length - 1]) { wanted.pop(); }
	if (!wanted.length) {
		return 'old_string contains only whitespace. Include the surrounding code.';
	}

	const starts: number[] = [];
	for (let i = 0; i + wanted.length <= looseFile.length && starts.length < 5; i++) {
		if (wanted.every((line, j) => looseFile[i + j] === line)) {
			starts.push(i);
		}
	}
	if (starts.length > 0) {
		const start = starts[0];
		return `The text exists at line ${start + 1}, but its whitespace, indentation or quotes differ from old_string. Retry with the exact text from the file:\n\`\`\`\n${snippet(fileLines.slice(start, start + wanted.length))}\n\`\`\``;
	}

	// Anchor on the longest line of old_string that occurs in the file: short lines like `}` match everywhere.
	const anchor = wanted
		.map((line, index) => ({ line, index, at: line.length > 3 ? looseFile.indexOf(line) : -1 }))
		.filter(candidate => candidate.at !== -1)
		.sort((a, b) => b.line.length - a.line.length)[0];
	if (anchor) {
		const start = Math.max(0, anchor.at - anchor.index);
		return `Part of it was found near line ${anchor.at + 1}, but the rest differs. The file currently contains:\n\`\`\`\n${snippet(fileLines.slice(start, start + wanted.length + 2))}\n\`\`\``;
	}
	return 'No similar text was found. The file may have changed: Read it again and copy old_string from the result.';
}

/**
 * Work out the edit for a StrReplace call without touching the file. `content` may use any line ending;
 * the plan is always LF, which is how the editor model compares text. Throws an error that tells the
 * model how to correct itself.
 */
export function planStrReplace(rawContent: string, rawOld: string, rawNew: string, replaceAll: boolean, fileLabel: string): StrReplacePlan {
	const content = toLF(rawContent);
	let oldString = toLF(rawOld);
	let newString = toLF(rawNew);
	if (!oldString) {
		throw new Error('StrReplace: old_string must not be empty. To create or overwrite a file, use Write.');
	}
	if (oldString === newString) {
		throw new Error('StrReplace: old_string and new_string must be different.');
	}

	let offsets = findAll(content, oldString);
	if (offsets.length === 0) {
		const unprefixed = stripLineNumberPrefixes(oldString);
		if (unprefixed) {
			const found = findAll(content, unprefixed);
			if (found.length > 0) {
				offsets = found;
				oldString = unprefixed;
				newString = stripLineNumberPrefixes(newString) ?? newString;
			}
		}
	}
	if (offsets.length === 0) {
		throw new Error(`StrReplace: old_string was not found in ${fileLabel}. ${describeMismatch(content, oldString)}`);
	}
	if (offsets.length > 1 && !replaceAll) {
		const lines = lineNumbersAt(content, offsets.slice(0, 10));
		throw new Error(`StrReplace: old_string matches ${offsets.length} places in ${fileLabel} (lines ${lines.join(', ')}${offsets.length > 10 ? ', ...' : ''}). Add surrounding lines to make it unique, or set replace_all to true.`);
	}

	// Plain concatenation: String.replace would expand `$&` and friends in the replacement.
	const newContent = content.split(oldString).join(newString);
	return { oldString, newString, occurrences: offsets.length, newContent };
}
