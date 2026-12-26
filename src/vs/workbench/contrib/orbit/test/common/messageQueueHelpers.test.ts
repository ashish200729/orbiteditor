/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import { URI } from '../../../../../base/common/uri.js';
import { moveQueuedMessage, QueuedUserMessage, queuedUserMessagesEqual } from '../../common/messageQueueHelpers.js';

suite('messageQueueHelpers', () => {
	const fileMessage = (path: string): QueuedUserMessage => ({
		id: path,
		userMessage: 'Review this',
		_chatSelections: [{
			type: 'File',
			uri: URI.file(path),
			language: 'typescript',
			state: { wasAddedAsCurrentFile: false },
		}],
	});

	test('treats equivalent messages and attachments as duplicates', () => {
		assert.strictEqual(queuedUserMessagesEqual(fileMessage('/workspace/a.ts'), fileMessage('/workspace/a.ts')), true);
	});

	test('does not discard a message with a different same-count attachment', () => {
		assert.strictEqual(queuedUserMessagesEqual(fileMessage('/workspace/a.ts'), fileMessage('/workspace/b.ts')), false);
	});

	test('compares image content rather than only image count', () => {
		const left: QueuedUserMessage = { id: 'm1', userMessage: 'Review', _images: ['data:image/png;base64,aaa'] };
		const right: QueuedUserMessage = { id: 'm2', userMessage: 'Review', _images: ['data:image/png;base64,bbb'] };
		assert.strictEqual(queuedUserMessagesEqual(left, right), false);
	});

	test('includes immutable quote attachments in duplicate detection', () => {
		const left: QueuedUserMessage = { id: 'm3', userMessage: '', _textQuotes: [{ id: 'first', text: 'quoted', sourceKind: 'assistant' }] };
		const sameText: QueuedUserMessage = { id: 'm4', userMessage: '', _textQuotes: [{ id: 'second', text: 'quoted', sourceKind: 'assistant' }] };
		const differentSource: QueuedUserMessage = { id: 'm5', userMessage: '', _textQuotes: [{ id: 'third', text: 'quoted', sourceKind: 'tool' }] };
		assert.strictEqual(queuedUserMessagesEqual(left, sameText), true);
		assert.strictEqual(queuedUserMessagesEqual(left, differentSource), false);
	});

	test('moves a message without touching the others, and stays inside the list', () => {
		const queue = ['a', 'b', 'c'].map((id): QueuedUserMessage => ({ id, userMessage: id }));
		const ids = (q: readonly QueuedUserMessage[]) => q.map(m => m.id).join('');
		assert.strictEqual(ids(moveQueuedMessage(queue, 'c', 0)), 'cab');
		assert.strictEqual(ids(moveQueuedMessage(queue, 'a', 99)), 'bca');
		assert.strictEqual(moveQueuedMessage(queue, 'a', -1), queue);
		assert.strictEqual(moveQueuedMessage(queue, 'gone', 1), queue);
	});
});
