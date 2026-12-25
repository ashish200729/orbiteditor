/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import React from 'react';

type ApprovalButtonProps = {
	children: React.ReactNode;
	disabled?: boolean;
	ariaLabel?: string;
	title?: string;
	onClick?: () => void;
	className?: string;
};

const ApprovalButton = ({ children, disabled = false, ariaLabel, title, onClick, className = '', kind }: ApprovalButtonProps & { kind: 'quiet' | 'secondary' | 'primary' }) => (
	<button
		type='button'
		disabled={disabled}
		aria-label={ariaLabel}
		title={title}
		onClick={onClick}
		data-kind={kind}
		className={`@@ot-approval-btn ${className}`}
	>
		{children}
	</button>
);

/** Skip, Back: text only. */
export const ApprovalGhostButton = (props: ApprovalButtonProps) => <ApprovalButton {...props} kind='quiet' />;

/** Always run, Always allow: a border, no fill. */
export const ApprovalPillButton = (props: ApprovalButtonProps) => <ApprovalButton {...props} kind='secondary' />;

/** Run, Approve, Continue: the one filled button of a card. */
export const ApprovalPrimaryButton = ({ children, showEnterHint = false, ...props }: ApprovalButtonProps & { showEnterHint?: boolean }) => (
	<ApprovalButton {...props} kind='primary'>
		{children}
		{showEnterHint && <kbd aria-hidden>⏎</kbd>}
	</ApprovalButton>
);
