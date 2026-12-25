/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import { Disposable, IDisposable, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { registerSingleton, InstantiationType } from '../../../../platform/instantiation/common/extensions.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { ICodeEditor, IOverlayWidget, IViewZone } from '../../../../editor/browser/editorBrowser.js';
import { ICodeEditorService } from '../../../../editor/browser/services/codeEditorService.js';
import { runWhenGlobalIdle, RunOnceScheduler } from '../../../../base/common/async.js';
import { findDiffs, hunkOfDiff } from './helpers/findDiffs.js';
import { uriKey } from './helpers/uriKey.js';
import { EndOfLinePreference, IModelDeltaDecoration, ITextModel, MinimapPosition, OverviewRulerLane, TrackedRangeStickiness } from '../../../../editor/common/model.js';
import { themeColorFromId } from '../../../../platform/theme/common/themeService.js';
import { IModelService } from '../../../../editor/common/services/model.js';
import { IUndoRedoElement, IUndoRedoService, UndoRedoElementType } from '../../../../platform/undoRedo/common/undoRedo.js';
import { URI } from '../../../../base/common/uri.js';
import { Schemas } from '../../../../base/common/network.js';
import { MarkdownString } from '../../../../base/common/htmlContent.js';
import { IConsistentEditorItemService, IConsistentItemService } from './helperServices/consistentItemService.js';
import { voidPrefixAndSuffix, ctrlKStream_userMessage, ctrlKStream_systemMessage, defaultQuickEditFimTags, rewriteCode_systemMessage, rewriteCode_userMessage, searchReplaceGivenDescription_systemMessage, searchReplaceGivenDescription_userMessage, tripleTick, } from '../common/prompt/prompts.js';
import { followUpInstructions, quickQuestion_systemMessage, quickQuestion_userMessage } from '../common/prompt/quickEditPrompts.js';
import { IVoidCommandBarService } from './orbitCommandBarService.js';
import { IKeybindingService } from '../../../../platform/keybinding/common/keybinding.js';
import { VOID_ACCEPT_DIFF_ACTION_ID, VOID_REJECT_DIFF_ACTION_ID } from './actionIDs.js';

import { mountReactLazily } from './helpers/mountReactLazily.js';
import { QuickEditPropsType } from './quickEditActions.js';
import { IModelContentChangedEvent } from '../../../../editor/common/textModelEvents.js';
import { localize } from '../../../../nls.js';
import { extractCodeFromRegular, extractQuickEditCode, ExtractedSearchReplaceBlock, extractSearchReplaceBlocks } from '../common/helpers/extractCodeFromResult.js';
import { INotificationService, } from '../../../../platform/notification/common/notification.js';
import { EditorOption } from '../../../../editor/common/config/editorOptions.js';
import { Emitter } from '../../../../base/common/event.js';
import { ILLMMessageService } from '../common/sendLLMMessageService.js';
import { LLMChatMessage } from '../common/sendLLMMessageTypes.js';
import { IMetricsService } from '../common/metricsService.js';
import { IEditCodeService, AddCtrlKOpts, StartApplyingOpts, StartBehavior } from './editCodeServiceInterface.js';
import { IVoidSettingsService } from '../common/orbitSettingsService.js';
import { FeatureName } from '../common/orbitSettingsTypes.js';
import { IVoidModelService } from '../common/orbitModelService.js';
import { DiffArea, Diff, CtrlKZone, CtrlKZoneState, VoidFileSnapshot, DiffAreaSnapshotEntry, diffAreaSnapshotKeys, DiffZone, TrackingZone } from '../common/editCodeServiceTypes.js';
import { IConvertToLLMMessageService } from './convertToLLMMessageService.js';
import { acceptHunk, applyUserChange, editsBetween, joinLines, LineRange, realignRange, rejectHunk, splitLines, streamedText, TextChange, toLF, wholeFileBaseline } from '../common/helpers/lineHunks.js';
import { applySearchReplaceBlocks, findTextInCode, SearchReplaceError, strReplace } from '../common/helpers/searchReplace.js';
import { HunkView } from './hunkView.js';
import { FileOperation, FileSystemProviderCapabilities, IFileService } from '../../../../platform/files/common/files.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { CTRL_K_HISTORY_STORAGE_KEY } from '../common/storageKeys.js';


export const getLengthOfTextPx = ({ tabWidth, spaceWidth, content }: { tabWidth: number, spaceWidth: number, content: string }) => {
	let lengthOfTextPx = 0;
	for (const char of content) {
		if (char === '\t') {
			lengthOfTextPx += tabWidth
		} else {
			lengthOfTextPx += spaceWidth;
		}
	}

	return lengthOfTextPx
}


const getLeadingWhitespacePx = (editor: ICodeEditor, startLine: number): number => {
	const model = editor.getModel();
	if (!model) return 0;
	const [leadingWhitespace] = /^\s*/.exec(model.getLineContent(startLine))!
	const spaceWidth = editor.getOption(EditorOption.fontInfo).spaceWidth;
	return getLengthOfTextPx({ tabWidth: model.getFormattingOptions().tabSize * spaceWidth, spaceWidth, content: leadingWhitespace });
};

const diffsKey = (diffs: Iterable<Diff>) => [...diffs].map(d => `${d.diffid}:${d.startLine}:${d.originalStartLine}:${d.type === 'deletion' ? 0 : d.endLine}`).join()

const loadQuickEdit = async () => (await import('./react/out/quick-edit-tsx/index.js')).mountCtrlK

const MAX_CTRL_K_HISTORY = 50
const NEW_FILE_MS = 5000
/** How often a stream is written to the file. */
const STREAM_WRITE_MS = 50
/** How soon hunks are drawn again after typing. */
const TYPING_REFRESH_MS = 40


/** Everything on screen for one diff, in every editor that shows the file. */
type RenderedDiff = { update(): void; dispose(): void }

type EditSession = {
	diffZone: DiffZone;
	/** Keeps what was written: ends the stream, draws the hunks, and saves. */
	finish(): Promise<void>;
	/** Puts the file back to what it was before the session, and saves. */
	revert(): Promise<void>;
}


class EditCodeService extends Disposable implements IEditCodeService {
	_serviceBrand: undefined;

	// uriKey -> ids of the diffareas in that document
	diffAreasOfURI: Record<string, Set<string> | undefined> = {};

	diffAreaOfId: Record<string, DiffArea> = {}; // diffareaId -> diffArea
	diffOfId: Record<string, Diff> = {}; // diffid -> diff (redundant with diffArea._diffOfId)

	private readonly _renderedDiffOfId = new Map<number, RenderedDiff>()

	// uri: diffZones  // listen on change diffZones
	private readonly _onDidAddOrDeleteDiffZones = this._register(new Emitter<{ uri: URI }>());
	onDidAddOrDeleteDiffZones = this._onDidAddOrDeleteDiffZones.event;

	// diffZone: [uri], diffs, isStreaming  // listen on change diffs, change streaming (uri is const)
	private readonly _onDidChangeDiffsInDiffZoneNotStreaming = this._register(new Emitter<{ uri: URI, diffareaid: number }>());
	private readonly _onDidChangeStreamingInDiffZone = this._register(new Emitter<{ uri: URI, diffareaid: number }>());
	onDidChangeDiffsInDiffZoneNotStreaming = this._onDidChangeDiffsInDiffZoneNotStreaming.event;
	onDidChangeStreamingInDiffZone = this._onDidChangeStreamingInDiffZone.event;

	// ctrlKZone: [uri], isStreaming  // listen on change streaming
	private readonly _onDidChangeStreamingInCtrlKZone = this._register(new Emitter<{ uri: URI; diffareaid: number }>());
	onDidChangeStreamingInCtrlKZone = this._onDidChangeStreamingInCtrlKZone.event;
	private readonly _onDidChangeCtrlKZoneState = this._register(new Emitter<{ diffareaid: number }>());
	onDidChangeCtrlKZoneState = this._onDidChangeCtrlKZoneState.event;

	private readonly _refreshSchedulerOfURI = new Map<string, RunOnceScheduler>()

	/** Files an agent created, so that undoing all of it can delete them again. */
	private readonly _createdByAgent = new Set<string>()
	/** When empty files were created. An agent creates a file right before it writes it. */
	private readonly _createdAt = new Map<string, number>()

	constructor(
		@ICodeEditorService private readonly _codeEditorService: ICodeEditorService,
		@IModelService private readonly _modelService: IModelService,
		@IUndoRedoService private readonly _undoRedoService: IUndoRedoService,
		@ILLMMessageService private readonly _llmMessageService: ILLMMessageService,
		@IConsistentItemService private readonly _consistentItemService: IConsistentItemService,
		@IInstantiationService private readonly _instantiationService: IInstantiationService,
		@IConsistentEditorItemService private readonly _consistentEditorItemService: IConsistentEditorItemService,
		@IMetricsService private readonly _metricsService: IMetricsService,
		@INotificationService private readonly _notificationService: INotificationService,
		@IVoidSettingsService private readonly _settingsService: IVoidSettingsService,
		@IFileService private readonly _fileService: IFileService,
		@IVoidModelService private readonly _voidModelService: IVoidModelService,
		@IConvertToLLMMessageService private readonly _convertToLLMMessageService: IConvertToLLMMessageService,
		@IKeybindingService private readonly _keybindingService: IKeybindingService,
		@IStorageService private readonly _storageService: IStorageService,
		@ILogService private readonly _logService: ILogService,
	) {
		super();

		// Track content listeners by model, not by path: a file that is closed and opened again gets a new model.
		const modelListeners = new Map<ITextModel, IDisposable>()
		this._register(toDisposable(() => { modelListeners.forEach(l => l.dispose()); modelListeners.clear() }))
		const initializeModel = async (model: ITextModel) => {
			try {
				await this._voidModelService.initializeModel(model.uri)
			} catch {
				// Model may be unreadable (binary, deleted, etc.) — skip Orbit tracking for it.
				return
			}
			if (model.isDisposed() || modelListeners.has(model)) return
			modelListeners.set(model, model.onDidChangeContent(e => {
				if (this._isWriting) return
				this._onForeignChange(model.uri, e)
			}))
			this._refresh(model.uri) // changes may have been made while no model was open
		}
		for (const model of this._modelService.getModels()) { initializeModel(model) }
		this._register(this._modelService.onModelAdded(model => { initializeModel(model) }));
		this._register(this._modelService.onModelRemoved(model => {
			modelListeners.get(model)?.dispose()
			modelListeners.delete(model)

			const zone = this._diffZoneOf(model.uri)
			if (zone?._streamState.isStreaming) this._endStream(zone)

			const key = uriKey(model.uri)
			this._refreshSchedulerOfURI.get(key)?.dispose()
			this._refreshSchedulerOfURI.delete(key)
		}));
		this._register(toDisposable(() => { this._refreshSchedulerOfURI.forEach(s => s.dispose()); this._refreshSchedulerOfURI.clear() }))

		// load the prompt before it is asked for, but not while Orbit starts
		const preload = this._register(new MutableDisposable())
		preload.value = this._codeEditorService.onCodeEditorAdd(() => { preload.value = runWhenGlobalIdle(() => { loadQuickEdit().catch(() => { }) }) })

		this._register(this._fileService.onDidRunOperation(e => {
			if (e.isOperation(FileOperation.CREATE) && e.target?.size === 0) this._createdAt.set(uriKey(e.resource), Date.now())
			else if (e.isOperation(FileOperation.DELETE)) { this._createdAt.delete(uriKey(e.resource)); this._createdByAgent.delete(uriKey(e.resource)) }
		}))

		// a prompt lives in one editor, so it goes away with it
		this._register(this._codeEditorService.onCodeEditorRemove(editor => {
			for (const area of Object.values(this.diffAreaOfId))
				if (area.type === 'CtrlKZone' && area.editorId === editor.getId() && area._state.phase !== 'streaming') this._deleteCtrlKZone(area)
		}))
	}


	public processRawKeybindingText(keybindingStr: string): string {
		return keybindingStr
			.replace(/Enter/g, '↵') // ⏎
			.replace(/Backspace/g, '⌫');
	}


	// ---------------------------------------------------------------- diff areas

	private _areasOf(uri: URI): DiffArea[] {
		return [...this.diffAreasOfURI[uriKey(uri)] ?? []].map(id => this.diffAreaOfId[id]).filter(area => !!area)
	}
	private _diffZoneOf(uri: URI): DiffZone | undefined {
		return this._areasOf(uri).find(area => area.type === 'DiffZone')
	}
	private _ctrlKZonesOf(uri: URI): CtrlKZone[] {
		return this._areasOf(uri).filter(area => area.type === 'CtrlKZone')
	}

	private _diffareaidPool = 0 // each diffarea has an id
	private _addDiffArea<T extends DiffArea>(diffArea: Omit<T, 'diffareaid'>): T {
		const diffareaid = this._diffareaidPool++
		const res = { ...diffArea, diffareaid } as T
		this.diffAreaOfId[diffareaid] = res
		const key = uriKey(diffArea._URI);
		(this.diffAreasOfURI[key] ??= new Set()).add(diffareaid + '')
		return res
	}
	private _removeDiffArea(area: DiffArea) {
		area._removeStylesFns?.forEach(removeStyles => removeStyles())
		area._removeStylesFns?.clear()
		delete this.diffAreaOfId[area.diffareaid]
		const key = uriKey(area._URI)
		this.diffAreasOfURI[key]?.delete(area.diffareaid + '')
		if (this.diffAreasOfURI[key]?.size === 0) delete this.diffAreasOfURI[key]
	}

	private _addDiffZone(uri: URI, originalCode: string): DiffZone {
		const zone = this._addDiffArea<DiffZone>({
			type: 'DiffZone',
			originalCode,
			startLine: 1,
			endLine: this._lineCount(uri),
			_URI: uri,
			_streamState: { isStreaming: false },
			_hunks: [],
			_diffOfId: {},
			_removeStylesFns: new Set(),
		})
		return zone
	}

	private _deleteDiffZone(zone: DiffZone) {
		if (zone._streamState.isStreaming) this._endStream(zone)
		for (const diffid in zone._diffOfId) this._deleteDiff(zone, zone._diffOfId[diffid])
		this._removeDiffArea(zone)
		this._onDidAddOrDeleteDiffZones.fire({ uri: zone._URI })
	}

	private _deleteCtrlKZone(zone: CtrlKZone) {
		if (this.diffAreaOfId[zone.diffareaid] !== zone) return
		const hadFocus = !!zone._mountInfo?.textAreaRef.current && zone._mountInfo.textAreaRef.current === zone._mountInfo.textAreaRef.current.ownerDocument.activeElement
		zone._stop?.()
		zone._stop = null
		this._removeDiffArea(zone)
		zone._mountInfo?.dispose()
		zone._mountInfo = null
		delete this._textOfCtrlKZoneId[zone.diffareaid]
		this._onDidChangeCtrlKZoneState.fire({ diffareaid: zone.diffareaid })
		this._updateRenderedDiffs(zone._URI)
		if (hadFocus) this._editorOfZone(zone)?.focus()
	}


	// ---------------------------------------------------------------- reading and writing the file

	private _modelOf(uri: URI): ITextModel | null {
		const { model } = this._voidModelService.getModel(uri)
		return model && !model.isDisposed() ? model : null
	}
	private _lineCount(uri: URI) { return this._modelOf(uri)?.getLineCount() ?? 1 }
	private _textOf(uri: URI) { return this._modelOf(uri)?.getValue(EndOfLinePreference.LF) ?? '' }
	private _linesOf(uri: URI, range: LineRange): string[] {
		const model = this._modelOf(uri)
		if (!model) return []
		return splitLines(model.getValueInRange({ startLineNumber: range.startLine, startColumn: 1, endLineNumber: range.endLine, endColumn: Number.MAX_SAFE_INTEGER }, EndOfLinePreference.LF))
	}

	private _isWriting = false

	/**
	 * Replaces the lines of `range`, or the whole file, touching only the lines that differ, so that cursors, folding and
	 * the prompts in the file stay in place. The caller draws the result with _refresh, and brackets it with _withHistory.
	 */
	private _write(uri: URI, text: string, range?: LineRange): void {
		const model = this._modelOf(uri)
		if (!model) return
		const range_ = range ?? { startLine: 1, endLine: model.getLineCount() }
		const oldLines = this._linesOf(uri, range_), newLines = splitLines(toLF(text))
		const offset = range_.startLine - 1
		const edits = editsBetween(oldLines, newLines).map((e): TextChange => ({ ...e, startLine: e.startLine + offset, endLine: e.endLine + offset }))
		if (edits.length === 0) return

		this._isWriting = true
		try {
			model.applyEdits(edits.map(e => ({
				range: { startLineNumber: e.startLine, startColumn: e.startColumn, endLineNumber: e.endLine, endColumn: e.endColumn },
				text: model.getEOL() === '\n' ? e.text : e.text.replace(/\n/g, model.getEOL()),
			})))
		} finally {
			this._isWriting = false
		}
		for (const edit of [...edits].reverse()) this._realign(uri, edit)
	}

	/** Moves the prompts and the zones of a stream along with an edit. */
	private _realign(uri: URI, edit: TextChange) {
		for (const area of this._areasOf(uri)) {
			if (area.type === 'DiffZone') area.endLine = this._lineCount(uri)
			else Object.assign(area, realignRange(area, edit))
		}
	}

	private async _save(uri: URI) {
		// saving a file that has never been saved would ask the user for a name
		if (uri.scheme === Schemas.untitled || uri.scheme === Schemas.vscodeNotebookCell) return
		await this._voidModelService.saveModel(uri)
	}
	/** For saves nobody waits for. */
	private _saveOrNotify(uri: URI) {
		return this._save(uri).catch(e => {
			this._notificationService.error(localize('orbit.saveFailed', "Orbit could not save {0}: {1}", uri.fsPath, e instanceof Error ? e.message : `${e}`))
		})
	}

	/** A change that Orbit did not make: typing, undo, a formatter, or the file changing on disk. */
	private _onForeignChange(uri: URI, e: IModelContentChangedEvent) {
		if (!this.diffAreasOfURI[uriKey(uri)]) return
		const zone = this._diffZoneOf(uri)

		if (zone?._streamState.isStreaming) {
			// Editors are read-only while Orbit writes, so this comes from an extension or the disk. The stream can't know what
			// it means for its own text, so it ends here and what was written stays for review.
			this._endStream(zone)
			for (const ctrlK of this._ctrlKZonesOf(uri)) {
				if (ctrlK._state.phase !== 'streaming') continue
				ctrlK._stop = null
				this._setCtrlKState(ctrlK, { phase: 'review' })
			}
			this._notificationService.info(localize('orbit.editStreamStoppedByUserEdit', "Orbit stopped an in-progress edit because the file was modified while it was being written. The changes written so far are ready for review."))
		}

		const changes = e.changes.map((c): TextChange => ({ startLine: c.range.startLineNumber, startColumn: c.range.startColumn, endLine: c.range.endLineNumber, endColumn: c.range.endColumn, text: toLF(c.text) }))
		if (zone && !e.isFlush) {
			let state = { baseline: splitLines(zone.originalCode), hunks: zone._hunks }
			for (const change of changes) state = applyUserChange(state, change)
			zone.originalCode = joinLines(state.baseline)
			zone._hunks = state.hunks
		}
		if (!e.isFlush) for (const change of changes) this._realign(uri, change)
		this._scheduleRefresh(uri)
	}


	// ---------------------------------------------------------------- undo history

	private _getSnapshot(uri: URI): VoidFileSnapshot {
		const snapshottedDiffAreaOfId: Record<string, DiffAreaSnapshotEntry> = {}
		for (const area of this._areasOf(uri)) {
			if (area.type === 'TrackingZone') continue
			snapshottedDiffAreaOfId[area.diffareaid] = Object.fromEntries(diffAreaSnapshotKeys.map(key => [key, area[key]])) as DiffAreaSnapshotEntry
		}
		return { snapshottedDiffAreaOfId, entireFileCode: this._textOf(uri) }
	}

	private _applySnapshot(uri: URI, snapshot: VoidFileSnapshot) {
		const current = this._diffZoneOf(uri)
		if (current) this._deleteDiffZone(current)

		this._write(uri, snapshot.entireFileCode)

		const entries = Object.values(snapshot.snapshottedDiffAreaOfId)
		// older versions saved zones that cover a part of the file, so widen whatever is there to the whole file
		const zones = entries.filter(entry => entry.type === 'DiffZone').map(entry => ({ startLine: entry.startLine, endLine: entry.endLine, originalCode: entry.originalCode ?? '' }))
		if (zones.length) {
			this._addDiffZone(uri, joinLines(wholeFileBaseline(splitLines(toLF(snapshot.entireFileCode)), zones)))
			this._onDidAddOrDeleteDiffZones.fire({ uri })
		}
		// a prompt that is still open goes back to its lines. One that was closed stays closed
		for (const ctrlK of this._ctrlKZonesOf(uri)) {
			const entry = snapshot.snapshottedDiffAreaOfId[ctrlK.diffareaid]
			if (entry?.type === 'CtrlKZone') { ctrlK.startLine = entry.startLine; ctrlK.endLine = entry.endLine }
		}
		this._refresh(uri)
	}

	/**
	 * Adds what happens to the file from here on as one step to the undo history. The state to redo is taken when the step
	 * is undone: by then everything after it has been undone too, so it is exact even if the step ended in an unusual way.
	 */
	private _addToHistory(uri: URI, onWillUndo?: () => void): { undo: () => Promise<void> } {
		const before = this._getSnapshot(uri)
		let after: VoidFileSnapshot | null = null
		const element: IUndoRedoElement = {
			type: UndoRedoElementType.Resource,
			resource: uri,
			label: localize('orbit.undoLabel', "Orbit Edit"),
			code: 'undoredo.editCode',
			undo: () => {
				onWillUndo?.()
				after = this._getSnapshot(uri)
				this._applySnapshot(uri, before)
			},
			redo: () => { if (after) this._applySnapshot(uri, after) },
		}
		this._undoRedoService.pushElement(element)
		return {
			undo: async () => {
				if (this._undoRedoService.getLastElement(uri) === element) await this._undoRedoService.undo(uri)
				else { onWillUndo?.(); this._applySnapshot(uri, before) }
			}
		}
	}

	public getVoidFileSnapshot(uri: URI) {
		return this._getSnapshot(uri)
	}

	public async restoreVoidFileSnapshot(uri: URI, snapshot: VoidFileSnapshot): Promise<void> {
		try {
			if (!this._modelOf(uri)) {
				if (!await this._fileService.exists(uri)) await this._fileService.createFile(uri)
				await this._voidModelService.initializeModel(uri)
			}
			this._addToHistory(uri)
			this._applySnapshot(uri, snapshot)
			await this._save(uri) // the agent reads files from disk
		} catch (e) {
			this._logService.error('[Orbit] Could not restore a file', uri.toString(), e)
			this._notificationService.error(localize('orbit.restoreFailed', "Orbit could not restore {0}: {1}", uri.fsPath, e instanceof Error ? e.message : `${e}`))
		}
	}

	private async _deleteCreatedFile(uri: URI) {
		await this._save(uri) // so the editor of the deleted file is not left with unsaved changes
		try { await this._fileService.del(uri, { useTrash: this._fileService.hasCapability(uri, FileSystemProviderCapabilities.Trash) }) }
		catch { await this._fileService.del(uri) } // no trash on this machine
	}


	// ---------------------------------------------------------------- drawing

	private _scheduleRefresh(uri: URI, delay = TYPING_REFRESH_MS) {
		const key = uriKey(uri)
		let scheduler = this._refreshSchedulerOfURI.get(key)
		if (!scheduler) {
			// not _register'd: it is disposed with the model, see onModelRemoved
			scheduler = new RunOnceScheduler(() => this._refresh(uri), delay)
			this._refreshSchedulerOfURI.set(key, scheduler)
		}
		if (!scheduler.isScheduled()) scheduler.schedule(delay)
	}

	/** Computes the hunks of the file again and draws them, along with the prompts. The only place where diffs change. */
	private _refresh(uri: URI) {
		this._refreshSchedulerOfURI.get(uriKey(uri))?.cancel()
		const model = this._modelOf(uri)
		if (!model || !this.diffAreasOfURI[uriKey(uri)]) return

		const zone = this._diffZoneOf(uri)
		if (zone) {
			const text = model.getValue(EndOfLinePreference.LF)
			const isStreaming = zone._streamState.isStreaming
			if (text === zone.originalCode && !isStreaming) this._deleteDiffZone(zone)
			else {
				zone.endLine = model.getLineCount()
				const before = diffsKey(Object.values(zone._diffOfId))
				this._reconcileDiffs(zone, text)
				this._drawStream(zone, model)
				if (!isStreaming && before !== diffsKey(Object.values(zone._diffOfId))) this._onDidChangeDiffsInDiffZoneNotStreaming.fire({ uri, diffareaid: zone.diffareaid })
			}
		}
		for (const ctrlK of this._ctrlKZonesOf(uri)) {
			// everything it wrote was accepted, rejected or undone
			if (ctrlK._state.phase === 'review' && this._hunksIn(ctrlK).length === 0) {
				ctrlK._instructions = []
				this._setCtrlKState(ctrlK, { phase: 'prompt' })
			}
			this._drawCtrlK(ctrlK, model)
		}
	}

	private _diffidPool = 0 // each diff has an id

	/** Keeps the id and the widgets of every diff that is still there, so that typing neither flickers nor moves the selected hunk. */
	private _reconcileDiffs(zone: DiffZone, text: string) {
		const computed = findDiffs(zone.originalCode, text)
		zone._hunks = computed.map(hunkOfDiff)

		const unmatched = new Set(Object.values(zone._diffOfId))
		const take = (matches: (diff: Diff) => boolean) => {
			for (const diff of unmatched) if (matches(diff)) { unmatched.delete(diff); return diff }
			return undefined
		}
		const oldText = (d: { type: string, originalCode?: string }) => d.type === 'insertion' ? '' : d.originalCode
		const exact = computed.map(c => take(d => d.type === c.type && oldText(d) === oldText(c) && (d.type === 'deletion' || c.type === 'deletion' || d.code === c.code)))
		const matched = computed.map((c, i) => exact[i] ?? take(d => d.type === c.type && d.originalStartLine === c.originalStartLine && oldText(d) === oldText(c)))

		for (const diff of unmatched) this._deleteDiff(zone, diff)
		computed.forEach((c, i) => {
			const old = matched[i]
			if (old) {
				Object.assign(old, c)
				this._renderedDiffOfId.get(old.diffid)?.update()
				return
			}
			const diff: Diff = { ...c, diffid: this._diffidPool++, diffareaid: zone.diffareaid }
			this.diffOfId[diff.diffid] = diff
			zone._diffOfId[diff.diffid] = diff
			this._renderedDiffOfId.set(diff.diffid, this._drawDiff(zone, diff))
		})
	}

	private _deleteDiff(zone: DiffZone, diff: Diff) {
		this._renderedDiffOfId.get(diff.diffid)?.dispose()
		this._renderedDiffOfId.delete(diff.diffid)
		delete zone._diffOfId[diff.diffid]
		delete this.diffOfId[diff.diffid]
	}

	private _drawDiff(zone: DiffZone, diff: Diff): RenderedDiff {
		const uri = zone._URI
		const model = this._modelOf(uri)

		let decorationIds: string[] = []
		const decorate = () => {
			if (!model || model.isDisposed()) return
			const isDeletion = diff.type === 'deletion'
			const startLine = Math.min(diff.startLine, model.getLineCount())
			const color = diff.type === 'deletion' ? 'deleted' as const : 'added' as const
			decorationIds = model.deltaDecorations(decorationIds, [{
				range: { startLineNumber: startLine, startColumn: 1, endLineNumber: diff.type === 'deletion' ? startLine : diff.endLine, endColumn: diff.type === 'deletion' ? 1 : Number.MAX_SAFE_INTEGER },
				options: {
					description: 'orbit-hunk',
					className: isDeletion ? undefined : 'void-greenBG',
					marginClassName: isDeletion ? undefined : 'void-greenBG',
					isWholeLine: !isDeletion,
					stickiness: TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges,
					minimap: { color: themeColorFromId(`minimapGutter.${color}Background`), position: MinimapPosition.Gutter },
					overviewRuler: { color: themeColorFromId(`editorOverviewRuler.${color}Foreground`), position: OverviewRulerLane.Left },
				}
			}])
		}
		decorate()

		const views = new Set<HunkView>()
		const itemId = this._consistentItemService.addConsistentItemToURI({
			uri,
			fn: editor => {
				if (editor.getOption(EditorOption.inDiffEditor)) return () => { } // zones would break the alignment of its two sides
				const commandBarService = this._instantiationService.invokeFunction(accessor => accessor.get(IVoidCommandBarService))
				const view = new HunkView(editor, {
					getDiff: () => diff,
					getActions: () => {
						if (zone._streamState.isStreaming) return null
						// a prompt that wrote only this hunk has the same buttons
						const prompt = this._ctrlKZonesOf(uri).find(c => c._state.phase === 'review' && this._hunksIn(c).some(h => h.newStart === diff.startLine))
						if (prompt && prompt.editorId === editor.getId() && this._hunksIn(prompt).length === 1) return null
						const label = (id: string) => this.processRawKeybindingText(this._keybindingService.lookupKeybinding(id)?.getLabel() ?? '')
						return { isCurrent: commandBarService.isCurrentDiff(uri, diff.diffid), acceptKeybinding: label(VOID_ACCEPT_DIFF_ACTION_ID), rejectKeybinding: label(VOID_REJECT_DIFF_ACTION_ID) }
					},
					onAccept: () => { this.acceptDiff({ diffid: diff.diffid }); this._metricsService.capture('Accept Diff', { diffid: diff.diffid }) },
					onReject: () => { this.rejectDiff({ diffid: diff.diffid }); this._metricsService.capture('Reject Diff', { diffid: diff.diffid }) },
				})
				views.add(view)
				const listener = commandBarService.onDidChangeState(e => { if (uriKey(e.uri) === uriKey(uri)) view.layoutActions() })
				return () => { views.delete(view); view.dispose(); listener.dispose() }
			}
		})

		return {
			update: () => { decorate(); views.forEach(view => view.layout()) },
			dispose: () => {
				if (model && !model.isDisposed()) model.deltaDecorations(decorationIds, [])
				this._consistentItemService.removeConsistentItemFromURI(itemId)
			},
		}
	}

	private _updateRenderedDiffs(uri: URI) {
		for (const diffid in this._diffZoneOf(uri)?._diffOfId ?? {}) this._renderedDiffOfId.get(Number(diffid))?.update()
	}

	private _decorate(area: DiffZone | CtrlKZone, model: ITextModel, decorations: { startLine: number, endLine: number, className: string }[]) {
		area._removeStylesFns.forEach(f => f())
		area._removeStylesFns.clear()
		if (!decorations.length) return
		const ids = model.deltaDecorations([], decorations.map((d): IModelDeltaDecoration => ({
			range: { startLineNumber: d.startLine, startColumn: 1, endLineNumber: d.endLine, endColumn: Number.MAX_SAFE_INTEGER },
			options: { description: d.className, className: d.className, isWholeLine: true },
		})))
		area._removeStylesFns.add(() => { if (!model.isDisposed()) model.deltaDecorations(ids, []) })
	}

	/** Marks the line the model is writing, and the lines it has not reached. */
	private _drawStream(zone: DiffZone, model: ITextModel) {
		if (!zone._streamState.isStreaming) { this._decorate(zone, model, []); return }
		const region = this._ctrlKZonesOf(zone._URI).find(c => c._state.phase === 'streaming') ?? zone
		const line = Math.min(Math.max(zone._streamState.line, region.startLine), region.endLine)
		this._decorate(zone, model, [
			{ startLine: line, endLine: line, className: 'void-sweepIdxBG' },
			...line < region.endLine ? [{ startLine: line + 1, endLine: region.endLine, className: 'void-sweepBG' }] : [],
		])
	}

	private _drawCtrlK(zone: CtrlKZone, model: ITextModel) {
		zone.startLine = Math.min(zone.startLine, model.getLineCount())
		zone.endLine = Math.min(Math.max(zone.startLine, zone.endLine), model.getLineCount())
		const { phase } = zone._state
		this._decorate(zone, model, phase === 'streaming' || phase === 'review' ? [] : [{ startLine: zone.startLine, endLine: zone.endLine, className: 'void-highlightBG' }])
		if (zone._mountInfo) zone._mountInfo.refresh()
		else zone._mountInfo = this._mountCtrlK(zone)
	}


	// ---------------------------------------------------------------- Cmd+K prompt

	private _editorOfZone(zone: CtrlKZone) {
		return this._codeEditorService.listCodeEditors().find(e => e.getId() === zone.editorId) ?? null
	}

	private _setCtrlKState(zone: CtrlKZone, state: Partial<CtrlKZoneState>) {
		const wasStreaming = zone._state.phase === 'streaming'
		const wasReview = zone._state.phase === 'review'
		zone._state = { ...zone._state, ...state }
		if (wasReview !== (zone._state.phase === 'review')) this._updateRenderedDiffs(zone._URI)
		this._onDidChangeCtrlKZoneState.fire({ diffareaid: zone.diffareaid })
		if (wasStreaming !== (zone._state.phase === 'streaming')) this._onDidChangeStreamingInCtrlKZone.fire({ uri: zone._URI, diffareaid: zone.diffareaid })
	}
	private _ctrlKZone(diffareaid: number): CtrlKZone | null {
		const zone = this.diffAreaOfId[diffareaid]
		return zone?.type === 'CtrlKZone' ? zone : null
	}

	private _textOfCtrlKZoneId: Record<string, string | undefined> = {}
	private _mountCtrlK(zone: CtrlKZone): CtrlKZone['_mountInfo'] {
		const editor = this._editorOfZone(zone)
		if (!editor) return null

		let zoneId: string | null = null
		let viewZone: IViewZone | null = null
		let shouldFocus = true
		const textAreaRef: { current: HTMLTextAreaElement | null } = { current: null }
		let lastHeight = 78 // the height of an empty prompt, so the code below does not jump when it appears

		const itemId = this._consistentEditorItemService.addToEditor(editor, () => {
			// An empty zone makes room in the text, and the prompt floats on top of it: zones scroll sideways with the code, and
			// screen readers can't see into them.
			const domNode = document.createElement('div');
			domNode.className = 'orbit-ctrlk-zone'
			const layout = () => {
				const { contentLeft, contentWidth, verticalScrollbarWidth } = editor.getLayoutInfo()
				const visibleWidth = contentWidth - verticalScrollbarWidth
				const indent = Math.min(getLeadingWhitespacePx(editor, zone.startLine), Math.max(0, visibleWidth - 480))
				domNode.style.left = `${contentLeft + indent}px`
				domNode.style.width = `${visibleWidth - indent}px`
			}
			layout()
			const layoutListener = editor.onDidLayoutChange(layout)

			const overlay: IOverlayWidget = { getId: () => `orbit.ctrlK.${zone.diffareaid}`, getDomNode: () => domNode, getPosition: () => null }
			editor.addOverlayWidget(overlay)
			const newViewZone: IViewZone = {
				afterLineNumber: zone.startLine - 1,
				domNode: document.createElement('div'),
				heightInPx: lastHeight,
				suppressMouseDown: false,
				showInHiddenAreas: true,
				ordinal: 1, // above the removed lines of a hunk that starts on the same line
				onDomNodeTop: top => { domNode.style.top = `${top}px` },
			};
			viewZone = newViewZone
			editor.changeViewZones(accessor => { zoneId = accessor.addZone(newViewZone) })

			// what the user types before the text box is there goes into it, and not into the code
			let typedEarly = ''
			domNode.tabIndex = -1
			domNode.onkeydown = e => {
				if (e.target !== domNode || e.key.length !== 1 || e.ctrlKey || e.metaKey) return
				typedEarly += e.key
				e.preventDefault()
				e.stopPropagation()
			}
			if (shouldFocus) domNode.focus({ preventScroll: true })

			const mounted = mountReactLazily(this._instantiationService, domNode, loadQuickEdit, {
				diffareaid: zone.diffareaid,
				textAreaRef: r => {
					textAreaRef.current = r
					if (!r || !shouldFocus) return
					shouldFocus = false
					r.focus({ preventScroll: true })
					if (typedEarly) r.ownerDocument.execCommand('insertText', false, typedEarly)
				},
				onChangeHeight: height => {
					if (height === 0 || height === lastHeight) return // 0: the editor is hidden
					lastHeight = height
					newViewZone.heightInPx = height
					editor.changeViewZones(accessor => { if (zoneId) accessor.layoutZone(zoneId) })
				},
				onChangeText: text => { this._textOfCtrlKZoneId[zone.diffareaid] = text },
				initText: this._textOfCtrlKZoneId[zone.diffareaid] ?? null,
			} satisfies QuickEditPropsType)

			return () => {
				layoutListener.dispose()
				editor.removeOverlayWidget(overlay)
				editor.changeViewZones(accessor => { if (zoneId) accessor.removeZone(zoneId) })
				zoneId = null
				mounted.dispose()
			}
		})

		return {
			textAreaRef,
			refresh: () => {
				if (!viewZone || viewZone.afterLineNumber === zone.startLine - 1) return
				viewZone.afterLineNumber = zone.startLine - 1
				editor.changeViewZones(accessor => { if (zoneId) accessor.layoutZone(zoneId) })
			},
			dispose: () => this._consistentEditorItemService.removeFromEditor(itemId),
		}
	}

	public addCtrlKZone({ startLine, endLine, editor }: AddCtrlKOpts) {
		const uri = editor.getModel()?.uri
		if (!uri) return
		if (!this._modelOf(uri)) return

		if (this._isStreaming(uri)) {
			this._notificationService.info(localize('orbit.ctrlK.busy', "Orbit is already writing in this file. Try again when it is done."))
			return
		}
		if (editor.getOption(EditorOption.readOnly)) {
			this._notificationService.info(localize('orbit.ctrlK.readonly', "This editor is read-only, so Orbit can't edit in it."))
			return
		}

		// a second Cmd+K at the same place goes back to the open prompt
		for (const other of this._ctrlKZonesOf(uri)) {
			if (other.startLine > endLine || other.endLine < startLine) continue
			if (other.editorId === editor.getId()) {
				editor.revealLineInCenterIfOutsideViewport(other.startLine)
				other._mountInfo?.textAreaRef.current?.focus()
				return other.diffareaid
			}
			if (other._state.phase === 'streaming') return
			this._deleteCtrlKZone(other)
		}

		editor.revealLineInCenterIfOutsideViewport(startLine)
		const zone = this._addDiffArea<CtrlKZone>({
			type: 'CtrlKZone',
			startLine,
			endLine,
			editorId: editor.getId(),
			_URI: uri,
			_removeStylesFns: new Set(),
			_mountInfo: null,
			_state: { phase: 'prompt', error: null, answer: '' },
			_stop: null,
			_instructions: [],
			_answers: [],
		})
		this._refresh(uri)
		return zone.diffareaid
	}

	public removeCtrlKZone({ diffareaid }: { diffareaid: number }) {
		const zone = this._ctrlKZone(diffareaid)
		if (zone) this._deleteCtrlKZone(zone)
	}

	public getCtrlKZoneState({ diffareaid }: { diffareaid: number }) {
		return this._ctrlKZone(diffareaid)?._state ?? null
	}

	isCtrlKZoneStreaming({ diffareaid }: { diffareaid: number }) {
		return this._ctrlKZone(diffareaid)?._state.phase === 'streaming'
	}

	interruptCtrlKStreaming({ diffareaid }: { diffareaid: number }) {
		this._ctrlKZone(diffareaid)?._stop?.()
	}

	public getCtrlKHistory(): readonly string[] {
		try {
			const history = JSON.parse(this._storageService.get(CTRL_K_HISTORY_STORAGE_KEY, StorageScope.APPLICATION, '[]'))
			return Array.isArray(history) ? history.filter(h => typeof h === 'string') : []
		} catch { return [] }
	}
	private _addToCtrlKHistory(text: string) {
		const history = [text, ...this.getCtrlKHistory().filter(h => h !== text)].slice(0, MAX_CTRL_K_HISTORY)
		this._storageService.store(CTRL_K_HISTORY_STORAGE_KEY, JSON.stringify(history), StorageScope.APPLICATION, StorageTarget.USER)
	}

	public async submitCtrlK({ diffareaid, text, mode }: { diffareaid: number, text: string, mode: 'edit' | 'ask' }) {
		const zone = this._ctrlKZone(diffareaid)
		if (!zone || !text.trim() || zone._state.phase === 'streaming' || zone._state.phase === 'answering') return
		this._addToCtrlKHistory(text)
		if (mode === 'ask') await this._answerCtrlK(zone, text)
		else await this._trackStream(zone._URI, this._editCtrlK(zone, text))
	}

	private _hunksIn(range: LineRange & { _URI: URI }) {
		return (this._diffZoneOf(range._URI)?._hunks ?? []).filter(h => h.newCount === 0
			? h.newStart >= range.startLine && h.newStart <= range.endLine + 1
			: h.newStart <= range.endLine && h.newStart + h.newCount > range.startLine)
	}

	public acceptOrRejectCtrlK({ diffareaid, behavior }: { diffareaid: number, behavior: 'accept' | 'reject' }) {
		const zone = this._ctrlKZone(diffareaid)
		if (!zone || zone._state.phase !== 'review') return
		const uri = zone._URI
		this._refresh(uri)
		const hunks = this._hunksIn(zone)
		const diffZone = this._diffZoneOf(uri)
		if (diffZone && hunks.length) this._settleHunks(diffZone, hunks, behavior)
		this._deleteCtrlKZone(zone)
	}

	private _contextOf(feature: FeatureName) {
		const { modelSelectionOfFeature, optionsOfModelSelection, overridesOfModel } = this._settingsService.state
		const modelSelection = modelSelectionOfFeature[feature]
		const modelSelectionOptions = modelSelection ? optionsOfModelSelection[feature][modelSelection.providerName]?.[modelSelection.modelName] : undefined
		return { modelSelection, modelSelectionOptions, overridesOfModel }
	}

	/**
	 * One chat request, with `onText` at most every STREAM_WRITE_MS. Resolves with the full text, or null if it was stopped.
	 * `onStart` hands out the function that stops it.
	 */
	private _request({ feature, messages, separateSystemMessage, loggingName, onStart, onText }: {
		feature: FeatureName, messages: LLMChatMessage[], separateSystemMessage: string | undefined, loggingName: string,
		onStart: (requestId: string, stop: () => void) => void, onText: (fullText: string) => void,
	}): Promise<string | null> {
		let latest = ''
		const scheduler = new RunOnceScheduler(() => onText(latest), STREAM_WRITE_MS)
		return new Promise<string | null>((resolve, reject) => {
			const requestId = this._llmMessageService.sendLLMMessage({
				messagesType: 'chatMessages',
				logging: { loggingName },
				messages,
				...this._contextOf(feature),
				separateSystemMessage,
				chatMode: null, // not chat
				onText: ({ fullText }) => {
					latest = fullText
					if (!scheduler.isScheduled()) scheduler.schedule()
				},
				onFinalMessage: ({ fullText }) => resolve(fullText),
				onError: e => reject(e.fullError ?? new Error(e.message)),
				onAbort: () => resolve(null),
			})
			if (requestId !== null) onStart(requestId, () => this._llmMessageService.abort(requestId))
		}).finally(() => scheduler.dispose())
	}

	private async _answerCtrlK(zone: CtrlKZone, question: string) {
		const uri = zone._URI
		const model = this._modelOf(uri)
		if (!model) return
		const { prefix, suffix } = voidPrefixAndSuffix({ fullFileStr: this._textOf(uri), startLine: zone.startLine, endLine: zone.endLine })
		const { messages, separateSystemMessage } = this._convertToLLMMessageService.prepareLLMSimpleMessages({
			systemMessage: quickQuestion_systemMessage,
			simpleMessages: [{
				role: 'user', content: quickQuestion_userMessage({
					question, prefix, suffix, fileName: uri.path.split('/').pop() ?? '', language: model.getLanguageId(),
					selection: joinLines(this._linesOf(uri, zone)), previous: zone._answers,
				})
			}],
			featureName: 'Ctrl+K',
			modelSelection: this._contextOf('Ctrl+K').modelSelection,
		})
		this._setCtrlKState(zone, { phase: 'answering', error: null, answer: '' })
		try {
			const answer = await this._request({
				feature: 'Ctrl+K', messages, separateSystemMessage, loggingName: 'Quick Question',
				onStart: (_, stop) => { zone._stop = stop },
				onText: text => this._setCtrlKState(zone, { answer: text }),
			})
			if (answer) zone._answers.push({ question, answer })
			const shown = answer ?? zone._state.answer
			this._setCtrlKState(zone, { phase: shown ? 'answered' : 'prompt', answer: shown })
		} catch (e) {
			this._setCtrlKState(zone, { phase: 'prompt', error: e instanceof Error ? e.message : `${e}` })
		} finally {
			zone._stop = null
		}
	}

	private async _editCtrlK(zone: CtrlKZone, instructions: string) {
		const uri = zone._URI
		if (this._isStreaming(uri)) {
			this._setCtrlKState(zone, { error: localize('orbit.ctrlK.busy', "Orbit is already writing in this file. Try again when it is done.") })
			return
		}
		const before = zone._state
		this._setCtrlKState(zone, { phase: 'streaming', error: null, answer: '' })
		this._editorOfZone(zone)?.setPosition({ lineNumber: zone.startLine, column: 1 }) // a selection would cover the colors of the diff
		await this._saveOrNotify(uri)
		const model = this._modelOf(uri)
		if (!model || this.diffAreaOfId[zone.diffareaid] !== zone) return

		const fimTags = defaultQuickEditFimTags
		const origLines = this._linesOf(uri, zone), original = joinLines(origLines)
		const { prefix, suffix } = voidPrefixAndSuffix({ fullFileStr: this._textOf(uri), startLine: zone.startLine, endLine: zone.endLine })
		const { messages, separateSystemMessage } = this._convertToLLMMessageService.prepareLLMSimpleMessages({
			systemMessage: ctrlKStream_systemMessage({ quickEditFIMTags: fimTags }),
			simpleMessages: [{ role: 'user', content: ctrlKStream_userMessage({ selection: original, instructions: followUpInstructions(zone._instructions, instructions), prefix, suffix, fimTags, language: model.getLanguageId() }) }],
			featureName: 'Ctrl+K',
			modelSelection: this._contextOf('Ctrl+K').modelSelection,
		})

		const requestIdRef: { current: string | null } = { current: null }
		const session = this._beginEdit(uri, { startBehavior: 'keep-conflicts', requestIdRef })
		if (!session) return

		const codeIn = (text: string) => extractQuickEditCode({ text, midTag: fimTags.midTag, original })
		const backTo = async (state: Partial<CtrlKZoneState>) => {
			await session.revert()
			this._setCtrlKState(zone, { ...before, error: null, ...state })
			this._refresh(uri)
		}
		try {
			const text = await this._request({
				feature: 'Ctrl+K', messages, separateSystemMessage, loggingName: 'Edit (Writeover) - QuickEdit',
				onStart: (requestId, stop) => { requestIdRef.current = requestId; zone._stop = stop },
				onText: text => {
					const code = codeIn(text)
					if (code === null || !session.diffZone._streamState.isStreaming) return
					this._write(uri, streamedText(origLines, code), zone)
					session.diffZone._streamState.line = zone.startLine + splitLines(code).length - 1
					this._scheduleRefresh(uri, STREAM_WRITE_MS)
				},
			})
			zone._stop = null
			if (text === null) {
				// stopped. If something else ended the stream, what it wrote stays
				if (session.diffZone._streamState.isStreaming) await backTo({})
				else if (zone._state.phase === 'streaming') this._setCtrlKState(zone, before)
				return
			}
			const code = codeIn(text)
			if (code === null) {
				await backTo({ error: localize('orbit.ctrlK.noCode', "The model replied without code, so nothing was changed. Try again, or choose another model.") })
				return
			}
			this._write(uri, code, zone)
			zone._instructions.push(instructions)
			this._setCtrlKState(zone, { phase: 'review' })
			await session.finish()
			if (toLF(code) === original) this._setCtrlKState(zone, { error: localize('orbit.ctrlK.noChange', "The model made no changes.") })
			if (!this._editorOfZone(zone)) this._deleteCtrlKZone(zone) // its editor was closed while the model was writing
		} catch (e) {
			zone._stop = null
			await backTo({ error: e instanceof Error ? e.message : `${e}` })
		}
	}


	// ---------------------------------------------------------------- edits by a model

	/** Settles, and never rejects, once the stream that writes to a file has ended and cleaned up. */
	private readonly _streamOfURI = new Map<string, Promise<void>>()
	private _trackStream<T>(uri: URI, stream: Promise<T>): Promise<T> {
		const key = uriKey(uri)
		const settled = stream.then(() => { }, () => { }).then(() => { if (this._streamOfURI.get(key) === settled) this._streamOfURI.delete(key) })
		this._streamOfURI.set(key, settled)
		return stream
	}

	private _isStreaming(uri: URI) {
		return !!this._diffZoneOf(uri)?._streamState.isStreaming
	}

	/** Stops the request behind a stream and unlocks the file. What was written stays. */
	private _endStream(zone: DiffZone) {
		if (!zone._streamState.isStreaming) return
		const requestId = zone._streamState.streamRequestIdRef.current
		zone._streamState = { isStreaming: false }
		this._unlock(zone)
		if (requestId) this._llmMessageService.abort(requestId)
		this._onDidChangeStreamingInDiffZone.fire({ uri: zone._URI, diffareaid: zone.diffareaid })
	}

	private readonly _lockOfZone = new Map<number, string>()
	/** Typing into a file while a model writes to it would mix the two texts, so its editors are read-only until the stream ends. */
	private _lock(zone: DiffZone) {
		this._lockOfZone.set(zone.diffareaid, this._consistentItemService.addConsistentItemToURI({
			uri: zone._URI,
			fn: editor => {
				const { readOnly, readOnlyMessage } = editor.getRawOptions()
				editor.updateOptions({ readOnly: true, readOnlyMessage: new MarkdownString(localize('orbit.lockedWhileStreaming', "Orbit is writing in this file. Stop it to type.")) })
				return () => editor.updateOptions({ readOnly: readOnly ?? false, readOnlyMessage })
			}
		}))
	}
	private _unlock(zone: DiffZone) {
		const id = this._lockOfZone.get(zone.diffareaid)
		if (id === undefined) return
		this._lockOfZone.delete(zone.diffareaid)
		this._consistentItemService.removeConsistentItemFromURI(id)
	}

	/**
	 * Starts one undoable edit of the file. Pending changes of earlier edits are kept, and stay pending against the same
	 * original, unless `startBehavior` says to accept or reject them first. With `requestIdRef` the edit is a stream.
	 */
	private _beginEdit(uri: URI, { startBehavior, requestIdRef }: { startBehavior: StartBehavior, requestIdRef?: { current: string | null } }): EditSession | null {
		if (!this._modelOf(uri)) return null
		if (this._isStreaming(uri)) return null
		this._refresh(uri)

		const history = this._addToHistory(uri, () => { if (this.diffAreaOfId[diffZone.diffareaid] === diffZone) this._endStream(diffZone) })

		let existing = this._diffZoneOf(uri)
		if (existing && startBehavior !== 'keep-conflicts') {
			if (startBehavior === 'reject-conflicts') this._write(uri, existing.originalCode)
			this._deleteDiffZone(existing)
			existing = undefined
		}
		const diffZone: DiffZone = existing ?? this._addDiffZone(uri, this._textOf(uri))
		if (requestIdRef) {
			diffZone._streamState = { isStreaming: true, streamRequestIdRef: requestIdRef, line: 1 }
			this._lock(diffZone)
			this._onDidChangeStreamingInDiffZone.fire({ uri, diffareaid: diffZone.diffareaid })
		}
		if (!existing) this._onDidAddOrDeleteDiffZones.fire({ uri })
		if (requestIdRef) this._refresh(uri)

		return {
			diffZone,
			finish: async () => {
				if (diffZone._streamState.isStreaming) {
					diffZone._streamState.streamRequestIdRef.current = null // it is done, so there is nothing to abort
					this._endStream(diffZone)
				}
				this._refresh(uri)
				await this._save(uri)
				if (this._settingsService.state.globalSettings.autoAcceptLLMChanges) await this.acceptOrRejectAllDiffAreas({ uri, removeCtrlKs: false, behavior: 'accept' })
			},
			revert: async () => {
				await history.undo()
				await this._saveOrNotify(uri)
			},
		}
	}

	/** An edit whose text is known up front, by an agent. Resolves once it is on disk, because the agent reads files from there. */
	private async _instantEdit(uri: URI, notFound: string, edit: (text: string) => string) {
		const model = this._modelOf(uri)
		if (!model) throw new Error(notFound)
		if (this._isStreaming(uri)) {
			this.interruptURIStreaming({ uri })
			await this._streamOfURI.get(uriKey(uri))
		}
		const newText = edit(this._textOf(uri)) // throws before anything is touched
		const session = this._beginEdit(uri, { startBehavior: 'keep-conflicts' })
		if (!session) throw new Error(notFound)
		try {
			this._write(uri, newText)
		} catch (e) {
			await session.revert()
			throw e
		}
		await session.finish()
	}

	public async callBeforeApplyOrEdit(givenURI: URI | 'current') {
		const uri = this._uriOfGivenURI(givenURI)
		if (!uri) return
		try {
			await this._voidModelService.initializeModel(uri)
		} catch {
			// Same tolerance as the onModelAdded path above — initializeModel can
			// now reject for non-"file not found" errors; don't let that surface
			// as an unhandled rejection here and abort the whole apply/edit.
		}
		await this._save(uri)
	}

	public async instantlyApplyStrReplace({ uri, oldString, newString, replaceAll }: { uri: URI, oldString: string, newString: string, replaceAll: boolean }) {
		await this._instantEdit(uri, `StrReplace: file not found: ${uri.fsPath}`, text => strReplace({ text, oldString, newString, replaceAll, fileName: uri.fsPath }))
	}

	public async instantlyWriteFile({ uri, contents }: { uri: URI, contents: string }) {
		const key = uriKey(uri)
		if (Date.now() - (this._createdAt.get(key) ?? 0) < NEW_FILE_MS && this._textOf(uri) === '') this._createdByAgent.add(key)
		await this.instantlyRewriteFile({ uri, newContent: contents })
	}

	public async instantlyRewriteFile({ uri, newContent }: { uri: URI, newContent: string }) {
		await this._instantEdit(uri, `File not found: ${uri.fsPath}`, () => newContent)
	}

	// the applyDonePromise this returns can reject, and should be caught with .catch
	public startApplying(opts: StartApplyingOpts): [URI, Promise<void>] | null {
		const uri = this._uriOfGivenURI(opts.uri)
		if (!uri || !this._modelOf(uri) || this._isStreaming(uri)) return null
		// slow apply for short files (especially important for empty files)
		const useSearchReplace = this._settingsService.state.globalSettings.enableFastApply && this._textOf(uri).length >= 1000

		const requestIdRef: { current: string | null } = { current: null }
		const session = this._beginEdit(uri, { startBehavior: opts.startBehavior, requestIdRef })
		if (!session) return null

		const run = async () => {
			try {
				const isDone = await (useSearchReplace ? this._applyBySearchReplace(uri, opts.applyStr, session, requestIdRef) : this._applyByRewriting(uri, opts.applyStr, session, requestIdRef))
				if (isDone) await session.finish()
				// otherwise the user stopped it, and interruptURIStreaming has put the file back
			} catch (e) {
				await session.revert()
				throw e
			}
		}
		return [uri, this._trackStream(uri, run())]
	}

	/** false if it was stopped */
	private async _applyByRewriting(uri: URI, applyStr: string, session: EditSession, requestIdRef: { current: string | null }): Promise<boolean> {
		const model = this._modelOf(uri)
		if (!model) throw new Error(`File not found: ${uri.fsPath}`)
		const originalCode = this._textOf(uri), origLines = splitLines(originalCode)
		const { messages, separateSystemMessage } = this._convertToLLMMessageService.prepareLLMSimpleMessages({
			systemMessage: rewriteCode_systemMessage,
			simpleMessages: [{ role: 'user', content: rewriteCode_userMessage({ originalCode, applyStr, language: model.getLanguageId() }), }],
			featureName: 'Apply',
			modelSelection: this._contextOf('Apply').modelSelection,
		})
		const text = await this._request({
			feature: 'Apply', messages, separateSystemMessage, loggingName: 'Edit (Writeover) - ClickApply',
			onStart: requestId => { requestIdRef.current = requestId },
			onText: fullText => {
				if (!session.diffZone._streamState.isStreaming) return
				const [code] = extractCodeFromRegular({ text: fullText, recentlyAddedTextLen: 0 })
				this._write(uri, streamedText(origLines, code))
				session.diffZone._streamState.line = splitLines(code).length
				this._scheduleRefresh(uri, STREAM_WRITE_MS)
			},
		})
		if (text === null) return false
		const [code] = extractCodeFromRegular({ text, recentlyAddedTextLen: 0 })
		if (!code.trim() && originalCode.trim()) throw new Error(localize('orbit.apply.empty', "The model returned an empty file, so nothing was changed."))
		this._write(uri, code)
		return true
	}

	/** false if it was stopped */
	private async _applyBySearchReplace(uri: URI, applyStr: string, session: EditSession, requestIdRef: { current: string | null }): Promise<boolean> {
		const originalCode = this._textOf(uri)
		const { messages, separateSystemMessage } = this._convertToLLMMessageService.prepareLLMSimpleMessages({
			systemMessage: searchReplaceGivenDescription_systemMessage,
			simpleMessages: [{ role: 'user', content: searchReplaceGivenDescription_userMessage({ originalCode, applyStr }), }],
			featureName: 'Apply',
			modelSelection: this._contextOf('Apply').modelSelection,
		})

		const N_TRIES = 3
		for (let i = 0; i < N_TRIES; i += 1) {
			const zones: { area: TrackingZone<null>, origLines: string[], isDone: boolean }[] = []
			const clearZones = () => { zones.forEach(z => this._removeDiffArea(z.area)); zones.length = 0 }
			let invalidBlock: { error: SearchReplaceError, reply: string } | null = null

			const showBlocks = (fullText: string) => {
				if (!session.diffZone._streamState.isStreaming || invalidBlock) return
				const blocks: ExtractedSearchReplaceBlock[] = extractSearchReplaceBlocks(fullText)
				for (const [blockNum, block] of blocks.entries()) {
					if (block.state === 'writingOriginal') break
					if (!zones[blockNum]) {
						const range = findTextInCode(block.orig, this._textOf(uri), true, { requireUnique: true, lineAnchored: true })
						if (typeof range === 'string') {
							// tell the model now, instead of waiting for the rest of a reply that can't be used
							invalidBlock = { error: new SearchReplaceError(range, block.orig), reply: fullText }
							if (requestIdRef.current) this._llmMessageService.abort(requestIdRef.current)
							return
						}
						const [startLine, endLine] = range
						const area = this._addDiffArea<TrackingZone<null>>({ type: 'TrackingZone', startLine, endLine, _URI: uri, metadata: null })
						zones.push({ area, origLines: this._linesOf(uri, area), isDone: false })
					}
					const zone = zones[blockNum]
					if (zone.isDone) continue
					zone.isDone = block.state === 'done'
					this._write(uri, zone.isDone ? block.final : streamedText(zone.origLines, block.final), zone.area)
					session.diffZone._streamState.line = zone.isDone ? zone.area.endLine : zone.area.startLine + splitLines(block.final).length - 1
				}
				this._scheduleRefresh(uri, STREAM_WRITE_MS)
			}

			let reply: string | null
			try {
				reply = await this._request({
					feature: 'Apply', messages, separateSystemMessage, loggingName: 'Edit (Search/Replace) - ClickApply',
					onStart: requestId => { requestIdRef.current = requestId },
					onText: showBlocks,
				})
			} finally { clearZones() }

			let problem = invalidBlock as { error: SearchReplaceError, reply: string } | null
			if (reply === null && !problem) return false
			if (reply !== null && !problem) {
				const blocks = extractSearchReplaceBlocks(reply)
				if (blocks.length === 0) {
					this._notificationService.info(localize('orbit.apply.noChanges', "Orbit ran Fast Apply, but the model didn't output any changes."))
					this._write(uri, originalCode)
					return true
				}
				// written again from the start, so that nothing depends on what was shown while streaming
				try { this._write(uri, applySearchReplaceBlocks(originalCode, blocks)); return true }
				catch (e) {
					if (!(e instanceof SearchReplaceError)) throw e
					problem = { error: e, reply }
				}
			}
			if (!problem) break
			this._logService.info('[Orbit] Fast Apply block does not match the file, retrying:', problem.error.reason)
			this._write(uri, originalCode)
			this._refresh(uri)
			messages.push(
				{ role: 'assistant', content: problem.reply },
				{ role: 'user', content: `${messageOfSearchReplaceError(problem.error)}\nAll of your previous outputs have been ignored. Please re-output ALL SEARCH/REPLACE blocks starting from the first one, and avoid the error this time.` }
			)
		}
		throw new Error(localize('orbit.apply.failed', "Fast Apply failed {0} times. The edit may be too complex for this model. Try again, or turn off Fast Apply in Orbit's settings.", N_TRIES))
	}

	private _uriOfGivenURI(givenURI: URI | 'current') {
		return givenURI === 'current' ? this._codeEditorService.getActiveCodeEditor()?.getModel()?.uri : givenURI
	}

	interruptURIStreaming({ uri }: { uri: URI }) {
		const zone = this._diffZoneOf(uri)
		if (!zone?._streamState.isStreaming) return
		const ctrlK = this._ctrlKZonesOf(uri).find(c => c._state.phase === 'streaming')
		if (ctrlK?._stop) { ctrlK._stop(); return }
		// the undo step of the stream is the last one: nothing else could change the file since
		this._undoRedoService.undo(uri)
		this._endStream(zone)
		this._saveOrNotify(uri)
	}


	// ---------------------------------------------------------------- accept and reject

	private _settleHunks(zone: DiffZone, hunks: readonly { origStart: number, origCount: number, newStart: number, newCount: number }[], behavior: 'accept' | 'reject') {
		const uri = zone._URI
		const reviewing = this._ctrlKZonesOf(uri).filter(c => c._state.phase === 'review')
		this._addToHistory(uri)
		let baseline = splitLines(zone.originalCode), file = splitLines(this._textOf(uri))
		for (const hunk of [...hunks].sort((a, b) => b.newStart - a.newStart || b.origStart - a.origStart)) {
			if (behavior === 'accept') baseline = acceptHunk(baseline, file, hunk)
			else file = rejectHunk(baseline, file, hunk)
		}
		if (behavior === 'accept') zone.originalCode = joinLines(baseline)
		else this._write(uri, joinLines(file))
		this._refresh(uri)
		// a prompt is done once everything it wrote is accepted or rejected
		for (const ctrlK of reviewing) if (ctrlK._state.phase !== 'review') this._deleteCtrlKZone(ctrlK)

		if (behavior === 'reject' && this._createdByAgent.has(uriKey(uri)) && !this._diffZoneOf(uri) && this._textOf(uri) === '')
			return this._deleteCreatedFile(uri).catch(e => this._logService.error('[Orbit] Could not delete a file that was created by an agent', e))
		return this._saveOrNotify(uri)
	}

	public acceptOrRejectAllDiffAreas: IEditCodeService['acceptOrRejectAllDiffAreas'] = async ({ uri, behavior, removeCtrlKs }) => {
		if (this._isStreaming(uri)) return
		this._refresh(uri)
		const zone = this._diffZoneOf(uri)
		if (removeCtrlKs) for (const ctrlK of this._ctrlKZonesOf(uri)) this._deleteCtrlKZone(ctrlK)
		if (zone) await this._settleHunks(zone, zone._hunks, behavior)
	}

	private async _settleDiff(diffid: number, behavior: 'accept' | 'reject') {
		const uri = this.diffAreaOfId[this.diffOfId[diffid]?.diffareaid]?._URI
		if (!uri || this._isStreaming(uri)) return
		this._refresh(uri) // the user may have typed since the hunk was drawn
		const diff = this.diffOfId[diffid], zone = this._diffZoneOf(uri)
		if (diff && zone) await this._settleHunks(zone, [hunkOfDiff(diff)], behavior)
	}
	public async acceptDiff({ diffid }: { diffid: number }) { await this._settleDiff(diffid, 'accept') }
	public async rejectDiff({ diffid }: { diffid: number }) { await this._settleDiff(diffid, 'reject') }
}

const messageOfSearchReplaceError = ({ reason, orig }: SearchReplaceError): string => {
	const code = `${tripleTick[0]}\n${JSON.stringify(orig)}\n${tripleTick[1]}`
	switch (reason) {
		case 'Not found': return `The edit was not applied. The text in ORIGINAL must EXACTLY match lines of code in the file, but there was no match for:\n${code}. Ensure you have the latest version of the file, and ensure the ORIGINAL code matches a code excerpt exactly.`
		case 'Not unique': return `The edit was not applied. The text in ORIGINAL must be unique in the file being edited, but the following ORIGINAL code appears multiple times in the file:\n${code}. Ensure you have the latest version of the file, and ensure the ORIGINAL code is unique.`
		case 'Has overlap': return `The edit was not applied. The text in the ORIGINAL blocks must not overlap, but the following ORIGINAL code had overlap with another ORIGINAL string:\n${code}. Ensure you have the latest version of the file, and ensure the ORIGINAL code blocks do not overlap.`
	}
}

registerSingleton(IEditCodeService, EditCodeService, InstantiationType.Eager);
