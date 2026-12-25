/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import React from 'react';

export const EditToolDiffStats = ({ additions, deletions }: { additions: number; deletions: number }) => {
	if (additions === 0 && deletions === 0) {
		return null;
	}
	return (
		<span className='@@ot-diff-stats' aria-label={`${additions} lines added, ${deletions} removed`}>
			{additions > 0 && <span data-kind='added'>+{additions}</span>}
			{deletions > 0 && <span data-kind='removed'>−{deletions}</span>}
		</span>
	);
};
