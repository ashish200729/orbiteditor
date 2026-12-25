/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

const isWordStart = (text: string, i: number): boolean =>
	i === 0 || /[\s\-_./\\:@]/.test(text[i - 1]) || (/[a-z0-9]/.test(text[i - 1]) && /[A-Z]/.test(text[i]));

const scoreWord = (word: string, label: string, detail: string): number => {
	const lowerLabel = label.toLowerCase();
	if (lowerLabel === word) return 100;
	const at = lowerLabel.indexOf(word);
	if (at === 0) return 80;
	if (at > 0) {
		for (let i = at; i !== -1; i = lowerLabel.indexOf(word, i + 1)) if (isWordStart(label, i)) return 60;
		return 40;
	}
	if (detail.toLowerCase().includes(word)) return 20;

	// Letters in order, e.g. "usm" for useSlashMenu. Each must start a word or follow the last match.
	let from = 0, previous = -2, clean = true;
	for (const letter of word) {
		const i = lowerLabel.indexOf(letter, from);
		if (i === -1) return 0;
		if (i !== previous + 1 && !isWordStart(label, i)) clean = false;
		previous = i;
		from = i + 1;
	}
	return word.length < 2 ? 0 : clean ? 30 : 8;
};

/**
 * How well a menu entry matches what was typed. 0 means no match; every word must match.
 * Names beat paths, starts beat middles, and shorter names win ties.
 */
export const scoreMention = (query: string, label: string, detail = ''): number => {
	const words = query.toLowerCase().split(/\s+/).filter(Boolean);
	if (words.length === 0) return 1;
	let total = 0;
	for (const word of words) {
		const score = scoreWord(word, label, detail);
		if (score === 0) return 0;
		total += score;
	}
	return total / words.length + 1 / (1 + label.length);
};

/** Where the `@word` under the caret starts, or -1. An `@` inside a word (an email) does not count. */
export const mentionTriggerIndex = (value: string, caret: number): number => {
	for (let i = caret - 1; i >= 0; i--) {
		if (value[i] === '@') return i === 0 || /[\s([{"'`,;:]/.test(value[i - 1]) ? i : -1;
		if (value[i] === '\n') return -1;
	}
	return -1;
};
