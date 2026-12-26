/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

/** What the shell integration scripts report between pieces of terminal output (OSC 633 and 133). */
export type ShellMark =
	| { type: 'data'; data: string }
	/** The prompt is drawn and the shell reads input. */
	| { type: 'promptReady' }
	/** The shell wants another line: an open quote, heredoc or block. */
	| { type: 'continuation' }
	| { type: 'executed' }
	| { type: 'finished'; exitCode: number | undefined }
	| { type: 'cwd'; cwd: string };

const MARK_RE = /\x1b\](?:633|133);([A-Z])(?:;([^\x07\x1b]*))?(?:\x07|\x1b\\)/g;
const PARTIAL_MARK_RE = /\x1b(?:\](?:[136]{0,3}(?:;[^\x07\x1b]{0,4096}(?:\x1b)?)?)?)?$/;

/** Splits a terminal stream into output and shell integration marks. Marks may span chunks. */
export class ShellMarkParser {
	private pending = '';
	/** True once the shell has sent any mark. */
	hasIntegration = false;

	push(chunk: string): ShellMark[] {
		let input = this.pending + chunk;
		this.pending = '';
		const partial = PARTIAL_MARK_RE.exec(input);
		if (partial) {
			this.pending = partial[0];
			input = input.slice(0, partial.index);
		}

		const marks: ShellMark[] = [];
		let at = 0;
		const data = (end: number) => {
			if (end > at) { marks.push({ type: 'data', data: input.slice(at, end) }); }
		};
		for (const match of input.matchAll(MARK_RE)) {
			this.hasIntegration = true;
			data(match.index);
			at = match.index + match[0].length;
			const value = match[2] ?? '';
			switch (match[1]) {
				case 'B': marks.push({ type: 'promptReady' }); break;
				case 'F': marks.push({ type: 'continuation' }); break;
				case 'C': marks.push({ type: 'executed' }); break;
				case 'D': marks.push({ type: 'finished', exitCode: /^-?\d+/.test(value) ? parseInt(value, 10) : undefined }); break;
				case 'P': if (value.startsWith('Cwd=')) { marks.push({ type: 'cwd', cwd: unescapeValue(value.slice(4)) }); } break;
			}
		}
		data(input.length);
		return marks;
	}
}

const unescapeValue = (value: string) => value.replace(/\\(?:\\|x([0-9a-f]{2}))/gi, (_, hex?: string) => hex ? String.fromCharCode(parseInt(hex, 16)) : '\\');

/** Keeps the start and the end of a stream and forgets the middle, so a chatty command cannot exhaust memory. */
export class HeadTailBuffer {
	private head = '';
	private tail = '';
	private dropped = 0;

	constructor(private readonly halfSize: number) { }

	push(data: string): void {
		if (this.head.length < this.halfSize) {
			const room = this.halfSize - this.head.length;
			this.head += data.slice(0, room);
			data = data.slice(room);
		}
		this.tail += data;
		if (this.tail.length > 2 * this.halfSize) {
			this.dropped += this.tail.length - this.halfSize;
			this.tail = this.tail.slice(-this.halfSize);
		}
	}

	/** The recent part of the stream, for pattern matching. */
	recent(chars: number): string {
		return (this.tail.length >= chars ? this.tail : this.head + this.tail).slice(-chars);
	}

	render(maxChars: number): string {
		if (this.dropped === 0) {
			return shortenMiddle(renderTerminalOutput(this.head + this.tail), maxChars);
		}
		// Resume at a line start: the cut may be inside an escape sequence.
		const tail = this.tail.slice(this.tail.indexOf('\n') + 1);
		return shortenMiddle(renderTerminalOutput(this.head), maxChars / 2, 'head')
			+ `\n\n... [${this.dropped} more characters were not kept] ...\n\n`
			+ shortenMiddle(renderTerminalOutput(tail), maxChars / 2, 'tail');
	}
}

