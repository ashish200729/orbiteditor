/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import { SequencerByKey } from '../../../../base/common/async.js';
import { VSBuffer } from '../../../../base/common/buffer.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { URI } from '../../../../base/common/uri.js';
import { FileSystemProviderCapabilities, IFileService } from '../../../../platform/files/common/files.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { ITextFileService, TextFileEditorModelState } from '../../../services/textfile/common/textfiles.js';
import { IWorkingCopyFileService } from '../../../services/workingCopy/common/workingCopyFileService.js';
import { VoidFileSnapshot } from '../common/editCodeServiceTypes.js';
import { IVoidModelService } from '../common/orbitModelService.js';
import { IEditCodeService } from './editCodeServiceInterface.js';

/** Records and restores whole files for chat checkpoints, including files that the agent created or deleted. */
export interface IFileCheckpointService {
	readonly _serviceBrand: undefined;
	/** The file as it is before a tool changes it. Undefined when it cannot be restored as text (binary). */
	capture(uri: URI): Promise<VoidFileSnapshot | undefined>;
	/** The state of a file that is loaded in the editor, or that was deleted through this service. Undefined for other files. */
	current(uri: URI): VoidFileSnapshot | undefined;
	/** Put the file back, on disk as well as in open editors. */
	restore(uri: URI, snapshot: VoidFileSnapshot): Promise<void>;
	/** Delete one file, to the trash when possible. Resolves to whether the trash was used. */
	deleteFile(uri: URI): Promise<boolean>;
}

export const IFileCheckpointService = createDecorator<IFileCheckpointService>('orbitFileCheckpointService');

const ABSENT: VoidFileSnapshot = { snapshottedDiffAreaOfId: {}, entireFileCode: '', existed: false };

class FileCheckpointService implements IFileCheckpointService {
	readonly _serviceBrand: undefined;
	private readonly queue = new SequencerByKey<string>();
	private readonly deleted = new Set<string>();

	constructor(
		@IFileService private readonly fileService: IFileService,
		@ITextFileService private readonly textFileService: ITextFileService,
		@IWorkingCopyFileService private readonly workingCopyFileService: IWorkingCopyFileService,
		@IVoidModelService private readonly voidModelService: IVoidModelService,
		@IEditCodeService private readonly editCodeService: IEditCodeService,
		@ILogService private readonly logService: ILogService,
	) { }

	async capture(uri: URI): Promise<VoidFileSnapshot | undefined> {
		if (!(await this.fileService.exists(uri))) {
			return ABSENT;
		}
		try {
			await this.voidModelService.initializeModel(uri);
		} catch {
			return undefined; // binary or unreadable
		}
		return this.current(uri);
	}

	current(uri: URI): VoidFileSnapshot | undefined {
		if (this.textFileService.files.get(uri)?.hasState(TextFileEditorModelState.ORPHAN)) { return ABSENT; }
		if (this.voidModelService.getModel(uri).model) { return this.editCodeService.getVoidFileSnapshot(uri); }
		return this.deleted.has(uri.toString()) ? ABSENT : undefined;
	}

	restore(uri: URI, snapshot: VoidFileSnapshot): Promise<void> {
		return this.queue.queue(uri.toString(), async () => {
			const exists = await this.fileService.exists(uri);
			if (snapshot.existed === false) {
				if (exists) { await this.deleteFile(uri); }
				return;
			}
			if (!exists) {
				await this.fileService.createFile(uri, VSBuffer.fromString(snapshot.entireFileCode));
				await this.textFileService.files.get(uri)?.resolve(); // the open model still believes the file is gone
			}
			// After a window reload no model is loaded yet, and restoring needs one.
			await this.voidModelService.initializeModel(uri);
			this.editCodeService.restoreVoidFileSnapshot(uri, snapshot);
			await this.voidModelService.saveModel(uri);
		}).catch(error => {
			this.logService.error(`[checkpoint] Could not restore ${uri.fsPath}:`, error);
			throw error;
		});
	}

	async deleteFile(uri: URI): Promise<boolean> {
		const usedTrash = await this.removeFromDisk(uri);
		this.deleted.add(uri.toString());
		this.voidModelService.releaseModel(uri);
		return usedTrash;
	}

	private async removeFromDisk(uri: URI): Promise<boolean> {
		// Pending diffs belong to a file that is about to go away.
		if (this.editCodeService.diffAreasOfURI[uri.fsPath]?.size) {
			this.editCodeService.acceptOrRejectAllDiffAreas({ uri, removeCtrlKs: true, behavior: 'accept', _addToHistory: false });
		}
		const remove = (useTrash: boolean) => this.workingCopyFileService.delete([{ resource: uri, recursive: false, useTrash }], CancellationToken.None);
		if (this.fileService.hasCapability(uri, FileSystemProviderCapabilities.Trash)) {
			try {
				await remove(true);
				return true;
			} catch (error) {
				if (!(await this.fileService.exists(uri))) { return true; }
				this.logService.warn(`[checkpoint] No trash available for ${uri.fsPath}:`, error);
			}
		}
		await remove(false);
		return false;
	}
}

registerSingleton(IFileCheckpointService, FileCheckpointService, InstantiationType.Delayed);
