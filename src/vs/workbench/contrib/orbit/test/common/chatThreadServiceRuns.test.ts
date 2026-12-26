/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import assert from 'assert';
import { errorHandler } from '../../../../../base/common/errors.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { URI } from '../../../../../base/common/uri.js';
import { getSingletonServiceDescriptors } from '../../../../../platform/instantiation/common/extensions.js';
import { InMemoryStorageService, StorageScope, WillSaveStateReason } from '../../../../../platform/storage/common/storage.js';
import type { IChatThreadService } from '../../browser/chatThreadService.js';
import { ChatMessage } from '../../common/chatThreadServiceTypes.js';
import { ServiceSendLLMMessageParams } from '../../common/sendLLMMessageTypes.js';

// Runs the real ChatThreadService against a scripted model and scripted tools.

type LLMRequest = ServiceSendLLMMessageParams & { id: string; isAborted: boolean };
type ToolRun = { name: string; params: any; finish: (result: any) => void; fail: (e: Error) => void; isInterrupted: boolean };
type ServiceUnderTest = IChatThreadService & { dispose(): void };

const tick = (ms = 0) => new Promise(r => setTimeout(r, ms));
async function until(what: string, isTrue: () => boolean) {
	for (let i = 0; i < 400; i++) { if (isTrue()) { return; } await tick(5); }
	assert.fail(`never happened: ${what}`);
}

let ServiceCtor: new (...args: any[]) => ServiceUnderTest;

/** The service imports workbench code that reads DOM globals while it loads. */
async function importService() {
	const g = globalThis as any;
	const noop = () => { };
	const anything: any = new Proxy(function () { }, { get: (_t, k) => k === Symbol.toPrimitive ? () => '' : k === 'length' ? 0 : anything, apply: () => anything, construct: () => anything, set: () => true });
	const shims: Record<string, unknown> = { window: g, document: anything, addEventListener: noop, matchMedia: () => ({ matches: false, addEventListener: noop }), location: { href: 'http://x/', search: '', protocol: 'http:' }, requestAnimationFrame: setTimeout };
	for (const k of ['HTMLElement', 'Element', 'Node', 'MutationObserver', 'ResizeObserver', 'KeyboardEvent', 'MouseEvent', 'HTMLAnchorElement', 'SVGElement']) { shims[k] = class { }; }
	const added = Object.keys(shims).filter(k => !(k in g));
	for (const k of added) { g[k] = shims[k]; }
	const hadNavigator = 'navigator' in g;
	if (!hadNavigator) { Object.defineProperty(g, 'navigator', { value: { userAgent: 'node', language: 'en' }, configurable: true }); }
	try {
		await import('../../browser/chatThreadService.js');
	} finally {
		for (const k of added) { delete g[k]; }
		if (!hadNavigator) { delete g.navigator; }
	}
	const [, descriptor] = getSingletonServiceDescriptors().find(([id]) => String(id) === 'voidChatThreadService')!;
	ServiceCtor = descriptor.ctor as any;
}

class Harness {
	readonly llm: LLMRequest[] = [];
	readonly tools: ToolRun[] = [];
	readonly restored: { fsPath: string; code: string }[] = [];
	readonly deletedFiles: string[] = [];
	readonly files = new Map<string, string>([['/p/a.ts', 'original']]);
	readonly shellNotify = new Emitter<any>();
	readonly backgroundComplete = new Emitter<any>();
	readonly globalSettings: any = { chatMode: 'agent', autoApprove: { edits: true, terminal: true, 'MCP tools': true }, autoGenerateChatTitles: false };
	prepare: () => Promise<any> = async () => ({ messages: [{ role: 'user', content: 'x' }], separateSystemMessage: undefined });
	/** Tools whose callTool promise itself never settles. */
	readonly stuckTools = new Set<string>();
	preparedChats: ChatMessage[][] = [];
	contextWindow: number | undefined;
	service!: ServiceUnderTest;

	constructor(readonly storage = new InMemoryStorageService()) { this.reload(); }

