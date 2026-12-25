/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import React, { useState } from 'react';
import { ChevronRight } from 'lucide-react';

/** "Error: Error: No match. Ensure the string is unique" becomes "No match." */
const firstSentence = (error: string): string => error
	.replace(/^(Error:\s*)+/i, '')
	.split('\n')[0]
	.replace(/,?\s*but there was no match for:.*$/i, '')
	.replace(/\.\s*Ensure[^]*$/i, '.')
	.trim();

export const EditToolErrorMessage = ({ error }: { error: string }) => {
	const [isOpen, setIsOpen] = useState(false);
	const summary = firstSentence(error);
	const hasMore = error.trim() !== summary;

	return (
		<div className='@@ot-card-error' role='alert'>
			{hasMore
				? <button type='button' onClick={() => setIsOpen(v => !v)} aria-expanded={isOpen}>
					<ChevronRight size={12} className='@@ot-row-caret' aria-hidden />
					<span>{summary}</span>
				</button>
				: <span>{summary}</span>}
			{isOpen && <pre>{error}</pre>}
		</div>
	);
};
