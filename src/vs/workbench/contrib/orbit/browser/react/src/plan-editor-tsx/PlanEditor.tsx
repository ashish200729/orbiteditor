/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { stripChecklistSection } from '../../../../common/planTemplate.js';
import { ChatMarkdownRender } from '../markdown/ChatMarkdownRender.js';
import { useIsDark } from '../util/services.js';
import { PlanChecklist } from './PlanChecklist.js';
import '../styles.css';

export interface PlanEditorProps {
	/** The whole plan file. Changes when the agent, or another editor, updates the plan. */
	content: string;
	viewMode: 'preview' | 'markdown';
	isReadonly: boolean;
	onContentChange: (content: string) => void;
}

/** A textarea that keeps its caret when the text changes from outside. */
const PlanSource = ({ content, isReadonly, onContentChange }: Omit<PlanEditorProps, 'viewMode'>) => {
	const [text, setText] = useState(content);
	const textAreaRef = useRef<HTMLTextAreaElement>(null);
	const caretRef = useRef<[number, number] | null>(null);

	useEffect(() => {
		const textArea = textAreaRef.current;
		if (textArea && textArea.value !== content) {
			caretRef.current = [textArea.selectionStart, textArea.selectionEnd];
			setText(content);
		}
	}, [content]);

	useLayoutEffect(() => {
		if (caretRef.current) {
			textAreaRef.current?.setSelectionRange(...caretRef.current);
			caretRef.current = null;
		}
	}, [text]);

	return <textarea
		ref={textAreaRef}
		value={text}
		readOnly={isReadonly}
		spellCheck={false}
		aria-label='Plan source. Changes are saved automatically.'
		className='block w-full h-full p-6 text-root leading-5 bg-transparent resize-none outline-none'
		style={{ fontFamily: 'var(--vscode-editor-font-family)', color: 'var(--vscode-editor-foreground)', userSelect: 'text' }}
		onChange={e => {
			setText(e.target.value);
			onContentChange(e.target.value);
		}}
	/>;
};

export const PlanEditor = ({ content, viewMode, isReadonly, onContentChange }: PlanEditorProps) => {
	const isDark = useIsDark();
	return (
		<div className={`@@void-scope ${isDark ? 'dark' : ''}`} style={{ height: '100%' }}>
			<div className='h-full overflow-auto' style={{ backgroundColor: 'var(--vscode-editor-background)' }}>
				{viewMode === 'markdown'
					? <PlanSource content={content} isReadonly={isReadonly} onContentChange={onContentChange} />
					: <article className='@@plan-document' style={{ userSelect: 'text' }} aria-label='Plan'>
						{/* The checklist is interactive, so it is rendered once, below, and left out of the text. */}
						<ChatMarkdownRender
							string={stripChecklistSection(content.replace(/^---\n[\s\S]*?\n---\n*/, ''))}
							chatMessageLocation={undefined}
							isLinkDetectionEnabled={true}
						/>
						<PlanChecklist content={content} isReadonly={isReadonly} onContentChange={onContentChange} />
					</article>}
			</div>
		</div>
	);
};
