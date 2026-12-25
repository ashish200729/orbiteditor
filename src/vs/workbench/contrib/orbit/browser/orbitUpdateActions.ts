/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import { toAction } from '../../../../base/common/actions.js';
import { disposableTimeout } from '../../../../base/common/async.js';
import { Disposable, IDisposable } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { createDecorator, ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { INotificationHandle, INotificationService, Severity } from '../../../../platform/notification/common/notification.js';
import { IOpenerService } from '../../../../platform/opener/common/opener.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { IMetricsService } from '../common/metricsService.js';
import { ORBIT_RELEASES_URL } from '../common/orbitUpdateManifest.js';
import { automaticUpdateChecks, shouldOfferUpdate } from '../common/orbitUpdatePolicy.js';
import { IVoidUpdateService } from '../common/orbitUpdateService.js';
import { VoidCheckUpdateRespose } from '../common/orbitUpdateServiceTypes.js';
import { IChatThreadService } from './chatThreadService.js';

const FIRST_CHECK_MS = 30 * 1000;
const CHECK_EVERY_MS = 3 * 60 * 60 * 1000;

interface IOrbitUpdateUi {
	readonly _serviceBrand: undefined;
	checkNow(): Promise<void>;
	checkQuietly(): Promise<void>;
}

const IOrbitUpdateUi = createDecorator<IOrbitUpdateUi>('orbitUpdateUi');

class OrbitUpdateUi implements IOrbitUpdateUi {
	declare readonly _serviceBrand: undefined;

	private notification: INotificationHandle | undefined;
	private offeredVersion: string | undefined;

	constructor(
		@IVoidUpdateService private readonly updateService: IVoidUpdateService,
		@INotificationService private readonly notificationService: INotificationService,
		@IDialogService private readonly dialogService: IDialogService,
		@IOpenerService private readonly openerService: IOpenerService,
		@IChatThreadService private readonly chatThreadService: IChatThreadService,
		@IMetricsService private readonly metricsService: IMetricsService,
		@ILogService private readonly logService: ILogService,
	) { }

	async checkNow(): Promise<void> {
		const status = this.notificationService.status(localize('orbit.update.checking', "Checking for Orbit updates..."));
		try {
			const result = await this.updateService.check(true);
			this.report('Manual', result);
			this.show(result ?? { message: localize('orbit.update.failed', "Orbit could not check for updates."), action: 'openRelease' });
		} catch (error) {
			this.logService.error('[Orbit Update] Check failed', error);
			this.show({ message: localize('orbit.update.failed', "Orbit could not check for updates."), action: 'openRelease' });
		} finally {
			status.dispose();
		}
	}

	/** Checks in the background. Only a ready update is worth interrupting for; the log has the rest. */
	async checkQuietly(): Promise<void> {
		try {
			const result = await this.updateService.check(false);
			this.report('Auto', result);
			if (shouldOfferUpdate(result, this.offeredVersion)) {
				this.show(result);
			}
		} catch (error) {
			this.logService.warn('[Orbit Update] Background check failed', error);
		}
	}

	private report(kind: 'Manual' | 'Auto', result: VoidCheckUpdateRespose): void {
		const outcome = result?.message ? (result.action === 'install' ? 'Yes' : 'No') : result ? 'No' : 'Error';
		this.metricsService.capture(`Orbit Update ${kind}: ${outcome}`, {});
	}

	private show(result: VoidCheckUpdateRespose): void {
		if (!result?.message) {
			return;
		}
		this.notification?.close();
		if (!result.action) {
			this.notification = this.notificationService.notify({ severity: Severity.Info, message: result.message });
			return;
		}
		const releases = toAction({ id: 'orbit.updater.openRelease', label: localize('orbit.update.releases', "View releases"), run: () => this.openerService.open(URI.parse(ORBIT_RELEASES_URL), { openExternal: true }) });
		if (result.action === 'install') {
			this.offeredVersion = result.version;
		}
		this.notification = this.notificationService.notify({
			severity: Severity.Info,
			message: result.message,
			sticky: result.action === 'install',
			actions: {
				primary: result.action === 'install'
					? [toAction({ id: 'orbit.updater.install', label: localize('orbit.update.install', "Restart to update"), run: () => this.install() }), releases]
					: [releases],
			},
		});
	}

	private async install(): Promise<void> {
		const isAgentRunning = Object.values(this.chatThreadService.streamState).some(s => s?.isRunning !== undefined);
		if (isAgentRunning) {
			const { confirmed } = await this.dialogService.confirm({
				type: Severity.Warning,
				message: localize('orbit.update.agentRunning', "An agent is still working"),
				detail: localize('orbit.update.agentRunningDetail', "Installing the update restarts Orbit and stops the agent."),
				primaryButton: localize('orbit.update.stopAndInstall', "Stop agent and update"),
			});
			if (!confirmed) {
				this.offeredVersion = undefined; // ask again at the next check
				return;
			}
		}
		try {
			await this.updateService.install();
		} catch (error) {
			this.logService.error('[Orbit Update] Install failed', error);
			this.show({ message: localize('orbit.update.installFailed', "The update could not be installed: {0}", error instanceof Error ? error.message : String(error)), action: 'openRelease' });
		}
	}
}

registerSingleton(IOrbitUpdateUi, OrbitUpdateUi, InstantiationType.Delayed);

registerAction2(class extends Action2 {
	constructor() {
		super({
			f1: true,
			id: 'void.voidCheckUpdate',
			title: localize2('voidCheckUpdate', 'Orbit: Check for Updates'),
		});
	}
	run(accessor: ServicesAccessor): Promise<void> {
		return accessor.get(IOrbitUpdateUi).checkNow();
	}
});

class OrbitUpdateContribution extends Disposable implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.void.voidUpdate';

	constructor(
		@IOrbitUpdateUi updateUi: IOrbitUpdateUi,
		@IConfigurationService configurationService: IConfigurationService,
	) {
		super();
		// Read the setting at each check so a change needs no restart.
		const checks = () => automaticUpdateChecks(configurationService.getValue<string>('update.mode'));
		let timer: IDisposable | undefined;
		const schedule = (delay: number, kind: 'onStart' | 'periodically') => {
			timer = disposableTimeout(async () => {
				if (checks()[kind]) {
					await updateUi.checkQuietly();
				}
				if (!this._store.isDisposed) {
					schedule(CHECK_EVERY_MS, 'periodically');
				}
			}, delay);
		};
		schedule(FIRST_CHECK_MS, 'onStart');
		this._register({ dispose: () => timer?.dispose() });
	}
}

registerWorkbenchContribution2(OrbitUpdateContribution.ID, OrbitUpdateContribution, WorkbenchPhase.Eventually);
