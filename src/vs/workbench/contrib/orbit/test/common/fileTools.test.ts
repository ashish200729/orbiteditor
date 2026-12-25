/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import { Emitter } from '../../../../../base/common/event.js';
import { URI } from '../../../../../base/common/uri.js';
import { runWithFakedTimers } from '../../../../../base/test/common/timeTravelScheduler.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { createAgentIgnoreMatcher } from '../../common/agentIgnore.js';
import { DiagnosticsWaiter } from '../../common/diagnosticsWaiter.js';
import { formatGrepOutput, parseGrepGlobs, selectGrepResults, toRecursiveGlob } from '../../common/grepToolHelpers.js';
import { decodeFileText, FileLineWindow, sliceFileLines } from '../../common/readFileToolHelpers.js';
import { planStrReplace } from '../../common/strReplaceHelpers.js';
import { resolveToolPath } from '../../common/toolPathHelpers.js';
import type { ITextSearchResult } from '../../../../services/search/common/search.js';

const root = (path: string, name: string) => ({ uri: URI.file(path), name });

suite('File tools', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	suite('resolveToolPath', () => {
		test('resolves relative paths in the first folder, or in the folder they name', () => {
			const roots = [root('/work/app', 'app'), root('/work/lib', 'lib')];
			assert.strictEqual(resolveToolPath('src/a b.ts', 'path', roots).path, '/work/app/src/a b.ts');
			assert.strictEqual(resolveToolPath('./src/ü.ts', 'path', roots).path, '/work/app/src/ü.ts');
			assert.strictEqual(resolveToolPath('lib/src/a.ts', 'path', roots).path, '/work/lib/src/a.ts');
			assert.strictEqual(resolveToolPath('app/a.ts', 'path', [roots[0]]).path, '/work/app/app/a.ts');
		});

		test('collapses parent segments so that containment checks see the real target', () => {
			assert.strictEqual(resolveToolPath('/work/app/../../etc/passwd', 'path', []).path, '/etc/passwd');
		});

		test('keeps absolute paths on the remote in a remote window', () => {
			const remote = URI.from({ scheme: 'vscode-remote', authority: 'ssh-remote+box', path: '/home/me/app' });
			const uri = resolveToolPath('/home/me/app/a.ts', 'path', [{ uri: remote, name: 'app' }]);
			assert.strictEqual(uri.toString(), remote.with({ path: '/home/me/app/a.ts' }).toString());
		});

		test('rejects what cannot be resolved', () => {
			assert.throws(() => resolveToolPath('a.ts', 'path', []), /no workspace folder is open/);
			assert.throws(() => resolveToolPath(3, 'path', []), /must be a string/);
			assert.throws(() => resolveToolPath(' ', 'path', []), /must not be empty/);
		});
	});

	suite('Read', () => {
		const bytes = (...values: number[]) => new Uint8Array(values);

		test('decodes BOM, UTF-16 and Latin-1 files, and refuses binary ones', () => {
			assert.strictEqual(decodeFileText(bytes(0xEF, 0xBB, 0xBF, 0x61)), 'a');
			assert.strictEqual(decodeFileText(bytes(0xFF, 0xFE, 0x61, 0x00)), 'a');
			assert.strictEqual(decodeFileText(bytes(0x63, 0x61, 0x66, 0xE9)), 'café');
			assert.strictEqual(decodeFileText(bytes(0x61, 0x00, 0x62)), undefined);
		});

		test('shows CRLF files without carriage returns', () => {
			assert.deepStrictEqual(sliceFileLines('a\r\nb\r\n', 0, 10).contentLines, ['a', 'b', '']);
		});

		test('streaming a large file gives the same slice as reading it whole', () => {
			const text = Array.from({ length: 50 }, (_, i) => `line ${i + 1}`).join('\r\n');
			for (const [offset, limit] of [[0, 5], [10, 3], [-4, 10], [-4, 2], [49, 10]]) {
				const window = new FileLineWindow(offset, limit);
				for (let i = 0; i < text.length; i += 7) { window.push(text.slice(i, i + 7)); }
				assert.deepStrictEqual(window.finish(), sliceFileLines(text, offset, limit), `${offset},${limit}`);
			}
		});
	});

	suite('StrReplace', () => {
		const plan = (content: string, oldString: string, newString: string, replaceAll = false) => planStrReplace(content, oldString, newString, replaceAll, 'f.ts');

		test('treats the replacement as plain text', () => {
			assert.strictEqual(plan('a = 1', '1', '"$&$1$$"').newContent, 'a = "$&$1$$"');
		});

		test('matches across line endings', () => {
			assert.strictEqual(plan('one\r\ntwo\r\n', 'one\ntwo', '1\r\n2').newContent, '1\n2\n');
		});

		test('replace_all changes every occurrence, and is required for more than one', () => {
			assert.deepStrictEqual({ ...plan('x y x', 'x', 'xx', true) }, { oldString: 'x', newString: 'xx', occurrences: 2, newContent: 'xx y xx' });
			assert.throws(() => plan('x\ny\nx', 'x', 'z'), /matches 2 places in f\.ts \(lines 1, 3\).*replace_all/);
		});

		test('accepts text pasted with the line numbers that Read adds', () => {
			assert.strictEqual(plan('a\n\tb\nc', '2|\tb\n3|c', '2|\td\n3|c').newContent, 'a\n\td\nc');
		});

		test('shows the exact text when only whitespace or quotes differ', () => {
			assert.throws(() => plan('f() {\n\treturn "a";\n}', '    return \u201ca\u201d;', 'x'), /line 2, but its whitespace, indentation or quotes differ[\s\S]*\n\treturn "a";\n/);
		});

		test('points at the nearest match when part of the text changed', () => {
			assert.throws(() => plan('const total = sum(items);\nreturn total;', 'const total = sum(items);\nreturn totals;', 'x'), /near line 1, but the rest differs[\s\S]*return total;/);
			assert.throws(() => plan('abc', 'something else entirely', 'x'), /Read it again/);
		});
	});

	suite('Grep', () => {
		// Shapes as the search service returns them: match ranges are 0-based, context lines are 1-based.
		const match = (line: number, text: string): ITextSearchResult => ({ previewText: `${text}\n`, rangeLocations: [{ source: { startLineNumber: line - 1, startColumn: 0, endLineNumber: line - 1, endColumn: 1 }, preview: { startLineNumber: 0, startColumn: 0, endLineNumber: 0, endColumn: 1 } }] });
		const context = (line: number, text: string): ITextSearchResult => ({ lineNumber: line, text });
		const defaults = { outputMode: 'content' as const, headLimit: 100, offset: 0, beforeContext: 0, afterContext: 0 };

		test('reports the line that matched', () => {
			const { results } = selectGrepResults([{ uri: URI.file('/w/a.ts'), results: [match(5, 'divide()')] }], defaults);
			assert.strictEqual(formatGrepOutput(results, 'content', false), '/w/a.ts\n5:divide()');
		});

		test('shows only the context that was asked for', () => {
			const all = [context(3, 'c'), context(4, 'd'), match(5, 'E'), context(6, 'f'), context(20, 'x'), match(21, 'Y')];
			const { results } = selectGrepResults([{ uri: URI.file('/w/a.ts'), results: all }], { ...defaults, beforeContext: 1 });
			assert.strictEqual(formatGrepOutput(results, 'content', false), '/w/a.ts\n4-d\n5:E\n--\n20-x\n21:Y');
		});

		test('pages through matches', () => {
			const files = [{ uri: URI.file('/w/b.ts'), results: [match(1, 'b1')] }, { uri: URI.file('/w/a.ts'), results: [match(1, 'a1'), match(2, 'a2')] }];
			const page = selectGrepResults(files, { ...defaults, offset: 1, headLimit: 1 });
			assert.deepStrictEqual([page.results.length, page.results[0].lines?.[0].text, page.totalMatchCount, page.hasMore], [1, 'a2', 3, true]);
			assert.strictEqual(selectGrepResults(files, { ...defaults, offset: 1 }).hasMore, false);
		});

		test('understands comma separated and negated globs at any depth', () => {
			assert.deepStrictEqual(parseGrepGlobs('*.{ts,tsx}, src/**/*.js,!*.test.ts'), { include: ['*.{ts,tsx}', 'src/**/*.js'], exclude: ['*.test.ts'] });
			assert.deepStrictEqual(['*.ts', 'src/*.ts', '**/a', './b'].map(toRecursiveGlob), ['**/*.ts', '**/src/*.ts', '**/a', '**/b']);
		});
	});

	test('ignore files hide matching paths below their root', () => {
		const hidden = createAgentIgnoreMatcher([{ root: URI.file('/w'), name: '.cursorignore', contents: '# secrets\n*.pem\n/private/\n!public.pem\n' }]);
		assert.strictEqual(hidden(URI.file('/w/keys/a.pem')), '.cursorignore');
		assert.strictEqual(hidden(URI.file('/w/private/notes.txt')), '.cursorignore');
		assert.strictEqual(hidden(URI.file('/w/keys/public.pem')), undefined);
		assert.strictEqual(hidden(URI.file('/w/src/private.ts')), undefined);
		assert.strictEqual(hidden(URI.file('/other/a.pem')), undefined);
		assert.strictEqual(hidden(URI.file('/w')), undefined);
	});

	suite('DiagnosticsWaiter', () => {
		const file = URI.file('/w/a.ts');
		const elapsed = async (waiter: DiagnosticsWaiter) => { const start = Date.now(); await waiter.waitUntilFresh(file); return Date.now() - start; };

		test('ignores diagnostics from before the edit', () => runWithFakedTimers({}, async () => {
			const markers = store.add(new Emitter<readonly URI[]>());
			const waiter = store.add(new DiagnosticsWaiter({ onMarkerChanged: markers.event }));
			markers.fire([file]);
			await new Promise(resolve => setTimeout(resolve, 10));
			waiter.willEdit(file);
			setTimeout(() => markers.fire([file]), 700);
			const waited = await elapsed(waiter);
			assert.ok(waited >= 1_000 && waited < 1_200, `${waited}`);
		}));

		test('does not wait for a file that was not edited, and gives up on silence', () => runWithFakedTimers({}, async () => {
			const markers = store.add(new Emitter<readonly URI[]>());
			const waiter = store.add(new DiagnosticsWaiter({ onMarkerChanged: markers.event }));
			assert.strictEqual(await elapsed(waiter), 0);
			waiter.willEdit(file);
			assert.ok(await elapsed(waiter) <= 2_000);
			assert.strictEqual(waiter.hasChecker(file), false);
		}));

		test('says so when the checker was still starting', () => runWithFakedTimers({}, async () => {
			const markers = store.add(new Emitter<readonly URI[]>());
			const waiter = store.add(new DiagnosticsWaiter({ onMarkerChanged: markers.event }));
			waiter.willStartChecker(file);
			waiter.willEdit(file);
			assert.strictEqual(await waiter.waitUntilFresh(file), false);
			waiter.willEdit(file);
			assert.strictEqual(await waiter.waitUntilFresh(file), true);
		}));
	});
});
