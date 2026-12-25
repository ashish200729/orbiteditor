/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import React, { useEffect, useRef, useState } from 'react'
import '../styles.css'
import { Check } from 'lucide-react'
import ErrorBoundary from '../sidebar-tsx/ErrorBoundary.js'
import { useAccessor, useIsDark, useSettingsState, useThemeSettingsId } from '../util/services.js'
import { ConfigurationTarget } from '../../../../../../../platform/configuration/common/configuration.js'
import { displayInfoOfProviderName, localProviderNames, ProviderName, providerNames } from '../../../../common/orbitSettingsTypes.js'
import { VOID_CTRL_K_ACTION_ID, VOID_CTRL_L_ACTION_ID } from '../../../actionIDs.js'
import { ImportEditorButton, useInstalledEditors } from '../orbit-settings-tsx/pagesGeneral.js'
import { isSignInProvider, ProviderForm, ProviderStatus, SecretStorageCallout, useUsableProviders } from '../orbit-settings-tsx/providerParts.js'
import { Button, Callout, ExpandableRow, Row, useAction } from '../orbit-settings-tsx/settingsUi.js'

const FADE_OUT_MS = 150

export const VoidOnboarding = () => {
	const settingsService = useAccessor().get('IVoidSettingsService')
	const { isOnboardingComplete } = useSettingsState().globalSettings
	const isDark = useIsDark()
	const [isReady, setIsReady] = useState(false)

	// Unmounted whenever onboarding is not showing. A hidden full-window layer can keep a stale white backing store
	// in Chromium and cover the workbench until the window is resized.
	const [isMounted, setIsMounted] = useState(false)

	useEffect(() => {
		let isCurrent = true
		void settingsService.waitForInitState.then(() => { if (isCurrent) setIsReady(true) })
		return () => { isCurrent = false }
	}, [settingsService])
	useEffect(() => {
		if (!isReady) return
		if (!isOnboardingComplete) { setIsMounted(true); return }
		const timer = setTimeout(() => setIsMounted(false), FADE_OUT_MS)
		return () => clearTimeout(timer)
	}, [isReady, isOnboardingComplete])

	if (!isMounted) return null
	return (
		<div className={`@@void-scope ${isDark ? 'dark' : ''}`}>
			<div className={`@@orbit-onb${isOnboardingComplete ? ' @@orbit-onb--closing' : ''}`} role='dialog' aria-modal aria-label='Welcome to Orbit' onKeyDown={keepFocusInside}>
				<div className='@@orbit-onb-drag' />
				<ErrorBoundary><Steps /></ErrorBoundary>
			</div>
		</div>
	)
}

/** The workbench behind the overlay must not receive focus. */
const keepFocusInside = (e: React.KeyboardEvent<HTMLElement>) => {
	if (e.key !== 'Tab') return
	const focusable = [...e.currentTarget.querySelectorAll<HTMLElement>('button, input, select, textarea, a[href]')].filter(el => !el.hasAttribute('disabled') && el.offsetParent)
	const first = focusable[0], last = focusable[focusable.length - 1]
	const leaves = e.shiftKey ? e.target === first : e.target === last
	if (leaves) { e.preventDefault(); (e.shiftKey ? last : first)?.focus() }
}

// ─── Steps ───────────────────────────────────────────────────────────────────────

const stepNames = ['Welcome', 'Look and import', 'Connect a model', 'Ready'] as const

