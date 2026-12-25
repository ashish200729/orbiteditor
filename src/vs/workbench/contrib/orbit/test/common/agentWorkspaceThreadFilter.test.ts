/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import type { AgentWorkspaceConfig } from '../../common/agentProjectWorkspaceTypes.js';
import { filterThreadsByWorkspaceId } from '../../common/agentWorkspaceHelpers.js';

suite('agentWorkspaceThreadFilter', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	type Thread = { id: string; agentWorkspaceId?: string | null; messages?: unknown[] };

	const threads: Thread[] = [
		{ id: 'legacy', messages: [{ role: 'user' }] },
		{ id: 'no-repo', agentWorkspaceId: null, messages: [{ role: 'user' }] },
		{ id: 'ws-a-1', agentWorkspaceId: 'ws-a', messages: [{ role: 'user' }] },
		{ id: 'ws-a-2', agentWorkspaceId: 'ws-a', messages: [{ role: 'user' }] },
		{ id: 'ws-b-1', agentWorkspaceId: 'ws-b', messages: [{ role: 'user' }] },
		{ id: 'empty-ws-a', agentWorkspaceId: 'ws-a', messages: [] },
	];

	test('scoped to workspace A excludes other workspaces and unassigned', () => {
		const result = filterThreadsByWorkspaceId(threads, 'ws-a', 'scoped');
		assert.deepStrictEqual(result.map(t => t.id).sort(), ['empty-ws-a', 'ws-a-1', 'ws-a-2']);
	});

	test('scoped to No Repo (null) only includes explicit null', () => {
		const result = filterThreadsByWorkspaceId(threads, null, 'scoped');
		assert.deepStrictEqual(result.map(t => t.id), ['no-repo']);
	});

	test('unassigned includes only legacy (undefined), not explicit No Repo null', () => {
		const result = filterThreadsByWorkspaceId(threads, 'ws-a', 'unassigned');
		assert.deepStrictEqual(result.map(t => t.id), ['legacy']);
	});

	test('scoped lists a project and its worktrees together, from either side', () => {
		const ws = (id: string, parentWorkspaceId?: string): AgentWorkspaceConfig => ({
			id, name: id, folders: [], environment: 'local', createdAt: '', lastUsedAt: '',
			...parentWorkspaceId ? { worktree: { parentWorkspaceId, repoRoot: '/r', path: '/w', branch: 'orbit/x', baseBranch: null, baseCommit: 'c' } } : {},
		});
		const workspaces = { 'ws-a': ws('ws-a'), 'ws-b': ws('ws-b'), 'tree': ws('tree', 'ws-a') };
		const all = [...threads, { id: 'tree-1', agentWorkspaceId: 'tree' }];
		const expected = ['empty-ws-a', 'tree-1', 'ws-a-1', 'ws-a-2'];
		assert.deepStrictEqual(filterThreadsByWorkspaceId(all, 'ws-a', 'scoped', workspaces).map(t => t.id).sort(), expected);
		assert.deepStrictEqual(filterThreadsByWorkspaceId(all, 'tree', 'scoped', workspaces).map(t => t.id).sort(), expected);
	});

	test('all returns every project, but not the chats of the IDE window', () => {
		assert.deepStrictEqual(filterThreadsByWorkspaceId(threads, 'ws-a', 'all').map(t => t.id), threads.filter(t => t.id !== 'legacy').map(t => t.id));
	});
});
