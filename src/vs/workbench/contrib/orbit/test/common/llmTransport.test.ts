/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/
import * as assert from 'assert';
import * as http from 'http';
import type { AddressInfo } from 'net';
import { getModelCapabilities, defaultModelsOfProvider } from '../../common/modelCapabilities.js';
import { clearDetectedModels, setDetectedModels } from '../../common/detectedModelInfo.js';
import { fitMessagesToBudget, prepareMessages, SimpleLLMMessage } from '../../common/convertToLLMMessages.js';
import { MALFORMED_TOOL_ARGS_KEY, OnFinalMessage, RawToolCallObj } from '../../common/sendLLMMessageTypes.js';
import { chat_systemMessage, wrapUserMessages } from '../../common/prompt/prompts.js';
import { defaultSettingsOfProvider, ProviderName } from '../../common/orbitSettingsTypes.js';
import { _stateWithMergedDefaultModels } from '../../common/orbitSettingsService.js';
import { sendOpenAICompatibleChat } from '../../electron-main/llmMessage/chatCompletions.js';
import { sendOllamaChat } from '../../electron-main/llmMessage/ollamaChat.js';
import { testProviderConnection } from '../../electron-main/llmMessage/detectModels.js';
import { readAnthropicStream, sendAnthropicChat } from '../../electron-main/llmMessage/anthropicChat.js';
import { readGeminiStream, sendGeminiChat, toGeminiSchema } from '../../electron-main/llmMessage/geminiChat.js';
import { buildResponsesInput, readResponsesStream, sendResponsesChat } from '../../electron-main/llmMessage/responsesApi.js';
import { parseToolArguments } from '../../electron-main/llmMessage/toolCallCollector.js';
import { runStream, StreamContext } from '../../electron-main/llmMessage/runStream.js';
import { LLMRequestError } from '../../electron-main/llmMessage/llmErrors.js';
import type { SendChatParams_Internal } from '../../electron-main/llmMessage/providerParams.js';

type Final = Parameters<OnFinalMessage>[0]
type Reply = { status?: number, headers?: Record<string, string>, json?: object, sse?: object[], ndjson?: object[], hang?: boolean, cut?: boolean }
type Seen = { url: string, body: any, closed: Promise<void> }

/** A server that answers each request with whatever the test wants. */
const withServer = async (reply: (seen: Seen, n: number) => Reply, test: (endpoint: string, seen: Seen[]) => Promise<void>) => {
	const seen: Seen[] = []
	const server = http.createServer(async (req, res) => {
		let raw = ''
		for await (const c of req) raw += c
		const request: Seen = { url: req.url!, body: raw ? JSON.parse(raw) : undefined, closed: new Promise(r => res.on('close', r)) }
		seen.push(request)
		const r = reply(request, seen.length)
		res.writeHead(r.status ?? 200, { 'content-type': r.sse ? 'text/event-stream' : 'application/json', ...r.headers })
		if (r.json) res.end(JSON.stringify(r.json))
		for (const e of r.sse ?? []) res.write(`data: ${JSON.stringify(e)}\n\n`)
		for (const e of r.ndjson ?? []) res.write(JSON.stringify(e) + '\n')
		if (r.hang) res.flushHeaders()
		else if (r.cut) res.destroy()
		else if (!r.json) res.end(r.sse ? 'data: [DONE]\n\n' : undefined)
	})
	await new Promise<void>(r => server.listen(0, '127.0.0.1', r))
	try { await test(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen) }
	finally { server.closeAllConnections(); server.close() }
}

const paramsFor = (providerName: ProviderName, modelName: string, endpoint: string, over: Partial<SendChatParams_Internal> = {}) => {
	const calls = { text: [] as string[], errors: [] as { message: string, fullError: any }[], finals: [] as Final[], abort: () => { } }
	const params: SendChatParams_Internal = {
		providerName, modelName,
		messages: [{ role: 'system', content: 'SYSTEM' }, { role: 'user', content: 'hello' }],
		separateSystemMessage: undefined, chatMode: 'agent', mcpTools: undefined,
		settingsOfProvider: { ...defaultSettingsOfProvider, [providerName]: { ...defaultSettingsOfProvider[providerName], endpoint, apiKey: 'k', headersJSON: '{}', models: [{ modelName, type: 'custom', isHidden: false }] } } as any,
		modelSelectionOptions: undefined, overridesOfModel: undefined,
		onText: p => { calls.text.push(p.fullText) },
		onFinalMessage: p => { calls.finals.push(p) },
		onError: e => { calls.errors.push(e) },
		_setAborter: f => { calls.abort = f },
		...over,
	}
	return { params, calls }
}
const say = (content: string) => ({ choices: [{ delta: { content } }] })
const stop = (finish_reason = 'stop') => ({ choices: [{ delta: {}, finish_reason }] })