const Steps = () => {
	const accessor = useAccessor()
	const settingsService = accessor.get('IVoidSettingsService')
	const metricsService = accessor.get('IMetricsService')
	const [step, setStep] = useState(0)
	// Keys work right after a step change, also on steps without a focused control.
	const stepRef = useRef<HTMLDivElement>(null)
	useEffect(() => { if (!stepRef.current?.contains(document.activeElement)) stepRef.current?.focus() }, [step])
	const back = step > 0 ? () => setStep(step - 1) : undefined
	const next = () => setStep(step + 1)
	const finish = () => {
		void settingsService.setGlobalSetting('isOnboardingComplete', true)
		metricsService.capture('Completed Onboarding', { pageCount: stepNames.length })
	}

	return (
		<div className='@@orbit-onb-steps' onKeyDown={e => { if (e.key === 'Escape' && back) { e.stopPropagation(); back() } }}>
			<div key={step} ref={stepRef} tabIndex={-1} className='@@orbit-onb-step'>
				{step === 0 ? <WelcomeStep onNext={next} />
					: step === 1 ? <LookStep onNext={next} onBack={back} />
						: step === 2 ? <ModelStep onNext={next} onBack={back} />
							: <ReadyStep onFinish={finish} onBack={back} />}
			</div>
			<ol className='@@orbit-onb-progress' aria-label={`Step ${step + 1} of ${stepNames.length}: ${stepNames[step]}`}>
				{stepNames.map((name, i) => <li key={name} aria-hidden className={i === step ? '@@orbit-onb-progress-current' : i < step ? '@@orbit-onb-progress-done' : undefined} />)}
			</ol>
		</div>
	)
}

const Header = ({ title, text }: { title: string; text: string }) => <header className='@@orbit-onb-header'><h1>{title}</h1><p>{text}</p></header>

const Footer = ({ onBack, children }: { onBack?: () => void; children: React.ReactNode }) => (
	<footer className='@@orbit-onb-footer'>
		{onBack ? <Button variant='ghost' onClick={onBack}>Back</Button> : <span />}
		<div className='@@orbit-set-actions'>{children}</div>
	</footer>
)

const WelcomeStep = ({ onNext }: { onNext: () => void }) => (
	<div className='@@orbit-onb-welcome'>
		<div className='@@orbit-orbit-icon @@orbit-onb-logo' aria-hidden />
		<Header title='Welcome to Orbit' text='An editor for building software with agents. Setting it up takes a minute.' />
		<Button variant='primary' autoFocus onClick={onNext}>Get started</Button>
	</div>
)

// A preview has to show the theme it stands for, not the current one, so its colors are fixed.
const themes = [
	{ id: 'Orbit Dark', editor: '#181818', side: '#141414', text: '#E4E4E4' },
	{ id: 'Orbit Light', editor: '#FAFAFA', side: '#F0F0F0', text: '#1A1A1A' },
] as const

const LookStep = ({ onNext, onBack }: { onNext: () => void; onBack?: () => void }) => {
	const themeService = useAccessor().get('IWorkbenchThemeService')
	const current = useThemeSettingsId()
	const editors = useInstalledEditors()
	const { run } = useAction()

	const apply = (id: string) => run(`Could not switch to ${id}`, async () => {
		const theme = (await themeService.getColorThemes()).find(t => t.settingsId === id)
		if (!theme) throw new Error('The theme is not installed.')
		await themeService.setColorTheme(theme, ConfigurationTarget.USER)
	})
	return <>
		<Header title='Make it yours' text='You can change all of this later.' />
		<div className='@@orbit-onb-themes' role='group' aria-label='Color theme'>
			{themes.map(({ id, editor, side, text }) => (
				<button key={id} type='button' className='@@orbit-onb-theme' aria-pressed={current === id} onClick={() => void apply(id)}>
					<span className='@@orbit-onb-preview' style={{ background: editor, color: text }} aria-hidden>
						<span style={{ background: side }} />
						<span>{[70, 45, 60, 30].map((width, i) => <i key={i} style={{ width: `${width}%` }} />)}</span>
						<span style={{ background: side }} />
					</span>
					<span className='@@orbit-onb-theme-name'>{id}{current === id ? <Check size={14} aria-hidden /> : null}</span>
				</button>
			))}
		</div>
		{editors?.length ? <div className='@@orbit-set-card'>
			{editors.map(editor => <Row key={editor} title={`Import from ${editor}`} description='Settings, keyboard shortcuts and extensions.' control={<ImportEditorButton editor={editor} />} />)}
		</div> : null}
		<Footer onBack={onBack}><Button variant='primary' autoFocus onClick={onNext}>Continue</Button></Footer>
	</>
}

