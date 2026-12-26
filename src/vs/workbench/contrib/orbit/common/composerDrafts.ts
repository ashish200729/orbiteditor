/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import { RunOnceScheduler } from '../../../../base/common/async.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { StagingSelectionItem, TextQuoteAttachment } from './chatThreadServiceTypes.js';
import { COMPOSER_DRAFTS_STORAGE_KEY } from './storageKeys.js';

export type ComposerDraft = {
	text: string;
	selections?: StagingSelectionItem[];
	textQuotes?: TextQuoteAttachment[];
};

type StoredDraft = ComposerDraft & { updatedAt: number };

const MAX_DRAFTS = 50;

const isEmpty = (draft: ComposerDraft): boolean => !draft.text.trim() && !draft.selections?.length && !draft.textQuotes?.length;

/** Unsent messages, one per thread. Reads come from memory; writes reach storage shortly after, and always before the window closes. */
export class ComposerDraftStore extends Disposable {
	private readonly drafts: Map<string, StoredDraft>;
	private readonly saver = this._register(new RunOnceScheduler(() => this.save(), 500));

	constructor(private readonly storage: Pick<IStorageService, 'get' | 'store' | 'remove' | 'onWillSaveState'>) {
		super();
		this.drafts = new Map(this.load());
		this._register(this.storage.onWillSaveState(() => {
			if (this.saver.isScheduled()) {
				this.saver.cancel();
				this.save();
			}
		}));
	}

	get(threadId: string): ComposerDraft | undefined {
		return this.drafts.get(threadId);
	}

	set(threadId: string, draft: ComposerDraft): void {
		if (isEmpty(draft)) {
			if (!this.drafts.delete(threadId)) return;
		} else {
			this.drafts.set(threadId, { ...draft, updatedAt: Date.now() });
		}
		this.saver.schedule();
	}

	private load(): [string, StoredDraft][] {
		const raw = this.storage.get(COMPOSER_DRAFTS_STORAGE_KEY, StorageScope.WORKSPACE);
		if (!raw) return [];
		try {
			const parsed = JSON.parse(raw, (_key, value) => value && typeof value === 'object' && value.$mid === 1 ? URI.revive(value) : value);
			return Object.entries(parsed as Record<string, StoredDraft>).filter(([, draft]) => typeof draft?.text === 'string');
		} catch {
			return [];
		}
	}

	private save(): void {
		const newest = [...this.drafts].sort((a, b) => b[1].updatedAt - a[1].updatedAt).slice(0, MAX_DRAFTS);
		if (newest.length === 0) {
			this.storage.remove(COMPOSER_DRAFTS_STORAGE_KEY, StorageScope.WORKSPACE);
			return;
		}
		// Screenshots are about 1 MB each and can be taken again.
		const text = JSON.stringify(Object.fromEntries(newest), (key, value) => key === 'screenshot' ? null : value);
		this.storage.store(COMPOSER_DRAFTS_STORAGE_KEY, text, StorageScope.WORKSPACE, StorageTarget.MACHINE);
	}
}

const storeOfStorage = new WeakMap<object, ComposerDraftStore>();

/** One store per window. The sidebar and the Agents window are separate bundles that write the same key. */
export const getComposerDraftStore = (storage: IStorageService): ComposerDraftStore => {
	let store = storeOfStorage.get(storage);
	if (!store) storeOfStorage.set(storage, store = new ComposerDraftStore(storage));
	return store;
};
