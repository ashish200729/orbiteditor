/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { ExternalLink, FileText, LogIn, Plus, RefreshCw, Store, Trash2 } from 'lucide-react'
import { useAccessor, useMCPServiceState, useSettingsState } from '../util/services.js'
import { listSkills, onSkillsChanged } from '../../../../common/skillRegistry.js'
import type { SkillDefinition } from '../../../../common/orbitSkillTypes.js'
import { listSubAgents, onSubAgentsChanged, type ResolvedSubAgentDefinition } from '../../../../common/subAgentRegistry.js'
import { URI } from '../../../../../../../base/common/uri.js'
import { dirname } from '../../../../../../../base/common/resources.js'
import { VSBuffer } from '../../../../../../../base/common/buffer.js'
import Severity from '../../../../../../../base/common/severity.js'
import { ORBIT_IDE_BROWSER_MCP_SERVER_NAME } from '../../../../common/builtinMcp/orbitIdeBrowserMcpTypes.js'
import type { MCPScope } from '../../../../common/mcpService.js'
import type { MCPConfigFileEntryJSON, MCPServer } from '../../../../common/mcpServiceTypes.js'
import type { OrbitCustomizeScope } from '../../../orbitCustomizeNavigation.js'
import { Badge, Button, Callout, EmptyState, errorMessage, IconButton, Row, Searchable, Segmented, Status, StatusTone, Switch, TextArea, TextField, useAction, useSettingsQuery } from '../orbit-settings-tsx/settingsUi.js'

/** Which items a list shows. Settings lists everything, Customize one scope at a time. */
export type ListScope = OrbitCustomizeScope | 'all'
type ListProps = { scope: ListScope; onBrowse: () => void }

const scopeLabels: Record<string, string> = { 'built-in': 'Built in', user: 'User', project: 'Project' }
const inScope = (scope: ListScope, source: string) => scope === 'all' || (scope === 'workspace') === (source === 'project')

const useWorkspaceFolders = () => useAccessor().get('IWorkspaceContextService').getWorkspace().folders

const ListCard = ({ children }: { children: React.ReactNode }) => <div className='@@orbit-set-card'>{children}</div>
const ListToolbar = ({ children }: { children: React.ReactNode }) => useSettingsQuery().isSearching ? null : <div className='@@orbit-set-toolbar @@orbit-set-toolbar--end'>{children}</div>
const NoFolder = ({ what }: { what: string }) => <EmptyState title='No folder open' description={`Open a folder to use ${what} for one project.`} />

/** Delete something at once and offer to bring it back, instead of asking first. */
const useRemoveWithUndo = () => {
	const notificationService = useAccessor().get('INotificationService')
	return useCallback(async (name: string, remove: () => Promise<(() => Promise<unknown>) | undefined>) => {
		try {
			const undo = await remove()
			notificationService.prompt(Severity.Info, `Removed ${name}.`, undo ? [{
				label: 'Undo',
				run: () => { undo().catch(error => notificationService.error(`Could not bring back ${name}: ${errorMessage(error)}`)) },
			}] : [])
		} catch (error) {
			notificationService.error(`Could not remove ${name}: ${errorMessage(error)}`)
		}
	}, [notificationService])
}

const MAX_UNDO_BYTES = 5_000_000

/** Reads a file or folder so that it can be written back. Returns undefined when it is too large to hold on to. */
const useSnapshot = () => {
	const fileService = useAccessor().get('IFileService')
	return useCallback(async (root: URI): Promise<(() => Promise<void>) | undefined> => {
		const files: { uri: URI; content: VSBuffer }[] = []
		let bytes = 0
		const visit = async (uri: URI): Promise<boolean> => {
			const stat = await fileService.resolve(uri)
			if (stat.isDirectory) {
				for (const child of stat.children ?? []) { if (!child.isSymbolicLink && !await visit(child.resource)) return false }
				return true
			}
			const { value } = await fileService.readFile(uri)
			files.push({ uri, content: value })
			return (bytes += value.byteLength) <= MAX_UNDO_BYTES
		}
		if (!await visit(root)) return undefined
		return async () => { for (const { uri, content } of files) await fileService.writeFile(uri, content) }
	}, [fileService])
}

// ─── MCP servers ─────────────────────────────────────────────────────────────────

