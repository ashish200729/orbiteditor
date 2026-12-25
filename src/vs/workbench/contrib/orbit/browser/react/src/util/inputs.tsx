/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import React, { forwardRef, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { IDisposable } from '../../../../../../../base/common/lifecycle.js';

import { CodeEditorWidget } from '../../../../../../../editor/browser/widget/codeEditor/codeEditorWidget.js'
import { useAccessor } from './services.js';
import { ITextModel } from '../../../../../../../editor/common/model.js';
import { CodeDataTransfers, containsDragType, extractEditorsDropData } from '../../../../../../../platform/dnd/browser/dnd.js';
import { DataTransfers } from '../../../../../../../base/browser/dnd.js';
import { asCssVariable } from '../../../../../../../platform/theme/common/colorUtils.js';
import { inputBackground, inputForeground } from '../../../../../../../platform/theme/common/colorRegistry.js';
import { URI } from '../../../../../../../base/common/uri.js';
import { Check, ChevronDown, LucideIcon } from 'lucide-react';
import { StagingSelectionItem } from '../../../../common/chatThreadServiceTypes.js';
import { DiffEditorWidget } from '../../../../../../../editor/browser/widget/diffEditor/diffEditorWidget.js';
import { extractSearchReplaceBlocks, ExtractedSearchReplaceBlock } from '../../../../common/helpers/extractCodeFromResult.js';
import { detectLanguage } from '../../../../common/helpers/languageHelpers.js';
import { mentionTriggerIndex, scoreMention } from '../../../../common/mentionSearch.js';
import { slashTokenRegex } from '../../../../common/slashCommands/slashTokens.js';
import { focusInConnectedWindow, getConnectedDocument } from './helpers.js';
import { useAnchoredMenu, useScrollIntoView } from './anchoredMenu.js';
import { replaceTextareaRange } from './textareaEdit.js';
import { useMentionMenu } from './mentionMenu/useMentionMenu.js';
import { MentionMenuPopup } from './mentionMenu/MentionMenuPopup.js';
import { useSlashMenu } from './slashMenu/useSlashMenu.js';
import { SlashMenuPopup } from './slashMenu/SlashMenuPopup.js';
import { HighlightOverlay } from './slashMenu/HighlightOverlay.js';
import { VOID_CHAT_TEXTAREA_SLASH_MIRROR } from './slashMenu/cssClasses.js';
import './slashMenu/index.js'; // registers the built-in slash categories


// type guard
const isConstructor = (f: any)
	: f is { new(...params: any[]): any } => {
	return !!f.prototype && f.prototype.constructor === f;
}

export const WidgetComponent = <CtorParams extends any[], Instance>({ ctor, propsFn, dispose, onCreateInstance, children, className }
	: {
		ctor: { new(...params: CtorParams): Instance } | ((container: HTMLDivElement) => Instance),
		propsFn: (container: HTMLDivElement) => CtorParams, // unused if fn
		onCreateInstance: (instance: Instance) => IDisposable[],
		dispose: (instance: Instance) => void,
		children?: React.ReactNode,
		className?: string
	}
) => {
	const containerRef = useRef<HTMLDivElement | null>(null);

	useEffect(() => {
		const instance = isConstructor(ctor) ? new ctor(...propsFn(containerRef.current!)) : ctor(containerRef.current!)
		const disposables = onCreateInstance(instance);
		return () => {
			disposables.forEach(d => d.dispose());
			dispose(instance)
		}
	}, [ctor, propsFn, dispose, onCreateInstance, containerRef])

	return <div ref={containerRef} className={className === undefined ? `w-full` : className}>{children}</div>
}

export type TextAreaFns = { setValue: (v: string) => void, insertText: (v: string) => void, enable: () => void, disable: () => void }
type InputBox2Props = {
	initValue?: string | null;
	placeholder: string;
	multiline: boolean;
	enableAtToMention?: boolean;
	enableSlashCommands?: boolean;
	fnsRef?: { current: null | TextAreaFns };
	className?: string;
	onChangeText?: (value: string) => void;
	onKeyDown?: (e: React.KeyboardEvent<HTMLTextAreaElement>) => void;
	onFocus?: (e: React.FocusEvent<HTMLTextAreaElement>) => void;
	onBlur?: (e: React.FocusEvent<HTMLTextAreaElement>) => void;
	onPaste?: (e: React.ClipboardEvent<HTMLTextAreaElement>) => void;
	onDragEnter?: (e: React.DragEvent<HTMLTextAreaElement>) => void;
	onDragOver?: (e: React.DragEvent<HTMLTextAreaElement>) => void;
	onDragLeave?: (e: React.DragEvent<HTMLTextAreaElement>) => void;
	onDrop?: (e: React.DragEvent<HTMLTextAreaElement>) => void;
	ariaLabel?: string;
	/** Identifies the primary thread composer across independently mounted chat surfaces. */
	isThreadComposer?: boolean;
	threadId?: string;
	composerSurface?: 'ide' | 'agent-main' | 'agent-side';
}

/** Dragged text is left to the browser, which drops it at the caret. */
const isFileDrag = (e: React.DragEvent) => containsDragType(e.nativeEvent, DataTransfers.FILES, DataTransfers.RESOURCES, CodeDataTransfers.EDITORS, CodeDataTransfers.FILES)

export const VoidInputBox2 = forwardRef<HTMLTextAreaElement, InputBox2Props>(function VoidInputBox2(props, forwardedRef) {
	const { initValue, placeholder, multiline, enableAtToMention, enableSlashCommands, className, isThreadComposer, threadId, composerSurface } = props

	const accessor = useAccessor()
	const chatThreadService = accessor.get('IChatThreadService')
	const textAreaRef = useRef<HTMLTextAreaElement | null>(null)
	const [isEnabled, setEnabled] = useState(true)

	// The callbacks below are called with the newest props without being rebuilt, so the text box keeps its ref and its focus.
	const latest = useRef({ props, forwardedRef })
	latest.current = { props, forwardedRef }

	const addStagingSelection = useCallback((selection: StagingSelectionItem) => {
		if (threadId) chatThreadService.addThreadStagingSelection(threadId, selection)
		else chatThreadService.addNewStagingSelection(selection)
	}, [chatThreadService, threadId])
	const isStaged = useCallback((selection: StagingSelectionItem) => {
		const thread = threadId ? chatThreadService.getThread(threadId) : chatThreadService.getCurrentThread()
		if (!thread) return false
		const idx = thread.state.focusedMessageIdx
		const staged = idx === undefined ? thread.state.stagingSelections : chatThreadService.getThreadMessageState(thread.id, idx).stagingSelections
		return staged.includes(selection)
	}, [chatThreadService, threadId])

	const mention = useMentionMenu({ accessor, enabled: !!enableAtToMention, textAreaRef, threadId, addSelection: addStagingSelection, isStaged })
	const slash = useSlashMenu({ accessor, enabled: !!enableSlashCommands, textAreaRef, threadId, composerSurface })

	// The text box owns its text. Only text with a `/token` needs the painted overlay, so ordinary typing renders nothing.
	const mirrorOf = (text: string) => enableSlashCommands && text.includes('/') && slashTokenRegex().test(text) ? text : null
	const [mirrorText, setMirrorText] = useState<string | null>(() => mirrorOf(initValue ?? ''))
	/** What we last told the parent, to recognize our own text when it comes back as `initValue`. */
	const reported = useRef<string[]>([])
	const textChanged = (text: string) => {
		setMirrorText(mirrorOf(text))
		reported.current = [...reported.current.slice(-20), text]
		latest.current.props.onChangeText?.(text)
	}
	const textChangedRef = useRef(textChanged)
	textChangedRef.current = textChanged

	const setValue = useCallback((text: string) => {
		const r = textAreaRef.current
		if (!r || r.value === text) return
		r.value = text
		textChangedRef.current(text)
	}, [])

	const fns: TextAreaFns = useMemo(() => ({
		setValue,
		insertText: text => {
			const r = textAreaRef.current
			if (r) replaceTextareaRange(r, r.selectionStart, r.selectionEnd, text)
		},
		enable: () => { setEnabled(true) },
		disable: () => { setEnabled(false) },
	}), [setValue])

	const setTextArea = useCallback((r: HTMLTextAreaElement | null) => {
		textAreaRef.current = r
		const { props: { fnsRef }, forwardedRef } = latest.current
		if (fnsRef) fnsRef.current = r ? fns : null
		if (typeof forwardedRef === 'function') forwardedRef(r)
		else if (forwardedRef) forwardedRef.current = r
	}, [fns])

	// Settings pass their saved value back as `initValue` a moment after each keystroke. Applying that echo
	// would undo whatever was typed in between, so only a value that did not come from here is applied.
	const appliedInitValue = useRef(initValue)
	useEffect(() => {
		const r = textAreaRef.current
		if (appliedInitValue.current === initValue || !r) return
		appliedInitValue.current = initValue
		const text = initValue ?? ''
		if (r.value === text || (getConnectedDocument(r).activeElement === r && reported.current.includes(text))) return
		r.value = text
		setMirrorText(enableSlashCommands && slashTokenRegex().test(text) ? text : null)
	}, [initValue, enableSlashCommands])

	const onInput = (e: React.FormEvent<HTMLTextAreaElement>) => {
		const { value, selectionStart: caret, selectionEnd } = e.currentTarget
		if (mention.isOpen) { mention.sync(); return }
		if (slash.isOpen) { slash.syncFromTextarea(); return }
		const { isComposing, inputType } = e.nativeEvent as InputEvent
		if (isComposing || caret !== selectionEnd || caret === 0 || inputType?.startsWith('delete') || inputType?.startsWith('history')) return
		if (enableSlashCommands && value[caret - 1] === '/' && slash.canTriggerAtCaret(value, caret)) slash.open(caret - 1)
		else if (enableAtToMention && value[caret - 1] === '@' && mentionTriggerIndex(value, caret) === caret - 1) mention.open(caret - 1)
	}

	const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
		// While an input method is composing, every key belongs to it. Enter accepts a candidate; it must not send.
		if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return
		if (slash.isOpen && slash.onMenuKeyDown(e)) return
		if (mention.isOpen && mention.onKeyDown(e)) return

		// Backspace at the very start takes away attachments, last one first.
		if (e.key === 'Backspace' && enableAtToMention && e.currentTarget.selectionStart === 0 && e.currentTarget.selectionEnd === 0) {
			const count = e.metaKey || e.ctrlKey ? Number.MAX_SAFE_INTEGER : 1
			if (threadId) chatThreadService.popThreadStagingSelections(threadId, count)
			else chatThreadService.popStagingSelections(count)
			return
		}
		if (e.key === 'Enter' && !(e.shiftKey && multiline)) e.preventDefault()
		props.onKeyDown?.(e)
	}

	const onDrop = (e: React.DragEvent<HTMLTextAreaElement>) => {
		if (!isFileDrag(e)) return
		e.preventDefault()
		e.stopPropagation()
		const fileService = accessor.get('IFileService')
		const languageService = accessor.get('ILanguageService')
		for (const { resource: uri } of extractEditorsDropData(e.nativeEvent)) {
			// Dropped pictures become image attachments, which the owner of this box handles.
			if (!uri || (e.dataTransfer.files.length > 0 && /\.(png|jpe?g|gif|webp|bmp)$/i.test(uri.path))) continue
			fileService.stat(uri).then(stat => addStagingSelection(stat.isDirectory
				? { type: 'Folder', uri }
				: { type: 'File', uri, language: languageService.guessLanguageIdByFilepathOrFirstLine(uri) || '', state: { wasAddedAsCurrentFile: false } }
			), () => { /* gone, or not a file: nothing to attach */ })
		}
		props.onDrop?.(e)
	}

	const onDrag = (handler: ((e: React.DragEvent<HTMLTextAreaElement>) => void) | undefined) => (e: React.DragEvent<HTMLTextAreaElement>) => {
		if (!isFileDrag(e)) return
		e.preventDefault()
		e.stopPropagation()
		handler?.(e)
	}

	const isMirrored = mirrorText !== null
	const isMenuOpen = mention.isOpen || slash.isOpen
	return <>
		{/* `contents` keeps the wrapper out of the layout when there is no overlay to position. */}
		<div className={enableSlashCommands ? 'relative w-full' : 'contents'}>
			{isMirrored && <HighlightOverlay textareaRef={textAreaRef} text={mirrorText} mirrorClassName='text-void-fg-1' />}
			<textarea
				ref={setTextArea}
				data-orbit-thread-composer={isThreadComposer ? 'true' : undefined}
				data-orbit-thread-id={threadId}
				className={`@@void-chat-textarea w-full resize-none overflow-y-auto placeholder:text-void-fg-3 ${enableSlashCommands ? '@@orbit-composer-textarea' : ''} ${isMirrored ? `${VOID_CHAT_TEXTAREA_SLASH_MIRROR} relative z-[1]` : 'text-void-fg-1'} ${className ?? ''}`}
				style={{
					background: enableSlashCommands ? 'transparent' : asCssVariable(inputBackground),
					...(isMirrored ? { color: 'transparent', WebkitTextFillColor: 'transparent' } : { color: asCssVariable(inputForeground) }),
					caretColor: asCssVariable(inputForeground),
				}}
				rows={1}
				defaultValue={initValue ?? undefined}
				placeholder={placeholder}
				aria-label={props.ariaLabel ?? placeholder}
				aria-expanded={enableAtToMention || enableSlashCommands ? isMenuOpen : undefined}
				disabled={!isEnabled}
				onFocus={props.onFocus}
				onBlur={props.onBlur}
				onPaste={props.onPaste}
				onInput={onInput}
				onChange={e => { textChanged(e.currentTarget.value) }}
				onSelect={() => { if (mention.isOpen) mention.sync(); else if (slash.isOpen) slash.syncFromTextarea() }}
				onKeyDown={onKeyDown}
				onDragEnter={onDrag(props.onDragEnter)}
				onDragOver={onDrag(props.onDragOver)}
				onDragLeave={props.onDragLeave}
				onDrop={onDrop}
			/>
		</div>
		{slash.isOpen && <SlashMenuPopup slash={slash} />}
		{mention.isOpen && <MentionMenuPopup menu={mention} />}
	</>
})


