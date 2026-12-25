/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { Check, ChevronDown } from 'lucide-react'
import { FeatureName, isFeatureNameDisabled, ModelSelection, ModelSelectionOptions, modelSelectionsEqual, displayInfoOfProviderName, ProviderName } from '../../../../common/orbitSettingsTypes.js'
import { useSettingsState, useAccessor, useOpenAiCodexAuthState, useXAiGrokAuthState, useClinePassAuthState } from '../util/services.js'
import { VoidSwitch } from '../util/inputs.js'
import { useAnchoredMenu, useScrollIntoView } from '../util/anchoredMenu.js'
import { focusInConnectedWindow } from '../util/helpers.js'
import { VOID_OPEN_SETTINGS_ACTION_ID } from '../../../orbitSettingsPane.js'
import { setPendingOrbitSettingsTab } from '../../../orbitSettingsNavigation.js'
import { VOID_CLINE_PASS_SIGN_IN_ACTION_ID } from '../../../actionIDs.js'
import { VOID_OPENAI_CODEX_SIGN_IN_ACTION_ID, VOID_XAI_GROK_SIGN_IN_ACTION_ID } from '../../../actionIDs.js'
import { modelFilterOfFeatureName, ModelOption } from '../../../../common/orbitSettingsService.js'
import { formatTokenCount } from '../../../../common/contextUsage.js'
import { scoreMention } from '../../../../common/mentionSearch.js'
import { WarningBox } from './WarningBox.js'
import ErrorBoundary from '../sidebar-tsx/ErrorBoundary.js'
import { getIsReasoningEnabledState, getModelCapabilities } from '../../../../common/modelCapabilities.js'

const capitalize = (s: string) => s === 'xhigh' ? 'Extra high' : s.charAt(0).toUpperCase() + s.slice(1)

const providerTitle = (selection: ModelSelection) => displayInfoOfProviderName(selection.providerName).title

/** Prices per 1M tokens for the tooltip. Free and unknown prices are left out. */
const priceOf = (cost: { input: number; output: number }): string | null => {
	const usd = (n: number) => `$${n >= 0.01 || n === 0 ? n.toFixed(2).replace(/\.00$/, '') : n.toPrecision(2)}`
	return cost.input > 0 || cost.output > 0 ? `${usd(cost.input)} in, ${usd(cost.output)} out per 1M tokens` : null
}

/** Thinking on/off and effort or budget, for models that offer a choice. */
const ReasoningOptions = ({ featureName, selection }: { featureName: FeatureName; selection: ModelSelection }) => {
	const settingsService = useAccessor().get('IVoidSettingsService')
	const { optionsOfModelSelection, overridesOfModel } = useSettingsState()
	const switchLabelId = useId()
	const { providerName, modelName } = selection
	const { reasoningCapabilities } = getModelCapabilities(providerName, modelName, overridesOfModel)
	const slider = reasoningCapabilities ? reasoningCapabilities.reasoningSlider : undefined
	const canTurnOff = !!reasoningCapabilities && reasoningCapabilities.canTurnOffReasoning
	if (!slider && !canTurnOff) return null

	const options = optionsOfModelSelection[featureName][providerName]?.[modelName]
	const isOn = getIsReasoningEnabledState(featureName, providerName, modelName, options, overridesOfModel)
	const set = (value: Partial<ModelSelectionOptions>) => { void settingsService.setOptionsOfModelSelection(featureName, providerName, modelName, value) }

	const choices: { label: string; isSelected: boolean; value: Partial<ModelSelectionOptions> }[] =
		slider?.type === 'effort_slider' ? slider.values.map(effort => ({ label: capitalize(effort), isSelected: (options?.reasoningEffort ?? slider.default) === effort, value: { reasoningEffort: effort } }))
			: slider?.type === 'budget_slider' ? [...new Set([slider.min, Math.round((slider.min + slider.max) / 2), slider.max])].map((budget, i, all) => {
				// The nearest choice is shown as selected, since a budget set elsewhere can be any number.
				const current = options?.reasoningBudget ?? slider.default
				const nearest = all.reduce((best, b) => Math.abs(b - current) < Math.abs(best - current) ? b : best)
				return { label: `${formatTokenCount(budget)} tokens`, isSelected: nearest === budget, value: { reasoningBudget: budget } }
			}) : []

	const onArrow = (e: React.KeyboardEvent) => {
		const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0
		if (!step) return
		e.preventDefault()
		const next = (choices.findIndex(c => c.isSelected) + step + choices.length) % choices.length
		set(choices[next].value)
		focusInConnectedWindow(e.currentTarget.children[next] as HTMLElement)
	}

	return <div className='@@orbit-menu-options'>
		<div className='@@orbit-menu-options-row'>
			<span id={switchLabelId}>{slider?.type === 'effort_slider' && !canTurnOff ? 'Reasoning effort' : 'Thinking'}</span>
			{canTurnOff && <VoidSwitch size='xs' value={isOn} onChange={reasoningEnabled => set({ reasoningEnabled })} aria-labelledby={switchLabelId} />}
		</div>
		{isOn && choices.length > 0 && <div className='@@orbit-segments' role='radiogroup' aria-label={slider?.type === 'effort_slider' ? 'Reasoning effort' : 'Thinking budget'} onKeyDown={onArrow}>
			{choices.map(choice => <button
				key={choice.label}
				type='button'
				role='radio'
				aria-checked={choice.isSelected}
				tabIndex={choice.isSelected ? 0 : -1}
				className='@@orbit-segment'
				onClick={() => set(choice.value)}
			>{choice.label}</button>)}
		</div>}
	</div>
}

