/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import { displayInfoOfProviderName, localProviderNames, ProviderName } from '../../common/orbitSettingsTypes.js'

/** An error answer from a provider. `status`, `headers` and `kind` survive the trip to the renderer, which uses them to decide on a retry. A `final` error has a complete message and is not worth retrying. */
export class LLMRequestError extends Error {
	constructor(message: string, readonly status?: number, readonly headers: { 'retry-after'?: string } = {}, readonly kind?: 'final' | 'empty') {
		super(message)
		this.name = 'LLMRequestError'
	}
}

const messageInBody = (body: any): string | undefined => {
	if (Array.isArray(body)) return messageInBody(body[0])
	if (typeof body === 'string') return body
	const found = body?.error?.message ?? (typeof body?.error === 'string' ? body.error : undefined) ?? body?.detail ?? body?.message
	return found === undefined ? undefined : typeof found === 'string' ? found : JSON.stringify(found)
}

export const errorOfResponse = async (response: Response): Promise<LLMRequestError> => {
	const text = await response.text().catch(() => '')
	let message: string | undefined
	try { message = messageInBody(JSON.parse(text)) } catch { /* not JSON */ }
	if (!message) message = /<html|<!doctype/i.test(text) ? response.statusText : text || response.statusText
	const retryAfter = response.headers.get('retry-after')
	return new LLMRequestError((message || 'No details were given.').slice(0, 2_000), response.status, retryAfter ? { 'retry-after': retryAfter } : {})
}

/** Brings the errors of every SDK, of fetch, and our own into one shape. */
export const normalizeError = (error: unknown): LLMRequestError => {
	if (error instanceof LLMRequestError) return error
	const e = error as { message?: string, status?: number, headers?: any, error?: unknown, cause?: { code?: string, message?: string }, code?: string }
	const retryAfter = typeof e?.headers?.get === 'function' ? e.headers.get('retry-after') : e?.headers?.['retry-after']
	const causeCode = e?.cause?.code ?? e?.code
	const message = messageInBody(e?.error) ?? e?.message ?? String(error)
	return new LLMRequestError(
		causeCode && !message.includes(causeCode) ? `${message} (${causeCode})` : message,
		typeof e?.status === 'number' ? e.status : undefined,
		retryAfter ? { 'retry-after': String(retryAfter) } : {},
	)
}

/** How long the server asked us to wait, in ms. The header is a number of seconds or a date. */
export const retryAfterMs = (error: LLMRequestError, now = Date.now()): number | undefined => {
	const raw = error.headers['retry-after']
	if (!raw) return undefined
	const seconds = Number(raw)
	const ms = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(raw) - now
	return Number.isFinite(ms) ? Math.max(0, ms) : undefined
}

const isNetworkError = (e: LLMRequestError) => e.status === undefined && !e.kind
	&& /fetch failed|network|connection error|terminated|socket|ECONN|ENOTFOUND|ETIMEDOUT|EAI_AGAIN|EPIPE|UND_ERR/i.test(e.message)
const isConnectionRefused = (e: LLMRequestError) => /ECONNREFUSED|ENOTFOUND/.test(e.message)

export const isRetryable = (e: LLMRequestError): boolean => {
	if (e.kind === 'empty') return true
	if (e.status === 429) return !/quota|billing|credit|insufficient/i.test(e.message)
	if (e.status !== undefined) return e.status === 408 || e.status === 409 || e.status >= 500
	return isNetworkError(e) && !isConnectionRefused(e)
}

export const isContextOverflow = (message: string) =>
	/context.{0,3}(length|window|size)|maximum context|too many tokens|prompt is too long|input is too long|input token count|reduce the length|n_ctx|tokens to keep/i.test(message)

/** What the user reads: what happened, in which provider, and what to do about it. The provider's own words come last. */
export const describeError = (error: LLMRequestError, providerName: ProviderName, modelName: string, endpoint?: string): string => {
	const { title } = displayInfoOfProviderName(providerName)
	const { status, message } = error
	const isLocal = (localProviderNames as string[]).includes(providerName)
	const say = (text: string) => `${status ? text.replace(/[.:](?=\s|$)/, end => ` (${status})${end}`) : text}${message && !text.includes(message) ? `\n${title} said: ${message}` : ''}`

	if (error.kind) return message
	if (isContextOverflow(message)) return say(isLocal
		? `This conversation does not fit in the context length that ${modelName} was loaded with. Load the model in ${title} with a larger context length, or start a new chat.`
		: `This conversation is longer than the context length of ${modelName}. Start a new chat, or pick a model with a larger context.`)
	if (status === 401) return `Invalid ${title} API key. Check it in Orbit's Settings under Providers. (401)`
	if (status === 402 || /insufficient.{0,20}(quota|balance|credit)|exceeded your current quota|billing/i.test(message)) return say(`${title} refused the request because of billing: check the credits and limits of your account.`)
	if (status === 403) return say(`${title} denied access to ${modelName}. Your key or plan may not include this model.`)
	if (status === 404) return say(`${title} did not find the model "${modelName}". Check its name in Orbit's Settings, or pick another model.`)
	if (status === 413) return say(`The request is too large for ${title}. Remove attachments or start a new chat.`)
	if (status === 429) {
		const wait = retryAfterMs(error)
		return say(`${title} rate limit reached.${wait ? ` Retry after ${Math.ceil(wait / 1000)}s.` : ' Wait a moment, then try again.'}`)
	}
	if (status !== undefined && status >= 500) return say(`${title} is having problems or is overloaded. Try again in a moment.`)
	if (isNetworkError(error)) return isLocal || endpoint
		? `Could not reach ${title}${endpoint ? ` at ${endpoint}` : ''}. Check that the server is running and that the address in Orbit's Settings is right.\n${message}`
		: `Could not reach ${title}. Check your internet connection.\n${message}`
	return status ? say(`${title} rejected the request.`) : message
}
