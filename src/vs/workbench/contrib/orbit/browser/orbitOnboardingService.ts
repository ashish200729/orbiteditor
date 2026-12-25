/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { mountReactLazily } from './helpers/mountReactLazily.js';
import { IVoidSettingsService } from '../common/orbitSettingsService.js';
import { h } from '../../../../base/browser/dom.js';
import { mainWindow } from '../../../../base/browser/window.js';

/** Mounts the onboarding flow for people who have not finished it, or who restart it from Settings. */
export class OnboardingContribution extends Disposable implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.voidOnboarding';

	constructor(
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IVoidSettingsService private readonly voidSettingsService: IVoidSettingsService,
	) {
		super();
		this.voidSettingsService.waitForInitState.then(() => this.mountIfNeeded());
	}

	private mountIfNeeded(): void {
		if (this._store.isDisposed) {
			return;
		}
		if (this.voidSettingsService.state.globalSettings.isOnboardingComplete) {
			const listener = this._register(this.voidSettingsService.onDidChangeState(() => {
				if (!this.voidSettingsService.state.globalSettings.isOnboardingComplete) {
					this._store.delete(listener);
					this.mountIfNeeded();
				}
			}));
			return;
		}

		const workbench = mainWindow.document.querySelector('.monaco-workbench');
		if (!workbench) {
			return;
		}
		const onboardingContainer = h('div.void-onboarding-container').root;
		workbench.appendChild(onboardingContainer);
		this._register(mountReactLazily(this.instantiationService, onboardingContainer, async () => (await import('./react/out/orbit-onboarding/index.js')).mountVoidOnboarding));
		this._register(toDisposable(() => onboardingContainer.remove()));
	}
}

registerWorkbenchContribution2(OnboardingContribution.ID, OnboardingContribution, WorkbenchPhase.AfterRestored);
