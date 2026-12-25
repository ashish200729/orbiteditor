/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowUp, Square, X } from 'lucide-react';
import { useSettingsState, useAccessor } from '../util/services.js';
import { QuickEditPropsType } from '../../../quickEditActions.js';
import { isFeatureNameDisabled } from '../../../../common/orbitSettingsTypes.js';
import { CtrlKMode } from '../../../../common/editCodeServiceTypes.js';
import { ModelDropdown } from '../orbit-settings-tsx/ModelDropdown.js';
import { ChatMarkdownRender } from '../markdown/ChatMarkdownRender.js';
import { isMacintosh } from '../../../../../../../base/common/platform.js';

// Styled by the .orbit-ctrlk rules in media/void.css

const MOD = isMacintosh ? '⌘' : 'Ctrl+'

export const QuickEditChat = ({ diffareaid, onChangeHeight, onChangeText, textAreaRef: onTextAreaRef, initText }: QuickEditPropsType) => {
	const accessor = useAccessor()
	const editCodeService = accessor.get('IEditCodeService')
	const settingsState = useSettingsState()

	const sizerRef = useRef<HTMLDivElement | null>(null)
	const answerRef = useRef<HTMLDivElement | null>(null)
	const textAreaRef = useRef<HTMLTextAreaElement | null>(null)

	const [state, setState] = useState(() => editCodeService.getCtrlKZoneState({ diffareaid }))
	const [mode, setMode] = useState<CtrlKMode>('edit')
	const [text, setText] = useState(initText ?? '')
	const historyIdxRef = useRef(-1) // -1: what the user is typing
	const draftRef = useRef('')

	useEffect(() => {
		const el = sizerRef.current
		if (!el) return
		const observer = new ResizeObserver(entries => onChangeHeight(entries[0].borderBoxSize[0].blockSize))
		observer.observe(el)
		return () => observer.disconnect()
	}, [onChangeHeight])

	useEffect(() => {
		const d = editCodeService.onDidChangeCtrlKZoneState(e => { if (e.diffareaid === diffareaid) setState(editCodeService.getCtrlKZoneState({ diffareaid })) })
		return () => d.dispose()
	}, [editCodeService, diffareaid])

	const phase = state?.phase ?? 'prompt'
	const isRunning = phase === 'streaming' || phase === 'answering'

	const setInput = useCallback((value: string) => {
		setText(value)
		onChangeText(value)
	}, [onChangeText])

	// the instruction leaves the box once it worked, to make room for a follow-up. If it failed, it stays to try again
	const submittedRef = useRef('')
	const prevPhaseRef = useRef(phase)
	useEffect(() => {
		const prev = prevPhaseRef.current
		prevPhaseRef.current = phase
		if (prev === phase || (prev !== 'streaming' && prev !== 'answering')) return
		if ((phase === 'review' || phase === 'answered') && !state?.error && textAreaRef.current?.value === submittedRef.current) setInput('')
	}, [phase, setInput])

	const answer = state?.answer ?? ''
	useEffect(() => { if (phase === 'answering') answerRef.current?.scrollTo({ top: answerRef.current.scrollHeight }) }, [answer, phase])

	const disabledReason = isFeatureNameDisabled('Ctrl+K', settingsState) ? 'Choose a model first' : null
	const canSubmit = !!text.trim() && !disabledReason && !isRunning

	const submit = () => {
		if (!canSubmit) return
		submittedRef.current = text
		historyIdxRef.current = -1
		editCodeService.submitCtrlK({ diffareaid, text, mode })
	}
	const close = () => editCodeService.removeCtrlKZone({ diffareaid }) // also stops and reverts what is being written
	const settle = (behavior: 'accept' | 'reject') => editCodeService.acceptOrRejectCtrlK({ diffareaid, behavior })

	const goInHistory = (step: 1 | -1): boolean => {
		const history = editCodeService.getCtrlKHistory()
		const idx = historyIdxRef.current + step
		if (idx < -1 || idx >= history.length) return false
		if (historyIdxRef.current === -1) draftRef.current = textAreaRef.current?.value ?? ''
		historyIdxRef.current = idx
		const value = idx === -1 ? draftRef.current : history[idx]
		setInput(value)
		requestAnimationFrame(() => textAreaRef.current?.setSelectionRange(value.length, value.length))
		return true
	}

	const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
		if (e.nativeEvent.isComposing) return
		const isMod = isMacintosh ? e.metaKey : e.ctrlKey
		const handled = () => { e.preventDefault(); e.stopPropagation() }
		const { selectionStart, selectionEnd, value } = e.currentTarget

		if (e.key === 'Escape') { handled(); close() }
		else if (e.key === 'Enter' && isMod && !e.shiftKey && !e.altKey && phase === 'review') { handled(); settle('accept') }
		else if (e.key === 'Backspace' && isMod && !e.shiftKey && !e.altKey && phase === 'review' && !value) { handled(); settle('reject') }
		else if (e.key === 'Enter' && !e.shiftKey && !e.altKey) { handled(); submit() }
		else if (e.key === 'ArrowUp' && !e.shiftKey && selectionStart === selectionEnd && !value.slice(0, selectionStart).includes('\n')) { if (goInHistory(1)) handled() }
		else if (e.key === 'ArrowDown' && !e.shiftKey && historyIdxRef.current !== -1 && !value.slice(selectionEnd).includes('\n')) { if (goInHistory(-1)) handled() }
	}

	const placeholder = mode === 'ask' ? 'Ask about this code'
		: phase === 'review' ? 'Add a follow-up'
			: 'Edit or generate code'

	return <div ref={sizerRef} className='@@orbit-ctrlk-sizer'>
		<div className='@@orbit-ctrlk' onMouseDown={e => { if (e.target instanceof HTMLElement && !e.target.closest('button, textarea, .orbit-ctrlk-answer, .void-model-menu')) { e.preventDefault(); textAreaRef.current?.focus() } }}>
			{answer && <div ref={answerRef} className='@@orbit-ctrlk-answer' aria-live='polite'>
				<ChatMarkdownRender string={answer} chatMessageLocation={undefined} isApplyEnabled={false} isLinkDetectionEnabled={false} />
			</div>}

			<div className='@@orbit-ctrlk-input'>
				<textarea
					ref={useCallback((r: HTMLTextAreaElement | null) => { textAreaRef.current = r; onTextAreaRef(r) }, [onTextAreaRef])}
					rows={1}
					value={text}
					placeholder={placeholder}
					aria-label={placeholder}
					spellCheck={false}
					onChange={e => { historyIdxRef.current = -1; setInput(e.target.value) }}
					onKeyDown={onKeyDown}
				/>
				<button type='button' className='@@orbit-bar-icon' aria-label='Close' onClick={close}
					data-tooltip-id='void-tooltip' data-tooltip-content='Close (Esc)' data-tooltip-delay-show={500}><X size={14} /></button>
			</div>

			{state?.error && <div className='@@orbit-ctrlk-error' role='alert'>
				<span>{state.error}</span>
			</div>}

			<div className='@@orbit-ctrlk-row'>
				<div className='@@orbit-ctrlk-modes' role='radiogroup' aria-label='What to do'>
					{([['edit', 'Edit'], ['ask', 'Quick question']] as const).map(([m, label]) =>
						<button key={m} type='button' role='radio' aria-checked={mode === m} disabled={isRunning}
							onClick={() => { setMode(m); textAreaRef.current?.focus() }}>{label}</button>)}
				</div>
				<div className='@@orbit-ctrlk-model'>
					<ModelDropdown featureName='Ctrl+K' className='text-xs text-void-fg-3 min-w-0 max-w-full' />
				</div>
				<div className='@@orbit-ctrlk-actions'>
					{phase === 'review' && !text.trim() ? <>
						<button type='button' className='@@orbit-bar-button' onClick={() => settle('reject')}><span>Reject</span><span className='@@orbit-bar-kbd'>{MOD}⌫</span></button>
						<button type='button' className='@@orbit-bar-button @@primary' onClick={() => settle('accept')}><span>Accept</span><span className='@@orbit-bar-kbd'>{MOD}↵</span></button>
					</> : isRunning ? <>
						<span className='@@orbit-ctrlk-status' aria-live='polite'>{phase === 'streaming' ? 'Writing' : 'Answering'}</span>
						<button type='button' className='@@orbit-ctrlk-send' aria-label='Stop' onClick={() => editCodeService.interruptCtrlKStreaming({ diffareaid })}
							data-tooltip-id='void-tooltip' data-tooltip-content='Stop' data-tooltip-delay-show={500}><Square size={10} fill='currentColor' /></button>
					</> : <button type='button' className='@@orbit-ctrlk-send' aria-label='Submit' disabled={!canSubmit} onClick={submit}
						data-tooltip-id='void-tooltip' data-tooltip-content={disabledReason ?? 'Submit (Enter)'} data-tooltip-delay-show={500}><ArrowUp size={14} strokeWidth={2.25} /></button>}
				</div>
			</div>
		</div>
	</div>
}
