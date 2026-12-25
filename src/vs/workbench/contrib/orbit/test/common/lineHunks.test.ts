/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { acceptHunk, applyUserChange, BaselineState, computeHunks, editsBetween, joinLines, realignRange, rejectHunk, splitLines, streamedText, TextChange, toLF, wholeFileBaseline } from '../../common/helpers/lineHunks.js';

/** What the editor does with an edit. Columns past the end of a line are clamped, like in a model. */
const applyChange = (text: string, c: TextChange): string => {
	const lines = splitLines(text);
	const before = lines[c.startLine - 1].slice(0, c.startColumn - 1), after = lines[c.endLine - 1].slice(c.endColumn - 1);
	return joinLines([...lines.slice(0, c.startLine - 1), before + c.text + after, ...lines.slice(c.endLine)]);
};
/** Non overlapping edits in the coordinates of `text`, applied bottom to top. */
const applyAll = (text: string, changes: TextChange[]) => [...changes].reverse().reduce(applyChange, text);

const rng = (seed: number) => () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };
const VOCAB = ['', '}', '\t}', 'a', 'b', 'const x = 1;', '\treturn x;', 'if (x) {', '// note', '  y()'];
const pick = <T,>(r: () => number, xs: readonly T[]) => xs[Math.floor(r() * xs.length)];
const randomLines = (r: () => number, max: number) => Array.from({ length: 1 + Math.floor(r() * max) }, () => pick(r, VOCAB));
/** Random replacements, insertions and deletions of runs of lines, the way an agent edits a file. */
const mutate = (r: () => number, lines: string[]) => {
	const res = [...lines];
	for (let i = 0, n = 1 + Math.floor(r() * 4); i < n; i += 1) {
		const at = Math.floor(r() * (res.length + 1));
		res.splice(at, Math.floor(r() * 4), ...(r() < 0.3 ? [] : randomLines(r, 3)));
	}
	return res.length ? res : [''];
};
const randomChange = (r: () => number, text: string): TextChange => {
	const lines = splitLines(text);
	const startLine = 1 + Math.floor(r() * lines.length);
	const endLine = Math.min(lines.length, startLine + (r() < 0.6 ? 0 : Math.floor(r() * 3)));
	const len = (n: number) => lines[n - 1].length;
	const col = (n: number) => r() < 0.4 ? 1 : r() < 0.6 ? len(n) + 1 : 1 + Math.floor(r() * (len(n) + 1));
	const startColumn = col(startLine);
	const endColumn = endLine === startLine ? (r() < 0.6 ? startColumn : Math.max(startColumn, col(endLine))) : col(endLine);
	return { startLine, startColumn, endLine, endColumn, text: pick(r, ['', 'u', '\n', '\n\t', 'u\n', '\nu', 'u\nv', 'u\nv\n']) };
};

