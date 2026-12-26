/*---------------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------------*/

import React from 'react';
import { X } from 'lucide-react';
import { MCPServer, removeMCPToolNamePrefix } from '../../../../common/mcpServiceTypes.js';
import { webSearchProviders, WebSearchProvider } from '../../../../common/webTools.js';
import { VoidCustomDropdownBox, VoidSimpleInputBox } from '../util/inputs.js';
import { useAccessor, useMCPServiceState, useSettingsState } from '../util/services.js';

const PROVIDER_LABELS: Record<WebSearchProvider, string> = { brave: 'Brave Search', tavily: 'Tavily', exa: 'Exa' };

/** Key for the WebSearch tool, and the sites WebFetch may read without asking. */
export const WebToolsSettings = () => {
	const settingsService = useAccessor().get('IVoidSettingsService');
	const { webSearchProvider, webSearchApiKey, webFetchAllowedHosts } = useSettingsState().globalSettings;
	const hosts = webFetchAllowedHosts ?? [];
	return (
		<div className='flex flex-col gap-2 px-4 py-3'>
			<div className='text-void-fg-1'>Web search</div>
			<div className='text-sm text-void-fg-3'>The agent can search the web once you add a key. Queries go to the provider you choose.</div>
			<div className='flex items-center gap-2 flex-wrap'>
				<VoidCustomDropdownBox
					options={[...webSearchProviders]}
					selectedOption={webSearchProvider}
					onChangeOption={provider => settingsService.setGlobalSetting('webSearchProvider', provider)}
					getOptionDisplayName={provider => PROVIDER_LABELS[provider]}
					getOptionDropdownName={provider => PROVIDER_LABELS[provider]}
					getOptionsEqual={(a, b) => a === b}
					className='text-sm text-void-fg-2 bg-void-bg-1 border border-void-border-1 rounded px-2 py-1'
				/>
				<div className='flex-1 min-w-40'>
					<VoidSimpleInputBox value={webSearchApiKey} onChangeValue={value => settingsService.setGlobalSetting('webSearchApiKey', value)} placeholder={`${PROVIDER_LABELS[webSearchProvider]} API key`} aria-label='Web search API key' passwordBlur compact />
				</div>
			</div>
			{hosts.length > 0 && <>
				<div className='text-sm text-void-fg-3 mt-1'>The agent may read these sites without asking:</div>
				<div className='flex flex-wrap gap-1'>
					{hosts.map(host => (
						<span key={host} className='inline-flex items-center gap-1 pl-2 pr-1 text-sm text-void-fg-2 border border-void-border-1 rounded'>
							{host}
							<button type='button' className='inline-flex items-center justify-center w-5 h-5 rounded hover:bg-void-bg-2' aria-label={`Ask again before reading ${host}`} data-tooltip-id='void-tooltip' data-tooltip-content='Ask again' onClick={() => settingsService.setGlobalSetting('webFetchAllowedHosts', hosts.filter(other => other !== host))}>
								<X size={12} />
							</button>
						</span>
					))}
				</div>
			</>}
		</div>
	);
};

/** One toggle per tool of a server. A tool that is off is not offered to the agent. */
export const McpToolToggles = ({ name, server }: { name: string, server: MCPServer }) => {
	const mcpService = useAccessor().get('IMCPService');
	const disabled = useMCPServiceState().disabledToolsOfName[name] ?? [];
	const tools = server.tools ?? [];
	if (tools.length === 0) {
		return <span className='text-sm text-void-fg-3'>No tools available</span>;
	}
	return (
		<div className='flex flex-wrap gap-1 max-h-40 overflow-y-auto' role='group' aria-label={`Tools of ${name}`}>
			{tools.map(tool => {
				const label = removeMCPToolNamePrefix(tool.name);
				const isOn = !disabled.includes(label);
				return (
					<button
						key={tool.name}
						type='button'
						aria-pressed={isOn}
						onClick={() => mcpService.setToolEnabled(name, tool.name, !isOn)}
						className={`max-w-full truncate px-2 py-0.5 text-sm rounded border border-void-border-1 ${isOn ? 'text-void-fg-2 bg-void-bg-2' : 'text-void-fg-4 line-through'}`}
						data-tooltip-id='void-tooltip'
						data-tooltip-content={`${isOn ? 'Click to turn off.' : 'Off. Click to turn on.'}${tool.description ? ` ${tool.description.slice(0, 300)}` : ''}`}
						data-tooltip-class-name='void-max-w-[300px]'
					>
						{label}
					</button>
				);
			})}
		</div>
	);
};
