/*---------------------------------------------------------------------------------------------
 *  Copyright 2025 Glass Devtools, Inc. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------------*/

/** Colors for the approval previews and the runner cards. Every value is a theme variable. */
export const toolApprovalTheme = {
	fg: 'var(--vscode-foreground)',
	descFg: 'var(--vscode-descriptionForeground)',
	panelBg: 'var(--vscode-editor-background)',
	panelBorder: 'var(--void-border-3)',
	subtleDivider: 'var(--void-border-3)',
	terminalBg: 'var(--vscode-textCodeBlock-background)',
	terminalBorder: 'var(--void-border-3)',
	buttonBg: 'var(--vscode-button-background)',
	buttonFg: 'var(--vscode-button-foreground)',
	primaryShadow: 'none',
} as const;
