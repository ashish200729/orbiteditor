/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import React from 'react';
import { TextShimmer } from '../../../util/TextShimmer.js';

/** One line that says what the agent is doing while there is nothing else to show. */
export const AgentStatusLine = ({ label }: { label: string }) => (
	<div className='@@ot-row' role='status' aria-live='polite'>
		<span className='truncate min-w-0'><TextShimmer duration={2} spread={2}>{label}</TextShimmer></span>
	</div>
);
