/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import React from 'react';

export const EditToolCardHeaderShell = ({ children, rightSlot }: { children: React.ReactNode; rightSlot?: React.ReactNode }) => (
	<div className='@@ot-card-header'>
		{children}
		{rightSlot && <div className='@@ot-card-actions'>{rightSlot}</div>}
	</div>
);
