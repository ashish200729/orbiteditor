/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import type { CSSProperties } from 'react';

const FILE_EXTENSIONS = 'tsx?|jsx?|mjs|cjs|rs|py|go|java|kt|swift|cs|cpp|c|h|hpp|css|scss|less|html|vue|svelte|jsonc?|md|yaml|yml|toml|lock|sh|bash|zsh|sql|graphql|proto|dockerfile';

/** `:12`, `:12:5` (line:column), `:12-20`, `#L12`, `#L12-L20` */
const LINE_SUFFIX = '(?::\\d+(?::\\d+|[-\u2013]\\d+)?|#L\\d+(?:-L?\\d+)?)';

const FILE_REFERENCE_RE = new RegExp(`^(.*\\.(?:${FILE_EXTENSIONS}))(${LINE_SUFFIX})?$`, 'i');

export type FileReference = {
	path: string;
	/** Exactly as written, e.g. ":12-20". Empty when there is none. */
	suffix: string;
	lines?: [start: number, end: number];
};

/** Splits "src/a.ts:12-20" or "src/a.ts#L6" into a path and a line range. Undefined when the text is not a file. */
export const parseFileReference = (text: string): FileReference | undefined => {
	const s = text.trim();
	if (!s || s.length > 200) {
		return undefined;
	}
	const match = FILE_REFERENCE_RE.exec(s);
	if (!match) {
		return undefined;
	}
	const [, path, suffix = ''] = match;
	const numbers = suffix.match(/\d+/g)?.map(Number);
	if (!numbers) {
		return { path, suffix };
	}
	const start = numbers[0];
	const isRange = /[-\u2013]/.test(suffix);
	return { path, suffix, lines: [start, isRange ? Math.max(start, numbers[1]) : start] };
};

/** Detect filenames like StreamingTool.tsx or architecture.md for link-style rendering. */
export const isLikelyFilename = (text: string): boolean => parseFileReference(text) !== undefined;

/** Match bare filenames in plain text (e.g. list items: "architecture.md -- overview"). */
export const FILE_IN_TEXT_REGEX = new RegExp(
	`((?:\\.{1,2}/|/)?[\\w][\\w.-]*(?:\\/[\\w.-]+)*\\.(?:${FILE_EXTENSIONS})(?![\\w])${LINE_SUFFIX}?)`,
	'gi',
);

export type TextSegment = { type: 'text' | 'file'; value: string };

export const splitTextWithFileReferences = (text: string): TextSegment[] => {
	const segments: TextSegment[] = [];
	let lastIndex = 0;

	for (const match of text.matchAll(FILE_IN_TEXT_REGEX)) {
		if (match.index > lastIndex) {
			segments.push({ type: 'text', value: text.slice(lastIndex, match.index) });
		}
		segments.push({ type: 'file', value: match[1] });
		lastIndex = match.index + match[1].length;
	}

	if (lastIndex < text.length || segments.length === 0) {
		segments.push({ type: 'text', value: text.slice(lastIndex) });
	}

	return segments;
};

export type CodeFenceInfo = { lang: string; path?: string; startLine?: number };

/**
 * Reads the info string after ``` . Models write it several ways:
 * "ts", "ts src/a.ts", "ts:src/a.ts", "12:20:src/a.ts", "ts title=\"src/a.ts\"", "src/a.ts".
 */
export const parseCodeFenceInfo = (info: string | undefined): CodeFenceInfo => {
	const s = (info ?? '').trim();
	const cited = /^(\d+):(\d+):(.+)$/.exec(s);
	if (cited) {
		return { lang: '', path: cited[3].trim(), startLine: Number(cited[1]) };
	}
	const titled = /(?:title|file|filename|path)\s*=\s*["']?([^"'\s}]+)/.exec(s);
	const [first = '', ...rest] = s.split(/\s+/);
	const withColon = /^([\w+#-]+):(.+)$/.exec(first);
	const lang = withColon ? withColon[1] : first;
	const path = titled?.[1] ?? (withColon ? withColon[2] : rest.find(part => parseFileReference(part)));
	const ref = path ? parseFileReference(path) : undefined;
	if (ref) {
		return { lang, path: ref.path, startLine: ref.lines?.[0] };
	}
	if (path && withColon) {
		return { lang, path };
	}
	const firstAsFile = first.includes('.') || first.includes('/') ? parseFileReference(first) : undefined;
	return firstAsFile ? { lang: '', path: firstAsFile.path, startLine: firstAsFile.lines?.[0] } : { lang };
};

/** Single-line fenced blocks that should render as a compact pill, not a full editor. */
export const isCompactCodeBlock = (contents: string, opts: { isApplyEnabled?: boolean }): boolean => {
	if (opts.isApplyEnabled) {
		return false;
	}
	const trimmed = contents.trim();
	if (!trimmed || trimmed.includes('\n')) {
		return false;
	}
	return trimmed.length <= 220;
};

export const FILE_LINK_STYLE_CLASS = 'orbit-file-link';

/** Minimal inline overrides — main styling lives in styles.css for consistency. */
export const FILE_LINK_INLINE_STYLE: CSSProperties = {
	cursor: 'pointer',
};

export const INLINE_CODE_STYLE_CLASS = 'orbit-inline-code';
