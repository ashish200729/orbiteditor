/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import type { PostHog } from 'posthog-node';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { isLinux, isMacintosh, isWindows } from '../../../../base/common/platform.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IEnvironmentMainService } from '../../../../platform/environment/electron-main/environmentMainService.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { IProductService } from '../../../../platform/product/common/productService.js';
import { StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { IApplicationStorageMainService } from '../../../../platform/storage/electron-main/storageMainService.js';
import { TelemetryLevel } from '../../../../platform/telemetry/common/telemetry.js';
import { getTelemetryLevel } from '../../../../platform/telemetry/common/telemetryUtils.js';
import { IMetricsService } from '../common/metricsService.js';
import { sanitizeMetricsEvent, sanitizeMetricsProperties } from '../common/metricsSanitizer.js';
import { getCurrentOrbitVersion } from '../common/orbitUpdateManifest.js';
import { OPT_OUT_KEY } from '../common/storageKeys.js';

/**
 * Sends anonymous usage events. Nothing leaves the machine in a development build, when the user opted out in Orbit's
 * settings, or when `telemetry.telemetryLevel` is anything but `all`; the choice is read for every event, so a change
 * applies at once. What an event may contain is decided in metricsSanitizer.ts.
 */
export class MetricsMainService extends Disposable implements IMetricsService {
	declare readonly _serviceBrand: undefined;

	private client: Promise<PostHog> | undefined;

	constructor(
		@IProductService private readonly productService: IProductService,
		@IEnvironmentMainService private readonly environmentService: IEnvironmentMainService,
		@IApplicationStorageMainService private readonly applicationStorage: IApplicationStorageMainService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@ILogService private readonly logService: ILogService,
	) {
		super();
	}

	private isAllowed(): boolean {
		return this.environmentService.isBuilt
			&& !this.environmentService.disableTelemetry
			&& getTelemetryLevel(this.configurationService) === TelemetryLevel.USAGE
			&& !this.applicationStorage.getBoolean(OPT_OUT_KEY, StorageScope.APPLICATION, false);
	}

	/** A random id for this installation. The user-target copy exists since the first releases. */
	private storedId(key: string, target: StorageTarget, initial = generateUuid()): string {
		const stored = this.applicationStorage.get(key, StorageScope.APPLICATION);
		if (stored !== undefined) {
			return stored;
		}
		this.applicationStorage.store(key, initial, StorageScope.APPLICATION, target);
		return initial;
	}

	private get distinctId(): string {
		return this.storedId('void.app.machineId', StorageTarget.MACHINE);
	}

	private getClient(): Promise<PostHog> {
		return this.client ??= (async () => {
			const { PostHog } = await import('posthog-node');
			const client = new PostHog('phc_UanIdujHiLp55BkUTjB1AuBXcasVkdqRwgnwRlWESH2', { host: 'https://us.i.posthog.com' });
			client.on('error', error => this.logService.trace('[Metrics] Could not send', error));
			client.identify({ distinctId: this.distinctId, properties: this.identity() });
			return client;
		})();
	}

	private identity() {
		const { commit, version, orbitVersion, quality } = this.productService;
		return {
			commit,
			vscodeVersion: version,
			orbitVersion: getCurrentOrbitVersion(version, orbitVersion),
			quality,
			os: isWindows ? 'windows' : isMacintosh ? 'mac' : isLinux ? 'linux' : null,
			platform: process.platform,
			arch: process.arch,
			distinctIdUser: this.storedId('void.app.userMachineId', StorageTarget.USER),
			isDevMode: !this.environmentService.isBuilt,
		};
	}

	capture(event: string, params: Record<string, unknown>): void {
		void this.send(event, params).catch(error => this.logService.trace('[Metrics] Could not record an event', error));
	}

	private async send(event: string, params: Record<string, unknown>): Promise<void> {
		await this.applicationStorage.whenReady;
		if (this.isAllowed()) {
			(await this.getClient()).capture({ distinctId: this.distinctId, event: sanitizeMetricsEvent(event), properties: sanitizeMetricsProperties(params) });
		}
	}

	setOptOut(optOut: boolean): void {
		if (optOut) {
			this.applicationStorage.store(OPT_OUT_KEY, true, StorageScope.APPLICATION, StorageTarget.MACHINE);
		} else {
			this.applicationStorage.remove(OPT_OUT_KEY, StorageScope.APPLICATION);
		}
	}

	async getDebuggingProperties(): Promise<object> {
		await this.applicationStorage.whenReady;
		return { ...this.identity(), distinctId: this.distinctId, sendsUsageData: this.isAllowed() };
	}
}
