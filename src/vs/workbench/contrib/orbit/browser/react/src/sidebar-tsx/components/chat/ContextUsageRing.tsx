/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import React, { useCallback, useId, useMemo, useRef, useState } from 'react';
import { getModelCapabilities } from '../../../../../../common/modelCapabilities.js';
import { computeContextUsage, formatPercent, formatTokenCount } from '../../../../../../common/contextUsage.js';
import { useAnchoredMenu } from '../../../util/anchoredMenu.js';
import { useAccessor, useChatThreadsState, useSettingsState, useThreadRunningState } from '../../../util/services.js';
import { focusInConnectedWindow } from '../../../util/helpers.js';

const RADIUS = 6;
const LENGTH = 2 * Math.PI * RADIUS;

/** How full the model's context window is. Hidden until the chat has something in it. */
export const ContextUsageRing = ({ threadId }: { threadId: string }) => {
	const accessor = useAccessor();
	const chatThreadService = accessor.get('IChatThreadService');
	const { modelSelectionOfFeature, overridesOfModel } = useSettingsState();
	const thread = useChatThreadsState().allThreads[threadId];
	const running = useThreadRunningState(threadId); // new numbers arrive when a model turn ends

	const [isOpen, setIsOpen] = useState(false);
	const buttonRef = useRef<HTMLButtonElement | null>(null);
	const titleId = useId();
	const close = useCallback(() => setIsOpen(false), []);
	const placement = useAnchoredMenu({ isOpen, anchor: buttonRef, onClose: close, width: () => 260 });

	const selection = modelSelectionOfFeature['Chat'];
	const windowTokens = selection ? getModelCapabilities(selection.providerName, selection.modelName, overridesOfModel).contextWindow : 0;
	const messages = thread?.messages;
	const compaction = thread?.compaction;
	const reported = chatThreadService.getLatestThreadUsage(threadId);
	const usage = useMemo(() => messages ? computeContextUsage({ messages, usage: reported, windowTokens, compaction }) : null,
		// eslint-disable-next-line react-hooks/exhaustive-deps
		[messages, reported, windowTokens, compaction, running]);

	if (!usage) return null;
	const about = usage.isEstimate ? 'About ' : '';
	const percent = formatPercent(usage.percent);
	const counts = `${formatTokenCount(usage.usedTokens)} of ${formatTokenCount(usage.windowTokens)} tokens`;

	return <>
		<button
			ref={buttonRef}
			type='button'
			className={`@@void-composer-action @@orbit-usage @@orbit-usage--${usage.level}`}
			aria-label={`Context: ${about}${percent} used`}
			aria-haspopup='dialog'
			aria-expanded={isOpen}
			data-tooltip-id='void-tooltip'
			data-tooltip-content={isOpen ? '' : `${about}${percent} of context used, ${counts}`}
			data-tooltip-place='top'
			onClick={() => setIsOpen(open => !open)}
			onKeyDown={e => { if (e.key === 'Escape' && isOpen) { e.stopPropagation(); close(); focusInConnectedWindow(buttonRef.current); } }}
		>
			<svg width={16} height={16} viewBox='0 0 16 16' fill='none' strokeWidth={2} aria-hidden>
				<circle cx={8} cy={8} r={RADIUS} className='@@orbit-usage-track' />
				<circle cx={8} cy={8} r={RADIUS} className='@@orbit-usage-value' strokeDasharray={LENGTH} strokeDashoffset={LENGTH * (1 - Math.max(usage.percent, 2) / 100)} transform='rotate(-90 8 8)' />
			</svg>
		</button>
		{isOpen && <div ref={placement.menuRef} style={placement.style} className='@@orbit-menu @@orbit-usage-popover' role='dialog' aria-labelledby={titleId}>
			<div id={titleId} className='@@orbit-usage-title'>{about}{percent} of context used</div>
			<div className={`@@orbit-usage-bar @@orbit-usage--${usage.level}`}><span style={{ transform: `scaleX(${usage.percent / 100})` }} /></div>
			<div>{counts}{selection ? ` in ${selection.modelName}` : ''}</div>
			<div className='@@orbit-usage-note'>{usage.isEstimate
				? 'Estimated from the length of this chat. Instructions and tools add more. The exact number appears after the next reply.'
				: 'Reported by the model for the last reply. Older messages are summarized when the window is about 75% full.'}</div>
		</div>}
	</>;
};
