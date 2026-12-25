/*---------------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------------*/

import { useEffect, useState } from 'react';
import { BUILTIN_COMMANDS } from '../../../../../common/slashCommands/builtinCommands.js';
import { listCustomCommands, onCustomCommandsChanged } from '../../../../../common/slashCommands/customCommands.js';
import { listSkills, onSkillsChanged } from '../../../../../common/skillRegistry.js';

const slashNames = () => new Set<string>([
	...BUILTIN_COMMANDS.map(c => c.name),
	...listCustomCommands().map(c => c.name),
	...listSkills().filter(s => s.enabled).map(s => s.name),
]);

/** Names that work as a `/token`: built-in commands, commands from files, and enabled skills. */
export const useSlashNames = (): Set<string> => {
	const [names, setNames] = useState(slashNames);
	useEffect(() => {
		const update = () => setNames(slashNames());
		const stop = [onSkillsChanged(update), onCustomCommandsChanged(update)];
		update();
		return () => stop.forEach(s => s());
	}, []);
	return names;
};
