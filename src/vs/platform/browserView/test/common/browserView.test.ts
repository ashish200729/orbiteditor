/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { resolveBrowserNavigationTarget, shouldDisplayBrowserUrl } from '../../common/browserView.js';

suite('browserView', () => {

	suite('resolveBrowserNavigationTarget', () => {
		test('dev servers on this machine or the local network open over http', () => {
			for (const host of ['localhost:3000/a?b', 'app.localhost', '127.0.0.1:8080', '0.0.0.0:5173', '192.168.1.20', '10.0.0.4:80', '172.16.0.1', 'nas.local']) {
				assert.strictEqual(resolveBrowserNavigationTarget(host), `http://${host}`);
			}
			for (const host of ['172.32.0.1', '100.1.2.3', '10.example.com', 'localhost.example.com']) {
				assert.strictEqual(resolveBrowserNavigationTarget(host), `https://${host}`);
			}
			assert.strictEqual(resolveBrowserNavigationTarget('https://localhost:3000'), 'https://localhost:3000');
		});

		test('passes through absolute https URLs', () => {
			assert.strictEqual(
				resolveBrowserNavigationTarget('https://example.com/path'),
				'https://example.com/path',
			);
		});

		test('turns bare search terms into Google search URLs', () => {
			assert.strictEqual(
				resolveBrowserNavigationTarget('cursor'),
				'https://www.google.com/search?q=cursor',
			);
		});

		test('adds https to bare hostnames', () => {
			assert.strictEqual(
				resolveBrowserNavigationTarget('github.com'),
				'https://github.com',
			);
		});
	});

	suite('shouldDisplayBrowserUrl', () => {
		test('rejects blank and internal schemes', () => {
			assert.strictEqual(shouldDisplayBrowserUrl('about:blank'), false);
			assert.strictEqual(shouldDisplayBrowserUrl('data:text/html,hi'), false);
			assert.strictEqual(shouldDisplayBrowserUrl('javascript:void(0)'), false);
		});

		test('accepts normal web URLs', () => {
			assert.strictEqual(shouldDisplayBrowserUrl('https://www.google.com/search?q=cursor'), true);
		});
	});
});
