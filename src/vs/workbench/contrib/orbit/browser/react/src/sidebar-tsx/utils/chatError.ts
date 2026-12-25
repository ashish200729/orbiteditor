/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import { errorDetails } from '../../../../../common/sendLLMMessageTypes.js';

export type ChatErrorDescription = {
	title: string;
	/** What to do about it, or what the provider said. */
	explanation: string;
	/** The raw error, when it says more than the explanation. */
	details: string | null;
	/** The cause is a key, a sign-in or an address that is set in Orbit Settings. */
	isSettingsProblem: boolean;
};

const statusOf = (message: string, fullError: unknown): number | undefined => {
	const error = fullError as { status?: unknown; statusCode?: unknown } | null;
	const status = Number(error?.status ?? error?.statusCode);
	if (status) {
		return status;
	}
	const match = /^(?:Error:\s*)?(\d{3})\b/.exec(message);
	return match ? Number(match[1]) : undefined;
};

/** Drops "Error: 400 " and unwraps a JSON body, which leaves the provider's own sentence. */
const providerSentence = (message: string, fullError: unknown): string => {
	const nested = (fullError as { error?: { message?: unknown } } | null)?.error?.message;
	const text = typeof nested === 'string' && nested ? nested : message;
	const json = /\{[\s\S]*\}\s*$/.exec(text);
	if (json) {
		try {
			const body = JSON.parse(json[0]);
			const inner = body?.error?.message ?? body?.message;
			if (typeof inner === 'string' && inner) {
				return inner;
			}
		} catch { /* not JSON after all */ }
	}
	return text.replace(/^(?:[A-Za-z]*Error:\s*)+/, '').replace(/^\d{3}\s+/, '').trim();
};

const KEY_PROBLEM_RE = /\bapi[ -]?key\b|unauthori[sz]ed|authenticat|not configured|credential|sign in|log in/i;
const CONNECTION_RE = /failed to fetch|fetch failed|ECONNREFUSED|ENOTFOUND|ECONNRESET|ETIMEDOUT|network|connection error|socket/i;
const CONTEXT_RE = /context (length|window)|too many tokens|maximum context|prompt is too long/i;

export const describeChatError = (message: string, fullError: Error | null): ChatErrorDescription => {
	const status = statusOf(message, fullError);
	const sentence = providerSentence(message, fullError);
	const said = /[.!?]$/.test(sentence) ? sentence : `${sentence}.`;
	const describe = (title: string, explanation: string, isSettingsProblem = false): ChatErrorDescription => {
		const raw = errorDetails(fullError) ?? (message.trim() !== explanation ? message : null);
		return { title, explanation, details: raw, isSettingsProblem };
	};

	if (status === 401 || status === 403 || (status === undefined && KEY_PROBLEM_RE.test(message))) {
		return describe('The provider did not accept your key', `${said} Check the key for this provider in Orbit Settings.`, true);
	}
	if (status === 429) {
		return describe('Rate limit reached', `The provider is limiting requests. Wait a moment and try again, or pick another model. It said: ${said}`);
	}
	if (status === 402) {
		return describe('Out of credit', said, true);
	}
	if (CONTEXT_RE.test(message)) {
		return describe('This chat is too long for the model', `${said} Start a new chat, or pick a model with a larger context window.`);
	}
	if (status === 404) {
		return describe('Model not found', `${said} Check the model name and the provider address in Orbit Settings.`, true);
	}
	if (status !== undefined && status >= 500) {
		return describe('The provider had a problem', `${said} This is usually short. Try again in a moment.`);
	}
	if (CONNECTION_RE.test(message)) {
		return describe('No connection to the provider', said);
	}
	return describe(status ? 'The provider rejected the request' : 'The request failed', said);
};
