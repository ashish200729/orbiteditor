/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import { sanitizeMetricsEvent, sanitizeMetricsProperties } from '../../common/metricsSanitizer.js';

suite('MetricsSanitizer', () => {
	test('drops everything callers have sent that identifies a person or a project', () => {
		assert.deepStrictEqual(sanitizeMetricsProperties({
			customEndpointURL: 'https://me:secret@llm.corp.example/v1',
			planName: 'Fix login for Acme',
			sectionName: 'Overview',
			description: 'Refactor /home/me/secret-project',
			agentType: 'acme-reviewer',
			serverName: 'acme-jira',
			servers: 'acme-jira, acme-db',
			newModels: ['a'],
			overrides: { apiKey: 'sk-123' },
			threadId: '6f1c',
			diffid: undefined,
			action: '/etc/passwd',
			chatMode: 'something else',
		}), {});
	});

	test('keeps counts, flags and values from a fixed set', () => {
		const event = { providerName: 'anthropic', modelName: 'claude-opus-4-1', chatMode: 'agent', numMessages: 4, keyboard: true, toolCallName: 'Read', version: '0.5.4' };
		assert.deepStrictEqual(sanitizeMetricsProperties(event), event);
	});

	test('keeps a model name only when the provider, not the user, named the model', () => {
		assert.deepStrictEqual(sanitizeMetricsProperties({ providerName: 'openAICompatible', modelName: 'acme-internal' }), { providerName: 'openAICompatible' });
		assert.deepStrictEqual(sanitizeMetricsProperties({ providerName: 'ollama', modelName: 'my-finetune' }), { providerName: 'ollama' });
		assert.deepStrictEqual(sanitizeMetricsProperties({ modelName: 'x' }), {});
	});

	test('reduces an error to its HTTP status', () => {
		assert.deepStrictEqual(sanitizeMetricsProperties({ error: '429 Rate limit for org-acme, key sk-abc' }), { errorStatus: 429 });
		assert.deepStrictEqual(sanitizeMetricsProperties({ error: 'ENOENT /home/me/x' }), { errorStatus: 0 });
	});

	test('hides the names of MCP tools and sub-agents', () => {
		assert.deepStrictEqual(sanitizeMetricsProperties({ toolCallName: 'acme_create_ticket' }), { toolCallName: 'mcp' });
		assert.strictEqual(sanitizeMetricsEvent('SubAgent:acme-reviewer - Error'), 'SubAgent - Error');
		assert.strictEqual(sanitizeMetricsEvent('SubAgent:acme reviewer'), 'SubAgent');
		assert.strictEqual(sanitizeMetricsEvent('Chat - agent - Received Full Message'), 'Chat - agent - Received Full Message');
	});
});