const mcpStatus = ({ status, tools }: MCPServer): { tone: StatusTone; label: string } => {
	switch (status) {
		case 'success': return { tone: 'ok', label: `${tools?.length ?? 0} tool${tools?.length === 1 ? '' : 's'}` }
		case 'loading': return { tone: 'busy', label: 'Connecting' }
		case 'needs-auth': return { tone: 'warning', label: 'Sign-in needed' }
		case 'error': return { tone: 'error', label: 'Error' }
		case 'offline': return { tone: 'idle', label: 'Off' }
	}
}

const McpRow = ({ name, server, scope, isOn, folderUri }: { name: string; server: MCPServer; scope: MCPScope; isOn: boolean; folderUri: string | undefined }) => {
	const mcpService = useAccessor().get('IMCPService')
	const removeWithUndo = useRemoveWithUndo()
	const { busy, run } = useAction()
	const { tone, label } = mcpStatus(server)
	const tools = isOn && server.status === 'success' ? server.tools : []

	const remove = () => removeWithUndo(name, async () => {
		const entry = await mcpService.removeMCPServer(name, scope, folderUri)
		return entry && (async () => {
			await mcpService.addMCPServer(name, entry, scope, folderUri)
			if (isOn) await mcpService.toggleServerIsOn(name, true)
		})
	})
	return <Row
		title={name}
		keywords='mcp server tools'
		description={server.command}
		badge={<Badge>{scope === 'project' ? folderUri?.split('/').filter(Boolean).pop() ?? 'Project' : 'User'}</Badge>}
		control={<>
			<Status tone={tone}>{label}</Status>
			{server.status === 'needs-auth' ? <Button icon={LogIn} busy={busy} onClick={() => void run(`Could not sign in to ${name}`, async () => {
				const result = await mcpService.authenticateMCPServer(name)
				if (!result.ok) throw new Error(result.error ?? 'The sign-in was not completed.')
			})}>Sign in</Button> : null}
			{server.status === 'error' && isOn ? <Button icon={RefreshCw} busy={busy} onClick={() => void run(`Could not connect to ${name}`, () => mcpService.toggleServerIsOn(name, true))}>Retry</Button> : null}
			<span className='@@orbit-set-on-hover'><IconButton label='Edit configuration' icon={FileText} onClick={() => void mcpService.revealMCPConfigFile(scope, folderUri)} /></span>
			<span className='@@orbit-set-on-hover'><IconButton label={`Remove ${name}`} icon={Trash2} onClick={() => void remove()} /></span>
			<Switch label={`Use ${name}`} value={isOn} onChange={v => void run(`Could not switch ${name}`, () => mcpService.toggleServerIsOn(name, v))} />
		</>}
	>
		{server.error ? <div className='@@orbit-set-row-extra'><Callout tone='error'>{server.error}</Callout></div> : null}
		{tools?.length ? <div className='@@orbit-set-row-extra @@orbit-set-chips'>
			{tools.map(tool => <span key={tool.name} className='@@orbit-set-badge' data-tooltip-id='void-tooltip' data-tooltip-content={tool.description || undefined}>{tool.name.split('_').slice(1).join('_')}</span>)}
		</div> : null}
	</Row>
}

