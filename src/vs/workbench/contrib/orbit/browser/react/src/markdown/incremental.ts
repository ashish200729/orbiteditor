/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

/**
 * Maps lines through a step function that carries state from one line to the next (a tokenizer).
 * Calling it again with a longer text only re-runs the lines after the first one that changed, and
 * the values of unchanged lines keep their identity, so a memoized row does not render again.
 */
export const createIncrementalLineMapper = <State, Value>(
	initialState: State,
	step: (line: string, state: State) => { value: Value; endState: State },
): ((lines: readonly string[]) => readonly Value[]) => {
	let previousLines: readonly string[] = [];
	let values: readonly Value[] = [];
	/** stateBefore[i] is the state in front of line i. */
	let stateBefore: State[] = [initialState];

	return (lines) => {
		let unchanged = 0;
		while (unchanged < lines.length && unchanged < previousLines.length && lines[unchanged] === previousLines[unchanged]) {
			unchanged++;
		}
		if (unchanged === lines.length && unchanged === previousLines.length) {
			return values;
		}
		const nextValues = values.slice(0, unchanged);
		stateBefore = stateBefore.slice(0, unchanged + 1);
		for (let i = unchanged; i < lines.length; i++) {
			const { value, endState } = step(lines[i], stateBefore[i]);
			nextValues.push(value);
			stateBefore.push(endState);
		}
		previousLines = lines;
		values = nextValues;
		return values;
	};
};

/**
 * Lexes markdown that only grows at the end. A later character can change the last blocks (a list
 * item after a blank line joins the list above it) but not the ones before, so those are kept.
 */
const UNSTABLE_TAIL_TOKENS = 3;

export const createIncrementalLexer = <Token extends { raw: string }>(lex: (source: string) => Token[]): ((source: string) => readonly Token[]) => {
	let stable: Token[] = [];
	let stableSource = '';
	let previousSource = '';
	let tokens: readonly Token[] = [];

	return (source) => {
		if (source === previousSource) {
			return tokens;
		}
		if (!source.startsWith(stableSource)) {
			stable = [];
			stableSource = '';
		}
		const tail = lex(source.slice(stableSource.length));
		tokens = [...stable, ...tail];
		const newlyStable = tail.slice(0, Math.max(0, tail.length - UNSTABLE_TAIL_TOKENS));
		const newlyStableSource = newlyStable.map(token => token.raw).join('');
		// marked rewrites tabs and line endings in some blocks; when raw no longer matches the source, keep lexing it all.
		if (newlyStable.length > 0 && source.startsWith(newlyStableSource, stableSource.length)) {
			stable = [...stable, ...newlyStable];
			stableSource += newlyStableSource;
		}
		previousSource = source;
		return tokens;
	};
};
