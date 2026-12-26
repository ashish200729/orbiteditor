/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import React, { useEffect, useMemo, useState } from 'react';
import { ITokenizationSupport, TokenizationRegistry } from '../../../../../../../editor/common/languages.js';
import { LineTokens } from '../../../../../../../editor/common/tokens/lineTokens.js';
import type { ILanguageService } from '../../../../../../../editor/common/languages/language.js';
import { detectLanguage } from '../../../../common/helpers/languageHelpers.js';
import type { URI } from '../../../../../../../base/common/uri.js';
import { useAccessor } from '../util/services.js';
import { createIncrementalLineMapper } from './incremental.js';

type Span = { text: string; className: string };
export type HighlightedLine = readonly Span[];

/** Past this length a line is drawn plain. Tokenizing a minified bundle can hold the UI for seconds. */
const MAX_TOKENIZED_LINE_LENGTH = 2000;

const plainLine = (line: string): HighlightedLine => [{ text: line, className: '' }];

const tokenizeLine = (support: ITokenizationSupport, languageService: ILanguageService) => (line: string, state: ReturnType<ITokenizationSupport['getInitialState']>) => {
	if (line.length > MAX_TOKENIZED_LINE_LENGTH) {
		return { value: plainLine(line), endState: state };
	}
	const { tokens, endState } = support.tokenizeEncoded(line, true, state);
	LineTokens.convertToEndOffset(tokens, line.length);
	const lineTokens = new LineTokens(tokens, line, languageService.languageIdCodec).inflate();
	const spans: Span[] = [];
	let start = 0;
	for (let i = 0; i < lineTokens.getCount(); i++) {
		const end = lineTokens.getEndOffset(i);
		const className = lineTokens.getClassName(i);
		const text = line.slice(start, end);
		const last = spans.at(-1);
		if (last?.className === className) {
			spans[spans.length - 1] = { text: last.text + text, className };
		} else if (text) {
			spans.push({ text, className });
		}
		start = end;
	}
	return { value: spans as HighlightedLine, endState };
};

// One registry listener for every code block, rather than one per block.
const changeListeners = new Set<(languages: string[], isColorMap: boolean) => void>();
let isListening = false;
const onRegistryChange = (listener: (languages: string[], isColorMap: boolean) => void) => {
	if (!isListening) {
		isListening = true;
		TokenizationRegistry.onDidChange(e => changeListeners.forEach(l => l(e.changedLanguages, e.changedColorMap)));
	}
	changeListeners.add(listener);
	return () => { changeListeners.delete(listener); };
};

/**
 * Code as colored lines, from the editor's own grammars and theme. Lines keep their identity while
 * text is added at the end, so streaming neither flashes nor renders the finished lines again.
 */
export const useHighlightedLines = (code: string, language: string): readonly HighlightedLine[] => {
	const languageService = useAccessor().get('ILanguageService');
	const [version, setVersion] = useState(0);

	useEffect(() => {
		let isMounted = true;
		if (!TokenizationRegistry.get(language)) {
			TokenizationRegistry.getOrCreate(language).then(support => {
				if (isMounted && support) {
					setVersion(v => v + 1);
				}
			});
		}
		const stop = onRegistryChange((languages, isColorMap) => {
			if (isColorMap || languages.includes(language)) {
				setVersion(v => v + 1);
			}
		});
		return () => { isMounted = false; stop(); };
	}, [language]);

	const highlight = useMemo(() => {
		const support = TokenizationRegistry.get(language);
		return support
			? createIncrementalLineMapper(support.getInitialState(), tokenizeLine(support, languageService))
			: createIncrementalLineMapper<undefined, HighlightedLine>(undefined, line => ({ value: plainLine(line), endState: undefined }));
		// `version` changes when the grammar arrives or the theme does.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [language, languageService, version]);

	return useMemo(() => highlight(code.split('\n')), [highlight, code]);
};

export const useLanguageOf = (uri: URI | undefined, code: string): string => {
	const languageService = useAccessor().get('ILanguageService');
	const isEmpty = !code;
	return useMemo(
		() => detectLanguage(languageService, { uri: uri ?? null, fileContents: code }),
		// The first line can name the language (a shebang); the rest never changes the answer.
		// eslint-disable-next-line react-hooks/exhaustive-deps
		[languageService, uri?.toString(), isEmpty],
	);
};

export const CodeSpans = React.memo(({ line }: { line: HighlightedLine }) => (
	<>{line.length === 0 ? '\n' : line.map((span, i) => <span key={i} className={span.className}>{span.text}</span>)}</>
));

const CodeRow = React.memo(({ line }: { line: HighlightedLine }) => <div className='@@ot-code-line'><CodeSpans line={line} /></div>);

export const CodeLines = ({ code, language }: { code: string; language: string }) => {
	const lines = useHighlightedLines(code, language);
	return <>{lines.map((line, i) => <CodeRow key={i} line={line} />)}</>;
};
