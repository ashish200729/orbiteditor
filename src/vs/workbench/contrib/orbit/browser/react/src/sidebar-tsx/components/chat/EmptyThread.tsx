/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import { useEffect, useMemo, useState } from 'react';
import type { StagingSelectionItem } from '../../../../../../common/chatThreadServiceTypes.js';
import { chatTouchesFolders } from '../../../../../../common/chatThreadHelpers.js';
import { allProblemsItem, formatAge, MentionContext, MentionItem, otherThreads, projectProblems, titleOfThread, uncommittedChangesItem } from '../../../util/mentionMenu/mentionSources.js';
import { useAccessor, useChatThreadsState } from '../../../util/services.js';

type Suggestion = { text: string; attach?: MentionItem };

/** Under the message box of a new chat: recent chats of this project and a few prompts that fit its current state. Nothing without a folder. */
export const EmptyThread = ({ threadId, inAgentWindow, onUsePrompt }: {
	threadId: string;
	inAgentWindow: boolean;
	onUsePrompt: (text: string, attachment: StagingSelectionItem | null) => void;
}) => {
	const accessor = useAccessor();
	const chatThreadService = accessor.get('IChatThreadService');
	const { allThreads } = useChatThreadsState();
	const ctx = useMemo((): MentionContext => ({ accessor, threadId, folders: chatThreadService.getFolderUrisForThread(threadId), cacheKey: '' }),
		// eslint-disable-next-line react-hooks/exhaustive-deps
		[threadId, chatThreadService, allThreads[threadId]?.agentWorkspaceId]);

	const recent = useMemo(() => ctx.folders.length === 0 ? [] : otherThreads(ctx)
		.filter(thread => thread.agentWorkspaceId !== undefined || chatTouchesFolders(thread.messages, ctx.folders))
		.slice(0, 4),
		// eslint-disable-next-line react-hooks/exhaustive-deps
		[ctx, allThreads]);

	const [changedFiles, setChangedFiles] = useState(0);
	const [problems, setProblems] = useState(() => projectProblems(ctx));
	useEffect(() => {
		const git = accessor.get('IAgentGitService');
		let isCurrent = true;
		const refresh = async () => {
			const folder = ctx.folders[0];
			const root = folder ? await git.resolveRepoRootFromPath(folder.fsPath).catch(() => null) : null;
			const files = root ? (await git.getStatus(root).catch(() => null))?.files.length ?? 0 : 0;
			if (isCurrent) setChangedFiles(files);
		};
		void refresh();
		const gitListener = git.onDidChange(() => { void refresh(); });
		setProblems(projectProblems(ctx));
		const markerListener = accessor.get('IMarkerService').onMarkerChanged(() => setProblems(projectProblems(ctx)));
		return () => { isCurrent = false; gitListener.dispose(); markerListener.dispose(); };
	}, [accessor, ctx]);

	if (ctx.folders.length === 0) return null;

	const suggestions: Suggestion[] = [
		...(changedFiles ? [{ text: 'Review my uncommitted changes', attach: uncommittedChangesItem(ctx) }] : []),
		...(problems.length ? [{ text: `Fix the ${problems.length === 1 ? 'problem' : `${problems.length} problems`} in this project`, attach: allProblemsItem(ctx, problems) }] : []),
		{ text: 'Explain how this project is structured' },
	];

	const use = async ({ text, attach }: Suggestion) => {
		const picked = await attach?.pick?.();
		onUsePrompt(text, picked && 'selection' in picked ? picked.selection : null);
	};

	return <div className='@@orbit-empty'>
		{recent.length > 0 && <section aria-label='Recent chats'>
			<h2 className='@@orbit-empty-heading'>Recent chats</h2>
			{recent.map(thread => <button key={thread.id} type='button' className='@@orbit-empty-row' title={titleOfThread(thread)} onClick={() => chatThreadService.switchToThread(thread.id, { inAgentWindow })}>
				<span className='truncate'>{titleOfThread(thread)}</span>
				<span className='@@orbit-empty-age'>{formatAge(thread.lastModified)}</span>
			</button>)}
		</section>}
		<section aria-label='Suggestions'>
			<h2 className='@@orbit-empty-heading'>Try</h2>
			{suggestions.map(suggestion => <button key={suggestion.text} type='button' className='@@orbit-empty-row' onClick={() => { void use(suggestion); }}>
				<span className='truncate'>{suggestion.text}</span>
			</button>)}
		</section>
	</div>;
};
