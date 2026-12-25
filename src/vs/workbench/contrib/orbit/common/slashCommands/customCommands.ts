/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import { parseSkillFrontmatter } from '../skillFrontmatter.js';
import { getBuiltinCommand } from './builtinCommands.js';

/**
 * Slash commands people write as markdown files: `.cursor/commands/*.md` and `.orbit/commands/*.md`, in the project
 * or in the home folder. The file name is the command name and the body is the prompt.
 */

export const MAX_COMMAND_FILE_BYTES = 128 * 1024;

export type CustomCommand = {
	/** Matches the token grammar in slashTokens.ts. */
	readonly name: string;
	readonly description: string;
	readonly template: string;
	readonly source: 'user' | 'project';
	readonly filePath: string;
};

/** Turns `Code Review.md` into `code-review`. Undefined when nothing usable is left. */
export const commandNameOfFile = (fileName: string): string | undefined =>
	fileName.replace(/\.md$/i, '').toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^[-_]+|-+$/g, '').slice(0, 64) || undefined;

export const parseCommandFile = (fileName: string, content: string, at: Pick<CustomCommand, 'source' | 'filePath'>): CustomCommand | undefined => {
	const name = commandNameOfFile(fileName);
	const { meta, body } = parseSkillFrontmatter(content.replace(/^\uFEFF/, ''));
	if (!name || !body) {
		return undefined;
	}
	const firstLine = body.split('\n').map(l => l.replace(/^#+\s*/, '').trim()).find(l => l.length > 0) ?? '';
	return { name, description: (meta.description || firstLine).slice(0, 200), template: body, ...at };
};

let commands: ReadonlyMap<string, CustomCommand> = new Map();
const listeners = new Set<() => void>();

/** Later entries win, so pass user commands before project commands. */
export const setCustomCommands = (all: readonly CustomCommand[]): void => {
	commands = new Map(all.map(c => [c.name, c]));
	listeners.forEach(l => l());
};

export const onCustomCommandsChanged = (listener: () => void): () => void => {
	listeners.add(listener);
	return () => { listeners.delete(listener); };
};

export const listCustomCommands = (): CustomCommand[] => [...commands.values()].sort((a, b) => a.name.localeCompare(b.name));

export const getCustomCommand = (name: string): CustomCommand | undefined => commands.get(name);

/** The prompt for `/name`. A command from a file replaces the built-in one with the same name. */
export const getSlashCommandTemplate = (name: string): string | undefined => (commands.get(name) ?? getBuiltinCommand(name))?.template;
