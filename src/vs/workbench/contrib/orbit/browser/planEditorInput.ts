/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import { RunOnceScheduler } from '../../../../base/common/async.js';
import { VSBuffer } from '../../../../base/common/buffer.js';
import { Emitter } from '../../../../base/common/event.js';
import { isEqual } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { FileChangeType, IFileService } from '../../../../platform/files/common/files.js';
import { ILabelService } from '../../../../platform/label/common/label.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { EditorInputCapabilities, IUntypedEditorInput } from '../../../common/editor.js';
import { EditorInput } from '../../../common/editor/editorInput.js';
import { IFilesConfigurationService } from '../../../services/filesConfiguration/common/filesConfigurationService.js';
import { planFileLock } from '../common/planFileLock.js';
import { mergePlan } from '../common/planMerge.js';
import { VOID_PLAN_EDITOR_ID } from './planEditorConstants.js';

const AUTOSAVE_MS = 1000;

/**
 * A plan open in the editor. The agent writes its progress to the same file, so the text here is merged with the file
 * whenever either side changes: `onDisk` is the last text both sides agreed on.
 */
export class PlanEditorInput extends EditorInput {
	static readonly ID = 'workbench.input.void.planEditor';

	private onDisk = '';
	private content = '';
	private dirty = false;
	private readonly autosave = this._register(new RunOnceScheduler(() => this.save(), AUTOSAVE_MS));

	/** The text changed for a reason other than the user's typing. */
	private readonly _onDidMergeContent = this._register(new Emitter<void>());
	readonly onDidMergeContent = this._onDidMergeContent.event;

	/** Both sides changed these sections; the user's version was kept. */
	private readonly _onDidFindConflict = this._register(new Emitter<string[]>());
	readonly onDidFindConflict = this._onDidFindConflict.event;

	private readonly _onDidFailToSave = this._register(new Emitter<string>());
	readonly onDidFailToSave = this._onDidFailToSave.event;

	constructor(
		override readonly resource: URI,
		@IFileService private readonly fileService: IFileService,
		@ILabelService private readonly labelService: ILabelService,
		@IFilesConfigurationService private readonly filesConfigurationService: IFilesConfigurationService,
		@ILogService private readonly logService: ILogService,
	) {
		super();
		this._register(this.fileService.watch(this.resource));
		this._register(this.fileService.onDidFilesChange(e => {
			if (e.contains(this.resource, FileChangeType.UPDATED, FileChangeType.ADDED)) {
				void this.mergeFromDisk();
			}
		}));
	}

	override get typeId(): string { return PlanEditorInput.ID; }
	override get editorId(): string { return VOID_PLAN_EDITOR_ID; }
	override get capabilities(): EditorInputCapabilities {
		return this.filesConfigurationService.isReadonly(this.resource)
			? EditorInputCapabilities.CanSplitInGroup | EditorInputCapabilities.Readonly
			: EditorInputCapabilities.CanSplitInGroup;
	}
	override getName(): string { return this.labelService.getUriBasenameLabel(this.resource); }
	override isDirty(): boolean { return this.dirty; }

	getContent(): string { return this.content; }

	/** Reads the file, unless there are unsaved edits. Throws when it cannot be read. */
	async load(): Promise<string> {
		if (!this.dirty) {
			this.onDisk = this.content = await this.read();
		}
		return this.content;
	}

	updateContent(content: string): void {
		if (this.content === content) {
			return;
		}
		this.content = content;
		this.setDirty(content !== this.onDisk);
		this.autosave.schedule();
	}

	private setDirty(dirty: boolean): void {
		if (this.dirty !== dirty) {
			this.dirty = dirty;
			this._onDidChangeDirty.fire();
		}
	}

	private async read(): Promise<string> {
		return (await this.fileService.readFile(this.resource)).value.toString().replace(/\r\n?/g, '\n');
	}

	private async mergeFromDisk(): Promise<void> {
		try {
			// Under the lock, so the text cannot be older than a save that is under way.
			await planFileLock.withLock(this.resource.fsPath, async () => this.adopt(await this.read()));
		} catch (error) {
			this.logService.trace('[PlanEditor] The plan could not be read after a change', error);
		}
	}

	/** Takes over a new version of the file and keeps the user's edits on top of it. */
	private adopt(onDisk: string): void {
		if (onDisk === this.onDisk) {
			return;
		}
		const { content, conflicts } = mergePlan(this.onDisk, this.content, onDisk);
		this.onDisk = onDisk;
		if (content !== this.content) {
			this.content = content;
			this._onDidMergeContent.fire();
		}
		this.setDirty(content !== onDisk);
		if (this.dirty) {
			this.autosave.schedule();
		}
		if (conflicts.length > 0) {
			this._onDidFindConflict.fire(conflicts);
		}
	}

	override async save(): Promise<EditorInput | IUntypedEditorInput | undefined> {
		this.autosave.cancel();
		if (!this.dirty) {
			return this;
		}
		try {
			// The lock keeps the agent's writes out between the read and the write.
			await planFileLock.withLock(this.resource.fsPath, async () => {
				if (await this.fileService.exists(this.resource)) {
					this.adopt(await this.read());
				}
				const saved = this.content;
				await this.fileService.writeFile(this.resource, VSBuffer.fromString(saved), { atomic: { postfix: '.orbittmp' } });
				this.onDisk = saved;
			});
			this.setDirty(this.content !== this.onDisk); // the user can type during the write
			return this;
		} catch (error) {
			this.logService.error('[PlanEditor] Could not save the plan', error);
			this._onDidFailToSave.fire(error instanceof Error ? error.message : String(error));
			return undefined;
		}
	}

	override async revert(): Promise<void> {
		this.autosave.cancel();
		this.setDirty(false);
		await this.load();
		this._onDidMergeContent.fire();
	}

	override matches(other: EditorInput | IUntypedEditorInput): boolean {
		return super.matches(other) || (other instanceof PlanEditorInput && isEqual(other.resource, this.resource));
	}

	override toUntyped(): IUntypedEditorInput {
		return { resource: this.resource, options: { override: this.editorId } };
	}
}
