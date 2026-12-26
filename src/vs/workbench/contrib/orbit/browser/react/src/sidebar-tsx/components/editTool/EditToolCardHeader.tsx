/*---------------------------------------------------------------------------------------------
 *  Copyright 2025 Glass Devtools, Inc. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------------*/

import React from 'react';
import { useAccessor } from '../../../util/services.js';
import { getBasename, getRelative, voidOpenFileFn } from '../../utils/fileUtils.js';
import { CopyButton } from '../../../markdown/ApplyBlockHoverButtons.js';
import { URI } from '../../../../../../../../../base/common/uri.js';
import { TextShimmer } from '../../../util/TextShimmer.js';
import { VsCodeFileIcon } from '../../utils/fileIcons.js';
import { EditToolDiffStats } from './EditToolDiffStats.js';
import { EditToolCardHeaderShell } from './EditToolCardHeaderShell.js';
import { editToolStrings } from './editToolStrings.js';

export const EditToolCardHeader = ({ uri, isExecuting, isRejected, copyText, additions, deletions }: {
	uri: URI | undefined,
	isExecuting: boolean,
	isRejected: boolean,
	copyText: string | undefined,
	additions: number,
	deletions: number,
}) => {
	const accessor = useAccessor()
	const name = uri ? getBasename(uri.fsPath) : editToolStrings.untitled

	return (
		<EditToolCardHeaderShell rightSlot={copyText && <CopyButton codeStr={copyText} toolTipName='Copy new code' />}>
			<VsCodeFileIcon uri={uri} filename={name} size={14} />
			<button
				type='button'
				className='@@ot-card-title'
				disabled={!uri}
				onClick={() => { if (uri) { voidOpenFileFn(uri, accessor) } }}
				data-tooltip-id='void-tooltip'
				data-tooltip-content={getRelative(uri, accessor)}
				data-tooltip-place='top'
				data-tooltip-delay-show={600}
			>
				{isExecuting ? <TextShimmer duration={2}>{name}</TextShimmer> : name}
			</button>
			{isRejected
				? <span className='@@ot-card-note'>Skipped</span>
				: <EditToolDiffStats additions={additions} deletions={deletions} />}
		</EditToolCardHeaderShell>
	)
}
