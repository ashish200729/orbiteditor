/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import type React from 'react';
import { useEffect, useState } from 'react';
import { useAccessor } from '../util/services.js';

const readFont = (get: (key: string) => unknown): React.CSSProperties => {
	const family = get('editor.fontFamily');
	const tabSize = get('editor.tabSize');
	return {
		'--vscode-editor-font-family': typeof family === 'string' && family ? family : 'monospace',
		'--ot-tab-size': typeof tabSize === 'number' ? tabSize : 4,
	} as React.CSSProperties;
};

/**
 * The workbench defines no --vscode-editor-font-family (only webviews do), so code outside Monaco
 * fell back to the browser's monospace font and an 8 column tab. Set both from the user's settings.
 */
export const useCodeFontVariables = (): React.CSSProperties => {
	const configurationService = useAccessor().get('IConfigurationService');
	const [style, setStyle] = useState(() => readFont(key => configurationService.getValue(key)));
	useEffect(() => {
		const disposable = configurationService.onDidChangeConfiguration(event => {
			if (event.affectsConfiguration('editor.fontFamily') || event.affectsConfiguration('editor.tabSize')) {
				setStyle(readFont(key => configurationService.getValue(key)));
			}
		});
		return () => disposable.dispose();
	}, [configurationService]);
	return style;
};