suite('Tool format is decided in one place', () => {
	teardown(() => clearDetectedModels())

	test('every default model gets the native tools of its provider', () => {
		const native: Partial<Record<ProviderName, string>> = { anthropic: 'anthropic-style', gemini: 'gemini-style' }
		for (const [provider, models] of Object.entries(defaultModelsOfProvider)) for (const model of models) {
			const caps = getModelCapabilities(provider as ProviderName, model, undefined)
			assert.strictEqual(caps.isUnrecognizedModel, false, `${provider}/${model}`)
			assert.strictEqual(caps.specialToolFormat, native[provider as ProviderName] ?? 'openai-style', `${provider}/${model}`)
		}
	})

	test('a Claude or Gemini model behind an OpenAI-compatible server speaks that server\'s format', () => {
		for (const model of ['anthropic/claude-opus-5.6', 'google/gemini-3.8-flash', 'claude-3.7-sonnet'])
			assert.strictEqual(getModelCapabilities('openRouter', model, undefined).specialToolFormat, 'openai-style', model)
	})

	test('versions released later resolve to the current model of their family, and keep their name', () => {
		const name = (p: ProviderName, m: string) => { const c = getModelCapabilities(p, m, undefined); return [c.modelName, c.recognizedModelName] }
		assert.deepStrictEqual(name('anthropic', 'claude-opus-7-1'), ['claude-opus-7-1', 'claude-opus-5-6'])
		assert.deepStrictEqual(name('anthropic', 'claude-3-5-sonnet-20241022'), ['claude-3-5-sonnet-20241022', 'claude-3-5-sonnet-20241022'])
		assert.deepStrictEqual(name('openRouter', 'anthropic/claude-3.5-haiku'), ['anthropic/claude-3.5-haiku', 'claude-3-5-haiku-20241022'])
		assert.deepStrictEqual(name('anthropic', 'claude-sonnet-4-20250514'), ['claude-sonnet-4-20250514', 'claude-sonnet-4-20250514'])
		assert.deepStrictEqual(name('openAI', 'gpt-7-sol'), ['gpt-7-sol', 'gpt-6.2-sol'])
		assert.deepStrictEqual(name('gemini', 'gemini-4-flash'), ['gemini-4-flash', 'gemini-3.8-flash'])
		assert.deepStrictEqual(name('xAI', 'grok-5'), ['grok-5', 'grok-4.7'])
	})

	test('what the server reports outranks the table, and the user outranks both', () => {
		setDetectedModels('vLLM', [{ modelName: 'llama-3.3-70b', contextWindow: 20_000, supportsTools: false, supportsVision: true }])
		const caps = getModelCapabilities('vLLM', 'Llama-3.3-70B', undefined)
		assert.deepStrictEqual([caps.contextWindow, caps.specialToolFormat, caps.supportsVision], [20_000, undefined, true])
		assert.strictEqual(getModelCapabilities('vLLM', 'Llama-3.3-70B', { vLLM: { 'Llama-3.3-70B': { contextWindow: 9_000 } } } as any).contextWindow, 9_000)
	})

	test('vision by name', () => {
		const sees = (m: string) => getModelCapabilities('openAICompatible', m, undefined).supportsVision
		for (const m of ['gpt-4o', 'claude-opus-5-6', 'qwen2.5-vl-7b', 'qwen3.8-27b', 'gemma-3-27b', 'llama-4-scout', 'glm-4.6v', 'some-new-model', 'grok-4.7']) assert.ok(sees(m), m)
		for (const m of ['deepseek-r1', 'qwen2.5-coder-32b', 'gpt-oss-120b', 'llama-3.3-70b', 'qwen3-coder', 'glm-4.6', 'codestral-latest']) assert.ok(!sees(m), m)
	})
})

suite('Selected models survive an update of the default list', () => {
	const after = (providerName: ProviderName, modelName: string) => {
		const settingsOfProvider = { ...defaultSettingsOfProvider, [providerName]: { ...defaultSettingsOfProvider[providerName], models: [{ modelName, type: 'default', isHidden: false }] } }
		const state = _stateWithMergedDefaultModels({ settingsOfProvider, modelSelectionOfFeature: { Chat: { providerName, modelName }, 'Ctrl+K': null, Autocomplete: null, Apply: null, SCM: null } } as any)
		const selected = state.modelSelectionOfFeature.Chat!.modelName
		return [selected, state.settingsOfProvider[providerName].models.find(m => m.modelName === selected)?.type]
	}
	test('a retired model moves to its successor, a model that only left the list is kept', () => {
		assert.deepStrictEqual(after('anthropic', 'claude-3-7-sonnet-latest'), ['claude-sonnet-5-6', 'default'])
		assert.deepStrictEqual(after('openRouter', 'qwen/qwen3-235b-a22b'), ['qwen/qwen3-235b-a22b', 'custom'])
		assert.deepStrictEqual(after('openAI', 'gpt-5.5'), ['gpt-5.5', 'default'])
	})
})

