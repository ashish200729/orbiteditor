/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import type { ModelSelection } from './orbitSettingsTypes.js'

/** Used until a model has reported real usage. Code and JSON tokenize worse than prose, so this is on the low side of 4. */
export const DEFAULT_CHARS_PER_TOKEN = 3.5
/** A rough cost for one image. Providers bill between a few hundred and a few thousand tokens. */
export const TOKENS_PER_IMAGE = 1_500

const MIN_CHARS_TO_LEARN_FROM = 4_000

const measured = new Map<string, number>()
const keyOf = (m: ModelSelection) => `${m.providerName}/${m.modelName}`

/** Correct the estimate for a model with what the provider actually counted. */
export const learnCharsPerToken = (model: ModelSelection, promptChars: number, promptTokens: number | undefined) => {
	if (!promptTokens || promptTokens <= 0 || promptChars < MIN_CHARS_TO_LEARN_FROM) return
	const ratio = promptChars / promptTokens
	if (ratio < 1 || ratio > 10) return // a server that counts something else, such as only the uncached part
	measured.set(keyOf(model), ratio)
}

export const charsPerToken = (model: ModelSelection): number => measured.get(keyOf(model)) ?? DEFAULT_CHARS_PER_TOKEN

export const clearLearnedCharsPerToken = () => measured.clear()
