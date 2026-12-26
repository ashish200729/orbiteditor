/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { assignMcpToolNames, coerceMcpArguments, expandMcpVariables, MCP_MAX_RESULT_CHARS, parseMcpConfig, toMcpToolCallResult, toProviderSchema } from '../../common/mcpProtocolHelpers.js';
import { removeMCPToolNamePrefix } from '../../common/mcpServiceTypes.js';

suite('MCP protocol helpers', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	suite('mcp.json', () => {
		test('accepts comments and trailing commas', () => {
			const { config, problems } = parseMcpConfig('{\n// local\n"mcpServers": { "a": { "command": "npx", "args": ["x",], }, }, }');
			assert.deepStrictEqual([config?.mcpServers, problems], [{ a: { command: 'npx', args: ['x'] } }, []]);
		});

		test('names the line of a syntax error', () => {
			const { config, problems } = parseMcpConfig('{\n  "mcpServers": {\n    "a": { "command" "npx" }\n  }\n}');
			assert.strictEqual(config, undefined);
			assert.match(problems[0], /\(line 3, column \d+\)$/);
			assert.match(parseMcpConfig('{}').problems[0], /"mcpServers"/);
		});

		test('reports a wrong server and keeps the others', () => {
			const { config, problems } = parseMcpConfig(JSON.stringify({ mcpServers: { good: { url: 'https://a.example/mcp' }, none: {}, args: { command: 'x', args: 'y' }, url: { url: 'nope' }, env: { command: 'x', env: { A: 1 } } } }));
			assert.deepStrictEqual(Object.keys(config!.mcpServers), ['good']);
			assert.strictEqual(problems.length, 4);
			assert.match(problems[0], /Server "none": needs a "command" or a "url"/);
		});

		test('fills in variables and lists the ones without a value', () => {
			const { entry, unresolved } = expandMcpVariables(
				{ command: 'node', args: ['${workspaceFolder}/s.js'], env: { KEY: '${env:API_KEY}', OTHER: '${env:MISSING}' } },
				name => ({ workspaceFolder: '/w', 'env:API_KEY': 'k' } as Record<string, string>)[name],
			);
			assert.deepStrictEqual([entry.args, entry.env!.KEY, unresolved], [['/w/s.js'], 'k', ['env:MISSING']]);
		});
	});

	suite('tool names', () => {
		test('are accepted by every provider, unique, and lead back to the original', () => {
			const long = 'a'.repeat(80);
			const originals = ['search', 'files/read.all', 'files_read_all', `${long}1`, `${long}2`, 'größe'];
			const names = assignMcpToolNames('my server', originals);
			assert.strictEqual(names.size, originals.length);
			assert.deepStrictEqual([...names.values()], originals);
			for (const name of names.keys()) { assert.match(name, /^[a-z][a-zA-Z0-9_-]{0,63}$/); }
			assert.strictEqual(removeMCPToolNamePrefix([...names.keys()][0]), 'search');
		});

		test('stay the same after a reconnect and differ between servers', () => {
			assert.deepStrictEqual([...assignMcpToolNames('a', ['x']).keys()], [...assignMcpToolNames('a', ['x']).keys()]);
			assert.notDeepStrictEqual([...assignMcpToolNames('a', ['x']).keys()], [...assignMcpToolNames('b', ['x']).keys()]);
		});
	});

	suite('tool schemas', () => {
		test('are reduced to what every provider accepts', () => {
			assert.deepStrictEqual(toProviderSchema({
				$schema: 'x', type: 'object', additionalProperties: false, required: ['id', 'gone'],
				properties: {
					id: { type: ['integer', 'null'], minimum: 1, exclusiveMinimum: 0, description: 'Id' },
					filter: { $ref: '#/$defs/Filter' },
					when: { anyOf: [{ type: 'null' }, { type: 'string', format: 'date' }] },
					mode: { oneOf: [{ const: 'fast' }, { const: 'slow' }] },
					tags: { type: 'array', items: { type: 'string' } },
				},
				$defs: { Filter: { type: 'object', properties: { next: { $ref: '#/$defs/Filter' }, name: { type: 'string' } } } },
			}).properties!.id, { type: 'integer', description: 'Id', minimum: 1 });
			const schema = toProviderSchema({ required: ['id', 'gone'], properties: { id: {}, when: { anyOf: [{ type: 'null' }, { type: 'number' }] }, mode: { oneOf: [{ const: 'fast' }, { const: 'slow' }] }, tags: { type: 'array' } } });
			assert.deepStrictEqual(schema, { type: 'object', required: ['id'], properties: { id: { type: 'string' }, when: { type: 'number' }, mode: { type: 'string', enum: ['fast', 'slow'] }, tags: { type: 'array', items: { type: 'string' } } } });
		});

		test('survive recursion and nonsense', () => {
			const schema = toProviderSchema({ properties: { node: { $ref: '#/$defs/Node' }, missing: { $ref: '#/nope' } }, $defs: { Node: { type: 'object', properties: { child: { $ref: '#/$defs/Node' } } } } });
			assert.strictEqual(schema.properties!.node.properties!.child.type, 'object');
			assert.ok(JSON.stringify(schema).length < 5_000);
			for (const raw of [undefined, null, 3, [], { properties: 1 }]) { assert.deepStrictEqual(toProviderSchema(raw), { type: 'object', properties: {} }); }
		});

		test('restore argument types that arrive as text', () => {
			const schema = toProviderSchema({ properties: { n: { type: 'number' }, b: { type: 'boolean' }, list: { type: 'array' }, s: { type: 'string' } } });
			assert.deepStrictEqual(coerceMcpArguments({ n: '3', b: 'true', list: '["a"]', s: '3', extra: undefined }, schema), { n: 3, b: true, list: ['a'], s: '3' });
			assert.deepStrictEqual(coerceMcpArguments({ n: 'three', list: '{}' }, schema), { n: 'three', list: '{}' });
		});
	});

	suite('tool results', () => {
		const call = { toolName: 't', serverName: 's' };
		const textItem = (text: string) => ({ type: 'text', text });

		test('keep every text item and the image next to them', () => {
			const result = toMcpToolCallResult({ content: [textItem('one'), { type: 'image', data: 'AAAA', mimeType: 'image/png' }, textItem('two'), { type: 'resource', resource: { uri: 'x:y', text: 'three' } }] }, call);
			assert.strictEqual(result.event, 'image');
			assert.deepStrictEqual([result.text, result.image?.mimeType], ['one\ntwo\nthree', 'image/png']);
		});

		test('leave out what models cannot read', () => {
			const svg = toMcpToolCallResult({ content: [{ type: 'image', data: 'AAAA', mimeType: 'image/svg+xml' }] }, call);
			assert.deepStrictEqual([svg.event, /svg\+xml was left out/.test(svg.text ?? '')], ['text', true]);
			const huge = toMcpToolCallResult({ content: [{ type: 'image', data: 'A'.repeat(6 * 1024 * 1024), mimeType: 'image/png' }] }, call);
			assert.match(huge.text ?? '', /larger than 5 MB/);
		});

		test('shorten large output, and handle empty, structured and failed results', () => {
			const large = toMcpToolCallResult({ content: [textItem('x'.repeat(3 * MCP_MAX_RESULT_CHARS))] }, call);
			assert.ok(large.text!.length < MCP_MAX_RESULT_CHARS + 200);
			assert.strictEqual(toMcpToolCallResult({ content: [] }, call).event, 'text');
			assert.match(toMcpToolCallResult({ structuredContent: { a: 1 } }, call).text!, /"a": 1/);
			assert.deepStrictEqual(toMcpToolCallResult({ isError: true, content: [textItem('bad')] }, call), { ...call, event: 'error', text: 'bad' });
		});
	});
});
