/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import { IEncryptionService } from '../../../../platform/encryption/common/encryptionService.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { ORBIT_SECRETS_STORAGE_KEY, ORBIT_SETTINGS_STORAGE_KEY, VOID_SETTINGS_STORAGE_KEY } from './storageKeys.js';

/**
 * Persistence for Orbit settings.
 *
 * Settings live under two application-storage keys: everything that is not a credential as plain JSON, and the
 * credentials encrypted by the OS keyring. Without a keyring (common on Linux) only the credentials are affected.
 *
 * Every write is a delta: `merge3(base, ours, onDisk)` changes only what this window changed, so a second window, or a
 * newer Orbit version with settings this one does not know, never loses anything.
 */

export type SettingsTree = { [key: string]: unknown };

export type SecretStorageStatus =
	/** Saved, encrypted by the operating system. */
	| 'encrypted'
	/** The user agreed to keep keys in a readable file. */
	| 'plaintext'
	/** There are keys but no keyring to encrypt them with: they last until Orbit closes. */
	| 'unsaved'
	/** Saved keys exist but the keyring cannot decrypt them right now. */
	| 'locked';

type SettingsEnvelope = { version: number; legacyMerged?: boolean; state: SettingsTree };
type SecretsEnvelope = { version: number; encrypted?: string; plaintext?: SettingsTree };

const ENVELOPE_VERSION = 1;
export const backupKeyOf = (key: string) => `${key}.bak`;

const isTree = (v: unknown): v is SettingsTree => typeof v === 'object' && v !== null && !Array.isArray(v);

const isEqual = (a: unknown, b: unknown): boolean => {
	if (a === b) { return true; }
	if (isTree(a) && isTree(b)) {
		return [...new Set([...Object.keys(a), ...Object.keys(b)])].every(k => isEqual(a[k], b[k]));
	}
	return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, i) => isEqual(x, b[i]));
};
export const settingsValueEquals = isEqual;

/** Three-way merge. Objects merge per key, everything else is atomic. On a real conflict `ours` wins. */
export const merge3 = (base: unknown, ours: unknown, theirs: unknown): unknown => {
	if (isEqual(ours, base)) { return theirs; }
	if (isEqual(theirs, base)) { return ours; }
	if (!isTree(ours) || (theirs !== undefined && !isTree(theirs))) { return ours; }
	const b = isTree(base) ? base : {}, t = theirs ?? {};
	const merged: SettingsTree = {};
	for (const key of new Set([...Object.keys(ours), ...Object.keys(t)])) {
		const value = merge3(b[key], ours[key], t[key]);
		if (value !== undefined) { merged[key] = value; }
	}
	return merged;
};
const mergeTrees = (base: SettingsTree, ours: SettingsTree, theirs: SettingsTree) => (merge3(base, ours, theirs) ?? {}) as SettingsTree;

/** Overlay `top` on `bottom`, objects per key. */
export const overlay = (bottom: SettingsTree, top: SettingsTree): SettingsTree => {
	const result: SettingsTree = { ...bottom };
	for (const [key, value] of Object.entries(top)) {
		const below = result[key];
		result[key] = isTree(value) && isTree(below) ? overlay(below, value) : value;
	}
	return result;
};

