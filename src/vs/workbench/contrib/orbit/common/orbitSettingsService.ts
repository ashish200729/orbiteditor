/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { deepClone, equals } from '../../../../base/common/objects.js';
import { IEncryptionService } from '../../../../platform/encryption/common/encryptionService.js';
import { registerSingleton, InstantiationType } from '../../../../platform/instantiation/common/extensions.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { IStorageService, StorageScope } from '../../../../platform/storage/common/storage.js';
import { IMetricsService } from './metricsService.js';
import { defaultProviderSettings, getModelCapabilities, ModelOverrides, successorOfRetiredModel } from './modelCapabilities.js';
import { clearClinePassModelMetadata, setClinePassModelMetadata } from './clinePassModelMetadata.js';
import { ORBIT_SECRETS_STORAGE_KEY, ORBIT_SETTINGS_STORAGE_KEY } from './storageKeys.js';
import { OrbitSettingsStore, overlay, SecretStorageStatus, SettingsTree, splitSecrets } from './orbitSettingsStore.js';
import { defaultSettingsOfProvider, displayInfoOfProviderName, FeatureName, ProviderName, ModelSelectionOfFeature, SettingsOfProvider, SettingName, providerNames, ModelSelection, modelSelectionsEqual, featureNames, VoidStatefulModelInfo, GlobalSettings, GlobalSettingName, defaultGlobalSettings, ModelSelectionOptions, OptionsOfModelSelection, ChatMode, OverridesOfModel, defaultOverridesOfModel, MCPUserStateOfName as MCPUserStateOfName, MCPUserState, authGatedProviderNames, isOptionalSettingName, normalizeExecutionTargetSetting } from './orbitSettingsTypes.js';
import { IClinePassAuthService } from './clinePassAuthService.js';
import { ClinePassModelResponse } from './sendLLMMessageTypes.js';
import { BUILTIN_SUBAGENTS } from './subAgentRegistry.js';


// name is the name in the dropdown
export type ModelOption = { name: string, selection: ModelSelection }



type SetSettingOfProviderFn = <S extends SettingName>(
	providerName: ProviderName,
	settingName: S,
	newVal: SettingsOfProvider[ProviderName][S extends keyof SettingsOfProvider[ProviderName] ? S : never],
) => Promise<void>;

type SetModelSelectionOfFeatureFn = <K extends FeatureName>(
	featureName: K,
	newVal: ModelSelectionOfFeature[K],
) => Promise<void>;

type SetGlobalSettingFn = <T extends GlobalSettingName>(settingName: T, newVal: GlobalSettings[T]) => Promise<void>;

type SetOptionsOfModelSelection = (featureName: FeatureName, providerName: ProviderName, modelName: string, newVal: Partial<ModelSelectionOptions>) => void


export type VoidSettingsState = {
	readonly settingsOfProvider: SettingsOfProvider; // optionsOfProvider
	readonly modelSelectionOfFeature: ModelSelectionOfFeature; // stateOfFeature
	readonly optionsOfModelSelection: OptionsOfModelSelection;
	readonly overridesOfModel: OverridesOfModel;
	readonly globalSettings: GlobalSettings;
	readonly mcpUserStateOfName: MCPUserStateOfName; // user-controlled state of MCP servers

	readonly _modelOptions: ModelOption[] // computed based on the two above items
}

// type RealVoidSettings = Exclude<keyof VoidSettingsState, '_modelOptions'>
// type EventProp<T extends RealVoidSettings = RealVoidSettings> = T extends 'globalSettings' ? [T, keyof VoidSettingsState[T]] : T | 'all'


export interface IVoidSettingsService {
	readonly _serviceBrand: undefined;
	readonly state: VoidSettingsState; // in order to play nicely with react, you should immutably change state
	readonly waitForInitState: Promise<void>;

	onDidChangeState: Event<void>;

	setSettingOfProvider: SetSettingOfProviderFn;
	setModelSelectionOfFeature: SetModelSelectionOfFeatureFn;
	setOptionsOfModelSelection: SetOptionsOfModelSelection;
	setGlobalSetting: SetGlobalSettingFn;
	// setMCPServerStates: (newStates: MCPServerStates) => Promise<void>;

