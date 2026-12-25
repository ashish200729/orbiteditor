/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import { ChatMessage } from '../../../../../common/chatThreadServiceTypes.js';
import { isExplorationToolMessage } from './explorationTools.js';

export type ToolChatMessage = ChatMessage & { role: 'tool' };

export type TranscriptItem =
	| { type: 'message'; index: number; message: ChatMessage }
	| { type: 'explored'; index: number; tools: { index: number; message: ToolChatMessage }[] };

export type TranscriptTurn = {
	/** Index of the user message, or undefined for messages before the first one. */
	userIndex: number | undefined;
	items: TranscriptItem[];
	/** Index of the last item that shows an answer; the response actions sit under it. */
	answerIndex: number | undefined;
};

const EMPTY_ANSWER = '(empty message)';

export const hasVisibleAnswer = (message: ChatMessage): boolean => {
	if (message.role !== 'assistant') {
		return false;
	}
	const text = message.displayContent?.trim();
	return !!text && text !== EMPTY_ANSWER;
};

/** An assistant step that only called tools. It draws nothing, so it must not split a group. */
const isInvisible = (message: ChatMessage): boolean => message.role === 'checkpoint'
	|| (message.role === 'assistant' && !hasVisibleAnswer(message) && !message.reasoning?.trim());

/**
 * Splits a thread into turns (a user message and everything until the next one), and folds runs of
 * reads and searches into one item, across steps when nothing was written in between.
 */
export const groupTranscript = (messages: readonly ChatMessage[]): TranscriptTurn[] => {
	const turns: TranscriptTurn[] = [];
	let turn: TranscriptTurn | undefined;

	messages.forEach((message, index) => {
		if (isInvisible(message)) {
			return;
		}
		if (message.role === 'user' || !turn) {
			turn = { userIndex: message.role === 'user' ? index : undefined, items: [], answerIndex: undefined };
			turns.push(turn);
		}
		if (message.role === 'tool' && isExplorationToolMessage(message)) {
			const last = turn.items.at(-1);
			if (last?.type === 'explored') {
				last.tools.push({ index, message });
			} else {
				turn.items.push({ type: 'explored', index, tools: [{ index, message }] });
			}
			return;
		}
		if (hasVisibleAnswer(message)) {
			turn.answerIndex = index;
		}
		turn.items.push({ type: 'message', index, message });
	});

	return turns;
};

/** The assistant's text of the turn that contains `index`, as markdown. */
export const responseToMarkdown = (messages: readonly ChatMessage[], index: number): string => {
	let start = index;
	while (start > 0 && messages[start].role !== 'user') {
		start--;
	}
	return messages.slice(start, index + 1)
		.flatMap(message => message.role === 'assistant' && hasVisibleAnswer(message) ? [message.displayContent.trim()] : [])
		.join('\n\n');
};

export const chatToMarkdown = (messages: readonly ChatMessage[]): string => {
	const parts: string[] = [];
	let lastRole: ChatMessage['role'] | undefined;
	for (const message of messages) {
		if (message.role === 'user') {
			parts.push(`**You**\n\n${(message.displayContent || message.content || '').trim()}`);
			lastRole = 'user';
		} else if (message.role === 'assistant' && hasVisibleAnswer(message)) {
			parts.push(lastRole === 'assistant' ? message.displayContent.trim() : `**Orbit**\n\n${message.displayContent.trim()}`);
			lastRole = 'assistant';
		}
	}
	return parts.join('\n\n') + '\n';
};
