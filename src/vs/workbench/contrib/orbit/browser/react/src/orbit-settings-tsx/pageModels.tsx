/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import React, { useMemo, useState } from 'react'
import { ChevronRight, Plus, SlidersHorizontal, Trash2 } from 'lucide-react'
import { useAccessor, useSettingsState } from '../util/services.js'
import { displayInfoOfProviderName, FeatureName, ProviderName, VoidStatefulModelInfo } from '../../../../common/orbitSettingsTypes.js'
import { getModelCapabilities, modelOverrideKeys, ModelOverrides } from '../../../../common/modelCapabilities.js'
import { ModelDropdown } from './ModelDropdown.js'
import { useUsableProviders } from './providerParts.js'
import { Badge, Button, EmptyState, IconButton, Page, Row, SearchField, Searchable, Section, Select, Switch, SwitchRow, TextField, useSettingsQuery } from './settingsUi.js'

type Model = VoidStatefulModelInfo & { providerName: ProviderName }

export const FeatureModel = ({ featureName }: { featureName: FeatureName }) => <ModelDropdown featureName={featureName} className='@@orbit-set-model-select' />

/** "128K", "1M" */
const formatTokens = (n: number) => n >= 1_000_000 ? `${+(n / 1_000_000).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}K` : `${n}`

// ─── One model ───────────────────────────────────────────────────────────────────

const parseTokens = (text: string): number | undefined => {
	const match = /^\s*([\d.,\s]+)\s*([km])?\s*$/i.exec(text)
	if (!match) return undefined
	const value = Number(match[1].replace(/[,\s]/g, '')) * (match[2]?.toLowerCase() === 'm' ? 1_000_000 : match[2] ? 1000 : 1)
	return Number.isFinite(value) && value >= 1 ? Math.round(value) : undefined
}

const TokenField = ({ label, hint, value, fallback, onChange }: { label: string; hint: string; value: number | undefined | null; fallback: number | null; onChange: (value: number | undefined) => void }) => {
	const [error, setError] = useState<string>()
	return <TextField
		label={label} hint={hint} error={error} inputMode='numeric'
		value={value?.toString() ?? ''} placeholder={fallback ? `${fallback.toLocaleString()} (default)` : 'Default'}
		onSave={text => {
			const parsed = parseTokens(text)
			if (text.trim() && parsed === undefined) { setError('Enter a number of tokens, for example 128000 or 128k.'); return }
			setError(undefined)
			onChange(parsed)
		}}
	/>
}

const ModelOptions = ({ providerName, modelName }: Pick<Model, 'providerName' | 'modelName'>) => {
	const settingsService = useAccessor().get('IVoidSettingsService')
	const overrides = useSettingsState().overridesOfModel[providerName]?.[modelName]
	const defaults = getModelCapabilities(providerName, modelName, undefined)
	const [showJson, setShowJson] = useState(false)
	const [jsonError, setJsonError] = useState<string>()

	const save = (next: Partial<ModelOverrides>) => {
		const cleaned = Object.fromEntries(Object.entries(next).filter(([, v]) => v !== undefined)) as Partial<ModelOverrides>
		void settingsService.setOverridesOfModel(providerName, modelName, Object.keys(cleaned).length ? cleaned : undefined)
	}
	const set = <K extends keyof ModelOverrides>(key: K, value: ModelOverrides[K] | undefined) => save({ ...overrides, [key]: value })

	const saveJson = (text: string) => {
		if (!text.trim()) { setJsonError(undefined); save({}); return }
		try {
			const parsed = JSON.parse(text)
			if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new Error()
			const unknown = Object.keys(parsed).filter(k => !(modelOverrideKeys as readonly string[]).includes(k))
			if (unknown.length) { setJsonError(`Unknown: ${unknown.join(', ')}. Use ${modelOverrideKeys.join(', ')}.`); return }
			setJsonError(undefined)
			save(parsed)
		} catch { setJsonError('Enter a JSON object.') }
	}

	return (
		<div className='@@orbit-set-form'>
			{defaults.isUnrecognizedModel ? <div className='@@orbit-set-field-hint'>Orbit does not know this model and assumes common limits. Set them here if they differ.</div> : null}
			<div className='@@orbit-set-form-grid'>
				<TokenField label='Context window' hint='Tokens the model can read at once.' value={overrides?.contextWindow} fallback={defaults.contextWindow} onChange={v => set('contextWindow', v)} />
				<TokenField label='Output limit' hint='Tokens kept free for the answer.' value={overrides?.reservedOutputTokenSpace} fallback={defaults.reservedOutputTokenSpace} onChange={v => set('reservedOutputTokenSpace', v)} />
			</div>
			<div className='@@orbit-set-form-line'>
				<span>Tool calls</span>
				<Select label='Tool call format' value={overrides?.specialToolFormat ?? 'default'}
					options={[
						{ value: 'default', label: 'Default' },
						{ value: 'openai-style', label: 'OpenAI format' },
						{ value: 'anthropic-style', label: 'Anthropic format' },
						{ value: 'gemini-style', label: 'Gemini format' },
					]}
					onChange={v => set('specialToolFormat', v === 'default' ? undefined : v)} />
			</div>
			<div className='@@orbit-set-form-line'>
				<span>Can complete code in the middle of a line (needed for Tab)</span>
				<Switch label='Supports fill-in-the-middle' value={overrides?.supportsFIM ?? defaults.supportsFIM} onChange={v => set('supportsFIM', v === defaults.supportsFIM ? undefined : v)} />
			</div>
			{showJson ? <TextField label='All overrides as JSON' value={overrides ? JSON.stringify(overrides) : ''} placeholder={`{ "contextWindow": ${defaults.contextWindow} }`} error={jsonError} onSave={saveJson} /> : null}
			<div className='@@orbit-set-form-footer'>
				<Button onClick={() => save({})} disabled={!overrides}>Reset to defaults</Button>
				<Button variant='ghost' onClick={() => setShowJson(v => !v)}>{showJson ? 'Hide JSON' : 'Edit as JSON'}</Button>
			</div>
		</div>
	)
}

