/*---------------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------------*/

import React, { useMemo } from 'react';
import { useSlashNames } from './useSlashNames.js';
import { buildSlashSegments } from './slashTokenSegments.js';
import { VOID_SLASH_TOKEN_TEXT, VOID_SLASH_TOKEN_TEXT_MUTED } from './cssClasses.js';

/** Renders chat message text with amber `/token` coloring (user message bubbles). */
export const SlashTokenContent = ({ text, className }: { text: string; className?: string }) => {
	const validNames = useSlashNames();

	const segments = useMemo(() => buildSlashSegments(text, validNames), [text, validNames]);

	return (
		<span className={className}>
			{segments.map((seg, i) => {
				if (seg.kind === 'plain') return <span key={i}>{seg.text}</span>;
				if (seg.kind === 'valid') return <span key={i} className={VOID_SLASH_TOKEN_TEXT}>{seg.text}</span>;
				return <span key={i} className={`${VOID_SLASH_TOKEN_TEXT} ${VOID_SLASH_TOKEN_TEXT_MUTED}`}>{seg.text}</span>;
			})}
		</span>
	);
};
