/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import { Disposable, DisposableMap, DisposableStore, IDisposable, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { createDecorator, IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { Schemas } from '../../../../base/common/network.js';
import { isEqual } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import * as dom from '../../../../base/browser/dom.js';
import { IOverlayWidget, ICodeEditor, IViewZone } from '../../../../editor/browser/editorBrowser.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { ICodeEditorService } from '../../../../editor/browser/services/codeEditorService.js';
import { EditorOption } from '../../../../editor/common/config/editorOptions.js';
import { mountVoidCommandBar } from './react/out/orbit-editor-widgets-tsx/index.js'
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { IEditCodeService } from './editCodeServiceInterface.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { ICommandActionTitle } from '../../../../platform/action/common/action.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { VOID_ACCEPT_DIFF_ACTION_ID, VOID_REJECT_DIFF_ACTION_ID, VOID_GOTO_NEXT_DIFF_ACTION_ID, VOID_GOTO_PREV_DIFF_ACTION_ID, VOID_GOTO_NEXT_URI_ACTION_ID, VOID_GOTO_PREV_URI_ACTION_ID, VOID_ACCEPT_FILE_ACTION_ID, VOID_REJECT_FILE_ACTION_ID, VOID_ACCEPT_ALL_DIFFS_ACTION_ID, VOID_REJECT_ALL_DIFFS_ACTION_ID } from './actionIDs.js';
import { localize, localize2 } from '../../../../nls.js';
import { IContextKey, IContextKeyService, RawContextKey, ContextKeyExpr, ContextKeyExpression } from '../../../../platform/contextkey/common/contextkey.js';
import { IKeybindings, KeybindingWeight } from '../../../../platform/keybinding/common/keybindingsRegistry.js';
import { ServicesAccessor } from '../../../../editor/browser/editorExtensions.js';
import { IMetricsService } from '../common/metricsService.js';
import { KeyMod } from '../../../../editor/common/services/editorBaseApi.js';
import { KeyCode } from '../../../../base/common/keyCodes.js';
import { ScrollType } from '../../../../editor/common/editorCommon.js';
import { IVoidModelService } from '../common/orbitModelService.js';
import { uriKey } from './helpers/uriKey.js';



export interface IVoidCommandBarService {
	readonly _serviceBrand: undefined;
	stateOfURI: { [uri: string]: CommandBarStateType }; // keyed by uriKey
	sortedURIs: URI[]; // files with changes, in the order they were first changed
	activeURI: URI | null;

	onDidChangeState: Event<{ uri: URI }>;
	onDidChangeActiveURI: Event<{ uri: URI | null }>;

	getStreamState: (uri: URI) => 'streaming' | 'idle-has-changes' | 'idle-no-changes';
	setDiffIdx(uri: URI, newIdx: number | null): void;
	/** Whether the accept and reject commands act on this diff. */
	isCurrentDiff(uri: URI, diffid: number): boolean;

	getNextDiffIdx(step: 1 | -1): number | null;
	getNextUriIdx(step: 1 | -1): number | null;
	goToDiffIdx(idx: number | null): void;
	goToURIIdx(idx: number | null): Promise<void>;

	acceptOrRejectCurrentDiff(behavior: 'accept' | 'reject'): void;
	acceptOrRejectAllFiles(opts: { behavior: 'reject' | 'accept' }): void;
	anyFileIsStreaming(): boolean;

}


export const IVoidCommandBarService = createDecorator<IVoidCommandBarService>('VoidCommandBarService');


export type CommandBarStateType = undefined | {
	sortedDiffZoneIds: string[];
	sortedDiffIds: string[]; // sorted by line number
	isStreaming: boolean; // is any diffZone streaming in this URI

	diffIdx: number | null; // the selected diff, always a valid index into sortedDiffIds
}

/** Keybindings for reviewing only take their keys while there is something to review. */
const CONTEXT_FILE_HAS_CHANGES = new RawContextKey<boolean>('orbitFileHasPendingChanges', false, { type: 'boolean', description: localize('orbitFileHasPendingChanges', "Whether the active editor shows a file with AI changes to review") });
const CONTEXT_ANY_FILE_HAS_CHANGES = new RawContextKey<boolean>('orbitHasPendingChanges', false, { type: 'boolean', description: localize('orbitHasPendingChanges', "Whether any file has AI changes to review") });


export class VoidCommandBarService extends Disposable implements IVoidCommandBarService {
	_serviceBrand: undefined;

	static readonly ID: 'void.VoidCommandBarService'

	public stateOfURI: { [uri: string]: CommandBarStateType } = {}
	public sortedURIs: URI[] = []

	private readonly _onDidChangeState = this._register(new Emitter<{ uri: URI }>());
	readonly onDidChangeState = this._onDidChangeState.event;

	activeURI: URI | null = null;
	private readonly _onDidChangeActiveURI = this._register(new Emitter<{ uri: URI | null }>());
	readonly onDidChangeActiveURI = this._onDidChangeActiveURI.event;

	private readonly _fileHasChanges: IContextKey<boolean>
	private readonly _anyFileHasChanges: IContextKey<boolean>

	constructor(
		@IInstantiationService private readonly _instantiationService: IInstantiationService,
		@ICodeEditorService private readonly _codeEditorService: ICodeEditorService,
		@IEditCodeService private readonly _editCodeService: IEditCodeService,
		@IVoidModelService private readonly _voidModelService: IVoidModelService,
		@IContextKeyService contextKeyService: IContextKeyService,
	) {
		super();
		this._fileHasChanges = CONTEXT_FILE_HAS_CHANGES.bindTo(contextKeyService)
		this._anyFileHasChanges = CONTEXT_ANY_FILE_HAS_CHANGES.bindTo(contextKeyService)

		// for every editor, add the floating bar and keep the active URI up to date
		const storeOfEditor = this._register(new DisposableMap<ICodeEditor, DisposableStore>())
		const onCodeEditorAdd = (editor: ICodeEditor) => {
			const store = new DisposableStore()
			storeOfEditor.set(editor, store)
			if (editor.isSimpleWidget) return // inputs, such as the commit message
			store.add(this._instantiationService.createInstance(ReviewBar, editor))
			store.add(editor.onDidChangeModel(e => { if (e.newModelUrl) this._setActiveURI(e.newModelUrl) }))
			// with split editors, the commands act on the editor that the user is in
			store.add(editor.onDidFocusEditorWidget(() => { const uri = editor.getModel()?.uri; if (uri) this._setActiveURI(uri) }))
		}
		this._register(this._codeEditorService.onCodeEditorAdd(onCodeEditorAdd))
		this._register(this._codeEditorService.onCodeEditorRemove(editor => storeOfEditor.deleteAndDispose(editor)))
		this._codeEditorService.listCodeEditors().forEach(onCodeEditorAdd)

		this._register(this._editCodeService.onDidAddOrDeleteDiffZones(e => this._refresh(e.uri)))
		this._register(this._editCodeService.onDidChangeDiffsInDiffZoneNotStreaming(e => this._refresh(e.uri)))
		this._register(this._editCodeService.onDidChangeStreamingInDiffZone(e => this._refresh(e.uri)))
	}

	private _setActiveURI(uri: URI) {
		if (uri.scheme !== Schemas.file || isEqual(uri, this.activeURI ?? undefined)) return
		this.activeURI = uri
		this._updateContextKeys()
		this._onDidChangeActiveURI.fire({ uri })
	}

	private _updateContextKeys() {
		this._fileHasChanges.set(!!this.activeURI && !!this.stateOfURI[uriKey(this.activeURI)])
		this._anyFileHasChanges.set(this.sortedURIs.length > 0)
	}

	/** Derives the state of a file from its diffs. */
	private _refresh(uri: URI) {
		const key = uriKey(uri)
		const old = this.stateOfURI[key]
		const { diffAreaOfId, diffAreasOfURI } = this._editCodeService
		const zones = [...diffAreasOfURI[key] ?? []].map(id => diffAreaOfId[id]).filter(area => area?.type === 'DiffZone')

		const { [key]: _, ...others } = this.stateOfURI
		if (zones.length === 0) {
			if (!old) return
			this.stateOfURI = others
			this.sortedURIs = this.sortedURIs.filter(uri2 => uriKey(uri2) !== key)
		}
		else {
			const sortedDiffIds = zones.flatMap(zone => Object.values(zone._diffOfId))
				.sort((a, b) => a.startLine - b.startLine || a.originalStartLine - b.originalStartLine).map(diff => diff.diffid + '')
			// stay on the selected diff. When it is gone, the one after it takes its place
			const selectedIdx = old && old.diffIdx !== null ? sortedDiffIds.indexOf(old.sortedDiffIds[old.diffIdx]) : -1
			const idx = selectedIdx !== -1 ? selectedIdx : Math.min(old?.diffIdx ?? 0, sortedDiffIds.length - 1)
			this.stateOfURI = {
				...others,
				[key]: {
					sortedDiffZoneIds: zones.map(zone => zone.diffareaid + ''),
					sortedDiffIds,
					isStreaming: zones.some(zone => zone._streamState.isStreaming),
					diffIdx: idx >= 0 ? idx : null,
				}
			}
			if (!old) this.sortedURIs = [...this.sortedURIs, uri]
		}
		this._updateContextKeys()
		this._onDidChangeState.fire({ uri })
	}

	private _activeState() {
		return this.activeURI ? this.stateOfURI[uriKey(this.activeURI)] : undefined
	}

	setDiffIdx(uri: URI, newIdx: number | null): void {
		const key = uriKey(uri)
		const state = this.stateOfURI[key]
		if (!state || state.diffIdx === newIdx || (newIdx !== null && !(newIdx in state.sortedDiffIds))) return
		this.stateOfURI = { ...this.stateOfURI, [key]: { ...state, diffIdx: newIdx } }
		this._onDidChangeState.fire({ uri });
	}

	isCurrentDiff(uri: URI, diffid: number): boolean {
		const state = this.stateOfURI[uriKey(uri)]
		return !!state && state.sortedDiffIds[state.diffIdx ?? 0] === diffid + ''
	}

	getStreamState(uri: URI) {
		const state = this.stateOfURI[uriKey(uri)]
		return !state ? 'idle-no-changes' : state.isStreaming ? 'streaming' : 'idle-has-changes'
	}

	anyFileIsStreaming() {
		return this.sortedURIs.some(uri => this.getStreamState(uri) === 'streaming')
	}

	getNextDiffIdx(step: 1 | -1): number | null {
		const state = this._activeState()
		if (!state || state.sortedDiffIds.length === 0) return null
		return ((state.diffIdx ?? 0) + step + state.sortedDiffIds.length) % state.sortedDiffIds.length
	}

	getNextUriIdx(step: 1 | -1): number | null {
		const n = this.sortedURIs.length
		if (n === 0) return null
		const currentIdx = this.sortedURIs.findIndex(uri => this.activeURI && uriKey(uri) === uriKey(this.activeURI))
		if (currentIdx === -1) return step === 1 ? 0 : n - 1
		return (currentIdx + step + n) % n
	}

	/** The editor that shows the active file, preferring the one the user is in. */
	private _editorOf(uri: URI): ICodeEditor | undefined {
		const shows = (editor: ICodeEditor | null) => !!editor && isEqual(editor.getModel()?.uri, uri)
		return [this._codeEditorService.getFocusedCodeEditor(), this._codeEditorService.getActiveCodeEditor(), ...this._codeEditorService.listCodeEditors()].find(shows) ?? undefined
	}

	goToDiffIdx(idx: number | null): void {
		const uri = this.activeURI, state = this._activeState()
		if (idx === null || !uri || !state) return
		const diff = this._editCodeService.diffOfId[state.sortedDiffIds[idx]]
		const editor = this._editorOf(uri)
		if (!diff || !editor?.hasModel()) return

		const lineNumber = Math.min(diff.startLine, editor.getModel().getLineCount())
		editor.setPosition({ lineNumber, column: 1 })
		editor.revealLineInCenterIfOutsideViewport(lineNumber, ScrollType.Smooth)
		this.setDiffIdx(uri, idx)
	}

	async goToURIIdx(idx: number | null): Promise<void> {
		const nextURI = idx === null ? undefined : this.sortedURIs[idx]
		if (!nextURI) return
		const { model } = await this._voidModelService.getModelSafe(nextURI)
		if (!model) return
		const editor = await this._codeEditorService.openCodeEditor({ resource: model.uri, options: { revealIfVisible: true } }, this._codeEditorService.getFocusedCodeEditor() ?? this._codeEditorService.getActiveCodeEditor())
		editor?.focus()
		this._setActiveURI(nextURI)
		this.goToDiffIdx(0)
	}

	/** Then goes to the change after it, so that a file can be reviewed with one key. */
	acceptOrRejectCurrentDiff(behavior: 'accept' | 'reject') {
		const state = this._activeState()
		if (!state || state.isStreaming) return
		const idx = state.diffIdx ?? 0
		const diffid = Number(state.sortedDiffIds[idx])
		if (!(diffid in this._editCodeService.diffOfId)) return
		if (behavior === 'accept') this._editCodeService.acceptDiff({ diffid })
		else this._editCodeService.rejectDiff({ diffid })
		const left = this._activeState()?.sortedDiffIds.length ?? 0
		if (left) this.goToDiffIdx(idx < left ? idx : 0)
	}

	acceptOrRejectAllFiles({ behavior }: { behavior: 'reject' | 'accept' }) {
		if (this.anyFileIsStreaming()) return
		for (const uri of this.sortedURIs) this._editCodeService.acceptOrRejectAllDiffAreas({ uri, behavior, removeCtrlKs: false })
	}
}

registerSingleton(IVoidCommandBarService, VoidCommandBarService, InstantiationType.Delayed); // delayed is needed here :(


export type VoidCommandBarProps = {
	uri: URI | null;
	editor: ICodeEditor;
}

/** Room below the last line for the bar, so it never covers code that can't be scrolled away. */
const REVIEW_BAR_SPACE_PX = 56
const REVIEW_BAR_HEIGHT_PX = 32

/** The floating bar at the bottom of an editor, for going through the changes. Only there while there is something to review. */
class ReviewBar extends Disposable implements IOverlayWidget {
	private readonly _id = `orbit.reviewBar.${generateUuid()}`
	private readonly _dom = dom.$('.orbit-review-bar')
	private readonly _mounted = this._register(new MutableDisposable<IDisposable>())
	private _rerender: ((props: VoidCommandBarProps) => void) | undefined
	private _space: { id: string, zone: IViewZone } | null = null

	constructor(
		private readonly _editor: ICodeEditor,
		@IInstantiationService private readonly _instantiationService: IInstantiationService,
		@IVoidCommandBarService private readonly _commandBarService: IVoidCommandBarService,
	) {
		super()
		this._editor.addOverlayWidget(this)
		this._register(toDisposable(() => { this._editor.removeOverlayWidget(this); this._setSpace(false) }))
		this._register(this._commandBarService.onDidChangeState(() => this._update()))
		this._register(this._editor.onDidChangeModel(() => { this._space = null; this._update() })) // zones go away with the model
		this._register(this._editor.onDidChangeModelContent(e => { if (this._space && e.changes.some(c => c.text.includes('\n') || c.range.startLineNumber !== c.range.endLineNumber)) this._setSpace(true) }))
		this._register(this._editor.onDidLayoutChange(() => this._layout()))
		this._update()
	}

	getId() { return this._id }
	getDomNode() { return this._dom }
	getPosition() { return null }

	private _update() {
		const uri = this._editor.getModel()?.uri ?? null
		const isVisible = this._commandBarService.sortedURIs.length > 0 && uri?.scheme === Schemas.file && !this._editor.getOption(EditorOption.inDiffEditor)
		this._setSpace(isVisible && !!this._commandBarService.stateOfURI[uriKey(uri)])
		if (!isVisible) {
			this._mounted.clear()
			this._rerender = undefined
			return
		}
		const props: VoidCommandBarProps = { uri, editor: this._editor }
		if (this._rerender) this._rerender(props)
		else {
			const root = dom.append(this._dom, dom.$('.orbit-review-bar-root'))
			const res = this._instantiationService.invokeFunction(accessor => mountVoidCommandBar(root, accessor, props))
			this._rerender = res?.rerender
			this._mounted.value = toDisposable(() => { res?.dispose(); root.remove() })
		}
		this._layout()
	}

	private _layout() {
		const { height, minimap, verticalScrollbarWidth, horizontalScrollbarHeight } = this._editor.getLayoutInfo()
		this._dom.style.right = `${minimap.minimapWidth + verticalScrollbarWidth}px`
		this._dom.style.top = `${height - horizontalScrollbarHeight - REVIEW_BAR_HEIGHT_PX - 12}px`
	}

	private _setSpace(isNeeded: boolean) {
		const afterLineNumber = this._editor.getModel()?.getLineCount()
		if (isNeeded && afterLineNumber !== undefined && this._space?.zone.afterLineNumber === afterLineNumber) return
		if (!isNeeded && !this._space) return
		this._editor.changeViewZones(accessor => {
			if (this._space) accessor.removeZone(this._space.id)
			this._space = null
			if (!isNeeded || afterLineNumber === undefined) return
			const zone: IViewZone = { afterLineNumber, heightInPx: REVIEW_BAR_SPACE_PX, domNode: dom.$('div'), suppressMouseDown: false, ordinal: 10000 }
			this._space = { id: accessor.addZone(zone), zone }
		})
	}
}


// shells use alt with letters and with enter themselves
const NOT_TERMINAL = ContextKeyExpr.not('terminalFocus')
const FILE = ContextKeyExpr.and(CONTEXT_FILE_HAS_CHANGES, NOT_TERMINAL)!, ANY_FILE = ContextKeyExpr.and(CONTEXT_ANY_FILE_HAS_CHANGES, NOT_TERMINAL)!

const registerReviewAction = (id: string, title: ICommandActionTitle, keybinding: IKeybindings & { when: ContextKeyExpression }, run: (accessor: ServicesAccessor) => void | Promise<void>) => {
	registerAction2(class extends Action2 {
		constructor() { super({ id, f1: true, title, keybinding: { ...keybinding, weight: KeybindingWeight.VoidExtension } }) }
		run(accessor: ServicesAccessor) { return run(accessor) }
	})
}

// On macOS alt types special characters, so alt with a letter is only used elsewhere.
const { CtrlCmd, Alt, Shift, WinCtrl } = KeyMod

for (const { id, title, behavior, letter, key } of [
	{ id: VOID_ACCEPT_DIFF_ACTION_ID, title: localize2('voidAcceptDiffAction', 'Orbit: Accept Diff'), behavior: 'accept', letter: KeyCode.KeyY, key: KeyCode.Enter },
	{ id: VOID_REJECT_DIFF_ACTION_ID, title: localize2('voidRejectDiffAction', 'Orbit: Reject Diff'), behavior: 'reject', letter: KeyCode.KeyN, key: KeyCode.Backspace },
] as const) {
	registerReviewAction(id, title, { primary: Alt | letter, secondary: [CtrlCmd | Alt | Shift | key], mac: { primary: WinCtrl | Alt | key }, when: FILE }, accessor => {
		accessor.get(IMetricsService).capture(behavior === 'accept' ? 'Accept Diff' : 'Reject Diff', { keyboard: true })
		accessor.get(IVoidCommandBarService).acceptOrRejectCurrentDiff(behavior)
	})
}

for (const { id, title, step, letter, arrow } of [
	{ id: VOID_GOTO_NEXT_DIFF_ACTION_ID, title: localize2('voidGoToNextDiffAction', 'Orbit: Go to Next Diff'), step: 1, letter: KeyCode.KeyJ, arrow: KeyCode.DownArrow },
	{ id: VOID_GOTO_PREV_DIFF_ACTION_ID, title: localize2('voidGoToPrevDiffAction', 'Orbit: Go to Previous Diff'), step: -1, letter: KeyCode.KeyK, arrow: KeyCode.UpArrow },
] as const) {
	registerReviewAction(id, title, { primary: Alt | letter, secondary: [CtrlCmd | Alt | Shift | arrow], mac: { primary: WinCtrl | Alt | arrow }, when: FILE }, accessor => {
		const commandBarService = accessor.get(IVoidCommandBarService)
		commandBarService.goToDiffIdx(commandBarService.getNextDiffIdx(step))
	})
}

for (const { id, title, step, arrow } of [
	{ id: VOID_GOTO_NEXT_URI_ACTION_ID, title: localize2('voidGoToNextUriAction', 'Orbit: Go to Next File with Diffs'), step: 1, arrow: KeyCode.RightArrow },
	{ id: VOID_GOTO_PREV_URI_ACTION_ID, title: localize2('voidGoToPrevUriAction', 'Orbit: Go to Previous File with Diffs'), step: -1, arrow: KeyCode.LeftArrow },
] as const) {
	registerReviewAction(id, title, { primary: CtrlCmd | Alt | Shift | arrow, mac: { primary: WinCtrl | Alt | arrow }, when: ANY_FILE }, async accessor => {
		const commandBarService = accessor.get(IVoidCommandBarService)
		await commandBarService.goToURIIdx(commandBarService.getNextUriIdx(step))
	})
}

for (const { id, title, behavior, key } of [
	{ id: VOID_ACCEPT_FILE_ACTION_ID, title: localize2('voidAcceptFileAction', 'Orbit: Accept All Diffs in Current File'), behavior: 'accept', key: KeyCode.Enter },
	{ id: VOID_REJECT_FILE_ACTION_ID, title: localize2('voidRejectFileAction', 'Orbit: Reject All Diffs in Current File'), behavior: 'reject', key: KeyCode.Backspace },
] as const) {
	registerReviewAction(id, title, { primary: Alt | Shift | key, when: FILE }, async accessor => {
		const { activeURI: uri } = accessor.get(IVoidCommandBarService)
		if (!uri) return
		accessor.get(IMetricsService).capture(behavior === 'accept' ? 'Accept File' : 'Reject File', { keyboard: true })
		await accessor.get(IEditCodeService).acceptOrRejectAllDiffAreas({ uri, behavior, removeCtrlKs: false })
	})
}

for (const { id, title, behavior, key } of [
	{ id: VOID_ACCEPT_ALL_DIFFS_ACTION_ID, title: localize2('voidAcceptAllDiffsAction', 'Orbit: Accept All Diffs in All Files'), behavior: 'accept', key: KeyCode.Enter },
	{ id: VOID_REJECT_ALL_DIFFS_ACTION_ID, title: localize2('voidRejectAllDiffsAction', 'Orbit: Reject All Diffs in All Files'), behavior: 'reject', key: KeyCode.Backspace },
] as const) {
	registerReviewAction(id, title, { primary: CtrlCmd | Shift | key, when: ANY_FILE }, accessor => {
		accessor.get(IMetricsService).capture(behavior === 'accept' ? 'Accept All Files' : 'Reject All Files', { keyboard: true })
		accessor.get(IVoidCommandBarService).acceptOrRejectAllFiles({ behavior })
	})
}
