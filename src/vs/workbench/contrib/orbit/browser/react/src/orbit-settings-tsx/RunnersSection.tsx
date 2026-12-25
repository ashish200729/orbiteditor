/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import React, { useCallback, useEffect, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { useAccessor, useRunnerList, useSettingsState } from '../util/services.js'
import type { RunnerConnectionStatus, RunnerInfo } from '../../../../common/runner/runnerTypes.js'
import { RUNNER_DEFAULT_WS_PATH, RUNNER_DEFAULT_WS_PORT } from '../../../../common/runner/runnerProtocol.js'
import { buildProviderProvisionPayload, computeProviderSyncStatuses, type ProviderSyncStatus } from '../../../../common/runner/runnerProviderIntegration.js'
import { Button, Callout, EmptyState, errorMessage, ExpandableRow, IconButton, Searchable, Section, Status, StatusTone, TextField, useAction, useConfirm, useSettingsQuery } from './settingsUi.js'

const DEFAULT_URL = `ws://127.0.0.1:${RUNNER_DEFAULT_WS_PORT}${RUNNER_DEFAULT_WS_PATH}`

const statusOf: Record<RunnerConnectionStatus, { tone: StatusTone; label: string }> = {
	online: { tone: 'ok', label: 'Online' },
	busy: { tone: 'ok', label: 'Working' },
	connecting: { tone: 'busy', label: 'Connecting' },
	offline: { tone: 'idle', label: 'Offline' },
	error: { tone: 'error', label: 'Error' },
	unknown: { tone: 'idle', label: 'Unknown' },
}

const syncOf: Record<ProviderSyncStatus['state'], { tone: StatusTone; label: string }> = {
	synced: { tone: 'ok', label: 'Copied' },
	stale: { tone: 'warning', label: 'Outdated' },
	missing: { tone: 'idle', label: 'Not copied' },
	unsupported: { tone: 'idle', label: 'Not supported' },
	not_configured: { tone: 'idle', label: 'Not set up' },
}

const PairRunner = () => {
	const runnerService = useAccessor().get('IRunnerService')
	const [code, setCode] = useState('')
	const [url, setUrl] = useState(DEFAULT_URL)
	const [state, setState] = useState<'idle' | 'pairing' | { error: string } | { paired: string }>('idle')

	const pair = async () => {
		setState('pairing')
		try {
			const result = await runnerService.pairRunner({ code, hostUrl: url })
			if (!result.ok) { setState({ error: result.error }); return }
			setState({ paired: result.runner.name })
			setCode('')
			await runnerService.syncProvidersToRunner(result.runner.id, { mode: 'all_copyable' })
			await runnerService.ensureChatProviderOnRunner(result.runner.id)
		} catch (error) {
			setState({ error: errorMessage(error) })
		}
	}
	return <Searchable text='pair runner code remote machine self-hosted'>
		<form className='@@orbit-set-card @@orbit-set-form @@orbit-set-form--padded' onSubmit={e => { e.preventDefault(); void pair() }}>
			<div className='@@orbit-set-form-grid'>
				<label className='@@orbit-set-field'><span className='@@orbit-set-field-label'>Pairing code</span>
					<span className='@@orbit-set-input'><input value={code} placeholder='ABCD1234' spellCheck={false} autoComplete='off' onChange={e => setCode(e.target.value.toUpperCase())} /></span></label>
				<label className='@@orbit-set-field'><span className='@@orbit-set-field-label'>Address</span>
					<span className='@@orbit-set-input'><input value={url} placeholder={DEFAULT_URL} spellCheck={false} onChange={e => setUrl(e.target.value)} /></span></label>
			</div>
			<div className='@@orbit-set-form-footer'>
				<Button type='submit' variant='primary' busy={state === 'pairing'} disabled={!code.trim() || !url.trim()}>Pair</Button>
				{typeof state === 'object' ? 'error' in state ? <Status tone='error'>{state.error}</Status> : <Status tone='ok'>Paired with {state.paired}</Status> : null}
			</div>
		</form>
	</Searchable>
}

/** Which of your providers this runner can use. */
const RunnerProviders = ({ runner }: { runner: RunnerInfo }) => {
	const runnerService = useAccessor().get('IRunnerService')
	const { settingsOfProvider } = useSettingsState()
	const confirm = useConfirm()
	const { busy, run } = useAction()
	const [state, setState] = useState<ProviderSyncStatus[] | { error: string } | 'loading'>('loading')
	const isReachable = runner.status === 'online' || runner.status === 'busy'

	const load = useCallback(async () => {
		try {
			const catalog = await runnerService.fetchProviderCatalog(runner.id)
			setState(catalog.ok ? await computeProviderSyncStatuses(settingsOfProvider, catalog.providers) : { error: catalog.error })
		} catch (error) { setState({ error: errorMessage(error) }) }
	}, [runnerService, runner.id, settingsOfProvider])
	useEffect(() => {
		if (!isReachable) return
		void load()
		const listener = runnerService.onDidSyncProviders(({ runnerId }) => { if (runnerId === runner.id) void load() })
		return () => listener.dispose()
	}, [isReachable, load, runner.id, runnerService])

	const copy = async (provider: ProviderSyncStatus) => {
		if (!await confirm(`Copy ${provider.displayName} to ${runner.name}?`, 'The runner stores the API key so that it can call the provider itself.', 'Copy API Key')) return
		await run(`Could not copy ${provider.displayName}`, async () => {
			const payload = buildProviderProvisionPayload(settingsOfProvider, provider.providerId)
			if (!payload.ok) throw new Error(payload.error)
			const result = await runnerService.copyProviderToRunner(runner.id, payload.payload)
			if (!result.ok) throw new Error(result.error)
			await load()
		})
	}
	if (!isReachable) return <div className='@@orbit-set-field-hint'>Providers are shown while the runner is online.</div>
	if (state === 'loading') return <Status tone='busy'>Reading providers</Status>
	if ('error' in state) return <Callout tone='error' actions={<Button onClick={() => void load()}>Try again</Button>}>{state.error}</Callout>
	const configured = state.filter(p => p.state !== 'not_configured')
	return <>
		{configured.length ? configured.map(p => <div key={p.providerId} className='@@orbit-set-form-line'>
			<span title={p.message}>{p.displayName}</span>
			<span className='@@orbit-set-row-control'>
				<Status {...syncOf[p.state]}>{syncOf[p.state].label}</Status>
				{p.state === 'missing' || p.state === 'stale' ? <Button busy={busy} onClick={() => void copy(p)}>Copy</Button> : null}
			</span>
		</div>) : <div className='@@orbit-set-field-hint'>Set up a provider with an API key first. Sign-in plans cannot run on a runner.</div>}
		<div><Button busy={busy} onClick={() => void run('Could not copy all providers', async () => {
			const result = await runnerService.syncProvidersToRunner(runner.id, { mode: 'all_copyable', force: true })
			await load()
			if (result.failed.length) throw new Error(result.failed.map(f => f.error).join(' '))
		})}>Copy all again</Button></div>
	</>
}

const RunnerRow = ({ runner }: { runner: RunnerInfo }) => {
	const runnerService = useAccessor().get('IRunnerService')
	const confirm = useConfirm()
	const { busy, run } = useAction()
	const [isOpen, setIsOpen] = useState(false)
	const { tone, label } = statusOf[runner.status] ?? statusOf.unknown

	const unpair = async () => {
		if (!await confirm(`Unpair ${runner.name}?`, 'Tasks can no longer run there until you pair it again.', 'Unpair')) return
		await run(`Could not unpair ${runner.name}`, async () => {
			try { await runnerService.revokeRunner(runner.id) }
			catch {
				if (await confirm('The runner did not answer', 'Remove it from this computer anyway? It keeps its side of the pairing until you remove it there.', 'Remove')) await runnerService.forgetRunnerLocally(runner.id)
			}
		})
	}
	return <ExpandableRow title={runner.name} description={runner.hostUrl} keywords='runner' status={<Status tone={busy ? 'busy' : tone}>{label}</Status>} isOpen={isOpen} onToggle={() => setIsOpen(v => !v)}>
		<div className='@@orbit-set-form'>
			{runner.lastError ? <Callout tone='error'>{runner.lastError}</Callout> : null}
			<TextField label='Name' value={runner.name} onSave={name => { if (name.trim()) void runnerService.renameRunner(runner.id, name.trim()) }} />
			<div className='@@orbit-set-field-label'>Providers on this runner</div>
			<RunnerProviders runner={runner} />
			<div className='@@orbit-set-form-footer'>
				<Button busy={busy} onClick={() => void run(`Could not reach ${runner.name}`, async () => { await runnerService.testConnection(runner.id) })}>Test connection</Button>
				<Button variant='danger' disabled={busy} onClick={() => void unpair()}>Unpair…</Button>
			</div>
		</div>
	</ExpandableRow>
}

export const RunnersSection = () => {
	const runnerService = useAccessor().get('IRunnerService')
	const runners = useRunnerList()
	const { busy, run } = useAction()
	const { isSearching } = useSettingsQuery()
	return <>
		<Section title='Paired runners' plain={!runners.length} actions={runners.length ? <IconButton label='Check all runners' icon={RefreshCw} busy={busy} onClick={() => void run('Could not check the runners', () => runnerService.refreshAllHeartbeats())} /> : undefined}>
			{runners.length ? runners.map(r => <RunnerRow key={r.id} runner={r} />)
				: isSearching ? null : <EmptyState title='No runners yet' description='Start Orbit Runner on the other machine and open its dashboard to get a pairing code.' />}
		</Section>
		<Section title='Pair a runner' description='API keys of your providers are copied to it when it connects. Tasks only name the provider and model.' plain><PairRunner /></Section>
	</>
}
