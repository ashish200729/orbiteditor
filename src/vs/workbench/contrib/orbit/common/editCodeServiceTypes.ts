/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import { URI } from '../../../../base/common/uri.js';
import { Hunk } from './helpers/lineHunks.js';

export type ComputedDiff = {
	type: 'edit';
	originalCode: string;
	originalStartLine: number;
	originalEndLine: number;
	code: string;
	startLine: number; // 1-indexed
	endLine: number;
} | {
	type: 'insertion';
	// originalCode: string;
	originalStartLine: number; // insertion starts on column 0 of this
	// originalEndLine: number;
	code: string;
	startLine: number;
	endLine: number;
} | {
	type: 'deletion';
	originalCode: string;
	originalStartLine: number;
	originalEndLine: number;
	// code: string;
	startLine: number; // deletion starts on column 0 of this
	// endLine: number;
}

// ---------- Diff types ----------

export type CommonZoneProps = {
	diffareaid: number;
	startLine: number;
	endLine: number;

	_URI: URI; // typically we get the URI from model

}


/**
 * prompt: waiting for an instruction or a question. streaming: writing code into the file. review: code is written and waits for accept or reject.
 * answering, answered: the reply to a question, which never touches the file.
 */
export type CtrlKPhase = 'prompt' | 'streaming' | 'review' | 'answering' | 'answered'
export type CtrlKMode = 'edit' | 'ask'
export type CtrlKZoneState = { phase: CtrlKPhase; error: string | null; answer: string }

export type CtrlKZone = {
	type: 'CtrlKZone';
	originalCode?: undefined;

	editorId: string; // the editor the input lives on

	// _ means anything we don't include if we clone it
	_mountInfo: null | {
		textAreaRef: { current: HTMLTextAreaElement | null }
		dispose: () => void;
		refresh: () => void;
	}
	_state: CtrlKZoneState;
	_stop: (() => void) | null; // stops the request that is running, if any
	_instructions: string[]; // edits already made here, oldest first
	_answers: { question: string, answer: string }[];
	_removeStylesFns: Set<Function> // these don't remove diffs or this diffArea, only their styles
} & CommonZoneProps


export type TrackingZone<T> = {
	type: 'TrackingZone';
	metadata: T;
	originalCode?: undefined;
	editorId?: undefined;
	_removeStylesFns?: undefined;
} & CommonZoneProps


// called DiffArea for historical purposes, we can rename to something like TextRegion if we want
export type DiffArea = CtrlKZone | DiffZone | TrackingZone<any>


export type Diff = {
	diffid: number;
	diffareaid: number; // the diff area this diff belongs to, "computed"
} & ComputedDiff


/** The pending AI changes of a file. There is at most one per file, and it covers the whole file. */
export type DiffZone = {
	type: 'DiffZone',
	originalCode: string; // the file without the AI changes. What the user types outside the changes goes in here too
	_hunks: Hunk[]; // where the file differs from originalCode
	_diffOfId: Record<string, Diff>; // diffid -> diff in this DiffArea
	_streamState: {
		isStreaming: true;
		streamRequestIdRef: { current: string | null };
		line: number;
	} | {
		isStreaming: false;
		streamRequestIdRef?: undefined;
		line?: undefined;
	};
	editorId?: undefined;
	_removeStylesFns: Set<Function> // these don't remove diffs or this diffArea, only their styles
} & CommonZoneProps


export const diffAreaSnapshotKeys = [
	'type',
	'diffareaid',
	'originalCode',
	'startLine',
	'endLine',
	'editorId',

] as const satisfies (keyof DiffArea)[]



export type DiffAreaSnapshotEntry<DiffAreaType extends DiffArea = DiffArea> = Pick<DiffAreaType, typeof diffAreaSnapshotKeys[number]>

export type VoidFileSnapshot = {
	snapshottedDiffAreaOfId: Record<string, DiffAreaSnapshotEntry>;
	entireFileCode: string;
	/** False when the file did not exist, so restoring the snapshot means deleting it. */
	existed?: boolean;
}

