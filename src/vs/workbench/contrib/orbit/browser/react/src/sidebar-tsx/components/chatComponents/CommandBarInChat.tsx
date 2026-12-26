/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import React, { useEffect, useState } from 'react';
import { Check, ChevronRight, X } from 'lucide-react';
import { URI } from '../../../../../../../../../base/common/uri.js';
import type { ComputedDiff } from '../../../../../../common/editCodeServiceTypes.js';
import { useAccessor, useCommandBarState } from '../../../util/services.js';
import { getBasename, getRelative, voidOpenFileFn } from '../../utils/fileUtils.js';
import { sumDiffLines } from '../../utils/reviewStats.js';
import { VsCodeFileIcon } from '../../utils/fileIcons.js';
import { IconAction } from '../../../markdown/IconAction.js';
import { EditToolDiffStats } from '../editTool/EditToolDiffStats.js';
import { CollapsibleSection } from '../wrappers/CollapsibleSection.js';

type ReviewFile = { uri: URI; isStreaming: boolean; diffs: ComputedDiff[]; diffIdx: number | null };

/** The files the agent changed, above the composer, until each change is kept or undone. */
export const CommandBarInChat = () => {
	const accessor = useAccessor();
	const editCodeService = accessor.get('IEditCodeService');
	const commandBarService = accessor.get('IVoidCommandBarService');
	const { stateOfURI, sortedURIs } = useCommandBarState();
	const [isOpen, setIsOpen] = useState(false);

	const files: ReviewFile[] = sortedURIs.map(uri => {
		const state = stateOfURI[uri.fsPath];
		const diffs = (state?.sortedDiffIds ?? []).flatMap(id => editCodeService.diffOfId[id] ?? []);
		return { uri, isStreaming: !!state?.isStreaming, diffs, diffIdx: state?.diffIdx ?? null };
	});
	const isStreaming = files.some(file => file.isStreaming);
	const isEmpty = files.length === 0;

	useEffect(() => {
		if (isEmpty) {
			setIsOpen(false);
		}
	}, [isEmpty]);

	if (isEmpty) {
		return null;
	}

	const settle = (uris: URI[], behavior: 'accept' | 'reject') => {
		for (const uri of uris) {
			editCodeService.acceptOrRejectAllDiffAreas({ uri, removeCtrlKs: true, behavior, _addToHistory: true });
		}
	};

	/** Opens the next change: the next one in the open file, then the first one of the next file. */
	const review = () => {
		const active = files.findIndex(file => file.uri.fsPath === commandBarService.activeURI?.fsPath);
		const activeFile = files[active];
		const step = activeFile ? (activeFile.diffIdx ?? -1) + 1 : 0;
		const isInActive = !!activeFile && step < activeFile.diffs.length;
		const file = isInActive ? activeFile : files[(active + 1) % files.length];
		const diffIdx = isInActive ? step : 0;
		const line = file.diffs[diffIdx]?.startLine;
		voidOpenFileFn(file.uri, accessor, line ? [line, line] : undefined);
		commandBarService.setDiffIdx(file.uri, diffIdx);
	};

	const total = sumDiffLines(files.flatMap(file => file.diffs));
	const allUris = files.map(file => file.uri);

	return (
		<section className='@@ot-review' aria-label='Files changed by the agent'>
			<CollapsibleSection isOpen={isOpen} duration={0.15}>
				<ul className='@@ot-review-files'>
					{files.map(({ uri, isStreaming, diffs }) => {
						const stats = sumDiffLines(diffs);
						const name = getBasename(uri.fsPath);
						const relative = getRelative(uri, accessor) ?? '';
						const folder = relative.slice(0, -name.length).replace(/^[\\/]|[\\/]$/g, '');
						return (
							<li key={uri.fsPath} className='@@ot-review-file'>
								<button
									type='button'
									onClick={() => voidOpenFileFn(uri, accessor, diffs[0] ? [diffs[0].startLine, diffs[0].startLine] : undefined)}
									data-tooltip-id='void-tooltip'
									data-tooltip-content={relative}
									data-tooltip-place='top'
									data-tooltip-delay-show={600}
								>
									<VsCodeFileIcon uri={uri} size={14} />
									<span className='truncate'>{name}</span>
									{folder && <span className='@@ot-review-folder'>{folder}</span>}
									<EditToolDiffStats {...stats} />
								</button>
								<IconAction Icon={X} label={`Undo changes in ${name}`} disabled={isStreaming} onClick={() => settle([uri], 'reject')} />
								<IconAction Icon={Check} label={`Keep changes in ${name}`} disabled={isStreaming} onClick={() => settle([uri], 'accept')} />
							</li>
						);
					})}
				</ul>
			</CollapsibleSection>
			<div className='@@ot-review-bar'>
				<button type='button' className='@@ot-review-title' onClick={() => setIsOpen(v => !v)} aria-expanded={isOpen}>
					<ChevronRight size={12} className='@@ot-row-caret' aria-hidden />
					<span className='truncate'>{files.length} file{files.length === 1 ? '' : 's'}<span className='@@ot-review-word'> changed</span></span>
					<EditToolDiffStats {...total} />
				</button>
				{isStreaming
					? <span className='@@ot-review-status'>Editing…</span>
					: <>
						<button type='button' className='@@ot-text-action' onClick={() => settle(allUris, 'reject')}>Undo All</button>
						<button type='button' className='@@ot-text-action' onClick={() => settle(allUris, 'accept')}>Keep All</button>
						<button type='button' className='@@ot-text-action' data-primary='true' onClick={review}>Review</button>
					</>}
			</div>
		</section>
	);
};