	/** A new window over the same storage. */
	reload(): this {
		const same = async () => { };
		const builtin = (name: string) => async (params: any) => {
			const run: ToolRun = { name, params, isInterrupted: false, finish: () => { }, fail: () => { } };
			const result = new Promise((res, rej) => { run.finish = res; run.fail = rej; });
			this.tools.push(run);
			if (this.stuckTools.has(name)) { await new Promise(() => { }); }
			return { result, interruptTool: () => { run.isInterrupted = true; } };
		};
		const byName = (f: (name: string) => unknown) => new Proxy({}, { get: (_t, name: string) => f(name) });
		const model = (uri: URI) => ({ model: this.files.has(uri.fsPath) ? {} : null, editorModel: null });
		this.service = new ServiceCtor(
			this.storage,
			{ initializeModel: same, getModel: model, getModelSafe: async (u: URI) => model(u), getModelFromFsPath: (p: string) => model(URI.file(p)), saveModel: same },
			{
				sendLLMMessage: (params: ServiceSendLLMMessageParams) => { const r = { ...params, id: `r${this.llm.length}`, isAborted: false }; this.llm.push(r); return r.id; },
				abort: (id: string) => { const r = this.llm.find(x => x.id === id)!; if (!r.isAborted) { r.isAborted = true; r.onAbort(); } },
			},
			{
				onShellNotify: this.shellNotify.event, currentShellThreadId: null, currentToolThreadId: null,
				validateParams: byName(() => (raw: any) => { if (raw.bad) { throw new Error('bad params'); } return raw.path ? { ...raw, path: URI.file(raw.path) } : raw; }),
				callTool: byName(builtin),
				stringOfResult: byName(() => (_p: unknown, r: unknown) => String(r)),
			},
			{ state: { globalSettings: this.globalSettings, overridesOfModel: this.contextWindow ? { vLLM: { m: { contextWindow: this.contextWindow } } } : {}, modelSelectionOfFeature: { Chat: { providerName: 'vLLM', modelName: 'm' } }, optionsOfModelSelection: { Chat: {} } } },
			{}, { capture() { } },
			{
				capture: async (u: URI) => this.files.has(u.fsPath) ? { snapshottedDiffAreaOfId: {}, entireFileCode: this.files.get(u.fsPath)! } : { snapshottedDiffAreaOfId: {}, entireFileCode: '', existed: false },
				current: (u: URI) => this.files.has(u.fsPath) ? { snapshottedDiffAreaOfId: {}, entireFileCode: this.files.get(u.fsPath)! } : undefined,
				restore: async (u: URI, s: any) => {
					if (s.existed === false) { if (this.files.delete(u.fsPath)) { this.deletedFiles.push(u.fsPath); } return; }
					this.files.set(u.fsPath, s.entireFileCode); this.restored.push({ fsPath: u.fsPath, code: s.entireFileCode });
				},
			},
			{ notify() { }, info() { }, warn() { }, error() { } },
			{ prepareLLMChatMessages: (o: any) => { this.preparedChats.push(o.chatMessages); return this.prepare(); } },
			{ getWorkspace: () => ({ folders: [{ uri: URI.file('/p') }] }), isInsideWorkspace: () => true },
			{},
			{ exists: async (u: URI) => this.files.has(u.fsPath), del: async (u: URI) => { this.files.delete(u.fsPath); this.deletedFiles.push(u.fsPath); }, stat: same, resolve: async () => ({ children: [] }) },
			{ getMCPTools: () => undefined, stringifyResult: String },
			{ onSubAgentConversationUpdate: Event.None, onProgress: Event.None, onBackgroundComplete: this.backgroundComplete.event, cancelForegroundRunsForThread: () => 0, cancelBackgroundRunsForThread: () => 0 },
			{ shellBelongsToThread: (shellId: string, threadId: string) => shellId === `shell-of-${threadId}`, killShellsForThread: same },
			{ getState: () => ({ workspaces: {} }) },
			{ invokeFunction: () => ({ listTasks: () => [], removeTasksForThread: same }) },
		);
		return this;
	}

	get id() { return this.service.state.currentThreadId; }
	messages(id = this.id): ChatMessage[] { return this.service.state.allThreads[id]?.messages ?? []; }
	running(id = this.id) { return this.service.streamState[id]?.isRunning; }
	toolStates(id = this.id) { return this.messages(id).flatMap(m => m.role === 'tool' ? [`${m.name}:${m.type}`] : []); }

