/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import React, { useCallback, useEffect, useState } from 'react'
import { BookOpen, ExternalLink, Plus, Puzzle } from 'lucide-react'
import { useAccessor, useMCPServiceState } from '../util/services.js'
import { listSkills, onSkillsChanged } from '../../../../common/skillRegistry.js'
import type { MarketplaceFilter, MarketplaceItem } from '../../../../common/marketplaceCatalogTypes.js'
import type { MCPScope } from '../../../../common/mcpService.js'
import type { OrbitCustomizeScope } from '../../../orbitCustomizeNavigation.js'
import { Badge, Button, Callout, EmptyState, errorMessage, IconButton, SearchField, Section, Segmented, Status, useAction, useConfirm } from '../orbit-settings-tsx/settingsUi.js'

const useInstalledSkillNames = () => {
	const [names, setNames] = useState(() => new Set(listSkills().map(s => s.name)))
	useEffect(() => onSkillsChanged(() => setNames(new Set(listSkills().map(s => s.name)))), [])
	return names
}

/** Values a server needs before it can start, such as an API key. They go straight into mcp.json. */
const RequiredValuesForm = ({ item, onInstall, onCancel }: { item: MarketplaceItem; onInstall: (values: Record<string, string>) => void; onCancel: () => void }) => {
	const [values, setValues] = useState<Record<string, string>>({})
	const fields = item.requiredEnv ?? []
	const isComplete = fields.every(f => values[f.key]?.trim())
	return <form className='@@orbit-set-form' onSubmit={e => { e.preventDefault(); if (isComplete) onInstall(values) }}>
		{fields.map((f, i) => <label key={f.key} className='@@orbit-set-field'>
			<span className='@@orbit-set-field-label'>{f.label ?? f.key}</span>
			<span className='@@orbit-set-input'><input autoFocus={i === 0} value={values[f.key] ?? ''} spellCheck={false} autoComplete='off'
				style={f.secret ? { WebkitTextSecurity: 'disc' } as React.CSSProperties : undefined}
				onChange={e => setValues(v => ({ ...v, [f.key]: e.target.value }))} /></span>
			{f.description ? <span className='@@orbit-set-field-hint'>{f.description}</span> : null}
		</label>)}
		<div className='@@orbit-set-form-footer'>
			<Button type='submit' variant='primary' disabled={!isComplete}>Add</Button>
			<Button variant='ghost' onClick={onCancel}>Cancel</Button>
		</div>
	</form>
}

