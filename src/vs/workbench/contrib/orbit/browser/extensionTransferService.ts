/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import { VSBuffer } from '../../../../base/common/buffer.js';
import { env } from '../../../../base/common/process.js';
import { basename, dirname, joinPath } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { INativeEnvironmentService } from '../../../../platform/environment/common/environment.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IUserDataProfileService } from '../../../services/userDataProfile/common/userDataProfile.js';
import { extensionsToImport, folderNameOfExtension, InstalledExtension, parseInstalledExtensions } from '../common/extensionTransfer.js';
import { TransferEditorType } from './extensionTransferTypes.js';

export interface IExtensionTransferService {
	readonly _serviceBrand: undefined;
	/** Copies settings, keybindings and extensions from another editor. Returns what went wrong, if anything did. */
	transferExtensions(os: 'mac' | 'windows' | 'linux' | null, fromEditor: TransferEditorType): Promise<string | undefined>;
	/** Editors on this computer that have settings or extensions to import. */
	findInstalledEditors(os: 'mac' | 'windows' | 'linux' | null): Promise<TransferEditorType[]>;
}

export const IExtensionTransferService = createDecorator<IExtensionTransferService>('ExtensionTransferService');

const foldersOfEditor: Record<TransferEditorType, { userData: string; home: string }> = {
	'VS Code': { userData: 'Code', home: '.vscode' },
	'Cursor': { userData: 'Cursor', home: '.cursor' },
	'Windsurf': { userData: 'Windsurf', home: '.windsurf' },
};

const readableError = (error: unknown) => error instanceof Error ? error.message : String(error);

class ExtensionTransferService implements IExtensionTransferService {
	declare readonly _serviceBrand: undefined;

	constructor(
		@IFileService private readonly fileService: IFileService,
		@INativeEnvironmentService private readonly environmentService: INativeEnvironmentService,
		@IUserDataProfileService private readonly userDataProfileService: IUserDataProfileService,
		@INotificationService private readonly notificationService: INotificationService,
	) { }

	async transferExtensions(os: 'mac' | 'windows' | 'linux' | null, fromEditor: TransferEditorType): Promise<string | undefined> {
		const source = this.locate(os, fromEditor);
		if (!source || !(await Promise.all([source.user, source.extensions].map(f => this.fileService.exists(f)))).some(Boolean)) {
			return `No ${fromEditor} settings were found on this computer.`;
		}

		const errors: string[] = [];
		const backups: string[] = [];
		const { settingsResource, keybindingsResource } = this.userDataProfileService.currentProfile;
		for (const [from, to] of [[joinPath(source.user, 'settings.json'), settingsResource], [joinPath(source.user, 'keybindings.json'), keybindingsResource]]) {
			try {
				const backup = await this.replaceFile(from, to);
				if (backup) { backups.push(backup); }
			} catch (error) {
				errors.push(`Could not copy ${basename(from)}: ${readableError(error)}`);
			}
		}
		try {
			errors.push(...await this.importExtensions(source.extensions));
		} catch (error) {
			errors.push(`Could not import extensions: ${readableError(error)}`);
		}

		if (backups.length > 0) {
			this.notificationService.info(`Your previous Orbit settings were kept in ${backups.join(' and ')}.`);
		}
		return errors.length > 0 ? errors.join('\n') : undefined;
	}

	async findInstalledEditors(os: 'mac' | 'windows' | 'linux' | null): Promise<TransferEditorType[]> {
		const editors = Object.keys(foldersOfEditor) as TransferEditorType[];
		const found = await Promise.all(editors.map(async editor => {
			const source = this.locate(os, editor);
			const paths = source ? [joinPath(source.user, 'settings.json'), joinPath(source.user, 'keybindings.json'), source.extensions] : [];
			return (await Promise.all(paths.map(p => this.fileService.exists(p).catch(() => false)))).some(Boolean);
		}));
		return editors.filter((_, i) => found[i]);
	}

	private locate(os: 'mac' | 'windows' | 'linux' | null, fromEditor: TransferEditorType): { user: URI; extensions: URI } | undefined {
		const { userHome } = this.environmentService;
		const { userData, home } = foldersOfEditor[fromEditor];
		const appData = os === 'mac' ? joinPath(userHome, 'Library', 'Application Support')
			: os === 'linux' ? (env['XDG_CONFIG_HOME'] ? URI.file(env['XDG_CONFIG_HOME']) : joinPath(userHome, '.config'))
				: os === 'windows' && env['APPDATA'] ? URI.file(env['APPDATA'])
					: undefined;
		return appData && { user: joinPath(appData, userData, 'User'), extensions: joinPath(userHome, home, 'extensions') };
	}

	/** Returns the name of the copy it kept when it replaced a file with different content. */
	private async replaceFile(from: URI, to: URI): Promise<string | undefined> {
		if (!await this.fileService.exists(from)) {
			return undefined;
		}
		const content = (await this.fileService.readFile(from)).value;
		let backup: URI | undefined;
		if (await this.fileService.exists(to)) {
			const current = (await this.fileService.readFile(to)).value;
			if (current.equals(content)) {
				return undefined;
			}
			if (current.toString().trim()) {
				backup = joinPath(dirname(to), `${basename(to)}.${new Date().toISOString().replace(/[:.]/g, '-')}.bak`);
				await this.fileService.writeFile(backup, current);
			}
		}
		await this.fileService.writeFile(to, content);
		return backup && basename(backup);
	}

	private async importExtensions(from: URI): Promise<string[]> {
		const sourceList = joinPath(from, 'extensions.json');
		if (!await this.fileService.exists(sourceList)) {
			return [];
		}
		const to = URI.file(this.environmentService.extensionsPath);
		const targetList = this.userDataProfileService.currentProfile.extensionsResource;
		const existing = await this.fileService.exists(targetList)
			? parseInstalledExtensions((await this.fileService.readFile(targetList)).value.toString())
			: [];
		const incoming = extensionsToImport(existing, parseInstalledExtensions((await this.fileService.readFile(sourceList)).value.toString()));

		const errors: string[] = [];
		const copied: InstalledExtension[] = [];
		for (const extension of incoming) {
			const folder = folderNameOfExtension(extension)!;
			const source = joinPath(from, folder);
			const target = joinPath(to, folder);
			try {
				// A symlinked extension would bring in code from outside the other editor's folder.
				if ((await this.fileService.resolve(source)).isSymbolicLink) {
					continue;
				}
				if (!await this.fileService.exists(target)) {
					await this.fileService.copy(source, target);
				}
				copied.push({ ...extension, location: target.toJSON(), relativeLocation: folder });
			} catch (error) {
				errors.push(`Could not import ${extension.identifier.id}: ${readableError(error)}`);
			}
		}
		if (copied.length > 0) {
			await this.fileService.writeFile(targetList, VSBuffer.fromString(JSON.stringify([...existing, ...copied])));
		}
		return errors;
	}
}

registerSingleton(IExtensionTransferService, ExtensionTransferService, InstantiationType.Delayed);
