/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import React, { useState } from 'react'
import { useAccessor, useSettingsState } from '../util/services.js'
import { displayInfoOfProviderName, localProviderNames, ProviderName, providerNames } from '../../../../common/orbitSettingsTypes.js'
import { isSignInProvider, ProviderForm, ProviderStatus, SecretStorageCallout } from './providerParts.js'
import { ExpandableRow, Page, Section, SwitchRow } from './settingsUi.js'

const customEndpoints: readonly ProviderName[] = ['openAICompatible', 'liteLLM', 'googleVertex', 'microsoftAzure', 'awsBedrock']
const isLocal = (name: ProviderName) => (localProviderNames as readonly string[]).includes(name)

export const providerSections: readonly { title: string; description: string; providers: ProviderName[] }[] = [
	{ title: 'Subscriptions', description: 'Sign in with a plan you already pay for.', providers: providerNames.filter(isSignInProvider) },
	{ title: 'API keys', description: 'Pay the provider for what you use.', providers: providerNames.filter(n => !isSignInProvider(n) && !isLocal(n) && !customEndpoints.includes(n)) },
	{ title: 'Local models', description: 'Run on this computer. Orbit finds them while their server is running.', providers: providerNames.filter(isLocal) },
	{ title: 'Your own endpoint', description: 'Gateways, cloud platforms and self-hosted servers.', providers: providerNames.filter(n => customEndpoints.includes(n)) },
]

const subtitles: Partial<Record<ProviderName, string>> = {
	openAICodex: 'OpenAI models',
	xAISuperGrok: 'Grok models, also with X Premium',
	clinePass: 'Open-weight models for $9.99 a month',
	openRouter: 'Models of many providers with one key',
	openAICompatible: 'llama.cpp, Together, Fireworks and others',
}

const ProviderRow = ({ providerName }: { providerName: ProviderName }) => {
	const [isOpen, setIsOpen] = useState(false)
	return <ExpandableRow
		title={displayInfoOfProviderName(providerName).title}
		description={subtitles[providerName]}
		keywords='provider api key connect'
		status={<ProviderStatus providerName={providerName} />}
		isOpen={isOpen}
		onToggle={() => setIsOpen(v => !v)}
	>
		<ProviderForm providerName={providerName} />
	</ExpandableRow>
}

export const ProvidersPage = () => {
	const settingsService = useAccessor().get('IVoidSettingsService')
	const { globalSettings } = useSettingsState()
	return (
		<Page title='Providers' description='Where your models come from. Keys stay on this computer and are only sent to their provider.'>
			<SecretStorageCallout />
			{providerSections.map(({ title, description, providers }) => (
				<Section key={title} title={title} description={description}>
					{providers.map(name => <ProviderRow key={name} providerName={name} />)}
					{title === 'Local models' ? <SwitchRow title='Look for local models' description='Check Ollama, vLLM and LM Studio every few seconds.' keywords='auto detect refresh'
						value={globalSettings.autoRefreshModels} onChange={v => void settingsService.setGlobalSetting('autoRefreshModels', v)} /> : null}
				</Section>
			))}
		</Page>
	)
}