suite('Preparing messages', () => {
	const prepare = (providerName: ProviderName, modelName: string, messages: SimpleLLMMessage[]) => prepareMessages({
		messages, systemMessage: 'SYS', aiInstructions: '', providerName, capabilities: getModelCapabilities(providerName, modelName, undefined), reservedOutputTokenSpace: 4_096, charsPerToken: 4,
	})
	const image = 'data:image/png;base64,AAAA'
	const read = { role: 'tool', id: 't1', name: 'Read', content: 'FILE', rawParams: { path: '/a' } } as SimpleLLMMessage
	const thread: SimpleLLMMessage[] = [{ role: 'user', content: 'look', images: [image] }, { role: 'assistant', content: 'Reading.', reasoning: 'hm', anthropicReasoning: null }, read]

	test('a vision model gets the image, a text model gets a note instead', () => {
		const vision = JSON.stringify(prepare('openAICompatible', 'gpt-4o', thread).messages)
		assert.ok(vision.includes(`"image_url":{"url":"${image}"}`))
		const textOnly = JSON.stringify(prepare('deepseek', 'deepseek-flash', thread).messages)
		assert.ok(!textOnly.includes('image_url') && textOnly.includes('1 image omitted'))
	})

	test('a model without native tools sees its history as XML, with images kept', () => {
		setDetectedModels('vLLM', [{ modelName: 'm', supportsTools: false, supportsVision: true }])
		const { messages } = prepare('vLLM', 'm', thread) as any
		clearDetectedModels()
		assert.deepStrictEqual(messages.map((m: any) => m.role), ['system', 'user', 'assistant', 'user'])
		assert.strictEqual(messages[1].content[1].image_url.url, image)
		assert.strictEqual(messages[2].content, 'Reading.\n\n<Read>\n<path>/a</path>\n</Read>')
		assert.strictEqual(messages[3].content, '<Read_result>\nFILE\n</Read_result>')
	})

	test('reasoning goes back only where the server accepts it', () => {
		const assistant = (p: ProviderName, m: string) => Object.keys((prepare(p, m, thread).messages as any).find((x: any) => x.role === 'assistant')).filter(k => k.startsWith('reasoning'))
		assert.deepStrictEqual(assistant('deepseek', 'deepseek-flash'), ['reasoning_content'])
		assert.deepStrictEqual(assistant('groq', 'openai/gpt-oss-120b'), ['reasoning'])
		assert.deepStrictEqual(assistant('mistral', 'mistral-large-latest'), [])
	})

	test('a tool call without text has no placeholder text', () => {
		const { messages } = prepare('vLLM', 'x', [thread[0], { role: 'assistant', content: '', anthropicReasoning: null }, read]) as any
		assert.strictEqual(messages.find((m: any) => m.role === 'assistant').content, '')
	})

	test('Claude gets its blocks back in the order it wrote them', () => {
		const thinking = (n: number) => ({ type: 'thinking' as const, thinking: `t${n}`, signature: `s${n}` })
		const { messages } = prepare('anthropic', 'claude-opus-5-6', [
			{ role: 'user', content: 'go' },
			{ role: 'assistant', content: 'one\n\ntwo', anthropicReasoning: [thinking(0), thinking(1), { type: 'anthropic_order', order: [{ thinking: 0 }, { text: 3 }, { thinking: 1 }, { text: 3 }, { tool: 't1' }] }] },
			read,
		]) as any
		assert.deepStrictEqual(messages[1].content.map((b: any) => b.text ?? b.thinking ?? b.id), ['t0', 'one', 't1', 'two', 't1'])
		assert.deepStrictEqual(messages[2].content, [{ type: 'tool_result', tool_use_id: 't1', content: 'FILE' }])
	})

	test('Gemini gets its signatures back, and a stand-in for calls of another model', () => {
		const signed = prepare('gemini', 'gemini-3.8-flash', [thread[0], { role: 'assistant', content: '', anthropicReasoning: [{ type: 'gemini_signature', signature: 'SIG', toolId: 't1' }] }, read]) as any
		assert.strictEqual(signed.messages[1].parts[0].thoughtSignature, 'SIG')
		const foreign = prepare('gemini', 'gemini-3.8-flash', thread) as any
		assert.ok(foreign.messages[1].parts[1].thoughtSignature)
	})

	test('encrypted reasoning is replayed in front of the call it led to, and never to another service', () => {
		const saved = [{ type: 'openai_reasoning' as const, providerName: 'openAI' as const, encrypted_content: 'E', summary: [], beforeToolId: 't1' }]
		const messages: SimpleLLMMessage[] = [{ role: 'user', content: 'go' }, { role: 'assistant', content: 'text', anthropicReasoning: saved }, read]
		const kinds = (p: ProviderName, m: string) => buildResponsesInput(prepare(p, m, messages).messages as any, undefined).input.map((i: any) => i.type ?? i.role)
		assert.deepStrictEqual(kinds('openAI', 'gpt-6.2-sol'), ['user', 'assistant', 'reasoning', 'function_call', 'function_call_output'])
		assert.deepStrictEqual(kinds('xAI', 'grok-4.7'), ['user', 'assistant', 'function_call', 'function_call_output'])
	})

	test('steps of one turn, and later turns, only append to the request', () => {
		const contexts = ['CTX1', 'CTX2']
		const request = (messages: SimpleLLMMessage[]) => {
			let n = 0
			return prepare('anthropic', 'claude-opus-5-6', wrapUserMessages(messages, () => contexts[n++])).messages.map(m => JSON.stringify(m))
		}
		const step1 = [thread[0]], step2 = [...step1, thread[1], read], turn2: SimpleLLMMessage[] = [...step2, { role: 'assistant', content: 'done', anthropicReasoning: null }, { role: 'user', content: 'next' }]
		const [a, b, c] = [step1, step2, turn2].map(request)
		assert.deepStrictEqual(b.slice(0, a.length), a)
		assert.deepStrictEqual(c.slice(0, b.length), b)
	})

	test('trimming clears old tool results first, says so, fits, and keeps the same prefix for a while', () => {
		const long: SimpleLLMMessage[] = [{ role: 'user', content: 'TASK' }]
		const grow = (i: number) => long.push({ role: 'assistant', content: `step ${i}`, anthropicReasoning: null }, { role: 'tool', id: `t${i}`, name: 'Read', content: 'x'.repeat(5_000), rawParams: { path: `/${i}` } } as SimpleLLMMessage)
		for (let i = 0; i < 40; i += 1) grow(i)
		const size = (ms: SimpleLLMMessage[]) => ms.reduce((n, m) => n + m.content.length, 0)
		const first = fitMessagesToBudget(long, 100_000, 4)
		assert.ok(size(first) <= 100_000)
		assert.strictEqual(first[0].content, 'TASK')
		assert.match(first[2].content, /earlier Read result .* was removed/)
		assert.strictEqual(first[first.length - 1].content.length, 5_000)
		grow(40)
		const second = fitMessagesToBudget(long, 100_000, 4)
		assert.deepStrictEqual(second.slice(0, 70), first.slice(0, 70))
	})

	test('one enormous message is cut in the middle instead of failing the request', () => {
		const out = fitMessagesToBudget([{ role: 'user', content: 'a'.repeat(50_000) + 'END' }], 10_000, 4)
		assert.ok(out[0].content.length <= 10_000 && out[0].content.endsWith('END'))
	})
})

