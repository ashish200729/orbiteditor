/*---------------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------------*/

import { Bug, Infinity as InfinityIcon, ListChecks, MessageCircle } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { chatModes, displayInfoOfChatMode, type ChatMode } from '../../../../../../common/orbitSettingsTypes.js';
import type { SlashCategoryProvider } from '../types.js';

export const iconOfChatMode: Record<ChatMode, LucideIcon> = {
	normal: MessageCircle,
	plan: ListChecks,
	agent: InfinityIcon,
	debug: Bug,
};

/** Modes category: selecting sets the chat mode (shown by the existing toolbar pill). */
export const modesProvider: SlashCategoryProvider = {
	id: 'modes',
	title: 'Modes',
	order: 2,
	getItems: (ctx) =>
		chatModes.map(mode => ({
			id: `modes:${mode}`,
			categoryId: 'modes' as const,
			name: displayInfoOfChatMode[mode].name,
			detail: displayInfoOfChatMode[mode].detail,
			icon: iconOfChatMode[mode],
			isActive: ctx.settingsState.globalSettings.chatMode === mode,
			searchKeys: mode === 'normal' ? ['ask', 'chat', mode] : [mode],
			onSelect: (sctx) => {
				sctx.accessor.get('IVoidSettingsService').setGlobalSetting('chatMode', mode);
			},
		})),
};
