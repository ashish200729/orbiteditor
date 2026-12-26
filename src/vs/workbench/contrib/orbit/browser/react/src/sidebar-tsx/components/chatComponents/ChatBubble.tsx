/*---------------------------------------------------------------------------------------------
 *  Copyright 2025 Glass Devtools, Inc. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------------*/

import React from 'react';
import { ChatMessage } from '../../../../../../common/chatThreadServiceTypes.js';
import { ToolName } from '../../../../../../common/toolsServiceTypes.js';
import { isLLMHiddenBuiltinToolName, resolveBuiltinToolNameLoose } from '../../../../../../common/prompt/prompts.js';
import ErrorBoundary from '../../ErrorBoundary.js';
import { UserMessageComponent } from '../messages/UserMessageComponent.js';
import { AssistantMessageComponent } from '../messages/AssistantMessageComponent.js';
import { InvalidTool } from '../toolResults/InvalidTool.js';
import { CanceledTool } from '../toolResults/CanceledTool.js';
import { PendingToolRequest } from './PendingToolRequest.js';

import { GenericToolWrapper } from '../toolResults/GenericToolWrapper.js';
import { BrowserMcpToolWrapper, isOrbitIdeBrowserTool } from '../toolResults/BrowserMcpToolWrapper.js';
import { RemoteSetupCard, isRemoteSetupTool } from '../runner/RemoteSetupCard.js';
import { builtinToolNameToComponent } from '../../constants/builtinToolNameToComponent.js';
import { LEGACY_TOOL_NAME_MAP } from '../../constants/legacyToolNameMap.js';
import { getRemovedDirectoryListingToolRenderer } from '../../constants/legacyRemovedDirectoryToolRenderers.js';
import { getRemovedBrowserToolRenderer } from '../../constants/legacyRemovedBrowserToolRenderers.js';
import { ResultWrapper } from '../../types/toolWrapperTypes.js';
import { ChatScrollActions } from '../../utils/scrollUtils.js';
import { useIsReadOnlyChat } from '../../contexts/ReadOnlyChatContext.js';

export type ChatBubbleProps = {
	chatMessage: ChatMessage,
	messageIdx: number,
	isCommitted: boolean,
	threadId: string,
	/** The message comes after the checkpoint the user went back to. */
	isCheckpointGhost?: boolean,
	/** Index of the checkpoint taken just before this user message. */
	checkpointBeforeIdx?: number,
	/** The user went back to that checkpoint. */
	isCheckpointActive?: boolean,
	scrollActions: ChatScrollActions | null,
	isAgentRunning?: boolean,
	/** Flat one-line tool rows inside parallel groups */
	toolRenderCompact?: boolean,
}

export const ChatBubble = React.memo((props: ChatBubbleProps) => {
	const content = <ErrorBoundary resetKeys={[props.chatMessage]}><ChatBubbleContent {...props} /></ErrorBoundary>;
	if (props.chatMessage.role !== 'tool') return content;
	return <div
		data-orbit-chat-selectable=''
		data-orbit-quote-source='tool'
		data-orbit-thread-id={props.threadId}
		data-orbit-message-idx={props.messageIdx}
	>{content}</div>
})

