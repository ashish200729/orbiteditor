/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import { posix } from '../../../../base/common/path.js';
import { URI } from '../../../../base/common/uri.js';

export type ToolPathRoot = { uri: URI; name: string };

const SCHEME_RE = /^[a-z][a-z0-9+.-]+:\/\//i;
const ABSOLUTE_RE = /^(?:[a-z]:[\\/]|[\\/])/i;

/**
 * Turn a path written by the model into a URI.
 *
 * Accepts absolute paths, full URIs, and paths relative to the workspace. In a multi-root workspace a
 * relative path may start with a folder's name; otherwise it is resolved in the first folder. `.` and
 * `..` segments are collapsed, so that later "is this inside the workspace?" checks see the real target.
 */
export function resolveToolPath(raw: unknown, argName: string, roots: readonly ToolPathRoot[]): URI {
	if (raw === null || raw === undefined) {
		throw new Error(`Invalid LLM output: ${argName} was null or missing.`);
	}
	if (typeof raw !== 'string') {
		throw new Error(`Invalid LLM output format: ${argName} must be a string, but its type is "${typeof raw}". Full value: ${JSON.stringify(raw)}.`);
	}
	const path = raw.trim();
	if (!path) {
		throw new Error(`Invalid LLM output: ${argName} must not be empty.`);
	}
	if (path.includes('\0')) {
		throw new Error(`Invalid ${argName}: NUL bytes are not allowed.`);
	}

	if (SCHEME_RE.test(path)) {
		return normalizeUri(URI.parse(path));
	}
	if (ABSOLUTE_RE.test(path)) {
		// In a remote window the model sees plain remote paths; keep them on the remote.
		const remote = roots.find(root => root.uri.scheme === 'vscode-remote');
		return normalizeUri(remote ? remote.uri.with({ path: path.replace(/\\/g, '/') }) : URI.file(path));
	}

	if (roots.length === 0) {
		throw new Error(`Invalid ${argName}: "${path}" is relative and no workspace folder is open. Use an absolute path.`);
	}
	const relative = path.replace(/\\/g, '/');
	const [first, ...rest] = relative.split('/');
	const named = roots.length > 1 ? roots.find(root => root.name === first) : undefined;
	return named ? URI.joinPath(named.uri, ...rest) : URI.joinPath(roots[0].uri, relative);
}

function normalizeUri(uri: URI): URI {
	const path = posix.normalize(uri.path);
	return path === uri.path ? uri : uri.with({ path });
}