const featuredProviders: readonly ProviderName[] = ['openAICodex', 'anthropic', 'openAI', 'gemini', 'openRouter']

const ModelStep = ({ onNext, onBack }: { onNext: () => void; onBack?: () => void }) => {
	const { settingsOfProvider } = useSettingsState()
	const [open, setOpen] = useState<ProviderName>()
	const [showAll, setShowAll] = useState(false)

	const local = localProviderNames.map(name => ({ name, count: settingsOfProvider[name].models.filter(m => m.type === 'autodetected').length })).filter(p => p.count)
	const localCount = local.reduce((sum, p) => sum + p.count, 0)
	const isLocal = (name: ProviderName) => (localProviderNames as readonly string[]).includes(name)
	const others = providerNames.filter(name => !featuredProviders.includes(name) && !isLocal(name))
	const withModels = useUsableProviders().filter(name => settingsOfProvider[name].models.some(m => !m.isHidden))

	return <>
		<Header title='Connect a model' text='Sign in, paste an API key, or use a model on this computer.' />
		<SecretStorageCallout />
		{localCount ? <Callout tone='info'>Found {localCount} local model{localCount === 1 ? '' : 's'} in {local.map(p => displayInfoOfProviderName(p.name).title).join(' and ')}. You can start right away.</Callout> : null}
		<div className='@@orbit-set-card @@orbit-onb-providers'>
			{[...featuredProviders, ...showAll ? others : []].map(name => (
				<ExpandableRow key={name} title={displayInfoOfProviderName(name).title} description={name === 'openAICodex' ? 'Sign in, no API key needed' : undefined}
					status={<ProviderStatus providerName={name} />} isOpen={open === name} onToggle={() => setOpen(open === name ? undefined : name)}>
					<ProviderForm providerName={name} autoFocus={!isSignInProvider(name)} />
				</ExpandableRow>
			))}
			{!showAll ? <button type='button' className='@@orbit-onb-more' onClick={() => setShowAll(true)}>Show {others.length} more providers</button> : null}
		</div>
		<Footer onBack={onBack}>
			{withModels.every(isLocal) ? <Button variant='ghost' onClick={onNext}>Skip for now</Button> : null}
			<Button variant='primary' disabled={!withModels.length} onClick={onNext}>Continue</Button>
		</Footer>
	</>
}

const ReadyStep = ({ onFinish, onBack }: { onFinish: () => void; onBack?: () => void }) => {
	const keybindingService = useAccessor().get('IKeybindingService')
	const selection = useSettingsState().modelSelectionOfFeature.Chat
	const usable = useUsableProviders()
	const model = selection && usable.includes(selection.providerName) ? selection : undefined
	const tips = [
		{ id: VOID_CTRL_L_ACTION_ID, text: 'Chat with the agent' },
		{ id: VOID_CTRL_K_ACTION_ID, text: 'Edit the selected code' },
		{ id: 'workbench.action.quickOpen', text: 'Go to a file' },
		{ id: 'workbench.action.showCommands', text: 'Run any command' },
	]
	return <>
		<Header title='You are all set' text={model ? `The agent uses ${model.modelName}. You can switch models in the chat.` : 'Add a model in Settings, under Providers, when you want to use the agent.'} />
		<dl className='@@orbit-onb-keys'>
			{tips.map(({ id, text }) => {
				const keys = keybindingService.lookupKeybinding(id)?.getLabel()
				return keys ? <div key={id}><dt>{text}</dt><dd><kbd>{keys}</kbd></dd></div> : null
			})}
		</dl>
		<Footer onBack={onBack}><Button variant='primary' autoFocus onClick={onFinish}>Enter Orbit</Button></Footer>
	</>
}