const ChatBubbleContent = ({ threadId, chatMessage, isCheckpointGhost = false, checkpointBeforeIdx, isCheckpointActive = false, isCommitted, messageIdx, scrollActions, isAgentRunning, toolRenderCompact }: ChatBubbleProps) => {
	const role = chatMessage.role
	const isReadOnlyChat = useIsReadOnlyChat()

	if (role === 'user') {
		if (isReadOnlyChat) {
			// Match local UserMessageComponent display chrome (radius/border/padding).
			return <div data-role='user' data-message-source='self-hosted-runner' className='relative break-words w-full'>
				<div className='text-left rounded-xl max-w-full relative p-2 flex flex-col bg-vscode-input-bg text-void-fg-1 overflow-x-auto border border-void-border-2 shadow-sm'>
					<div className='px-0.5 whitespace-pre-wrap leading-relaxed' style={{ overflowWrap: 'anywhere', wordBreak: 'break-word' }}>
						{chatMessage.displayContent || chatMessage.content || ''}
					</div>
				</div>
			</div>
		}
		return <UserMessageComponent
			chatMessage={chatMessage}
			isCheckpointGhost={isCheckpointGhost}
			checkpointBeforeIdx={checkpointBeforeIdx}
			isCheckpointActive={isCheckpointActive}
			threadId={threadId}
			messageIdx={messageIdx}
			scrollActions={scrollActions}
			isAgentRunning={isAgentRunning}
		/>
	}
	else if (role === 'assistant') {
		return <AssistantMessageComponent
			chatMessage={chatMessage}
			isCheckpointGhost={isCheckpointGhost}
			messageIdx={messageIdx}
			isCommitted={isCommitted}
			threadId={threadId}
		/>
	}
	else if (role === 'tool') {
		// Handle invalid params case first
		if (chatMessage.type === 'invalid_params') {
			return <div className={`${isCheckpointGhost ? 'opacity-50' : ''}`}>
				<InvalidTool toolName={chatMessage.name} message={chatMessage.content} mcpServerName={chatMessage.mcpServerName} />
			</div>
		}

		// Self-hosted runner approvals are owned by RemoteTaskInlineCard — hide local
		// PendingToolRequest / EditTool approve chrome so tools don't flash a second UI.
		if (isReadOnlyChat && chatMessage.type === 'tool_request' && !isRemoteSetupTool(chatMessage)) {
			return null
		}

		// Apply-patch UX lives on RemoteTaskInlineCard — suppress the raw GenericTool dump.
		if (isReadOnlyChat && !chatMessage.mcpServerName && chatMessage.name === 'RemotePatch') {
			return null
		}

		// Determine tool type and get appropriate wrapper
		const toolName = chatMessage.name
		
		// Check if this is a builtin tool (by resolved name or direct match)
		const isBlockedHiddenBuiltinError = !chatMessage.mcpServerName && chatMessage.type === 'tool_error' && isLLMHiddenBuiltinToolName(toolName)
		const legacyMappedName = !chatMessage.mcpServerName ? LEGACY_TOOL_NAME_MAP[toolName] : undefined
		const resolvedBuiltinName = !chatMessage.mcpServerName && !isBlockedHiddenBuiltinError ? (legacyMappedName ?? resolveBuiltinToolNameLoose(toolName)) : undefined
		const componentToolName = resolvedBuiltinName
		const isBuiltInTool = !!componentToolName
		
		// Get the appropriate wrapper component
		let ToolResultWrapper: ResultWrapper<ToolName> | undefined
		
		const removedToolRenderer = chatMessage.mcpServerName
			? undefined
			: getRemovedDirectoryListingToolRenderer(toolName) ?? getRemovedBrowserToolRenderer(toolName)

		if (removedToolRenderer) {
			ToolResultWrapper = removedToolRenderer
		} else if (isRemoteSetupTool(chatMessage)) {
			// Self-hosted provisioning / clone status — same card while live and after materialize.
			ToolResultWrapper = RemoteSetupCard as ResultWrapper<ToolName>
		} else if (isBuiltInTool) {
			// Use the same specialized cards/headers as local agents during live remote turns.
			// ReadOnlyChatProvider still disables apply/approve/abort actions.
			const toolComponent = builtinToolNameToComponent[componentToolName]
			ToolResultWrapper = toolComponent?.resultWrapper as ResultWrapper<ToolName> | undefined
		} else if (isOrbitIdeBrowserTool(chatMessage)) {
			ToolResultWrapper = BrowserMcpToolWrapper as ResultWrapper<ToolName>
		} else {
			ToolResultWrapper = GenericToolWrapper as ResultWrapper<ToolName>
		}

		// Render tool with error boundary
		if (!ToolResultWrapper) {
			console.warn(`No tool wrapper found for tool: ${toolName}, falling back to generic`)
			ToolResultWrapper = GenericToolWrapper as ResultWrapper<ToolName>
		}

		// StrReplace/Write (and legacy edit tools) use card design for tool_request
		const useCardDesignForToolRequest =
			componentToolName === 'StrReplace'
			|| componentToolName === 'Write'
			|| componentToolName === 'AskQuestion'

		return (
			<div className={`transition-opacity duration-300 ease-in-out ${isCheckpointGhost ? 'opacity-50' : 'opacity-100'}`}>
				{chatMessage.type === 'tool_request' && !useCardDesignForToolRequest
					? <PendingToolRequest toolMessage={chatMessage} threadId={threadId} />
					: <ToolResultWrapper
						toolMessage={chatMessage}
						messageIdx={messageIdx}
						threadId={threadId}
						compact={toolRenderCompact}
					/>
				}
			</div>
		)
	}

	else if (role === 'interrupted_streaming_tool') {
		return <div className={`${isCheckpointGhost ? 'opacity-50' : ''}`}>
			<CanceledTool toolName={chatMessage.name} mcpServerName={chatMessage.mcpServerName} />
		</div>
	}

	return null;
};
