/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import { VoidCheckUpdateRespose } from './orbitUpdateServiceTypes.js';

/** When to look for updates without being asked, from the `update.mode` setting. */
export const automaticUpdateChecks = (updateMode: string | undefined): { onStart: boolean; periodically: boolean } => {
	switch (updateMode) {
		case 'none':
		case 'manual': return { onStart: false, periodically: false };
		case 'start': return { onStart: true, periodically: false };
		default: return { onStart: true, periodically: true };
	}
};

/** An automatic check speaks up once per version, so "Later" lasts until the next start. */
export const shouldOfferUpdate = (result: VoidCheckUpdateRespose, alreadyOfferedVersion: string | undefined): boolean =>
	!!result?.message && result.action === 'install' && result.version !== alreadyOfferedVersion;