/** Short state for the closed button, e.g. "High". Empty when the model gives no choice. */
const reasoningSummary = (selection: ModelSelection, options: ModelSelectionOptions | undefined, capabilities: ReturnType<typeof getModelCapabilities>, isOn: boolean): string => {
	const { reasoningCapabilities } = capabilities
	if (!reasoningCapabilities || !isOn) return ''
	const slider = reasoningCapabilities.reasoningSlider
	if (slider?.type === 'effort_slider') return capitalize(options?.reasoningEffort ?? slider.default)
	return reasoningCapabilities.canTurnOffReasoning ? 'Thinking' : ''
}

const ModelPicker = ({ options, featureName, className }: { options: ModelOption[], featureName: FeatureName, className: string }) => {
	const accessor = useAccessor()
	const settingsService = accessor.get('IVoidSettingsService')
	const commandService = accessor.get('ICommandService')
	const { modelSelectionOfFeature, optionsOfModelSelection, overridesOfModel, _modelOptions } = useSettingsState()

	const stored = modelSelectionOfFeature[featureName]
	const selection = (stored && _modelOptions.find(o => modelSelectionsEqual(o.selection, stored))?.selection) ?? options[0].selection

	// A stored model that no longer exists would be used while the button shows another one. Store what is shown.
	useEffect(() => {
		if (stored && !_modelOptions.some(o => modelSelectionsEqual(o.selection, stored))) {
			void settingsService.setModelSelectionOfFeature(featureName, options[0].selection)
		}
	}, [stored, _modelOptions, options, featureName, settingsService])

	const [isOpen, setIsOpen] = useState(false)
	const [query, setQuery] = useState('')
	const [activeIdx, setActiveIdx] = useState<number | null>(null) // null until the user moves: the current model
	const buttonRef = useRef<HTMLButtonElement | null>(null)
	const listId = useId()
	const close = useCallback((refocus = false) => {
		setIsOpen(false)
		if (refocus) focusInConnectedWindow(buttonRef.current)
	}, [])
	const placement = useAnchoredMenu({ isOpen, anchor: buttonRef, onClose: close, maxHeight: 420, width: () => 300 })

	// Providers keep their settings order. While searching, better matches come first inside each provider.
	const groups = useMemo(() => {
		const byProvider = new Map<string, { selection: ModelSelection; score: number }[]>()
		for (const { selection } of options) {
			const title = providerTitle(selection)
			const score = scoreMention(query, selection.modelName, title)
			if (score > 0) byProvider.set(title, [...byProvider.get(title) ?? [], { selection, score }])
		}
		const list = [...byProvider].map(([title, models]) => ({ title, models: query.trim() ? models.sort((a, b) => b.score - a.score) : models }))
		return query.trim() ? list.sort((a, b) => b.models[0].score - a.models[0].score) : list
	}, [options, query])
	const flat = useMemo(() => groups.flatMap(g => g.models.map(m => m.selection)), [groups])
	const active = Math.max(0, activeIdx === null ? flat.findIndex(m => modelSelectionsEqual(m, selection)) : Math.min(activeIdx, flat.length - 1))
	const activeRef = useScrollIntoView([active, flat, isOpen])

	const open = () => {
		setQuery('')
		setActiveIdx(null)
		setIsOpen(true)
	}
	const choose = (next: ModelSelection | undefined) => {
		if (!next) return
		void settingsService.setModelSelectionOfFeature(featureName, next)
		close(true)
	}
	const openModelSettings = () => {
		close()
		setPendingOrbitSettingsTab('models')
		void commandService.executeCommand(VOID_OPEN_SETTINGS_ACTION_ID)
	}

	const onSearchKeyDown = (e: React.KeyboardEvent) => {
		if (e.nativeEvent.isComposing) return
		const n = flat.length
		switch (e.key) {
			case 'ArrowDown': if (n) setActiveIdx((active + 1) % n); break
			case 'ArrowUp': if (n) setActiveIdx((active - 1 + n) % n); break
			case 'PageDown': if (n) setActiveIdx(Math.min(n - 1, active + 8)); break
			case 'PageUp': if (n) setActiveIdx(Math.max(0, active - 8)); break
			case 'Enter': choose(flat[active]); break
			default: return
		}
		e.preventDefault()
	}

	const capabilitiesOf = (m: ModelSelection) => getModelCapabilities(m.providerName, m.modelName, overridesOfModel)
	const currentOptions = optionsOfModelSelection[featureName][selection.providerName]?.[selection.modelName]
	const summary = reasoningSummary(selection, currentOptions, capabilitiesOf(selection), getIsReasoningEnabledState(featureName, selection.providerName, selection.modelName, currentOptions, overridesOfModel))

	let at = -1
	return <div className={`min-w-0 ${className}`}>
		<button
			ref={buttonRef}
			type='button'
			className='@@orbit-model-button'
			aria-haspopup='dialog'
			aria-expanded={isOpen}
			aria-label={`Model: ${selection.modelName}${summary ? `, ${summary}` : ''}`}
			title={`${selection.modelName} (${providerTitle(selection)})`}
			onClick={() => isOpen ? close() : open()}
			onKeyDown={e => { if (!isOpen && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) { e.preventDefault(); open() } }}
		>
			<span className='truncate'>{selection.modelName}</span>
			{summary && <span className='@@orbit-model-button-effort'>{summary}</span>}
			<ChevronDown size={12} className='flex-shrink-0' aria-hidden />
		</button>
		{isOpen && <div
			ref={placement.menuRef}
			style={placement.style}
			className='@@orbit-menu'
			role='dialog'
			aria-label='Choose a model'
			onWheel={e => e.stopPropagation()}
			onKeyDown={e => { e.stopPropagation(); if (e.key === 'Escape') { e.preventDefault(); close(true) } }}
			onBlur={e => { if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget as Node) && e.relatedTarget !== buttonRef.current) close() }}
		>
			<input
				type='text'
				autoFocus
				className='@@orbit-menu-search'
				value={query}
				placeholder='Search models'
				role='combobox'
				aria-expanded={true}
				aria-controls={listId}
				aria-activedescendant={flat.length ? `${listId}-${active}` : undefined}
				onChange={e => { setQuery(e.target.value); setActiveIdx(0) }}
				onKeyDown={onSearchKeyDown}
			/>
			<div id={listId} className='@@orbit-menu-list' role='listbox' aria-label='Models'>
				{groups.map(group => <React.Fragment key={group.title}>
					<div className='@@orbit-menu-heading'>{group.title}</div>
					{group.models.map(({ selection: model }) => {
						const i = ++at
						const isCurrent = modelSelectionsEqual(model, selection)
						const { contextWindow, cost, reasoningCapabilities } = capabilitiesOf(model)
						return <div
							key={`${model.providerName}:${model.modelName}`}
							id={`${listId}-${i}`}
							ref={i === active ? el => { activeRef.current = el } : undefined}
							role='option'
							aria-selected={isCurrent}
							data-active={i === active || undefined}
							className='@@orbit-menu-row'
							title={[model.modelName, `${formatTokenCount(contextWindow)} context`, reasoningCapabilities ? 'Can think before it answers' : null, priceOf(cost)].filter(Boolean).join('\n')}
							onMouseMove={() => { if (i !== active) setActiveIdx(i) }}
							// Keep the caret in the search box.
							onMouseDown={e => e.preventDefault()}
							onClick={() => choose(model)}
						>
							<span className='@@orbit-menu-label'>{model.modelName}</span>
							<span className='@@orbit-menu-detail @@orbit-menu-end'>{formatTokenCount(contextWindow)}</span>
							{isCurrent ? <Check size={14} className='@@orbit-menu-icon' aria-hidden /> : <span className='@@orbit-menu-check-space' />}
						</div>
					})}
				</React.Fragment>)}
				{flat.length === 0 && <div className='@@orbit-menu-note'>No model matches “{query}”</div>}
			</div>
			<ReasoningOptions featureName={featureName} selection={selection} />
			<button type='button' className='@@orbit-menu-footer @@orbit-menu-footer--button' onClick={openModelSettings}>Manage models</button>
		</div>}
	</div>
}