const hasCredentialsInUrl = (value: string) => /^[a-z][a-z0-9+.-]*:\/\/[^/?#]*@/i.test(value.trim());

const isSecret = (path: readonly string[], value: unknown): boolean => {
	if (typeof value !== 'string' || !value.trim()) { return false; }
	const name = path[path.length - 1];
	if (path[0] === 'settingsOfProvider' && path.length === 3) {
		return name === 'apiKey' || (name === 'headersJSON' && value.trim() !== '{}') || (name === 'endpoint' && hasCredentialsInUrl(value));
	}
	if (path[0] === 'globalSettings' && path.length === 2) {
		return name === 'semanticEmbeddingApiKey' || (name === 'semanticEmbeddingEndpoint' && hasCredentialsInUrl(value));
	}
	return false;
};

/** Split a settings tree into what may be stored in the clear and what may not. `overlay(general, secrets)` restores it. */
export const splitSecrets = (tree: SettingsTree, path: readonly string[] = []): { general: SettingsTree; secrets: SettingsTree } => {
	const general: SettingsTree = {}, secrets: SettingsTree = {};
	for (const [key, value] of Object.entries(tree)) {
		const here = [...path, key];
		if (isSecret(here, value)) {
			secrets[key] = value;
		} else if (isTree(value)) {
			const nested = splitSecrets(value, here);
			general[key] = nested.general;
			if (Object.keys(nested.secrets).length) { secrets[key] = nested.secrets; }
		} else if (value !== undefined) {
			general[key] = value;
		}
	}
	return { general, secrets };
};

const isEmptyTree = (tree: SettingsTree) => Object.keys(tree).length === 0;

const parseTree = (raw: string): SettingsTree | undefined => {
	try {
		const parsed = JSON.parse(raw);
		return isTree(parsed) ? parsed : undefined;
	} catch {
		return undefined;
	}
};

export class OrbitSettingsStore {
	private _status: SecretStorageStatus = 'encrypted';
	get status() { return this._status; }

	/** True when a saved file could not be read. The unreadable content is kept under `<key>.bak`. */
	recoveredFromCorruption = false;

	/** What this window last agreed with the files on. The difference to it is what a save writes. */
	private _baseGeneral: SettingsTree = {};
	private _baseSecrets: SettingsTree = {};
	private _secrets: SettingsTree = {};
	private _secretWrite: Promise<void> | undefined;

	constructor(
		private readonly _storage: IStorageService,
		private readonly _encryption: Pick<IEncryptionService, 'encrypt' | 'decrypt' | 'isEncryptionAvailable'>,
	) { }

	/** Read the saved tree. Call {@link rebase} with the state derived from it before the first {@link save}. */
	async load(defaults: SettingsTree): Promise<SettingsTree> {
		if (this._readSettings()?.legacyMerged) {
			// The new files have survived a restart, so the old one is no longer needed.
			this._storage.remove(VOID_SETTINGS_STORAGE_KEY, StorageScope.APPLICATION);
		}
		return this._read(defaults);
	}

	/** The saved tree as it is now, combined with credentials that this window has not saved yet. */
	async reload(defaults: SettingsTree): Promise<SettingsTree> {
		let secrets: SettingsTree, before: string | undefined;
		do {
			await this._secretWrite;
			before = this._get(ORBIT_SECRETS_STORAGE_KEY);
			secrets = splitSecrets(await this._read(defaults)).secrets;
			// What was read is only comparable to what this window knows if nothing was written in between.
		} while (this._secretWrite || this._get(ORBIT_SECRETS_STORAGE_KEY) !== before);
		// Read again: this window may have saved while the keyring was busy.
		return overlay(this._readSettings()?.state ?? {}, this._status === 'locked' ? this._secrets : mergeTrees(this._baseSecrets, this._secrets, secrets));
	}

	private async _read(defaults: SettingsTree): Promise<SettingsTree> {
		const settings = this._readSettings();
		const saved = await this._readSecrets();
		this._status = saved.status;
		let tree = overlay(settings?.state ?? {}, saved.secrets);

		const legacy = this._get(VOID_SETTINGS_STORAGE_KEY);
		if (legacy !== undefined && !settings?.legacyMerged) {
			tree = await this._mergeLegacy(legacy, defaults, tree);
		}
		if (saved.reencrypt && await this._writeSecrets(saved.secrets) === 'saved') {
			this._storage.remove(backupKeyOf(ORBIT_SECRETS_STORAGE_KEY), StorageScope.APPLICATION);
		}
		return tree;
	}

	private async _mergeLegacy(legacy: string, defaults: SettingsTree, current: SettingsTree): Promise<SettingsTree> {
		let decrypted: string;
		try {
			decrypted = await this._encryption.decrypt(legacy);
		} catch {
			this._status = 'locked';
			return current;
		}
		const parsed = parseTree(decrypted);
		if (!parsed) {
			this._setAsideCorrupt(VOID_SETTINGS_STORAGE_KEY, legacy);
			return current;
		}
		// Computed from the rest; older versions persisted it.
		delete parsed['_modelOptions'];
		const merged = isEmptyTree(current) ? parsed : mergeTrees(defaults, overlay(defaults, current), parsed);
		const { general, secrets } = splitSecrets(merged);
		this._writeSettings(general, false);
		if (await this._writeSecrets(secrets) === 'saved') { this._writeSettings(general, true); }
		return merged;
	}

	/** Record `tree` as the state that the files stand for. Later saves write only the difference to it. */
	rebase(tree: SettingsTree) {
		const { general, secrets } = splitSecrets(tree);
		this._baseGeneral = general;
		if (!this._hasUnsavedSecrets()) { this._baseSecrets = secrets; }
		this._secrets = secrets;
	}

	private _hasUnsavedSecrets() { return !isEqual(this._secrets, this._baseSecrets); }

	/** Never rejects. Non-secret settings are stored before this returns; the promise settles once credentials are too. */
	save(tree: SettingsTree): Promise<void> {
		const { general, secrets } = splitSecrets(tree);

		const current = this._readSettings();
		const merged = mergeTrees(this._baseGeneral, general, current?.state ?? {});
		if (!current || !isEqual(merged, current.state)) { this._writeSettings(merged, current?.legacyMerged); }
		this._baseGeneral = general;

		this._secrets = secrets;
		if (!this._secretWrite && !this._hasUnsavedSecrets()) { return Promise.resolve(); }
		return this._secretWrite ??= this._saveSecrets().finally(() => { this._secretWrite = undefined; });
	}

	private async _saveSecrets(): Promise<void> {
		while (this._hasUnsavedSecrets()) {
			const secrets = this._secrets, before = this._get(ORBIT_SECRETS_STORAGE_KEY);
			const saved = await this._readSecrets();
			if (saved.status === 'locked') { this._status = 'locked'; }
			const isStale = () => this._get(ORBIT_SECRETS_STORAGE_KEY) !== before;
			const result = await this._writeSecrets(mergeTrees(this._baseSecrets, secrets, saved.secrets), isStale);
			if (result === 'failed') { return; }
			if (result === 'saved') { this._baseSecrets = secrets; }
		}
	}

	/** Explicit user consent to keep credentials readable on disk. */
	storeSecretsUnencrypted() {
		this._storeSecrets({ version: ENVELOPE_VERSION, plaintext: this._secrets }, 'plaintext');
		this._baseSecrets = this._secrets;
	}

	/** `isStale` tells whether another window wrote while this one was encrypting; nothing is stored then. */
	private async _writeSecrets(secrets: SettingsTree, isStale: () => boolean = () => false): Promise<'saved' | 'stale' | 'failed'> {
		if (this._readSecretsEnvelope()?.plaintext && !await this._canEncrypt()) {
			if (isStale()) { return 'stale'; }
			this._storeSecrets({ version: ENVELOPE_VERSION, plaintext: secrets }, 'plaintext');
			return 'saved';
		}
		if (isStale()) { return 'stale'; }
		if (isEmptyTree(secrets)) {
			if (this._get(ORBIT_SECRETS_STORAGE_KEY) !== undefined && this._status !== 'locked') {
				this._storage.remove(ORBIT_SECRETS_STORAGE_KEY, StorageScope.APPLICATION);
			}
			if (this._status !== 'locked') { this._status = 'encrypted'; }
			return 'saved';
		}
		let encrypted: string;
		try {
			encrypted = await this._encryption.encrypt(JSON.stringify(secrets));
		} catch {
			// The keyring is missing. A readable copy needs consent, so the keys stay in memory.
			this._status = 'unsaved';
			return 'failed';
		}
		if (isStale()) { return 'stale'; }
		this._storeSecrets({ version: ENVELOPE_VERSION, encrypted }, 'encrypted');
		return 'saved';
	}

	private _storeSecrets(envelope: SecretsEnvelope, status: SecretStorageStatus) {
		if (this._status === 'locked') {
			// Saved credentials that cannot be read are about to be replaced. Keep them recoverable.
			const locked = this._get(ORBIT_SECRETS_STORAGE_KEY);
			if (locked !== undefined) { this._backup(ORBIT_SECRETS_STORAGE_KEY, locked); }
			const legacy = this._get(VOID_SETTINGS_STORAGE_KEY), settings = this._readSettings();
			if (status === 'encrypted' && legacy !== undefined && settings) {
				// The keyring works and still cannot open the old file, so it never will.
				this._backup(VOID_SETTINGS_STORAGE_KEY, legacy);
				this._writeSettings(settings.state, true);
			}
		}
		this._storage.store(ORBIT_SECRETS_STORAGE_KEY, JSON.stringify(envelope), StorageScope.APPLICATION, StorageTarget.MACHINE);
		this._status = status;
	}

	private async _canEncrypt(): Promise<boolean> {
		try { return await this._encryption.isEncryptionAvailable(); } catch { return false; }
	}

	private _readSecretsEnvelope(): SecretsEnvelope | undefined {
		const raw = this._get(ORBIT_SECRETS_STORAGE_KEY);
		return raw === undefined ? undefined : parseTree(raw) as SecretsEnvelope | undefined;
	}

	private async _readSecrets(): Promise<{ secrets: SettingsTree; status: SecretStorageStatus; reencrypt?: boolean }> {
		const raw = this._get(ORBIT_SECRETS_STORAGE_KEY);
		if (raw === undefined) { return { secrets: {}, status: 'encrypted' }; }
		const envelope = this._readSecretsEnvelope();
		if (envelope && isTree(envelope.plaintext)) {
			if (!await this._canEncrypt()) { return { secrets: envelope.plaintext, status: 'plaintext' }; }
			return { secrets: overlay(await this._readBackupSecrets(), envelope.plaintext), status: 'plaintext', reencrypt: true };
		}
		if (typeof envelope?.encrypted === 'string') {
			try {
				const secrets = parseTree(await this._encryption.decrypt(envelope.encrypted));
				if (secrets) { return { secrets, status: 'encrypted' }; }
			} catch {
				return { secrets: {}, status: 'locked' };
			}
		}
		this._setAsideCorrupt(ORBIT_SECRETS_STORAGE_KEY, raw);
		return { secrets: {}, status: 'encrypted' };
	}

	/** Credentials that were locked when the user switched to readable storage. */
	private async _readBackupSecrets(): Promise<SettingsTree> {
		const envelope = parseTree(this._get(backupKeyOf(ORBIT_SECRETS_STORAGE_KEY)) ?? '') as SecretsEnvelope | undefined;
		if (typeof envelope?.encrypted !== 'string') { return {}; }
		try { return parseTree(await this._encryption.decrypt(envelope.encrypted)) ?? {}; } catch { return {}; }
	}

	private _readSettings(): SettingsEnvelope | undefined {
		const raw = this._get(ORBIT_SETTINGS_STORAGE_KEY);
		if (raw === undefined) { return undefined; }
		const envelope = parseTree(raw);
		if (envelope && isTree(envelope.state)) { return envelope as SettingsEnvelope; }
		this._setAsideCorrupt(ORBIT_SETTINGS_STORAGE_KEY, raw);
		return undefined;
	}

	private _writeSettings(state: SettingsTree, legacyMerged: boolean | undefined) {
		// Keep envelope fields that a newer version may have added.
		const raw = this._get(ORBIT_SETTINGS_STORAGE_KEY);
		const previous = raw === undefined ? undefined : parseTree(raw);
		const version = Math.max(ENVELOPE_VERSION, typeof previous?.version === 'number' ? previous.version : 0);
		this._storage.store(ORBIT_SETTINGS_STORAGE_KEY, JSON.stringify({ ...previous, version, legacyMerged, state }), StorageScope.APPLICATION, StorageTarget.USER);
	}

	private _get(key: string) { return this._storage.get(key, StorageScope.APPLICATION) || undefined; }

	private _setAsideCorrupt(key: string, raw: string) {
		this._backup(key, raw);
		this._storage.remove(key, StorageScope.APPLICATION);
		this.recoveredFromCorruption = true;
	}

	private _backup(key: string, raw: string) {
		this._storage.store(backupKeyOf(key), raw, StorageScope.APPLICATION, StorageTarget.MACHINE);
	}
}
