/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import { isABuiltinToolName } from './prompt/prompts.js';
import { ChatMode, localProviderNames, ProviderName, providerNames } from './orbitSettingsTypes.js';

/**
 * The only place that decides what a metrics event may contain. Callers pass whatever is handy, which has included
 * plan names, sub-agent prompts, MCP server names, private endpoint URLs and raw error text, so the rule is an
 * allowlist: numbers, booleans, and the few strings below that come from a fixed set.
 */

export type MetricsProperties = Record<string, string | number | boolean>;

const CHAT_MODES: readonly ChatMode[] = ['normal', 'plan', 'agent'];
const FIXED_VALUES: Record<string, readonly string[]> = {
	providerName: providerNames,
	chatMode: CHAT_MODES,
	direction: ['next', 'previous'],
	type: ['Start New Chat', 'History'],
	action: ['Refresh Models', 'Autorefresh Toggle'],
};

/** Providers whose model names people make up themselves. */
const PRIVATE_MODEL_PROVIDERS = new Set<string>([...localProviderNames, 'openAICompatible', 'liteLLM', 'microsoftAzure', 'awsBedrock'] satisfies ProviderName[]);

export const sanitizeMetricsProperties = (params: Readonly<Record<string, unknown>> | undefined): MetricsProperties => {
	const safe: MetricsProperties = {};
	for (const [key, value] of Object.entries(params ?? {})) {
		if ((typeof value === 'number' && Number.isFinite(value)) || typeof value === 'boolean') {
			safe[key] = value;
		} else if (typeof value === 'string') {
			if (FIXED_VALUES[key]?.includes(value)) {
				safe[key] = value;
			} else if (key === 'modelName' && typeof params?.providerName === 'string' && FIXED_VALUES.providerName.includes(params.providerName) && !PRIVATE_MODEL_PROVIDERS.has(params.providerName)) {
				safe[key] = value;
			} else if (key === 'toolCallName') {
				safe[key] = isABuiltinToolName(value) ? value : 'mcp';
			} else if (key === 'error') {
				// The text can quote a prompt, a path or a key. The HTTP status is what is worth counting.
				const status = /\b[45]\d\d\b/.exec(value);
				safe.errorStatus = status ? Number(status[0]) : 0;
			} else if (key === 'version' && /^\d+\.\d+\.\d+$/.test(value)) {
				safe[key] = value;
			}
		}
	}
	return safe;
};

/** Event names are constants except for sub-agents, whose name can be one the user chose. */
export const sanitizeMetricsEvent = (event: string): string => event.replace(/^SubAgent:.*?( - |$)/, 'SubAgent$1').slice(0, 100);