/** Providers whose models work only after signing in, with what to show when nothing else is available. */
const useSignedOutProviders = () => {
	const codex = useOpenAiCodexAuthState().isAuthenticated
	const grok = useXAiGrokAuthState().isAuthenticated
	const clinePass = useClinePassAuthState().isAuthenticated
	return useMemo(() => {
		const providers: { providerName: ProviderName; text: string; command: string }[] = []
		if (!codex) providers.push({ providerName: 'openAICodex', text: 'Sign in to use OpenAI Codex', command: VOID_OPENAI_CODEX_SIGN_IN_ACTION_ID })
		if (!grok) providers.push({ providerName: 'xAISuperGrok', text: 'Sign in with SuperGrok to use Grok models', command: VOID_XAI_GROK_SIGN_IN_ACTION_ID })
		if (!clinePass) providers.push({ providerName: 'clinePass', text: 'Sign in to use ClinePass models', command: VOID_CLINE_PASS_SIGN_IN_ACTION_ID })
		return providers
	}, [codex, grok, clinePass])
}

export const ModelDropdown = ({ featureName, className }: { featureName: FeatureName, className: string }) => {
	const settingsState = useSettingsState()
	const signedOut = useSignedOutProviders()
	const accessor = useAccessor()
	const commandService = accessor.get('ICommandService')
	const settingsService = accessor.get('IVoidSettingsService')

	const { filter, emptyMessage } = modelFilterOfFeatureName[featureName]
	const { _modelOptions, overridesOfModel, globalSettings: { chatMode } } = settingsState
	const selection = settingsState.modelSelectionOfFeature[featureName]

	const options = useMemo(() => _modelOptions
		.filter(o => filter(o.selection, { chatMode, overridesOfModel }))
		.filter(o => !signedOut.some(p => p.providerName === o.selection.providerName)),
		[_modelOptions, filter, chatMode, overridesOfModel, signedOut])

	// After signing out, a model of that provider cannot be used, so fall back to one that can.
	const selectedProvider = selection?.providerName
	useEffect(() => {
		if (signedOut.some(p => p.providerName === selectedProvider)) {
			void settingsService.setModelSelectionOfFeature(featureName, options[0]?.selection ?? null)
		}
	}, [signedOut, selectedProvider, options, featureName, settingsService])

	const isDisabled = isFeatureNameDisabled(featureName, settingsState)
	if (isDisabled)
		return <WarningBox onClick={() => { void commandService.executeCommand(VOID_OPEN_SETTINGS_ACTION_ID) }} text={
			emptyMessage && emptyMessage.priority === 'always' ? emptyMessage.message :
				isDisabled === 'needToEnableModel' ? 'Enable a model'
					: isDisabled === 'addModel' ? 'Add a model'
						: 'Provider required'
		} />

	if (options.length === 0) {
		const signIn = signedOut.find(p => settingsState.settingsOfProvider[p.providerName].models.length > 0)
		return signIn
			? <WarningBox onClick={() => { void commandService.executeCommand(signIn.command) }} text={signIn.text} />
			: <WarningBox text={emptyMessage?.message || 'No models available'} />
	}

	return <ErrorBoundary>
		<ModelPicker featureName={featureName} options={options} className={className} />
	</ErrorBoundary>
}