export const VoidSimpleInputBox = ({ value, onChangeValue, placeholder, className, disabled, passwordBlur, compact, ...inputProps }: {
	value: string;
	onChangeValue: (value: string) => void;
	placeholder: string;
	className?: string;
	disabled?: boolean;
	compact?: boolean;
	passwordBlur?: boolean;
} & React.InputHTMLAttributes<HTMLInputElement>) => {
	const { style: inputStyle, ...restInputProps } = inputProps;
	// Create a ref for the input element to maintain the same DOM node between renders
	const inputRef = useRef<HTMLInputElement>(null);

	// Track if we need to restore selection
	const selectionRef = useRef<{ start: number | null, end: number | null }>({
		start: null,
		end: null
	});

	// Handle value changes without recreating the input
	useEffect(() => {
		const input = inputRef.current;
		if (input && input.value !== value) {
			// Store current selection positions
			selectionRef.current.start = input.selectionStart;
			selectionRef.current.end = input.selectionEnd;

			// Update the value
			input.value = value;

			// Restore selection if we had it before
			if (selectionRef.current.start !== null && selectionRef.current.end !== null) {
				input.setSelectionRange(selectionRef.current.start, selectionRef.current.end);
			}
		}
	}, [value]);

	const handleChange = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
		onChangeValue(e.target.value);
	}, [onChangeValue]);

	return (
		<input
			ref={inputRef}
			defaultValue={value} // Use defaultValue instead of value to avoid recreation
			onChange={handleChange}
			placeholder={placeholder}
			disabled={disabled}
			className={`w-full resize-none text-void-fg-1 placeholder:text-void-fg-3
				${compact ? 'py-1 px-2' : 'py-2 px-4 '}
				rounded
				${disabled ? 'opacity-50 cursor-not-allowed' : ''}
				${className}`}
			style={{
				background: asCssVariable(inputBackground),
				color: asCssVariable(inputForeground),
				border: '1px solid var(--void-border-2)',
				outline: 'none',
				...inputStyle,
				...(passwordBlur ? { WebkitTextSecurity: 'disc' } : {}),
			}}
			{...restInputProps}
			type={undefined} // VS Code is doing some annoyingness that breaks paste if this is defined
		/>
	);
};


