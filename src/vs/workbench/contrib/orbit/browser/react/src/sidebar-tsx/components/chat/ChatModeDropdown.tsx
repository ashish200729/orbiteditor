/*---------------------------------------------------------------------------------------------
 *  Copyright 2025 Glass Devtools, Inc. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------------*/

import React from 'react';
import { ChatMode } from '../../../../../../common/orbitSettingsTypes.js';
import { useAccessor, useSettingsState } from '../../../util/services.js';
import { VoidCustomDropdownBox } from '../../../util/inputs.js';
import { detailOfChatMode, iconOfChatMode, nameOfChatMode } from '../../../util/slashMenu/providers/modesProvider.js';

const modes: ChatMode[] = ['agent', 'plan', 'normal']

/** The mode after `mode`, for Shift+Tab. */
export const nextChatMode = (mode: ChatMode): ChatMode => modes[(modes.indexOf(mode) + 1) % modes.length]

export const ChatModeDropdown = () => {
	const voidSettingsService = useAccessor().get('IVoidSettingsService')
	const { chatMode } = useSettingsState().globalSettings

	return (
		<VoidCustomDropdownBox
			className='@@orbit-mode-pill'
			options={modes}
			selectedOption={chatMode}
			onChangeOption={mode => { void voidSettingsService.setGlobalSetting('chatMode', mode) }}
			getOptionDisplayName={mode => nameOfChatMode[mode]}
			getOptionDropdownName={mode => nameOfChatMode[mode]}
			getOptionDropdownDetail={mode => detailOfChatMode[mode]}
			getOptionsEqual={(a, b) => a === b}
			getOptionIcon={mode => iconOfChatMode[mode]}
			showCheckmarkOnSelected
			highlightSelectedBg={false}
			opacity={100}
			ariaLabel='Mode'
			hint='Shift+Tab switches modes'
		/>
	)
}
