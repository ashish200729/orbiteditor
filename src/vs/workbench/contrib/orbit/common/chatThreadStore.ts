/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { authorOfStoredThread, isWorthStoring, needsStoring, parseLegacyThreads, parseThread, serializeThread, StoredThread, threadIdsBeyondLimit } from './chatThreadPersistence.js';
import { CHAT_THREAD_STORAGE_PREFIX, THREAD_STORAGE_KEY } from './storageKeys.js';

/** Reading every chat happens while the window starts, so the number of stored chats is bounded. */
export const MAX_PERSISTED_THREADS = 200;

/** Reads and writes chats, one storage key per chat. */
export class ChatThreadStore<T extends StoredThread> extends Disposable {
	/** The version of each chat that storage holds. Threads are immutable, so identity tells what changed. */
	private readonly _stored = new Map<string, T>();
	private readonly _savedAt = new Map<string, number>();
	/** Deletes the main process has not reported back yet. */
	private readonly _ownDeletes = new Set<string>();
	private readonly _windowId = generateUuid();

	private readonly _onDidChangeInOtherWindow = this._register(new Emitter<{ id: string; thread: T | undefined }>());
	readonly onDidChangeInOtherWindow: Event<{ id: string; thread: T | undefined }> = this._onDidChangeInOtherWindow.event;

	constructor(private readonly _storage: IStorageService) {
		super();
		this._register(this._storage.onDidChangeValue(StorageScope.APPLICATION, undefined, this._store)(e => {
			if (!e.external || !e.key.startsWith(CHAT_THREAD_STORAGE_PREFIX)) { return; }
			const id = e.key.slice(CHAT_THREAD_STORAGE_PREFIX.length);
			// The main process reports every write to every window, also to its author. By then this window may be a version ahead.
			const author = authorOfStoredThread(this._storage.get(e.key, StorageScope.APPLICATION));
			if (author?.windowId === this._windowId || (author && author.savedAt < (this._savedAt.get(id) ?? 0))) { return; }
			if (!author && this._ownDeletes.delete(id)) { return; }
			const thread = this._read(id);
			if (thread) { this._stored.set(id, thread); } else { this._stored.delete(id); }
			this._onDidChangeInOtherWindow.fire({ id, thread });
		}));
	}

	private _read(id: string): T | undefined {
		const raw = this._storage.get(CHAT_THREAD_STORAGE_PREFIX + id, StorageScope.APPLICATION);
		return raw === undefined ? undefined : parseThread<T>(raw, id);
	}

	private _write(thread: T): void {
		const savedAt = Date.now();
		this._savedAt.set(thread.id, savedAt);
		this._storage.store(CHAT_THREAD_STORAGE_PREFIX + thread.id, serializeThread(thread, { windowId: this._windowId, savedAt }), StorageScope.APPLICATION, StorageTarget.USER);
		this._stored.set(thread.id, thread);
	}

	private _storedIds(): string[] {
		return this._storage.keys(StorageScope.APPLICATION, StorageTarget.USER)
			.filter(k => k.startsWith(CHAT_THREAD_STORAGE_PREFIX))
			.map(k => k.slice(CHAT_THREAD_STORAGE_PREFIX.length));
	}

	/** Reads every chat. A value that cannot be read is skipped and left where it is. */
	load(): T[] {
		for (const id of this._storedIds()) {
			const thread = this._read(id);
			if (thread) { this._stored.set(id, thread); }
			else { console.error(`[chatThreadStore] Chat ${id} could not be read and was skipped`); }
		}
		this._adoptLegacyThreads();
		for (const id of threadIdsBeyondLimit([...this._stored.values()], MAX_PERSISTED_THREADS)) { this.delete(id); }
		return [...this._stored.values()];
	}

	/** Older builds kept all chats in one value. */
	private _adoptLegacyThreads(): void {
		const raw = this._storage.get(THREAD_STORAGE_KEY, StorageScope.APPLICATION);
		if (!raw) { return; }
		const { threads, isDamaged } = parseLegacyThreads<T>(raw);
		if (isDamaged) {
			console.error(`[chatThreadStore] Stored chats were damaged; recovered ${threads.length}`);
			this._storage.store(THREAD_STORAGE_KEY + '.damaged', raw, StorageScope.APPLICATION, StorageTarget.MACHINE);
		}
		for (const thread of threads) {
			const known = this._stored.get(thread.id);
			if (isWorthStoring(thread) && (!known || known.lastModified < thread.lastModified)) { this._write(thread); }
		}
		this._storage.remove(THREAD_STORAGE_KEY, StorageScope.APPLICATION);
	}

	/** Writes the chats that changed since the last save. Never removes a chat: see `delete`. */
	save(threads: Iterable<T | undefined>): void {
		// Two windows adding chats at the same moment can lose one from the shared key list; storing it again restores it.
		const listed = new Set(this._storedIds());
		for (const thread of threads) {
			if (!thread || !isWorthStoring(thread)) { continue; }
			const stored = this._stored.get(thread.id);
			if (listed.has(thread.id) && !needsStoring(stored, thread)) { continue; }
			try {
				this._write(thread);
			} catch (error) {
				console.error(`[chatThreadStore] Chat ${thread.id} could not be saved`, error);
			}
		}
	}

	delete(id: string): void {
		if (this._stored.delete(id)) { this._ownDeletes.add(id); }
		this._storage.remove(CHAT_THREAD_STORAGE_PREFIX + id, StorageScope.APPLICATION);
	}
}
