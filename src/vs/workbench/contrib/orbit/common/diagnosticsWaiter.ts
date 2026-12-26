/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../base/common/lifecycle.js';
import { extname } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { IMarkerService } from '../../../../platform/markers/common/markers.js';

/** Checkers publish in several steps (syntax, then types). This much silence means that they are done. */
const SETTLE_MS = 300;
const MAX_WAIT_MS = 2_000;
/** Used until a file type has produced a diagnostic in this window: it may have no checker at all. */
const MAX_WAIT_UNKNOWN_TYPE_MS = 1_000;
/** The first check in a window includes starting the language server. */
const MAX_WAIT_COLD_START_MS = 10_000;
/** Files that no checker looks at. */
const UNCHECKED_EXTENSIONS = new Set(['.md', '.markdown', '.txt', '.log', '.csv', '.svg', '.lock']);

/**
 * Tells when a file's diagnostics describe its current text. VS Code only announces diagnostics that
 * change, so silence after an edit can mean "still checking" or "no problems": the wait is bounded.
 */
export class DiagnosticsWaiter extends Disposable {
	private readonly editedAt = new Map<string, number>();
	private readonly publishedAt = new Map<string, number>();
	private readonly typesWithChecker = new Set<string>();
	private readonly starting = new Set<string>();

	constructor(markerService: Pick<IMarkerService, 'onMarkerChanged'>) {
		super();
		this._register(markerService.onMarkerChanged(uris => {
			for (const uri of uris) {
				this.typesWithChecker.add(extname(uri).toLowerCase());
				this.publishedAt.set(uri.toString(), Date.now());
			}
		}));
	}

	/** Call right before a file changes. Diagnostics published earlier no longer count. */
	willEdit(uri: URI): void {
		this.editedAt.set(uri.toString(), Date.now());
	}

	/** Call when the language server of this file type has just been asked to start. */
	willStartChecker(uri: URI): void {
		const extension = extname(uri).toLowerCase();
		if (!this.typesWithChecker.has(extension)) {
			this.typesWithChecker.add(extension);
			this.starting.add(extension);
		}
	}

	/** False when nothing in this window has ever checked this type of file, so that "no problems" means nothing. */
	hasChecker(uri: URI): boolean {
		return this.typesWithChecker.has(extname(uri).toLowerCase());
	}

	/**
	 * Resolves when diagnostics published after the last edit have settled, or when waiting longer is pointless.
	 * The result is false when the checker was still starting, so that "no problems" is not known yet.
	 */
	async waitUntilFresh(uri: URI, { justOpened }: { justOpened?: boolean } = {}): Promise<boolean> {
		const key = uri.toString();
		const extension = extname(uri).toLowerCase();
		if (UNCHECKED_EXTENSIONS.has(extension)) {
			return true;
		}
		if (justOpened) {
			this.willEdit(uri);
		}
		const editedAt = this.editedAt.get(key);
		if (editedAt === undefined) {
			return true;
		}
		for (; ;) {
			const now = Date.now();
			const published = this.publishedAt.get(key) ?? -1;
			const deadline = editedAt + (this.starting.has(extension) ? MAX_WAIT_COLD_START_MS : this.typesWithChecker.has(extension) ? MAX_WAIT_MS : MAX_WAIT_UNKNOWN_TYPE_MS);
			const settled = published >= editedAt ? published + SETTLE_MS : Infinity;
			const waitMs = Math.min(settled, deadline) - now;
			if (waitMs <= 0) {
				const wasStarting = this.starting.delete(extension);
				return settled !== Infinity || !wasStarting;
			}
			await new Promise(resolve => setTimeout(resolve, Math.min(waitMs, 100)));
		}
	}
}
