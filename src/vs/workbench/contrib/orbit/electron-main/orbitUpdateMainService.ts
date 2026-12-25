/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import { spawn } from 'child_process';
import * as fs from 'fs';
import { tmpdir } from 'os';
import * as path from 'path';
import { CancellationToken, CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { isLinux, isMacintosh, isWindows } from '../../../../base/common/platform.js';
import { URI } from '../../../../base/common/uri.js';
import { checksum } from '../../../../base/node/crypto.js';
import * as pfs from '../../../../base/node/pfs.js';
import { IEnvironmentMainService } from '../../../../platform/environment/electron-main/environmentMainService.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { ILifecycleMainService } from '../../../../platform/lifecycle/electron-main/lifecycleMainService.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { IProductService } from '../../../../platform/product/common/productService.js';
import { asJson, IRequestService } from '../../../../platform/request/common/request.js';
import { compareOrbitVersions, getCurrentOrbitVersion, getOrbitPlatformAssetKey, getOrbitUpdateManifestUrl, IOrbitUpdateManifest, isTrustedOrbitUpdateAssetUrl, isValidOrbitVersion, normalizeOrbitVersion, ORBIT_UPDATE_REPO } from '../common/orbitUpdateManifest.js';
import { IVoidUpdateService } from '../common/orbitUpdateService.js';
import { VoidCheckUpdateRespose } from '../common/orbitUpdateServiceTypes.js';
import { preflightMacInstall, resolveMacAppBundlePath, resolveMacInstallTarget, spawnMacDmgInstaller } from './orbitUpdateInstall.darwin.js';
import { detectLinuxPackageType, prepareLinuxUpdateInstall } from './orbitUpdateInstall.linux.js';
import { verifyOrbitManifestSignature } from './orbitUpdateSignature.js';

class OrbitManifestSignatureError extends Error { }

interface IDownloadedUpdate {
	readonly version: string;
	readonly packagePath: string;
	readonly sha256: string;
}

// Requests must never hang indefinitely — the update UI has no way to cancel
// a stuck check, so every network call needs an explicit timeout. These only
// bound time-to-first-response (the timer clears once headers arrive), so a
// slow-but-progressing download is unaffected.
const MANIFEST_REQUEST_TIMEOUT_MS = 10_000;
const DOWNLOAD_CONNECT_TIMEOUT_MS = 20_000;
// Gives up on a download that stops sending, so a stalled connection cannot block every later check.
const DOWNLOAD_STALL_TIMEOUT_MS = 60_000;

export class VoidMainUpdateService extends Disposable implements IVoidUpdateService {
	_serviceBrand: undefined;

	private _downloadPromise: Promise<IDownloadedUpdate | undefined> | undefined;
	private _downloadedUpdate: IDownloadedUpdate | undefined;
	private readonly _linuxPackageType = isLinux ? detectLinuxPackageType() : undefined;

	constructor(
		@IProductService private readonly _productService: IProductService,
		@IEnvironmentMainService private readonly _envMainService: IEnvironmentMainService,
		@IRequestService private readonly _requestService: IRequestService,
		@IFileService private readonly _fileService: IFileService,
		@ILogService private readonly _logService: ILogService,
		@ILifecycleMainService private readonly _lifecycleMainService: ILifecycleMainService,
	) {
		super();
	}

	async check(explicit: boolean): Promise<VoidCheckUpdateRespose> {
		if (!this._envMainService.isBuilt) {
			return explicit
				? { message: 'This is a development build. Updates are available in release builds only.' }
				: { message: null };
		}

		try {
			const manifest = await this._fetchManifest();
			const platformKey = getOrbitPlatformAssetKey(this._linuxPackageType);
			const asset = manifest.assets[platformKey];

			if (!asset?.url) {
				this._logService.warn(`[Orbit Update] No asset for platform ${platformKey} in manifest`);
				return this._manifestErrorResponse(explicit, `No update package is published yet for ${platformKey}.`);
			}

			if (!asset.sha256) {
				this._logService.warn(`[Orbit Update] Asset for platform ${platformKey} has no sha256 checksum; refusing to auto-install it`);
				return this._manifestErrorResponse(explicit, `The update for ${platformKey} can't be verified. Please download it manually from the releases page.`);
			}
			if (!/^[0-9a-f]{64}$/i.test(asset.sha256) || !isTrustedOrbitUpdateAssetUrl(asset.url, manifest.version)) {
				this._logService.warn(`[Orbit Update] Asset metadata for platform ${platformKey} is invalid`);
				return this._manifestErrorResponse(explicit, `The update for ${platformKey} has invalid security metadata. Please download it manually from the releases page.`);
			}

			const currentVersion = getCurrentOrbitVersion(this._productService.version, this._productService.orbitVersion);
			const latestVersion = manifest.version;

			this._logService.info(`[Orbit Update] Current=${currentVersion} Latest=${latestVersion} Platform=${platformKey}`);

			if (compareOrbitVersions(currentVersion, latestVersion) >= 0) {
				if (this._downloadedUpdate && compareOrbitVersions(this._downloadedUpdate.version, latestVersion) < 0) {
					this._downloadedUpdate = undefined;
				}
				return explicit ? { message: 'Orbit is up-to-date!' } : { message: null };
			}

			if (this._downloadedUpdate?.version === latestVersion && await this._verifyCachedDownload(this._downloadedUpdate.packagePath, asset.sha256)) {
				return {
					message: explicit
						? `Orbit ${latestVersion} is downloaded and ready to install.`
						: `A new version of Orbit (${latestVersion}) is ready to install.`,
					action: 'install',
					version: latestVersion,
				};
			}

			if (this._downloadPromise) {
				await this._downloadPromise;
				if (this._downloadedUpdate?.version === latestVersion) {
					return {
						message: explicit
							? `Orbit ${latestVersion} is downloaded and ready to install.`
							: `A new version of Orbit (${latestVersion}) is ready to install.`,
						action: 'install',
						version: latestVersion,
					};
				}
			}

			this._downloadPromise = this._downloadUpdate(latestVersion, asset.url, asset.sha256).finally(() => { this._downloadPromise = undefined; });
			const downloaded = await this._downloadPromise;

			if (!downloaded) {
				return this._manifestErrorResponse(explicit, 'The update download failed. Please try again in a few minutes.');
			}

			return {
				message: explicit
					? `Orbit ${latestVersion} is downloaded and ready to install.`
					: `A new version of Orbit (${latestVersion}) is ready to install.`,
				action: 'install',
				version: latestVersion,
			};
		} catch (error) {
			this._logService.error('[Orbit Update] Check failed', error);
			return this._manifestErrorResponse(explicit, `Update check failed: ${error}`);
		}
	}

	async install(): Promise<void> {
		if (!this._downloadedUpdate || !await pfs.Promises.exists(this._downloadedUpdate.packagePath)) {
			throw new Error('No downloaded update is available to install.');
		}

		const { packagePath, sha256 } = this._downloadedUpdate;
		// The file can have changed since the download, and on Linux it is installed as root.
		if (!await this._verifyCachedDownload(packagePath, sha256)) {
			this._downloadedUpdate = undefined;
			throw new Error('The downloaded update is damaged. Check for updates again to download a fresh copy.');
		}
		this._logService.info(`[Orbit Update] Installing from ${packagePath}`);

		if (isWindows) {
			spawn(packagePath, ['/silent', '/mergetasks=runcode,!desktopicon,!quicklaunchicon'], {
				detached: true,
				stdio: 'ignore',
				windowsVerbatimArguments: true,
			});
			await this._lifecycleMainService.quit(true);
			return;
		}

		if (isMacintosh) {
			if (!packagePath.toLowerCase().endsWith('.dmg')) {
				throw new Error('macOS updates must be distributed as a .dmg file.');
			}

			const appName = `${this._productService.nameLong}.app`;
			const currentBundle = resolveMacAppBundlePath();
			const installTarget = resolveMacInstallTarget(appName, currentBundle);
			const logPath = path.join(tmpdir(), 'orbit-editor-updates', 'install.log');

			this._logService.info(`[Orbit Update] macOS install: dmg=${packagePath} target=${installTarget}`);

			// Verify the update can actually install before quitting — otherwise a corrupt
			// DMG or unwritable install target only fails inside the detached post-quit
			// script, leaving the user with no running app and no visible error.
			await preflightMacInstall(packagePath, appName, installTarget);

			spawnMacDmgInstaller({
				dmgPath: packagePath,
				appName,
				installTarget,
				currentPid: process.pid,
				logPath,
			});

			await this._lifecycleMainService.quit(true);
			return;
		}

		if (isLinux) {
			await prepareLinuxUpdateInstall(packagePath, this._productService.nameLong);
			await this._lifecycleMainService.quit(true);
			return;
		}

		throw new Error('Automatic install is not supported on this platform.');
	}

	private async _fetchManifest(): Promise<IOrbitUpdateManifest> {
		try {
			const response = await this._requestService.request({
				type: 'GET',
				url: getOrbitUpdateManifestUrl(),
				headers: { Accept: 'application/json' },
				timeout: MANIFEST_REQUEST_TIMEOUT_MS,
			}, CancellationToken.None);

			if (response.res.statusCode !== 200) {
				throw new Error(`Manifest request failed with ${response.res.statusCode}`);
			}

			const manifest = await asJson<IOrbitUpdateManifest>(response);
			if (!manifest?.version || !manifest.assets || !isValidOrbitVersion(manifest.version)) {
				throw new Error('Manifest is missing version or assets');
			}
			// The sha256 check alone only proves the binary matches what the
			// manifest claims — it doesn't prove the manifest is ours. Without
			// an independent signature, anyone who can write to the GitHub repo
			// (or MITM the raw.githubusercontent.com fetch) could publish a
			// self-consistent malicious manifest+binary pair that auto-installs.
			if (!verifyOrbitManifestSignature(manifest)) {
				throw new OrbitManifestSignatureError('Manifest signature is missing or invalid — refusing to trust it');
			}
			return manifest;
		} catch (error) {
			// Signature failures must not fall back to the GitHub Releases API —
			// that path omits per-asset sha256 checksums, and check() already
			// refuses to auto-install without them. Treating a bad signature like
			// a transport error would silently break auto-updates for everyone.
			if (error instanceof OrbitManifestSignatureError) {
				this._logService.error('[Orbit Update] Manifest signature is missing or invalid — refusing unsigned fallback', error);
				throw error;
			}
			this._logService.warn('[Orbit Update] Manifest fetch failed, trying GitHub Releases API', error);
			return this._fetchManifestFromGitHubReleases();
		}
	}

	private async _fetchManifestFromGitHubReleases(): Promise<IOrbitUpdateManifest> {
		const response = await this._requestService.request({
			type: 'GET',
			url: `https://api.github.com/repos/${ORBIT_UPDATE_REPO}/releases/latest`,
			headers: { Accept: 'application/vnd.github+json' },
			timeout: MANIFEST_REQUEST_TIMEOUT_MS,
		}, CancellationToken.None);

		if (response.res.statusCode !== 200) {
			throw new Error(`GitHub Releases API returned ${response.res.statusCode}`);
		}

		const release = await asJson<{
			tag_name: string;
			assets: { name: string; browser_download_url: string }[];
		}>(response);

		if (!release?.tag_name || !release.assets) {
			throw new Error('GitHub Releases API returned an invalid payload');
		}

		const platformKey = getOrbitPlatformAssetKey(this._linuxPackageType);
		const assets: IOrbitUpdateManifest['assets'] = {};

		for (const releaseAsset of release.assets) {
			const name = releaseAsset.name.toLowerCase();
			if (name.includes('darwin') && name.includes('arm64')) {
				assets['darwin-arm64'] = { url: releaseAsset.browser_download_url };
			} else if (name.includes('darwin') && (name.includes('x64') || name.includes('intel'))) {
				assets['darwin-x64'] = { url: releaseAsset.browser_download_url };
			} else if (name.includes('win32') && name.endsWith('.exe')) {
				assets['win32-x64'] = { url: releaseAsset.browser_download_url };
			} else if (name.includes('linux')) {
				const arch = name.includes('arm64') || name.includes('aarch64') ? 'arm64' : 'x64';
				if (name.endsWith('.deb')) {
					assets[`linux-${arch}-deb`] = { url: releaseAsset.browser_download_url };
				} else if (name.endsWith('.rpm')) {
					assets[`linux-${arch}-rpm`] = { url: releaseAsset.browser_download_url };
				} else if (name.endsWith('.appimage')) {
					assets[`linux-${arch}-appimage`] = { url: releaseAsset.browser_download_url };
				}
			}
		}

		if (!assets[platformKey]) {
			throw new Error(`Latest GitHub release does not contain an asset for ${platformKey}`);
		}

		this._logService.warn('[Orbit Update] Using GitHub Releases API fallback — assets from this path have no sha256 and will not be auto-installed until update/latest.json is reachable again');

		return {
			version: normalizeOrbitVersion(release.tag_name),
			assets,
		};
	}

	private async _verifyCachedDownload(downloadPath: string, sha256hash?: string): Promise<boolean> {
		if (!await pfs.Promises.exists(downloadPath)) {
			return false;
		}
		if (!sha256hash) {
			// No checksum to verify against — never trust a cached file blindly.
			return false;
		}
		try {
			await checksum(downloadPath, sha256hash);
			return true;
		} catch (error) {
			this._logService.warn('[Orbit Update] Cached download failed checksum verification, re-downloading', error);
			await fs.promises.unlink(downloadPath).catch(() => undefined);
			return false;
		}
	}

	private async _downloadUpdate(version: string, url: string, sha256: string): Promise<IDownloadedUpdate | undefined> {
		const request = new CancellationTokenSource();
		try {
			// Not the shared temp folder, where another account could create the path first and swap the package.
			const updatesDir = path.join(this._envMainService.userDataPath, 'orbit-updates');
			const cacheDir = path.join(updatesDir, version);
			await fs.promises.mkdir(cacheDir, { recursive: true, mode: 0o700 });
			for (const other of await fs.promises.readdir(updatesDir)) {
				if (other !== version) {
					await fs.promises.rm(path.join(updatesDir, other), { recursive: true, force: true }).catch(() => undefined);
				}
			}

			const fileName = this._getFileNameFromUrl(url);
			const downloadPath = path.join(cacheDir, fileName);
			const tempPath = `${downloadPath}.tmp`;

			if (await this._verifyCachedDownload(downloadPath, sha256)) {
				this._downloadedUpdate = { version, packagePath: downloadPath, sha256 };
				return this._downloadedUpdate;
			}

			this._logService.info(`[Orbit Update] Downloading ${url}`);

			const context = await this._requestService.request({ type: 'GET', url, timeout: DOWNLOAD_CONNECT_TIMEOUT_MS }, request.token);
			if (context.res.statusCode !== 200) {
				throw new Error(`Download failed with status ${context.res.statusCode}`);
			}

			await this._failWhenStalled(this._fileService.writeFile(URI.file(tempPath), context.stream), tempPath);
			await checksum(tempPath, sha256);
			await pfs.Promises.rename(tempPath, downloadPath, false);

			this._downloadedUpdate = { version, packagePath: downloadPath, sha256 };
			this._logService.info(`[Orbit Update] Downloaded to ${downloadPath}`);
			return this._downloadedUpdate;
		} catch (error) {
			this._logService.error('[Orbit Update] Download failed', error);
			request.cancel();
			return undefined;
		} finally {
			request.dispose();
		}
	}

	/** Rejects once `file` has stopped growing for a while. */
	private async _failWhenStalled<T>(download: Promise<T>, file: string): Promise<T> {
		let timer: ReturnType<typeof setInterval> | undefined;
		let lastSize = -1;
		const stalled = new Promise<never>((_resolve, reject) => {
			timer = setInterval(async () => {
				const size = await fs.promises.stat(file).then(s => s.size, () => 0);
				if (size === lastSize) {
					reject(new Error('The download stalled'));
				}
				lastSize = size;
			}, DOWNLOAD_STALL_TIMEOUT_MS);
		});
		try {
			return await Promise.race([download, stalled]);
		} finally {
			clearInterval(timer);
		}
	}

	private _getFileNameFromUrl(url: string): string {
		try {
			const parsed = new URL(url);
			const base = path.basename(parsed.pathname);
			return base || 'orbit-update';
		} catch {
			return 'orbit-update';
		}
	}

	private _manifestErrorResponse(explicit: boolean, message: string): VoidCheckUpdateRespose {
		if (!explicit && !this._envMainService.isBuilt) {
			return { message: null };
		}
		return explicit
			? { message, action: 'openRelease' }
			: { message: null };
	}
}
