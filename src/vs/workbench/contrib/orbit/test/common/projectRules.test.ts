/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import { ancestorFolders, formatRules, parseRuleFile, plainRule, ProjectRule, ruleMatchesPath, selectRules } from '../../common/projectRules.js';

const at = (path: string, scope = '', source: 'user' | 'project' = 'project') => ({ path, filePath: `/repo/${path}`, scope, source });
const rule = (content: string, path = '.cursor/rules/r.mdc', scope = '', source: 'user' | 'project' = 'project'): ProjectRule => {
	const parsed = parseRuleFile(content, at(path, scope, source));
	assert.ok(parsed);
	return parsed;
};

suite('ProjectRules', () => {
	suite('parsing', () => {
		test('reads the frontmatter Cursor writes, with unquoted globs', () => {
			const r = rule('---\ndescription: TypeScript style\nglobs: *.ts,*.tsx\nalwaysApply: false\n---\n\nUse tabs.');
			assert.deepStrictEqual([r.activation, r.description, r.globs, r.body], ['glob', 'TypeScript style', ['*.ts', '*.tsx'], 'Use tabs.']);
		});

		test('reads quoted, bracketed, listed and braced globs', () => {
			assert.deepStrictEqual(rule('---\nglobs: ["src/**/*.ts", \'a.js\']\n---\nx').globs, ['src/**/*.ts', 'a.js']);
			assert.deepStrictEqual(rule('---\nglobs:\n  - "src/**"\n  - docs/*.md\nalwaysApply: false\n---\nx').globs, ['src/**', 'docs/*.md']);
			assert.deepStrictEqual(rule('---\nglobs: *.{ts,tsx}, b.js\n---\nx').globs, ['*.{ts,tsx}', 'b.js']);
		});

		test('chooses when a rule applies', () => {
			assert.strictEqual(rule('---\nalwaysApply: true\nglobs: *.ts\n---\nx').activation, 'always');
			assert.strictEqual(rule('---\ndescription: Migrations\n---\nx').activation, 'agent');
			assert.strictEqual(rule('---\ndescription:\nglobs:\nalwaysApply: false\n---\nx').activation, 'manual');
			assert.strictEqual(rule('Plain markdown').activation, 'always');
		});

		test('handles CRLF and a byte order mark', () => {
			const r = rule('\uFEFF---\r\nalwaysApply: true\r\n---\r\nLine one\r\nLine two\r\n');
			assert.deepStrictEqual([r.activation, r.body], ['always', 'Line one\nLine two']);
			assert.strictEqual(plainRule('\uFEFFa\r\nb', at('AGENTS.md'))?.body, 'a\nb');
		});

		test('keeps settings and body when the closing fence is missing', () => {
			const r = rule('---\nglobs: *.py\nalwaysApply: false\nUse type hints.\n\nMore.');
			assert.deepStrictEqual([r.activation, r.globs, r.body], ['glob', ['*.py'], 'Use type hints.\n\nMore.']);
		});

		test('treats unknown keys and junk in the frontmatter as absent', () => {
			const r = rule('---\n: : :\ntitle: Hi\n{{{\nalwaysApply: true # yes\n---\nBody');
			assert.deepStrictEqual([r.activation, r.body], ['always', 'Body']);
		});

		test('ignores a file without instructions', () => {
			assert.strictEqual(parseRuleFile('---\nalwaysApply: true\n---\n\n', at('a.mdc')), undefined);
			assert.strictEqual(parseRuleFile('', at('a.mdc')), undefined);
		});
	});

	suite('glob matching', () => {
		const matches = (globs: string, path: string, scope = '') => ruleMatchesPath(rule(`---\nglobs: ${globs}\n---\nx`, 'r.mdc', scope), path);

		test('a pattern without a slash matches at any depth', () => {
			assert.ok(matches('*.ts', 'a.ts'));
			assert.ok(matches('*.ts', 'src/deep/a.ts'));
			assert.ok(!matches('*.ts', 'src/a.tsx'));
			assert.ok(matches('Dockerfile', 'infra/Dockerfile'));
		});

		test('a pattern with a slash is anchored at the root', () => {
			assert.ok(matches('src/**/*.ts', 'src/a.ts'));
			assert.ok(matches('./src/**', 'src/x/y.md'));
			assert.ok(!matches('src/*.ts', 'src/x/a.ts'));
			assert.ok(!matches('src/**', 'lib/src.ts'));
			assert.ok(matches('src/', 'src/x/a.ts'));
		});

		test('supports braces and exclusions', () => {
			assert.ok(matches('**/*.{ts,tsx}', 'ui/a.tsx'));
			assert.ok(!matches('**/*.ts, !**/*.test.ts', 'src/a.test.ts'));
			assert.ok(matches('**/*.ts, !**/*.test.ts', 'src/a.ts'));
		});

		test('a rule in a nested folder matches relative to it and never outside it', () => {
			assert.ok(matches('src/*.ts', 'packages/api/src/a.ts', 'packages/api'));
			assert.ok(matches('packages/api/src/*.ts', 'packages/api/src/a.ts', 'packages/api'));
			assert.ok(!matches('*.ts', 'packages/web/a.ts', 'packages/api'));
			assert.ok(!matches('*.ts', 'packages/api-v2/a.ts', 'packages/api'));
		});
	});

	suite('selection and precedence', () => {
		const user = rule('User', '~/.orbit/rules/u.md', '', 'user');
		const root = plainRule('Root', at('AGENTS.md'))!;
		const nested = plainRule('Api', at('packages/api/AGENTS.md', 'packages/api'))!;
		const deep = plainRule('Db', at('packages/api/db/CLAUDE.md', 'packages/api/db'))!;
		const ts = rule('---\nglobs: *.ts\ndescription: TS\n---\nTs rule', '.cursor/rules/ts.mdc');

		test('orders user, root, then nested by depth, whatever the input order', () => {
			const { active } = selectRules([deep, nested, ts, user, root], ['packages/api/db/x.ts']);
			assert.deepStrictEqual(active.map(r => r.body), ['User', 'Ts rule', 'Root', 'Api', 'Db']);
		});

		test('leaves out nested files and unmatched globs until a file brings them in', () => {
			const { active, requestable } = selectRules([user, root, nested, ts], ['docs/readme.md']);
			assert.deepStrictEqual(active.map(r => r.body), ['User', 'Root']);
			assert.deepStrictEqual(requestable, [ts]);
		});

		test('counts identical files in one folder once', () => {
			const copy = plainRule('Root', at('CLAUDE.md'))!;
			assert.deepStrictEqual(selectRules([root, copy], []).active, [root]);
		});

		test('lists rules the agent can ask for by description, and never manual ones', () => {
			const ask = rule('---\ndescription: Use for migrations\n---\nSecret body', '.cursor/rules/db.mdc');
			const manual = rule('---\nalwaysApply: false\n---\nManual body', '.cursor/rules/m.mdc');
			const text = formatRules(selectRules([ask, manual], ['a.ts']));
			assert.ok(text.includes('/repo/.cursor/rules/db.mdc: Use for migrations'));
			assert.ok(!text.includes('Secret body') && !text.includes('Manual body') && !text.includes('m.mdc'));
		});

		test('returns nothing when there are no rules', () => {
			assert.strictEqual(formatRules(selectRules([], ['a.ts'])), '');
		});
	});

	suite('size limit', () => {
		test('keeps the most specific rules whole, cuts the next and names the rest', () => {
			const rules = ['a', 'b', 'c'].map(n => plainRule(n.repeat(100), at(`${n}.md`))!);
			const text = formatRules({ active: rules, requestable: [] }, 150);
			assert.ok(text.includes('c'.repeat(100)));
			assert.ok(text.includes('b'.repeat(50)) && !text.includes('b'.repeat(51)));
			assert.ok(text.includes('[Cut: read /repo/b.md for the rest.]'));
			assert.ok(!text.includes('aaaa') && text.includes('did not fit. Read them if they are relevant: /repo/a.md'));
			assert.ok(text.indexOf('# b.md') < text.indexOf('# c.md'));
		});
	});

	test('lists the folders above each path once', () => {
		assert.deepStrictEqual(ancestorFolders(['a/b/c.ts', 'a/d.ts', 'e.ts']), ['a', 'a/b']);
	});
});
