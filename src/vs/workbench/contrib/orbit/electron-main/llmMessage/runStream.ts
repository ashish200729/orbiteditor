/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import { OnError, OnFinalMessage, OnText } from '../../common/sendLLMMessageTypes.js'
import { localProviderNames, ProviderName } from '../../common/orbitSettingsTypes.js'
import { describeError, isRetryable, LLMRequestError, normalizeError, retryAfterMs } from './llmErrors.js'

export type StreamContext = {
	/** Aborts when the user stops the request or the stream stalls. Pass it to fetch. */
	signal: AbortSignal;
	/** Call for every chunk received, so that a quiet connection can be told from a slow one. */
	touch(): void;
	/** Show the answer so far. `build` runs at most every EMIT_INTERVAL_MS: parsing a long tool call on every token is quadratic. */
	emit(build: () => Parameters<OnText>[0]): void;
}

const EMIT_INTERVAL_MS = 33
const MAX_RETRIES = 2
const MAX_RETRY_WAIT_MS = 20_000

export type StreamTimeouts = { firstChunkMs: number, idleMs: number }

/** Reasoning models can be silent for minutes. A local server first has to read the whole prompt. */
export const timeoutsFor = (providerName: ProviderName, isReasoning: boolean): StreamTimeouts => {
	const isLocal = (localProviderNames as string[]).includes(providerName)
	return {
		firstChunkMs: isLocal || isReasoning ? 290_000 : 120_000, // Node's fetch gives up on response headers after 300s
		idleMs: isReasoning ? 290_000 : 90_000,
	}
}

const sleep = (ms: number, signal: AbortSignal) => new Promise<void>(resolve => {
	const done = () => { clearTimeout(timer); signal.removeEventListener('abort', done); resolve() }
	const timer = setTimeout(done, ms)
	signal.addEventListener('abort', done)
})

/**
 * Runs one streamed request, whatever the provider. `run` opens the stream, reads it, and returns the final message.
 * This function owns everything around it: aborting really cancels the request, a stall ends in an error, a failure
 * before the first token is retried with backoff, and exactly one of onFinalMessage and onError is called.
 */
export const runStream = async ({ providerName, modelName, endpoint, onText, onFinalMessage, onError, _setAborter, timeouts, run, retryBaseMs = 1_000 }: {
	providerName: ProviderName,
	modelName: string,
	endpoint?: string,
	onText: OnText,
	onFinalMessage: OnFinalMessage,
	onError: OnError,
	_setAborter: (aborter: () => void) => void,
	timeouts: StreamTimeouts,
	run: (ctx: StreamContext) => Promise<Parameters<OnFinalMessage>[0]>,
	retryBaseMs?: number,
}): Promise<void> => {
	const user = new AbortController()
	_setAborter(() => user.abort())

	for (let attempt = 0; ; attempt += 1) {
		if (user.signal.aborted) return
		const request = new AbortController()
		const onUserAbort = () => request.abort()
		user.signal.addEventListener('abort', onUserAbort)

		let hasOutput = false
		let stalled: LLMRequestError | undefined
		let watchdog: ReturnType<typeof setTimeout> | undefined
		const watch = (ms: number, what: string) => {
			clearTimeout(watchdog)
			watchdog = setTimeout(() => {
				stalled = new LLMRequestError(`Stream timed out: ${modelName} ${what} for ${Math.round(ms / 1000)} seconds. Try again.`, undefined, {}, 'final')
				request.abort()
			}, ms)
		}

		let pending: (() => Parameters<OnText>[0]) | undefined
		let emitTimer: ReturnType<typeof setTimeout> | undefined
		let lastEmit = 0
		const flush = () => {
			clearTimeout(emitTimer)
			emitTimer = undefined
			if (!pending || request.signal.aborted) return
			const build = pending
			pending = undefined
			lastEmit = Date.now()
			onText(build())
		}

		const ctx: StreamContext = {
			signal: request.signal,
			touch: () => watch(timeouts.idleMs, 'sent no data'),
			emit: build => {
				hasOutput = true
				pending = build
				const wait = lastEmit + EMIT_INTERVAL_MS - Date.now()
				if (wait <= 0) flush()
				else emitTimer ??= setTimeout(flush, wait)
			},
		}

		let finalMessage: Parameters<OnFinalMessage>[0] | undefined
		let failure: LLMRequestError | undefined
		try {
			watch(timeouts.firstChunkMs, 'did not start answering')
			// some streams never settle after an abort, so do not wait for them
			const aborted = new Promise<never>((_, reject) => request.signal.addEventListener('abort', () => reject(new Error('aborted'))))
			finalMessage = await Promise.race([run(ctx), aborted])
			flush()
		}
		catch (e) { failure = stalled ?? normalizeError(e) }
		finally {
			clearTimeout(watchdog)
			clearTimeout(emitTimer)
			user.signal.removeEventListener('abort', onUserAbort)
			if (!finalMessage) request.abort() // release the connection
		}

		if (user.signal.aborted) return
		if (finalMessage) { onFinalMessage(finalMessage); return }

		const error = failure!
		const wait = retryAfterMs(error) ?? retryBaseMs * 2 ** attempt * (0.75 + Math.random() / 2)
		if (!hasOutput && attempt < MAX_RETRIES && wait <= MAX_RETRY_WAIT_MS && isRetryable(error)) {
			await sleep(wait, user.signal)
			continue
		}
		onError({ message: describeError(error, providerName, modelName, endpoint), fullError: error })
		return
	}
}

