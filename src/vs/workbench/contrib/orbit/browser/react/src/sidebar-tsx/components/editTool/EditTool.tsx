/*---------------------------------------------------------------------------------------------
 *  Copyright 2025 Glass Devtools, Inc. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------------*/

import React, { useMemo } from 'react';
import { ToolMessage } from '../../../../../../common/chatThreadServiceTypes.js';
import { EditToolCardWrapper } from './EditToolCardWrapper.js';
import { EditToolCardHeader } from './EditToolCardHeader.js';
import { EditToolContentPanel } from './EditToolContentPanel.js';
import { EditToolErrorMessage } from './EditToolErrorMessage.js';
import { computeDiffStats } from './unifiedDiffUtils.js';
import { pathStringToUri } from '../../utils/fileUtils.js';
import { URI } from '../../../../../../../../../base/common/uri.js';
import { getEditToolDisplayContent, getEditToolPathParam } from './editToolDisplayData.js';
import { ToolApprovalActions } from '../toolApproval/ToolApprovalActions.js';
import { LintErrorChildren } from '../toolResults/LintErrorChildren.js';

type LegacyEditToolName = 'edit_file' | 'rewrite_file' | 'create_file_or_folder'

export type EditToolMessage = Exclude<ToolMessage<'StrReplace' | 'Write'>, { type: 'invalid_params' }> & {
	name: 'StrReplace' | 'Write' | LegacyEditToolName
}

const toUri = (path: unknown): URI | undefined => {
	if (URI.isUri(path)) {
		return path
	}
	try {
		return typeof path === 'string' && path ? pathStringToUri(path) : undefined
	} catch {
		return undefined
	}
}

export const EditTool = React.memo(({ toolMessage, threadId }: { toolMessage: EditToolMessage, threadId: string }) => {
	const isAwaiting = toolMessage.type === 'tool_request'
	const isExecuting = toolMessage.type === 'running_now'
	const isRejected = toolMessage.type === 'rejected'

	const { params, rawParams } = toolMessage
	const { content, oldString, newString, hasContent, type } = getEditToolDisplayContent(toolMessage.name, params, rawParams)
	const uri = toUri(getEditToolPathParam(params, rawParams))

	const diffStats = useMemo(() => {
		if (type === 'legacy-diff' || newString === undefined) {
			return { additions: 0, deletions: 0 }
		}
		return computeDiffStats(oldString ?? '', newString)
	}, [type, oldString, newString])

	const lintErrors = toolMessage.type === 'success' ? toolMessage.result?.lintErrors : undefined

	return (
		<EditToolCardWrapper isAwaitingApproval={isAwaiting} className={isRejected ? '@@ot-card-muted' : ''}>
			<EditToolCardHeader
				uri={uri}
				isExecuting={isExecuting}
				isRejected={isRejected}
				copyText={toolMessage.type === 'success' ? newString ?? content : undefined}
				{...diffStats}
			/>

			{(hasContent || isExecuting) && !isRejected && (
				<EditToolContentPanel
					hasDisplayableContent={type === 'rewrite' ? newString !== undefined : !!content.trim() || !!oldString}
					isRunning={isExecuting}
					innerContent={{ uri, type, code: content, oldString, newString }}
				/>
			)}

			{toolMessage.type === 'tool_error' && (
				<EditToolErrorMessage error={typeof toolMessage.result === 'string' && toolMessage.result ? toolMessage.result : 'The edit could not be applied.'} />
			)}

			{isAwaiting && <ToolApprovalActions toolName={toolMessage.name} toolId={toolMessage.id} threadId={threadId} />}

			{!!lintErrors?.length && <LintErrorChildren lintErrors={lintErrors} uri={uri} />}
		</EditToolCardWrapper>
	)
});
