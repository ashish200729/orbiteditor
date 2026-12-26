/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import { Emitter } from '../../../../base/common/event.js';

export const orbitSettingsTabs = ['general', 'models', 'providers', 'agent', 'tab', 'rules', 'skills', 'mcp', 'indexing', 'runners', 'about'] as const
export type OrbitSettingsTab = typeof orbitSettingsTabs[number]

const onDidRequestTab = new Emitter<OrbitSettingsTab>()
/** Fires when an already open Settings page should switch. */
export const onDidRequestOrbitSettingsTab = onDidRequestTab.event

// Settings reopens on the page that was last shown.
let currentTab: OrbitSettingsTab = 'general'

export const getOrbitSettingsTab = () => currentTab
export const setOrbitSettingsTab = (tab: OrbitSettingsTab) => { currentTab = tab }

/** Show `tab` the next time Settings opens, or now if it is open. Usually called through the open-settings command with the tab as argument. */
export const requestOrbitSettingsTab = (tab: OrbitSettingsTab) => {
	currentTab = tab
	onDidRequestTab.fire(tab)
}