	/** No-op if agentType belongs to a built-in agent — built-ins can never be disabled. */
	disableAgent(agentType: string): Promise<void>;
	enableAgent(agentType: string): Promise<void>;
	getDisabledAgents(): string[];

	// setting to undefined CLEARS it, unlike others:
	setOverridesOfModel(providerName: ProviderName, modelName: string, overrides: Partial<ModelOverrides> | undefined): Promise<void>;

	/** Replace all settings with imported ones. Credentials missing from the import are kept. Throws if it is not a settings file. */
	importState(imported: unknown): Promise<void>;
	/** Settings as a JSON-friendly tree. Credentials are left out unless asked for. */
	exportState(options: { includeSecrets: boolean }): SettingsTree;
	/** Back to defaults. API keys and sign-ins are kept unless `includeSecrets` is set. */
	resetState(options?: { includeSecrets?: boolean }): Promise<void>;

	/** How credentials are stored. Changes are announced through `onDidChangeState`. */
	readonly secretStorageStatus: SecretStorageStatus;
	/** True when saved settings could not be read at startup and defaults were used. A backup was kept. */
	readonly didRecoverFromCorruption: boolean;
	/** Only call after the user agreed to keep API keys readable on disk. */
	storeSecretsUnencrypted(): Promise<void>;
	/** Try the keyring again, for example after the user unlocked it. */
	retrySecretStorage(): Promise<void>;

	setAutodetectedModels(providerName: ProviderName, modelNames: string[], logging: object): void;
	setClinePassProviderModels(clinePassModels: ClinePassModelResponse[], logging: object): void;
	toggleModelHidden(providerName: ProviderName, modelName: string): void;
	addModel(providerName: ProviderName, modelName: string): void;
	deleteModel(providerName: ProviderName, modelName: string): boolean;

	addMCPUserStateOfNames(userStateOfName: MCPUserStateOfName): Promise<void>;
	removeMCPUserStateOfNames(serverNames: string[]): Promise<void>;
	setMCPServerState(serverName: string, state: MCPUserState): Promise<void>;
}




const _modelsWithSwappedInNewModels = (options: { existingModels: VoidStatefulModelInfo[], models: string[], type: 'autodetected' | 'default' | 'clinePass' }) => {
	const { existingModels, models, type } = options

	const existingModelsMap: Record<string, VoidStatefulModelInfo> = {}
	for (const existingModel of existingModels) {
		existingModelsMap[existingModel.modelName] = existingModel
	}

	const newNames = new Set(models)
	const newModels = [...newNames].map(modelName => ({ modelName, type, isHidden: !!existingModelsMap[modelName]?.isHidden, }))

	return [
		...newModels, // swap out all the models of this type for the new models of this type
		...existingModels.filter(m => m.type !== type && !newNames.has(m.modelName)),
	]
}


export const modelFilterOfFeatureName: {
	[featureName in FeatureName]: {
		filter: (
			o: ModelSelection,
			opts: { chatMode: ChatMode, overridesOfModel: OverridesOfModel }
		) => boolean;
		emptyMessage: null | { message: string, priority: 'always' | 'fallback' }
	} } = {
	'Autocomplete': { filter: (o, opts) => getModelCapabilities(o.providerName, o.modelName, opts.overridesOfModel).supportsFIM, emptyMessage: { message: 'No models support FIM', priority: 'always' } },
	'Chat': { filter: o => true, emptyMessage: null, },
	'Ctrl+K': { filter: o => true, emptyMessage: null, },
	'Apply': { filter: o => true, emptyMessage: null, },
	'SCM': { filter: o => true, emptyMessage: null, },
}


