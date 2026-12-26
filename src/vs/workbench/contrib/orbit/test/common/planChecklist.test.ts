/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import { addChecklistItem, ChecklistItem, ChecklistStatus, mergeChecklist, readChecklist, reuseChecklistIds, toggleChecklistItem } from '../../common/planChecklist.js';
import { mergePlan } from '../../common/planMerge.js';

const plan = (checklist: string, overview = 'Overview.') => `---
title: T
updated: 2025-01-01T00:00:00.000Z
status: planning
---

# T

## Overview

${overview}

## Implementation Checklist

${checklist}

## Testing Strategy

TBD.
`;

const item = (id: string, status: ChecklistStatus = 'pending', content = id.toUpperCase()): ChecklistItem => ({ id, content, status });
const line = (n: number, marker: string, id: string) => `${n}. [${marker}] ${id.toUpperCase()} <!-- id:${id} -->`;
const states = (text: string) => readChecklist(text).map(i => `${i.id}:${i.status}`);
const checklistOf = (text: string) => /## Implementation Checklist\n\n([\s\S]*?)\n\n## Testing/.exec(text)?.[1];
/** The timestamp changes with every edit. */
const stable = (text: string) => text.replace(/^updated: .*$/m, 'updated: X');

suite('PlanChecklist', () => {
	test('reads numbered and checkbox items, with and without ids', () => {
		assert.deepStrictEqual(states(plan(`${line(1, '\u2713', 'a')}\n${line(2, 'IN_PROGRESS', 'b')}`)), ['a:completed', 'b:in_progress']);
		const boxes = readChecklist(plan('- [x] First\n- [ ] Second <!-- id:two -->\n* [-] Third'));
		assert.deepStrictEqual(boxes.map(i => [i.content, i.status]), [['First', 'completed'], ['Second', 'pending'], ['Third', 'cancelled']]);
		assert.strictEqual(boxes[1].id, 'two');
		assert.strictEqual(new Set(boxes.map(i => i.id)).size, 3);
	});

	test('checking one item leaves other items, headings and notes as they are', () => {
		const text = plan('### Phase 1\n\n- [x] First\n- [ ] Second\n\nA note.\n\n### Phase 2\n\n- [ ] Third');
		const second = readChecklist(text)[1].id;
		const checked = toggleChecklistItem(text, second);
		assert.strictEqual(stable(checked), stable(text.replace('- [ ] Second', '- [x] Second')));
		assert.strictEqual(stable(toggleChecklistItem(checked, second)), stable(text));
	});

	test('adding an item keeps the hand-written ones', () => {
		const added = addChecklistItem(plan('- [x] First\n- [ ] Second'), 'Third\nline', 'c');
		assert.strictEqual(checklistOf(added), '- [x] First\n- [ ] Second\n- [ ] Third line <!-- id:c -->');
	});

	test('adding an item to a plan without a checklist creates one', () => {
		assert.deepStrictEqual(states(addChecklistItem('---\ntitle: T\n---\n\n# T\n', 'First', 'a')), ['a:pending']);
	});

	suite('merging the agent\'s list', () => {
		const base = [item('a'), item('b')];

		test('applies its progress', () => {
			const text = plan(`${line(1, 'PENDING', 'a')}\n${line(2, 'PENDING', 'b')}`);
			assert.deepStrictEqual(states(mergeChecklist(text, base, [item('a', 'completed'), item('b', 'in_progress')])), ['a:completed', 'b:in_progress']);
		});

		test('keeps a step the user added and one the user checked off meanwhile', () => {
			const text = plan(`${line(1, 'PENDING', 'a')}\n${line(2, '\u2713', 'b')}\n${line(3, 'PENDING', 'mine')}`);
			assert.deepStrictEqual(states(mergeChecklist(text, base, [item('a', 'completed'), item('b')])), ['a:completed', 'b:completed', 'mine:pending']);
		});

		test('does not bring back a step the user deleted, unless the agent worked on it', () => {
			const text = plan(line(1, 'PENDING', 'a'));
			assert.deepStrictEqual(states(mergeChecklist(text, base, [item('a', 'completed'), item('b')])), ['a:completed']);
			assert.deepStrictEqual(states(mergeChecklist(text, base, [item('a'), item('b', 'completed')])), ['a:pending', 'b:completed']);
		});

		test('drops a step the agent dropped, and places a new one where the agent put it', () => {
			const text = plan(`${line(1, 'PENDING', 'a')}\n${line(2, 'PENDING', 'b')}`);
			assert.deepStrictEqual(states(mergeChecklist(text, base, [item('a'), item('new'), item('b')])), ['a:pending', 'new:pending', 'b:pending']);
			assert.deepStrictEqual(states(mergeChecklist(text, base, [item('b')])), ['b:pending']);
		});

		test('returns the very same text when nothing changed', () => {
			const text = plan(`${line(1, 'PENDING', 'a')}\n${line(2, 'PENDING', 'b')}`);
			assert.strictEqual(mergeChecklist(text, base, base), text);
		});

		test('recognizes a step by its text when the model made up a new id', () => {
			assert.deepStrictEqual(reuseChecklistIds([item('a', 'pending', 'Add tests')], [item('1', 'completed', ' add  Tests'), item('2')]).map(i => i.id), ['a', '2']);
		});
	});
});

