/*---------------------------------------------------------------------------------------------
 *  Copyright 2025 Glass Devtools, Inc. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------------*/

import React from 'react';
import { ChatMode, chatModes, displayInfoOfChatMode } from '../../../../../../common/orbitSettingsTypes.js';
import { useAccessor, useSettingsState } from '../../../util/services.js';
import { VoidCustomDropdownBox } from '../../../util/inputs.js';
import { iconOfChatMode } from '../../../util/slashMenu/providers/modesProvider.js';

/** The mode after `mode`, for Shift+Tab. */
export const nextChatMode = (mode: ChatMode): ChatMode => chatModes[(chatModes.indexOf(mode) + 1) % chatModes.length]

export const ChatModeDropdown = () => {
	const voidSettingsService = useAccessor().get('IVoidSettingsService')
	const { chatMode } = useSettingsState().globalSettings

	return (
		<VoidCustomDropdownBox
			className='@@orbit-mode-pill'
			options={chatModes}
			selectedOption={chatMode}
			onChangeOption={mode => { void voidSettingsService.setGlobalSetting('chatMode', mode) }}
			getOptionDisplayName={mode => displayInfoOfChatMode[mode].name}
			getOptionDropdownName={mode => displayInfoOfChatMode[mode].name}
			getOptionDropdownDetail={mode => displayInfoOfChatMode[mode].detail}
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
