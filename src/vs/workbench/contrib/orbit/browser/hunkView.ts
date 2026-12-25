/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import { $, append } from '../../../../base/browser/dom.js';
import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { ICodeEditor, IOverlayWidget, IViewZone } from '../../../../editor/browser/editorBrowser.js';
import { LineSource, renderLines, RenderOptions } from '../../../../editor/browser/widget/diffEditor/components/diffEditorViewZones/renderLines.js';
import { EditorOption } from '../../../../editor/common/config/editorOptions.js';
import { LineTokens } from '../../../../editor/common/tokens/lineTokens.js';
import { localize } from '../../../../nls.js';
import { Diff } from '../common/editCodeServiceTypes.js';

/** Removed lines rendered per hunk. The rest is summed up in one line, so deleting a huge block stays cheap. */
const MAX_REMOVED_LINES = 300

export type HunkViewDelegate = {
	getDiff(): Diff;
	/** null while the file is still being written */
	getActions(): { isCurrent: boolean; acceptKeybinding: string; rejectKeybinding: string } | null;
	onAccept(): void;
	onReject(): void;
}

let idPool = 0

/** One hunk in one editor: the removed lines above the new code, and the accept and reject buttons at its top right. */
export class HunkView extends Disposable implements IOverlayWidget {
	private readonly _id = `orbit.hunk.${idPool++}`
	private readonly _dom = $('.orbit-hunk-actions')
	private readonly _acceptButton: HTMLButtonElement
	private readonly _rejectButton: HTMLButtonElement

	private _zone: { id: string, zone: IViewZone, originalCode: string, optionsKey: string } | null = null

	constructor(private readonly _editor: ICodeEditor, private readonly _delegate: HunkViewDelegate) {
		super()

		const button = (className: string, label: string, onClick: () => void) => {
			const b = append(this._dom, $<HTMLButtonElement>(`button.orbit-hunk-action${className}`))
			b.type = 'button'
			b.tabIndex = -1 // the commands are the keyboard way in, and tab must keep working in the editor
			append(b, $('span.orbit-hunk-label')).textContent = label
			append(b, $('span.orbit-hunk-kbd'))
			b.onmousedown = e => e.preventDefault() // keep the focus and the cursor where they are
			b.onclick = e => { e.stopPropagation(); onClick() }
			return b
		}
		this._rejectButton = button('.reject', localize('orbit.hunk.reject', "Reject"), () => this._delegate.onReject())
		this._acceptButton = button('.accept', localize('orbit.hunk.accept', "Accept"), () => this._delegate.onAccept())

		this._editor.addOverlayWidget(this)
		this._register(toDisposable(() => {
			this._editor.removeOverlayWidget(this)
			this._removeZone()
		}))

		this._register(this._editor.onDidScrollChange(() => this.layoutActions()))
		this._register(this._editor.onDidChangeHiddenAreas(() => this.layoutActions()))
		this._register(this._editor.onDidLayoutChange(() => this.layout()))
		this._register(this._editor.onDidChangeConfiguration(e => {
			if (e.hasChanged(EditorOption.fontInfo) || e.hasChanged(EditorOption.lineHeight) || e.hasChanged(EditorOption.wrappingInfo)) this.layout()
		}))

		this.layout()
	}

	getId() { return this._id }
	getDomNode() { return this._dom }
	getPosition() { return null }

	/** Call after the diff, or whether it can be accepted, changed. */
	layout(): void {
		this._layoutZone()
		this.layoutActions()
	}

	private _removeZone() {
		if (!this._zone) return
		const { id } = this._zone
		this._zone = null
		this._editor.changeViewZones(accessor => accessor.removeZone(id))
	}

