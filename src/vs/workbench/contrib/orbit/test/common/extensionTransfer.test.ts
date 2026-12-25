/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import { extensionsToImport, folderNameOfExtension, InstalledExtension, isSkippedExtension, parseInstalledExtensions } from '../../common/extensionTransfer.js';

const ext = (id: string, version = '1.0.0'): InstalledExtension => ({ identifier: { id }, relativeLocation: `${id}-${version}` });
const ids = (list: readonly InstalledExtension[]) => list.map(e => folderNameOfExtension(e));

suite('ExtensionTransfer', () => {
	test('keeps the extensions Orbit already has, whatever version the other editor has', () => {
		assert.deepStrictEqual(ids(extensionsToImport([ext('a.one', '2.0.0')], [ext('A.One', '1.0.0'), ext('b.two')])), ['b.two-1.0.0']);
	});

	test('skips extensions that cannot run in Orbit or clash with it', () => {
		assert.deepStrictEqual(ids(extensionsToImport([], [ext('ms-vscode-remote.remote-ssh'), ext('saoudrizwan.claude-dev'), ext('ms-python.python')])), ['ms-python.python-1.0.0']);
	});

	test('matches the id, not text elsewhere in a name', () => {
		assert.ok(isSkippedExtension('ms-vscode-remote.remote-wsl-0.88.0'));
		assert.ok(!isSkippedExtension('someone.continue.continue-theme'));
	});

	test('never resolves to a folder outside the extensions folder', () => {
		for (const folder of ['..', '../../.ssh', 'a/b', '']) {
			assert.deepStrictEqual(extensionsToImport([], [{ identifier: { id: 'x.y' }, relativeLocation: folder }]), []);
		}
	});

	test('reads the folder from an absolute location written by older versions', () => {
		assert.strictEqual(folderNameOfExtension({ identifier: { id: 'x.y' }, location: { path: '/home/me/.vscode/extensions/x.y-1.0.0' } }), 'x.y-1.0.0');
		assert.strictEqual(folderNameOfExtension({ identifier: { id: 'x.y' }, location: 'C:\\Users\\me\\.vscode\\extensions\\x.y-1.0.0' }), 'x.y-1.0.0');
	});

	test('refuses a list it cannot read instead of treating it as empty', () => {
		assert.throws(() => parseInstalledExtensions('{"broken'));
		assert.throws(() => parseInstalledExtensions('{}'));
		assert.deepStrictEqual(parseInstalledExtensions('[null, {"identifier":{}}, {"identifier":{"id":"a.b"}}]').length, 1);
	});
});