export const _stateWithMergedDefaultModels = (state: VoidSettingsState): VoidSettingsState => {
	let newSettingsOfProvider = state.settingsOfProvider
	const newModelSelectionOfFeature = { ...state.modelSelectionOfFeature }
	const newModelNames = new Set(Object.entries(defaultSettingsOfProvider).flatMap(([p, { models }]) => models.map(m => `${p}/${m.modelName}`)))

	// recompute default models
	for (const providerName of providerNames) {
		const defaultModels = defaultSettingsOfProvider[providerName]?.models ?? []
		const currentModels = newSettingsOfProvider[providerName]?.models ?? []
		const defaultModelNames = defaultModels.map(m => m.modelName)
		const newModels = _modelsWithSwappedInNewModels({ existingModels: currentModels, models: defaultModelNames, type: 'default' })

		// a selected default model that left the list: move to its successor if the provider retired it, else keep it as a custom model
		for (const featureName of featureNames) {
			const selection = newModelSelectionOfFeature[featureName]
			if (selection?.providerName !== providerName || newModelNames.has(`${providerName}/${selection.modelName}`)) continue
			const old = currentModels.find(m => m.modelName === selection.modelName && m.type === 'default')
			if (!old) continue
			const successor = successorOfRetiredModel(providerName, selection.modelName)
			if (successor) newModelSelectionOfFeature[featureName] = { providerName, modelName: successor }
			else if (!newModels.some(m => m.modelName === old.modelName)) newModels.push({ ...old, type: 'custom' })
		}

		newSettingsOfProvider = {
			...newSettingsOfProvider,
			[providerName]: {
				...newSettingsOfProvider[providerName],
				models: newModels,
			},
		}
	}
	return {
		...state,
		settingsOfProvider: newSettingsOfProvider,
		modelSelectionOfFeature: newModelSelectionOfFeature,
	}
}

const _validatedModelState = (state: Omit<VoidSettingsState, '_modelOptions'>): VoidSettingsState => {

	let newSettingsOfProvider = state.settingsOfProvider

	// recompute _didFillInProviderSettings
	for (const providerName of providerNames) {
		if ((authGatedProviderNames as string[]).includes(providerName)) {
			continue
		}
		const settingsAtProvider = newSettingsOfProvider[providerName]
		if (!settingsAtProvider) continue

		const didFillInProviderSettings = Object.keys(defaultProviderSettings[providerName]).every(key => {
			if (isOptionalSettingName(providerName, key)) return true
			const val = settingsAtProvider[key as keyof typeof settingsAtProvider]
			// Treat whitespace-only strings as empty: a pasted key that is only spaces/newlines
			// must not count as "configured" (it would fail silently at request time otherwise).
			return typeof val === 'string' ? val.trim().length > 0 : !!val
		})

		if (didFillInProviderSettings === settingsAtProvider._didFillInProviderSettings) continue

		newSettingsOfProvider = {
			...newSettingsOfProvider,
			[providerName]: {
				...settingsAtProvider,
				_didFillInProviderSettings: didFillInProviderSettings,
			},
		}
	}

	// update model options
	let newModelOptions: ModelOption[] = []
	for (const providerName of providerNames) {
		const providerTitle = displayInfoOfProviderName(providerName).title
		if (!newSettingsOfProvider[providerName]._didFillInProviderSettings) continue // if disabled, don't display model options
		for (const { modelName, isHidden } of newSettingsOfProvider[providerName].models) {
			if (isHidden) continue
			newModelOptions.push({ name: `${modelName} (${providerTitle})`, selection: { providerName, modelName } })
		}
	}

	// now that model options are updated, make sure the selection is valid
	// if the user-selected model is no longer in the list, update the selection for each feature that needs it to something relevant (the 0th model available, or null)
	let newModelSelectionOfFeature = state.modelSelectionOfFeature
	for (const featureName of featureNames) {

		const { filter } = modelFilterOfFeatureName[featureName]
		const filterOpts = { chatMode: state.globalSettings.chatMode, overridesOfModel: state.overridesOfModel }
		const modelOptionsForThisFeature = newModelOptions.filter((o) => filter(o.selection, filterOpts))

		const modelSelectionAtFeature = newModelSelectionOfFeature[featureName]
		const selnIdx = modelSelectionAtFeature === null ? -1 : modelOptionsForThisFeature.findIndex(m => modelSelectionsEqual(m.selection, modelSelectionAtFeature))

		if (selnIdx !== -1) continue

		// no longer in list, so use the Chat model (checked first), or the 1st in the list, or null
		const chatSelection = newModelSelectionOfFeature['Chat']

		newModelSelectionOfFeature = {
			...newModelSelectionOfFeature,
			[featureName]: (modelOptionsForThisFeature.find(o => chatSelection && modelSelectionsEqual(o.selection, chatSelection)) ?? modelOptionsForThisFeature[0])?.selection ?? null
		}
	}


	const newState = {
		...state,
		settingsOfProvider: newSettingsOfProvider,
		modelSelectionOfFeature: newModelSelectionOfFeature,
		overridesOfModel: state.overridesOfModel,
		_modelOptions: newModelOptions,
	} satisfies VoidSettingsState

	return newState
}