/** Split a command line into arguments, keeping quoted parts together. */
const splitArguments = (text: string) => [...text.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map(m => m[1] ?? m[2] ?? m[3])

const AddMcpForm = ({ scope, onClose }: { scope: MCPScope; onClose: () => void }) => {
	const mcpService = useAccessor().get('IMCPService')
	const [kind, setKind] = useState<'command' | 'url'>('command')
	const [name, setName] = useState('')
	const [target, setTarget] = useState('')
	const [error, setError] = useState<string>()
	const [busy, setBusy] = useState(false)

	const add = async () => {
		setBusy(true)
		try {
			if (await mcpService.serverExists(name.trim(), scope)) throw new Error(`There is already a server named “${name.trim()}”.`)
			let entry: MCPConfigFileEntryJSON
			if (kind === 'command') {
				const [command, ...args] = splitArguments(target)
				entry = { command, args }
			} else {
				if (!/^https?:$/.test(new URL(target.trim()).protocol)) throw new Error('Enter a URL that starts with https://.')
				entry = { url: target.trim() as unknown as URL } // mcp.json holds the URL as text
			}
			await mcpService.addMCPServer(name.trim(), entry, scope)
			onClose()
		} catch (e) {
			setError(errorMessage(e))
			setBusy(false)
		}
	}
	return (
		<form className='@@orbit-set-card @@orbit-set-form @@orbit-set-form--padded' onSubmit={e => { e.preventDefault(); void add() }} onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); onClose() } }}>
			<Segmented label='Kind of server' value={kind} options={[{ value: 'command', label: 'Command' }, { value: 'url', label: 'URL' }]} onChange={v => { setKind(v); setError(undefined) }} />
			<div className='@@orbit-set-input'><input autoFocus aria-label='Name' placeholder='Name, for example github' value={name} spellCheck={false} onChange={e => { setName(e.target.value); setError(undefined) }} /></div>
			<div className='@@orbit-set-input'><input aria-label={kind === 'command' ? 'Command' : 'URL'} placeholder={kind === 'command' ? 'npx -y @scope/server' : 'https://example.com/mcp'} value={target} spellCheck={false} onChange={e => { setTarget(e.target.value); setError(undefined) }} /></div>
			{error ? <div className='@@orbit-set-field-error' role='alert'>{error}</div> : null}
			<div className='@@orbit-set-form-footer'>
				<Button type='submit' variant='primary' busy={busy} disabled={!name.trim() || !target.trim()}>Add server</Button>
				<Button variant='ghost' onClick={onClose}>Cancel</Button>
			</div>
		</form>
	)
}

export const McpList = ({ scope, onBrowse }: ListProps) => {
	const mcpService = useAccessor().get('IMCPService')
	const state = useMCPServiceState()
	const { matches, isSearching } = useSettingsQuery()
	const [isAdding, setIsAdding] = useState(false)
	const addScope: MCPScope = scope === 'workspace' ? 'project' : 'user'
	// The built-in browser has its own switch and is not in mcp.json.
	const names = Object.keys(state.mcpServerOfName).filter(name => name !== ORBIT_IDE_BROWSER_MCP_SERVER_NAME && inScope(scope, state.scopeOfName[name] ?? 'user')).sort((a, b) => a.localeCompare(b))

	if (scope === 'workspace' && !mcpService.hasWorkspaceFolder()) return <NoFolder what='MCP servers' />
	return <>
		{state.error && !isSearching ? <Callout tone='error' actions={<Button onClick={() => void mcpService.revealMCPConfigFile(addScope)}>Open mcp.json</Button>}>{state.error}</Callout> : null}
		<ListToolbar>
			<Button variant='ghost' icon={Store} onClick={onBrowse}>Marketplace</Button>
			<Button icon={Plus} onClick={() => setIsAdding(true)} disabled={isAdding}>Add server</Button>
		</ListToolbar>
		{isAdding ? <AddMcpForm scope={addScope} onClose={() => setIsAdding(false)} /> : null}
		{names.some(name => matches(`${name} mcp server tools`)) ? <ListCard>
			{names.map(name => <McpRow key={name} name={name} server={state.mcpServerOfName[name]} scope={state.scopeOfName[name] ?? 'user'} isOn={!!state.isOnOfName[name]} folderUri={state.projectFolderOfName[name]} />)}
		</ListCard> : isSearching || isAdding || state.error ? null : <EmptyState title='No MCP servers yet' description='They give the agent tools for other services, such as issue trackers and databases.'>
			<Button icon={Store} onClick={onBrowse}>Browse the marketplace</Button>
		</EmptyState>}
	</>
}

// ─── Skills ──────────────────────────────────────────────────────────────────────

