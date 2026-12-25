/*---------------------------------------------------------------------------------------------
 *  Copyright 2025 Glass Devtools, Inc. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------------*/

import React from 'react';
import { ChevronLeft } from 'lucide-react';
import { ApprovalGhostButton } from '../../toolApproval/ApprovalButton.js';

/** VS Code–aligned tokens for AskQuestion surfaces */
export const askQuestionTheme = {
	panelBg: 'var(--vscode-sideBar-background, var(--vscode-editor-background))',
	panelBorder: 'var(--vscode-panel-border)',
	descFg: 'var(--vscode-descriptionForeground)',
	fg: 'var(--vscode-foreground)',
	hoverBg: 'var(--vscode-list-hoverBackground)',
	selectedBg: 'var(--vscode-list-activeSelectionBackground)',
	selectedFg: 'var(--vscode-list-activeSelectionForeground)',
	focusBorder: 'var(--vscode-focusBorder)',
	buttonBg: 'var(--vscode-button-background)',
	buttonFg: 'var(--vscode-button-foreground)',
	buttonHover: 'var(--vscode-button-hoverBackground)',
	inputBg: 'var(--vscode-input-background)',
	inputBorder: 'var(--vscode-input-border, var(--vscode-panel-border))',
	toolbarHover: 'var(--vscode-toolbar-hoverBackground)',
	subtleDivider: 'var(--void-border-3)',
} as const;

export const KbdHint = ({ children }: { children: React.ReactNode }) => (
	<kbd
		className="inline-flex items-center justify-center min-w-[1.25rem] px-1 py-px rounded text-xs font-sans leading-none"
		style={{
			color: askQuestionTheme.descFg,
			background: 'var(--void-toolbar-hover-bg)',
			border: `1px solid ${askQuestionTheme.subtleDivider}`,
		}}
	>
		{children}
	</kbd>
);

export const AskQuestionProgress = ({
	activeIndex,
	total,
	onStepClick,
	isInteractive = true,
}: {
	activeIndex: number;
	total: number;
	/** Jump to a previous step (index must be < activeIndex). */
	onStepClick?: (index: number) => void;
	isInteractive?: boolean;
}) => {
	if (total <= 1) {
		return null;
	}
	return (
		<div className="flex items-center gap-2 flex-shrink-0" aria-label={`Question ${activeIndex + 1} of ${total}`}>
			<div className="flex items-center gap-1">
				{Array.from({ length: total }, (_, i) => {
					const isCurrent = i === activeIndex;
					const isPast = i < activeIndex;
					const canJump = isInteractive && isPast && !!onStepClick;
					const DotTag = canJump ? 'button' : 'span';
					return (
						<DotTag
							key={i}
							type={canJump ? 'button' : undefined}
							disabled={canJump ? false : undefined}
							title={canJump ? `Go back to question ${i + 1}` : undefined}
							aria-label={canJump ? `Go back to question ${i + 1}` : isCurrent ? `Question ${i + 1} (current)` : `Question ${i + 1}`}
							onClick={canJump ? () => onStepClick!(i) : undefined}
							className={`rounded-full transition-all duration-200 ${canJump ? 'cursor-pointer hover:opacity-100' : ''}`}
							style={{
								width: isCurrent ? 14 : 5,
								height: 5,
								padding: 0,
								border: 'none',
								background: isCurrent
									? askQuestionTheme.focusBorder
									: isPast
										? 'var(--vscode-descriptionForeground)'
										: 'var(--void-border-2)',
								opacity: i <= activeIndex ? (canJump ? 0.85 : 1) : 0.7,
							}}
							onMouseEnter={canJump ? (e) => {
								(e.currentTarget as HTMLElement).style.background = askQuestionTheme.focusBorder;
								(e.currentTarget as HTMLElement).style.opacity = '1';
							} : undefined}
							onMouseLeave={canJump ? (e) => {
								(e.currentTarget as HTMLElement).style.background = 'var(--vscode-descriptionForeground)';
								(e.currentTarget as HTMLElement).style.opacity = '0.85';
							} : undefined}
						/>
					);
				})}
			</div>
			<span
				className="text-[11px] tabular-nums"
				style={{ color: askQuestionTheme.descFg }}
			>
				{activeIndex + 1} / {total}
			</span>
		</div>
	);
};

export const AskQuestionBackButton = ({
	disabled,
	onClick,
	label,
}: {
	disabled: boolean;
	onClick: () => void;
	label: string;
}) => (
	<ApprovalGhostButton
		disabled={disabled}
		onClick={onClick}
		ariaLabel="Go back to previous question"
	>
		<ChevronLeft size={13} strokeWidth={2.25} className="flex-shrink-0 opacity-80" />
		<span>{label}</span>
		<KbdHint>←</KbdHint>
	</ApprovalGhostButton>
);

type OptionRowProps = {
	letter: string;
	label: string;
	isSelected: boolean;
	isInteractive: boolean;
	isOther?: boolean;
	onClick: () => void;
};

export const AskQuestionOptionRow = ({
	letter,
	label,
	isSelected,
	isInteractive,
	isOther = false,
	onClick,
}: OptionRowProps) => {
	return (
		<button
			type="button"
			role='option'
			aria-selected={isSelected}
			disabled={!isInteractive}
			onClick={onClick}
			className='@@ot-option'
		>
			<kbd aria-hidden>{letter}</kbd>
			<span className={isOther && !isSelected ? 'opacity-80' : ''}>{label}</span>
		</button>
	);
};

export const AskQuestionOtherInput = ({
	value,
	disabled,
	placeholder,
	onChange,
	onEnter,
	onBack,
}: {
	value: string;
	disabled: boolean;
	placeholder: string;
	onChange: (v: string) => void;
	onEnter: () => void;
	onBack?: () => void;
}) => (
	<input
		autoFocus
		type="text"
		placeholder={placeholder}
		value={value}
		disabled={disabled}
		onChange={(e) => onChange(e.target.value)}
		onKeyDown={(e) => {
			if (e.key === 'Enter') {
				e.preventDefault();
				onEnter();
			} else if (e.key === 'ArrowLeft' && !value.trim() && onBack) {
				e.preventDefault();
				onBack();
			}
		}}
		className="w-full rounded-md px-2.5 py-2 text-sm outline-none transition-[border-color,box-shadow] duration-150"
		style={{
			
			color: askQuestionTheme.fg,
			background: askQuestionTheme.inputBg,
			border: `1px solid ${askQuestionTheme.inputBorder}`,
		}}
		onFocus={(e) => {
			e.currentTarget.style.borderColor = askQuestionTheme.focusBorder;
			e.currentTarget.style.boxShadow = `0 0 0 1px ${askQuestionTheme.focusBorder}`;
		}}
		onBlur={(e) => {
			e.currentTarget.style.borderColor = askQuestionTheme.inputBorder;
			e.currentTarget.style.boxShadow = 'none';
		}}
	/>
);