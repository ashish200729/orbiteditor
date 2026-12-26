/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import React from 'react';
import { URI } from '../../../../../../../../../base/common/uri.js';
import { TextShimmer } from '../../../util/TextShimmer.js';
import { VsCodeFileIcon } from '../../utils/fileIcons.js';
import { EditToolDiffStats } from './EditToolDiffStats.js';
import { EditToolCardHeaderShell } from './EditToolCardHeaderShell.js';

export const EditToolStreamingHeader = ({ uri, displayFilename, additions, deletions, showFileIcon }: {
	uri?: URI;
	displayFilename: string;
	additions: number;
	deletions: number;
	showFileIcon: boolean;
}) => (
	<EditToolCardHeaderShell>
		{showFileIcon && <VsCodeFileIcon uri={uri} filename={displayFilename} size={14} />}
		<span className='@@ot-card-title'><TextShimmer duration={2}>{displayFilename}</TextShimmer></span>
		<EditToolDiffStats additions={additions} deletions={deletions} />
	</EditToolCardHeaderShell>
);
