/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import { Event } from '../../../../base/common/event.js';
import { URI } from '../../../../base/common/uri.js';
import { ICodeEditor } from '../../../../editor/browser/editorBrowser.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { CtrlKMode, CtrlKZoneState, Diff, DiffArea, VoidFileSnapshot } from '../common/editCodeServiceTypes.js';


export type StartBehavior = 'accept-conflicts' | 'reject-conflicts' | 'keep-conflicts'

export type StartApplyingOpts = {
	from: 'ClickApply';
	applyStr: string;
	uri: 'current' | URI;
	startBehavior: StartBehavior;
}

export type AddCtrlKOpts = {
	startLine: number,
	endLine: number,
	editor: ICodeEditor,
}

export const IEditCodeService = createDecorator<IEditCodeService>('editCodeService');

export interface IEditCodeService {
	readonly _serviceBrand: undefined;

	processRawKeybindingText(keybindingStr: string): string;

	callBeforeApplyOrEdit(uri: URI | 'current'): Promise<void>;
	startApplying(opts: StartApplyingOpts): [URI, Promise<void>] | null;
	instantlyRewriteFile(opts: { uri: URI; newContent: string }): Promise<void>;
	instantlyApplyStrReplace(opts: { uri: URI; oldString: string; newString: string; replaceAll: boolean }): Promise<void>;
	/** isNewFile: the file was created for this write, so undoing it all deletes the file again. */
	instantlyWriteFile(opts: { uri: URI; contents: string; isNewFile?: boolean }): Promise<void>;

	// Cmd+K prompt
	addCtrlKZone(opts: AddCtrlKOpts): number | undefined;
	removeCtrlKZone(opts: { diffareaid: number }): void;
	getCtrlKZoneState(opts: { diffareaid: number }): CtrlKZoneState | null;
	submitCtrlK(opts: { diffareaid: number; text: string; mode: CtrlKMode }): Promise<void>;
	/** Accepts or rejects what the prompt wrote, then closes it. */
	acceptOrRejectCtrlK(opts: { diffareaid: number; behavior: 'accept' | 'reject' }): void;
	/** What the user typed in earlier prompts, newest first. */
	getCtrlKHistory(): readonly string[];
	onDidChangeCtrlKZoneState: Event<{ diffareaid: number }>;

	diffAreaOfId: Record<string, DiffArea>;
	diffAreasOfURI: Record<string, Set<string> | undefined>;
	diffOfId: Record<string, Diff>;

	acceptOrRejectAllDiffAreas(opts: { uri: URI, removeCtrlKs: boolean, behavior: 'reject' | 'accept', _addToHistory?: boolean }): Promise<void>;
	acceptDiff({ diffid }: { diffid: number }): Promise<void>;
	rejectDiff({ diffid }: { diffid: number }): Promise<void>;

	// events
	onDidAddOrDeleteDiffZones: Event<{ uri: URI }>;
	onDidChangeDiffsInDiffZoneNotStreaming: Event<{ uri: URI; diffareaid: number }>; // only fires when not streaming!!! streaming would be too much
	onDidChangeStreamingInDiffZone: Event<{ uri: URI; diffareaid: number }>;
	onDidChangeStreamingInCtrlKZone: Event<{ uri: URI; diffareaid: number }>;

	// CtrlKZone streaming state
	isCtrlKZoneStreaming(opts: { diffareaid: number }): boolean;
	interruptCtrlKStreaming(opts: { diffareaid: number }): void;

	// // DiffZone codeBoxId streaming state
	interruptURIStreaming(opts: { uri: URI }): void;

	getVoidFileSnapshot(uri: URI): VoidFileSnapshot;
	/** Puts the file, and its pending changes, back to `snapshot`, and saves it. Works for files that are not open. */
	restoreVoidFileSnapshot(uri: URI, snapshot: VoidFileSnapshot): Promise<void>;
}
