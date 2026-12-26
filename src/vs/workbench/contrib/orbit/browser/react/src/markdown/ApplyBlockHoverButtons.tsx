/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import { useState, useEffect, useCallback, useRef, Fragment } from 'react'
import { useAccessor, useCommandBarURIListener, useSettingsState } from '../util/services.js'
import { useRefState } from '../util/helpers.js'
import { isFeatureNameDisabled } from '../../../../common/orbitSettingsTypes.js'
import { URI } from '../../../../../../../base/common/uri.js'
import { LucideIcon, Check, X, Square, Copy, CirclePlay, FilePen } from 'lucide-react'
import { generateUuid } from '../../../../../../../base/common/uuid.js'
import { IconAction } from './IconAction.js'

enum CopyButtonText {
	Idle = 'Copy',
	Copied = 'Copied!',
	Error = 'Could not copy',
}


type IconButtonProps = {
	Icon: LucideIcon
}

export const IconShell1 = ({ onClick, Icon, disabled, className, ...props }: IconButtonProps & React.ButtonHTMLAttributes<HTMLButtonElement>) => {

	return <button
		disabled={disabled}
		onClick={(e) => {
			e.preventDefault();
			e.stopPropagation();
			onClick?.(e);
		}}
		// border border-void-border-1 rounded
		className={`
		size-[18px]
		p-[2px]
		flex items-center justify-center
		text-sm text-void-fg-3
		hover:brightness-110
		disabled:opacity-50 disabled:cursor-not-allowed
		${className}
        `}
		{...props}
	>
		<Icon />
	</button>
}


const COPY_FEEDBACK_TIMEOUT = 1500 // amount of time to say 'Copied!'

export const CopyButton = ({ codeStr, toolTipName, Icon = Copy }: { codeStr: string | (() => Promise<string> | string), toolTipName: string, Icon?: LucideIcon }) => {
	const accessor = useAccessor()

	const metricsService = accessor.get('IMetricsService')
	const clipboardService = accessor.get('IClipboardService')
	const [copyButtonText, setCopyButtonText] = useState(CopyButtonText.Idle)

	useEffect(() => {
		if (copyButtonText === CopyButtonText.Idle) return
		const id = setTimeout(() => {
			setCopyButtonText(CopyButtonText.Idle)
		}, COPY_FEEDBACK_TIMEOUT)
		return () => clearTimeout(id) // avoid setState after unmount
	}, [copyButtonText])

	const onCopy = useCallback(async () => {
		const text = typeof codeStr === 'string' ? codeStr : await codeStr()
		clipboardService.writeText(text)
			.then(() => { setCopyButtonText(CopyButtonText.Copied) })
			.catch(() => { setCopyButtonText(CopyButtonText.Error) })
		metricsService.capture('Copy Code', { length: text.length }) // resolved-string length, not fn arity
	}, [metricsService, clipboardService, codeStr, setCopyButtonText])

	return <IconAction
		Icon={copyButtonText === CopyButtonText.Copied ? Check : copyButtonText === CopyButtonText.Error ? X : Icon}
		label={copyButtonText === CopyButtonText.Idle ? toolTipName : copyButtonText}
		onClick={onCopy}
	/>
}




// state persisted for duration of react only
// TODO change this to use type `ChatThreads.applyBoxState[applyBoxId]`
const _applyingURIOfApplyBoxIdRef: { current: { [applyBoxId: string]: URI | undefined } } = { current: {} }

const getUriBeingApplied = (applyBoxId: string) => {
	return _applyingURIOfApplyBoxIdRef.current[applyBoxId] ?? null
}


export const useApplyStreamState = ({ applyBoxId }: { applyBoxId: string }) => {
	const accessor = useAccessor()
	const voidCommandBarService = accessor.get('IVoidCommandBarService')

	const getStreamState = useCallback(() => {
		const uri = getUriBeingApplied(applyBoxId)
		if (!uri) return 'idle-no-changes'
		return voidCommandBarService.getStreamState(uri)
	}, [voidCommandBarService, applyBoxId])


	const [currStreamStateRef, setStreamState] = useRefState(getStreamState())

	const setApplying = useCallback((uri: URI | undefined) => {
		_applyingURIOfApplyBoxIdRef.current[applyBoxId] = uri ?? undefined
		setStreamState(getStreamState())
	}, [setStreamState, getStreamState, applyBoxId])

	// listen for stream updates on this box
	useCommandBarURIListener(useCallback((uri_) => {
		const uri = getUriBeingApplied(applyBoxId)
		if (uri?.fsPath === uri_.fsPath) {
			setStreamState(getStreamState())
		}
	}, [setStreamState, applyBoxId, getStreamState]))


	return { currStreamStateRef, setApplying }
}


export const useEditToolStreamState = ({ applyBoxId, uri }: { applyBoxId: string, uri: URI }) => {
	const accessor = useAccessor()
	const voidCommandBarService = accessor.get('IVoidCommandBarService')
	const [streamState, setStreamState] = useState(voidCommandBarService.getStreamState(uri))
	// listen for stream updates on this box
	useCommandBarURIListener(useCallback((uri_) => {
		const shouldUpdate = uri.fsPath === uri_.fsPath
		if (shouldUpdate) { setStreamState(voidCommandBarService.getStreamState(uri)) }
	}, [voidCommandBarService, applyBoxId, uri]))

	return { streamState, }
}

const terminalLanguages = new Set([
	'bash',
	'shellscript',
	'shell',
	'powershell',
	'bat',
	'zsh',
	'sh',
	'fish',
	'nushell',
	'ksh',
	'xonsh',
	'elvish',
])

