/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import { Event } from '../../../../base/common/event.js';
import { IServerChannel } from '../../../../base/parts/ipc/common/ipc.js';
import { listProcesses } from '../../../../base/node/ps.js';
import { ProcessItem } from '../../../../base/common/processes.js';

/** Ends a shell together with everything it started, including programs that ignore Ctrl+C and hang-ups. */
export class ProcessTreeChannel implements IServerChannel {
	listen<T>(_: unknown, event: string): Event<T> {
		throw new Error(`Event not found: ${event}`);
	}

	async call<T>(_: unknown, command: string, arg?: unknown): Promise<T> {
		if ((command !== 'kill' && command !== 'killChildren') || typeof arg !== 'number' || !Number.isInteger(arg) || arg <= 1 || arg === process.pid) {
			throw new Error(`Call not supported: ${command}`);
		}
		// Only processes that Orbit started may be ended through this channel.
		const target = findProcess(await listProcesses(process.pid), arg);
		if (!target) {
			return undefined as T;
		}
		const pids: number[] = [];
		const collect = (item: ProcessItem) => {
			item.children?.forEach(collect);
			if (command === 'kill' || item !== target) { pids.push(item.pid); } // children first, so that a parent cannot restart them
		};
		collect(target);
		for (const pid of pids) {
			try { process.kill(pid, 'SIGKILL'); } catch { /* already gone */ }
		}
		return undefined as T;
	}
}

function findProcess(item: ProcessItem, pid: number): ProcessItem | undefined {
	if (item.pid === pid) {
		return item;
	}
	for (const child of item.children ?? []) {
		const found = findProcess(child, pid);
		if (found) { return found; }
	}
	return undefined;
}