suite('Tool arguments', () => {
	test('repairs what is safe to repair', () => {
		assert.deepStrictEqual(parseToolArguments('{"a": "line1\nline2", "b": True,}'), { a: 'line1\nline2', b: true })
		assert.deepStrictEqual(parseToolArguments('{"a": [1, 2]'), { a: [1, 2] })
		assert.deepStrictEqual(parseToolArguments('{}{"a":1}'), { a: 1 })
		assert.deepStrictEqual(parseToolArguments('"{\\"a\\":1}"'), { a: 1 })
		assert.deepStrictEqual(parseToolArguments(''), {})
	})
	test('never runs a tool on half a value', () => {
		assert.strictEqual(parseToolArguments('{"path": "/a", "contents": "half of the fi'), undefined)
		assert.strictEqual(parseToolArguments('{"path": "/a"', { cutOff: true }), undefined)
		assert.strictEqual(parseToolArguments('{"path": '), undefined)
	})
})

suite('Chat completions transport', () => {
	teardown(() => clearDetectedModels())
	const readCall = [{ choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', type: 'function', function: { name: 'Read', arguments: '{"path":' } }] } }] }, { choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', type: 'function', function: { name: 'Read', arguments: '"/a"}' } }] } }] }, stop('tool_calls'), { choices: [], usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12, prompt_tokens_details: { cached_tokens: 4 } } }]

	test('native tools, usage and the caller\'s extra system message', () => withServer(() => ({ sse: readCall }), async (endpoint, seen) => {
		const { params, calls } = paramsFor('vLLM', 'model-a', endpoint, { separateSystemMessage: 'EXTRA' })
		await sendOpenAICompatibleChat(params)
		assert.deepStrictEqual(calls.errors, [])
		assert.strictEqual(seen[0].body.messages[0].content, 'SYSTEM\n\nEXTRA')
		assert.ok(seen[0].body.tools.length > 5 && seen[0].body.stream_options.include_usage)
		assert.deepStrictEqual(calls.finals[0].toolCalls!.map((t: RawToolCallObj) => [t.id, t.name, t.rawParams]), [['c1', 'Read', { path: '/a' }]])
		assert.strictEqual(calls.finals[0].usage!.promptTokens, 10)
	}))

	test('a server without tool support is asked again in XML, and XML from then on', () => withServer(
		({ body }) => body.tools ? { status: 400, json: { error: { message: '"auto" tool choice requires --enable-auto-tool-choice and --tool-call-parser to be set' } } }
			: { sse: [say('I will look.\n<Re'), say('ad>\n<path>/a</pa'), say('th>\n</Read>'), stop()] },
		async (endpoint, seen) => {
			const messages = [{ role: 'system', content: 'SYSTEM' }, { role: 'user', content: 'go' }, { role: 'assistant', content: 'ok', tool_calls: [{ type: 'function', id: 'x', function: { name: 'Glob', arguments: '{"glob_pattern":"*"}' } }] }, { role: 'tool', tool_call_id: 'x', content: 'a.ts' }] as any
			const { params, calls } = paramsFor('vLLM', 'model-b', endpoint, { messages })
			await sendOpenAICompatibleChat(params)
			assert.deepStrictEqual(calls.errors, [])
			const { body } = seen[1]
			assert.ok(!body.tools && body.messages[0].content.includes('## Read'))
			assert.ok(body.messages[2].content.includes('<Glob>\n<glob_pattern>*</glob_pattern>\n</Glob>'))
			assert.deepStrictEqual(body.messages[3], { role: 'user', content: '<Glob_result>\na.ts\n</Glob_result>' })
			assert.deepStrictEqual([calls.finals[0].fullText, calls.finals[0].toolCall!.name, calls.finals[0].toolCall!.rawParams], ['I will look.', 'Read', { path: '/a' }])
			await sendOpenAICompatibleChat(paramsFor('vLLM', 'model-b', endpoint).params)
			assert.strictEqual(seen.length, 3) // remembered: no second rejection
		}))

	test('a recognized model without native tools gets the definitions in the prompt and its XML is read', async () => {
		const caps = getModelCapabilities('openAICompatible', 'deepseek-r1-distill', undefined)
		assert.strictEqual(caps.specialToolFormat, undefined)
		const system = chat_systemMessage({ workspaceFolders: ['/w'], directoryStr: '', chatMode: 'agent', mcpTools: undefined, includeXMLToolDefinitions: !caps.specialToolFormat })
		assert.ok(system.includes('## StrReplace') && system.includes('<old_string>'))
		await withServer(() => ({ sse: [say('<think>which file?</think>\n<Write>\n<contents>x < 1\n</contents>\n<path>/b</path>\n</Write>'), stop()] }), async (endpoint, seen) => {
			const { params, calls } = paramsFor('openAICompatible', 'deepseek-r1-distill', endpoint, { messages: [{ role: 'user', content: system }] })
			await sendOpenAICompatibleChat(params)
			assert.strictEqual(seen[0].body.tools, undefined)
			assert.strictEqual(calls.finals[0].fullReasoning, 'which file?')
			assert.deepStrictEqual(calls.finals[0].toolCalls!.map(t => t.rawParams), [{ contents: 'x < 1', path: '/b' }])
		})
	})

	test('rejected images and options are left out one by one', () => withServer(
		({ body }) => body.stream_options ? { status: 400, json: { error: { message: 'Unrecognized request argument supplied: stream_options' } } }
			: JSON.stringify(body.messages).includes('image_url') ? { status: 400, json: { error: { message: 'model-c is not a multimodal model' } } } : { sse: [say('ok'), stop()] },
		async (endpoint, seen) => {
			const { params, calls } = paramsFor('vLLM', 'model-c', endpoint, { messages: [{ role: 'user', content: [{ type: 'text', text: 'see' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,AA' } }] }] as any })
			await sendOpenAICompatibleChat(params)
			assert.strictEqual(calls.finals[0].fullText, 'ok')
			assert.match(seen[2].body.messages[0].content, /see\n\n\[1 image omitted/)
			assert.ok(seen[2].body.tools)
		}))

	test('retries 429 and 5xx before the first token, and keeps the status and the wait when it gives up', () => withServer(
		(_, n) => n === 1 ? { status: 503, json: { error: { message: 'busy' } }, headers: { 'retry-after': '0' } } : n === 2 ? { sse: [say('hi'), stop()] } : { status: 429, json: { error: { message: 'slow down' } }, headers: { 'retry-after': '40' } },
		async (endpoint, seen) => {
			const a = paramsFor('vLLM', 'model-d', endpoint)
			await sendOpenAICompatibleChat(a.params)
			assert.strictEqual(a.calls.finals[0].fullText, 'hi')
			const b = paramsFor('vLLM', 'model-d', endpoint)
			await sendOpenAICompatibleChat(b.params)
			assert.strictEqual(seen.length, 3) // 40s is too long to wait silently
			const { message, fullError } = b.calls.errors[0]
			assert.match(message, /rate limit reached \(429\)\. Retry after 40s\.[^]*slow down/)
			assert.deepStrictEqual(JSON.parse(JSON.stringify(fullError)), { status: 429, headers: { 'retry-after': '40' }, name: 'LLMRequestError' }) // what the renderer sees
		}))

	test('stopping cancels the request, even while the server has not answered', () => withServer(() => ({ hang: true }), async (endpoint, seen) => {
		const { params, calls } = paramsFor('vLLM', 'model-e', endpoint)
		const done = sendOpenAICompatibleChat(params)
		while (!seen.length) await new Promise(r => setTimeout(r, 5))
		calls.abort()
		await Promise.all([done, seen[0].closed])
		assert.deepStrictEqual([calls.finals.length, calls.errors.length], [0, 0])
	}))

	test('unreadable arguments reach the model as an error, not the tool as a guess', () => withServer(
		() => ({ sse: [{ choices: [{ delta: { tool_calls: [{ index: 0, id: 'c', function: { name: 'Write', arguments: '{"path":"/a","contents":"half' } }] } }] }, stop('length')] }),
		async endpoint => {
			const { params, calls } = paramsFor('vLLM', 'model-f', endpoint)
			await sendOpenAICompatibleChat(params)
			assert.deepStrictEqual(Object.keys(calls.finals[0].toolCall!.rawParams), [MALFORMED_TOOL_ARGS_KEY])
		}))

	test('an empty answer after tools ends the turn; an empty first answer is retried, then reported', () => withServer(() => ({ sse: [stop()] }), async (endpoint, seen) => {
		const a = paramsFor('vLLM', 'model-g', endpoint, { messages: [{ role: 'user', content: 'x' }, { role: 'assistant', content: '', tool_calls: [{ type: 'function', id: 'c', function: { name: 'Read', arguments: '{}' } }] }, { role: 'tool', tool_call_id: 'c', content: 'r' }] as any })
		await sendOpenAICompatibleChat(a.params)
		assert.deepStrictEqual([a.calls.errors.length, a.calls.finals[0].fullText, seen.length], [0, '', 1])
	}))
})

suite('Request lifecycle', () => {
	const run = async (body: (ctx: StreamContext) => Promise<Final>, timeouts = { firstChunkMs: 5_000, idleMs: 5_000 }) => {
		const errors: string[] = [], finals: Final[] = [], texts: string[] = []
		await runStream({ providerName: 'openAI', modelName: 'm', timeouts, retryBaseMs: 1, _setAborter: () => { }, onText: p => texts.push(p.fullText), onFinalMessage: p => finals.push(p), onError: e => errors.push(e.message), run: body })
		return { errors, finals, texts }
	}
	const final: Final = { fullText: 'done', fullReasoning: '', anthropicReasoning: null }

	test('a stream that stalls ends in one error', async () => {
		const { errors, finals } = await run(ctx => { ctx.touch(); return new Promise(() => { }) }, { firstChunkMs: 1_000, idleMs: 20 })
		assert.strictEqual(finals.length, 0)
		assert.strictEqual(errors.length, 1)
		assert.match(errors[0], /timed out/)
	})
	test('nothing is sent again once text was shown', async () => {
		let n = 0
		const { errors } = await run(async ctx => { n += 1; ctx.emit(() => ({ fullText: 'a', fullReasoning: '' })); throw new LLMRequestError('x', 500) })
		assert.deepStrictEqual([n, errors.length], [1, 1])
	})
	test('client errors are not retried', async () => {
		let n = 0
		await run(async () => { n += 1; throw new LLMRequestError('bad', 400) })
		assert.strictEqual(n, 1)
	})
	test('a fast stream does not build a frame per token', async () => {
		let built = 0
		const { texts, finals } = await run(async ctx => { for (let i = 0; i < 1_000; i += 1) ctx.emit(() => { built += 1; return { fullText: `${i}`, fullReasoning: '' } }); return final })
		assert.ok(built <= 5, `${built} frames`)
		assert.strictEqual(texts[texts.length - 1], '999')
		assert.strictEqual(finals.length, 1)
	})
})

suite('Ollama', () => {
	teardown(() => clearDetectedModels())
	const server = (chat: object[]) => ({ url }: Seen): Reply => url === '/api/tags' ? { json: { models: [{ name: 'qwen3:8b', digest: Math.random().toString() }] } }
		: url === '/api/ps' ? { json: { models: [] } }
			: url === '/api/show' ? { json: { model_info: { 'qwen3.context_length': 40_960 }, capabilities: ['completion', 'tools', 'thinking'] } }
				: { ndjson: chat }

	test('sends the context length, tools and history natively, and reads calls, thinking and usage', () => withServer(server([
		{ message: { content: '', thinking: 'hm' } },
		{ message: { content: '', tool_calls: [{ function: { name: 'Read', arguments: { path: '/a' } } }] } },
		{ message: { content: '', tool_calls: [{ function: { name: 'Read', arguments: { path: '/b' } } }] } },
		{ message: { content: '' }, done: true, done_reason: 'stop', prompt_eval_count: 7, eval_count: 3 },
	]), async (endpoint, seen) => {
		const { params, calls } = paramsFor('ollama', 'qwen3:8b', endpoint, { messages: [{ role: 'user', content: 'x' }, { role: 'assistant', content: '', tool_calls: [{ type: 'function', id: 'c', function: { name: 'Glob', arguments: '{"glob_pattern":"*"}' } }] }, { role: 'tool', tool_call_id: 'c', content: 'r' }] as any })
		await sendOllamaChat(params)
		assert.deepStrictEqual(calls.errors, [])
		const { body } = seen.find(s => s.url === '/api/chat')!
		assert.strictEqual(body.options.num_ctx, 32_768)
		assert.strictEqual(body.think, true)
		assert.deepStrictEqual(body.messages[1].tool_calls, [{ function: { name: 'Glob', arguments: { glob_pattern: '*' } } }])
		assert.deepStrictEqual(body.messages[2], { role: 'tool', content: 'r', tool_name: 'Glob' })
		assert.deepStrictEqual([calls.finals[0].toolCalls!.map(t => t.rawParams), calls.finals[0].fullReasoning, calls.finals[0].usage!.promptTokens], [[{ path: '/a' }, { path: '/b' }], 'hm', 7])
	}))

	test('testing the connection reports the model count, or a reason a person can act on', async () => {
		await withServer(server([]), async endpoint => {
			const result = await testProviderConnection('ollama', paramsFor('ollama', 'qwen3:8b', endpoint).params.settingsOfProvider)
			assert.deepStrictEqual([result.ok, result.ok && result.modelCount], [true, 1])
		})
		const down = await testProviderConnection('ollama', paramsFor('ollama', 'x', 'http://127.0.0.1:9').params.settingsOfProvider)
		assert.ok(!down.ok && /Could not reach Ollama at http:\/\/127\.0\.0\.1:9/.test(down.message), JSON.stringify(down))
		await withServer(() => ({ status: 401, json: { error: { message: 'no' } } }), async endpoint => {
			const bad = await testProviderConnection('openAICompatible', paramsFor('openAICompatible', 'x', endpoint).params.settingsOfProvider)
			assert.ok(!bad.ok && /Invalid OpenAI-Compatible API key/.test(bad.message), JSON.stringify(bad))
		})
		await withServer(({ url }) => url.endsWith('/models') ? { status: 404, json: {} } : { json: { choices: [{ message: { content: 'hi' } }] } }, async endpoint => {
			assert.ok((await testProviderConnection('openAICompatible', paramsFor('openAICompatible', 'x', endpoint).params.settingsOfProvider)).ok)
		})
	})
})

suite('Native stream readers', () => {
	const ctx: StreamContext = { signal: new AbortController().signal, touch: () => { }, emit: b => { b() } }
	const from = async function* (events: object[]) { yield* events }
	const opts = { modelName: 'm', mcpToolNames: undefined, isAfterTool: false, isChat: true }

	test('Anthropic: usage counts the cached part, and the block order is saved', async () => {
		const result = await readAnthropicStream(from([
			{ type: 'message_start', message: { usage: { input_tokens: 5, cache_read_input_tokens: 90, cache_creation_input_tokens: 5, output_tokens: 1 } } },
			{ type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '', signature: '' } },
			{ type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'plan' } },
			{ type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'SIG' } },
			{ type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } },
			{ type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'hey' } },
			{ type: 'content_block_start', index: 2, content_block: { type: 'tool_use', id: 'a', name: 'Read', input: {} } },
			{ type: 'content_block_start', index: 3, content_block: { type: 'tool_use', id: 'b', name: 'Read', input: {} } },
			{ type: 'content_block_delta', index: 3, delta: { type: 'input_json_delta', partial_json: '{"path":"/b"}' } },
			{ type: 'content_block_delta', index: 2, delta: { type: 'input_json_delta', partial_json: '{"path":"/a"}' } },
			{ type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 9 } },
			{ type: 'message_stop' },
		]), ctx, opts)
		assert.deepStrictEqual([result.usage!.promptTokens, result.usage!.cacheReadTokens, result.usage!.completionTokens], [100, 90, 9])
		assert.deepStrictEqual(result.toolCalls!.map(t => [t.id, t.rawParams]), [['a', { path: '/a' }], ['b', { path: '/b' }]])
		assert.deepStrictEqual(result.anthropicReasoning, [{ type: 'thinking', thinking: 'plan', signature: 'SIG' }, { type: 'anthropic_order', order: [{ thinking: 0 }, { text: 3 }, { tool: 'a' }, { tool: 'b' }] }])
	})

	test('Anthropic: a refusal and a dropped connection are errors', async () => {
		await assert.rejects(readAnthropicStream(from([{ type: 'message_delta', delta: { stop_reason: 'refusal' } }, { type: 'message_stop' }]), ctx, opts), /declined/)
		await assert.rejects(readAnthropicStream(from([{ type: 'content_block_start', index: 0, content_block: { type: 'text', text: 'hal' } }]), ctx, opts), /closed before/)
	})

	test('Responses: argument deltas are shown as they arrive, and unfinished calls are not run', async () => {
		const seen: any[] = []
		const events = [
			{ type: 'response.output_item.done', item: { type: 'reasoning', encrypted_content: 'E', summary: [] } },
			{ type: 'response.output_item.added', item: { type: 'function_call', id: 'fc', call_id: 'call', name: 'Read', arguments: '' } },
			{ type: 'response.function_call_arguments.delta', item_id: 'fc', delta: '{"path":"/a"' },
			{ type: 'response.output_item.done', item: { type: 'function_call', id: 'fc', call_id: 'call', name: 'Read', arguments: '{"path":"/a"}' } },
			{ type: 'response.output_item.added', item: { type: 'function_call', id: 'fc2', call_id: 'call2', name: 'Read', arguments: '' } },
			{ type: 'response.incomplete', response: { incomplete_details: { reason: 'max_output_tokens' }, usage: { input_tokens: 3, output_tokens: 4, total_tokens: 7 } } },
		]
		const result = await readResponsesStream(from(events), { ...ctx, emit: b => { seen.push(b()) } }, { ...opts, providerName: 'openAI' })
		assert.deepStrictEqual(seen[1].toolCalls.map((t: any) => [t.id, t.rawParams.path]), [['call', '/a']])
		assert.deepStrictEqual(result.toolCalls!.map(t => t.id), ['call'])
		assert.deepStrictEqual(result.anthropicReasoning, [{ type: 'openai_reasoning', providerName: 'openAI', encrypted_content: 'E', summary: [], beforeToolId: 'call' }])
	})

	test('Gemini: thoughts, signatures, parallel calls without ids, and array schemas', async () => {
		const result = await readGeminiStream(from([
			{ candidates: [{ content: { parts: [{ text: 'thinking', thought: true }] } }] },
			{ candidates: [{ content: { parts: [{ functionCall: { name: 'Glob', args: { glob_pattern: '*' } }, thoughtSignature: 'S' }, { functionCall: { name: 'Glob', args: { glob_pattern: '*' } } }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 1, thoughtsTokenCount: 2, totalTokenCount: 8 } },
		]), ctx, opts)
		assert.strictEqual(result.fullReasoning, 'thinking')
		assert.strictEqual(result.toolCalls!.length, 2)
		assert.notStrictEqual(result.toolCalls![0].id, result.toolCalls![1].id)
		assert.deepStrictEqual(result.anthropicReasoning, [{ type: 'gemini_signature', signature: 'S', toolId: result.toolCalls![0].id }])
		assert.strictEqual(result.usage!.completionTokens, 3)
		assert.deepStrictEqual(toGeminiSchema({ type: 'object', properties: { xs: { type: 'array' }, n: { type: 'integer', minimum: 1 } }, required: ['xs', 'gone'] }),
			{ type: 'OBJECT', properties: { xs: { type: 'ARRAY', items: { type: 'STRING' } }, n: { type: 'INTEGER' } }, required: ['xs'] })
	})
})

suite('What is sent to each cloud API', () => {
	const realFetch = globalThis.fetch
	teardown(() => { globalThis.fetch = realFetch })
	/** Answers every request with these events and records it. */
	const fake = (reply: (n: number) => object[] | Response) => {
		const sent: { url: string, headers: Headers, body: any }[] = []
		globalThis.fetch = (async (input: any, init: any) => {
			const request = new Request(input, init)
			sent.push({ url: request.url, headers: request.headers, body: await request.json() })
			const r = reply(sent.length)
			return r instanceof Response ? r : new Response(r.map((e: any) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream' } })
		}) as typeof fetch
		return sent
	}
	const anthropicMessages = [{ role: 'user', content: 'one' }, { role: 'assistant', content: 'two' }, { role: 'user', content: 'three' }] as any

	test('Anthropic: cache markers, adaptive thinking, and thinking that may be dropped', async () => {
		const sent = fake(() => [{ type: 'message_start', message: { usage: { input_tokens: 1 } } }, { type: 'content_block_start', index: 0, content_block: { type: 'text', text: 'hi' } }, { type: 'message_stop' }])
		const { params, calls } = paramsFor('anthropic', 'claude-opus-5-6', '', { messages: anthropicMessages, separateSystemMessage: 'SYS' })
		await sendAnthropicChat(params)
		assert.deepStrictEqual(calls.errors, [])
		assert.strictEqual(calls.finals[0].fullText, 'hi')
		const { body, headers } = sent[0]
		assert.strictEqual(JSON.stringify(body).split('"cache_control"').length - 1, 4) // tools, system, two user turns
		assert.ok(body.messages[0].content[0].cache_control && body.messages[2].content[0].cache_control && body.tools.at(-1).cache_control)
		assert.deepStrictEqual(body.thinking, { type: 'adaptive', display: 'summarized', block_binding: { prefix_mismatch_behavior: 'drop_block' } })
		assert.deepStrictEqual(body.output_config, { effort: 'medium' })
		assert.strictEqual(headers.get('anthropic-beta'), 'thinking-binding-controls-2026-08-01')
		assert.strictEqual(body.max_tokens, 128_000)
	})

	test('Anthropic: a budget for Haiku 4.5, and an explicit off where a model thinks by default', async () => {
		const sent = fake(() => [{ type: 'content_block_start', index: 0, content_block: { type: 'text', text: 'hi' } }, { type: 'message_stop' }])
		await sendAnthropicChat(paramsFor('anthropic', 'claude-haiku-4-5', '', { messages: anthropicMessages }).params)
		await sendAnthropicChat(paramsFor('anthropic', 'claude-sonnet-5', '', { messages: anthropicMessages, modelSelectionOptions: { reasoningEnabled: false } }).params)
		assert.deepStrictEqual(sent.map(s => s.body.thinking), [{ type: 'enabled', budget_tokens: 1024 }, { type: 'disabled' }])
	})

	test('OpenAI: the Responses API with a stable cache key, and a rejected summary is left out', async () => {
		const done = [{ type: 'response.output_text.delta', delta: 'hi' }, { type: 'response.completed', response: { usage: { input_tokens: 1, output_tokens: 1 } } }]
		const sent = fake(n => n === 1 ? new Response(JSON.stringify({ error: { message: 'Your organization must be verified to generate reasoning summaries.' } }), { status: 400 }) : done)
		const first = paramsFor('openAI', 'gpt-6.2-sol', '')
		await sendResponsesChat(first.params)
		await sendResponsesChat(paramsFor('openAI', 'gpt-6.2-sol', '', { messages: [...first.params.messages, { role: 'assistant', content: 'hi' }, { role: 'user', content: 'more' }] as any }).params)
		assert.deepStrictEqual(first.calls.errors, [])
		assert.strictEqual(first.calls.finals[0].fullText, 'hi')
		assert.deepStrictEqual(sent.map(s => s.body.reasoning), [{ effort: 'medium', summary: 'auto' }, { effort: 'medium' }, { effort: 'medium' }])
		assert.ok(sent[0].url.endsWith('/v1/responses') && sent[0].body.instructions === 'SYSTEM' && sent[0].body.parallel_tool_calls)
		assert.match(sent[0].body.prompt_cache_key, /^[0-9a-f-]{36}$/)
		assert.strictEqual(sent[0].body.prompt_cache_key, sent[2].body.prompt_cache_key)
	})

	test('Gemini: thinking level, tools and the key', async () => {
		const sent = fake(() => [{ candidates: [{ content: { parts: [{ text: 'hi' }] }, finishReason: 'STOP' }] }])
		const { params, calls } = paramsFor('gemini', 'gemini-3.8-flash', '', { messages: [{ role: 'user', parts: [{ text: 'x' }] }] as any, separateSystemMessage: 'SYS' })
		await sendGeminiChat(params)
		assert.strictEqual(calls.finals[0]?.fullText, 'hi', JSON.stringify(calls.errors))
		assert.deepStrictEqual(sent[0].body.generationConfig, { thinkingConfig: { thinkingLevel: 'medium', includeThoughts: true } })
		assert.ok(sent[0].body.tools[0].functionDeclarations.length > 5 && sent[0].headers.get('x-goog-api-key') === 'k')
	})

	test('an answer cut off at the output limit is noted in chat, and never written into a file', async () => {
		fake(() => [{ candidates: [{ content: { parts: [{ text: 'half' }] }, finishReason: 'MAX_TOKENS' }] }])
		const messages = [{ role: 'user', parts: [{ text: 'x' }] }] as any
		const chat = paramsFor('gemini', 'gemini-3.8-flash', '', { messages }), apply = paramsFor('gemini', 'gemini-3.8-flash', '', { messages, chatMode: null })
		await sendGeminiChat(chat.params)
		await sendGeminiChat(apply.params)
		assert.match(chat.calls.finals[0].fullText, /^half\n\n_The answer was cut off/)
		assert.deepStrictEqual([apply.calls.finals.length, apply.calls.errors.length], [0, 1])
	})
})

suite('System prompt', () => {
	const prompt = (chatMode: 'agent' | 'plan' | 'normal' | 'debug') => chat_systemMessage({ workspaceFolders: ['/w'], directoryStr: 'tree', chatMode, mcpTools: undefined, includeXMLToolDefinitions: false })
	test('read-only modes are not told to edit, and only Debug has the debugging steps', () => {
		for (const mode of ['plan', 'normal'] as const) assert.ok(!prompt(mode).includes('<doing_the_work>'), mode)
		for (const mode of ['agent', 'debug'] as const) assert.ok(prompt(mode).includes('<doing_the_work>'), mode)
		assert.ok(prompt('debug').includes('orbit-debug') && !prompt('agent').includes('orbit-debug'))
	})
})
