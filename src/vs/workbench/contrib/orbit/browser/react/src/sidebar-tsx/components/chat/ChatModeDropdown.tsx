/*---------------------------------------------------------------------------------------------
 *  Copyright 2025 Glass Devtools, Inc. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------------*/

import React, { useCallback } from 'react';
import { ChatMode, chatModes, displayInfoOfChatMode } from '../../../../../../common/orbitSettingsTypes.js';
import { useAccessor, useSettingsState } from '../../../util/services.js';
import { VoidCustomDropdownBox } from '../../../util/inputs.js';
import { iconOfChatMode } from '../../../util/slashMenu/providers/modesProvider.js';

export const ChatModeDropdown = ({ className }: { className: string }) => {
	const accessor = useAccessor()

	const voidSettingsService = accessor.get('IVoidSettingsService')
	const settingsState = useSettingsState()

	const onChangeOption = useCallback((newVal: ChatMode) => {
		voidSettingsService.setGlobalSetting('chatMode', newVal)
	}, [voidSettingsService])

	return (
		<VoidCustomDropdownBox
			className={`${className} hover:text-void-fg-2 transition-colors`}
			options={chatModes}
			selectedOption={settingsState.globalSettings.chatMode}
			onChangeOption={onChangeOption}

			// MUST return string (not JSX)
			getOptionDisplayName={(val) => displayInfoOfChatMode[val].name}

			// MUST return string (not JSX)
			getOptionDropdownName={(val) => displayInfoOfChatMode[val].name}

			// description also remains a string
			getOptionDropdownDetail={(val) => displayInfoOfChatMode[val].detail}

			getOptionsEqual={(a, b) => a === b}
			getOptionIcon={(val) => iconOfChatMode[val]}
			showCheckmarkOnSelected
			matchInputWidth={false}
			offsetPx={-3}
			opacity={60}
		/>
	)
}
