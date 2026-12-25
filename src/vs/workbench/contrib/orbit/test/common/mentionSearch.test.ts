/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import { mentionTriggerIndex, scoreMention } from '../../common/mentionSearch.js';

suite('mentionSearch', () => {
	const best = (query: string, items: [label: string, detail?: string][]) =>
		items.map(([label, detail]) => ({ label, score: scoreMention(query, label, detail) })).filter(i => i.score > 0).sort((a, b) => b.score - a.score).map(i => i.label);

	test('a file name beats a folder that only appears in the path', () => {
		assert.deepStrictEqual(best('math', [['index.ts', 'src/math/index.ts'], ['mathUtils.ts', 'src/mathUtils.ts'], ['math.ts', 'src/math.ts']]), ['math.ts', 'mathUtils.ts', 'index.ts']);
	});

	test('initials find a camel-case name', () => {
		assert.deepStrictEqual(best('usm', [['useSlashMenu.tsx'], ['museum.ts']]), ['useSlashMenu.tsx', 'museum.ts']);
	});

	test('every word must match, in any order', () => {
		assert.deepStrictEqual(best('changes uncommitted', [['Uncommitted changes'], ['Recent changes']]), ['Uncommitted changes']);
		assert.deepStrictEqual(best('math.ts fix the bug', [['math.ts', 'src/math.ts']]), []);
	});

	test('an empty query keeps everything', () => {
		assert.strictEqual(best('', [['a'], ['b']]).length, 2);
	});

	test('the menu opens for a mention but not inside an email address', () => {
		assert.strictEqual(mentionTriggerIndex('look at @ma', 11), 8);
		assert.strictEqual(mentionTriggerIndex('@', 1), 0);
		assert.strictEqual(mentionTriggerIndex('(@x', 3), 1);
		assert.strictEqual(mentionTriggerIndex('mail me@site.com', 16), -1);
		assert.strictEqual(mentionTriggerIndex('@a\nnext line', 12), -1);
	});
});
