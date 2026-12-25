/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import React from 'react';
import { TextShimmer } from '../../../util/TextShimmer.js';
import { EditToolExpandableContent } from './EditToolExpandableContent.js';
import { EditToolInnerContent, EditToolInnerContentProps } from './editToolInnerContent.js';
import { editToolStrings } from './editToolStrings.js';

export const EditToolContentPanel = ({ isStreaming = false, hasDisplayableContent, isRunning = false, innerContent }: {
	isStreaming?: boolean;
	hasDisplayableContent: boolean;
	isRunning?: boolean;
	innerContent: EditToolInnerContentProps;
}) => {
	if (!hasDisplayableContent) {
		// A finished card with nothing to show (an empty replacement) must not say "loading" forever.
		if (!isRunning && !isStreaming) {
			return null;
		}
		const message = innerContent.loadingMessage ?? (isRunning ? editToolStrings.applyingChanges : editToolStrings.preparingPreview);
		return <div className='@@ot-card-empty'><TextShimmer duration={2}>{message}</TextShimmer></div>;
	}

	return (
		<EditToolExpandableContent isStreaming={isStreaming}>
			<EditToolInnerContent {...innerContent} />
		</EditToolExpandableContent>
	);
};
