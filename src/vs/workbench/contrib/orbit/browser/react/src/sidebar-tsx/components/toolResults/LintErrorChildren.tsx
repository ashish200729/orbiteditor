/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import React, { useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { URI } from '../../../../../../../../../base/common/uri.js';
import { LintErrorItem } from '../../../../../../common/toolsServiceTypes.js';
import { useAccessor } from '../../../util/services.js';
import { voidOpenFileFn } from '../../utils/fileUtils.js';

/** The problems an edit left behind, closed until the user asks. Each one opens its line. */
export const LintErrorChildren = ({ lintErrors, uri }: { lintErrors: LintErrorItem[]; uri: URI | undefined }) => {
	const accessor = useAccessor();
	const [isOpen, setIsOpen] = useState(false);
	return (
		<div className='@@ot-lints'>
			<button type='button' className='@@ot-row' onClick={() => setIsOpen(v => !v)} aria-expanded={isOpen}>
				<ChevronRight size={12} className='@@ot-row-caret' aria-hidden />
				<span>{lintErrors.length} problem{lintErrors.length === 1 ? '' : 's'}</span>
			</button>
			{isOpen && lintErrors.map((error, i) => (
				<button
					key={i}
					type='button'
					className='@@ot-lint'
					disabled={!uri}
					onClick={() => { if (uri) { voidOpenFileFn(uri, accessor, [error.startLineNumber, error.endLineNumber]); } }}
				>
					<span>{error.startLineNumber}</span>
					{error.message}
				</button>
			))}
		</div>
	);
};
