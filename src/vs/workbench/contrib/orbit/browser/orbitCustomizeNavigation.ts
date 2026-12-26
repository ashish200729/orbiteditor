/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import { Emitter } from '../../../../base/common/event.js';

export type OrbitCustomizeTab = 'mcp' | 'skills' | 'agents' | 'rules'
export type OrbitCustomizeScope = 'user' | 'workspace'
export type OrbitCustomizeView = 'manage' | 'marketplace'

export type PendingOrbitCustomizeState = {
	tab?: OrbitCustomizeTab
	scope?: OrbitCustomizeScope
	view?: OrbitCustomizeView
}

const onDidRequest = new Emitter<void>()
/** Fires when there is a pending state for a Customize page that is already open. */
export const onDidRequestOrbitCustomize = onDidRequest.event

let pendingCustomizeState: PendingOrbitCustomizeState | null = null

export const setPendingOrbitCustomize = (state: PendingOrbitCustomizeState) => {
	// merge so callers can set individual fields without clobbering others
	pendingCustomizeState = { ...(pendingCustomizeState ?? {}), ...state }
	onDidRequest.fire()
}

export const consumePendingOrbitCustomize = (): PendingOrbitCustomizeState | null => {
	const state = pendingCustomizeState
	pendingCustomizeState = null
	return state
}
