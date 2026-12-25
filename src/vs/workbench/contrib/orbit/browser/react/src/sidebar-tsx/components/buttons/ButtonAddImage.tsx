/*---------------------------------------------------------------------------------------------
 *  Copyright 2025 Glass Devtools, Inc. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------------*/

import React, { ButtonHTMLAttributes } from 'react';
import { Image as ImageIcon } from 'lucide-react';

export const ButtonAddImage = ({ className, ...props }: ButtonHTMLAttributes<HTMLButtonElement>) => <button
	type='button'
	aria-label='Add image'
	data-tooltip-id='void-tooltip'
	data-tooltip-content='Add image (or paste or drop one)'
	data-tooltip-place='top'
	{...props}
	className={`@@void-composer-action ${className ?? ''}`}
>
	<ImageIcon size={16} aria-hidden />
</button>
