/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

/** Extensions not worth importing, by id prefix. */
const SKIPPED_EXTENSIONS = [
	// Microsoft's remote extensions only run in Microsoft's builds; Orbit has its own.
	'ms-vscode-remote.remote',
	'ms-vscode.remote',
	// Other assistants, whose keybindings clash with Orbit's.
	'sourcegraph.cody-ai',
	'continue.continue',
	'codeium.codeium',
	'saoudrizwan.claude-dev',
	'rooveterinaryinc.roo-cline',
	'supermaven.supermaven',
];

/** Takes an extension id, or an extension folder name, which starts with the id. */
export const isSkippedExtension = (idOrFolderName: string): boolean =>
	SKIPPED_EXTENSIONS.some(prefix => idOrFolderName.toLowerCase().startsWith(prefix));

/** One entry of `extensions.json`, the list of installed extensions. Other fields pass through. */
export type InstalledExtension = { identifier: { id: string }; relativeLocation?: string; location?: { path?: string } | string };

const isInstalledExtension = (value: unknown): value is InstalledExtension =>
	typeof (value as InstalledExtension | null)?.identifier?.id === 'string';

/** Throws when the text is not a list, so a caller never replaces a file it could not read. */
export const parseInstalledExtensions = (text: string): InstalledExtension[] => {
	const value: unknown = JSON.parse(text);
	if (!Array.isArray(value)) {
		throw new Error('extensions.json is not a list');
	}
	return value.filter(isInstalledExtension);
};

export const folderNameOfExtension = (extension: InstalledExtension): string | undefined => {
	const path = typeof extension.location === 'string' ? extension.location : extension.location?.path;
	return extension.relativeLocation ?? path?.split(/[\\/]/).filter(Boolean).pop();
};

/**
 * The extensions to bring over. What Orbit already has stays as it is, so importing twice, or after installing
 * extensions in Orbit, changes nothing that works.
 */
export const extensionsToImport = (existing: readonly InstalledExtension[], incoming: readonly InstalledExtension[]): InstalledExtension[] => {
	const taken = new Set(existing.map(e => e.identifier.id.toLowerCase()));
	return incoming.filter(e => {
		const id = e.identifier.id.toLowerCase();
		const folder = folderNameOfExtension(e);
		if (taken.has(id) || isSkippedExtension(id) || !folder || folder === '..' || /[\\/]/.test(folder)) {
			return false;
		}
		taken.add(id);
		return true;
	});
};
