/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import { Event } from '../../../../../base/common/event.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { InMemoryStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { VoidSettingsService, VoidSettingsState } from '../../common/orbitSettingsService.js';
import { merge3, splitSecrets } from '../../common/orbitSettingsStore.js';
import { ORBIT_SECRETS_STORAGE_KEY, ORBIT_SETTINGS_STORAGE_KEY, VOID_SETTINGS_STORAGE_KEY } from '../../common/storageKeys.js';

const APP = StorageScope.APPLICATION;

/** A keyring that can be missing or locked. */
class FakeKeyring {
	available = true;
	failDecrypt = false;
	async isEncryptionAvailable() { return this.available; }
	async encrypt(value: string) { if (!this.available) { throw new Error('no keyring'); } return 'cipher:' + Buffer.from(value).toString('base64'); }
	async decrypt(value: string) { if (!this.available || this.failDecrypt) { throw new Error('locked'); } return Buffer.from(value.slice('cipher:'.length), 'base64').toString(); }
}

/** The storage of several windows of one app: a write in one shows up in the others as an external change. */
class SharedDisk {
	private readonly _windows: InMemoryStorageService[] = [];
	open(store: DisposableStore): InMemoryStorageService {
		const mine = store.add(new InMemoryStorageService());
		if (this._windows[0]) {
			for (const key of this._windows[0].keys(APP, StorageTarget.MACHINE).concat(this._windows[0].keys(APP, StorageTarget.USER))) {
				mine.store(key, this._windows[0].get(key, APP)!, APP, StorageTarget.MACHINE);
			}
		}
		this._windows.push(mine);
		store.add(mine.onDidChangeValue(APP, undefined, store)(e => {
			if (e.external) { return; }
			const value = mine.get(e.key, APP);
			for (const other of this._windows) {
				if (other !== mine) { other.storeAll([{ key: e.key, value, scope: APP, target: StorageTarget.MACHINE }], true); }
			}
		}));
		return mine;
	}
}

