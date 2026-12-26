/*---------------------------------------------------------------------------------------------
 *  Copyright 2025 Glass Devtools, Inc. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------------*/

import React, { useEffect, useRef, useState } from 'react';
import { FeatureName } from '../../../../../../common/orbitSettingsTypes.js';
import { StagingSelectionItem } from '../../../../../../common/chatThreadServiceTypes.js';
import { ModelDropdown } from '../../../orbit-settings-tsx/ModelDropdown.js';
import { X } from 'lucide-react';
import { ButtonStop } from '../buttons/ButtonStop.js';
import { ButtonSubmit } from '../buttons/ButtonSubmit.js';
import { ChatModeDropdown } from './ChatModeDropdown.js';
import { ContextUsageRing } from './ContextUsageRing.js';
import { SelectedFiles } from '../files/SelectedFiles.js';

interface VoidChatAreaProps {
	// Required
	children: React.ReactNode; // This will be the input component

	// Form controls
	onSubmit: () => void;
	onAbort: () => void;
	isStreaming: boolean;
	isDisabled?: boolean;
	hasMessageToSubmit?: boolean;
	divRef?: React.RefObject<HTMLDivElement | null>;

	// UI customization
	className?: string;
	showModelDropdown?: boolean;
	showSelections?: boolean;
	loadingIcon?: React.ReactNode;
	/** Shown on hover when Send is off. */
	disabledReason?: string;
	/** The chat whose context usage is shown. */
	threadId?: string;
	/** Lets an attached paste go back into the message box. */
	onInsertText?: (text: string) => void;

	selections?: StagingSelectionItem[]
	setSelections?: (s: StagingSelectionItem[]) => void

	onClickAnywhere?: () => void;
	// Optional close button
	onClose?: () => void;
	// Optional image button in bottom row
	imageButton?: React.ReactNode;
	// Drag and drop handlers for images
	onDragEnter?: (e: React.DragEvent) => void;
	onDragOver?: (e: React.DragEvent) => void;
	onDragLeave?: (e: React.DragEvent) => void;
	onDrop?: (e: React.DragEvent) => void;
	isDragOver?: boolean;

	featureName: FeatureName;
}

export const VoidChatArea: React.FC<VoidChatAreaProps> = ({
	children,
	onSubmit,
	onAbort,
	onClose,
	onClickAnywhere,
	divRef,
	isStreaming = false,
	isDisabled = false,
	hasMessageToSubmit = false,
	className = '',
	showModelDropdown = true,
	showSelections = false,
	selections,
	setSelections,
	featureName,
	loadingIcon,
	imageButton,
	onDragEnter,
	onDragOver,
	onDragLeave,
	onDrop,
	isDragOver = false,
	disabledReason,
	threadId,
	onInsertText,
}) => {
	const toolbarRef = useRef<HTMLDivElement | null>(null)
	const [isNarrow, setIsNarrow] = useState(false)
	useEffect(() => {
		const observer = new ResizeObserver(([entry]) => setIsNarrow(entry.contentRect.width < 300))
		if (toolbarRef.current) observer.observe(toolbarRef.current)
		return () => observer.disconnect()
	}, [])

	return (
		<div
			ref={divRef}
			className={`@@void-chat-area ${isDragOver ? '@@void-chat-area--drop' : ''} ${className}`}
			// A click on empty space goes to the text. Buttons and menus keep their own focus.
			onClick={(e) => {
				if (!(e.target as Element).closest('button, input, textarea, [role="listbox"], [role="dialog"], .orbit-menu')) onClickAnywhere?.()
			}}
			onDragEnter={onDragEnter}
			onDragOver={onDragOver}
			onDragLeave={onDragLeave}
			onDrop={onDrop}
		>
			<div className='flex flex-col gap-1.5 min-h-0'>
				{showSelections && selections && setSelections && (
					<SelectedFiles
						type='staging'
						selections={selections}
						setSelections={setSelections}
						onInsertText={onInsertText}
					/>
				)}
				{/* Input section */}
				<div className="relative w-full">
					{children}
					{/* Close button (X) if onClose is provided */}
					{onClose && (
						<button
							type="button"
							className='@@void-composer-action @@void-composer-action--close'
							onClick={onClose}
							aria-label='Close'
						>
							<X size={14} aria-hidden />
						</button>
					)}
				</div>
			</div>
			<div ref={toolbarRef} data-narrow={isNarrow || undefined} className='@@orbit-composer-toolbar'>
				{showModelDropdown && <div className='@@orbit-composer-pickers'>
					{featureName === 'Chat' && <ChatModeDropdown />}
					<ModelDropdown featureName={featureName} className='' />
				</div>}
				<div className='@@orbit-composer-actions'>
					{threadId && <ContextUsageRing threadId={threadId} />}
					{imageButton}
					{isStreaming && loadingIcon}
					{isStreaming && <ButtonStop onClick={onAbort} />}
					{(!isStreaming || hasMessageToSubmit) && <ButtonSubmit
						onClick={onSubmit}
						disabled={isDisabled}
						disabledReason={disabledReason}
						tooltip={isStreaming ? 'Add to queue' : 'Send'}
					/>}
				</div>
			</div>
		</div>
	);
};
