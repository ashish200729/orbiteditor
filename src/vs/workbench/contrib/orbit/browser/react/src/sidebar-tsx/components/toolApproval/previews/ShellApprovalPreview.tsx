/*---------------------------------------------------------------------------------------------
 *  Copyright 2025 Glass Devtools, Inc. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------------*/

import React from 'react';
import { BuiltinToolCallParams } from '../../../../../../../common/toolsServiceTypes.js';
import { useAccessor } from '../../../../util/services.js';
import { getBasename } from '../../../utils/fileUtils.js';
import { getShellCardCommandLine, getShellCardMetaTags, ShellCommandHighlight } from '../../toolResults/shellToolCardHelpers.js';

/** The command that waits for approval, and where it will run. */
export const ShellApprovalPreview = ({ toolName, params }: {
	toolName: 'Shell' | 'AwaitShell',
	params: BuiltinToolCallParams['Shell'] | BuiltinToolCallParams['AwaitShell'],
}) => {
	const folders = useAccessor().get('IWorkspaceContextService').getWorkspace().folders;
	const commandLine = getShellCardCommandLine(toolName, params);
	const workingDirectory = 'workingDirectory' in params ? params.workingDirectory : null;
	// The workspace folder is where the user expects it to run; anywhere else is worth saying.
	const isElsewhere = !!workingDirectory && !(folders.length === 1 && folders[0].uri.fsPath === workingDirectory);
	const tags = getShellCardMetaTags(toolName, params);

	return (
		<div className='@@ot-shell-preview'>
			{commandLine
				? <pre className='@@ot-shell-command' data-prompt={toolName === 'Shell'}>
					{toolName === 'Shell' ? <ShellCommandHighlight command={commandLine} /> : commandLine}
				</pre>
				: <span className='text-sm text-void-fg-4'>The model sent no command.</span>}
			{(isElsewhere || tags.length > 0) && (
				<div className='@@ot-card-meta'>
					{isElsewhere && <span className='truncate' title={workingDirectory}>in {getBasename(workingDirectory)}</span>}
					{tags.map(tag => <span key={tag}>{tag}</span>)}
				</div>
			)}
		</div>
	);
};
