/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import React, { useEffect, useRef, useState } from 'react';
import { ArrowRight, ChevronDown, ChevronLeft, ChevronRight, ChevronUp, Ellipsis } from 'lucide-react';
import { useAccessor, useCommandBarState, useIsDark } from '../util/services.js';
import { VoidCommandBarProps } from '../../../orbitCommandBarService.js';
import {
	VOID_GOTO_NEXT_DIFF_ACTION_ID,
	VOID_GOTO_PREV_DIFF_ACTION_ID,
	VOID_GOTO_NEXT_URI_ACTION_ID,
	VOID_GOTO_PREV_URI_ACTION_ID,
	VOID_ACCEPT_FILE_ACTION_ID,
	VOID_REJECT_FILE_ACTION_ID,
	VOID_ACCEPT_ALL_DIFFS_ACTION_ID,
	VOID_REJECT_ALL_DIFFS_ACTION_ID
} from '../../../actionIDs.js';

import '../styles.css';

// Styled by the .orbit-bar rules in media/void.css

const keepFocus = (e: React.MouseEvent) => e.preventDefault() // a click must not take the focus out of the editor

const IconButton = ({ icon: Icon, onClick, disabled, label, kbd, ...rest }: {
	icon: React.ElementType, onClick: () => void, disabled?: boolean, label: string, kbd?: string,
} & React.AriaAttributes) => (
	<button
		type='button'
		className='@@orbit-bar-icon'
		onMouseDown={keepFocus}
		onClick={onClick}
		disabled={disabled}
		aria-label={label}
		data-tooltip-id='void-tooltip'
		data-tooltip-content={kbd ? `${label} (${kbd})` : label}
		data-tooltip-delay-show={500}
		{...rest}
	>
		<Icon size={16} strokeWidth={1.75} />
	</button>
);

const TextButton = ({ text, kbd, onClick, primary }: { text: string, kbd?: string, onClick: () => void, primary?: boolean }) => (
	<button type='button' className={`@@orbit-bar-button ${primary ? '@@primary' : ''}`} onMouseDown={keepFocus} onClick={onClick}>
		<span>{text}</span>
		{kbd && <span className='@@orbit-bar-kbd'>{kbd}</span>}
	</button>
);

export const VoidCommandBarMain = ({ uri, editor }: VoidCommandBarProps) => {
	const isDark = useIsDark();
	return (
		<div className={`@@void-scope ${isDark ? 'dark' : ''}`}>
			<ReviewBar uri={uri} editor={editor} />
		</div>
	);
};

