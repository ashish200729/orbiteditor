/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import { ChatMessage } from './chatThreadServiceTypes.js';
import type { LLMUsage } from './sendLLMMessageTypes.js';

const CHARS_PER_TOKEN = 4;

export type ContextUsage = {
	usedTokens: number;
	windowTokens: number;
	/** 0 to 100, never above 100. */
	percent: number;
	/** True when no provider numbers exist yet and the count comes from message length. */
	isEstimate: boolean;
	level: 'normal' | 'high' | 'full';
};

const charsSent = (m: ChatMessage): number => {
	switch (m.role) {
		case 'user':
		case 'tool': return m.content?.length ?? 0;
		case 'assistant': return (m.displayContent?.length ?? 0) + (m.reasoning?.length ?? 0);
		default: return 0;
	}
};

export const computeContextUsage = (opts: {
	messages: readonly ChatMessage[];
	usage: Readonly<LLMUsage> | undefined;
	windowTokens: number;
	compaction?: { summaryText: string; throughMessageIdx: number };
}): ContextUsage | null => {
	const { messages, usage, windowTokens, compaction } = opts;
	if (!(windowTokens > 0)) return null;

	// The reply is part of the next prompt, so it counts too.
	const reported = usage?.promptTokens ? usage.promptTokens + (usage.completionTokens ?? 0) : 0;
	let usedTokens = reported;
	if (!reported) {
		const start = compaction && compaction.throughMessageIdx < messages.length ? compaction.throughMessageIdx : 0;
		let chars = start > 0 ? compaction!.summaryText.length : 0;
		for (let i = start; i < messages.length; i++) chars += charsSent(messages[i]);
		usedTokens = Math.ceil(chars / CHARS_PER_TOKEN);
	}
	if (usedTokens === 0) return null;

	const percent = Math.min(100, (usedTokens / windowTokens) * 100);
	return { usedTokens, windowTokens, percent, isEstimate: !reported, level: percent >= 90 ? 'full' : percent >= 75 ? 'high' : 'normal' };
};

/** 950, 12.4K, 128K, 1M */
export const formatTokenCount = (n: number): string => {
	const short = (value: number, unit: string) => `${value >= 100 ? Math.round(value) : value.toFixed(1).replace(/\.0$/, '')}${unit}`;
	if (n < 1000) return String(Math.round(n));
	if (n < 999_500) return short(n / 1000, 'K');
	return short(n / 1_000_000, 'M');
};

export const formatPercent = (percent: number): string => percent > 0 && percent < 1 ? '<1%' : `${Math.round(percent)}%`;
