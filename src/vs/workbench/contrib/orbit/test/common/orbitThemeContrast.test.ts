/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import { readFileSync } from 'fs';
import { join } from 'path';
import { parse } from '../../../../../base/common/json.js';

type RGB = [number, number, number];

const over = (hex: string, below: RGB): RGB => {
	const [r, g, b, a = 255] = hex.slice(1).match(/../g)!.map(x => parseInt(x, 16));
	const alpha = a / 255;
	return [r, g, b].map((c, i) => c * alpha + below[i] * (1 - alpha)) as RGB;
};
const luminance = (c: RGB) => {
	const [r, g, b] = c.map(x => x / 255).map(x => x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4);
	return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a: RGB, b: RGB) => {
	const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
	return (light + 0.05) / (dark + 0.05);
};

/** Background (layers from the bottom, joined with " + ") to the tokens drawn on it, per minimum contrast. */
const pairs: { min: number; on: Record<string, string> }[] = [
	{ min: 4.5, on: { // text
		'editor.background': 'foreground descriptionForeground errorForeground editor.foreground editorLineNumber.activeForeground list.deemphasizedForeground input.placeholderForeground textLink.foreground charts.yellow charts.green charts.orange',
		'sideBar.background': 'foreground descriptionForeground errorForeground sideBar.foreground sideBarTitle.foreground list.highlightForeground list.deemphasizedForeground list.errorForeground list.warningForeground input.placeholderForeground textLink.foreground gitDecoration.addedResourceForeground gitDecoration.modifiedResourceForeground gitDecoration.deletedResourceForeground gitDecoration.untrackedResourceForeground gitDecoration.conflictingResourceForeground gitDecoration.submoduleResourceForeground',
		'editorWidget.background': 'descriptionForeground editorWidget.foreground',
		'titleBar.activeBackground': 'titleBar.activeForeground commandCenter.foreground',
		'activityBarBadge.background': 'activityBarBadge.foreground',
		'sideBarSectionHeader.background': 'sideBarSectionHeader.foreground',
		'tab.activeBackground': 'tab.activeForeground tab.unfocusedActiveForeground',
		'tab.inactiveBackground': 'tab.inactiveForeground tab.unfocusedInactiveForeground',
		'sideBar.background + list.activeSelectionBackground': 'list.activeSelectionForeground',
		'sideBar.background + list.hoverBackground': 'list.hoverForeground',
		'quickInput.background + quickInputList.focusBackground': 'list.highlightForeground',
		'input.background': 'input.foreground input.placeholderForeground',
		'button.background': 'button.foreground',
		'button.hoverBackground': 'button.foreground',
		'button.secondaryBackground': 'button.secondaryForeground',
		'dropdown.background': 'dropdown.foreground',
		'badge.background': 'badge.foreground',
		'statusBar.background': 'statusBar.foreground',
		'statusBar.noFolderBackground': 'statusBar.noFolderForeground',
		'statusBar.debuggingBackground': 'statusBar.debuggingForeground',
		'statusBarItem.remoteBackground': 'statusBarItem.remoteForeground',
		'statusBar.background + statusBarItem.errorBackground': 'statusBarItem.errorForeground',
		'statusBar.background + statusBarItem.warningBackground': 'statusBarItem.warningForeground',
		'panel.background': 'panelTitle.activeForeground panelTitle.inactiveForeground terminal.foreground',
		'quickInput.background': 'quickInput.foreground pickerGroup.foreground',
		'notifications.background': 'notifications.foreground notificationLink.foreground',
		'breadcrumb.background': 'breadcrumb.foreground',
		'menu.background': 'menu.foreground',
		'menu.selectionBackground': 'menu.selectionForeground',
		'editor.background + textPreformat.background': 'textPreformat.foreground',
		'inputValidation.errorBackground': 'inputValidation.errorForeground',
		'inputValidation.warningBackground': 'inputValidation.warningForeground',
		'inputValidation.infoBackground': 'inputValidation.infoForeground',
	} },
	{ min: 3, on: { // icons, focus rings and borders that carry meaning
		'sideBar.background': 'icon.foreground activityBarTop.foreground activityBarTop.inactiveForeground gitDecoration.ignoredResourceForeground focusBorder list.focusOutline',
		'activityBar.background': 'activityBar.foreground activityBar.inactiveForeground',
		'editor.background': 'editorLineNumber.foreground editorError.foreground editorWarning.foreground editorInfo.foreground charts.red charts.blue focusBorder list.focusOutline settings.modifiedItemIndicator',
		'editor.background + checkbox.background': 'checkbox.border',
		'input.background': 'focusBorder inputOption.activeBorder',
		'tab.activeBackground': 'tab.activeBorderTop',
		'panel.background': 'terminal.ansiBrightBlack',
	} },
];

suite('Orbit theme contrast', () => {
	for (const theme of ['dark', 'light']) {
		test(`Orbit ${theme} is readable`, () => {
			const file = join(process.cwd(), `extensions/theme-orbit/themes/orbit-${theme}-color-theme.json`);
			const colors: Record<string, string> = parse(readFileSync(file, 'utf8')).colors;
			const failures: string[] = [];
			for (const { min, on } of pairs) {
				for (const [layers, tokens] of Object.entries(on)) {
					const background = layers.split(' + ').reduce<RGB>((below, token) => over(colors[token], below), [0, 0, 0]);
					for (const token of tokens.split(' ')) {
						const ratio = contrast(over(colors[token], background), background);
						if (ratio < min) { failures.push(`${token} on ${layers}: ${ratio.toFixed(2)} < ${min}`); }
					}
				}
			}
			assert.deepStrictEqual(failures, []);
		});
	}
});
