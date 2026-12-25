/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../../base/common/lifecycle.js';
import { localize, localize2 } from '../../../../../nls.js';
import { Action2, registerAction2 } from '../../../../../platform/actions/common/actions.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { IQuickInputService, IQuickPickItem, IQuickPickSeparator } from '../../../../../platform/quickinput/common/quickInput.js';
import { registerWorkbenchContribution2, WorkbenchPhase } from '../../../../common/contributions.js';
import { IStatusbarEntry, IStatusbarEntryAccessor, IStatusbarService, StatusbarAlignment } from '../../../../services/statusbar/browser/statusbar.js';
import { IVoidSettingsService } from '../../common/orbitSettingsService.js';
import { VOID_TAB_MENU_ACTION_ID, VOID_TAB_SNOOZE_ACTION_ID, VOID_TAB_TOGGLE_ACTION_ID } from '../actionIDs.js';
import { VOID_OPEN_SETTINGS_ACTION_ID } from '../orbitSettingsPane.js';
import { ITabCompletionService, TabStatus } from './autocompleteService.js';

const SNOOZE_MINUTES = [5, 15, 60]

/** Shows in the status bar whether Tab suggests code, and why not. */
class TabStatusContribution extends Disposable {
	static readonly ID = 'workbench.contrib.orbitTabStatus'
	private readonly _entry: IStatusbarEntryAccessor

	constructor(
		@IStatusbarService statusbarService: IStatusbarService,
		@ITabCompletionService private readonly _tabService: ITabCompletionService,
	) {
		super()
		this._entry = this._register(statusbarService.addEntry(this._render(), 'orbit.tabStatus', StatusbarAlignment.RIGHT, 100))
		this._register(this._tabService.onDidChangeStatus(() => this._entry.update(this._render())))
	}

	private _render(): IStatusbarEntry {
		const { kind, detail } = this._tabService.status
		const text: Record<TabStatus['kind'], string> = {
			'on': this._tabService.isWorking ? '$(loading~spin) Tab' : '$(sparkle) Tab',
			'off': '$(circle-slash) Tab',
			'snoozed': '$(bell-slash) Tab',
			'no-model': '$(warning) Tab',
			'paused': '$(warning) Tab',
		}
		return {
			name: localize('orbit.tab.name', "Orbit Tab"),
			text: text[kind],
			ariaLabel: localize('orbit.tab.aria', "Orbit Tab suggestions: {0}", detail),
			tooltip: kind === 'on' ? localize('orbit.tab.tooltipOn', "Tab suggestions are on, using {0}", detail) : detail,
			command: VOID_TAB_MENU_ACTION_ID,
		}
	}
}
registerWorkbenchContribution2(TabStatusContribution.ID, TabStatusContribution, WorkbenchPhase.AfterRestored)


const setEnabled = async (accessor: ServicesAccessor, isEnabled: boolean) => {
	const tabService = accessor.get(ITabCompletionService)
	await accessor.get(IVoidSettingsService).setGlobalSetting('enableAutocomplete', isEnabled)
	tabService.snooze(null)
}

registerAction2(class extends Action2 {
	constructor() { super({ id: VOID_TAB_TOGGLE_ACTION_ID, f1: true, title: localize2('orbitTabToggle', 'Orbit: Turn Tab Suggestions On or Off') }) }
	run(accessor: ServicesAccessor) { return setEnabled(accessor, !accessor.get(IVoidSettingsService).state.globalSettings.enableAutocomplete) }
})

registerAction2(class extends Action2 {
	constructor() { super({ id: VOID_TAB_SNOOZE_ACTION_ID, f1: true, title: localize2('orbitTabSnooze', 'Orbit: Snooze Tab Suggestions') }) }
	async run(accessor: ServicesAccessor, minutes?: unknown) {
		const tabService = accessor.get(ITabCompletionService)
		if (typeof minutes === 'number') { tabService.snooze(minutes); return }
		const picked = await accessor.get(IQuickInputService).pick(
			[...SNOOZE_MINUTES.map(n => ({ label: localize('orbit.tab.minutes', "{0} minutes", n), minutes: n as number | null })), ...tabService.status.kind === 'snoozed' ? [{ label: localize('orbit.tab.endSnooze', "End snooze"), minutes: null }] : []],
			{ placeHolder: localize('orbit.tab.snoozeFor', "Snooze Tab suggestions for") })
		if (picked) tabService.snooze(picked.minutes)
	}
})

registerAction2(class extends Action2 {
	constructor() { super({ id: VOID_TAB_MENU_ACTION_ID, f1: true, title: localize2('orbitTabMenu', 'Orbit: Tab Suggestions Status') }) }
	async run(accessor: ServicesAccessor) {
		const tabService = accessor.get(ITabCompletionService)
		const settingsService = accessor.get(IVoidSettingsService)
		const commandService = accessor.get(ICommandService)
		const { kind, detail } = tabService.status
		const { enableAutocomplete, autocompleteWithChatModel } = settingsService.state.globalSettings

		type Item = IQuickPickItem & { run: () => unknown }
		const items: (Item | IQuickPickSeparator)[] = [
			{ label: enableAutocomplete ? localize('orbit.tab.turnOff', "Turn off") : localize('orbit.tab.turnOn', "Turn on"), run: () => commandService.executeCommand(VOID_TAB_TOGGLE_ACTION_ID) },
			...kind === 'snoozed' ? [{ label: localize('orbit.tab.endSnooze', "End snooze"), run: () => tabService.snooze(null) }]
				: enableAutocomplete ? SNOOZE_MINUTES.map(n => ({ label: localize('orbit.tab.snoozeMinutes', "Snooze for {0} minutes", n), run: () => tabService.snooze(n) })) : [],
			{ type: 'separator' },
			{ label: localize('orbit.tab.chooseModel', "Choose a model in settings"), run: () => commandService.executeCommand(VOID_OPEN_SETTINGS_ACTION_ID) },
			{
				label: autocompleteWithChatModel ? localize('orbit.tab.chatOff', "Stop using the Cmd+K model for Tab") : localize('orbit.tab.chatOn', "Use the Cmd+K model when no fill-in model is set"),
				detail: autocompleteWithChatModel ? undefined : localize('orbit.tab.chatDetail', "Slower, and uses more tokens"),
				run: () => settingsService.setGlobalSetting('autocompleteWithChatModel', !autocompleteWithChatModel)
			},
		]
		const picked = await accessor.get(IQuickInputService).pick(items, { placeHolder: detail })
		picked?.run()
	}
})
