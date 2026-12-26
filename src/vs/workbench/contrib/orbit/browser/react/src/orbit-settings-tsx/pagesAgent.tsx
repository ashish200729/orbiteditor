/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import React from 'react'
import { useAccessor, useSettingsState } from '../util/services.js'
import type { GlobalSettings } from '../../../../common/orbitSettingsTypes.js'
import { ToolApprovalType, toolApprovalTypes } from '../../../../common/toolsServiceTypes.js'
import { WebToolsSettings } from './ToolSettings.js'
import { FeatureModel } from './pageModels.js'
import { Page, Row, Section, Select, SwitchRow, TextField } from './settingsUi.js'

type BooleanSetting = { [K in keyof GlobalSettings]: GlobalSettings[K] extends boolean ? K : never }[keyof GlobalSettings]

/** A switch bound to a boolean setting. */
export const SettingSwitch = ({ name, ...row }: { name: BooleanSetting; title: string } & Pick<React.ComponentProps<typeof SwitchRow>, 'description' | 'keywords' | 'badge' | 'children'>) => {
	const settingsService = useAccessor().get('IVoidSettingsService')
	const { globalSettings } = useSettingsState()
	return <SwitchRow {...row} value={globalSettings[name]} onChange={v => void settingsService.setGlobalSetting(name, v)} />
}

const approvals: Record<ToolApprovalType, { title: string; description: string }> = {
	'edits': { title: 'Edit files without asking', description: 'You can still review and undo every change.' },
	'terminal': { title: 'Run terminal commands without asking', description: 'Commands run with your permissions. Turn this on only for projects you trust.' },
	'web': { title: 'Read web pages and search without asking', description: 'Pages can carry text written to mislead the agent.' },
	'MCP tools': { title: 'Use MCP tools without asking', description: 'Includes tools that write to other services.' },
}

export const AgentPage = () => {
	const settingsService = useAccessor().get('IVoidSettingsService')
	const { autoApprove } = useSettingsState().globalSettings
	return (
		<Page title='Agent' description='What the agent may do on its own, and how it tells you about it.'>
			<Section title='Auto-run' description='The agent asks before each of these unless it is on.'>
				{[...toolApprovalTypes].map(type => <SwitchRow key={type} {...approvals[type]} keywords='approval permission auto approve yolo'
					value={!!autoApprove[type]} onChange={v => void settingsService.setGlobalSetting('autoApprove', { ...autoApprove, [type]: v })} />)}
			</Section>
			<Section title='Changes'>
				<SettingSwitch name='autoAcceptLLMChanges' title='Accept changes automatically' description='Edits are kept without the accept and reject buttons. Checkpoints still let you go back.' keywords='review diff' />
				<SettingSwitch name='includeToolLintErrors' title='Fix lint errors' description='The agent sees the errors its edits cause and corrects them.' keywords='diagnostics problems' />
			</Section>
			<Section title='When the agent finishes'>
				<SettingSwitch name='enableAgentCompletionSound' title='Play a sound' keywords='notification completion done' />
				<SettingSwitch name='enableAgentCompletionNotification' title='Show a system notification' description='When Orbit is in the background.' keywords='completion done' />
			</Section>
		</Page>
	)
}

export const TabPage = () => {
	const settingsService = useAccessor().get('IVoidSettingsService')
	const { enableAutocomplete, enableFastApply } = useSettingsState().globalSettings
	return (
		<Page title='Tab and inline edit'>
			<Section title='Tab'>
				<SettingSwitch name='enableAutocomplete' title='Suggest code while you type' description='Press Tab to accept. Needs a fill-in-the-middle model, for example qwen2.5-coder in Ollama.' keywords='autocomplete completion fim'>
					{enableAutocomplete ? <div className='@@orbit-set-row-extra'><span>Model for suggestions</span><FeatureModel featureName='Autocomplete' /></div> : null}
				</SettingSwitch>
			</Section>
			<Section title='Inline edit'>
				<SettingSwitch name='showInlineSuggestions' title='Show actions on selected code' description='Small buttons to edit the selection or add it to the chat.' keywords='selection helper hint' />
				<Row title='How changes are applied' description='Replacing parts is faster. Rewriting is safer with small models.' keywords='fast apply slow search replace' control={
					<Select label='How changes are applied' value={enableFastApply ? 'fast' : 'slow'} options={[{ value: 'fast', label: 'Replace changed parts' }, { value: 'slow', label: 'Rewrite the file' }]}
						onChange={v => void settingsService.setGlobalSetting('enableFastApply', v === 'fast')} />} />
			</Section>
		</Page>
	)
}

export const ToolsSection = () => {
	const settingsService = useAccessor().get('IVoidSettingsService')
	const { mcpToolTimeoutMs } = useSettingsState().globalSettings
	return <Section title='Tools'>
		<SettingSwitch name='browserAutomationEnabled' title='Browser' description='The agent can open pages, click, type and read them in the built-in browser.' keywords='automation web' />
		<Row title='Time limit for MCP tools' description='Seconds before a tool call that does not answer is stopped.' keywords='timeout' control={
			<div className='@@orbit-set-narrow-field'><TextField hideLabel label='Time limit in seconds' inputMode='numeric' value={String(Math.round(mcpToolTimeoutMs / 1000))} onSave={text => {
				const seconds = Number(text)
				if (Number.isFinite(seconds) && seconds >= 1) void settingsService.setGlobalSetting('mcpToolTimeoutMs', Math.min(3600, Math.round(seconds)) * 1000)
			}} /></div>} />
		<WebToolsSettings />
	</Section>
}
