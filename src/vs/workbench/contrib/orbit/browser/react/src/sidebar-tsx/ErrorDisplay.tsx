/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import React, { useMemo, useState } from 'react';
import { ChevronRight, CircleAlert, X } from 'lucide-react';
import { VOID_OPEN_SETTINGS_ACTION_ID } from '../../../orbitSettingsPane.js';
import { useAccessor } from '../util/services.js';
import { CopyButton } from '../markdown/ApplyBlockHoverButtons.js';
import { IconAction } from '../markdown/IconAction.js';
import { describeChatError } from './utils/chatError.js';

/** Why a turn stopped, and the way on: try again, or fix the setting that caused it. */
export const ErrorDisplay = ({ message, fullError, onDismiss, threadId }: {
	message: string;
	fullError: Error | null;
	onDismiss: () => void;
	/** The thread to run again. */
	threadId: string;
}) => {
	const accessor = useAccessor();
	const [isOpen, setIsOpen] = useState(false);
	const { title, explanation, details, isSettingsProblem } = useMemo(() => describeChatError(message, fullError), [message, fullError]);

	const openSettings = () => { void accessor.get('ICommandService').executeCommand(VOID_OPEN_SETTINGS_ACTION_ID); };
	const retry = () => accessor.get('IChatThreadService').retryAfterStreamError(threadId);

	return (
		<div className='@@ot-error' role='alert'>
			<CircleAlert size={15} strokeWidth={1.75} className='@@ot-error-icon' aria-hidden />
			<div className='min-w-0 flex-1'>
				<div className='@@ot-error-title'>{title}</div>
				<p>{explanation}</p>
				<div className='@@ot-error-actions'>
					{isSettingsProblem && <button type='button' className='@@ot-text-action' data-primary='true' onClick={openSettings}>Open settings</button>}
					<button type='button' className='@@ot-text-action' data-primary={!isSettingsProblem} onClick={retry}>Try again</button>
					{details && (
						<button type='button' className='@@ot-text-action' onClick={() => setIsOpen(v => !v)} aria-expanded={isOpen}>
							<ChevronRight size={12} className='@@ot-row-caret' aria-hidden />
							Details
						</button>
					)}
				</div>
				{isOpen && details && (
					<div className='relative'>
						<pre className='@@ot-error-details'>{details}</pre>
						<div className='absolute top-1 right-1'><CopyButton codeStr={details} toolTipName='Copy details' /></div>
					</div>
				)}
			</div>
			<IconAction Icon={X} label='Dismiss' onClick={onDismiss} />
		</div>
	);
};
