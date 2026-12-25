/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import { URI } from '../../../../base/common/uri.js';
import { isEqualOrParent } from '../../../../base/common/resources.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { IgnoreFile } from '../../../services/search/common/ignoreFile.js';

/** Files that hide paths from the agent. Both use .gitignore syntax and live at a workspace root. */
export const AGENT_IGNORE_FILE_NAMES = ['.orbitignore', '.cursorignore'] as const;

/** Returns the name of the ignore file that hides `uri` from the agent, or undefined when it is visible. */
export type AgentIgnoreMatcher = (uri: URI, isDirectory?: boolean) => string | undefined;

type LoadedIgnore = { root: URI; name: string; file: IgnoreFile };

export function createAgentIgnoreMatcher(entries: readonly { root: URI; name: string; contents: string }[]): AgentIgnoreMatcher {
	const loaded: LoadedIgnore[] = entries.map(({ root, name, contents }) => ({ root, name, file: new IgnoreFile(contents, root.path.replace(/\/+$/, '') || '/') }));
	return (uri, isDirectory = false) => {
		for (const { root, name, file } of loaded) {
			const path = uri.path.replace(/\/+$/, '');
			if (path && isEqualOrParent(uri, root) && path !== root.path.replace(/\/+$/, '') && file.isArbitraryPathIgnored(path, isDirectory)) {
				return name;
			}
		}
		return undefined;
	};
}

/** Reads the ignore files on each call, so an edit to them applies to the very next tool call. */
export async function loadAgentIgnore(fileService: IFileService, roots: readonly URI[]): Promise<AgentIgnoreMatcher> {
	const entries = await Promise.all(roots.flatMap(root => AGENT_IGNORE_FILE_NAMES.map(async name => {
		try {
			const contents = (await fileService.readFile(URI.joinPath(root, name))).value.toString();
			return contents.trim() ? { root, name, contents } : undefined;
		} catch {
			return undefined; // no ignore file at this root
		}
	})));
	return createAgentIgnoreMatcher(entries.filter((entry): entry is NonNullable<typeof entry> => !!entry));
}