export const SkillList = ({ scope, onBrowse }: ListProps) => {
	const accessor = useAccessor()
	const commandService = accessor.get('ICommandService')
	const settingsService = accessor.get('IVoidSettingsService')
	const skillService = accessor.get('ISkillImportService')
	const notificationService = accessor.get('INotificationService')
	const { matches, isSearching } = useSettingsQuery()
	const removeWithUndo = useRemoveWithUndo(), snapshot = useSnapshot()
	const { busy, run } = useAction()
	const folders = useWorkspaceFolders()
	const [skills, setSkills] = useState<SkillDefinition[]>(() => listSkills())
	useEffect(() => onSkillsChanged(() => setSkills(listSkills())), [])
	const shown = skills.filter(s => inScope(scope, s.source))

	const toggle = (name: string, enabled: boolean) => {
		const others = settingsService.state.globalSettings.disabledSkills.filter(n => n !== name)
		void settingsService.setGlobalSetting('disabledSkills', enabled ? others : [...others, name])
	}
	const remove = (skill: SkillDefinition) => removeWithUndo(skill.name, async () => {
		const restore = await snapshot(dirname(URI.file(skill.filePath)))
		if (!await skillService.deleteSkill(skill.filePath)) throw new Error('The folder could not be deleted.')
		return restore
	})
	const importFromCursor = () => run('Could not import skills from Cursor', async () => {
		const { imported, skipped, errors } = await skillService.importFromCursor()
		notificationService.info(imported ? `Imported ${imported} skill${imported === 1 ? '' : 's'} from Cursor.` : skipped ? 'All your Cursor skills are already here.' : errors[0] ?? 'No Cursor skills were found.')
	})

	if (scope === 'workspace' && !folders.length) return <NoFolder what='skills' />
	return <>
		<ListToolbar>
			<Button variant='ghost' icon={Store} onClick={onBrowse}>Marketplace</Button>
			{scope !== 'workspace' ? <Button busy={busy} onClick={() => void importFromCursor()}>Import from Cursor</Button> : null}
			<Button icon={Plus} onClick={() => void run('Could not create a skill', () => skillService.createNewSkill(scope === 'workspace' ? 'project' : 'user'))}>New skill</Button>
		</ListToolbar>
		{shown.some(s => matches(`${s.name} ${s.description} skill`)) ? <ListCard>
			{shown.map(skill => <Row
				key={skill.filePath || skill.name} title={skill.name} description={skill.description} keywords='skill' dimmed={!skill.enabled}
				badge={<><Badge>{scopeLabels[skill.source] ?? skill.source}</Badge>{skill.disableModelInvocation ? <Badge>Manual only</Badge> : null}</>}
				control={<>
					{skill.filePath ? <span className='@@orbit-set-on-hover'><IconButton label={`Open ${skill.name}`} icon={FileText} onClick={() => void commandService.executeCommand('vscode.open', URI.file(skill.filePath))} /></span> : null}
					{skill.source !== 'built-in' && !skill.external ? <span className='@@orbit-set-on-hover'><IconButton label={`Remove ${skill.name}`} icon={Trash2} onClick={() => void remove(skill)} /></span> : null}
					<Switch label={`Use ${skill.name}`} value={skill.enabled} onChange={v => toggle(skill.name, v)} />
				</>} />)}
		</ListCard> : isSearching ? null : <EmptyState title='No skills yet' description='Instructions the agent reads when a task calls for them.'>
			<Button icon={Store} onClick={onBrowse}>Browse the marketplace</Button>
		</EmptyState>}
	</>
}

// ─── Subagents ───────────────────────────────────────────────────────────────────

const sourceOrder = ['built-in', 'user', 'project']

export const SubagentList = ({ scope }: { scope: ListScope }) => {
	const accessor = useAccessor()
	const commandService = accessor.get('ICommandService')
	const settingsService = accessor.get('IVoidSettingsService')
	const subagentService = accessor.get('ISubAgentImportService')
	const { matches, isSearching } = useSettingsQuery()
	const removeWithUndo = useRemoveWithUndo(), snapshot = useSnapshot()
	const { run } = useAction()
	const folders = useWorkspaceFolders()
	const { disabledAgentTypes } = useSettingsState().globalSettings
	const [agents, setAgents] = useState<ResolvedSubAgentDefinition[]>(() => listSubAgents())
	useEffect(() => { setAgents(listSubAgents()); return onSubAgentsChanged(() => setAgents(listSubAgents())) }, [disabledAgentTypes])
	const shown = useMemo(() => agents.filter(a => inScope(scope, a.source))
		.sort((a, b) => sourceOrder.indexOf(a.source) - sourceOrder.indexOf(b.source) || a.agentType.localeCompare(b.agentType)), [agents, scope])

	const remove = (name: string, filePath: string) => removeWithUndo(name, async () => {
		const restore = await snapshot(URI.file(filePath))
		if (!await subagentService.deleteAgent(filePath)) throw new Error('The file could not be deleted.')
		return restore
	})

	if (scope === 'workspace' && !folders.length) return <NoFolder what='subagents' />
	return <>
		<ListToolbar>
			<Button icon={Plus} onClick={() => void run('Could not create a subagent', () => subagentService.createNewAgent(scope === 'workspace' ? 'project' : 'user'))}>New subagent</Button>
		</ListToolbar>
		{shown.some(a => matches(`${a.agentType} ${a.whenToUse} subagent`)) ? <ListCard>
			{shown.map(({ agentType, whenToUse, source, enabled, filePath, permissionMode }) => <Row
				key={agentType} title={agentType} description={whenToUse} keywords='subagent' dimmed={!enabled}
				badge={<><Badge>{scopeLabels[source]}</Badge>{permissionMode === 'read_only' ? <Badge>Read only</Badge> : null}</>}
				control={<>
					{filePath ? <>
						<span className='@@orbit-set-on-hover'><IconButton label={`Open ${agentType}`} icon={FileText} onClick={() => void commandService.executeCommand('vscode.open', URI.file(filePath))} /></span>
						<span className='@@orbit-set-on-hover'><IconButton label={`Remove ${agentType}`} icon={Trash2} onClick={() => void remove(agentType, filePath)} /></span>
					</> : null}
					<Switch label={`Use ${agentType}`} value={enabled} disabled={source === 'built-in'} disabledReason='Built-in subagents are always on'
						onChange={v => void (v ? settingsService.enableAgent(agentType) : settingsService.disableAgent(agentType))} />
				</>} />)}
		</ListCard> : isSearching ? null : <EmptyState title='No subagents yet' description='Specialists that the agent hands focused tasks to.' />}
	</>
}

