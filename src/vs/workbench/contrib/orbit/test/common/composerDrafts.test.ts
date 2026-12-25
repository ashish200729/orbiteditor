/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import { URI } from '../../../../../base/common/uri.js';
import { InMemoryStorageService, StorageScope, StorageTarget, WillSaveStateReason } from '../../../../../platform/storage/common/storage.js';
import { ComposerDraftStore } from '../../common/composerDrafts.js';
import { COMPOSER_DRAFTS_STORAGE_KEY } from '../../common/storageKeys.js';

suite('composerDrafts', () => {
	const reload = async (storage: InMemoryStorageService, store: ComposerDraftStore) => {
		await storage.flush(WillSaveStateReason.SHUTDOWN);
		store.dispose();
		return new ComposerDraftStore(storage);
	};

	test('a draft with an attached file is there after a reload', async () => {
		const storage = new InMemoryStorageService();
		const store = new ComposerDraftStore(storage);
		store.set('a', { text: 'fix this', selections: [{ type: 'File', uri: URI.file('/w/a.ts'), language: 'typescript', state: { wasAddedAsCurrentFile: false } }] });
		const draft = (await reload(storage, store)).get('a');
		assert.strictEqual(draft?.text, 'fix this');
		const selection = draft.selections?.[0];
		assert.ok(selection?.type === 'File' && URI.isUri(selection.uri) && selection.uri.path === '/w/a.ts');
	});

	test('clearing the text forgets the draft', async () => {
		const storage = new InMemoryStorageService();
		const store = new ComposerDraftStore(storage);
		store.set('a', { text: 'hello' });
		store.set('a', { text: '  ' });
		assert.strictEqual((await reload(storage, store)).get('a'), undefined);
	});

	test('unreadable storage does not stop the message box from opening', () => {
		const storage = new InMemoryStorageService();
		storage.store(COMPOSER_DRAFTS_STORAGE_KEY, '{"a":', StorageScope.WORKSPACE, StorageTarget.MACHINE);
		assert.strictEqual(new ComposerDraftStore(storage).get('a'), undefined);
	});
});