const ModelRow = ({ model, showProvider }: { model: Model; showProvider?: boolean }) => {
	const { providerName, modelName, type, isHidden } = model
	const settingsService = useAccessor().get('IVoidSettingsService')
	const { overridesOfModel } = useSettingsState()
	const [isOpen, setIsOpen] = useState(false)
	const capabilities = getModelCapabilities(providerName, modelName, overridesOfModel)
	const provider = displayInfoOfProviderName(providerName).title
	return <Row
		title={modelName}
		keywords={`${provider} model`}
		description={[showProvider ? provider : '', `${formatTokens(capabilities.contextWindow)} context`, capabilities.reasoningCapabilities ? 'reasoning' : ''].filter(Boolean).join(' · ')}
		badge={<>
			{type === 'custom' ? <Badge>Custom</Badge> : null}
			{overridesOfModel[providerName]?.[modelName] ? <Badge>Edited</Badge> : null}
		</>}
		control={<>
			{type === 'custom' ? <span className='@@orbit-set-on-hover'><IconButton label={`Delete ${modelName}`} icon={Trash2} onClick={() => settingsService.deleteModel(providerName, modelName)} /></span> : null}
			<span className={isOpen ? undefined : '@@orbit-set-on-hover'}><IconButton label={`Options of ${modelName}`} icon={SlidersHorizontal} pressed={isOpen} onClick={() => setIsOpen(v => !v)} /></span>
			<Switch label={`Show ${modelName} in model pickers`} value={!isHidden} onChange={() => settingsService.toggleModelHidden(providerName, modelName)} />
		</>}
	>
		{isOpen ? <div className='@@orbit-set-row-panel'><ModelOptions providerName={providerName} modelName={modelName} /></div> : null}
	</Row>
}

// ─── Lists ───────────────────────────────────────────────────────────────────────

const ProviderModels = ({ providerName, models, isOpen, onToggle }: { providerName: ProviderName; models: Model[]; isOpen: boolean; onToggle: () => void }) => {
	const settingsService = useAccessor().get('IVoidSettingsService')
	const enabled = models.filter(m => !m.isHidden).length
	const { title } = displayInfoOfProviderName(providerName)
	const setAll = (isHidden: boolean) => void settingsService.setSettingOfProvider(providerName, 'models', settingsService.state.settingsOfProvider[providerName].models.map(m => ({ ...m, isHidden })))
	return (
		<div className='@@orbit-set-group'>
			<div className='@@orbit-set-group-header'>
				<button type='button' aria-expanded={isOpen} onClick={onToggle}>
					<ChevronRight size={14} className={`@@orbit-set-chevron${isOpen ? ' @@orbit-set-chevron--open' : ''}`} aria-hidden />
					<span>{title}</span>
					<span className='@@orbit-set-count'>{enabled} of {models.length} on</span>
				</button>
				{isOpen ? <Button variant='ghost' onClick={() => setAll(enabled === models.length)}>{enabled === models.length ? 'Turn all off' : 'Turn all on'}</Button> : null}
			</div>
			{isOpen ? models.map(m => <ModelRow key={m.modelName} model={m} />) : null}
		</div>
	)
}

const AddModelForm = ({ providers, onClose }: { providers: ProviderName[]; onClose: () => void }) => {
	const settingsService = useAccessor().get('IVoidSettingsService')
	const [providerName, setProviderName] = useState<ProviderName>(providers[0])
	const [name, setName] = useState('')
	const trimmed = name.trim()
	const exists = settingsService.state.settingsOfProvider[providerName].models.some(m => m.modelName === trimmed)
	const add = () => {
		if (!trimmed || exists) return
		settingsService.addModel(providerName, trimmed)
		onClose()
	}
	return (
		<form className='@@orbit-set-card @@orbit-set-add-form' onSubmit={e => { e.preventDefault(); add() }} onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); onClose() } }}>
			<Select label='Provider' value={providerName} options={providers.map(p => ({ value: p, label: displayInfoOfProviderName(p).title }))} onChange={setProviderName} />
			<div className={`@@orbit-set-input${exists ? ' @@orbit-set-input--error' : ''}`}>
				<input autoFocus aria-label='Model name' placeholder='Model name, exactly as the provider spells it' value={name} spellCheck={false} onChange={e => setName(e.target.value)} />
			</div>
			<Button type='submit' variant='primary' disabled={!trimmed || exists}>{exists ? 'Already in the list' : 'Add'}</Button>
			<Button variant='ghost' onClick={onClose}>Cancel</Button>
		</form>
	)
}

