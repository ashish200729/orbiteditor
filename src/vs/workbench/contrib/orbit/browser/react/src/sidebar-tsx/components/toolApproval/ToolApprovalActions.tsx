/*---------------------------------------------------------------------------------------------
 *  Copyright 2025 Glass Devtools, Inc. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------------*/

import React, { useCallback, useEffect, useRef } from 'react';
import { ToolName, approvalTypeOfBuiltinToolName, ToolApprovalType } from '../../../../../../common/toolsServiceTypes.js';
import { isABuiltinToolName } from '../../../../../../common/prompt/prompts.js';
import { webHostOf } from '../../../../../../common/webTools.js';
import { useAccessor, useChatThreadsStreamState } from '../../../util/services.js';
import { useIsReadOnlyChat } from '../../contexts/ReadOnlyChatContext.js';
import { useConnectedDocument } from '../../contexts/ConnectedWindowContext.js';
import {
	getRunActionLabel,
	getSkipLabel,
	getAlwaysRunLabel,
	getSkipAriaLabel,
	getApproveAriaLabel,
	getAlwaysRunAriaLabel,
} from './toolApprovalLabels.js';
import {
	ApprovalGhostButton,
	ApprovalPillButton,
	ApprovalPrimaryButton,
} from './ApprovalButton.js';

export type ToolApprovalActionsProps = {
	toolName: ToolName;
	toolId: string;
	threadId: string;
	/** Optional override for the primary approve button (e.g. "Open browser"). */
	approveLabelOverride?: string;
	approveAriaOverride?: string;
};

const isTyping = (target: EventTarget | null): boolean => {
	const field = target as Partial<HTMLTextAreaElement> | null;
	return typeof field?.value === 'string' && field.value.length > 0;
};

/**
 * The footer of a card that waits for the user: Skip, Always Run, Run.
 *
 * The keys work from anywhere in the chat while the composer is empty, so the user can keep the
 * cursor there: Enter approves, Ctrl/Cmd+Backspace skips. Ctrl/Cmd+Enter approves in any case.
 */
export const ToolApprovalActions = ({
	toolName,
	toolId,
	threadId,
	approveLabelOverride,
	approveAriaOverride,
}: ToolApprovalActionsProps) => {
	const isReadOnlyChat = useIsReadOnlyChat();
	const accessor = useAccessor();
	const chatThreadsService = accessor.get('IChatThreadService');
	const metricsService = accessor.get('IMetricsService');
	const voidSettingsService = accessor.get('IVoidSettingsService');
	const streamState = useChatThreadsStreamState(threadId);
	const doc = useConnectedDocument();
	const rootRef = useRef<HTMLDivElement | null>(null);

	const isAwaiting = streamState?.isRunning === 'awaiting_user';
	const pendingToolRequestId = isAwaiting ? streamState.pendingToolRequestId : undefined;
	const isDifferentPending = !!(pendingToolRequestId && pendingToolRequestId !== toolId);
	const isDisabled = !isAwaiting || isDifferentPending;

	const approvalType: ToolApprovalType | undefined = isABuiltinToolName(toolName)
		? approvalTypeOfBuiltinToolName[toolName]
		: 'MCP tools';

	// Reading a page is approved per site: "always allow" must not open every other site too.
	const webMessage = toolName === 'WebFetch' ? [...chatThreadsService.state.allThreads[threadId]?.messages ?? []].reverse().find(m => m.role === 'tool' && m.id === toolId) : undefined;
	const webHost = webMessage?.role === 'tool' && typeof webMessage.rawParams?.url === 'string' ? webHostOf(webMessage.rawParams.url) : undefined;

	const onAccept = useCallback(() => {
		chatThreadsService.approveLatestToolRequest(threadId, toolId);
		metricsService.capture('Tool Request Accepted', {});
	}, [chatThreadsService, metricsService, threadId, toolId]);

	const onReject = useCallback(() => {
		chatThreadsService.rejectLatestToolRequest(threadId, toolId);
		metricsService.capture('Tool Request Rejected', {});
	}, [chatThreadsService, metricsService, threadId, toolId]);

	const onAlwaysRun = useCallback(() => {
		if (!approvalType) return;
		// The setting goes first, so the run that this approval starts already sees it.
		if (webHost) {
			voidSettingsService.setGlobalSetting('webFetchAllowedHosts', [...new Set([...voidSettingsService.state.globalSettings.webFetchAllowedHosts ?? [], webHost])]);
		} else {
			voidSettingsService.setGlobalSetting('autoApprove', {
				...voidSettingsService.state.globalSettings.autoApprove,
				[approvalType]: true,
			});
		}
		metricsService.capture('Tool Auto-Accept Toggle', { enabled: true });
		onAccept();
	}, [approvalType, webHost, voidSettingsService, metricsService, onAccept]);

	const canUseKeys = !isReadOnlyChat && !isDisabled;
	useEffect(() => {
		if (!canUseKeys) return;
		const onKeyDown = (event: KeyboardEvent) => {
			// The transcript and the composer share a parent; keys pressed in an editor are not for this card.
			const chat = rootRef.current?.closest('[data-orbit-transcript]')?.parentElement?.parentElement;
			const target = event.target as HTMLElement | null;
			if (!chat || !target || !chat.contains(target) || event.isComposing || event.shiftKey || event.altKey) return;
			const hasModifier = event.ctrlKey || event.metaKey;
			const isOnControl = !!target.closest('button, a, [role="button"], summary');
			const isApprove = event.key === 'Enter' && (hasModifier || (!isTyping(target) && !isOnControl));
			const isSkip = event.key === 'Backspace' && hasModifier && !isTyping(target);
			if (!isApprove && !isSkip) return;
			event.preventDefault();
			event.stopImmediatePropagation();
			isApprove ? onAccept() : onReject();
		};
		doc.addEventListener('keydown', onKeyDown, true);
		return () => doc.removeEventListener('keydown', onKeyDown, true);
	}, [canUseKeys, doc, onAccept, onReject]);

	if (isReadOnlyChat) return null;

	const isMac = /Mac/.test(doc.defaultView?.navigator.platform ?? '');

	return (
		<div ref={rootRef} className='@@ot-approval' role='group' aria-label='Tool approval'>
			{isDifferentPending
				? <span className='@@ot-approval-note'>Waiting for the action above</span>
				: <ApprovalGhostButton disabled={isDisabled} ariaLabel={getSkipAriaLabel(approvalType)} onClick={onReject}>
					{getSkipLabel()}
					<kbd aria-hidden>{isMac ? '⌘⌫' : 'Ctrl+⌫'}</kbd>
				</ApprovalGhostButton>}
			<span className='flex-1' />
			{approvalType && (
				<ApprovalPillButton
					disabled={isDisabled}
					ariaLabel={getAlwaysRunAriaLabel(approvalType)}
					onClick={onAlwaysRun}
					title={webHost ? `Read this page, and other pages on ${webHost} without asking` : `Approve this and stop asking about ${approvalType}. You can change this in Orbit Settings.`}
				>
					{webHost ? 'Always allow site' : getAlwaysRunLabel(approvalType)}
				</ApprovalPillButton>
			)}
			<ApprovalPrimaryButton
				disabled={isDisabled}
				ariaLabel={approveAriaOverride ?? getApproveAriaLabel(approvalType)}
				onClick={onAccept}
				showEnterHint
			>
				{approveLabelOverride ?? getRunActionLabel(approvalType)}
			</ApprovalPrimaryButton>
		</div>
	);
};
