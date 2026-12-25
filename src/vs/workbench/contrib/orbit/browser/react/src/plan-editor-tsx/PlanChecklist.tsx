/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import React, { useMemo, useRef, useState } from 'react';
import { CircleDashed, Plus } from 'lucide-react';
import { addChecklistItem, readChecklist, toggleChecklistItem } from '../../../../common/planChecklist.js';
import { TodoStatusIcon } from '../sidebar-tsx/components/toolResults/todo/TodoStatusIcon.js';

const STATUS_LABEL = { pending: 'Not started', in_progress: 'In progress', completed: 'Done', cancelled: 'Cancelled' } as const;

export const PlanChecklist = ({ content, isReadonly, onContentChange }: {
	content: string;
	isReadonly: boolean;
	onContentChange: (content: string) => void;
}) => {
	const steps = useMemo(() => readChecklist(content), [content]);
	const [newStep, setNewStep] = useState<string | null>(null);
	const addButtonRef = useRef<HTMLButtonElement>(null);
	const doneCount = steps.filter(s => s.status === 'completed').length;

	/** Adds the typed step and keeps the row open for the next one. */
	const addStep = (keepOpen: boolean) => {
		if (newStep?.trim()) {
			onContentChange(addChecklistItem(content, newStep));
		}
		setNewStep(keepOpen && newStep?.trim() ? '' : null);
	};

	return (
		<section aria-labelledby='plan-steps-heading' style={{ marginTop: 20 }}>
			<h2 id='plan-steps-heading'>
				Steps
				{steps.length > 0 && <span className='ml-2 text-xs tabular-nums' style={{ color: 'var(--vscode-descriptionForeground)', fontWeight: 400 }}>
					{doneCount} of {steps.length} done
				</span>}
			</h2>

			{steps.length === 0 && newStep === null && <p style={{ color: 'var(--vscode-descriptionForeground)' }}>
				This plan has no steps yet. The agent needs at least one to build it.
			</p>}

			{/* Line the icons up with the text above. */}
			<div style={{ marginInline: -8 }}>
				{steps.map(step => {
					const row = <>
						<span className='flex items-center flex-shrink-0' style={{ height: 20 }}><TodoStatusIcon status={step.status} /></span>
						<span className='min-w-0 break-words'>{step.content}</span>
					</>;
					return isReadonly
						? <div key={step.id} className={`@@plan-step ${step.status === 'completed' ? '@@is-done' : step.status === 'cancelled' ? '@@is-cancelled' : ''}`}>{row}</div>
						: <button
							key={step.id}
							type='button'
							role='checkbox'
							aria-checked={step.status === 'completed' ? true : step.status === 'in_progress' ? 'mixed' : false}
							title={`${STATUS_LABEL[step.status]}. Click to mark as ${step.status === 'completed' ? 'not started' : 'done'}.`}
							className={`@@plan-step ${step.status === 'completed' ? '@@is-done' : step.status === 'cancelled' ? '@@is-cancelled' : ''}`}
							onClick={() => onContentChange(toggleChecklistItem(content, step.id))}
						>{row}</button>;
				})}

				{newStep !== null && <div className='@@plan-step'>
					<span className='flex items-center flex-shrink-0' style={{ height: 20 }}>
						<CircleDashed size={16} strokeWidth={1.5} style={{ color: 'var(--vscode-descriptionForeground)' }} aria-hidden />
					</span>
					<input
						autoFocus
						value={newStep}
						placeholder='Describe the step'
						aria-label='New step'
						className='@@plan-step-input'
						onChange={e => setNewStep(e.target.value)}
						onBlur={() => addStep(false)}
						onKeyDown={e => {
							if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
								e.preventDefault();
								addStep(true);
							} else if (e.key === 'Escape') {
								e.preventDefault();
								e.stopPropagation();
								setNewStep(null);
								addButtonRef.current?.focus();
							}
						}}
					/>
				</div>}

				{!isReadonly && <button
					ref={addButtonRef}
					type='button'
					className='@@plan-step'
					style={{ color: 'var(--vscode-descriptionForeground)' }}
					onClick={() => setNewStep('')}
				>
					<span className='flex items-center justify-center flex-shrink-0' style={{ height: 20, width: 16 }}><Plus size={14} aria-hidden /></span>
					Add step
				</button>}
			</div>
		</section>
	);
};
