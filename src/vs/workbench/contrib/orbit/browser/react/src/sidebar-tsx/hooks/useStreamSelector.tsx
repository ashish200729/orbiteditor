/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import { useEffect, useRef, useState } from 'react';
import type { ThreadStreamState } from '../../../../chatThreadService.js';
import { useAccessor } from '../../util/services.js';

/**
 * Reads one value from a thread's stream state and renders only when that value changes. The stream
 * state changes about 30 times a second, so a row that needs one flag must not subscribe to all of it.
 */
export const useStreamSelector = <T,>(threadId: string, select: (state: ThreadStreamState[string]) => T): T => {
	const service = useAccessor().get('IChatThreadService');
	const selectRef = useRef(select);
	selectRef.current = select;
	const [, setValue] = useState<{ value: T }>();
	const current = select(service.streamState[threadId]);
	const currentRef = useRef(current);
	currentRef.current = current;

	useEffect(() => {
		const update = () => {
			const value = selectRef.current(service.streamState[threadId]);
			if (!Object.is(value, currentRef.current)) {
				currentRef.current = value;
				setValue({ value });
			}
		};
		update();
		const disposable = service.onDidChangeStreamState(event => {
			if (event.threadId === threadId) {
				update();
			}
		});
		return () => disposable.dispose();
	}, [service, threadId]);

	return current;
};
