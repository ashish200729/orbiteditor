/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import { ChatMessage } from '../../common/chatThreadServiceTypes.js';
import { computeContextUsage, formatPercent, formatTokenCount } from '../../common/contextUsage.js';

suite('contextUsage', () => {
	const user = (content: string): ChatMessage => ({ role: 'user', content, displayContent: content, selections: null, state: { stagingSelections: [], isBeingEdited: false } });

	test('uses the numbers the provider reported, reply included', () => {
		const usage = computeContextUsage({ messages: [user('hi')], usage: { promptTokens: 30_000, completionTokens: 2_000 }, windowTokens: 128_000 });
		assert.deepStrictEqual(usage, { usedTokens: 32_000, windowTokens: 128_000, percent: 25, isEstimate: false, level: 'normal' });
	});

	test('estimates from the messages when nothing was reported, and says so', () => {
		const usage = computeContextUsage({ messages: [user('x'.repeat(4_000))], usage: undefined, windowTokens: 10_000 });
		assert.strictEqual(usage?.usedTokens, 1_000);
		assert.strictEqual(usage.isEstimate, true);
	});

	test('messages replaced by a summary do not count toward the estimate', () => {
		const usage = computeContextUsage({ messages: [user('x'.repeat(40_000)), user('y'.repeat(400))], usage: undefined, windowTokens: 10_000, compaction: { summaryText: 's'.repeat(400), throughMessageIdx: 1 } });
		assert.strictEqual(usage?.usedTokens, 200);
	});

	test('warns as the window fills and never passes 100 percent', () => {
		const at = (promptTokens: number) => computeContextUsage({ messages: [], usage: { promptTokens }, windowTokens: 1_000 });
		assert.deepStrictEqual([at(740), at(760), at(950), at(5_000)].map(u => u?.level), ['normal', 'high', 'full', 'full']);
		assert.strictEqual(at(5_000)?.percent, 100);
	});

	test('shows nothing for a new chat or an unknown window', () => {
		assert.strictEqual(computeContextUsage({ messages: [], usage: undefined, windowTokens: 128_000 }), null);
		assert.strictEqual(computeContextUsage({ messages: [user('hi')], usage: undefined, windowTokens: 0 }), null);
	});

	test('formats counts the way people read them', () => {
		assert.deepStrictEqual([950, 12_400, 128_000, 200_000, 1_000_000, 1_048_576].map(formatTokenCount), ['950', '12.4K', '128K', '200K', '1M', '1M']);
		assert.deepStrictEqual([0.3, 12.4, 99.6].map(formatPercent), ['<1%', '12%', '100%']);
	});
});
