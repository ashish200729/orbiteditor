/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import React, { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { RefreshCw } from 'lucide-react'
import { useAccessor, useClinePassAuthState, useOpenAiCodexAuthState, useRefreshModelState, useSettingsState, useXAiGrokAuthState } from '../util/services.js'
import { isWindows } from '../../../../../../../base/common/platform.js'
import type { XAiGrokUsage } from '../../../../common/xAiGrokAuthService.js'
import type { ILLMMessageService } from '../../../../common/sendLLMMessageService.js'
import { customSettingNamesOfProvider, displayInfoOfSettingName, isOptionalSettingName, ProviderName, providerNames, RefreshableProviderName, refreshableProviderNames, subTextMdOfProviderName } from '../../../../common/orbitSettingsTypes.js'
import {
	VOID_CLINE_PASS_SIGN_IN_ACTION_ID, VOID_CLINE_PASS_SIGN_OUT_ACTION_ID,
	VOID_OPENAI_CODEX_SIGN_IN_ACTION_ID, VOID_OPENAI_CODEX_SIGN_OUT_ACTION_ID,
	VOID_XAI_GROK_DEVICE_SIGN_IN_ACTION_ID, VOID_XAI_GROK_SIGN_IN_ACTION_ID, VOID_XAI_GROK_SIGN_OUT_ACTION_ID,
} from '../../../actionIDs.js'
import { Button, Callout, ExternalLink, errorMessage, IconButton, Status, StatusTone, TextField, TextWithLinks, useConfirm } from './settingsUi.js'

// ─── Connection test ─────────────────────────────────────────────────────────────

type ConnectionTestResult = { ok: true; latencyMs: number; modelCount?: number } | { ok: false; message: string }
type MaybeTestsConnections = ILLMMessageService & { testConnection?: (providerName: ProviderName) => Promise<ConnectionTestResult> }

/** The last test of each provider, for as long as its settings stay the same. */
const tests = new Map<ProviderName, { state: 'running' | ConnectionTestResult; settings: string }>()
const testListeners = new Set<() => void>()
const setTest = (providerName: ProviderName, test: { state: 'running' | ConnectionTestResult; settings: string }) => {
	tests.set(providerName, test)
	testListeners.forEach(l => l())
}
const subscribeToTests = (listener: () => void) => { testListeners.add(listener); return () => { testListeners.delete(listener) } }

export const useConnectionTest = (providerName: ProviderName) => {
	const accessor = useAccessor()
	const llmService = accessor.get('ILLMMessageService') as MaybeTestsConnections
	const settingsService = accessor.get('IVoidSettingsService')
	useSettingsState()
	const test = useSyncExternalStore(subscribeToTests, () => tests.get(providerName))

	const currentSettings = () => {
		const { models: _models, ...rest } = settingsService.state.settingsOfProvider[providerName]
		return JSON.stringify(rest)
	}
	const run = async () => {
		const settings = currentSettings()
		setTest(providerName, { state: 'running', settings })
		const state = await (llmService.testConnection?.(providerName) ?? Promise.reject(new Error('Not available')))
			.catch((error): ConnectionTestResult => ({ ok: false, message: errorMessage(error) }))
		setTest(providerName, { state, settings })
	}
	return { isAvailable: !!llmService.testConnection, result: test && test.settings === currentSettings() ? test.state : undefined, run }
}

const describeTest = (result: ConnectionTestResult) => !result.ok ? result.message
	: ['Connected', result.modelCount !== undefined ? `${result.modelCount} model${result.modelCount === 1 ? '' : 's'}` : '', `${Math.round(result.latencyMs)} ms`].filter(Boolean).join(' · ')

// ─── Status ──────────────────────────────────────────────────────────────────────

const isRefreshable = (providerName: ProviderName): providerName is RefreshableProviderName => (refreshableProviderNames as readonly string[]).includes(providerName)

export const useProviderStatus = (providerName: ProviderName): { tone: StatusTone; label: string; isConnected: boolean } => {
	const { settingsOfProvider } = useSettingsState()
	const refreshState = useRefreshModelState()
	const codex = useOpenAiCodexAuthState(), grok = useXAiGrokAuthState(), cline = useClinePassAuthState()
	const { result } = useConnectionTest(providerName)

	const auth = providerName === 'openAICodex' ? codex : providerName === 'xAISuperGrok' ? grok : providerName === 'clinePass' ? cline : undefined
	if (auth) {
		if ('isAuthorizing' in auth && auth.isAuthorizing) return { tone: 'busy', label: 'Waiting for sign-in', isConnected: false }
		return auth.isAuthenticated ? { tone: 'ok', label: 'Signed in', isConnected: true } : { tone: 'idle', label: 'Not signed in', isConnected: false }
	}

	const settings = settingsOfProvider[providerName]
	if (result === 'running') return { tone: 'busy', label: 'Testing', isConnected: false }
	if (result && !result.ok) return { tone: 'error', label: 'Error', isConnected: false }

	if (isRefreshable(providerName)) {
		const detected = settings.models.filter(m => m.type === 'autodetected').length
		if (refreshState[providerName].state === 'error') return { tone: 'idle', label: 'Not running', isConnected: false }
		return detected ? { tone: 'ok', label: `${detected} model${detected === 1 ? '' : 's'}`, isConnected: true } : { tone: 'idle', label: 'Not detected', isConnected: false }
	}
	if (result?.ok) return { tone: 'ok', label: 'Connected', isConnected: true }
	if (settings._didFillInProviderSettings) return { tone: 'ok', label: settings.apiKey ? 'Key added' : 'Set up', isConnected: true }
	return { tone: 'idle', label: 'apiKey' in settings && settings.apiKey === '' ? 'Missing key' : 'Not set up', isConnected: false }
}

/** Providers that are set up or signed in, so that their models can be picked. */
export const useUsableProviders = (): ProviderName[] => {
	const { settingsOfProvider } = useSettingsState()
	const signedIn: Partial<Record<ProviderName, boolean>> = {
		openAICodex: useOpenAiCodexAuthState().isAuthenticated,
		xAISuperGrok: useXAiGrokAuthState().isAuthenticated,
		clinePass: useClinePassAuthState().isAuthenticated,
	}
	return providerNames.filter(name => signedIn[name] ?? !!settingsOfProvider[name]._didFillInProviderSettings)
}

export const ProviderStatus = ({ providerName }: { providerName: ProviderName }) => {
	const { tone, label } = useProviderStatus(providerName)
	return <Status tone={tone}>{label}</Status>
}

// ─── API keys that cannot be saved ───────────────────────────────────────────────

/** Shown wherever keys are entered while the system keyring is missing or locked. */
export const SecretStorageCallout = () => {
	const settingsService = useAccessor().get('IVoidSettingsService')
	// The status can change while the settings stay the same, which useSettingsState would not notice.
	const subscribe = useCallback((listener: () => void) => { const d = settingsService.onDidChangeState(listener); return () => d.dispose() }, [settingsService])
	const status = useSyncExternalStore(subscribe, () => settingsService.secretStorageStatus)
	const confirm = useConfirm()
	const [busy, setBusy] = useState(false)
	if (status === 'encrypted') return null

	const retry = async () => {
		setBusy(true)
		try { await settingsService.retrySecretStorage() } finally { setBusy(false) }
	}
	const storeReadable = async () => {
		if (await confirm(
			'Save API keys without encryption?',
			'Anyone who can read your user folder, including other programs, can read the keys. Orbit encrypts them as soon as it finds a system keyring.',
			'Save Without Encryption',
		)) await settingsService.storeSecretsUnencrypted()
	}

	if (status === 'plaintext') {
		return <Callout tone='info' actions={<Button busy={busy} onClick={retry}>Encrypt now</Button>}>
			Your API keys are saved without encryption because no system keyring was found.
		</Callout>
	}
	return <Callout tone='warning' actions={<>
		<Button busy={busy} onClick={retry}>Try again</Button>
		<Button onClick={storeReadable}>Save without encryption…</Button>
	</>}>
		{status === 'locked'
			? 'Your saved API keys are locked. Unlock your system keyring, then try again. They are not lost.'
			: 'No system keyring was found, so API keys are forgotten when you quit Orbit. Install or unlock one (for example gnome-keyring or KWallet), then try again.'}
	</Callout>
}

// ─── Forms ───────────────────────────────────────────────────────────────────────

const isJsonObject = (text: string) => {
	try {
		const parsed = JSON.parse(text)
		return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
	} catch { return false }
}

const KeyProviderForm = ({ providerName, autoFocus }: { providerName: ProviderName; autoFocus?: boolean }) => {
	const accessor = useAccessor()
	const settingsService = accessor.get('IVoidSettingsService')
	const refreshModelService = accessor.get('IRefreshModelService')
	const settings = useSettingsState().settingsOfProvider[providerName]
	const { isAvailable, result, run } = useConnectionTest(providerName)
	const settingNames = customSettingNamesOfProvider(providerName)
	const local = isRefreshable(providerName)

	const test = async () => {
		if (local) refreshModelService.startRefreshingModels(providerName, { enableProviderOnSuccess: true, doNotFire: false })
		if (isAvailable) await run()
	}

	return (
		<div className='@@orbit-set-form'>
			{settingNames.map((settingName, i) => {
				const { title, placeholder, isPasswordField } = displayInfoOfSettingName(providerName, settingName)
				const value = settings[settingName] ?? ''
				return <TextField
					key={settingName}
					label={isOptionalSettingName(providerName, settingName) ? `${title} (optional)` : title}
					value={value}
					placeholder={placeholder}
					secret={isPasswordField}
					autoFocus={autoFocus && i === 0}
					onSave={next => {
						// Pasted keys often carry a line break, which fails later as an invalid key.
						const cleaned = settingName === 'headersJSON' ? next : next.trim()
						void settingsService.setSettingOfProvider(providerName, settingName, cleaned)
					}}
					onEnter={() => { if (settingsService.state.settingsOfProvider[providerName]._didFillInProviderSettings) void test() }}
					error={isPasswordField && /\S\s+\S/.test(value) ? 'This key contains a space. Check that it was pasted completely.'
						: settingName === 'headersJSON' && value.trim() && !isJsonObject(value) ? 'Enter a JSON object, for example { "X-Request-Id": "1" }.'
							: undefined}
				/>
			})}
			<div className='@@orbit-set-field-hint'><TextWithLinks text={subTextMdOfProviderName(providerName)} /></div>
			{isAvailable || local ? <div className='@@orbit-set-form-footer'>
				<Button onClick={() => void test()} busy={result === 'running'} disabled={!settings._didFillInProviderSettings}>{isAvailable ? 'Test connection' : 'Look for models'}</Button>
				{result && result !== 'running' ? <Status tone={result.ok ? 'ok' : 'error'}>{describeTest(result)}</Status> : null}
			</div> : null}
		</div>
	)
}

const GrokUsage = () => {
	const authService = useAccessor().get('IXAiGrokAuthService')
	const [state, setState] = useState<{ usage?: XAiGrokUsage; error?: string; busy: boolean }>({ busy: true })
	const latestRequest = useRef(0)

	const load = useCallback(async (forceRefresh: boolean) => {
		const request = ++latestRequest.current
		setState(s => ({ usage: s.usage, busy: true }))
		const next = await authService.getUsage(forceRefresh).then(usage => ({ usage, busy: false }), error => ({ error: errorMessage(error), busy: false }))
		if (request === latestRequest.current) setState(next)
	}, [authService])
	useEffect(() => { void load(false); return () => { latestRequest.current++ } }, [load])

	const { usage, error, busy } = state
	const percent = (value: number) => Math.min(100, Math.max(0, Math.round(value)))
	const resets = (value: string) => {
		const date = new Date(value)
		return Number.isFinite(date.getTime()) ? `resets ${date.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}` : 'reset time unknown'
	}
	return <div className='@@orbit-set-usage'>
		<div className='@@orbit-set-usage-row'>
			<span>Subscription usage</span>
			<IconButton label='Refresh usage' icon={RefreshCw} busy={busy} onClick={() => void load(true)} />
		</div>
		{usage ? <>
			<div className='@@orbit-set-usage-row'><span>Monthly credits</span><span>{usage.monthly.used.toLocaleString()} of {usage.monthly.limit.toLocaleString()}, {resets(usage.monthly.resetsAt)}</span></div>
			<progress max={100} value={percent(usage.monthly.used / usage.monthly.limit * 100)} aria-label='Monthly credits used' />
			{usage.weekly ? <div className='@@orbit-set-usage-row'><span>Weekly limit</span><span>{percent(usage.weekly.usedPercent)}% used, {resets(usage.weekly.resetsAt)}</span></div> : null}
		</> : <div className='@@orbit-set-field-hint'>{busy ? 'Loading usage…' : error ?? 'No usage data for this plan.'}</div>}
	</div>
}

const signInOf = {
	openAICodex: { text: 'Use the models of your ChatGPT Plus or Pro plan. No API key needed.', signIn: VOID_OPENAI_CODEX_SIGN_IN_ACTION_ID, signOut: VOID_OPENAI_CODEX_SIGN_OUT_ACTION_ID },
	xAISuperGrok: { text: 'Use the models of your SuperGrok or X Premium plan. No API key needed.', signIn: VOID_XAI_GROK_SIGN_IN_ACTION_ID, signOut: VOID_XAI_GROK_SIGN_OUT_ACTION_ID },
	clinePass: { text: 'Use open-weight models with your ClinePass plan. No API key needed.', signIn: VOID_CLINE_PASS_SIGN_IN_ACTION_ID, signOut: VOID_CLINE_PASS_SIGN_OUT_ACTION_ID },
} as const
type SignInProviderName = keyof typeof signInOf
export const isSignInProvider = (providerName: ProviderName): providerName is SignInProviderName => providerName in signInOf

const SignInForm = ({ providerName }: { providerName: SignInProviderName }) => {
	const commandService = useAccessor().get('ICommandService')
	const codex = useOpenAiCodexAuthState(), grok = useXAiGrokAuthState(), cline = useClinePassAuthState()
	const { isAuthenticated, email } = providerName === 'openAICodex' ? codex : providerName === 'xAISuperGrok' ? grok : cline
	const isAuthorizing = providerName === 'xAISuperGrok' && grok.isAuthorizing
	const { text, signIn, signOut } = signInOf[providerName]

	return (
		<div className='@@orbit-set-form'>
			<div className='@@orbit-set-field-hint'>{isAuthenticated && email ? `Signed in as ${email}.` : text}</div>
			<div className='@@orbit-set-form-footer'>
				{isAuthenticated
					? <Button onClick={() => void commandService.executeCommand(signOut)}>Sign out</Button>
					: <Button variant='primary' busy={isAuthorizing} onClick={() => void commandService.executeCommand(signIn)}>{isAuthorizing ? 'Waiting for the browser' : 'Sign in'}</Button>}
				{providerName === 'xAISuperGrok' && !isAuthenticated ? <Button disabled={isAuthorizing} onClick={() => void commandService.executeCommand(VOID_XAI_GROK_DEVICE_SIGN_IN_ACTION_ID)}>Use a device code</Button> : null}
			</div>
			{providerName === 'xAISuperGrok' && !isAuthenticated && isWindows ? <div className='@@orbit-set-field-hint'>If the browser sign-in does not finish, Windows Firewall or Hyper-V may block it. A device code always works.</div> : null}
			{providerName === 'xAISuperGrok' && isAuthenticated ? <GrokUsage /> : null}
			{providerName === 'clinePass' ? <div className='@@orbit-set-field-hint'><ExternalLink href='https://app.cline.bot/dashboard/subscription?personal=true'>{isAuthenticated ? 'Manage your plan' : 'Get ClinePass'}</ExternalLink></div> : null}
		</div>
	)
}

export const ProviderForm = ({ providerName, autoFocus }: { providerName: ProviderName; autoFocus?: boolean }) =>
	isSignInProvider(providerName) ? <SignInForm providerName={providerName} /> : <KeyProviderForm providerName={providerName} autoFocus={autoFocus} />
