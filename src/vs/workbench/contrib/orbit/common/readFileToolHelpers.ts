/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import { URI } from '../../../../base/common/uri.js';
import { RawToolParamsObj } from './sendLLMMessageTypes.js';
import { resolveToolPath, ToolPathRoot } from './toolPathHelpers.js';

/** Default max lines when the model omits `limit`. */
export const READ_FILE_DEFAULT_LIMIT = 2000;

/** Files above this size are read as a stream, keeping only the requested lines in memory. */
export const READ_FILE_STREAM_BYTES = 10 * 1024 * 1024;

/** Refuse to base64 an image larger than this straight into context. */
export const READ_IMAGE_MAX_BYTES = 5 * 1024 * 1024;

/** Refuse to extract text from a PDF larger than this. */
export const READ_PDF_MAX_BYTES = 20 * 1024 * 1024;

/** Truncate any single line longer than this many characters. */
export const READ_FILE_MAX_LINE_LENGTH = 2000;

/** Cap on total characters returned from a single Read call. */
export const READ_FILE_MAX_TOTAL_CHARS = 100_000;

/** Number of leading bytes sniffed for NUL bytes to detect binary files. */
const BINARY_SNIFF_BYTES = 8192;

/** Detects binary content by sniffing the leading bytes for a NUL byte. */
export const looksLikeBinary = (bytes: Uint8Array): boolean => {
	const end = Math.min(bytes.length, BINARY_SNIFF_BYTES);
	for (let i = 0; i < end; i++) {
		if (bytes[i] === 0) {
			return true;
		}
	}
	return false;
};

/** TextDecoder label for the bytes, or undefined when they are not text. `isPartial`: more bytes follow. */
export const detectTextEncoding = (bytes: Uint8Array, isPartial = false): 'utf-8' | 'utf-16le' | 'utf-16be' | 'windows-1252' | undefined => {
	if (bytes[0] === 0xFF && bytes[1] === 0xFE) { return 'utf-16le'; }
	if (bytes[0] === 0xFE && bytes[1] === 0xFF) { return 'utf-16be'; }
	if (looksLikeBinary(bytes)) { return undefined; }
	try {
		// `stream` tolerates a character that is cut off at the end.
		new TextDecoder('utf-8', { fatal: true }).decode(bytes, { stream: isPartial });
		return 'utf-8';
	} catch {
		return 'windows-1252';
	}
};

/** Decodes file bytes the way an editor would (the BOM is dropped). Undefined when the file is binary. */
export const decodeFileText = (bytes: Uint8Array): string | undefined => {
	const encoding = detectTextEncoding(bytes);
	return encoding && new TextDecoder(encoding).decode(bytes);
};

export const READ_IMAGE_EXTENSIONS = new Set(['jpg', 'jpeg', 'png', 'gif', 'webp']);

export type ReadImageMime = 'image/jpeg' | 'image/png' | 'image/gif' | 'image/webp';

export const imageMimeFromExtension = (ext: string): ReadImageMime | undefined => {
	switch (ext) {
		case 'jpg':
		case 'jpeg':
			return 'image/jpeg';
		case 'png':
			return 'image/png';
		case 'gif':
			return 'image/gif';
		case 'webp':
			return 'image/webp';
		default:
			return undefined;
	}
};

export const fileExtensionFromUri = (uri: URI): string => {
	const match = uri.path.toLowerCase().match(/\.([a-z0-9]+)$/);
	return match?.[1] ?? '';
};

export type ReadToolValidatedParams = {
	uri: URI;
	offset: number;
	limit: number;
};

const isFalsy = (value: unknown) => !value || value === 'null' || value === 'undefined';

const parseInteger = (value: unknown, defaultValue: number): number => {
	if (typeof value === 'number' && Number.isInteger(value)) {
		return value;
	}
	if (isFalsy(value)) {
		return defaultValue;
	}
	if (typeof value === 'string') {
		const parsed = Number.parseInt(value, 10);
		if (Number.isInteger(parsed)) {
			return parsed;
		}
	}
	return defaultValue;
};

/**
 * Defense-in-depth against path traversal: reject a path that has a `..` segment
 * before it is resolved. A `..` that is merely part of a filename (`version..1.txt`)
 * is allowed. Shared by the Read, Write, StrReplace and Delete validators.
 */
export const assertNoParentTraversal = (rawPath: unknown): void => {
	if (typeof rawPath === 'string' && rawPath.split(/[\\/]+/).includes('..')) {
		throw new Error(`Invalid path: contains ".." segment. Refusing to access outside the workspace.`);
	}
};

