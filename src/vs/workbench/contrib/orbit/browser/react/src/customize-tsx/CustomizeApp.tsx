/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import React, { useEffect, useState } from 'react'
import '../styles.css'
import { ArrowLeft } from 'lucide-react'
import { useAccessor, useIsDark } from '../util/services.js'
import ErrorBoundary from '../sidebar-tsx/ErrorBoundary.js'
import { consumePendingOrbitCustomize, onDidRequestOrbitCustomize, type OrbitCustomizeScope, type OrbitCustomizeTab, type OrbitCustomizeView } from '../../../orbitCustomizeNavigation.js'
import { Button, Page, SearchField, Segmented, SettingsSearch } from '../orbit-settings-tsx/settingsUi.js'
import { McpList, ProjectRules, SkillList, SubagentList, UserRules } from './customizeLists.js'
import { Marketplace } from './Marketplace.js'

const tabs: readonly { value: OrbitCustomizeTab; label: string; search?: string }[] = [
	{ value: 'mcp', label: 'MCP servers', search: 'Filter servers' },
	{ value: 'skills', label: 'Skills', search: 'Filter skills' },
	{ value: 'agents', label: 'Subagents', search: 'Filter subagents' },
	{ value: 'rules', label: 'Rules' },
]

const Customize = () => {
	const [folder] = useAccessor().get('IWorkspaceContextService').getWorkspace().folders
	const [pending] = useState(consumePendingOrbitCustomize)
	const [tab, setTab] = useState<OrbitCustomizeTab>(pending?.tab ?? 'mcp')
	const [scope, setScope] = useState<OrbitCustomizeScope>(folder ? pending?.scope ?? 'user' : 'user')
	const [view, setView] = useState<OrbitCustomizeView>(pending?.view ?? 'manage')
	const [query, setQuery] = useState('')

	useEffect(() => {
		const listener = onDidRequestOrbitCustomize(() => {
			const request = consumePendingOrbitCustomize()
			if (request?.tab) setTab(request.tab)
			if (request?.scope && folder) setScope(request.scope)
			if (request?.view) setView(request.view)
			setQuery('')
		})
		return () => listener.dispose()
	}, [folder])

	const scopeSwitch = <Segmented label='Applies to' value={scope} onChange={setScope} options={[
		{ value: 'user', label: 'All projects' },
		{ value: 'workspace', label: folder?.name ?? 'This project', disabled: !folder, tooltip: folder ? undefined : 'Open a folder first' },
	]} />

	if (view === 'marketplace') {
		return <Page title='Marketplace' description='MCP servers and skills to add with one click.' actions={<>{scopeSwitch}<Button icon={ArrowLeft} onClick={() => setView('manage')}>Back</Button></>}>
			<Marketplace scope={scope} />
		</Page>
	}
	const browse = () => setView('marketplace')
	const search = tabs.find(t => t.value === tab)?.search
	return (
		<Page title='Customize' description='What the agent knows and can use.' actions={scopeSwitch}>
			<div className='@@orbit-set-toolbar'>
				<Segmented label='Show' value={tab} options={tabs} onChange={t => { setTab(t); setQuery('') }} />
				{search ? <SearchField value={query} onChange={setQuery} placeholder={search} /> : null}
			</div>
			<SettingsSearch query={query}>
				{tab === 'mcp' ? <McpList scope={scope} onBrowse={browse} />
					: tab === 'skills' ? <SkillList scope={scope} onBrowse={browse} />
						: tab === 'agents' ? <SubagentList scope={scope} />
							: scope === 'user' ? <UserRules /> : <ProjectRules />}
			</SettingsSearch>
			{query.trim() ? <div className='@@orbit-set-empty @@orbit-set-no-results'><div className='@@orbit-set-row-title'>Nothing matches “{query.trim()}”</div></div> : null}
		</Page>
	)
}

export const CustomizeApp = () => (
	<div className={`@@void-scope ${useIsDark() ? 'dark' : ''}`} style={{ height: '100%', width: '100%' }}>
		<div className='@@orbit-set-shell'>
			<main className='@@orbit-set-main'>
				<div className='@@orbit-set-content'><ErrorBoundary><Customize /></ErrorBoundary></div>
			</main>
		</div>
	</div>
)