const ItemCard = ({ item, scope, installedSkills }: { item: MarketplaceItem; scope: OrbitCustomizeScope; installedSkills: ReadonlySet<string> }) => {
	const accessor = useAccessor()
	const mcpService = accessor.get('IMCPService')
	const skillService = accessor.get('ISkillImportService')
	const openerService = accessor.get('IOpenerService')
	const mcpState = useMCPServiceState()
	const confirm = useConfirm()
	const { busy, run } = useAction()
	const [isAskingValues, setIsAskingValues] = useState(false)
	const target: MCPScope = scope === 'workspace' ? 'project' : 'user'
	const server = item.kind === 'mcp' ? mcpState.mcpServerOfName[item.name] : undefined
	const isInstalled = item.kind === 'mcp' ? !!server : !!item.skill && installedSkills.has(item.skill.folderName)

	const install = (values: Record<string, string> = {}) => run(`Could not add ${item.name}`, async () => {
		setIsAskingValues(false)
		if (item.mcp) {
			if (await mcpService.serverExists(item.name, target)) return
			const provided = Object.fromEntries(Object.entries(values).filter(([, v]) => v.trim()))
			await mcpService.addMCPServer(item.name, item.mcp.command
				? { ...item.mcp, env: { ...item.mcp.env, ...provided } }
				: { ...item.mcp, headers: { ...item.mcp.headers, ...provided } }, target)
		} else if (item.skill) {
			const { folderName, skillMd } = item.skill
			let result = await skillService.installSkillFromPack(folderName, skillMd, target)
			if (result === 'exists') {
				if (!await confirm(`Replace the skill “${folderName}”?`, 'A skill with this name exists. Its SKILL.md is overwritten.', 'Replace')) return
				result = await skillService.installSkillFromPack(folderName, skillMd, target, true)
			}
			if (result === null) throw new Error('Orbit may not write to this folder. Check that you trust the project.')
		}
	})
	const Icon = item.kind === 'mcp' ? Puzzle : BookOpen
	return <div className='@@orbit-set-card @@orbit-set-item'>
		<div className='@@orbit-set-item-header'>
			<Icon size={16} aria-hidden />
			<span className='@@orbit-set-row-title'><span>{item.name}</span></span>
			{item.auth === 'oauth' ? <Badge>Sign-in</Badge> : item.auth === 'apikey' ? <Badge>API key</Badge> : null}
			{item.homepage ? <IconButton label='Open website' icon={ExternalLink} onClick={() => void openerService.open(item.homepage!)} /> : null}
		</div>
		<p className='@@orbit-set-row-desc'>{item.description}</p>
		{isAskingValues ? <RequiredValuesForm item={item} onInstall={values => void install(values)} onCancel={() => setIsAskingValues(false)} /> : <div className='@@orbit-set-form-footer'>
			{server?.status === 'needs-auth' ? <Button busy={busy} onClick={() => void run(`Could not sign in to ${item.name}`, async () => {
				const result = await mcpService.authenticateMCPServer(item.name)
				if (!result.ok) throw new Error(result.error ?? 'The sign-in was not completed.')
			})}>Sign in to finish</Button>
				: isInstalled ? <Status tone='ok'>Added</Status>
					: <Button icon={Plus} busy={busy} onClick={() => item.requiredEnv?.length ? setIsAskingValues(true) : void install()}>Add</Button>}
		</div>}
	</div>
}

export const Marketplace = ({ scope }: { scope: OrbitCustomizeScope }) => {
	const catalog = useAccessor().get('IMarketplaceCatalogService')
	const installedSkills = useInstalledSkillNames()
	const [filter, setFilter] = useState<MarketplaceFilter>('all')
	const [query, setQuery] = useState('')
	const [groups, setGroups] = useState<{ title: string; items: MarketplaceItem[] }[] | { error: string }>()
	const [attempt, setAttempt] = useState(0)

	const load = useCallback(async () => {
		const search = query.trim()
		if (search) return [{ title: '', items: await catalog.search(search, filter) }]
		return (await catalog.getCategories()).map(({ title, items }) => ({ title, items: items.filter(i => filter === 'all' || i.kind === filter) }))
	}, [catalog, query, filter])
	useEffect(() => {
		let isCurrent = true
		const timer = setTimeout(() => {
			load().then(next => { if (isCurrent) setGroups(next.filter(g => g.items.length)) }, error => { if (isCurrent) setGroups({ error: errorMessage(error) }) })
		}, query ? 150 : 0)
		return () => { isCurrent = false; clearTimeout(timer) }
	}, [load, query, attempt])

	return <>
		<div className='@@orbit-set-toolbar'>
			<Segmented label='Kind' value={filter} onChange={setFilter} options={[{ value: 'all', label: 'All' }, { value: 'mcp', label: 'MCP servers' }, { value: 'skill', label: 'Skills' }]} />
			<SearchField value={query} onChange={setQuery} placeholder='Search the marketplace' />
		</div>
		{!groups ? <Status tone='busy'>Loading</Status>
			: 'error' in groups ? <Callout tone='error' actions={<Button onClick={() => setAttempt(n => n + 1)}>Try again</Button>}>Could not load the marketplace: {groups.error}</Callout>
				: groups.length === 0 ? <EmptyState title='Nothing found'><Button onClick={() => { setQuery(''); setFilter('all') }}>Show everything</Button></EmptyState>
					: groups.map(({ title, items }) => <Section key={title} title={title || undefined} plain>
						<div className='@@orbit-set-item-grid'>{items.map(item => <ItemCard key={item.id} item={item} scope={scope} installedSkills={installedSkills} />)}</div>
					</Section>)}
	</>
}
