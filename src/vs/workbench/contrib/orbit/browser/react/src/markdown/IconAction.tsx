/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import { LucideIcon } from 'lucide-react';
import React from 'react';

type IconActionProps = {
	Icon: LucideIcon;
	label: string;
	/** Shown after the label in the tooltip, e.g. a key or a reason. */
	hint?: string;
	size?: number;
	pressed?: boolean;
	className?: string;
} & Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, 'children'>;

/** A 24px icon button with a name and a tooltip. Clicks do not reach the card or row under it. */
export const IconAction = ({ Icon, label, hint, size = 14, pressed, className = '', onClick, ...props }: IconActionProps) => (
	<button
		type='button'
		aria-label={label}
		aria-pressed={pressed}
		data-tooltip-id='void-tooltip'
		data-tooltip-content={hint ? `${label} (${hint})` : label}
		data-tooltip-place='top'
		{...props}
		onClick={event => {
			event.preventDefault();
			event.stopPropagation();
			onClick?.(event);
		}}
		className={`@@ot-icon-action ${className}`}
	>
		<Icon size={size} strokeWidth={1.75} aria-hidden />
	</button>
);
