/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import { $, append } from '../../../../base/browser/dom.js';
import { RunOnceScheduler } from '../../../../base/common/async.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../base/common/network.js';
import { ICodeEditor, IOverlayWidget } from '../../../../editor/browser/editorBrowser.js';
import { EditorContributionInstantiation, registerEditorContribution } from '../../../../editor/browser/editorExtensions.js';
import { EditorOption } from '../../../../editor/common/config/editorOptions.js';
import { CursorChangeReason, ICursorSelectionChangedEvent } from '../../../../editor/common/cursorEvents.js';
import { IEditorContribution } from '../../../../editor/common/editorCommon.js';
import { localize } from '../../../../nls.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IKeybindingService } from '../../../../platform/keybinding/common/keybinding.js';
import { IVoidSettingsService } from '../common/orbitSettingsService.js';
import { VOID_CTRL_K_ACTION_ID, VOID_CTRL_L_ACTION_ID } from './actionIDs.js';

const MIN_SELECTED_CHARS = 3
/** Long enough that selecting text while reading does not make it blink. */
const SHOW_DELAY_MS = 250
const GAP_PX = 16

/** Two buttons beside selected code: add it to the chat, or edit it in place. */
export class SelectionHelperContribution extends Disposable implements IEditorContribution, IOverlayWidget {
	public static readonly ID = 'editor.contrib.voidSelectionHelper';

	private readonly _dom = $('.orbit-selection-helper')
	private readonly _showScheduler = this._register(new RunOnceScheduler(() => this._show(), SHOW_DELAY_MS))
	private _isInEditor = false

	constructor(
		private readonly _editor: ICodeEditor,
		@IVoidSettingsService private readonly _settingsService: IVoidSettingsService,
		@IKeybindingService private readonly _keybindingService: IKeybindingService,
		@ICommandService private readonly _commandService: ICommandService,
	) {
		super()
		if (this._editor.isSimpleWidget) return
		this._register(this._editor.onDidChangeCursorSelection(e => this._onSelectionChange(e)))
		this._register(this._editor.onDidBlurEditorWidget(() => this._hide()))
		this._register(this._editor.onDidChangeModel(() => this._hide()))
		this._register(this._editor.onDidScrollChange(() => { if (this._isInEditor) this._layout() }))
		this._register(this._editor.onDidLayoutChange(() => { if (this._isInEditor) this._layout() }))
	}

	getId() { return SelectionHelperContribution.ID }
	getDomNode() { return this._dom }
	getPosition() { return null }

	private _onSelectionChange(e: ICursorSelectionChangedEvent) {
		this._hide()
		if (!this._settingsService.state.globalSettings.showInlineSuggestions) return
		// text that moves under a selection, such as an edit by an agent, is not the user selecting something
		if (e.reason === CursorChangeReason.RecoverFromMarkers || e.reason === CursorChangeReason.ContentFlush) return
		const model = this._editor.getModel()
		if (model?.uri.scheme !== Schemas.file || !this._editor.hasTextFocus() || e.secondarySelections.length) return
		if (e.selection.isEmpty() || model.getValueLengthInRange(e.selection) < MIN_SELECTED_CHARS) return
		this._showScheduler.schedule()
	}

	private _show() {
		if (!this._editor.hasTextFocus()) return
		if (!this._isInEditor) {
			this._isInEditor = true
			this._dom.replaceChildren()
			this._addButton(localize('orbit.selection.chat', "Add to Chat"), VOID_CTRL_L_ACTION_ID)
			this._addButton(localize('orbit.selection.edit', "Edit"), VOID_CTRL_K_ACTION_ID)
			this._editor.addOverlayWidget(this)
		}
		this._layout()
	}

	private _addButton(label: string, commandId: string) {
		const button = append(this._dom, $<HTMLButtonElement>('button'))
		button.type = 'button'
		button.tabIndex = -1 // the shortcuts are the keyboard way in
		append(button, $('span')).textContent = label
		const keybinding = this._keybindingService.lookupKeybinding(commandId)?.getLabel()
		if (keybinding) append(button, $('span.orbit-hunk-kbd')).textContent = keybinding
		button.onmousedown = e => e.preventDefault() // keep the selection and the focus
		button.onclick = () => { this._hide(); this._commandService.executeCommand(commandId) }
	}

	private _hide() {
		this._showScheduler.cancel()
		if (!this._isInEditor) return
		this._isInEditor = false
		this._editor.removeOverlayWidget(this)
	}

	/** Beside the first line of the selection that has room, next to its end. */
	private _layout() {
		const model = this._editor.getModel(), selection = this._editor.getSelection()
		if (!model || !selection) return
		const { contentLeft, contentWidth, height, verticalScrollbarWidth } = this._editor.getLayoutInfo()
		const right = contentLeft + contentWidth - verticalScrollbarWidth - 8
		const width = this._dom.offsetWidth

		const place = (lineNumber: number) => {
			const position = this._editor.getScrolledVisiblePosition({ lineNumber, column: model.getLineMaxColumn(lineNumber) })
			return position && position.top >= 0 && position.top + position.height <= height ? { lineNumber, left: position.left + GAP_PX, top: position.top } : null
		}
		const lastLine = selection.endColumn === 1 ? Math.max(selection.startLineNumber, selection.endLineNumber - 1) : selection.endLineNumber
		const places = []
		for (let line = selection.startLineNumber; line <= Math.min(lastLine, selection.startLineNumber + 50); line += 1) {
			const p = place(line)
			if (p) places.push(p)
		}
		const best = places.find(p => p.left + width <= right) ?? places[0]
		this._dom.style.visibility = best ? 'visible' : 'hidden'
		if (!best) return
		this._dom.style.left = `${Math.min(best.left, right - width)}px`
		this._dom.style.top = `${best.top}px`
		this._dom.style.height = `${Math.max(20, this._editor.getOption(EditorOption.lineHeight))}px`
	}

	override dispose(): void {
		this._hide()
		super.dispose()
	}
}

registerEditorContribution(SelectionHelperContribution.ID, SelectionHelperContribution, EditorContributionInstantiation.Eager);
