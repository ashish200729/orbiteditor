/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import { URI } from '../../../../../../../../base/common/uri.js';
import { RawToolCallObj } from '../../../../../common/sendLLMMessageTypes.js';
import { getBasename, getRelative, pathStringToUri } from './fileUtils.js';
import { resolveExplorationToolName } from './explorationTools.js';
import { ToolChatMessage } from './transcript.js';

/** Minimal accessor surface used for workspace-relative tool log labels. */
export type ToolLogAccessor = Parameters<typeof getRelative>[1];

const PATTERN_MAX_LENGTH = 60;

const truncate = (value: string): string => value.length <= PATTERN_MAX_LENGTH ? value : `${value.slice(0, PATTERN_MAX_LENGTH - 1)}…`;

const toUri = (path: string | undefined): URI | undefined => {
	if (!path) {
		return undefined;
	}
	try {
		return pathStringToUri(path);
	} catch {
		return undefined;
	}
};

/** What a read or a search is doing right now, e.g. "Reading math.ts" or "Searching for `divide`". */
export const formatRunningExplorationTool = ({ name, rawParams }: Pick<RawToolCallObj | ToolChatMessage, 'name' | 'rawParams'>, accessor: ToolLogAccessor): string => {
	const text = (...names: string[]): string => {
		for (const key of names) {
			const value: unknown = rawParams?.[key as keyof typeof rawParams];
			if (typeof value === 'string' && value) {
				return value;
			}
		}
		return '';
	};
	const path = text('path', 'uri', 'file_path');
	const fileName = getBasename(toUri(path)?.fsPath ?? path);

	switch (resolveExplorationToolName(name)) {
		case 'Read':
			return fileName ? `Reading ${fileName}` : 'Reading';
		case 'read_lint_errors':
			return fileName ? `Checking problems in ${fileName}` : 'Checking problems';
		case 'Glob': {
			const pattern = text('glob_pattern');
			const folder = toUri(text('target_directory'));
			const where = folder && getRelative(folder, accessor);
			return pattern ? `Finding ${truncate(pattern)}${where && where !== folder.fsPath ? ` in ${where}` : ''}` : 'Finding files';
		}
		case 'Grep': {
			const pattern = text('pattern');
			return pattern ? `Searching for ${truncate(pattern)}` : 'Searching';
		}
		case 'CodebaseSearch': {
			const query = text('query');
			return query ? `Searching the codebase for ${truncate(query)}` : 'Searching the codebase';
		}
		default:
			return `Running ${name}`;
	}
};