export const validateReadToolParams = (params: RawToolParamsObj, roots: readonly ToolPathRoot[] = []): ReadToolValidatedParams => {
	const pathRaw = params.path ?? params.uri;
	if (pathRaw === null || pathRaw === undefined || pathRaw === '') {
		const receivedKeys = Object.keys(params).filter(k => params[k] !== undefined && params[k] !== null);
		throw new Error(`Invalid LLM output: path was null or missing. Received params: {${receivedKeys.join(', ')}}. The "path" parameter is required and must be a file path string.`);
	}
	if (typeof pathRaw !== 'string') {
		throw new Error(`Invalid LLM output format: path must be a string, but its type is "${typeof pathRaw}". Full value: ${JSON.stringify(pathRaw)}.`);
	}

	assertNoParentTraversal(pathRaw);
	const uri = resolveToolPath(pathRaw, 'path', roots);
	const offset = parseInteger(params.offset, 0);
	const limitRaw = params.limit;
	const limit = isFalsy(limitRaw) ? READ_FILE_DEFAULT_LIMIT : parseInteger(limitRaw, READ_FILE_DEFAULT_LIMIT);

	if (!Number.isInteger(limit) || limit < 1) {
		throw new Error(`Invalid 'limit': must be a positive integer`);
	}

	return { uri, offset, limit };
};

export type SliceFileLinesResult = {
	contentLines: string[];
	startLineIndex: number;
	endLineIndex: number;
	totalNumLines: number;
};

/**
 * Slice file lines using Read-tool offset/limit semantics.
 * - offset 0 (or omitted) → start at line 1
 * - positive offset → 1-indexed start line
 * - negative offset → count backwards from end (-1 = last line)
 */
export const sliceFileLines = (rawContent: string, offset: number, limit: number): SliceFileLinesResult => {
	if (rawContent.length === 0) {
		return { contentLines: [], startLineIndex: 0, endLineIndex: 0, totalNumLines: 0 };
	}

	const allLines = rawContent.split(/\r\n|\n|\r/);
	const totalNumLines = allLines.length;

	const startIdx = offset < 0
		? Math.max(0, totalNumLines + offset)
		: Math.max(0, offset === 0 ? 0 : offset - 1);
	const endIdx = Math.min(totalNumLines, startIdx + limit);

	const contentLines = capFileLines(allLines.slice(startIdx, endIdx));
	return {
		contentLines,
		startLineIndex: startIdx,
		endLineIndex: startIdx + contentLines.length,
		totalNumLines,
	};
};

/**
 * Cap per-line length and total characters, so that a minified or pathological file cannot dump
 * megabytes into the model context. The first line is always kept.
 */
const capFileLines = (lines: readonly string[]): string[] => {
	const result: string[] = [];
	let totalChars = 0;
	for (const line of lines) {
		const capped = line.length > READ_FILE_MAX_LINE_LENGTH
			? `${line.slice(0, READ_FILE_MAX_LINE_LENGTH)}… [line truncated: ${line.length} chars total]`
			: line;
		if (result.length > 0 && totalChars + capped.length > READ_FILE_MAX_TOTAL_CHARS) {
			break;
		}
		result.push(capped);
		totalChars += capped.length + 1;
	}
	return result;
};

/** Collects the requested lines of a file that is too large to hold in memory. Same semantics as {@link sliceFileLines}. */
export class FileLineWindow {
	private readonly kept: string[] = [];
	private partial = '';
	private lineCount = 0;

	constructor(private readonly offset: number, private readonly limit: number) { }

	push(chunk: string): void {
		const lines = (this.partial + chunk).split('\n');
		// A single enormous line must not accumulate: keep its head only.
		this.partial = (lines.pop() ?? '').slice(0, 10 * READ_FILE_MAX_LINE_LENGTH);
		for (const line of lines) { this.addLine(line); }
	}

	finish(): SliceFileLinesResult {
		this.addLine(this.partial);
		this.partial = '';
		const startLineIndex = this.offset < 0
			? Math.max(0, this.lineCount + this.offset)
			: Math.max(0, this.offset - 1);
		const contentLines = capFileLines(this.kept.slice(0, this.limit));
		return { contentLines, startLineIndex, endLineIndex: startLineIndex + contentLines.length, totalNumLines: this.lineCount };
	}

	private addLine(line: string): void {
		const index = this.lineCount++;
		if (this.offset < 0) {
			this.kept.push(line.replace(/\r$/, ''));
			if (this.kept.length > -this.offset) { this.kept.shift(); }
		} else if (index >= Math.max(0, this.offset - 1) && this.kept.length < this.limit) {
			this.kept.push(line.replace(/\r$/, ''));
		}
	}
}

/** Format lines as `LINE_NUMBER|LINE_CONTENT` (1-indexed line numbers). */
export const formatNumberedFileLines = (lines: string[], firstLineNumber: number): string => {
	return lines
		.map((line, i) => `${firstLineNumber + i}|${line}`)
		.join('\n');
};