export const VoidSwitch = ({
	value,
	onChange,
	size = 'md',
	disabled = false,
	...props
}: {
	value: boolean;
	onChange: (value: boolean) => void;
	disabled?: boolean;
	size?: 'xxs' | 'xs' | 'sm' | 'sm+' | 'md';
	'aria-label'?: string;
	'aria-labelledby'?: string;
}) => {
	const [trackHeight, trackWidth] = { xxs: [12, 20], xs: [16, 28], sm: [20, 36], 'sm+': [20, 40], md: [24, 44] }[size]
	const thumb = trackHeight - 4
	return <button
		type='button'
		role='switch'
		aria-checked={value}
		disabled={disabled}
		{...props}
		className={`@@orbit-switch ${value ? '@@orbit-switch--on' : ''}`}
		style={{ width: trackWidth, height: trackHeight }}
		onClick={() => onChange(!value)}
	>
		<span style={{ width: thumb, height: thumb, transform: value ? `translateX(${trackWidth - thumb - 4}px)` : undefined }} />
	</button>
};


export const VoidCustomDropdownBox = <T extends NonNullable<any>>({
	options,
	selectedOption,
	onChangeOption,
	getOptionDropdownName,
	getOptionDropdownDetail,
	getOptionDisplayName,
	getOptionsEqual,
	className,
	arrowTouchesText = true,
	matchInputWidth = false,
	gapPx = 4,
	renderOption,
	opacity = 70,
	getOptionIcon,
	showCheckmarkOnSelected = false,
	searchable = false,
	highlightSelectedBg = true,
	searchPlaceholder = 'Search…',
	searchEmptyLabel = 'No matches',
	isOptionDisabled,
	ariaLabel,
	hint,
}: {
	options: T[];
	selectedOption: T | undefined;
	onChangeOption: (newValue: T) => void;
	getOptionDropdownName: (option: T) => string;
	/** One line under the name. */
	getOptionDropdownDetail?: (option: T) => string;
	getOptionDisplayName: (option: T) => string;
	getOptionsEqual: (a: T, b: T) => boolean;
	className?: string;
	arrowTouchesText?: boolean;
	matchInputWidth?: boolean;
	gapPx?: number;
	/** @deprecated Menus line up with their button. */
	offsetPx?: number;
	renderOption?: (option: T, isSelected: boolean) => React.ReactNode;
	opacity?: number;
	getOptionIcon?: (option: T) => LucideIcon;
	showCheckmarkOnSelected?: boolean;
	searchable?: boolean;
	highlightSelectedBg?: boolean;
	searchPlaceholder?: string;
	/** Shown when the search filter matches nothing. Defaults to a generic label — set it per dropdown. */
	searchEmptyLabel?: string;
	isOptionDisabled?: (option: T) => boolean;
	ariaLabel?: string;
	/** Shown at the bottom of the menu, e.g. a keyboard shortcut. */
	hint?: React.ReactNode;
}) => {
	const [isOpen, setIsOpen] = useState(false);
	const [searchQuery, setSearchQuery] = useState('');
	const [activeIdx, setActiveIdx] = useState(0);
	const buttonRef = useRef<HTMLButtonElement | null>(null);
	const listRef = useRef<HTMLDivElement | null>(null);
	const listId = useId();

	const close = useCallback((refocus = false) => {
		setIsOpen(false);
		if (refocus) focusInConnectedWindow(buttonRef.current);
	}, []);
	const placement = useAnchoredMenu({ isOpen, anchor: buttonRef, onClose: close, maxHeight: 360, gap: gapPx, width: matchInputWidth ? w => w : undefined });

	const query = searchable ? searchQuery.trim() : '';
	const visibleOptions = useMemo(() => !query ? options : options
		.map(option => ({ option, score: scoreMention(query, getOptionDropdownName(option)) }))
		.filter(({ score }) => score > 0)
		.sort((a, b) => b.score - a.score)
		.map(({ option }) => option),
		[options, query, getOptionDropdownName]);
	const active = Math.min(activeIdx, Math.max(0, visibleOptions.length - 1));
	const activeRef = useScrollIntoView([active, visibleOptions, isOpen]);

	// if the selected option is null, set the selection to the 0th option
	useEffect(() => {
		if (options.length === 0) return
		if (selectedOption !== undefined) return
		onChangeOption(options[0])
	}, [selectedOption, onChangeOption, options])

	const open = () => {
		setSearchQuery('');
		setActiveIdx(Math.max(0, options.findIndex(option => selectedOption !== undefined && getOptionsEqual(option, selectedOption))));
		setIsOpen(true);
	};

	// The menu takes focus so arrow keys work. With a search box, that box takes it.
	useEffect(() => {
		if (isOpen && !searchable) focusInConnectedWindow(listRef.current);
	}, [isOpen, searchable]);

	if (selectedOption === undefined)
		return null

	const choose = (option: T | undefined) => {
		if (option === undefined || isOptionDisabled?.(option)) return;
		onChangeOption(option);
		close(true);
	};

	const move = (from: number, step: number) => {
		const n = visibleOptions.length;
		for (let k = 1, i = from; k <= n; k++) {
			i = (i + step + n) % n;
			if (!isOptionDisabled?.(visibleOptions[i])) { setActiveIdx(i); return; }
		}
	};

	const onMenuKeyDown = (e: React.KeyboardEvent) => {
		if (e.nativeEvent.isComposing) return;
		switch (e.key) {
			case 'ArrowDown': move(active, 1); break;
			case 'ArrowUp': move(active, -1); break;
			case 'Home': if (searchable) return; move(-1, 1); break;
			case 'End': if (searchable) return; move(0, -1); break;
			case 'Enter': choose(visibleOptions[active]); break;
			case ' ': if (searchable) return; choose(visibleOptions[active]); break;
			case 'Escape': close(true); break;
			case 'Tab': close(true); break;
			default: {
				if (searchable || e.key.length !== 1 || e.ctrlKey || e.metaKey || e.altKey) return;
				const letter = e.key.toLowerCase();
				const n = visibleOptions.length;
				for (let k = 1; k <= n; k++) {
					const i = (active + k) % n;
					if (getOptionDropdownName(visibleOptions[i]).toLowerCase().startsWith(letter)) { setActiveIdx(i); break; }
				}
			}
		}
		e.preventDefault();
		e.stopPropagation();
	};

	const SelectedIcon = getOptionIcon?.(selectedOption);
	return (
		<div className={`inline-block relative ${className ?? ''}`}>
			<button
				type='button'
				ref={buttonRef}
				className='flex flex-row items-center h-4 bg-transparent whitespace-nowrap w-full min-w-0 text-void-fg-1'
				style={{ opacity: opacity / 100 }}
				onClick={() => isOpen ? close() : open()}
				onKeyDown={e => { if (!isOpen && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) { e.preventDefault(); open(); } }}
				aria-haspopup='listbox'
				aria-expanded={isOpen}
				aria-label={ariaLabel ? `${ariaLabel}: ${getOptionDisplayName(selectedOption)}` : undefined}
			>
				{SelectedIcon && <SelectedIcon size={14} className='flex-shrink-0 mr-1' aria-hidden />}
				<span className={`truncate ${arrowTouchesText ? 'mr-1' : ''}`}>{getOptionDisplayName(selectedOption)}</span>
				<ChevronDown size={12} className={`flex-shrink-0 ${arrowTouchesText ? '' : 'ml-auto'}`} aria-hidden />
			</button>

			{isOpen && <div
				ref={placement.menuRef}
				style={placement.style}
				className='@@orbit-menu'
				onWheel={(e) => e.stopPropagation()}
				onKeyDown={onMenuKeyDown}
			>
				{searchable && <input
					type='text'
					autoFocus
					value={searchQuery}
					onChange={(e) => { setSearchQuery(e.target.value); setActiveIdx(0); }}
					placeholder={searchPlaceholder}
					aria-label={searchPlaceholder}
					aria-controls={listId}
					aria-activedescendant={visibleOptions.length ? `${listId}-${active}` : undefined}
					className='@@orbit-menu-search'
				/>}
				<div
					ref={listRef}
					id={listId}
					role='listbox'
					tabIndex={-1}
					aria-label={ariaLabel}
					aria-activedescendant={visibleOptions.length ? `${listId}-${active}` : undefined}
					className='@@orbit-menu-list'
				>
					{visibleOptions.length === 0 && <div className='@@orbit-menu-note'>{searchEmptyLabel}</div>}
					{visibleOptions.map((option, i) => {
						const isSelected = getOptionsEqual(option, selectedOption);
						const name = getOptionDropdownName(option);
						const detail = getOptionDropdownDetail?.(option);
						const Icon = getOptionIcon?.(option);
						const disabled = !!isOptionDisabled?.(option);
						return <div
							key={`${name}:${i}`}
							id={`${listId}-${i}`}
							ref={i === active ? el => { activeRef.current = el; } : undefined}
							role='option'
							aria-selected={isSelected}
							aria-disabled={disabled || undefined}
							data-active={i === active || undefined}
							className={`@@orbit-menu-row ${detail ? '@@orbit-menu-row--tall' : ''} ${isSelected && highlightSelectedBg ? '@@orbit-menu-row--selected' : ''}`}
							title={name}
							onMouseMove={() => { if (i !== active && !disabled) setActiveIdx(i); }}
							onClick={() => choose(option)}
						>
							{renderOption ? renderOption(option, isSelected) : <>
								{Icon && <Icon size={14} className='@@orbit-menu-icon' aria-hidden />}
								<span className='@@orbit-menu-text'>
									<span className='@@orbit-menu-label'>{name}</span>
									{detail && <span className='@@orbit-menu-sub'>{detail}</span>}
								</span>
								{showCheckmarkOnSelected && isSelected && <Check size={14} className='@@orbit-menu-icon @@orbit-menu-end' aria-hidden />}
							</>}
						</div>;
					})}
				</div>
				{hint && <div className='@@orbit-menu-footer'>{hint}</div>}
			</div>}
		</div>
	);
};


