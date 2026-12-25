/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import '../styles.css'
import { Tooltip } from 'react-tooltip';
import 'react-tooltip/dist/react-tooltip.css';

/** The one tooltip of a window. Any element with `data-tooltip-id='void-tooltip'` and `data-tooltip-content` uses it. */
export const VoidTooltip = () => (
	<>
		{/* Outside of the React scope, so the editor's own colors are used directly. */}
		<style>{`
			#void-tooltip {
				max-width: 320px;
				padding: 3px 8px;
				border: 1px solid var(--vscode-editorHoverWidget-border, var(--vscode-contrastBorder, transparent));
				border-radius: 4px;
				background: var(--vscode-editorHoverWidget-background);
				color: var(--vscode-editorHoverWidget-foreground);
				box-shadow: 0 2px 8px var(--vscode-widget-shadow);
				font-size: 12px;
				line-height: 18px;
				overflow-wrap: anywhere;
				white-space: pre-line;
				z-index: 999999;
			}
		`}</style>
		<Tooltip id='void-tooltip' opacity={1} noArrow offset={6} delayShow={400} globalCloseEvents={{ escape: true, scroll: true, clickOutsideAnchor: true }} closeEvents={{ mouseleave: true, blur: true, click: true }} />
	</>
);
