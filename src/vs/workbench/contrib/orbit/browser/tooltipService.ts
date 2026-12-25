/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { mountReactLazily } from './helpers/mountReactLazily.js';
import { h } from '../../../../base/browser/dom.js';
import { mainWindow } from '../../../../base/browser/window.js';

// Tooltip contribution that mounts the component at startup
export class TooltipContribution extends Disposable implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.voidTooltip';

	constructor(
		@IInstantiationService private readonly instantiationService: IInstantiationService,
	) {
		super();
		this.initializeTooltip();
	}

	private initializeTooltip(): void {
		const workbench = mainWindow.document.querySelector('.monaco-workbench');

		if (workbench) {
			// Create a container element for the tooltip using h function
			const tooltipContainer = h('div.void-tooltip-container').root;
			// Size the container 0×0 at the window origin. Without this, the bare
			// <div> defaults to position:static + auto dimensions; when react-tooltip
			// renders into it, Chromium can promote the subtree to a compositor layer
			// with an opaque WHITE backing store, blanking the whole main window while
			// still passing pointer-events through (the "white sheet" bug). Inline
			// styles here guarantee the fix even if CSS hasn't loaded yet.
			Object.assign(tooltipContainer.style, {
				position: 'absolute',
				top: '0',
				left: '0',
				width: '0',
				height: '0',
				overflow: 'visible',
				pointerEvents: 'none',
				zIndex: '10000',
			} as Partial<CSSStyleDeclaration>);
			workbench.appendChild(tooltipContainer);

			this._register(mountReactLazily(this.instantiationService, tooltipContainer, async () => (await import('./react/out/orbit-tooltip/index.js')).mountVoidTooltip));

			// Register cleanup for the DOM element
			this._register(toDisposable(() => {
				if (tooltipContainer.parentElement) {
					tooltipContainer.parentElement.removeChild(tooltipContainer);
				}
			}));
		}
	}
}

registerWorkbenchContribution2(TooltipContribution.ID, TooltipContribution, WorkbenchPhase.Eventually);