const ModelList = ({ onOpenProviders }: { onOpenProviders: () => void }) => {
	const { settingsOfProvider } = useSettingsState()
	const usable = useUsableProviders()
	const { isSearching, matches } = useSettingsQuery()
	const [filter, setFilter] = useState('')
	const [isAdding, setIsAdding] = useState(false)
	const [open, setOpen] = useState<ReadonlySet<ProviderName>>(new Set())

	const words = filter.trim().toLowerCase().split(/\s+/)
	const isMatch = (m: Model) => {
		const text = `${m.modelName} ${displayInfoOfProviderName(m.providerName).title}`
		return isSearching ? matches(`${text} model`) : words.every(w => text.toLowerCase().includes(w))
	}
	const models = useMemo(() => usable.flatMap(providerName => settingsOfProvider[providerName].models.map((m): Model => ({ ...m, providerName }))),
		// eslint-disable-next-line react-hooks/exhaustive-deps
		[settingsOfProvider, usable.join()])
	const found = models.filter(isMatch)
	const isFiltering = !!filter.trim() || isSearching
	const enabled = found.filter(m => !m.isHidden)

	if (usable.length === 0 || models.length === 0) {
		return isSearching ? null : <Section title='Models' plain>
			<EmptyState title='No models yet' description='Connect a provider, or start a local model server such as Ollama.'><Button variant='primary' onClick={onOpenProviders}>Connect a provider</Button></EmptyState>
		</Section>
	}
	const list = <>
		{!isSearching ? <div className='@@orbit-set-toolbar'>
			<SearchField value={filter} onChange={setFilter} placeholder='Filter models' />
			<Button icon={Plus} onClick={() => setIsAdding(true)} disabled={isAdding}>Add model</Button>
		</div> : null}
		{isAdding ? <AddModelForm providers={usable} onClose={() => setIsAdding(false)} /> : null}
		{found.length === 0 && !isSearching ? <EmptyState title={`No model matches “${filter.trim()}”`} description='If your provider has it, add it by name.'><Button icon={Plus} onClick={() => setIsAdding(true)}>Add model</Button></EmptyState> : null}
		{enabled.length && !isFiltering ? <div className='@@orbit-set-card'>
			<div className='@@orbit-set-group-label'>In your model pickers <span className='@@orbit-set-count'>{enabled.length}</span></div>
			{enabled.map(m => <ModelRow key={m.providerName + m.modelName} model={m} showProvider />)}
		</div> : null}
		{found.length ? <div className='@@orbit-set-card'>
			{usable.map(name => ({ name, models: found.filter(m => m.providerName === name) })).filter(g => g.models.length).map(g => <ProviderModels
				key={g.name} providerName={g.name} models={g.models} isOpen={isFiltering || open.has(g.name)}
				onToggle={() => setOpen(prev => { const next = new Set(prev); if (!next.delete(g.name)) next.add(g.name); return next })}
			/>)}
		</div> : null}
	</>
	return <Section title='Models' description='Switch on the ones you want to choose from.' plain>{list}</Section>
}

export const ModelsPage = ({ onOpenProviders }: { onOpenProviders: () => void }) => {
	const settingsService = useAccessor().get('IVoidSettingsService')
	const { globalSettings } = useSettingsState()
	return (
		<Page title='Models' description='Which model does what, and which ones appear in the pickers.'>
			<Section title='Defaults'>
				<Row title='Chat and agents' description='You can switch it in the chat at any time.' keywords='default model' control={<FeatureModel featureName='Chat' />} />
				<Row title='Inline edit' description='Edits the selected code in place.' keywords='default model ctrl+k quick edit' control={<FeatureModel featureName='Ctrl+K' />} />
				<SwitchRow title='Use the chat model to apply edits' description='Writes changes suggested in chat into your files.' keywords='default model apply sync'
					value={globalSettings.syncApplyToChat} onChange={v => void settingsService.setGlobalSetting('syncApplyToChat', v)}>
					{!globalSettings.syncApplyToChat ? <div className='@@orbit-set-row-extra'><span>Model for applying edits</span><FeatureModel featureName='Apply' /></div> : null}
				</SwitchRow>
				<SwitchRow title='Use the chat model for commit messages' keywords='default model git scm source control sync'
					value={globalSettings.syncSCMToChat} onChange={v => void settingsService.setGlobalSetting('syncSCMToChat', v)}>
					{!globalSettings.syncSCMToChat ? <div className='@@orbit-set-row-extra'><span>Model for commit messages</span><FeatureModel featureName='SCM' /></div> : null}
				</SwitchRow>
			</Section>
			<ModelList onOpenProviders={onOpenProviders} />
		</Page>
	)
}
