/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import React, { useState } from 'react';
import { TextCursorInput, WrapText } from 'lucide-react';
import { URI } from '../../../../../../../base/common/uri.js';
import { useAccessor } from '../util/services.js';
import { getBasename, getRelative, voidOpenFileFn } from '../sidebar-tsx/utils/fileUtils.js';
import { VsCodeFileIcon } from '../sidebar-tsx/utils/fileIcons.js';
import { ApplyButtonsHTML, CopyButton } from './ApplyBlockHoverButtons.js';
import { CodeLines } from './codeHighlight.js';
import { IconAction } from './IconAction.js';

type CodeBlockProps = {
	code: string;
	language: string;
	/** Shown when there is no file name, e.g. "ts". */
	languageLabel?: string;
	uri?: URI;
	startLine?: number;
	/** Set on blocks that can be applied to a file. */
	applyBoxId?: string;
	/** False while the closing fence has not arrived. */
	isClosed?: boolean;
};

const LINE_HEIGHT_PX = 18;
const HEADER_HEIGHT_PX = 30;
const BODY_PADDING_PX = 16;

const InsertButton = ({ code }: { code: string }) => {
	const accessor = useAccessor();
	const insert = () => {
		const editor = accessor.get('ICodeEditorService').getActiveCodeEditor();
		const selection = editor?.getSelection();
		if (!editor || !selection) {
			accessor.get('INotificationService').info('Open a file and place the cursor where the code should go.');
			return;
		}
		editor.pushUndoStop();
		editor.executeEdits('orbit.insertCodeBlock', [{ range: selection, text: code, forceMoveMarkers: true }]);
		editor.pushUndoStop();
		editor.focus();
	};
	return <IconAction Icon={TextCursorInput} label='Insert at cursor' onClick={insert} />;
};

export const CodeBlock = ({ code, language, languageLabel, uri, startLine, applyBoxId, isClosed = true }: CodeBlockProps) => {
	const accessor = useAccessor();
	const [isWrapped, setIsWrapped] = useState(false);
	const hasHeader = !!uri || !!languageLabel;
	const lineCount = code.split('\n').length;

	const actions = (
		<div className='@@ot-code-actions'>
			<IconAction Icon={WrapText} label={isWrapped ? 'Do not wrap lines' : 'Wrap lines'} pressed={isWrapped} onClick={() => setIsWrapped(v => !v)} />
			<InsertButton code={code} />
			<CopyButton codeStr={code} toolTipName='Copy' />
			{applyBoxId && isClosed && <ApplyButtonsHTML codeStr={code} applyBoxId={applyBoxId} language={language} uri={uri ?? 'current'} />}
		</div>
	);

	return (
		<div
			className='@@ot-code-block'
			// Off screen blocks are not laid out. The height is known, so the scrollbar stays right.
			style={{ containIntrinsicBlockSize: `auto ${lineCount * LINE_HEIGHT_PX + BODY_PADDING_PX + (hasHeader ? HEADER_HEIGHT_PX : 0)}px` }}
		>
			{hasHeader && (
				<div className='@@ot-code-header'>
					{uri
						? <button
							type='button'
							className='@@ot-code-file'
							onClick={() => voidOpenFileFn(uri, accessor, startLine ? [startLine, startLine] : undefined)}
							data-tooltip-id='void-tooltip'
							data-tooltip-content={getRelative(uri, accessor)}
							data-tooltip-place='top'
							data-tooltip-delay-show={600}
						>
							<VsCodeFileIcon uri={uri} size={14} />
							<span>{getBasename(uri.fsPath)}{startLine ? `:${startLine}` : ''}</span>
						</button>
						: <span className='@@ot-code-lang'>{languageLabel}</span>}
					{actions}
				</div>
			)}
			<pre className='@@ot-code-body' data-wrap={isWrapped} tabIndex={0} aria-label={uri ? `Code in ${getBasename(uri.fsPath)}` : 'Code'}>
				<code><CodeLines code={code} language={language} /></code>
			</pre>
			{!hasHeader && actions}
		</div>
	);
};
