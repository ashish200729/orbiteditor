/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import { TodoItem } from './chatThreadServiceTypes.js';
import { mergeChecklist, readChecklist } from './planChecklist.js';
import { syncPlanStatus } from './planTemplate.js';
import { normalizeTodoList } from './todoToolHelpers.js';
export { syncPlanChecklistToThreadTodos } from './planDraftHelpers.js';

export const PLAN_SYNC_MAX_FAILURES = 3;

/**
 * Merges the thread's todos into the plan file and updates the plan status. `base` is the list at the last sync, so
 * steps the user or a plan tool added, checked off or removed since then survive.
 */
export function buildPlanContentFromTodos(planContent: string, todos: readonly TodoItem[], base: readonly TodoItem[] = readChecklist(planContent)): string {
	return syncPlanStatus(mergeChecklist(planContent, base, normalizeTodoList(todos)));
}

export function shouldNotifyPlanSyncFailure(failureCount: number): boolean {
	return failureCount >= PLAN_SYNC_MAX_FAILURES;
}

/**
 * Decision helper for the per-thread sync-failure notification. Returns true the
 * first time a streak reaches the threshold, and false thereafter until the
 * streak resets — so we notify once per failure streak instead of spamming on
 * every subsequent failing sync.
 *
 * Pure / unit-testable: callers own the persisted state.
 *
 * @param failureCount current consecutive failure count for this thread
 * @param alreadyNotifiedThisStreak whether we already surfaced the notification
 *        for the current failure streak (reset to false by the caller on a
 *        successful sync)
 */
export function shouldNotifyPlanSyncFailureOnce(failureCount: number, alreadyNotifiedThisStreak: boolean): boolean {
	return shouldNotifyPlanSyncFailure(failureCount) && !alreadyNotifiedThisStreak;
}

/**
 * Safety-net predicate for the todo-id reconciliation fix. Returns true when the
 * incoming thread todo ids have zero overlap with the ids currently persisted in
 * the plan file's checklist — a strong signal that the agent ignored the
 * reuse-id instruction and wholesale-replaced the list with free-form ids.
 *
 * Pure / unit-testable. Never used to discard the LLM's intent; callers always
 * write the incoming list and only use the return value to decide whether to
 * surface a "review the plan file" notification.
 *
 * @param planChecklistIds ids currently in the plan file's checklist section
 * @param incomingTodos the thread's current todos (about to be written)
 */
export function isFullTodoIdTurnover(planChecklistIds: readonly string[], incomingTodos: readonly TodoItem[]): boolean {
	if (planChecklistIds.length === 0 || incomingTodos.length === 0) {
		return false;
	}
	const onDiskSet = new Set(planChecklistIds);
	for (const todo of incomingTodos) {
		if (onDiskSet.has(todo.id)) {
			return false;
		}
	}
	return true;
}