suite('Orbit settings persistence', () => {
	let disposables: DisposableStore;
	let keyring: FakeKeyring;
	setup(() => { disposables = new DisposableStore(); keyring = new FakeKeyring(); });
	teardown(() => disposables.dispose());

	const start = async (storage: InMemoryStorageService) => {
		const clinePass = { onDidChangeState: Event.None, getState: async () => ({ isAuthenticated: false }) };
		const service = disposables.add(new VoidSettingsService(storage, keyring as any, { capture() { } } as any, clinePass as any));
		await service.waitForInitState;
		return service;
	};
	const newStorage = () => disposables.add(new InMemoryStorageService());
	const settle = () => new Promise(r => setTimeout(r, 5));
	const everythingOnDisk = (storage: InMemoryStorageService) => [StorageTarget.USER, StorageTarget.MACHINE].flatMap(t => storage.keys(APP, t)).map(k => storage.get(k, APP)).join('\n');

	const legacyBlob = async (state: object) => keyring.encrypt(JSON.stringify(state));
	const legacyState = {
		settingsOfProvider: { anthropic: { apiKey: 'sk-ant-old', models: [{ modelName: 'my-model', type: 'custom', isHidden: false }] }, orbit: { models: [] } },
		globalSettings: { aiInstructions: 'use tabs', autoApprove: { edits: true }, isOnboardingComplete: true },
		modelSelectionOfFeature: { Chat: { providerName: 'anthropic', modelName: 'my-model' } },
		mcpUserStateOfName: { github: { isOn: false } },
	};
	const assertLegacyValues = (s: VoidSettingsState) => {
		assert.strictEqual(s.settingsOfProvider.anthropic.apiKey, 'sk-ant-old');
		assert.ok(s.settingsOfProvider.anthropic.models.some(m => m.modelName === 'my-model'));
		assert.strictEqual(s.globalSettings.aiInstructions, 'use tabs');
		assert.deepStrictEqual(s.globalSettings.autoApprove, { edits: true });
		assert.strictEqual(s.modelSelectionOfFeature.Chat?.modelName, 'my-model');
		assert.strictEqual(s.mcpUserStateOfName.github?.isOn, false);
	};

	test('settings and keys survive a restart, and the key is never readable on disk', async () => {
		const storage = newStorage();
		const a = await start(storage);
		await a.setSettingOfProvider('anthropic', 'apiKey', 'sk-ant-secret');
		await a.setSettingOfProvider('openAICompatible', 'headersJSON', '{"Authorization":"Bearer header-secret"}');
		await a.setSettingOfProvider('vLLM', 'endpoint', 'http://user:url-secret@host:8000');
		await a.setGlobalSetting('semanticEmbeddingApiKey', 'embedding-secret');
		await a.setGlobalSetting('aiInstructions', 'be brief');

		assert.doesNotMatch(everythingOnDisk(storage), /secret/);
		const b = await start(storage);
		assert.strictEqual(b.state.settingsOfProvider.anthropic.apiKey, 'sk-ant-secret');
		assert.match(b.state.settingsOfProvider.openAICompatible.headersJSON!, /header-secret/);
		assert.match(b.state.settingsOfProvider.vLLM.endpoint!, /url-secret/);
		assert.strictEqual(b.state.globalSettings.semanticEmbeddingApiKey, 'embedding-secret');
		assert.strictEqual(b.state.globalSettings.aiInstructions, 'be brief');
	});

	test('without a keyring everything except keys is saved, and saving never fails', async () => {
		keyring.available = false;
		const storage = newStorage();
		const a = await start(storage);
		await a.setGlobalSetting('isOnboardingComplete', true);
		assert.strictEqual(a.secretStorageStatus, 'encrypted', 'nothing to warn about before there is a key');
		await a.setSettingOfProvider('anthropic', 'apiKey', 'sk-ant-secret');

		assert.strictEqual(a.state.settingsOfProvider.anthropic.apiKey, 'sk-ant-secret', 'the key works for this session');
		assert.strictEqual(a.secretStorageStatus, 'unsaved');
		assert.doesNotMatch(everythingOnDisk(storage), /sk-ant-secret/);
		const b = await start(storage);
		assert.strictEqual(b.state.globalSettings.isOnboardingComplete, true);
		assert.strictEqual(b.state.settingsOfProvider.anthropic.apiKey, '');
	});

	test('with consent keys are stored readable, and are encrypted once a keyring exists', async () => {
		keyring.available = false;
		const storage = newStorage();
		const a = await start(storage);
		await a.setSettingOfProvider('anthropic', 'apiKey', 'sk-ant-secret');
		await a.storeSecretsUnencrypted();
		await a.setSettingOfProvider('openAI', 'apiKey', 'sk-second');
		assert.strictEqual(a.secretStorageStatus, 'plaintext');

		const b = await start(storage);
		assert.strictEqual(b.state.settingsOfProvider.anthropic.apiKey, 'sk-ant-secret');
		assert.strictEqual(b.state.settingsOfProvider.openAI.apiKey, 'sk-second');

		keyring.available = true;
		const c = await start(storage);
		assert.strictEqual(c.secretStorageStatus, 'encrypted');
		assert.strictEqual(c.state.settingsOfProvider.openAI.apiKey, 'sk-second');
		assert.doesNotMatch(everythingOnDisk(storage), /sk-/);
	});

	test('keys typed without a keyring are saved after the user unlocks it', async () => {
		keyring.available = false;
		const storage = newStorage();
		const a = await start(storage);
		await a.setSettingOfProvider('anthropic', 'apiKey', 'sk-ant-secret');
		keyring.available = true;
		await a.retrySecretStorage();
		assert.strictEqual(a.secretStorageStatus, 'encrypted');
		assert.strictEqual((await start(storage)).state.settingsOfProvider.anthropic.apiKey, 'sk-ant-secret');
	});

	test('the old encrypted blob is migrated, kept for one restart, then removed', async () => {
		const storage = newStorage();
		storage.store(VOID_SETTINGS_STORAGE_KEY, await legacyBlob(legacyState), APP, StorageTarget.USER);
		assertLegacyValues((await start(storage)).state);
		assert.ok(storage.get(VOID_SETTINGS_STORAGE_KEY, APP), 'the previous version can still be started');
		assert.doesNotMatch(everythingOnDisk(storage), /sk-ant-old/);

		assertLegacyValues((await start(storage)).state);
		assert.strictEqual(storage.get(VOID_SETTINGS_STORAGE_KEY, APP), undefined);
		assertLegacyValues((await start(storage)).state);
	});

	test('a locked keyring at startup loses nothing, and changes made meanwhile are merged in', async () => {
		const storage = newStorage();
		storage.store(VOID_SETTINGS_STORAGE_KEY, await legacyBlob(legacyState), APP, StorageTarget.USER);
		keyring.available = false;
		const a = await start(storage);
		assert.strictEqual(a.secretStorageStatus, 'locked');
		await a.setGlobalSetting('enableAgentCompletionSound', false);

		keyring.available = true;
		const b = await start(storage);
		assertLegacyValues(b.state);
		assert.strictEqual(b.state.globalSettings.enableAgentCompletionSound, false);
	});

	test('unlocking the keyring brings back keys and the model that needs them', async () => {
		const storage = newStorage();
		const first = await start(storage);
		await first.setSettingOfProvider('anthropic', 'apiKey', 'sk-ant-old');
		first.addModel('anthropic', 'my-model');
		await first.setModelSelectionOfFeature('Chat', { providerName: 'anthropic', modelName: 'my-model' });

		keyring.failDecrypt = true;
		const a = await start(storage);
		assert.strictEqual(a.secretStorageStatus, 'locked');
		await a.setGlobalSetting('aiInstructions', 'typed while locked');
		keyring.failDecrypt = false;
		await a.retrySecretStorage();
		assert.strictEqual(a.state.settingsOfProvider.anthropic.apiKey, 'sk-ant-old');
		assert.strictEqual(a.state.modelSelectionOfFeature.Chat?.modelName, 'my-model');
		assert.strictEqual(a.state.globalSettings.aiInstructions, 'typed while locked');
	});

	test('two windows changing different settings keep both changes', async () => {
		const disk = new SharedDisk();
		const a = await start(disk.open(disposables)), storageB = disk.open(disposables), b = await start(storageB);
		await Promise.all([
			a.setSettingOfProvider('anthropic', 'apiKey', 'sk-a'),
			b.setGlobalSetting('aiInstructions', 'from b'),
		]);
		await settle();
		await Promise.all([b.setSettingOfProvider('openAI', 'apiKey', 'sk-b'), a.setGlobalSetting('enableAgentCompletionSound', false)]);
		await settle();
		for (const s of [a, b, await start(storageB)]) {
			assert.strictEqual(s.state.settingsOfProvider.anthropic.apiKey, 'sk-a');
			assert.strictEqual(s.state.settingsOfProvider.openAI.apiKey, 'sk-b');
			assert.strictEqual(s.state.globalSettings.aiInstructions, 'from b');
			assert.strictEqual(s.state.globalSettings.enableAgentCompletionSound, false);
		}
	});

	test('switching the chat mode in one window leaves the other window alone', async () => {
		const disk = new SharedDisk();
		const a = await start(disk.open(disposables)), b = await start(disk.open(disposables));
		await a.setGlobalSetting('chatMode', 'plan');
		await settle();
		assert.strictEqual(b.state.globalSettings.chatMode, 'agent');
	});

	test('unreadable settings are set aside and reported, not deleted', async () => {
		const storage = newStorage();
		storage.store(ORBIT_SETTINGS_STORAGE_KEY, '{"version":1,"state":{"glob', APP, StorageTarget.USER);
		const a = await start(storage);
		assert.strictEqual(a.didRecoverFromCorruption, true);
		assert.strictEqual(storage.get(`${ORBIT_SETTINGS_STORAGE_KEY}.bak`, APP), '{"version":1,"state":{"glob');
		assert.strictEqual((await start(storage)).didRecoverFromCorruption, false);
	});

	test('values of the wrong kind fall back to their default', async () => {
		const storage = newStorage();
		storage.store(ORBIT_SETTINGS_STORAGE_KEY, JSON.stringify({ version: 1, state: { globalSettings: { autoApprove: true, disabledSkills: 'x', aiInstructions: 'kept' }, settingsOfProvider: { ollama: { endpoint: 5, models: 'none' }, openAI: null }, optionsOfModelSelection: null } }), APP, StorageTarget.USER);
		const { state } = await start(storage);
		assert.deepStrictEqual(state.globalSettings.autoApprove, {});
		assert.deepStrictEqual(state.globalSettings.disabledSkills, []);
		assert.strictEqual(state.globalSettings.aiInstructions, 'kept');
		assert.strictEqual(typeof state.settingsOfProvider.ollama.endpoint, 'string');
		assert.ok(state.settingsOfProvider.openAI.models.length > 0);
	});

	test('settings of a newer version survive a change made by this one', async () => {
		const storage = newStorage();
		storage.store(ORBIT_SETTINGS_STORAGE_KEY, JSON.stringify({ version: 9, extra: 1, state: { globalSettings: { futureSetting: 'x' }, settingsOfProvider: { futureProvider: { region: 'eu' } }, futureSection: { a: 1 } } }), APP, StorageTarget.USER);
		const a = await start(storage);
		await a.setGlobalSetting('aiInstructions', 'hi');
		const onDisk = JSON.parse(storage.get(ORBIT_SETTINGS_STORAGE_KEY, APP)!);
		assert.strictEqual(onDisk.version, 9);
		assert.strictEqual(onDisk.extra, 1);
		assert.strictEqual(onDisk.state.globalSettings.futureSetting, 'x');
		assert.deepStrictEqual(onDisk.state.settingsOfProvider.futureProvider, { region: 'eu' });
		assert.deepStrictEqual(onDisk.state.futureSection, { a: 1 });
		assert.strictEqual(onDisk.state.globalSettings.aiInstructions, 'hi');
	});

	test('reporting the same detected models again neither writes nor notifies', async () => {
		const storage = newStorage();
		const a = await start(storage);
		a.setAutodetectedModels('ollama', ['llama3'], {});
		let notified = 0, written = 0;
		disposables.add(a.onDidChangeState(() => notified++));
		disposables.add(storage.onDidChangeValue(APP, undefined, disposables)(() => written++));
		a.setAutodetectedModels('ollama', ['llama3'], {});
		await settle();
		assert.deepStrictEqual({ notified, written }, { notified: 0, written: 0 });
	});

	test('connecting a provider whose models are all off turns on a few of them', async () => {
		const a = await start(newStorage());
		assert.ok(a.state.settingsOfProvider.anthropic.models.every(m => m.isHidden));
		await a.setSettingOfProvider('anthropic', 'apiKey', 'sk-ant');
		const on = a.state.settingsOfProvider.anthropic.models.filter(m => !m.isHidden);
		assert.strictEqual(on.length, 3);

		for (const { modelName } of on) { a.toggleModelHidden('anthropic', modelName); }
		await a.setSettingOfProvider('anthropic', 'apiKey', 'sk-ant-new');
		assert.ok(a.state.settingsOfProvider.anthropic.models.every(m => m.isHidden), 'a later key change keeps what the user chose');
	});

	test('a server without a key counts as set up', async () => {
		const a = await start(newStorage());
		await a.setSettingOfProvider('openAICompatible', 'endpoint', 'http://localhost:8080/v1');
		assert.strictEqual(a.state.settingsOfProvider.openAICompatible._didFillInProviderSettings, true);
	});

	test('a model picked for Apply stays when it does not follow Chat', async () => {
		const a = await start(newStorage());
		a.setAutodetectedModels('ollama', ['one', 'two'], {});
		await a.setGlobalSetting('syncApplyToChat', false);
		await a.setModelSelectionOfFeature('Apply', { providerName: 'ollama', modelName: 'two' });
		await a.setModelSelectionOfFeature('Chat', { providerName: 'ollama', modelName: 'one' });
		assert.strictEqual(a.state.modelSelectionOfFeature.Apply?.modelName, 'two');
		assert.strictEqual(a.state.modelSelectionOfFeature.SCM?.modelName, 'one');
	});

	test('removing an MCP server forgets its state', async () => {
		const storage = newStorage();
		const a = await start(storage);
		await a.addMCPUserStateOfNames({ github: { isOn: false }, linear: { isOn: true } });
		await a.removeMCPUserStateOfNames(['github']);
		assert.deepStrictEqual(Object.keys((await start(storage)).state.mcpUserStateOfName), ['linear']);
	});

	test('a deleted key stays deleted', async () => {
		const storage = newStorage();
		const a = await start(storage);
		await a.setSettingOfProvider('anthropic', 'apiKey', 'sk-ant');
		await a.setSettingOfProvider('anthropic', 'apiKey', '');
		assert.strictEqual((await start(storage)).state.settingsOfProvider.anthropic.apiKey, '');
		assert.strictEqual(storage.get(ORBIT_SECRETS_STORAGE_KEY, APP), undefined);
	});

	test('export leaves keys out, and importing that file keeps the current keys', async () => {
		const a = await start(newStorage());
		await a.setSettingOfProvider('anthropic', 'apiKey', 'sk-ant');
		await a.setGlobalSetting('aiInstructions', 'exported');
		const file = JSON.parse(JSON.stringify(a.exportState({ includeSecrets: false })));
		assert.doesNotMatch(JSON.stringify(file), /sk-ant/);
		assert.match(JSON.stringify(a.exportState({ includeSecrets: true })), /sk-ant/);
		await a.setGlobalSetting('aiInstructions', 'changed');
		await a.importState(file);
		assert.strictEqual(a.state.globalSettings.aiInstructions, 'exported');
		assert.strictEqual(a.state.settingsOfProvider.anthropic.apiKey, 'sk-ant');
		await assert.rejects(a.importState({ hello: 1 }), /does not contain Orbit settings/);
		await a.resetState();
		assert.strictEqual(a.state.globalSettings.aiInstructions, '');
		assert.strictEqual(a.state.settingsOfProvider.anthropic.apiKey, 'sk-ant');
	});

	test('merge3 keeps both sides and splitSecrets only moves credentials', () => {
		assert.deepStrictEqual(merge3({ a: 1, b: 1, c: { x: 1 } }, { a: 2, b: 1, c: { x: 1, y: 2 } }, { a: 1, c: { x: 3 }, d: 4 }), { a: 2, c: { x: 3, y: 2 }, d: 4 });
		const { general, secrets } = splitSecrets({ settingsOfProvider: { ollama: { endpoint: 'http://localhost:11434' }, openAI: { apiKey: 'k' } }, apiKey: 'not a provider key' });
		assert.deepStrictEqual(secrets, { settingsOfProvider: { openAI: { apiKey: 'k' } } });
		assert.deepStrictEqual(general, { settingsOfProvider: { ollama: { endpoint: 'http://localhost:11434' }, openAI: {} }, apiKey: 'not a provider key' });
	});
});