// makes it so that code in the sidebar isnt too tabbed out
const normalizeIndentation = (code: string): string => {
	const lines = code.split('\n')

	let minLeadingSpaces = Infinity

	// find the minimum number of leading spaces
	for (const line of lines) {
		if (line.trim() === '') continue;
		let leadingSpaces = 0;
		for (let i = 0; i < line.length; i++) {
			const char = line[i];
			if (char === '\t' || char === ' ') {
				leadingSpaces += 1;
			} else { break; }
		}
		minLeadingSpaces = Math.min(minLeadingSpaces, leadingSpaces)
	}

	// remove the leading spaces
	return lines.map(line => {
		if (line.trim() === '') return line;

		let spacesToRemove = minLeadingSpaces;
		let i = 0;
		while (spacesToRemove > 0 && i < line.length) {
			const char = line[i];
			if (char === '\t' || char === ' ') {
				spacesToRemove -= 1;
				i++;
			} else { break; }
		}

		return line.slice(i);

	}).join('\n')

}


export type BlockCodeProps = { initValue: string, language?: string, maxHeight?: number, showScrollbars?: boolean }
export const BlockCode = ({ initValue, language, maxHeight, showScrollbars }: BlockCodeProps) => {

	initValue = normalizeIndentation(initValue)

	// default settings
	const MAX_HEIGHT = maxHeight ?? Infinity;
	const SHOW_SCROLLBARS = showScrollbars ?? false;

	const divRef = useRef<HTMLDivElement | null>(null)

	const accessor = useAccessor()
	const instantiationService = accessor.get('IInstantiationService')
	// const languageDetectionService = accessor.get('ILanguageDetectionService')
	const modelService = accessor.get('IModelService')

	// these are used to pass to the model creation of modelRef
	const initValueRef = useRef(initValue)
	const languageRef = useRef(language)

	const modelRef = useRef<ITextModel | null>(null)

	// if we change the initial value, don't re-render the whole thing, just set it here. same for language
	useEffect(() => {
		initValueRef.current = initValue
		modelRef.current?.setValue(initValue)
	}, [initValue])
	useEffect(() => {
		languageRef.current = language
		if (language) modelRef.current?.setLanguage(language)
	}, [language])

	return <div ref={divRef} className='relative z-0 px-3 py-2 bg-void-bg-3'>
		<WidgetComponent
			className='@@bg-editor-style-override' // text-sm
			ctor={useCallback((container) => {
				return instantiationService.createInstance(
					CodeEditorWidget,
					container,
					{
						automaticLayout: true,
						wordWrap: 'off',

						scrollbar: {
							alwaysConsumeMouseWheel: false,
							...SHOW_SCROLLBARS ? {
								vertical: 'auto',
								verticalScrollbarSize: 8,
								horizontal: 'auto',
								horizontalScrollbarSize: 8,
							} : {
								vertical: 'hidden',
								verticalScrollbarSize: 0,
								horizontal: 'auto',
								horizontalScrollbarSize: 8,
								ignoreHorizontalScrollbarInContentHeight: true,

							},
						},
						scrollBeyondLastLine: false,

						lineNumbers: 'off',

						readOnly: true,
						domReadOnly: true,
						readOnlyMessage: { value: '' },

						minimap: {
							enabled: false,
							// maxColumn: 0,
						},

						hover: { enabled: false },

						selectionHighlight: false, // highlights whole words
						renderLineHighlight: 'none',

						folding: false,
						lineDecorationsWidth: 0,
						overviewRulerLanes: 0,
						hideCursorInOverviewRuler: true,
						overviewRulerBorder: false,
						glyphMargin: false,

						stickyScroll: {
							enabled: false,
						},
					},
					{
						isSimpleWidget: true,
					})
			}, [instantiationService])}

			onCreateInstance={useCallback((editor: CodeEditorWidget) => {
				const languageId = languageRef.current ? languageRef.current : 'plaintext'

				const model = modelService.createModel(
					initValueRef.current, {
					languageId: languageId,
					onDidChange: (e) => { return { dispose: () => { } } } // no idea why they'd require this
				})
				modelRef.current = model
				editor.setModel(model);

				const container = editor.getDomNode()
				const parentNode = container?.parentElement
				const resize = () => {
					const height = editor.getScrollHeight() + 1
					if (parentNode) {
						// const height = Math.min(, MAX_HEIGHT);
						parentNode.style.height = `${height}px`;
						parentNode.style.maxHeight = `${MAX_HEIGHT}px`;
						editor.layout();
					}
				}

				resize()
				const disposable = editor.onDidContentSizeChange(() => { resize() });

				return [disposable, model]
			}, [modelService])}

			dispose={useCallback((editor: CodeEditorWidget) => {
				editor.dispose();
			}, [modelService])}

			propsFn={useCallback(() => { return [] }, [])}
		/>
	</div>

}