export type StreamInfo = {
	modelName: string,
	mcpToolNames: string[] | undefined,
	/** The request ended with a tool result, so an empty answer is a valid end of the turn. */
	isAfterTool: boolean,
	/** False for the requests Orbit makes itself: Apply, quick edit, commit messages, summaries. */
	isChat: boolean,
}

/** The final message, or an error that says why there is nothing to show. */
export const finishOrThrowIfEmpty = (final: Parameters<OnFinalMessage>[0], opts: StreamInfo & { stopReason?: 'length' | 'filter' }): Parameters<OnFinalMessage>[0] => {
	const { modelName, stopReason, isAfterTool, isChat } = opts
	const isEmpty = !final.fullText.trim() && !final.toolCalls?.length
	if (stopReason === 'filter' && isEmpty)
		throw new LLMRequestError(`${modelName} declined this request: the provider's safety filter blocked it. Rephrase it, or pick another model.`, undefined, {}, 'final')
	if (stopReason === 'length' && isEmpty)
		throw new LLMRequestError(`${modelName} used its whole output limit on reasoning and gave no answer. Lower the reasoning effort, or split the task.`, undefined, {}, 'final')
	// Some models answer nothing at all once their tools have done the work. That is the end of the turn, not a failure.
	if (isEmpty && !isAfterTool && !final.fullReasoning)
		throw new LLMRequestError(`Orbit: Response from model was empty. ${modelName} returned no text and no tool call. Try again.`, undefined, {}, 'empty')
	// Quick edit and Apply write the answer into a file, where a cut-off half would destroy code.
	if (stopReason === 'length' && !isChat)
		throw new LLMRequestError(`The answer of ${modelName} was cut off at its output limit, so it was not used. Try again with a smaller part of the file.`, undefined, {}, 'final')
	if (stopReason === 'length' && final.fullText.trim() && !final.toolCalls?.length)
		return { ...final, fullText: `${final.fullText}\n\n_The answer was cut off at the model's output limit._` }
	return final
}


/** The `data:` payloads of a server-sent event stream. */
export async function* readSSE(response: Response, ctx: StreamContext): AsyncGenerator<string> {
	let data: string[] = []
	for await (const line of readLines(response, ctx)) {
		if (line === '') {
			if (data.length) yield data.join('\n')
			data = []
		}
		else if (line.startsWith('data:')) data.push(line.slice(line[5] === ' ' ? 6 : 5))
	}
	if (data.length) yield data.join('\n')
}

export async function* readLines(response: Response, ctx: StreamContext): AsyncGenerator<string> {
	const reader = response.body?.getReader()
	if (!reader) throw new LLMRequestError('The response had no body.')
	const decoder = new TextDecoder()
	let buffer = ''
	try {
		while (true) {
			const { done, value } = await reader.read()
			if (done) break
			ctx.touch()
			buffer += decoder.decode(value, { stream: true })
			const lines = buffer.split(/\r?\n/)
			buffer = lines.pop() ?? ''
			yield* lines
		}
		if (buffer) yield buffer
	}
	finally { reader.cancel().catch(() => { /* already closed */ }) }
}