function shortenMiddle(text: string, maxChars: number, keep: 'both' | 'head' | 'tail' = 'both'): string {
	if (text.length <= maxChars) { return text; }
	if (keep === 'head') { return text.slice(0, maxChars); }
	if (keep === 'tail') { return text.slice(-maxChars); }
	const half = Math.floor(maxChars / 2);
	return `${text.slice(0, half)}\n\n... [${text.length - 2 * half} characters left out. Pipe the command through grep, head or tail to see a specific part.] ...\n\n${text.slice(-half)}`;
}

const TOKEN_RE = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[([0-9;:?<=>!]*)[ -/]*([@-~])|\x1b[P^_][^\x1b]*\x1b\\|\x1b[ -/]*[0-~]|[\x00-\x1f\x7f]/g;
const MAX_CURSOR_UP = 200;

/**
 * The text a user would see: colors removed, and redrawn lines (progress bars, spinners) reduced to
 * their final state. Follows cursor moves within the output, which is all that build tools use.
 */
export function renderTerminalOutput(raw: string): string {
	const lines: string[] = [''];
	let row = 0;
	let column = 0;
	const write = (text: string) => {
		const line = lines[row];
		if (column === line.length) {
			lines[row] = line + text;
		} else {
			lines[row] = line.slice(0, column).padEnd(column) + text + line.slice(column + text.length);
		}
		column += text.length;
	};

	let at = 0;
	for (const match of raw.matchAll(TOKEN_RE)) {
		if (match.index > at) { write(raw.slice(at, match.index)); }
		at = match.index + match[0].length;
		const token = match[0];
		if (token === '\n') {
			row++;
			if (row === lines.length) { lines.push(''); }
			column = 0;
		} else if (token === '\r') {
			column = 0;
		} else if (token === '\b') {
			column = Math.max(0, column - 1);
		} else if (token === '\t') {
			write('\t');
		} else if (match[2] !== undefined) {
			const count = parseInt(match[1], 10) || 0;
			const line = lines[row];
			switch (match[2]) {
				case 'A': row = Math.max(0, row - Math.min(count || 1, MAX_CURSOR_UP)); break;
				case 'B': row = Math.min(lines.length - 1, row + (count || 1)); break;
				case 'C': column = Math.min(column + (count || 1), 1_000); break;
				case 'D': column = Math.max(0, column - (count || 1)); break;
				case 'E': row = Math.min(lines.length - 1, row + (count || 1)); column = 0; break;
				case 'F': row = Math.max(0, row - Math.min(count || 1, MAX_CURSOR_UP)); column = 0; break;
				case 'G': column = Math.min(Math.max(0, (count || 1) - 1), 1_000); break;
				case 'K': lines[row] = count === 0 ? line.slice(0, column) : count === 1 ? ' '.repeat(Math.min(column, line.length)) + line.slice(column) : ''; break;
				case 'J': if (count === 0) { lines.length = row + 1; lines[row] = line.slice(0, column); } break;
			}
		}
	}
	if (at < raw.length) { write(raw.slice(at)); }
	return lines.map(line => line.trimEnd()).join('\n').replace(/^\n+|\n+$/g, '');
}

/** True when the last line asks something, which nobody can answer: `Continue? (y/N)`, `Password:`. */
export function looksLikeInteractivePrompt(output: string): boolean {
	const lastLine = output.trimEnd().split('\n').pop()?.trim() ?? '';
	return lastLine.length > 0 && lastLine.length < 200
		&& /(?:\?|\[[yn]\/[yn]\]|\([yn]\/[yn]\)|\(yes\/no.*\)|(?:password|passphrase|username|login|token)[^:]*:|press (?:any key|enter)[^:]*[:.]*|--more--|\(END\)|>\s*)$/i.test(lastLine);
}

/** Shells without bracketed paste run a multi-line command line by line. Turn it into one line for them. */
export function toSingleLineCommand(command: string, shellType: string | undefined): string {
	if (!command.includes('\n')) { return command; }
	switch (shellType) {
		case 'pwsh':
		case 'powershell':
			return `Invoke-Expression "${command.replace(/[`"$]/g, '`$&').replace(/\r?\n/g, '`n')}"`;
		case 'cmd':
		case 'fish':
			return command;
		default:
			return `eval $'${command.replace(/[\\']/g, '\\$&').replace(/\r?\n/g, '\\n').replace(/\t/g, '\\t')}'`;
	}
}