export const VoidButtonBgDarken = ({ children, disabled, onClick, className }: { children: React.ReactNode; disabled?: boolean; onClick: () => void; className?: string }) => {
	return <button disabled={disabled}
		className={`px-3 py-1 bg-black/10 dark:bg-white/10 rounded-sm overflow-hidden whitespace-nowrap flex items-center justify-center ${className || ''}`}
		onClick={onClick}
	>{children}</button>
}

const SingleDiffEditor = ({ block, lang }: { block: ExtractedSearchReplaceBlock, lang: string | undefined }) => {
	const accessor = useAccessor();
	const modelService = accessor.get('IModelService');
	const instantiationService = accessor.get('IInstantiationService');
	const languageService = accessor.get('ILanguageService');

	const languageSelection = useMemo(() => languageService.createById(lang), [lang, languageService]);

	// Create models for original and modified
	const originalModel = useMemo(() =>
		modelService.createModel(block.orig, languageSelection),
		[block.orig, languageSelection, modelService]
	);
	const modifiedModel = useMemo(() =>
		modelService.createModel(block.final, languageSelection),
		[block.final, languageSelection, modelService]
	);

	// Clean up models on unmount
	useEffect(() => {
		return () => {
			originalModel.dispose();
			modifiedModel.dispose();
		};
	}, [originalModel, modifiedModel]);

	// Imperatively mount the DiffEditorWidget
	const divRef = useRef<HTMLDivElement | null>(null);
	const editorRef = useRef<any>(null);

	useEffect(() => {
		if (!divRef.current) return;
		// Create the diff editor instance
		const editor = instantiationService.createInstance(
			DiffEditorWidget,
			divRef.current,
			{
				automaticLayout: true,
				readOnly: true,
				renderSideBySide: true,
				minimap: { enabled: false },
				lineNumbers: 'off',
				scrollbar: {
					vertical: 'hidden',
					horizontal: 'auto',
					verticalScrollbarSize: 0,
					horizontalScrollbarSize: 8,
					alwaysConsumeMouseWheel: false,
					ignoreHorizontalScrollbarInContentHeight: true,
				},
				hover: { enabled: false },
				folding: false,
				selectionHighlight: false,
				renderLineHighlight: 'none',
				overviewRulerLanes: 0,
				hideCursorInOverviewRuler: true,
				overviewRulerBorder: false,
				glyphMargin: false,
				stickyScroll: { enabled: false },
				scrollBeyondLastLine: false,
				renderGutterMenu: false,
				renderIndicators: false,
			},
			{ originalEditor: { isSimpleWidget: true }, modifiedEditor: { isSimpleWidget: true } }
		);
		editor.setModel({ original: originalModel, modified: modifiedModel });

		// Calculate the height based on content
		const updateHeight = () => {
			const contentHeight = Math.max(
				originalModel.getLineCount() * 19, // approximate line height
				modifiedModel.getLineCount() * 19
			) + 19 * 2 + 1; // add padding

			// Set reasonable min/max heights
			const height = Math.min(Math.max(contentHeight, 100), 300);
			if (divRef.current) {
				divRef.current.style.height = `${height}px`;
				editor.layout();
			}
		};

		updateHeight();
		editorRef.current = editor;

		// Update height when content changes
		const disposable1 = originalModel.onDidChangeContent(() => updateHeight());
		const disposable2 = modifiedModel.onDidChangeContent(() => updateHeight());

		return () => {
			disposable1.dispose();
			disposable2.dispose();
			editor.dispose();
			editorRef.current = null;
		};
	}, [originalModel, modifiedModel, instantiationService]);

	return (
		<div className="w-full bg-void-bg-3 @@bg-editor-style-override" ref={divRef} />
	);
};





export const VoidDiffEditor = ({ uri, searchReplaceBlocks, language }: { uri?: any, searchReplaceBlocks: string, language?: string }) => {
	const accessor = useAccessor();
	const languageService = accessor.get('ILanguageService');

	// Extract all blocks
	const blocks = extractSearchReplaceBlocks(searchReplaceBlocks);

	// Use detectLanguage for language detection if not provided
	let lang = language;
	if (!lang && blocks.length > 0) {
		lang = detectLanguage(languageService, { uri: uri ?? null, fileContents: blocks[0].orig });
	}

	// If no blocks, show empty state
	if (blocks.length === 0) {
		return <div className="w-full p-4 text-void-fg-4 text-sm">No changes found</div>;
	}

	// Display all blocks
	return (
		<div className="w-full flex flex-col gap-2">
			{blocks.map((block, index) => (
				<div key={index} className="w-full">
					{blocks.length > 1 && (
						<div className="text-void-fg-4 text-xs mb-1 px-1">
							Change {index + 1} of {blocks.length}
						</div>
					)}
					<SingleDiffEditor block={block} lang={lang} />
				</div>
			))}
		</div>
	);
};
