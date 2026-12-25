/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import { ContextAttachmentKind, StagingSelectionItem } from './chatThreadServiceTypes.js';

export type ContextAttachment = Extract<StagingSelectionItem, { type: 'Context' }>;

/** Pasted text at least this large becomes a chip instead of filling the message box. */
export const LARGE_PASTE_MIN_CHARS = 4_000;
export const LARGE_PASTE_MIN_LINES = 60;

type KindInfo = {
	/** Heading the model sees. */
	title: string;
	maxChars: number;
	/** Which end survives the cap. Terminal output and chats matter most at the end. */
	keep: 'start' | 'end';
	fence: string;
	/** How the model can reach the part that was cut. */
	more: string;
};

const infoOfKind: Record<ContextAttachmentKind, KindInfo> = {
	'git-uncommitted': { title: 'Uncommitted changes', maxChars: 60_000, keep: 'start', fence: 'diff', more: 'Run git diff to see the rest.' },
	'git-branch': { title: 'Branch changes', maxChars: 60_000, keep: 'start', fence: 'diff', more: 'Run git diff to see the rest.' },
	'git-commit': { title: 'Commit', maxChars: 60_000, keep: 'start', fence: 'diff', more: 'Run git show to see the rest.' },
	'git-log': { title: 'Recent commits', maxChars: 12_000, keep: 'start', fence: '', more: 'Run git log to see the rest.' },
	'terminal': { title: 'Terminal output', maxChars: 24_000, keep: 'end', fence: '', more: 'Ask the user if you need the earlier output.' },
	'problems': { title: 'Problems reported by the editor', maxChars: 24_000, keep: 'start', fence: '', more: 'More problems exist than are listed.' },
	'chat': { title: 'Earlier chat', maxChars: 40_000, keep: 'end', fence: '', more: 'Ask the user if you need the earlier part.' },
	'link': { title: 'Web page', maxChars: 40_000, keep: 'start', fence: '', more: 'Open the page to read the rest.' },
	'paste': { title: 'Pasted text', maxChars: 200_000, keep: 'start', fence: '', more: 'Ask the user if you need the rest.' },
};

/** Cut `text` to `maxChars` on a line boundary where one is near. */
export const cutText = (text: string, maxChars: number, keep: 'start' | 'end'): string => {
	if (text.length <= maxChars) return text;
	if (keep === 'start') {
		const cut = text.slice(0, maxChars);
		const lastBreak = cut.lastIndexOf('\n');
		return lastBreak > maxChars * 0.8 ? cut.slice(0, lastBreak) : cut;
	}
	const cut = text.slice(text.length - maxChars);
	const firstBreak = cut.indexOf('\n');
	return firstBreak !== -1 && firstBreak < maxChars * 0.2 ? cut.slice(firstBreak + 1) : cut;
};

export const createContextAttachment = (kind: ContextAttachmentKind, opts: { id: string; label: string; content: string; fullLength?: number }): ContextAttachment => {
	const { maxChars, keep } = infoOfKind[kind];
	const text = opts.content.replace(/\r\n?/g, '\n');
	const content = cutText(text, maxChars, keep);
	const fullLength = Math.max(text.length, opts.fullLength ?? 0);
	return { type: 'Context', kind, id: opts.id, label: opts.label, content, ...(fullLength > content.length ? { fullLength } : {}) };
};

/** A code fence longer than any run of backticks in `text`, so the text cannot close it. */
export const fenceFor = (text: string): string => {
	const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map(run => run.length));
	return '`'.repeat(Math.max(3, longest + 1));
};

export const contextAttachmentToPrompt = (s: ContextAttachment): string => {
	const { title, keep, fence: language, more } = infoOfKind[s.kind];
	const heading = s.label && s.label !== title ? `${title} (${s.label})` : title;
	if (!s.content.trim()) {
		return s.kind === 'link' ? `${heading}: ${s.id}\nThe page was not downloaded. Open it if you need it.` : `${heading}: (empty)`;
	}
	const fence = fenceFor(s.content);
	const cut = s.fullLength === undefined ? '' :
		`\n[Cut to fit: this is the ${keep === 'start' ? 'first' : 'last'} ${s.content.length.toLocaleString('en-US')} of ${s.fullLength.toLocaleString('en-US')} characters. ${more}]`;
	return `${heading}:${s.kind === 'link' ? ` ${s.id}` : ''}\n${fence}${language}\n${s.content}\n${fence}${cut}`;
};

export const isLargePaste = (text: string): boolean => {
	if (text.length >= LARGE_PASTE_MIN_CHARS) return true;
	let lines = 1;
	for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) {
		if (++lines >= LARGE_PASTE_MIN_LINES) return true;
	}
	return false;
};

export const labelOfPaste = (text: string): string => {
	const lines = text.replace(/\n+$/, '').split('\n').length;
	return lines > 1 ? `Pasted text, ${lines.toLocaleString('en-US')} lines` : `Pasted text, ${text.length.toLocaleString('en-US')} characters`;
};

const namedEntities: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: '\'', nbsp: ' ', mdash: '\u2014', ndash: '\u2013', hellip: '\u2026', copy: '\u00a9', rsquo: '\u2019', lsquo: '\u2018', ldquo: '\u201c', rdquo: '\u201d' };

/** Readable text of an HTML page. Works on strings only, so nothing in the page can run. */
export const htmlToText = (html: string): { title: string | null; text: string } => {
	const decode = (s: string) => s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, entity: string) => {
		if (entity[0] !== '#') return namedEntities[entity.toLowerCase()] ?? whole;
		const code = entity[1].toLowerCase() === 'x' ? parseInt(entity.slice(2), 16) : parseInt(entity.slice(1), 10);
		return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
	});
	const title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1];
	const main = /<(main|article)\b[^>]*>([\s\S]*)<\/\1>/i.exec(html)?.[2] ?? /<body\b[^>]*>([\s\S]*)<\/body>/i.exec(html)?.[1] ?? html;
	const text = main
		.replace(/<!--[\s\S]*?-->/g, '')
		.replace(/<(script|style|noscript|svg|template|head|nav|footer)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
		.replace(/<h([1-6])\b[^>]*>/gi, (_m, level: string) => `\n\n${'#'.repeat(Number(level))} `)
		.replace(/<li\b[^>]*>/gi, '\n- ')
		.replace(/<br\s*\/?>/gi, '\n')
		.replace(/<\/?(p|div|section|article|header|ul|ol|table|tr|pre|blockquote|h[1-6]|dl|dt|dd)\b[^>]*>/gi, '\n')
		.replace(/<\/t[dh]>/gi, '\t')
		.replace(/<[^>]+>/g, '');
	return {
		title: title ? decode(title).replace(/\s+/g, ' ').trim() || null : null,
		text: decode(text).replace(/[ \t]+\n/g, '\n').replace(/\n[ \t]+(?=\n)/g, '\n').replace(/\n{3,}/g, '\n\n').trim(),
	};
};

/** The http(s) URL in `text`, or null. Accepts a bare host such as `example.com/docs`. */
export const parseWebUrl = (text: string): string | null => {
	const trimmed = text.trim();
	if (!trimmed || /\s/.test(trimmed)) return null;
	const hasScheme = /^https?:\/\//i.test(trimmed);
	if (!hasScheme && !/^(localhost(:\d+)?|[\w-]+(\.[\w-]+)*\.[a-z]{2,}(:\d+)?)(\/|$)/i.test(trimmed)) return null;
	try {
		const url = new URL(hasScheme ? trimmed : `https://${trimmed}`);
		return url.hostname ? url.toString() : null;
	} catch {
		return null;
	}
};
