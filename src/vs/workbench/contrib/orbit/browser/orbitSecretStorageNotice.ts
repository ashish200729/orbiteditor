/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { INotificationService, Severity } from '../../../../platform/notification/common/notification.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { IVoidSettingsService } from '../common/orbitSettingsService.js';
import { ORBIT_SECRETS_NOTICE_STORAGE_KEY } from '../common/storageKeys.js';
import { setPendingOrbitSettingsTab } from './orbitSettingsNavigation.js';
import { VOID_OPEN_SETTINGS_ACTION_ID } from './orbitSettingsPane.js';

/** Tells the user, once per kind of problem, that API keys cannot be saved or read. The Providers page keeps showing it. */
class SecretStorageNoticeContribution extends Disposable implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.orbitSecretStorageNotice';

	constructor(
		@IVoidSettingsService private readonly settingsService: IVoidSettingsService,
		@INotificationService private readonly notificationService: INotificationService,
		@IStorageService private readonly storageService: IStorageService,
		@ICommandService private readonly commandService: ICommandService,
	) {
		super();
		void settingsService.waitForInitState.then(() => {
			if (settingsService.didRecoverFromCorruption) {
				notificationService.warn(localize('orbit.settingsRecovered', "Orbit could not read its saved settings and started with defaults. A copy of the unreadable data was kept."));
			}
			this.check();
			this._register(settingsService.onDidChangeState(() => this.check()));
		});
	}

	private check(): void {
		const status = this.settingsService.secretStorageStatus;
		if (status === 'encrypted' || status === 'plaintext') {
			this.storageService.remove(ORBIT_SECRETS_NOTICE_STORAGE_KEY, StorageScope.APPLICATION);
			return;
		}
		// Onboarding covers notifications and shows the same message itself.
		if (!this.settingsService.state.globalSettings.isOnboardingComplete) { return; }
		if (this.storageService.get(ORBIT_SECRETS_NOTICE_STORAGE_KEY, StorageScope.APPLICATION) === status) { return; }
		this.storageService.store(ORBIT_SECRETS_NOTICE_STORAGE_KEY, status, StorageScope.APPLICATION, StorageTarget.MACHINE);

		this.notificationService.prompt(
			Severity.Warning,
			status === 'locked'
				? localize('orbit.keysLocked', "Orbit could not unlock your saved API keys. They are not lost: unlock your system keyring, then try again.")
				: localize('orbit.keysUnsaved', "No system keyring was found, so your API keys will be forgotten when you quit Orbit. All other settings are saved."),
			[
				{ label: localize('orbit.tryAgain', "Try Again"), run: () => this.settingsService.retrySecretStorage() },
				{
					label: localize('orbit.keysOptions', "Show Options"), run: () => {
						setPendingOrbitSettingsTab('providers');
						return this.commandService.executeCommand(VOID_OPEN_SETTINGS_ACTION_ID);
					}
				},
			],
			{ sticky: true },
		);
	}
}

registerWorkbenchContribution2(SecretStorageNoticeContribution.ID, SecretStorageNoticeContribution, WorkbenchPhase.AfterRestored);