const ApplyButtonsForTerminal = ({
	codeStr,
	applyBoxId,
	uri,
	language,
}: {
	codeStr: string,
	applyBoxId: string,
	language?: string,
	uri: URI | 'current';
}) => {
	const accessor = useAccessor()
	const metricsService = accessor.get('IMetricsService')
	const terminalToolService = accessor.get('ITerminalToolService')

	const settingsState = useSettingsState()

	const [isShellRunning, setIsShellRunning] = useState<boolean>(false)
	const interruptToolRef = useRef<(() => void) | null>(null)
	const onClickSubmit = useCallback(async () => {
		if (isShellRunning) return
		try {
			setIsShellRunning(true)
			const shellId = generateUuid()
			await terminalToolService.createShell({ shellId, workingDirectory: null })
			const runPromise = terminalToolService.runShell(shellId, codeStr, { blockUntilMs: 120_000 })
			interruptToolRef.current = () => { void terminalToolService.killShell(shellId) }
			await runPromise
			setIsShellRunning(false)
			metricsService.capture('Execute Shell', { length: codeStr.length })
		} catch (e) {
			setIsShellRunning(false)
			console.error('Failed to execute in terminal:', e)
		}
	}, [codeStr, uri, applyBoxId, metricsService, terminalToolService, isShellRunning])

	if (isShellRunning) {
		return (
			<IconAction Icon={Square} label='Stop' onClick={() => { interruptToolRef.current?.(); setIsShellRunning(false); }} />
		);
	}
	return <IconAction Icon={CirclePlay} label='Run in terminal' onClick={onClickSubmit} />
}



const ApplyButtonsForEdit = ({
	codeStr,
	applyBoxId,
	uri,
	language,
}: {
	codeStr: string,
	applyBoxId: string,
	language?: string,
	uri: URI | 'current';
}) => {
	const accessor = useAccessor()
	const editCodeService = accessor.get('IEditCodeService')
	const metricsService = accessor.get('IMetricsService')
	const notificationService = accessor.get('INotificationService')

	const settingsState = useSettingsState()
	const isDisabled = !!isFeatureNameDisabled('Apply', settingsState) || !applyBoxId

	const { currStreamStateRef, setApplying } = useApplyStreamState({ applyBoxId })

	const onClickSubmit = useCallback(async () => {
		if (currStreamStateRef.current === 'streaming') return

		await editCodeService.callBeforeApplyOrEdit(uri)

		const [newApplyingUri, applyDonePromise] = editCodeService.startApplying({
			from: 'ClickApply',
			applyStr: codeStr,
			uri: uri,
			startBehavior: 'reject-conflicts',
		}) ?? []
		setApplying(newApplyingUri)

		if (!applyDonePromise) {
			notificationService.info(`Orbit Error: We couldn't run Apply here. ${uri === 'current' ? 'This Apply block wants to run on the current file, but you might not have a file open.' : `This Apply block wants to run on ${uri.fsPath}, but it might not exist.`}`)
		}

		// catch any errors by interrupting the stream
		applyDonePromise?.catch(e => {
			const uri = getUriBeingApplied(applyBoxId)
			if (uri) editCodeService.interruptURIStreaming({ uri: uri })
			notificationService.info(`Orbit Error: There was a problem running Apply: ${e}.`)

		})
		metricsService.capture('Apply Code', { length: codeStr.length }) // capture the length only

	}, [setApplying, currStreamStateRef, editCodeService, codeStr, uri, applyBoxId, metricsService, notificationService])


	const onClickStop = useCallback(() => {
		if (currStreamStateRef.current !== 'streaming') return
		const uri = getUriBeingApplied(applyBoxId)
		if (!uri) return

		editCodeService.interruptURIStreaming({ uri })
		metricsService.capture('Stop Apply', {})
	}, [currStreamStateRef, applyBoxId, editCodeService, metricsService])

	const onAccept = useCallback(() => {
		const uri = getUriBeingApplied(applyBoxId)
		if (uri) editCodeService.acceptOrRejectAllDiffAreas({ uri: uri, behavior: 'accept', removeCtrlKs: false })
	}, [uri, applyBoxId, editCodeService])

	const onReject = useCallback(() => {
		const uri = getUriBeingApplied(applyBoxId)
		if (uri) editCodeService.acceptOrRejectAllDiffAreas({ uri: uri, behavior: 'reject', removeCtrlKs: false })
	}, [uri, applyBoxId, editCodeService])

	const currStreamState = currStreamStateRef.current
	if (currStreamState === 'streaming') {
		return <IconAction Icon={Square} label='Stop' onClick={onClickStop} />
	}
	if (isDisabled) {
		return null
	}
	if (currStreamState === 'idle-no-changes') {
		return <IconAction Icon={FilePen} label='Apply to file' onClick={onClickSubmit} />
	}
	if (currStreamState === 'idle-has-changes') {
		return <Fragment>
			<IconAction Icon={X} label='Undo' onClick={onReject} />
			<IconAction Icon={Check} label='Keep' onClick={onAccept} />
		</Fragment>
	}
}





export const ApplyButtonsHTML = (params: {
	codeStr: string,
	applyBoxId: string,
	language?: string,
	uri: URI | 'current';
}) => {
	const { language } = params
	const isShellLanguage = !!language && terminalLanguages.has(language)

	if (isShellLanguage) {
		return <ApplyButtonsForTerminal {...params} />
	}
	else {
		return <ApplyButtonsForEdit {...params} />
	}
}
