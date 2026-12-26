/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

/**
 * Heights of the code area in an edit card. "collapsed" is also the height while the code is written
 * and while it is applied, so the card does not change size at those steps.
 */
export const EDIT_TOOL_HEIGHTS = {
	collapsed: 200,
	expanded: 520,
} as const;