	async send(text = 'hi', id = this.id): Promise<LLMRequest> {
		const n = this.llm.length;
		await this.service.addUserMessageAndStreamResponse({ userMessage: text, threadId: id });
		await until('request sent', () => this.llm.length > n);
		return this.llm[n];
	}
	async nextRequest(n: number): Promise<LLMRequest> { await until(`request ${n}`, () => this.llm.length > n); return this.llm[n]; }
	reply(r: LLMRequest, fullText: string, tools: [string, any][] = []) {
		const toolCalls = tools.map(([name, rawParams], i) => ({ name, rawParams, id: `${r.id}-${i}`, doneParams: [], isDone: true })) as any;
		r.onFinalMessage({ fullText, fullReasoning: '', anthropicReasoning: null, toolCalls });
	}
	async toolStarted(n = 1) { await until(`${n} tools started`, () => this.tools.length >= n); }
	assertSettled(id = this.id) {
		assert.strictEqual(this.running(id), undefined, 'the thread is idle');
		assert.deepStrictEqual(this.toolStates(id).filter(s => /running_now|tool_request/.test(s)), [], 'no unfinished tool card');
	}
}

suite('Chat thread service: runs', () => {
	let h: Harness;
	suiteSetup(async function () { this.timeout(20_000); await importService(); });
	setup(() => { h = new Harness(); });
	teardown(() => h.service.dispose());

	test('a run ends idle after tools and a final answer', async () => {
		const r = await h.send();
		h.reply(r, 'looking', [['Read', { x: 1 }], ['Grep', { x: 2 }]]);
		await h.toolStarted(2);
		h.tools[1].finish('two'); h.tools[0].finish('one');
		h.reply(await h.nextRequest(1), 'done');
		await until('idle', () => h.running() === undefined);
		h.assertSettled();
		assert.deepStrictEqual(h.messages().filter(m => m.role === 'tool').map(m => m.content), ['one', 'two']);
	});

	test('stopping an approved tool ends the run', async () => {
		h.globalSettings.autoApprove = {};
		h.reply(await h.send(), '', [['Shell', { command: 'sleep 100' }]]);
		await until('approval', () => h.running() === 'awaiting_user');
		h.service.approveLatestToolRequest(h.id);
		await h.toolStarted();
		await h.service.abortRunning(h.id);
		h.assertSettled();
		h.tools[0].finish('late');
		await tick(20);
		h.assertSettled();
		assert.strictEqual(h.tools[0].isInterrupted, true);
		assert.strictEqual(h.llm.length, 1, 'the model is not called again');
	});

	test('stopping a parallel batch interrupts and settles every tool of it', async () => {
		h.reply(await h.send(), '', [['Read', {}], ['Grep', {}], ['Glob', {}]]);
		await h.toolStarted(3);
		await h.service.abortRunning(h.id);
		h.assertSettled();
		assert.deepStrictEqual(h.tools.map(t => t.isInterrupted), [true, true, true]);
		h.tools.forEach(t => t.finish('late'));
		await tick(20);
		assert.deepStrictEqual(h.toolStates(), ['Read:rejected', 'Grep:rejected', 'Glob:rejected']);
	});

	test('stopping works while a tool has not even been dispatched', async () => {
		h.stuckTools.add('Shell');
		h.reply(await h.send(), '', [['Shell', {}]]);
		await h.toolStarted();
		await Promise.race([h.service.abortRunning(h.id), tick(200)]);
		h.assertSettled();
	});

	test('queued tools of a stopped batch never start', async () => {
		h.reply(await h.send(), '', Array.from({ length: 12 }, () => ['Read', {}] as [string, any]));
		await h.toolStarted(8);
		await h.service.abortRunning(h.id);
		h.tools.forEach(t => t.finish('late'));
		await tick(20);
		assert.strictEqual(h.tools.length, 8);
		h.assertSettled();
	});

	test('calls behind one that needs approval are kept and run in order', async () => {
		h.globalSettings.autoApprove = { edits: true };
		h.reply(await h.send(), '', [['Shell', { command: 'ls' }], ['Write', { path: '/p/a.ts' }]]);
		await until('approval', () => h.running() === 'awaiting_user');
		assert.deepStrictEqual(h.toolStates(), ['Shell:tool_request', 'Write:tool_request']);
		h.service.approveLatestToolRequest(h.id);
		await h.toolStarted(1); h.tools[0].finish('listed');
		await h.toolStarted(2); h.tools[1].finish('written'); // auto-approved, so nobody is asked again
		h.reply(await h.nextRequest(1), 'done');
		await until('idle', () => h.running() === undefined);
		assert.deepStrictEqual(h.toolStates(), ['Shell:success', 'Write:success']);
	});

	test('rejecting one of two requests keeps waiting for the other', async () => {
		h.globalSettings.autoApprove = {};
		h.reply(await h.send(), '', [['Shell', { n: 1 }], ['Shell', { n: 2 }]]);
		await until('approval', () => h.running() === 'awaiting_user');
		h.service.rejectLatestToolRequest(h.id, 'r0-0');
		assert.strictEqual(h.running(), 'awaiting_user');
		h.service.rejectLatestToolRequest(h.id, 'r0-1');
		h.assertSettled();
	});

	test('answering a request while other tools of its batch run changes nothing', async () => {
		h.reply(await h.send(), '', [['Read', { path: '/home/u/.ssh/id_rsa', uri: URI.file('/home/u/.ssh/id_rsa') }], ['Grep', {}]]);
		await h.toolStarted(1);
		assert.deepStrictEqual(h.toolStates(), ['Read:tool_request', 'Grep:running_now']);
		h.service.rejectLatestToolRequest(h.id, 'r0-0');
		h.service.approveLatestToolRequest(h.id, 'r0-0');
		h.tools[0].finish('grepped');
		await until('approval', () => h.running() === 'awaiting_user');
		h.service.rejectLatestToolRequest(h.id, 'r0-0');
		h.assertSettled();
	});

	test('a message sent instead of an approval starts a run the old one cannot touch', async () => {
		h.globalSettings.autoApprove = {};
		h.reply(await h.send(), '', [['Shell', {}]]);
		await until('approval', () => h.running() === 'awaiting_user');
		const r = await h.send('never mind');
		assert.strictEqual(h.running(), 'LLM');
		h.reply(r, 'ok');
		await until('idle', () => h.running() === undefined);
		h.assertSettled();
		assert.strictEqual(h.messages().at(-1)!.role, 'assistant');
	});

	test('a second message sent in the same moment is queued, not run beside the first', async () => {
		const first = h.service.addUserMessageAndStreamResponse({ userMessage: 'one', threadId: h.id });
		const second = h.service.addUserMessageAndStreamResponse({ userMessage: 'two', threadId: h.id });
		await Promise.all([first, second]);
		const r = await h.nextRequest(0);
		assert.deepStrictEqual(h.service.getQueuedUserMessages(h.id).map(q => q.userMessage), ['two']);
		h.reply(r, 'answer one');
		h.reply(await h.nextRequest(1), 'answer two');
		await until('idle', () => h.running() === undefined);
		assert.deepStrictEqual(h.messages().flatMap(m => m.role === 'user' || m.role === 'assistant' ? [m.displayContent] : []), ['one', 'answer one', 'two', 'answer two']);
	});

	test('an exception inside the loop shows an error instead of running forever', async () => {
		h.prepare = async () => { throw new Error('cannot read rules'); };
		await h.service.addUserMessageAndStreamResponse({ userMessage: 'hi', threadId: h.id });
		await until('error', () => !!h.service.streamState[h.id]?.error);
		assert.strictEqual(h.service.streamState[h.id]?.error?.message, 'cannot read rules');
		h.assertSettled();
	});

	test('a provider that asks for a long pause shows its error instead of waiting silently', async () => {
		(await h.send()).onError({ message: 'Rate limited, try again in 3600s', fullError: null });
		await until('error', () => !!h.service.streamState[h.id]?.error);
		assert.strictEqual(h.llm.length, 1);
	});

	test('stopping mid-stream keeps the text, and late output is ignored', async () => {
		const r = await h.send();
		r.onText({ fullText: 'half an ans', fullReasoning: '' });
		await h.service.abortRunning(h.id);
		r.onText({ fullText: 'half an answer', fullReasoning: '' });
		await tick(80);
		h.assertSettled();
		assert.strictEqual((h.messages().at(-1) as any).displayContent, 'half an ans');
		assert.strictEqual(r.isAborted, true);
	});

	test('editing an earlier message during a run drops the old run completely', async () => {
		h.reply(await h.send('first'), 'one');
		await until('idle', () => h.running() === undefined);
		const r = await h.send('second');
		r.onText({ fullText: 'old partial', fullReasoning: '' });
		const idx = h.messages().findIndex(m => m.role === 'user');
		await h.service.editUserMessageAndStreamResponse({ userMessage: 'first, edited', messageIdx: idx, threadId: h.id });
		h.reply(await h.nextRequest(2), 'new');
		await until('idle', () => h.running() === undefined);
		assert.deepStrictEqual(h.messages().flatMap(m => m.role === 'user' || m.role === 'assistant' ? [m.displayContent] : []), ['first, edited', 'new']);
	});

	test('deleting a running chat stops it for good', async () => {
		const id = h.id;
		h.reply(await h.send(), '', [['Shell', {}]]);
		await h.toolStarted();
		h.service.deleteThread(id);
		h.tools[0].finish('late');
		await tick(20);
		assert.strictEqual(h.service.state.allThreads[id], undefined);
		assert.strictEqual(h.running(id), undefined);
		assert.strictEqual(h.tools[0].isInterrupted, true);
		assert.notStrictEqual(h.id, id);
	});

	test('two chats run at once without mixing', async () => {
		const a = h.id;
		const ra = await h.send('in a');
		h.service.openNewThread();
		const b = h.id;
		const rb = await h.send('in b');
		h.reply(ra, 'for a'); h.reply(rb, 'for b');
		await until('idle', () => !h.running(a) && !h.running(b));
		assert.strictEqual((h.messages(a).at(-1) as any).displayContent, 'for a');
		assert.strictEqual((h.messages(b).at(-1) as any).displayContent, 'for b');
	});

	test('a failing listener does not stop a run', async () => {
		const before = errorHandler.getUnexpectedErrorHandler();
		errorHandler.setUnexpectedErrorHandler(() => { });
		try {
			h.service.onDidChangeCurrentThread(() => { throw new Error('listener'); });
			h.service.onDidChangeStreamState(() => { throw new Error('listener'); });
			h.reply(await h.send(), 'done');
			await until('idle', () => h.running() === undefined);
			assert.strictEqual((h.messages().at(-1) as any).displayContent, 'done');
		} finally { errorHandler.setUnexpectedErrorHandler(before); }
	});

	test('stopping also forgets background agents, so they cannot restart the chat', async () => {
		h.reply(await h.send(), '', [['task', { subagent_type: 'general', description: 'd', run_in_background: true }]]);
		await h.toolStarted();
		h.tools[0].finish({ status: 'background_launched', output: '' });
		const r = await h.nextRequest(1);
		await h.service.abortRunning(h.id);
		assert.strictEqual(r.isAborted, true);
		h.backgroundComplete.fire({ toolId: 'r0-0', threadId: h.id, description: 'd', result: { status: 'cancelled', output: 'stopped', agentType: 'general', toolUseCount: 0, durationMs: 1 } });
		await tick(20);
		assert.strictEqual(h.llm.length, 2);
		h.assertSettled();
	});

	test('shell output wakes the chat that started the shell, after its current run', async () => {
		const owner = h.id;
		const r = await h.send();
		h.service.openNewThread();
		h.shellNotify.fire({ threadId: owner, shellId: `shell-of-${owner}`, matchedText: 'ready', reason: 'server up' });
		assert.strictEqual(h.llm.length, 1, 'the run is not disturbed');
		h.reply(r, 'done');
		await h.nextRequest(1);
		assert.ok(h.messages(owner).some(m => m.role === 'tool' && m.content.includes('ready')));
		assert.strictEqual(h.messages().length, 0, 'the chat on screen is not involved');
	});

	test('restoring the checkpoint of the last message undoes its edits, and removes files it created', async () => {
		h.reply(await h.send('change it'), '', [['Write', { path: '/p/a.ts' }], ['Write', { path: '/p/new.ts' }]]);
		await h.toolStarted(1); h.files.set('/p/a.ts', 'changed'); h.tools[0].finish('ok');
		await h.toolStarted(2); h.files.set('/p/new.ts', 'created'); h.tools[1].finish('ok');
		h.reply(await h.nextRequest(1), 'done');
		await until('idle', () => h.running() === undefined);
		const user = h.messages().findIndex(m => m.role === 'user');
		await h.service.jumpToCheckpointBeforeMessageIdx({ threadId: h.id, messageIdx: user, jumpToUserModified: false });
		assert.strictEqual(h.files.get('/p/a.ts'), 'original');
		assert.deepStrictEqual(h.deletedFiles, ['/p/new.ts']);
		// and forward again
		await h.service.jumpToCheckpointBeforeMessageIdx({ threadId: h.id, messageIdx: h.messages().length - 1, jumpToUserModified: false });
		assert.strictEqual(h.files.get('/p/a.ts'), 'changed');
		assert.strictEqual(h.files.get('/p/new.ts'), 'created');
		// and continue from the restored point
		await h.service.jumpToCheckpointBeforeMessageIdx({ threadId: h.id, messageIdx: user, jumpToUserModified: false });
		h.reply(await h.send('something else'), 'fine');
		await until('idle', () => h.running() === undefined);
		assert.deepStrictEqual(h.messages().flatMap(m => m.role === 'user' ? [m.displayContent] : []), ['something else']);
	});

	test('asking to restore during a run changes nothing', async () => {
		h.reply(await h.send('one'), 'answer');
		await until('idle', () => h.running() === undefined);
		const r = await h.send('two');
		await h.service.jumpToCheckpointBeforeMessageIdx({ threadId: h.id, messageIdx: 1, jumpToUserModified: false });
		h.reply(r, 'answer two');
		await until('idle', () => h.running() === undefined);
		h.reply(await h.send('three'), 'answer three');
		await until('idle', () => h.running() === undefined);
		assert.strictEqual(h.messages().filter(m => m.role === 'user').length, 3);
	});

	test('one long agent turn is compacted at an assistant message', async () => {
		h.service.dispose();
		h.contextWindow = 4_000; // tokens, about 16k chars
		h.reload();
		h.reply(await h.send('the task'), '', [['Read', { i: 0 }]]);
		for (let i = 1; i <= 8; i++) {
			await h.toolStarted(i); h.tools[i - 1].finish(`result ${i} ` + 'x'.repeat(1_900));
			const r = await h.nextRequest(h.llm.length === i ? i : h.llm.length - 1);
			if (r.logging.loggingName === 'Chat - Compaction') { h.reply(r, 'SUMMARY'); break; }
			h.reply(r, '', [['Read', { i }]]);
		}
		await until('compacted request', () => h.llm.at(-1)!.logging.loggingName !== 'Chat - Compaction');
		const sent = h.preparedChats.at(-1)!;
		assert.ok(sent.some(m => m.role === 'user' && m.displayContent.includes('SUMMARY')));
		assert.strictEqual((sent.find(m => m.role === 'user') as any).displayContent, 'the task');
		const firstTool = sent.findIndex(m => m.role === 'tool');
		assert.strictEqual(sent[firstTool - 1].role, 'assistant', 'no tool result without its call');
	});
});

