/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import { execFile } from 'child_process';
import { readdir, readFile } from 'fs/promises';
import { promisify } from 'util';
import { Event } from '../../../../base/common/event.js';
import { isLinux, isWindows } from '../../../../base/common/platform.js';
import { IServerChannel } from '../../../../base/parts/ipc/common/ipc.js';
import { descendantsOf } from '../common/shellToolHelpers.js';

const run = promisify(execFile);

/** Parent of every process. VS Code's `listProcesses` misses processes once the system reuses low pids. */
async function parentPids(): Promise<Map<number, number>> {
	const parents = new Map<number, number>();
	if (isLinux) {
		await Promise.all((await readdir('/proc')).filter(name => /^\d+$/.test(name)).map(async pid => {
			try {
				const stat = await readFile(`/proc/${pid}/stat`, 'utf8');
				// The command name is in parentheses and may contain anything: `pid (name) state ppid ...`
				parents.set(Number(pid), Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]));
			} catch { /* ended meanwhile */ }
		}));
		return parents;
	}
	const { stdout } = await run('ps', ['-ax', '-o', 'pid=,ppid=']);
	for (const line of stdout.split('\n')) {
		const [pid, ppid] = line.trim().split(/\s+/).map(Number);
		if (pid) { parents.set(pid, ppid); }
	}
	return parents;
}

/** Ends a shell together with everything it started, including programs that ignore Ctrl+C and hang-ups. */
export class ProcessTreeChannel implements IServerChannel {
	listen<T>(_: unknown, event: string): Event<T> {
		throw new Error(`Event not found: ${event}`);
	}

	async call<T>(_: unknown, command: string, arg?: unknown): Promise<T> {
		if ((command !== 'kill' && command !== 'killChildren') || typeof arg !== 'number' || !Number.isInteger(arg) || arg <= 1) {
			throw new Error(`Call not supported: ${command}`);
		}
		if (isWindows) {
			// Closing the terminal ends the shell. Its children need the whole-tree switch.
			await run('taskkill', ['/PID', String(arg), '/T', '/F']).catch(() => { /* already gone */ });
			return undefined as T;
		}
		const parents = await parentPids();
		// Only processes that Orbit started may be ended through this channel.
		if (!descendantsOf(process.pid, parents).includes(arg)) {
			return undefined as T;
		}
		for (const pid of [...descendantsOf(arg, parents), ...(command === 'kill' ? [arg] : [])]) {
			try { process.kill(pid, 'SIGKILL'); } catch { /* already gone */ }
		}
		return undefined as T;
	}
}