const defaultState = () => {
	const d: VoidSettingsState = {
		settingsOfProvider: deepClone(defaultSettingsOfProvider),
		modelSelectionOfFeature: { 'Chat': null, 'Ctrl+K': null, 'Autocomplete': null, 'Apply': null, 'SCM': null },
		globalSettings: deepClone(defaultGlobalSettings),
		optionsOfModelSelection: { 'Chat': {}, 'Ctrl+K': {}, 'Autocomplete': {}, 'Apply': {}, 'SCM': {} },
		overridesOfModel: deepClone(defaultOverridesOfModel),
		_modelOptions: [], // computed later
		mcpUserStateOfName: {},
	}
	return d
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const objectOrEmpty = (value: unknown): Record<string, unknown> => isObject(value) ? value : {}

/** Saved values replace defaults only when they have the same kind of value, so a damaged or newer file cannot break the UI. */
const withDefaults = <T extends object>(defaults: T, saved: unknown): T => {
	const result: Record<string, unknown> = { ...objectOrEmpty(saved) }
	for (const [key, fallback] of Object.entries(defaults)) {
		const value = result[key]
		const sameKind = value !== undefined && value !== null && typeof value === typeof fallback && Array.isArray(value) === Array.isArray(fallback)
		if (!sameKind) result[key] = fallback
	}
	return result as T
}

const modelTypes: readonly VoidStatefulModelInfo['type'][] = ['default', 'autodetected', 'custom', 'clinePass']
const normalizeModels = (saved: unknown, defaults: VoidStatefulModelInfo[]): VoidStatefulModelInfo[] => {
	if (!Array.isArray(saved)) return defaults
	return saved.filter(m => isObject(m) && typeof m.modelName === 'string').map(m => ({
		modelName: m.modelName,
		isHidden: !!m.isHidden,
		// before 1.2.5 the type was stored as two booleans
		type: modelTypes.includes(m.type) ? m.type : m.isAutodetected ? 'autodetected' : m.isDefault ? 'default' : 'custom',
	}))
}

const normalizeProvider = (providerName: ProviderName, saved: unknown): SettingsOfProvider[ProviderName] => {
	const defaults = defaultSettingsOfProvider[providerName]
	const provider = { ...defaults, ...objectOrEmpty(saved), models: normalizeModels(objectOrEmpty(saved).models, defaults.models) }
	for (const [key, fallback] of Object.entries(defaultProviderSettings[providerName])) {
		if (typeof provider[key as keyof typeof provider] !== 'string') Object.assign(provider, { [key]: fallback })
	}
	if (providerName === 'openAICompatible' && !provider.headersJSON) provider.headersJSON = '{}'
	return provider as SettingsOfProvider[ProviderName]
}

/** Turn whatever was read from disk or a file into a complete, valid state. Never throws. */
export const normalizeSettingsState = (saved: unknown): VoidSettingsState => {
	const raw = objectOrEmpty(saved)
	const defaults = defaultState()

	const rawProviders = objectOrEmpty(raw.settingsOfProvider)
	// The hosted "orbit" provider no longer exists; iterating over the known names drops it.
	const settingsOfProvider = Object.fromEntries(providerNames.map(name => [name, normalizeProvider(name, rawProviders[name])])) as SettingsOfProvider

	const globalSettings = withDefaults(defaults.globalSettings, raw.globalSettings)
	globalSettings.executionTarget = normalizeExecutionTargetSetting(globalSettings.executionTarget)

	const rawSelections = objectOrEmpty(raw.modelSelectionOfFeature)
	const rawOptions = objectOrEmpty(raw.optionsOfModelSelection)
	const modelSelectionOfFeature = { ...defaults.modelSelectionOfFeature }
	const optionsOfModelSelection = { ...defaults.optionsOfModelSelection }
	for (const featureName of featureNames) {
		// 1.3.5 added SCM, which starts as a copy of Chat
		const source = featureName === 'SCM' && !(featureName in rawSelections) ? 'Chat' : featureName
		const selection = rawSelections[source]
		if (isObject(selection) && typeof selection.providerName === 'string' && typeof selection.modelName === 'string') {
			modelSelectionOfFeature[featureName] = { providerName: selection.providerName as ProviderName, modelName: selection.modelName }
		}
		optionsOfModelSelection[featureName] = deepClone(objectOrEmpty(rawOptions[source])) as OptionsOfModelSelection[FeatureName]
	}

	const state = _validatedModelState(_stateWithMergedDefaultModels({
		...raw,
		settingsOfProvider,
		globalSettings,
		modelSelectionOfFeature,
		optionsOfModelSelection,
		overridesOfModel: withDefaults(defaults.overridesOfModel, raw.overridesOfModel),
		mcpUserStateOfName: objectOrEmpty(raw.mcpUserStateOfName) as MCPUserStateOfName,
		_modelOptions: [],
	}))
	return state
}

const MODELS_ENABLED_ON_CONNECT = 3

/** The part of the state that is written to disk. */
const persistedTree = (state: VoidSettingsState): SettingsTree => {
	const { _modelOptions: _, ...persisted } = state
	return persisted as unknown as SettingsTree
}


export const IVoidSettingsService = createDecorator<IVoidSettingsService>('VoidSettingsService');
export class VoidSettingsService extends Disposable implements IVoidSettingsService {
	_serviceBrand: undefined;

	private readonly _onDidChangeState = this._register(new Emitter<void>());
	readonly onDidChangeState: Event<void> = this._onDidChangeState.event; // this is primarily for use in react, so react can listen + update on state changes

	state: VoidSettingsState;
	private readonly _settingsStore: OrbitSettingsStore

	get secretStorageStatus() { return this._settingsStore.status }
	get didRecoverFromCorruption() { return this._settingsStore.recoveredFromCorruption }

	readonly waitForInitState: Promise<void> // await this if you need a valid state initially

	constructor(
		@IStorageService storageService: IStorageService,
		@IEncryptionService encryptionService: IEncryptionService,
		@IMetricsService private readonly _metricsService: IMetricsService,
		@IClinePassAuthService private readonly _clinePassAuth: IClinePassAuthService,
	) {
		super()

		this._settingsStore = new OrbitSettingsStore(storageService, encryptionService)

		// at the start, we haven't read the partial config yet, but we need to set state to something
		this.state = defaultState()
		this.waitForInitState = this._initialize()

		this._register(this._clinePassAuth.onDidChangeState((state) => {
			this._revalidateClinePassProvider(state)
		}))

		// Another window saved settings.
		for (const key of [ORBIT_SETTINGS_STORAGE_KEY, ORBIT_SECRETS_STORAGE_KEY]) {
			this._register(storageService.onDidChangeValue(StorageScope.APPLICATION, key, this._store)(e => {
				if (e.external) void this.waitForInitState.then(() => this._reload())
			}))
		}
	}

	private _isInitialized = false
	private async _initialize() {
		const saved = await this._settingsStore.load(persistedTree(defaultState()))
		this.state = normalizeSettingsState(saved)
		this._settingsStore.rebase(persistedTree(this.state))
		this._isInitialized = true
		this._onDidChangeState.fire()
		void this._clinePassAuth.getState().then((state) => this._revalidateClinePassProvider(state))
	}

	private _reloading: Promise<void> | undefined
	private _reloadAgain = false
	private _reload(adoptSelections = false): Promise<void> {
		this._reloadAgain = true
		return this._reloading ??= (async () => {
			while (this._reloadAgain) {
				this._reloadAgain = false
				const saved = await this._settingsStore.reload(persistedTree(defaultState()))
				const next = normalizeSettingsState(saved)
				// The mode, model and target of the composer belong to a window. Another window must not switch them.
				const { chatMode, executionTarget } = this.state.globalSettings
				this.state = adoptSelections ? next : _validatedModelState({
					...next,
					globalSettings: { ...next.globalSettings, chatMode, executionTarget },
					modelSelectionOfFeature: this.state.modelSelectionOfFeature,
				})
				this._settingsStore.rebase(persistedTree(this.state))
				await this._settingsStore.save(persistedTree(this.state))
				this._onDidChangeState.fire()
			}
		})().finally(() => { this._reloading = undefined })
	}

	async storeSecretsUnencrypted() {
		this._settingsStore.storeSecretsUnencrypted()
		this._onDidChangeState.fire()
	}

	retrySecretStorage() { return this._reload(true) }

	/** Apply a change at once, tell listeners, then save. Never rejects because of storage. */
	private async _change(update: (state: VoidSettingsState) => Partial<VoidSettingsState>): Promise<void> {
		// Changing the defaults before the saved settings are in would overwrite them.
		if (!this._isInitialized) await this.waitForInitState
		this.state = _validatedModelState({ ...this.state, ...update(this.state) })
		const status = this._settingsStore.status
		const saved = this._settingsStore.save(persistedTree(this.state))
		this._onDidChangeState.fire()
		await saved
		if (this._settingsStore.status !== status) this._onDidChangeState.fire()
	}

	async importState(imported: unknown) {
		if (!isObject(imported) || (!isObject(imported.settingsOfProvider) && !isObject(imported.globalSettings))) {
			throw new Error('This file does not contain Orbit settings.')
		}
		await this._change(state => {
			const next = normalizeSettingsState(overlay(splitSecrets(persistedTree(state)).secrets, imported))
			return { ...next, globalSettings: { ...next.globalSettings, isOnboardingComplete: true } }
		})
	}

	exportState({ includeSecrets }: { includeSecrets: boolean }): SettingsTree {
		const tree = persistedTree(this.state)
		return deepClone(includeSecrets ? tree : splitSecrets(tree).general)
	}

	async resetState(options?: { includeSecrets?: boolean }) {
		await this._change(state => {
			const next = normalizeSettingsState(options?.includeSecrets ? {} : splitSecrets(persistedTree(state)).secrets)
			return { ...next, globalSettings: { ...next.globalSettings, isOnboardingComplete: state.globalSettings.isOnboardingComplete } }
		})
	}

	setSettingOfProvider: SetSettingOfProviderFn = async (providerName, settingName, newVal) => {
		// Local model detection reports the same list every few seconds.
		if (this._isInitialized && equals(this.state.settingsOfProvider[providerName][settingName], newVal)) return
		const wasConfigured = this.state.settingsOfProvider[providerName]._didFillInProviderSettings
		const change = this._change(({ settingsOfProvider }) => ({
			settingsOfProvider: { ...settingsOfProvider, [providerName]: { ...settingsOfProvider[providerName], [settingName]: newVal } }
		}))
		const { models, _didFillInProviderSettings } = this.state.settingsOfProvider[providerName]
		if (!wasConfigured && _didFillInProviderSettings && models.length && models.every(m => m.isHidden)) {
			// Providers with long lists start with everything off. Someone who just connected one expects to use it.
			await this.setSettingOfProvider(providerName, 'models', models.map((m, i) => ({ ...m, isHidden: i >= MODELS_ENABLED_ON_CONNECT })))
		}
		await change
	}

	/** Features set to follow the Chat model take over its selection. */
	private async _syncToChat() {
		const { globalSettings: { syncApplyToChat, syncSCMToChat }, modelSelectionOfFeature: { Chat } } = this.state
		if (syncApplyToChat) await this.setModelSelectionOfFeature('Apply', deepClone(Chat))
		if (syncSCMToChat) await this.setModelSelectionOfFeature('SCM', deepClone(Chat))
	}

	setGlobalSetting: SetGlobalSettingFn = async (settingName, newVal) => {
		if (this._isInitialized && equals(this.state.globalSettings[settingName], newVal)) return
		await this._change(({ globalSettings }) => ({ globalSettings: { ...globalSettings, [settingName]: newVal } }))
		if (settingName === 'syncApplyToChat' || settingName === 'syncSCMToChat') await this._syncToChat()
	}

	getDisabledAgents(): string[] {
		return this.state.globalSettings.disabledAgentTypes ?? []
	}

	async disableAgent(agentType: string): Promise<void> {
		if (BUILTIN_SUBAGENTS.some(a => a.agentType === agentType)) return // built-ins can't be disabled
		const current = this.getDisabledAgents()
		if (current.includes(agentType)) return
		await this.setGlobalSetting('disabledAgentTypes', [...current, agentType])
	}

	async enableAgent(agentType: string): Promise<void> {
		const current = this.getDisabledAgents()
		if (!current.includes(agentType)) return
		await this.setGlobalSetting('disabledAgentTypes', current.filter(t => t !== agentType))
	}


	setModelSelectionOfFeature: SetModelSelectionOfFeatureFn = async (featureName, newVal) => {
		if (!this._isInitialized || !equals(this.state.modelSelectionOfFeature[featureName], newVal)) {
			await this._change(({ modelSelectionOfFeature }) => ({ modelSelectionOfFeature: { ...modelSelectionOfFeature, [featureName]: newVal } }))
		}
		if (featureName === 'Chat') await this._syncToChat()
	}


	setOptionsOfModelSelection = async (featureName: FeatureName, providerName: ProviderName, modelName: string, newVal: Partial<ModelSelectionOptions>) => {
		await this._change(({ optionsOfModelSelection }) => {
			const ofFeature = optionsOfModelSelection[featureName]
			return {
				optionsOfModelSelection: {
					...optionsOfModelSelection,
					[featureName]: {
						...ofFeature,
						[providerName]: { ...ofFeature[providerName], [modelName]: { ...ofFeature[providerName]?.[modelName], ...newVal } },
					},
				}
			}
		})
	}

	setOverridesOfModel = async (providerName: ProviderName, modelName: string, overrides: Partial<ModelOverrides> | undefined) => {
		await this._change(({ overridesOfModel }) => ({
			overridesOfModel: { ...overridesOfModel, [providerName]: { ...overridesOfModel[providerName], [modelName]: overrides } }
		}))
		this._metricsService.capture('Update Model Overrides', { providerName, modelName, overrides });
	}




	setAutodetectedModels(providerName: ProviderName, autodetectedModelNames: string[], logging: object) {

		const { models } = this.state.settingsOfProvider[providerName]
		const oldModelNames = models.map(m => m.modelName)

		const newModels = _modelsWithSwappedInNewModels({ existingModels: models, models: autodetectedModelNames, type: 'autodetected' })
		this.setSettingOfProvider(providerName, 'models', newModels)

		// if the models changed, log it
		const new_names = newModels.map(m => m.modelName)
		if (!(oldModelNames.length === new_names.length
			&& oldModelNames.every((_, i) => oldModelNames[i] === new_names[i]))
		) {
			this._metricsService.capture('Autodetect Models', { providerName, newModels: newModels, ...logging })
		}
	}

	setClinePassProviderModels(clinePassModels: ClinePassModelResponse[], logging: object) {
		const providerName = 'clinePass' as const
		const clinePassModelNames = clinePassModels.map(m => m.modelName)
		if (clinePassModelNames.length === 0) {
			// A transient empty response must not wipe a signed-in user's model list.
			console.warn('[ClinePass Provider] Model list refresh returned no models; keeping existing list.')
			this._metricsService.capture('ClinePass Provider Models Empty', { providerName, ...logging })
			return
		}
		setClinePassModelMetadata(clinePassModels)
		const { models } = this.state.settingsOfProvider[providerName]
		const oldModelNames = models.map(m => m.modelName)
		const clinePassNameSet = new Set(clinePassModelNames)
		const swapped = _modelsWithSwappedInNewModels({ existingModels: models, models: clinePassModelNames, type: 'clinePass' })
		const newModels = swapped.filter(m => m.type !== 'default' || !clinePassNameSet.has(m.modelName))
		this.setSettingOfProvider(providerName, 'models', newModels)
		const new_names = newModels.map(m => m.modelName)
		if (!(oldModelNames.length === new_names.length
			&& oldModelNames.every((_, i) => oldModelNames[i] === new_names[i]))
		) {
			this._metricsService.capture('ClinePass Provider Models', { providerName, newModels, ...logging })
		}
		this._onDidChangeState.fire()
	}

	private _revalidateClinePassProvider({ isAuthenticated }: { isAuthenticated: boolean }) {
		void this.waitForInitState.then(() => {
			if (!!this.state.settingsOfProvider.clinePass._didFillInProviderSettings === isAuthenticated) return
			void this.setSettingOfProvider('clinePass', '_didFillInProviderSettings', isAuthenticated)
			if (!isAuthenticated) this._clearClinePassProviderModels()
		})
	}

	private _clearClinePassProviderModels() {
		clearClinePassModelMetadata()
		const defaultModels = defaultSettingsOfProvider.clinePass.models.filter(m => m.type === 'default')
		this.setSettingOfProvider('clinePass', 'models', defaultModels)
	}

	toggleModelHidden(providerName: ProviderName, modelName: string) {


		const { models } = this.state.settingsOfProvider[providerName]
		const modelIdx = models.findIndex(m => m.modelName === modelName)
		if (modelIdx === -1) return
		const newIsHidden = !models[modelIdx].isHidden
		const newModels: VoidStatefulModelInfo[] = [
			...models.slice(0, modelIdx),
			{ ...models[modelIdx], isHidden: newIsHidden },
			...models.slice(modelIdx + 1, Infinity)
		]
		this.setSettingOfProvider(providerName, 'models', newModels)

		this._metricsService.capture('Toggle Model Hidden', { providerName, modelName, newIsHidden })

	}
	addModel(providerName: ProviderName, modelName: string) {
		const { models } = this.state.settingsOfProvider[providerName]
		const existingIdx = models.findIndex(m => m.modelName === modelName)
		if (existingIdx !== -1) return // if exists, do nothing
		const newModels = [
			...models,
			{ modelName, type: 'custom', isHidden: false } as const
		]
		this.setSettingOfProvider(providerName, 'models', newModels)

		this._metricsService.capture('Add Model', { providerName, modelName })

	}
	deleteModel(providerName: ProviderName, modelName: string): boolean {
		const { models } = this.state.settingsOfProvider[providerName]
		const delIdx = models.findIndex(m => m.modelName === modelName)
		if (delIdx === -1) return false
		const newModels = [
			...models.slice(0, delIdx), // delete the idx
			...models.slice(delIdx + 1, Infinity)
		]
		this.setSettingOfProvider(providerName, 'models', newModels)

		this._metricsService.capture('Delete Model', { providerName, modelName })

		return true
	}

	addMCPUserStateOfNames = async (newMCPStates: MCPUserStateOfName) => {
		await this._change(({ mcpUserStateOfName }) => ({ mcpUserStateOfName: { ...mcpUserStateOfName, ...newMCPStates } }))
		this._metricsService.capture('Add MCP Servers', { servers: Object.keys(newMCPStates).join(', ') });
	}

	removeMCPUserStateOfNames = async (serverNames: string[]) => {
		await this._change(({ mcpUserStateOfName }) => ({
			mcpUserStateOfName: Object.fromEntries(Object.entries(mcpUserStateOfName).filter(([name]) => !serverNames.includes(name)))
		}))
		this._metricsService.capture('Remove MCP Servers', { servers: serverNames.join(', ') });
	}

	setMCPServerState = async (serverName: string, state: MCPUserState) => {
		await this._change(({ mcpUserStateOfName }) => ({ mcpUserStateOfName: { ...mcpUserStateOfName, [serverName]: state } }))
		this._metricsService.capture('Update MCP Server State', { serverName, state });
	}

}


registerSingleton(IVoidSettingsService, VoidSettingsService, InstantiationType.Eager);
