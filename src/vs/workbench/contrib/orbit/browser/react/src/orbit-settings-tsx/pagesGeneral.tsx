/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import React, { useEffect, useRef, useState } from 'react'
import { useAccessor, useIsOptedOut, useThemeSettingsId } from '../util/services.js'
import { os } from '../../../../common/helpers/systemInfo.js'
import { OPT_OUT_KEY } from '../../../../common/storageKeys.js'
import { StorageScope, StorageTarget } from '../../../../../../../platform/storage/common/storage.js'
import product from '../../../../../../../platform/product/common/product.js'
import type { TransferEditorType } from '../../../extensionTransferTypes.js'
import { Button, ExternalLink, Page, Row, Section, SwitchRow, useAction, useConfirm } from './settingsUi.js'

// ─── Import from another editor ──────────────────────────────────────────────────

/** Editors to import from: `undefined` while looking. */
export const useInstalledEditors = () => {
	const transferService = useAccessor().get('IExtensionTransferService')
	const [editors, setEditors] = useState<TransferEditorType[]>()
	useEffect(() => {
		let isCurrent = true
		transferService.findInstalledEditors(os).then(found => { if (isCurrent) setEditors(found) }, () => { if (isCurrent) setEditors([]) })
		return () => { isCurrent = false }
	}, [transferService])
	return editors
}

export const ImportEditorButton = ({ editor }: { editor: TransferEditorType }) => {
	const accessor = useAccessor()
	const transferService = accessor.get('IExtensionTransferService')
	const hostService = accessor.get('INativeHostService')
	const { busy, run } = useAction()
	const [isDone, setIsDone] = useState(false)
	if (isDone) return <Button onClick={() => void hostService.reload()}>Imported. Reload to finish</Button>
	return <Button busy={busy} onClick={() => void run(`Could not import everything from ${editor}`, async () => {
		const error = await transferService.transferExtensions(os, editor)
		setIsDone(true)
		if (error) throw new Error(error)
	})}>{busy ? 'Importing' : 'Import'}</Button>
}

const ImportSection = () => {
	const editors = useInstalledEditors()
	return <Section title='Import'>
		{editors?.length
			? editors.map(editor => <Row key={editor} title={`From ${editor}`} description='Settings, keyboard shortcuts and extensions. Your current files are kept as a copy.' keywords='transfer migrate' control={<ImportEditorButton editor={editor} />} />)
			: <Row title='From another editor' description={editors ? 'VS Code, Cursor and Windsurf were not found on this computer.' : 'Looking for VS Code, Cursor and Windsurf…'} keywords='import transfer migrate' />}
	</Section>
}

// ─── Backup ──────────────────────────────────────────────────────────────────────

const download = (fileName: string, content: unknown) => {
	const url = URL.createObjectURL(new Blob([JSON.stringify(content, null, 2)], { type: 'application/json' }))
	const a = document.createElement('a')
	a.href = url
	a.download = fileName
	a.click()
	URL.revokeObjectURL(url)
}

const ImportFileButton = ({ what, onImport }: { what: string; onImport: (json: unknown) => Promise<void> }) => {
	const inputRef = useRef<HTMLInputElement>(null)
	const notificationService = useAccessor().get('INotificationService')
	const { busy, run } = useAction()
	return <>
		<input ref={inputRef} type='file' accept='.json' hidden onChange={e => {
			const file = e.target.files?.[0]
			e.target.value = ''
			if (file) void run(`Could not import ${what}`, async () => {
				await onImport(JSON.parse(await file.text()))
				notificationService.info(`Imported ${what} from ${file.name}.`)
			})
		}} />
		<Button busy={busy} onClick={() => inputRef.current?.click()}>Import…</Button>
	</>
}

