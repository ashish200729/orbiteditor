/*---------------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------------*/

import { FileText } from 'lucide-react';
import type { SlashCategoryProvider } from '../types.js';
import { listCustomCommands } from '../../../../../../common/slashCommands/customCommands.js';

/** Commands from `.cursor/commands` and `.orbit/commands`, inserted as `/command` tokens. */
export const customCommandsProvider: SlashCategoryProvider = {
	id: 'customCommands',
	title: 'My commands',
	order: 0.5,
	getItems: () => listCustomCommands().map(c => ({
		id: `customCommands:${c.name}`,
		categoryId: 'customCommands' as const,
		name: c.name,
		detail: c.description,
		icon: FileText,
		insertsToken: { token: `/${c.name}` },
	})),
};
