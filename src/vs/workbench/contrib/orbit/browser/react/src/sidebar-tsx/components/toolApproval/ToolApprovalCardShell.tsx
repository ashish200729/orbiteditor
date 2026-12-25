/*---------------------------------------------------------------------------------------------
 *  Copyright 2025 Glass Devtools, Inc. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------------*/

import React from 'react';

/** A tool that waits for the user: what it is, what it will do, and the answer. */
export type ToolApprovalCardShellProps = {
	/** Header row: icon + title. */
	header: React.ReactNode;
	/** Tool-specific preview body (command, params, etc). */
	children?: React.ReactNode;
	/** Footer: approve/deny actions + auto-approve toggle. */
	footer?: React.ReactNode;
	/** When true, the card shows the active focus border (pending tool matches). */
	isActive?: boolean;
	/** Extra className for the outer wrapper. */
	className?: string;
};

export const ToolApprovalCardShell = React.memo(({
	header,
	children,
	footer,
	isActive = false,
	className = '',
}: ToolApprovalCardShellProps) => {
	return (
		<div className={`@@ot-card ${className}`} data-active={isActive}>
			{header}
			{children}
			{footer}
		</div>
	);
});
