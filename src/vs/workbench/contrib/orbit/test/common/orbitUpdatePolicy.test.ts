/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import { automaticUpdateChecks, shouldOfferUpdate } from '../../common/orbitUpdatePolicy.js';

suite('OrbitUpdatePolicy', () => {
	test('follows update.mode', () => {
		assert.deepStrictEqual(automaticUpdateChecks('none'), { onStart: false, periodically: false });
		assert.deepStrictEqual(automaticUpdateChecks('manual'), { onStart: false, periodically: false });
		assert.deepStrictEqual(automaticUpdateChecks('start'), { onStart: true, periodically: false });
		assert.deepStrictEqual(automaticUpdateChecks('default'), { onStart: true, periodically: true });
	});

	test('offers each version once and stays silent about anything else', () => {
		const ready = { message: 'ready', action: 'install', version: '0.6.0' } as const;
		assert.strictEqual(shouldOfferUpdate(ready, undefined), true);
		assert.strictEqual(shouldOfferUpdate(ready, '0.6.0'), false);
		assert.strictEqual(shouldOfferUpdate(ready, '0.5.9'), true);
		assert.strictEqual(shouldOfferUpdate({ message: 'failed', action: 'openRelease' }, undefined), false);
		assert.strictEqual(shouldOfferUpdate({ message: null }, undefined), false);
		assert.strictEqual(shouldOfferUpdate(null, undefined), false);
	});
});