suite('Chat thread service: keeping chats', () => {
	let h: Harness;
	suiteSetup(async function () { this.timeout(20_000); await importService(); });
	setup(() => { h = new Harness(); });
	teardown(() => h.service.dispose());
	const closeWindow = async () => { await h.storage.flush(WillSaveStateReason.SHUTDOWN); h.service.dispose(); };

	test('closing the window mid-stream keeps the text streamed so far', async () => {
		const id = h.id;
		(await h.send('q')).onText({ fullText: 'half', fullReasoning: '' });
		await closeWindow();
		h.reload();
		assert.strictEqual(h.id, id, 'the open tab comes back');
		assert.strictEqual((h.messages(id).at(-1) as any).displayContent, 'half');
		h.assertSettled(id);
	});

	test('closing the window during a tool leaves no running card behind', async () => {
		h.reply(await h.send(), '', [['Read', {}], ['Grep', {}]]);
		await h.toolStarted(2);
		h.tools[0].finish('read it');
		await until('first result', () => h.toolStates()[0] === 'Read:success');
		await closeWindow();
		h.reload();
		assert.deepStrictEqual(h.toolStates(), ['Read:success', 'Grep:rejected']);
		h.assertSettled();
	});

	test('a request that waited for approval can still be approved after a restart, with its params whole', async () => {
		h.globalSettings.autoApprove = {};
		const contents = 'y'.repeat(50_000);
		h.reply(await h.send(), '', [['Write', { path: '/p/a.ts', contents }]]);
		await until('approval', () => h.running() === 'awaiting_user');
		await closeWindow();
		h.reload();
		assert.strictEqual(h.running(), 'awaiting_user');
		h.service.approveLatestToolRequest(h.id);
		await h.toolStarted();
		assert.strictEqual(h.tools[0].params.contents.length, contents.length);
		assert.strictEqual(h.tools[0].params.path.fsPath, '/p/a.ts');
	});

	test('a large file in a checkpoint survives a restart whole', async () => {
		const big = 'z'.repeat(60_000);
		h.files.set('/p/a.ts', big);
		h.reply(await h.send(), '', [['Write', { path: '/p/a.ts' }]]);
		await h.toolStarted(); h.files.set('/p/a.ts', 'small'); h.tools[0].finish('ok');
		h.reply(await h.nextRequest(1), 'done');
		await until('idle', () => h.running() === undefined);
		await closeWindow();
		h.reload();
		await h.service.jumpToCheckpointBeforeMessageIdx({ threadId: h.id, messageIdx: 1, jumpToUserModified: false });
		assert.strictEqual(h.files.get('/p/a.ts'), big);
	});

	test('chats survive a restart with name, pin and archive, and a deleted one can be brought back', async () => {
		const a = h.id;
		h.reply(await h.send('about a'), 'ok');
		await until('idle', () => h.running() === undefined);
		h.service.renameThread(a, '  My  chat ');
		h.service.setThreadPinned(a, true);
		const b = h.service.forkThread(a, h.messages(a).length - 1)!;
		assert.strictEqual(h.id, b);
		h.service.setThreadArchived(b, true);
		assert.strictEqual(h.id, a, 'archiving the open chat closes its tab');
		await closeWindow();
		h.reload();
		assert.strictEqual(h.service.getThread(a)?.title, 'My chat');
		assert.strictEqual(h.service.getThread(a)?.isPinned, true);
		assert.ok(h.service.getThread(b)?.archivedAt);

		h.service.deleteThread(a);
		assert.strictEqual(h.service.getThread(a), undefined);
		assert.strictEqual(h.service.restoreDeletedThread(a), true);
		assert.strictEqual(h.service.getThread(a)?.messages.length, 3);
		assert.strictEqual(h.service.restoreDeletedThread(a), false);
	});

	test('tabs: open, close, reorder, and come back after a restart', async () => {
		const ids: string[] = [];
		for (const text of ['one', 'two', 'three']) {
			h.service.openNewThread();
			ids.push(h.id);
			h.reply(await h.send(text), 'ok');
			await until('idle', () => h.running() === undefined);
		}
		assert.deepStrictEqual(h.service.state.openTabIds, ids);
		h.service.moveChatTab(ids[2], 0);
		h.service.switchToThread(ids[0]);
		await closeWindow();
		h.reload();
		assert.deepStrictEqual(h.service.state.openTabIds, [ids[2], ids[0], ids[1]]);
		assert.strictEqual(h.id, ids[0]);
		h.service.closeChatTab(ids[0]);
		assert.strictEqual(h.id, ids[1]);
		h.service.closeChatTab(ids[2]);
		h.service.closeChatTab(ids[1]);
		assert.strictEqual(h.messages().length, 0, 'closing the last tab leaves an empty chat');
		assert.deepStrictEqual(h.service.state.openTabIds, [h.id]);
		h.service.switchToThread(ids[1]);
		assert.deepStrictEqual(h.service.state.openTabIds, [ids[1]], 'an unused empty chat gives its tab away');
	});

	test('a chat is named once by the model, and never over a name the user gave', async () => {
		h.globalSettings.autoGenerateChatTitles = true;
		h.reply(await h.send('please fix the divide helper'), 'Fixed it.');
		const titleRequest = await h.nextRequest(1);
		assert.strictEqual(titleRequest.logging.loggingName, 'Chat - Title');
		assert.strictEqual(h.running(), undefined, 'the chat does not wait for its name');
		h.reply(titleRequest, '"Fix divide helper."');
		await until('title', () => h.service.getThread(h.id)?.title === 'Fix divide helper');
		h.reply(await h.send('more'), 'ok');
		await tick(20);
		assert.strictEqual(h.llm.length, 3, 'named only once');

		h.service.openNewThread();
		h.reply(await h.send('another'), 'ok');
		const late = await h.nextRequest(4);
		h.service.renameThread(h.id, 'Mine');
		h.reply(late, 'Model name');
		await tick(20);
		assert.strictEqual(h.service.getThread(h.id)?.title, 'Mine');
	});

	test('empty chats are not stored', async () => {
		h.service.openNewThread({ forceNew: true });
		await closeWindow();
		assert.deepStrictEqual(h.storage.keys(StorageScope.APPLICATION, 0).filter(k => k.startsWith('orbit.chatThread.')), []);
		h.reload();
	});
});