const BackupSection = () => {
	const accessor = useAccessor()
	const settingsService = accessor.get('IVoidSettingsService')
	const chatThreadService = accessor.get('IChatThreadService')
	const dialogService = accessor.get('IDialogService')
	const confirm = useConfirm()

	const exportSettings = async () => {
		const { confirmed, checkboxChecked } = await dialogService.confirm({
			message: 'Export Orbit settings?',
			detail: 'API keys are left out unless you include them. Anyone with the file could then use them.',
			checkbox: { label: 'Include my API keys', checked: false },
			primaryButton: 'Export',
		})
		if (confirmed) download('orbit-settings.json', settingsService.exportState({ includeSecrets: !!checkboxChecked }))
	}
	return <Section title='Backup'>
		<Row title='Settings' description='Everything on these pages. API keys are only exported if you ask for them.' keywords='export import backup' control={<>
			<Button onClick={() => void exportSettings()}>Export…</Button>
			<ImportFileButton what='settings' onImport={json => settingsService.importState(json)} />
		</>} />
		<Row title='Chats' description='All conversations of this workspace.' keywords='export import backup history' control={<>
			<Button onClick={() => download('orbit-chats.json', chatThreadService.state)}>Export</Button>
			<ImportFileButton what='chats' onImport={async json => {
				if (typeof json !== 'object' || json === null || !('allThreads' in json)) throw new Error('This file does not contain Orbit chats.')
				chatThreadService.dangerousSetState(json as typeof chatThreadService.state)
			}} />
		</>} />
		<Row title='Reset settings' description='Back to defaults. API keys and sign-ins stay.' keywords='clear restore' control={
			<Button variant='danger' onClick={async () => { if (await confirm('Reset all Orbit settings?', 'Models, rules and preferences go back to their defaults. API keys and sign-ins stay.', 'Reset Settings')) await settingsService.resetState() }}>Reset…</Button>} />
		<Row title='Delete all chats' description='Removes every conversation of this workspace.' keywords='clear reset history' control={
			<Button variant='danger' onClick={async () => { if (await confirm('Delete all chats?', 'This cannot be undone. Export them first if you might need them.', 'Delete Chats')) chatThreadService.resetState() }}>Delete…</Button>} />
	</Section>
}

// ─── Pages ───────────────────────────────────────────────────────────────────────

export const GeneralPage = () => {
	const accessor = useAccessor()
	const commandService = accessor.get('ICommandService')
	const settingsService = accessor.get('IVoidSettingsService')
	const storageService = accessor.get('IStorageService')
	const metricsService = accessor.get('IMetricsService')
	const themeId = useThemeSettingsId()
	const isOptedOut = useIsOptedOut()
	const open = (command: string) => () => void commandService.executeCommand(command)

	return (
		<Page title='General'>
			<Section title='Editor'>
				<Row title='Color theme' description={themeId ?? undefined} keywords='dark light appearance' control={<Button onClick={open('workbench.action.selectTheme')}>Change</Button>} />
				<Row title='Editor settings' description='Font, formatting, files and everything else about the editor.' keywords='vs code preferences' control={<Button onClick={open('workbench.action.openSettings')}>Open</Button>} />
				<Row title='Keyboard shortcuts' keywords='keybindings hotkeys' control={<Button onClick={open('workbench.action.openGlobalKeybindings')}>Open</Button>} />
			</Section>
			<ImportSection />
			<BackupSection />
			<Section title='Privacy and help'>
				<SwitchRow title='Share anonymous usage data' description='Counts which features are used. Never includes code, messages or keys. Takes effect after a restart.' keywords='metrics telemetry opt out'
					value={!isOptedOut} onChange={share => {
						storageService.store(OPT_OUT_KEY, !share, StorageScope.APPLICATION, StorageTarget.MACHINE)
						metricsService.capture(`Set metrics opt-out to ${!share}`, {})
					}} />
				<Row title='First steps' description='Theme, import and connecting a model.' keywords='onboarding welcome' control={<Button onClick={() => void settingsService.setGlobalSetting('isOnboardingComplete', false)}>Show again</Button>} />
			</Section>
		</Page>
	)
}

export const AboutPage = () => {
	const accessor = useAccessor()
	const commandService = accessor.get('ICommandService')
	const hostService = accessor.get('INativeHostService')
	const environmentService = accessor.get('IEnvironmentService')
	const { busy, run } = useAction()
	return (
		<Page title='About'>
			<Section>
				<Row title={`Orbit ${product.orbitVersion ?? product.version}`} description={`Based on VS Code ${product.version}${product.commit ? `, commit ${product.commit.slice(0, 8)}` : ''}`} keywords='version update'
					control={<Button busy={busy} onClick={() => void run('Could not check for updates', () => commandService.executeCommand('void.voidCheckUpdate'))}>Check for updates</Button>} />
				{product.downloadUrl ? <Row title='What is new' keywords='release notes changelog' control={<ExternalLink href={product.downloadUrl}>Release notes</ExternalLink>} /> : null}
				<Row title='Logs' description='Attach these when you report a problem.' keywords='debug troubleshoot' control={<Button onClick={() => void hostService.showItemInFolder(environmentService.logsHome.fsPath)}>Show in folder</Button>} />
				{product.reportIssueUrl ? <Row title='Something wrong?' keywords='bug issue report feedback help' control={<ExternalLink href={product.reportIssueUrl}>Report an issue</ExternalLink>} /> : null}
				{product.licenseUrl ? <Row title='License' control={<ExternalLink href={product.licenseUrl}>Read</ExternalLink>} /> : null}
			</Section>
		</Page>
	)
}
