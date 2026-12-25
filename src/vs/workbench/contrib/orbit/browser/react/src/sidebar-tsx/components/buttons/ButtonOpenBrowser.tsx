/*---------------------------------------------------------------------------------------------
 *  Copyright 2025 Glass Devtools, Inc. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------------*/

import React, { ButtonHTMLAttributes } from 'react';
import { Globe } from 'lucide-react';

export const ButtonOpenBrowser = ({ className, ...props }: ButtonHTMLAttributes<HTMLButtonElement>) => <button
	type='button'
	aria-label='Open browser'
	data-tooltip-id='void-tooltip'
	data-tooltip-content='Open browser'
	data-tooltip-place='top'
	{...props}
	className={`@@void-composer-action @@orbit-composer-browser ${className ?? ''}`}
>
	<Globe size={16} aria-hidden />
</button>
