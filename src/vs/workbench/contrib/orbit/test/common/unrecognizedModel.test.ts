/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { getModelCapabilities } from '../../common/modelCapabilities.js';
import { extractXMLToolsWrapper } from '../../electron-main/llmMessage/extractGrammar.js';

suite('Unrecognized models', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('get native tools, a system message and room for the system prompt', () => {
		const vllm = getModelCapabilities('vLLM', 'some-brand-new-model', undefined);
		assert.strictEqual(vllm.isUnrecognizedModel, true);
		assert.strictEqual(vllm.specialToolFormat, 'openai-style');
		assert.strictEqual(vllm.supportsSystemMessage, 'system-role');
		assert.ok(vllm.contextWindow - (vllm.reservedOutputTokenSpace ?? 0) > 32_000);
	});

	test('user overrides still win', () => {
		const caps = getModelCapabilities('vLLM', 'some-brand-new-model', { vLLM: { 'some-brand-new-model': { contextWindow: 8_000 } } } as any);
		assert.strictEqual(caps.contextWindow, 8_000);
	});
});

suite('XML tool wrapper streaming', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const streamed = (full: string, chunkSize: number) => {
		const seen: string[] = [];
		let final: any;
		const { newOnText, newOnFinalMessage } = extractXMLToolsWrapper(p => { seen.push(p.fullText); }, p => { final = p; }, 'agent', undefined);
		for (let i = chunkSize; i < full.length + chunkSize; i += chunkSize) {
			newOnText({ fullText: full.slice(0, i), fullReasoning: '' });
		}
		newOnFinalMessage({ fullText: full, fullReasoning: '', anthropicReasoning: null });
		return { seen, final };
	};

	test('plain text is never repeated across chunks', () => {
		const full = 'Let me explore the code and then report back.';
		for (const size of [1, 7, 12, 100]) {
			const { seen, final } = streamed(full, size);
			assert.strictEqual(final.fullText, full);
			assert.ok(seen.every(s => full.startsWith(s)), `chunk size ${size}`);
		}
	});

	test('text then a tool call split across chunks', () => {
		const full = 'Reading it.\n<Read>\n<path>/a/b.ts</path>\n</Read>';
		for (const size of [1, 5, 9]) {
			const { final } = streamed(full, size);
			assert.strictEqual(final.fullText, 'Reading it.');
			assert.strictEqual(final.toolCalls.length, 1);
			assert.strictEqual(final.toolCalls[0].name, 'Read');
			assert.strictEqual(final.toolCalls[0].rawParams.path, '/a/b.ts');
		}
	});
});
