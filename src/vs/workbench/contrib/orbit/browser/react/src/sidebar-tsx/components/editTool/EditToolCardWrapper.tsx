/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import React from 'react';

/** The one bordered card of the transcript. Edits, commands, questions, plans and sub-agents all sit in it. */
export const EditToolCardWrapper = ({ children, isAwaitingApproval, className = '' }: { children: React.ReactNode, isRunning?: boolean, isAwaitingApproval?: boolean, className?: string }) => (
	<div className={`@@ot-card ${className}`} data-active={isAwaitingApproval}>
		{children}
	</div>
);
