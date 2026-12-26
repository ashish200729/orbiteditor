/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import { focusInConnectedWindow, getConnectedDocument } from './connectedWindow.js';

/**
 * Replace part of a text box as if the user had typed it: undo still works, and React sees an
 * ordinary `input` event. The caret ends after the inserted text.
 */
export const replaceTextareaRange = (textarea: HTMLTextAreaElement, start: number, end: number, text: string): void => {
	focusInConnectedWindow(textarea);
	textarea.setSelectionRange(start, end);
	if (start === end && !text) return;
	if (getConnectedDocument(textarea).execCommand(text ? 'insertText' : 'delete', false, text)) return;
	textarea.setRangeText(text, start, end, 'end');
	textarea.dispatchEvent(new Event('input', { bubbles: true }));
};