	private _layoutZone() {
		const diff = this._delegate.getDiff()
		// writing on blank lines only adds something
		const hasRemovedLines = diff.type === 'deletion' || (diff.type === 'edit' && diff.originalCode.trim() !== '')
		if (!hasRemovedLines || !this._editor.hasModel()) { this._removeZone(); return }

		const options = RenderOptions.fromEditor(this._editor)
		const optionsKey = [options.tabSize, options.fontInfo.getId(), options.lineHeight, this._editor.getOption(EditorOption.wrappingInfo).wrappingColumn].join()
		const afterLineNumber = diff.startLine - 1

		if (this._zone && this._zone.originalCode === diff.originalCode && this._zone.optionsKey === optionsKey) {
			const { id, zone } = this._zone
			zone.afterLineNumber = afterLineNumber
			this._editor.changeViewZones(accessor => accessor.layoutZone(id))
			return
		}

		this._removeZone()
		const model = this._editor.getModel()
		const allLines = diff.originalCode.split('\n')
		const lines = allLines.slice(0, MAX_REMOVED_LINES)
		const domNode = $('.view-lines.orbit-removed-lines.monaco-mouse-cursor-text')
		const content = append(domNode, $('div'))

		const tokens = (lines.length < MAX_REMOVED_LINES ? model.tokenization.tokenizeLinesAt(Math.min(Math.max(1, diff.startLine), model.getLineCount()), lines) : null)
			?? lines.map(line => LineTokens.createEmpty(line, model.tokenization.getLineTokens(1).languageIdCodec))
		const lineBreaks = this._editor._getViewModel()?.createLineBreaksComputer()
		lines.forEach(line => lineBreaks?.addRequest(line, null, null))
		const { heightInLines, minWidthInPx } = renderLines(new LineSource(tokens, lineBreaks?.finalize()), options, [], content)

		let numRows = heightInLines
		if (allLines.length > lines.length) {
			const more = append(domNode, $('.orbit-removed-more'))
			more.textContent = localize('orbit.hunk.moreRemoved', "… {0} more removed lines", allLines.length - lines.length)
			more.style.top = `${heightInLines * options.lineHeight}px`
			more.style.height = more.style.lineHeight = `${options.lineHeight}px`
			numRows += 1
		}

		const zone: IViewZone = { afterLineNumber, heightInLines: numRows, minWidthInPx, domNode, marginDomNode: $('.orbit-removed-margin'), suppressMouseDown: false, showInHiddenAreas: false }
		this._editor.changeViewZones(accessor => {
			this._zone = { id: accessor.addZone(zone), zone, originalCode: diff.originalCode, optionsKey }
		})
	}

	/** Call after the selected hunk changed. */
	layoutActions(): void {
		const actions = this._delegate.getActions()
		const model = this._editor.getModel()
		if (!actions || !model) { this._dom.style.display = 'none'; return }

		const diff = this._delegate.getDiff()
		const lineHeight = this._editor.getOption(EditorOption.lineHeight)
		const lineCount = model.getLineCount()

		// the hunk, removed lines included, in the coordinates of the editor
		const removedHeight = (this._zone?.zone.heightInLines ?? 0) * lineHeight
		const newTop = diff.startLine <= lineCount ? this._editor.getTopForLineNumber(diff.startLine) : this._editor.getBottomForLineNumber(lineCount) + removedHeight
		const newBottom = diff.type === 'deletion' ? newTop : this._editor.getBottomForLineNumber(Math.min(diff.endLine, lineCount)) // lines may be gone until the next refresh
		const scrollTop = this._editor.getScrollTop()
		const top = newTop - removedHeight - scrollTop, bottom = newBottom - scrollTop

		const { height, contentWidth, minimap, verticalScrollbarWidth } = this._editor.getLayoutInfo()
		if (bottom <= 0 || top >= height) { this._dom.style.display = 'none'; return }

		this._dom.style.display = 'flex'
		this._dom.style.right = `${minimap.minimapWidth + verticalScrollbarWidth + 8}px`
		// a long hunk keeps its buttons in view
		this._dom.style.top = `${Math.max(top, Math.min(4, bottom - lineHeight))}px`
		this._dom.style.height = `${Math.max(18, lineHeight)}px`

		this._dom.classList.toggle('current', actions.isCurrent)
		const hasRoomForKeybindings = contentWidth > 420
		const setKbd = (b: HTMLButtonElement, label: string, kb: string) => {
			(b.lastElementChild as HTMLElement).textContent = actions.isCurrent && hasRoomForKeybindings ? kb : ''
			b.title = kb ? `${label} (${kb})` : label
			b.setAttribute('aria-label', label)
		}
		setKbd(this._acceptButton, localize('orbit.hunk.acceptLong', "Accept this change"), actions.acceptKeybinding)
		setKbd(this._rejectButton, localize('orbit.hunk.rejectLong', "Reject this change"), actions.rejectKeybinding)
	}
}
