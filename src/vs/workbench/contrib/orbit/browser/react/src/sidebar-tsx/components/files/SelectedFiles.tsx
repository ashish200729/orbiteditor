/*---------------------------------------------------------------------------------------------
 *  Copyright 2025 Glass Devtools, Inc. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------------*/

import React, { useState } from 'react';
import { Braces, ChevronDown, File, Folder, Globe, LucideIcon, Text, X } from 'lucide-react';
import { StagingSelectionItem } from '../../../../../../common/chatThreadServiceTypes.js';
import { useAccessor } from '../../../util/services.js';
import { iconOfContextKind } from '../../../util/mentionMenu/mentionSources.js';
import { getRelative, getBasename, voidOpenFileFn } from '../../utils/fileUtils.js';
import { getBrowserElementLabel } from '../../utils/browserUtils.js';

const BrowserElementScreenshotPreview = ({ screenshotBase64 }: { screenshotBase64: string }) => {
	const [imageError, setImageError] = useState(false);
	if (imageError) return null;
	return <img
		className='w-16 h-16 object-contain rounded border border-void-border-3'
		src={`data:image/png;base64,${screenshotBase64}`}
		alt='Selected element'
		loading='lazy'
		onError={() => setImageError(true)}
	/>
}

type Chip = {
	key: string;
	icon: LucideIcon;
	label: string;
	tooltip: string;
	/** Opens the source, for chips that point at something. */
	open?: () => void;
	/** Shown under the chips when the chip is expanded, for chips that carry their own text. */
	text?: string;
}

const chipOf = (selection: StagingSelectionItem, accessor: ReturnType<typeof useAccessor>): Chip => {
	const commandService = accessor.get('ICommandService')
	switch (selection.type) {
		case 'File': return {
			key: `file:${selection.uri.toString()}`, icon: File, label: getBasename(selection.uri.fsPath), tooltip: getRelative(selection.uri, accessor) ?? '',
			open: () => voidOpenFileFn(selection.uri, accessor),
		}
		case 'CodeSelection': {
			const lines = `${selection.range[0]}-${selection.range[1]}`
			return {
				key: `code:${selection.uri.toString()}:${lines}`, icon: selection.symbolName ? Braces : Text, label: selection.symbolName ?? `${getBasename(selection.uri.fsPath)} (${lines})`,
				tooltip: `${getRelative(selection.uri, accessor)}, lines ${lines}`, open: () => voidOpenFileFn(selection.uri, accessor, selection.range),
			}
		}
		case 'Folder': return {
			key: `folder:${selection.uri.toString()}`, icon: Folder, label: getBasename(selection.uri.fsPath), tooltip: getRelative(selection.uri, accessor) ?? '',
			open: () => { void commandService.executeCommand('revealInExplorer', selection.uri) },
		}
		case 'BrowserElement': return {
			key: `element:${selection.pageUrl}:${selection.selector}`, icon: Globe, label: getBrowserElementLabel(selection), tooltip: `${selection.pageUrl}${selection.selector ? `, ${selection.selector}` : ''}`,
			open: () => { commandService.executeCommand('simpleBrowser.show', selection.pageUrl).then(() => { }, () => { }) },
		}
		case 'Context': {
			const size = selection.fullLength === undefined ? '' : `. Cut to ${selection.content.length.toLocaleString()} of ${selection.fullLength.toLocaleString()} characters`
			const waiting = selection.kind === 'link' && !selection.content ? '. The page could not be read yet; the agent gets the address' : ''
			return { key: `${selection.kind}:${selection.id}`, icon: iconOfContextKind[selection.kind], label: selection.label, tooltip: `${selection.kind === 'link' ? selection.id : selection.label}${size}${waiting}`, text: selection.content || undefined }
		}
	}
}

export const SelectedFiles = ({ type, selections, setSelections, onInsertText }:
	| { type: 'past', selections: StagingSelectionItem[]; setSelections?: undefined, onInsertText?: undefined, messageIdx?: number }
	| { type: 'staging', selections: StagingSelectionItem[]; setSelections: ((newSelections: StagingSelectionItem[]) => void), onInsertText?: (text: string) => void }
) => {
	const accessor = useAccessor()
	const [expandedKey, setExpandedKey] = useState<string | null>(null)
	if (selections.length === 0) return null

	const chips = selections.map(selection => ({ selection, ...chipOf(selection, accessor) }))
	const expanded = chips.find(chip => chip.key === expandedKey && chip.text)
	const remove = (i: number) => setSelections?.([...selections.slice(0, i), ...selections.slice(i + 1)])

	return <div className='@@orbit-chips' onClick={e => e.stopPropagation()}>
		<div className='@@orbit-chips-list'>
			{chips.map((chip, i) => <React.Fragment key={chip.key}>
				<div className={`@@orbit-chip ${chip === expanded ? '@@orbit-chip--expanded' : ''}`}>
					<button
						type='button'
						className='@@orbit-chip-main'
						data-tooltip-id='void-tooltip'
						data-tooltip-content={chip.tooltip}
						data-tooltip-place='top'
						data-tooltip-delay-show={500}
						aria-expanded={chip.text ? chip === expanded : undefined}
						onClick={() => chip.text ? setExpandedKey(chip === expanded ? null : chip.key) : chip.open?.()}
					>
						<chip.icon size={12} aria-hidden />
						<span className='truncate'>{chip.label}</span>
						{chip.text && <ChevronDown size={12} className='@@orbit-chip-chevron' aria-hidden />}
					</button>
					{type === 'staging' && <button type='button' className='@@orbit-chip-remove' aria-label={`Remove ${chip.label}`} onClick={() => remove(i)}>
						<X size={12} aria-hidden />
					</button>}
				</div>
				{chip.selection.type === 'BrowserElement' && chip.selection.screenshot && <BrowserElementScreenshotPreview screenshotBase64={chip.selection.screenshot} />}
			</React.Fragment>)}
		</div>
		{expanded?.text && <div className='@@orbit-chip-preview'>
			<pre tabIndex={0}>{expanded.text.length > 20_000 ? `${expanded.text.slice(0, 20_000)}\n…` : expanded.text}</pre>
			{onInsertText && expanded.selection.type === 'Context' && expanded.selection.kind === 'paste' && <button type='button' className='@@orbit-text-button' onClick={() => {
				const text = expanded.text!
				remove(chips.indexOf(expanded))
				onInsertText(text)
			}}>Put in the message instead</button>}
		</div>}
	</div>
}