// ─── Rules ───────────────────────────────────────────────────────────────────────

export const UserRules = () => {
	const settingsService = useAccessor().get('IVoidSettingsService')
	const { aiInstructions } = useSettingsState().globalSettings
	return <Searchable text='user rules ai instructions guidelines'>
		<TextArea label='User rules' rows={8} value={aiInstructions} placeholder={'Keep my indentation. Explain a change before you make it.'}
			onSave={text => void settingsService.setGlobalSetting('aiInstructions', text)} />
	</Searchable>
}

const ProjectRulesFile = ({ uri, folderName }: { uri: URI; folderName: string | undefined }) => {
	const accessor = useAccessor()
	const fileService = accessor.get('IFileService')
	const commandService = accessor.get('ICommandService')
	const [state, setState] = useState<{ text: string } | { error: string } | 'loading'>('loading')
	const [saveError, setSaveError] = useState<string>()

	const load = useCallback(async () => {
		try { setState({ text: await fileService.exists(uri) ? (await fileService.readFile(uri)).value.toString() : '' }) }
		catch (error) { setState({ error: errorMessage(error) }) }
	}, [fileService, uri])
	useEffect(() => {
		void load()
		const listener = fileService.onDidFilesChange(e => { if (e.contains(uri)) void load() })
		return () => listener.dispose()
	}, [fileService, uri, load])

	if (state === 'loading') return <Status tone='busy'>Reading .orbitrules</Status>
	if ('error' in state) return <Callout tone='error' actions={<Button onClick={() => void load()}>Try again</Button>}>Could not read .orbitrules: {state.error}</Callout>
	const save = async (text: string) => {
		try {
			await fileService.writeFile(uri, VSBuffer.fromString(text))
			setState({ text })
			setSaveError(undefined)
		} catch (error) { setSaveError(`Not saved: ${errorMessage(error)}`) }
	}
	return <div className='@@orbit-set-form'>
		{folderName ? <div className='@@orbit-set-row-title'>{folderName}</div> : null}
		<TextArea label={`Project rules${folderName ? ` for ${folderName}` : ''}`} rows={8} value={state.text} placeholder='Conventions of this project, for you and your team.' error={saveError} onSave={text => void save(text)} />
		<div><Button variant='ghost' icon={ExternalLink} disabled={!state.text} onClick={() => void commandService.executeCommand('vscode.open', uri)}>Open .orbitrules</Button></div>
	</div>
}

export const ProjectRules = () => {
	const folders = useWorkspaceFolders()
	const files = useMemo(() => folders.map(f => ({ name: f.name, uri: URI.joinPath(f.uri, '.orbitrules') })), [folders])
	if (!files.length) return <Searchable text='project rules orbitrules'><NoFolder what='rules' /></Searchable>
	return <Searchable text='project rules orbitrules'>
		{files.map(({ name, uri }) => <ProjectRulesFile key={uri.toString()} uri={uri} folderName={files.length > 1 ? name : undefined} />)}
	</Searchable>
}
