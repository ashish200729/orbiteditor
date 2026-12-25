/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import React from 'react';
import { Check, Play, RotateCcw } from 'lucide-react';
import { usePlanBuildButtonPhase } from '../util/planBuildButtonState.js';
import { OrbitProgressIndicator } from '../util/OrbitProgressIndicator.js';
import '../styles.css';

export interface PlanBuildButtonProps {
	threadId?: string;
	/** The plan lives only in the chat so far; building saves it first. */
	isDraft?: boolean;
	onBuild: () => void;
	className?: string;
}

/** The Build button of the plan card in chat and of the plan editor. */
export const PlanBuildButton = ({ threadId, isDraft, onBuild, className = '' }: PlanBuildButtonProps) => {
	const phase = usePlanBuildButtonPhase(threadId);
	const { label, title, icon } = {
		idle: { label: 'Build', title: isDraft ? 'Save the plan and hand it to the agent' : 'Hand the plan to the agent', icon: <Play size={12} fill='currentColor' strokeWidth={0} aria-hidden /> },
		building: { label: 'Building', title: 'The agent is working on this plan', icon: <OrbitProgressIndicator size='xs' variant='foreground' label='Building' /> },
		built: { label: 'Built', title: 'The agent finished. Click to build again.', icon: <Check className='@@plan-editor-build-icon' size={14} aria-hidden /> },
		failed: { label: 'Try again', title: 'The build failed. Click to build again.', icon: <RotateCcw className='@@plan-editor-build-icon' size={12} aria-hidden /> },
	}[phase];
	const isNext = phase === 'idle' || phase === 'building';

	return (
		<button
			type='button'
			onClick={onBuild}
			disabled={phase === 'building'}
			className={`@@plan-editor-btn ${isNext ? '@@plan-editor-btn-primary' : '@@plan-editor-btn-quiet'} ${phase === 'building' ? '@@is-building' : ''} ${phase === 'failed' ? '@@is-failed' : ''} ${className}`}
			title={title}
			aria-busy={phase === 'building'}
			aria-label={phase === 'idle' ? 'Build plan' : `${label}. ${title}`}
		>
			{icon}
			<span className='truncate'>{label}</span>
		</button>
	);
};
