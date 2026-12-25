/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import React from 'react';
import { ModelDropdown } from '../orbit-settings-tsx/ModelDropdown.js';
import { useIsDark } from '../util/services.js';
import { PlanBuildButton } from './PlanBuildButton.js';
import '../styles.css';

/** Sits in the title row of the plan editor: the model that will build the plan, and Build. */
export const PlanEditorTitleActions = ({ threadId, onBuild }: { threadId: string | undefined; onBuild: () => void }) => {
	const isDark = useIsDark();
	return (
		<div className={`@@void-scope ${isDark ? 'dark' : ''}`}>
			<div className='@@plan-editor-breadcrumb-actions-inner'>
				<ModelDropdown featureName='Chat' className='@@plan-editor-model-dropdown min-w-[64px] max-w-[min(140px,22vw)] text-sm leading-5 px-1 shrink-0' />
				<PlanBuildButton threadId={threadId} onBuild={onBuild} />
			</div>
		</div>
	);
};