suite('AI edit line arithmetic', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const cases: [name: string, original: string, edited: string][] = [
		['replaces the first line', 'a\nb\nc\n', 'X\nb\nc\n'],
		['replaces the last line', 'a\nb\nc', 'a\nb\nX'],
		['inserts before the first line', 'a\nb', 'X\na\nb'],
		['appends without a trailing newline', 'a\nb', 'a\nb\nX'],
		['adds a trailing newline', 'a\nb', 'a\nb\n'],
		['removes a trailing newline', 'a\nb\n', 'a\nb'],
		['deletes the first line', 'a\nb\nc', 'b\nc'],
		['deletes the last lines', 'a\nb\nc\nd', 'a\nb'],
		['deletes everything', 'a\nb\nc\n', ''],
		['fills an empty file', '', 'a\nb\n'],
		['blank lines only', '\n\n\n', '\n'],
	];
	for (const [name, original, edited] of cases) {
		test(`accept and reject give exact text: ${name}`, () => {
			const o = splitLines(original), e = splitLines(edited);
			const hunks = computeHunks(o, e);
			assert.strictEqual(joinLines(hunks.reduceRight((acc, h) => acceptHunk(acc, e, h), o)), edited);
			assert.strictEqual(joinLines(hunks.reduceRight((acc, h) => rejectHunk(o, acc, h), e)), original);
			assert.strictEqual(applyAll(edited, editsBetween(e, o)), original);
			assert.strictEqual(applyAll(original, editsBetween(o, e)), edited);
		});
	}

	test('random edits: any order of accepts and rejects ends in a consistent file', () => {
		for (let seed = 1; seed <= 3000; seed += 1) {
			const r = rng(seed);
			const original = randomLines(r, 14), edited = mutate(r, original);
			const msg = `seed ${seed}`;

			// accept all and reject all
			const hunks = computeHunks(original, edited);
			assert.strictEqual(joinLines(hunks.reduceRight((acc, h) => acceptHunk(acc, edited, h), original)), joinLines(edited), msg);
			assert.strictEqual(joinLines(hunks.reduceRight((acc, h) => rejectHunk(original, acc, h), edited)), joinLines(original), msg);
			assert.strictEqual(applyAll(joinLines(edited), editsBetween(edited, original)), joinLines(original), msg);

			// one at a time, in random order, recomputing in between like the editor does
			let baseline = original, file = edited;
			const expected = [...hunks.map(h => ({ h, keep: r() < 0.5 }))];
			for (let guard = 0; guard < 100; guard += 1) {
				const rest = computeHunks(baseline, file);
				if (!rest.length) break;
				const h = pick(r, rest);
				if (r() < 0.5) baseline = acceptHunk(baseline, file, h);
				else file = rejectHunk(baseline, file, h);
			}
			assert.strictEqual(joinLines(baseline), joinLines(file), msg);

			// a fixed choice per hunk gives the same file whatever the order
			const choose = (order: typeof expected) => {
				let f = edited;
				for (const { h } of order.filter(x => !x.keep).sort((x, y) => y.h.newStart - x.h.newStart)) f = rejectHunk(original, f, h);
				return joinLines(f);
			};
			assert.strictEqual(choose(expected), choose([...expected].reverse()), msg);
		}
	});

	test('random typing around hunks: the user\'s text goes to the baseline, and hunks always describe the difference', () => {
		for (let seed = 1; seed <= 6000; seed += 1) {
			const r = rng(seed * 7);
			const original = randomLines(r, 14);
			let file = joinLines(mutate(r, original));
			let state: BaselineState = { baseline: original, hunks: computeHunks(original, splitLines(file)) };
			for (let i = 0; i < 6; i += 1) {
				const change = randomChange(r, file);
				state = applyUserChange(state, change);
				file = applyChange(file, change);
				const msg = `seed ${seed} step ${i} ${JSON.stringify({ change, state, file })}`;
				// reverting every hunk of the file must give the baseline
				assert.strictEqual(joinLines([...state.hunks].reverse().reduce((acc, h) => rejectHunk(state.baseline, acc, h), splitLines(file))), joinLines(state.baseline), msg);
			}
		}
	});

	const typed = (original: string, edited: string, change: TextChange) => {
		const state = applyUserChange({ baseline: splitLines(original), hunks: computeHunks(splitLines(original), splitLines(edited)) }, change);
		return joinLines(state.baseline);
	};
	test('typing on an unchanged line is not part of the AI edit', () => {
		assert.strictEqual(typed('a\nb\nc\nd', 'a\nB1\nB2\nc\nd', { startLine: 5, startColumn: 2, endLine: 5, endColumn: 2, text: '!' }), 'a\nb\nc\nd!');
	});
	test('Enter right above a hunk stays outside it', () => {
		assert.strictEqual(typed('a\nb\nc', 'a\nB\nc', { startLine: 1, startColumn: 2, endLine: 1, endColumn: 2, text: '\n' }), 'a\n\nb\nc');
	});
	test('deleting the unchanged line above a hunk leaves the hunk alone', () => {
		assert.strictEqual(typed('x\na\nb\nc', 'x\na\nB\nc', { startLine: 2, startColumn: 1, endLine: 3, endColumn: 1, text: '' }), 'x\nb\nc');
	});
	test('typing inside a hunk keeps the original as the baseline', () => {
		assert.strictEqual(typed('a\nb\nc', 'a\nB\nc', { startLine: 2, startColumn: 2, endLine: 2, endColumn: 2, text: 'xyz\n' }), 'a\nb\nc');
	});

	test('a zone follows edits above, around and inside it', () => {
		const zone = { startLine: 5, endLine: 8 };
		const at = (startLine: number, endLine: number, text: string) => realignRange(zone, { startLine, endLine, text });
		assert.deepStrictEqual(at(9, 9, 'x\ny'), zone);
		assert.deepStrictEqual(at(4, 4, 'x\n'), { startLine: 6, endLine: 9 });
		assert.deepStrictEqual(at(1, 3, ''), { startLine: 3, endLine: 6 });
		assert.deepStrictEqual(at(6, 7, 'x\ny\nz'), { startLine: 5, endLine: 9 });
		assert.deepStrictEqual(at(4, 9, 'x\ny'), { startLine: 4, endLine: 5 });
		assert.deepStrictEqual(at(3, 6, 'x'), { startLine: 3, endLine: 5 });
		assert.deepStrictEqual(at(7, 12, 'x'), { startLine: 5, endLine: 7 });
		assert.deepStrictEqual(at(5, 8, ''), { startLine: 5, endLine: 5 });
	});

	test('a pending edit of a few lines widens to the whole file without losing the rest of it', () => {
		const file = splitLines('1\n2\nNEW\nNEW\n5\n6');
		assert.strictEqual(joinLines(wholeFileBaseline(file, [{ startLine: 3, endLine: 4, originalCode: '3\n4\n4b' }, { startLine: 6, endLine: 6, originalCode: 'six' }])), '1\n2\n3\n4\n4b\n5\nsix');
	});

	test('streaming shows the text so far, then the lines the model has not reached', () => {
		const orig = splitLines('a\nb\nc\nd');
		assert.strictEqual(streamedText(orig, ''), 'a\nb\nc\nd');
		assert.strictEqual(streamedText(orig, 'a\n'), 'a\nb\nc\nd');
		assert.strictEqual(streamedText(orig, 'a\nB1\nB2'), 'a\nB1\nB2\nb\nc\nd');
		assert.strictEqual(streamedText(orig, 'a\nb\nc\nd'), 'a\nb\nc\nd');
		assert.strictEqual(streamedText(orig, 'a\nb\nc\nd\ne'), 'a\nb\nc\nd\ne');
		assert.strictEqual(streamedText([''], 'x\ny'), 'x\ny\n');
	});

	test('line breaks are normalized like a model does', () => {
		assert.strictEqual(toLF('a\r\nb\rc\nd'), 'a\nb\nc\nd');
	});

	test('a rewrite of a huge file is bounded in time and still exact', () => {
		const r = rng(5);
		const big = Array.from({ length: 30000 }, () => `line ${Math.floor(r() * 1e9)}`), other = Array.from({ length: 30000 }, () => `line ${Math.floor(r() * 1e9)}`);
		const start = Date.now();
		const hunks = computeHunks(big, other, 100);
		assert.ok(Date.now() - start < 3000);
		assert.strictEqual(joinLines(hunks.reduceRight((acc, h) => rejectHunk(big, acc, h), other)), joinLines(big));
	});
});
