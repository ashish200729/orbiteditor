/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import React, { useCallback, useEffect, useRef, useState } from 'react'
import '../styles.css'
import { BookOpen, Bot, Boxes, Cloud, Database, Info, Puzzle, ScrollText, Server, Settings2, TextCursorInput, type LucideIcon } from 'lucide-react'
import ErrorBoundary from '../sidebar-tsx/ErrorBoundary.js'
import { useAccessor, useIsDark } from '../util/services.js'
import { getOrbitSettingsTab, onDidRequestOrbitSettingsTab, OrbitSettingsTab, setOrbitSettingsTab } from '../../../orbitSettingsNavigation.js'
import { setPendingOrbitCustomize, OrbitCustomizeTab } from '../../../orbitCustomizeNavigation.js'
import { McpList, ProjectRules, SkillList, SubagentList, UserRules } from '../customize-tsx/customizeLists.js'
import { AboutPage, GeneralPage } from './pagesGeneral.js'
import { AgentPage, SettingSwitch, TabPage, ToolsSection } from './pagesAgent.js'
import { IndexingPage } from './pageIndexing.js'
import { ModelsPage } from './pageModels.js'
import { ProvidersPage } from './pageProviders.js'
import { RunnersSection } from './RunnersSection.js'
import { Button, Page, SearchField, Section, SettingsSearch } from './settingsUi.js'

const tabs: readonly { tab: OrbitSettingsTab; label: string; icon: LucideIcon }[] = [
	{ tab: 'general', label: 'General', icon: Settings2 },
	{ tab: 'models', label: 'Models', icon: Boxes },
	{ tab: 'providers', label: 'Providers', icon: Cloud },
	{ tab: 'agent', label: 'Agent', icon: Bot },
	{ tab: 'tab', label: 'Tab and inline edit', icon: TextCursorInput },
	{ tab: 'rules', label: 'Rules', icon: ScrollText },
	{ tab: 'skills', label: 'Skills and subagents', icon: BookOpen },
	{ tab: 'mcp', label: 'MCP and tools', icon: Puzzle },
	{ tab: 'indexing', label: 'Indexing', icon: Database },
	{ tab: 'runners', label: 'Runners', icon: Server },
	{ tab: 'about', label: 'About', icon: Info },
]

const PageOf = ({ tab, goTo }: { tab: OrbitSettingsTab; goTo: (tab: OrbitSettingsTab) => void }) => {
	const commandService = useAccessor().get('ICommandService')
	const customize = (target: OrbitCustomizeTab, view: 'manage' | 'marketplace', scope: 'user' | 'workspace' = 'user') => {
		setPendingOrbitCustomize({ tab: target, view, scope })
		void commandService.executeCommand('workbench.action.openVoidCustomize')
	}
	switch (tab) {
		case 'general': return <GeneralPage />
		case 'models': return <ModelsPage onOpenProviders={() => goTo('providers')} />
		case 'providers': return <ProvidersPage />
		case 'agent': return <AgentPage />
		case 'tab': return <TabPage />
		case 'rules': return <Page title='Rules' description='Instructions the agent follows in every request.'>
			<Section title='Your rules' description='For all your projects.' plain><UserRules /></Section>
			<Section title='Project rules' description='Saved as .orbitrules in the project, so your team shares them.' plain><ProjectRules /></Section>
			<Section title='Advanced'>
				<SettingSwitch name='disableSystemMessage' title='Send only my rules' description="Leaves out Orbit's own instructions. The agent works noticeably worse without them." keywords='disable system message prompt' />
			</Section>
		</Page>
		case 'skills': return <Page title='Skills and subagents' actions={<Button onClick={() => customize('skills', 'manage', 'workspace')}>Manage for this project</Button>}>
			<Section title='Skills' description='Instructions the agent reads when a task calls for them.' plain><SkillList scope='all' onBrowse={() => customize('skills', 'marketplace')} /></Section>
			<Section title='Subagents' description='Specialists that the agent hands focused tasks to.' plain><SubagentList scope='all' /></Section>
		</Page>
		case 'mcp': return <Page title='MCP and tools' actions={<Button onClick={() => customize('mcp', 'manage', 'workspace')}>Manage for this project</Button>}>
			<Section title='MCP servers' description='Tools from other services.' plain><McpList scope='all' onBrowse={() => customize('mcp', 'marketplace')} /></Section>
			<ToolsSection />
		</Page>
		case 'indexing': return <IndexingPage />
		case 'runners': return <Page title='Runners' description='Let the agent work on another machine that you own.'><RunnersSection /></Page>
		case 'about': return <AboutPage />
	}
}

export const Settings = () => {
	const isDark = useIsDark()
	const [tab, setTab] = useState(getOrbitSettingsTab)
	const [query, setQuery] = useState('')
	const mainRef = useRef<HTMLElement>(null)
	const searchRef = useRef<HTMLInputElement>(null)

	const goTo = useCallback((next: OrbitSettingsTab) => {
		setOrbitSettingsTab(next)
		setTab(next)
		setQuery('')
		mainRef.current?.scrollTo({ top: 0 })
	}, [])
	useEffect(() => {
		const listener = onDidRequestOrbitSettingsTab(goTo)
		return () => listener.dispose()
	}, [goTo])

	const isSearching = !!query.trim()
	const shown = isSearching ? tabs : tabs.filter(t => t.tab === tab)

	return (
		<div className={`@@void-scope ${isDark ? 'dark' : ''}`} style={{ height: '100%', width: '100%' }}
			onKeyDown={e => { if ((e.ctrlKey || e.metaKey) && e.key === 'f') { e.preventDefault(); e.stopPropagation(); searchRef.current?.focus(); searchRef.current?.select() } }}>
			<div className='@@orbit-set-shell'>
				<aside className='@@orbit-set-sidebar'>
					<SearchField inputRef={searchRef} value={query} onChange={setQuery} placeholder='Search settings' />
					<nav aria-label='Settings pages' onKeyDown={e => {
						if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
						const items = [...e.currentTarget.querySelectorAll('button')]
						const next = items[items.findIndex(b => b === e.target) + (e.key === 'ArrowDown' ? 1 : -1)]
						if (next) { e.preventDefault(); next.focus() }
					}}>
						{tabs.map(({ tab: t, label, icon: Icon }) => (
							<button key={t} type='button' aria-label={label} className='@@orbit-set-nav-item' aria-current={!isSearching && t === tab ? 'page' : undefined} onClick={() => goTo(t)}>
								<Icon size={16} strokeWidth={1.75} aria-hidden />
								<span>{label}</span>
							</button>
						))}
					</nav>
				</aside>
				<main ref={mainRef} className='@@orbit-set-main'>
					<div className={`@@orbit-set-content${isSearching ? ' @@orbit-set-content--search' : ''}`}>
						<SettingsSearch query={query}>
							{shown.map(({ tab: t }) => <ErrorBoundary key={t}><PageOf tab={t} goTo={goTo} /></ErrorBoundary>)}
						</SettingsSearch>
						{isSearching ? <div className='@@orbit-set-empty @@orbit-set-no-results'>
							<div className='@@orbit-set-row-title'>Nothing found for “{query.trim()}”</div>
							<div className='@@orbit-set-row-desc'>Fonts, formatting and other editor options are in the editor settings.</div>
							<div className='@@orbit-set-actions'><Button onClick={() => setQuery('')}>Clear search</Button></div>
						</div> : null}
					</div>
				</main>
			</div>
		</div>
	)
}
