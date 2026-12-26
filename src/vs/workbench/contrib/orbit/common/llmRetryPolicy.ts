/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

export type LLMErrorLike = { message: string; fullError: Error | null };

export const MAX_LLM_ATTEMPTS = 3;
const BASE_DELAY_MS = 2_500;
/** A provider that asks for more than this is not worth waiting for in silence: show the error instead. */
export const MAX_RETRY_AFTER_MS = 60_000;

const NON_RETRYABLE_TEXT = ['sign in', 'invalid api key', 'api key', 'unauthorized', 'permission', 'forbidden', 'not found', 'invalid request', 'bad request', 'context length', 'maximum context', 'context_length', 'quota', 'billing', 'insufficient', 'was empty', 'add a provider', 'no messages detected'];

/** Transient errors (network, 429, 5xx) are worth a retry. Auth, bad request, not found and quota are not. */
function isRetryable(error: LLMErrorLike): boolean {
	const e = error.fullError as { kind?: string; status?: number; statusCode?: number } | null;
	if (e?.kind === 'final') { return false; }
	const status = e?.status ?? e?.statusCode;
	if (typeof status === 'number') {
		return status === 429 || status >= 500 || status < 400;
	}
	const msg = (error.message || '').toLowerCase();
	return !NON_RETRYABLE_TEXT.some(s => msg.includes(s));
}

function retryAfterMs(error: LLMErrorLike): number | undefined {
	const headers = (error.fullError as { headers?: Record<string, string> } | null)?.headers;
	const secs = Number(headers?.['retry-after'] ?? headers?.['Retry-After'] ?? NaN);
	if (Number.isFinite(secs) && secs >= 0) { return secs * 1000; }
	const m = (error.message || '').match(/(?:retry after|try again in)\s+(\d+(?:\.\d+)?)\s*(ms|m(?:in(?:ute)?s?)?|h(?:ours?)?|s(?:ec(?:ond)?s?)?)?\b/i);
	if (!m) { return undefined; }
	const n = Number(m[1]);
	const unit = m[2]?.toLowerCase() ?? 's';
	if (unit === 'ms') { return n; }
	if (unit.startsWith('m')) { return n * 60_000; }
	if (unit.startsWith('h')) { return n * 3_600_000; }
	return n * 1000;
}

/** How long to wait before attempt `failedAttempts + 1`, or null to give up and show the error. */
export function llmRetryDelayMs(error: LLMErrorLike | undefined, failedAttempts: number): number | null {
	if (failedAttempts >= MAX_LLM_ATTEMPTS) { return null; }
	const backoff = BASE_DELAY_MS * Math.pow(2, failedAttempts - 1);
	if (!error) { return backoff; }
	if (!isRetryable(error)) { return null; }
	const asked = retryAfterMs(error);
	if (asked === undefined) { return backoff; }
	return asked > MAX_RETRY_AFTER_MS ? null : asked;
}
