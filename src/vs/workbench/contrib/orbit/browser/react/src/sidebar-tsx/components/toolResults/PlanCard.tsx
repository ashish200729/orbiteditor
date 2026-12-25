/*---------------------------------------------------------------------------------------------
 *  Copyright 2025 Glass Devtools, Inc. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------------*/

import React, { useEffect, useMemo, useState } from 'react';
import { ChevronRight, FolderDown, ListChecks } from 'lucide-react';
import { CollapsibleSection } from '../wrappers/CollapsibleSection.js';
import { URI } from '../../../../../../../../../base/common/uri.js';
import { IconAction } from '../../../markdown/IconAction.js';
import { EditToolCardWrapper } from '../editTool/EditToolCardWrapper.js';
import { ApprovalGhostButton } from '../toolApproval/ApprovalButton.js';
import { PlanTodoItem } from '../../../../../../common/toolsServiceTypes.js';
import { TodoItem } from '../../../../../../common/chatThreadServiceTypes.js';
import { TodoRow } from './todo/TodoRow.js';
import { PlanBuildButton } from '../../../plan-editor-tsx/PlanBuildButton.js';
import { useAccessor } from '../../../util/services.js';
import { ModelDropdown } from '../../../orbit-settings-tsx/ModelDropdown.js';
import '../../../styles.css';

const TODO_PREVIEW_ROWS = 3;

type PlanCardTodo = TodoItem & { content: string };

export const PlanCard = ({
	threadId,
	planName,
	overview,
	todos: initialTodos,
	planPath,
	isDraft,
}: {
	threadId: string;
	planName: string;
	overview: string;
	todos: PlanTodoItem[];
	planMarkdown?: string;
	planPath?: string;
	isDraft: boolean;
}) => {
	const accessor = useAccessor();
	const chatThreadService = accessor.get('IChatThreadService');
	const commandService = accessor.get('ICommandService');

	const [draftVersion, setDraftVersion] = useState(0);
	const [collapsed, setCollapsed] = useState(false);
	const [showAllTodos, setShowAllTodos] = useState(false);

	useEffect(() => {
		const disposable = chatThreadService.onDidChangeThreadPlanDraft(({ threadId: changedId }) => {
			if (changedId === threadId) setDraftVersion(v => v + 1);
		});
		return () => disposable.dispose();
	}, [chatThreadService, threadId]);

	useEffect(() => {
		const disposable = chatThreadService.onDidChangeThreadLinkedPlanPath(({ threadId: changedId }) => {
			if (changedId === threadId) setDraftVersion(v => v + 1);
		});
		return () => disposable.dispose();
	}, [chatThreadService, threadId]);

	const thread = chatThreadService.state.allThreads[threadId];
	const liveDraft = thread?.planDraft;
	const linkedPlanPath = thread?.linkedPlanPath;
	const savedPath = liveDraft?.savedPlanPath ?? planPath ?? linkedPlanPath;

	const displayTitle = liveDraft?.name ?? planName;
	const displayOverview = liveDraft?.overview ?? overview;

	const displayTodos = useMemo<PlanCardTodo[]>(() => {
		const base = liveDraft?.todos?.length ? liveDraft.todos : initialTodos;
		return base.map(t => ({
			...t,
			status: thread?.todoList?.find(td => td.id === t.id)?.status ?? 'pending',
		}));
	}, [liveDraft, initialTodos, thread?.todoList, draftVersion]);

	const isSaved = !!(savedPath && (!isDraft || liveDraft?.savedPlanPath));

	const displayFilename = useMemo(() => {
		if (savedPath) {
			const sep = savedPath.includes('/') ? '/' : '\\';
			return savedPath.split(sep).pop() ?? savedPath;
		}
		return isDraft ? 'Unsaved draft' : planName;
	}, [savedPath, isDraft, planName]);

	const visibleTodos = showAllTodos ? displayTodos : displayTodos.slice(0, TODO_PREVIEW_ROWS);
	const hasMoreTodos = displayTodos.length > TODO_PREVIEW_ROWS;
	const completedCount = displayTodos.filter(t => t.status === 'completed').length;

	const handleViewPlan = () => {
		if (savedPath) {
			commandService.executeCommand('vscode.open', URI.file(savedPath));
			return;
		}
		if (!isSaved && (isDraft || liveDraft)) {
			commandService.executeCommand('orbit.plan.openDraft', threadId);
		}
	};

	const handleSave = () => {
		commandService.executeCommand('orbit.plan.saveToWorkspace', threadId);
	};

	const handleBuild = () => {
		commandService.executeCommand('orbit.plan.buildFromDraft', threadId);
	};

	const hasOverview = !!displayOverview?.trim();
	const hasTodos = displayTodos.length > 0;
	const isEmpty = !hasOverview && !hasTodos;

	return (
		<EditToolCardWrapper>
			<div className='@@ot-card-header'>
				<button type='button' className='@@ot-shell-header' onClick={() => setCollapsed(v => !v)} aria-expanded={!collapsed} title={savedPath ?? displayTitle}>
					<ChevronRight size={12} className='@@ot-row-caret' aria-hidden />
					<ListChecks size={14} strokeWidth={1.75} className='shrink-0 opacity-70' aria-hidden />
					<span className='text-sm truncate min-w-0'>{displayFilename}</span>
				</button>
				{!isSaved && <IconAction Icon={FolderDown} label='Save to workspace' onClick={handleSave} />}
			</div>

			<CollapsibleSection isOpen={!collapsed} duration={0.15}>
				<div className='@@ot-plan'>
					<h3>{displayTitle}</h3>
					{hasOverview && <p className='line-clamp-2' title={displayOverview}>{displayOverview}</p>}
					{hasTodos && (
						<div>
							{visibleTodos.map(todo => <TodoRow key={todo.id} todo={todo} />)}
							<div className='flex items-center'>
								{hasMoreTodos && (
									<button type='button' className='@@ot-text-action' onClick={() => setShowAllTodos(v => !v)} aria-expanded={showAllTodos}>
										{showAllTodos ? 'Show less' : `Show all ${displayTodos.length} steps`}
									</button>
								)}
								<span className='@@ot-todo-count' aria-label={`${completedCount} of ${displayTodos.length} done`}>{completedCount}/{displayTodos.length}</span>
							</div>
						</div>
					)}
					{isEmpty && <p>This plan has no overview or steps yet. Open it to add some.</p>}
				</div>
				<div className='@@ot-approval'>
					<ApprovalGhostButton onClick={handleViewPlan} ariaLabel='View plan' title={savedPath ?? 'Open plan'}>View Plan</ApprovalGhostButton>
					<span className='flex-1' />
					<ModelDropdown featureName='Chat' className='text-xs' />
					<PlanBuildButton threadId={threadId} isDraft={isDraft} onBuild={handleBuild} />
				</div>
			</CollapsibleSection>
		</EditToolCardWrapper>
	);
};
