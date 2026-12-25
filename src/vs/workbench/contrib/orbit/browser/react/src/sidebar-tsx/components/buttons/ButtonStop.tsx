/*---------------------------------------------------------------------------------------------
 *  Copyright 2025 Glass Devtools, Inc. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------------*/

import React, { ButtonHTMLAttributes, useCallback, useEffect, useRef, useState } from 'react';

export const ButtonStop = ({ className, onClick, ...props }: ButtonHTMLAttributes<HTMLButtonElement>) => {
	// Stopping takes a moment. Until it settles, more clicks must not stop again.
	const [isAborting, setIsAborting] = useState(false)
	const isMounted = useRef(true)
	useEffect(() => { isMounted.current = true; return () => { isMounted.current = false } }, [])
	const handleClick = useCallback(async (e: React.MouseEvent<HTMLButtonElement>) => {
		if (isAborting) return
		setIsAborting(true)
		try {
			await onClick?.(e)
		} finally {
			if (isMounted.current) setIsAborting(false)
		}
	}, [isAborting, onClick])

	return <button
		type='button'
		aria-label='Stop generating'
		data-tooltip-id='void-tooltip'
		data-tooltip-content={isAborting ? 'Stopping…' : 'Stop'}
		data-tooltip-place='top'
		{...props}
		className={`@@void-composer-action @@void-composer-action--stop ${className ?? ''}`}
		disabled={isAborting}
		onClick={handleClick}
	>
		<span className='@@void-composer-stop-mark' aria-hidden />
	</button>
}
