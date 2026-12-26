/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { InMemoryStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { parseLegacyThreads, parseThread, serializeThread, StoredThread } from '../../common/chatThreadPersistence.js';
import { ChatThreadStore, MAX_PERSISTED_THREADS } from '../../common/chatThreadStore.js';
import { ChatMessage } from '../../common/chatThreadServiceTypes.js';
import { CHAT_THREAD_STORAGE_PREFIX, THREAD_STORAGE_KEY } from '../../common/storageKeys.js';

const idOf = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const user = (text: string): ChatMessage => ({ role: 'user', content: text, displayContent: text, selections: [], state: { stagingSelections: [], isBeingEdited: false } });
const thread = (n: number, more: Partial<StoredThread> = {}): StoredThread => ({
	id: idOf(n), createdAt: '2026-01-01T00:00:00.000Z', lastModified: new Date(Date.UTC(2026, 0, 1) + n * 60_000).toISOString(), messages: [user(`chat ${n} with "quotes" and } braces {`)],
	state: { currCheckpointIdx: null, stagingSelections: [], linksOfMessageIdx: {} }, ...more,
});
const SCOPE = StorageScope.APPLICATION;

suite('Chat storage', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();
	const newStorage = () => disposables.add(new InMemoryStorageService());
	const newStore = (storage: InMemoryStorageService) => disposables.add(new ChatThreadStore<StoredThread>(storage));
	const legacyBlob = (threads: StoredThread[]) => JSON.stringify(Object.fromEntries(threads.map(t => [t.id, t])));

	test('only the chat that changed is written again', () => {
		const storage = newStorage();
		const store = newStore(storage);
		const a = thread(1), b = thread(2);
		store.save([a, b]);
		const written: string[] = [];
		const listeners = disposables.add(new DisposableStore());
		disposables.add(storage.onDidChangeValue(SCOPE, undefined, listeners)(e => written.push(e.key)));
		store.save([a, { ...b, messages: [...b.messages, user('more')] }]);
		assert.deepStrictEqual(written, [CHAT_THREAD_STORAGE_PREFIX + b.id]);
	});

	test('chats in the old single value are adopted, and the old value is removed', () => {
		const storage = newStorage();
		const uri = URI.file('/p/a.ts');
		const withUri = thread(1, { messages: [{ ...user('x'), selections: [{ type: 'File', uri, language: 'ts', state: { wasAddedAsCurrentFile: false } }] } as ChatMessage] });
		storage.store(THREAD_STORAGE_KEY, legacyBlob([withUri, thread(2)]), SCOPE, StorageTarget.USER);
		assert.strictEqual(newStore(storage).load().length, 2);
		assert.strictEqual(storage.get(THREAD_STORAGE_KEY, SCOPE), undefined);
		const again = newStore(storage).load();
		assert.strictEqual(again.length, 2);
		const m = again.find(t => t.id === withUri.id)!.messages[0];
		assert.ok(m.role === 'user' && m.selections?.[0].type === 'File' && m.selections[0].uri.fsPath === uri.fsPath);
	});

	test('a damaged old value costs only the chats that are really broken', () => {
		const storage = newStorage();
		const blob = legacyBlob([thread(1), thread(2), thread(3)]);
		const cut = blob.slice(0, blob.length - 40); // a write that was cut off
		storage.store(THREAD_STORAGE_KEY, cut, SCOPE, StorageTarget.USER);
		assert.deepStrictEqual(newStore(storage).load().map(t => t.id), [idOf(1), idOf(2)]);
		assert.strictEqual(storage.get(THREAD_STORAGE_KEY + '.damaged', SCOPE), cut, 'the original stays available');
	});

	test('a damaged chat is skipped and left alone', () => {
		const storage = newStorage();
		newStore(storage).save([thread(1), thread(2)]);
		storage.store(CHAT_THREAD_STORAGE_PREFIX + idOf(1), '{"id":', SCOPE, StorageTarget.USER);
		const store = newStore(storage);
		assert.deepStrictEqual(store.load().map(t => t.id), [idOf(2)]);
		store.save([thread(2)]);
		assert.strictEqual(storage.get(CHAT_THREAD_STORAGE_PREFIX + idOf(1), SCOPE), '{"id":');
	});

	test('the oldest chats beyond the limit go, pinned ones stay', () => {
		const storage = newStorage();
		newStore(storage).save(Array.from({ length: MAX_PERSISTED_THREADS + 5 }, (_, n) => thread(n, { isPinned: n === 0 || undefined })));
		const ids = new Set(newStore(storage).load().map(t => t.id));
		assert.strictEqual(ids.size, MAX_PERSISTED_THREADS + 1);
		assert.ok(ids.has(idOf(0)) && !ids.has(idOf(1)) && ids.has(idOf(5)));
	});

	test('a chat written by another window is announced', () => {
		const storage = newStorage();
		const store = newStore(storage);
		const seen: (string | undefined)[] = [];
		disposables.add(store.onDidChangeInOtherWindow(e => seen.push(e.thread?.id)));
		store.save([thread(1)]);
		storage.storeAll([{ key: CHAT_THREAD_STORAGE_PREFIX + idOf(2), value: serializeThread(thread(2)), scope: SCOPE, target: StorageTarget.USER }], true);
		assert.deepStrictEqual(seen, [idOf(2)]);
	});

	test('the echo of an own, older write does not bring back the older version', () => {
		const storage = newStorage();
		const store = newStore(storage);
		const seen: unknown[] = [];
		disposables.add(store.onDidChangeInOtherWindow(e => seen.push(e)));
		const v1 = thread(1);
		store.save([v1]);
		const key = CHAT_THREAD_STORAGE_PREFIX + v1.id;
		const written = storage.get(key, SCOPE)!;
		store.save([{ ...v1, title: 'newer' }]);
		storage.storeAll([{ key, value: written, scope: SCOPE, target: StorageTarget.USER }], true);
		assert.deepStrictEqual(seen, []);
		assert.deepStrictEqual(parseThread(written, v1.id), { ...v1, filesWithUserChanges: new Set(), state: { ...v1.state, focusedMessageIdx: undefined } }, 'the author is not part of the chat');
	});

	test('long tool output is shortened, checkpoint files are stored whole or not at all', () => {
		const long = 'x'.repeat(100_000);
		const checkpoint = (code: string): ChatMessage => ({ role: 'checkpoint', type: 'user_edit', voidFileSnapshotOfURI: { '/a': { snapshottedDiffAreaOfId: {}, entireFileCode: code } }, userModifications: { voidFileSnapshotOfURI: {} } });
		const t = thread(1, { messages: [checkpoint(long), checkpoint('x'.repeat(2_000_000)), { role: 'tool', type: 'success', name: 'Grep', id: '1', content: long, result: long, params: {}, rawParams: {}, mcpServerName: undefined } as unknown as ChatMessage] });
		const [small, huge, tool] = parseThread(serializeThread(t), t.id)!.messages;
		assert.ok(small.role === 'checkpoint' && small.voidFileSnapshotOfURI['/a']?.entireFileCode === long);
		assert.ok(huge.role === 'checkpoint' && !huge.voidFileSnapshotOfURI['/a']);
		assert.ok(tool.role === 'tool' && tool.content.length < 30_000);
	});

	test('a file snapshot an older build cut short is never restored', () => {
		const t = thread(1, { messages: [{ role: 'checkpoint', type: 'user_edit', voidFileSnapshotOfURI: { '/a': { snapshottedDiffAreaOfId: {}, entireFileCode: 'half a file\n…[truncated for storage]' } }, userModifications: { voidFileSnapshotOfURI: {} } }] });
		const m = parseThread(JSON.stringify(t), t.id)!.messages[0];
		assert.ok(m.role === 'checkpoint' && !m.voidFileSnapshotOfURI['/a']);
	});

	test('anything stored by other builds becomes a usable chat or is ignored', () => {
		const { threads } = parseLegacyThreads(JSON.stringify({
			[idOf(1)]: { messages: [{ role: 'user' }, { role: 'from the future' }, null, { role: 'assistant' }] },
			[idOf(2)]: null, [idOf(3)]: { messages: 'no' },
		}));
		assert.strictEqual(threads.length, 1);
		assert.deepStrictEqual(threads[0].messages.map(m => m.role === 'user' || m.role === 'assistant' ? [m.role, m.displayContent] : []), [['user', ''], ['assistant', '']]);
		assert.deepStrictEqual(threads[0].state, { currCheckpointIdx: null, stagingSelections: [], focusedMessageIdx: undefined, linksOfMessageIdx: {} });
	});
});
