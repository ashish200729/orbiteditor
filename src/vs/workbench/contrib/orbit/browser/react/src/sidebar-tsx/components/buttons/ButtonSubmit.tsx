/*---------------------------------------------------------------------------------------------
 *  Copyright 2025 Glass Devtools, Inc. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------------*/

import React, { ButtonHTMLAttributes } from 'react';
import { ArrowUp } from 'lucide-react';

export const ButtonSubmit = ({ className, disabled, tooltip = 'Send', disabledReason, ...props }: ButtonHTMLAttributes<HTMLButtonElement> & {
	disabled: boolean;
	tooltip?: string;
	disabledReason?: string;
}) => <button
	type='button'
	aria-label={tooltip}
	data-tooltip-id='void-tooltip'
	data-tooltip-content={disabled ? disabledReason ?? tooltip : tooltip}
	data-tooltip-place='top'
	{...props}
	className={`@@void-composer-action @@void-composer-action--send ${className ?? ''}`}
	// Not `disabled`: a disabled button shows no tooltip, so it could not say why it is off.
	aria-disabled={disabled}
	onClick={disabled ? undefined : props.onClick}
>
	<ArrowUp size={16} strokeWidth={2.25} aria-hidden />
</button>
