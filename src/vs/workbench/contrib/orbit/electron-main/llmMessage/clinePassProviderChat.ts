/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/
import { getModelCapabilities } from '../../common/modelCapabilities.js'
import { CLINE_PASS_OAUTH_CONFIG } from '../cline-pass/oauthConfig.js'
import { getClinePassOAuthManager } from '../cline-pass/oauthManager.js'
import { mapClinePassHttpError } from '../cline-pass/tokenManager.js'
import { sendChatCompletions } from './chatCompletions.js'
import { errorOfResponse, LLMRequestError } from './llmErrors.js'
import type { SendChatParams_Internal } from './providerParams.js'
import { readSSE } from './runStream.js'

/** ClinePass speaks chat completions behind a Cline sign-in, and has its own subscription errors. */
export const sendClinePassProviderChat = async (params: SendChatParams_Internal) => {
	const { providerName, modelName, overridesOfModel } = params
	const { reservedOutputTokenSpace } = getModelCapabilities(providerName, modelName, overridesOfModel)

	await sendChatCompletions(params, {
		open: async (body, ctx) => {
			const oauthManager = getClinePassOAuthManager()
			const accessToken = await oauthManager.getAccessToken().catch(e => {
				throw new LLMRequestError(e instanceof Error ? e.message : 'Please sign in to ClinePass to continue.', 401, {}, 'final')
			})
			const response = await fetch(`${CLINE_PASS_OAUTH_CONFIG.apiBaseUrl}${CLINE_PASS_OAUTH_CONFIG.chatCompletionsPath}`, {
				method: 'POST',
				headers: {
					Authorization: `Bearer ${accessToken}`,
					'Content-Type': 'application/json',
					Accept: 'text/event-stream',
					'HTTP-Referer': CLINE_PASS_OAUTH_CONFIG.httpReferer,
					'X-Title': CLINE_PASS_OAUTH_CONFIG.xTitle,
				},
				body: JSON.stringify({ ...body, ...(reservedOutputTokenSpace ? { max_tokens: reservedOutputTokenSpace } : {}) }),
				signal: ctx.signal,
			})
			if (!response.ok) {
				if (![401, 402, 429].includes(response.status)) throw await errorOfResponse(response)
				const mapped = await mapClinePassHttpError(response)
				if (mapped.clearCredentials) await oauthManager.clearCredentials()
				throw new LLMRequestError(mapped.dashboardUrl && !mapped.message.includes('app.cline.bot')
					? `${mapped.message} Manage subscription: ${mapped.dashboardUrl}` : mapped.message, response.status, {}, 'final')
			}
			return (async function* () {
				for await (const data of readSSE(response, ctx)) {
					if (data === '[DONE]') return
					try { yield JSON.parse(data) } catch { /* a keep-alive */ }
				}
			})()
		},
	})
}