const ReviewBar = ({ uri, editor }: VoidCommandBarProps) => {
	const accessor = useAccessor();
	const editCodeService = accessor.get('IEditCodeService');
	const metricsService = accessor.get('IMetricsService');
	const commandBarService = accessor.get('IVoidCommandBarService');
	const keybindingService = accessor.get('IKeybindingService');

	const { stateOfURI, sortedURIs } = useCommandBarState();
	const [isMenuOpen, setIsMenuOpen] = useState(false);
	const barRef = useRef<HTMLDivElement | null>(null);

	const state = uri ? stateOfURI[uri.fsPath] : undefined;
	const hasDiffs = !!state?.sortedDiffIds.length;

	// a file that was just opened starts at its first change. One that was scrolled before stays where it was
	useEffect(() => {
		if (!hasDiffs) return;
		const timeoutId = setTimeout(() => {
			const position = editor.getPosition();
			if (editor.getScrollTop() === 0 && position?.lineNumber === 1 && position.column === 1 && !editor.hasTextFocus()) commandBarService.goToDiffIdx(0);
		}, 50);
		return () => clearTimeout(timeoutId);
	}, [uri?.toString()]);

	useEffect(() => {
		if (!isMenuOpen) return;
		const doc = barRef.current?.ownerDocument ?? document;
		const onDown = (e: MouseEvent) => { if (!barRef.current?.contains(e.target as Node)) setIsMenuOpen(false) };
		const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setIsMenuOpen(false) };
		doc.addEventListener('mousedown', onDown, true);
		doc.addEventListener('keydown', onKey, true);
		return () => { doc.removeEventListener('mousedown', onDown, true); doc.removeEventListener('keydown', onKey, true) };
	}, [isMenuOpen]);

	if (!uri || sortedURIs.length === 0) return null;

	const kbd = (id: string) => editCodeService.processRawKeybindingText(keybindingService.lookupKeybinding(id)?.getLabel() ?? '');

	const settleFile = (behavior: 'accept' | 'reject') => {
		editCodeService.acceptOrRejectAllDiffAreas({ uri, behavior, removeCtrlKs: false });
		metricsService.capture(behavior === 'accept' ? 'Accept File' : 'Reject File', {});
	};
	const settleAll = (behavior: 'accept' | 'reject') => {
		setIsMenuOpen(false);
		commandBarService.acceptOrRejectAllFiles({ behavior });
		metricsService.capture(behavior === 'accept' ? 'Accept All' : 'Reject All', {});
	};
	const goToDiff = (step: 1 | -1) => commandBarService.goToDiffIdx(commandBarService.getNextDiffIdx(step));
	const goToFile = (step: 1 | -1) => commandBarService.goToURIIdx(commandBarService.getNextUriIdx(step));

	if (!state) {
		return <div className='@@orbit-bar' role='toolbar' aria-label='AI changes'>
			<span className='@@orbit-bar-text'>{sortedURIs.length === 1 ? '1 file with changes' : `${sortedURIs.length} files with changes`}</span>
			<button type='button' className='@@orbit-bar-button' onMouseDown={keepFocus} onClick={() => goToFile(1)}>
				<span>Review{sortedURIs.length === 1 ? '' : ' next file'}</span><ArrowRight size={14} />
			</button>
		</div>;
	}

	if (state.isStreaming) {
		return <div className='@@orbit-bar' role='toolbar' aria-label='AI changes'>
			<span className='@@codicon @@codicon-loading @@codicon-modifier-spin' />
			<span className='@@orbit-bar-text'>Writing changes</span>
			<TextButton text='Stop' onClick={() => editCodeService.interruptURIStreaming({ uri })} />
		</div>;
	}

	if (!hasDiffs) return null;
	const numDiffs = state.sortedDiffIds.length;
	const fileIdx = sortedURIs.findIndex(u => u.fsPath === uri.fsPath);

	return (
		<div ref={barRef} className='@@orbit-bar' role='toolbar' aria-label='AI changes'>
			{numDiffs > 1 && <>
				<IconButton icon={ChevronUp} label='Previous change' kbd={kbd(VOID_GOTO_PREV_DIFF_ACTION_ID)} onClick={() => goToDiff(-1)} />
				<span className='@@orbit-bar-count' aria-live='polite'>{(state.diffIdx ?? 0) + 1} of {numDiffs}</span>
				<IconButton icon={ChevronDown} label='Next change' kbd={kbd(VOID_GOTO_NEXT_DIFF_ACTION_ID)} onClick={() => goToDiff(1)} />
			</>}

			<TextButton text='Undo File' kbd={kbd(VOID_REJECT_FILE_ACTION_ID)} onClick={() => settleFile('reject')} />
			<TextButton text='Keep File' kbd={kbd(VOID_ACCEPT_FILE_ACTION_ID)} onClick={() => settleFile('accept')} primary />

			{sortedURIs.length > 1 && <>
				<IconButton icon={ChevronLeft} label='Previous file with changes' kbd={kbd(VOID_GOTO_PREV_URI_ACTION_ID)} onClick={() => goToFile(-1)} />
				<span className='@@orbit-bar-count'>{fileIdx + 1} of {sortedURIs.length}<span className='@@orbit-bar-wide'> files</span></span>
				<IconButton icon={ChevronRight} label='Next file with changes' kbd={kbd(VOID_GOTO_NEXT_URI_ACTION_ID)} onClick={() => goToFile(1)} />
				<IconButton icon={Ellipsis} label='All files' onClick={() => setIsMenuOpen(o => !o)} aria-haspopup='menu' aria-expanded={isMenuOpen} />
			</>}

			{isMenuOpen && sortedURIs.length > 1 && <div className='@@orbit-bar-menu' role='menu'>
				{([['Keep all files', 'accept', VOID_ACCEPT_ALL_DIFFS_ACTION_ID], ['Undo all files', 'reject', VOID_REJECT_ALL_DIFFS_ACTION_ID]] as const).map(([text, behavior, id]) =>
					<button key={id} type='button' role='menuitem' onMouseDown={keepFocus} onClick={() => settleAll(behavior)}>
						<span>{text}</span><span className='@@orbit-bar-kbd'>{kbd(id)}</span>
					</button>
				)}
			</div>}
		</div>
	);
};