suite('PlanMerge', () => {
	const base = plan(`${line(1, 'PENDING', 'a')}\n${line(2, 'PENDING', 'b')}`);

	test('keeps the user\'s text and the agent\'s progress', () => {
		const mine = base.replace('Overview.', 'My overview.');
		const theirs = base.replace('status: planning', 'status: in-progress').replace(line(1, 'PENDING', 'a'), line(1, '\u2713', 'a'));
		const { content, conflicts } = mergePlan(base, mine, theirs);
		assert.deepStrictEqual(conflicts, []);
		assert.strictEqual(content, theirs.replace('Overview.', 'My overview.'));
	});

	test('merges the checklist when both sides changed it', () => {
		const mine = base.replace(line(2, 'PENDING', 'b'), line(2, '\u2713', 'b'));
		const theirs = base.replace(line(1, 'PENDING', 'a'), line(1, 'IN_PROGRESS', 'a'));
		const { content, conflicts } = mergePlan(base, mine, theirs);
		assert.deepStrictEqual([states(content), conflicts], [['a:in_progress', 'b:completed'], []]);
	});

	test('keeps the user\'s version of a section both rewrote, and says so', () => {
		const { content, conflicts } = mergePlan(base, base.replace('TBD.', 'Mine.'), base.replace('TBD.', 'Theirs.'));
		assert.ok(content.includes('Mine.') && !content.includes('Theirs.'));
		assert.deepStrictEqual(conflicts, ['Testing Strategy']);
	});

	test('adds sections from both sides and honors a removal', () => {
		const mine = base.replace('## Testing Strategy\n\nTBD.\n', '');
		const { content } = mergePlan(base, mine, `${base}\n## Risks\n\nNone.\n`);
		assert.ok(content.includes('## Risks') && !content.includes('## Testing Strategy'));
	});

	test('does not mistake a heading inside a code block for a section', () => {
		const withCode = base.replace('TBD.', '```md\n## Not a section\n```');
		const { content } = mergePlan(withCode, withCode.replace('Overview.', 'Mine.'), withCode.replace('# T\n', '# T2\n'));
		assert.strictEqual(content, withCode.replace('Overview.', 'Mine.').replace('# T\n', '# T2\n'));
	});

	test('takes the only side that changed as it is', () => {
		assert.strictEqual(mergePlan(base, base, 'anything').content, 'anything');
		assert.strictEqual(mergePlan(base, 'anything', base).content, 'anything');
	});
});
