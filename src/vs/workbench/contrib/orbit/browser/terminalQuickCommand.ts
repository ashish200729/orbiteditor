/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { KeyCode, KeyMod } from '../../../../base/common/keyCodes.js';
import { OS, OperatingSystem } from '../../../../base/common/platform.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { KeybindingWeight } from '../../../../platform/keybinding/common/keybindingsRegistry.js';
import { IQuickInputService, IQuickPickItem } from '../../../../platform/quickinput/common/quickInput.js';
import { ITerminalService } from '../../terminal/browser/terminal.js';
import { DEFAULT_COMMANDS_TO_SKIP_SHELL } from '../../terminal/common/terminal.js';
import { TerminalContextKeys } from '../../terminal/common/terminalContextKey.js';
import { extractTerminalCommand, terminalCommand_systemMessage, terminalCommand_userMessage } from '../common/prompt/quickEditPrompts.js';
import { ILLMMessageService } from '../common/sendLLMMessageService.js';
import { IVoidSettingsService } from '../common/orbitSettingsService.js';
import { VOID_TERMINAL_CTRL_K_ACTION_ID } from './actionIDs.js';
import { IConvertToLLMMessageService } from './convertToLLMMessageService.js';

// without this the shell would get the key
DEFAULT_COMMANDS_TO_SKIP_SHELL.push(VOID_TERMINAL_CTRL_K_ACTION_ID)

type Item = IQuickPickItem & { action: 'generate' | 'run' | 'insert' }

/** Cmd+K in a terminal: a sentence becomes a command, which the user then runs, or inserts at the prompt to change it. */
registerAction2(class extends Action2 {
	constructor() {
		super({
			id: VOID_TERMINAL_CTRL_K_ACTION_ID,
			f1: true,
			title: localize2('orbitTerminalQuickCommand', 'Orbit: Generate Terminal Command'),
			keybinding: {
				primary: KeyMod.CtrlCmd | KeyCode.KeyK,
				weight: KeybindingWeight.VoidExtension,
				when: TerminalContextKeys.focus,
			}
		})
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		const terminalService = accessor.get(ITerminalService)
		const llmMessageService = accessor.get(ILLMMessageService)
		const settingsService = accessor.get(IVoidSettingsService)
		const convertToLLMMessageService = accessor.get(IConvertToLLMMessageService)
		const quickInputService = accessor.get(IQuickInputService)

		const terminal = terminalService.activeInstance ?? await terminalService.createTerminal()

		const store = new DisposableStore()
		const pick = store.add(quickInputService.createQuickPick<Item>())
		pick.title = localize('orbit.terminal.title', "Generate a Terminal Command")
		pick.placeholder = localize('orbit.terminal.placeholder', "Describe what the command should do")
		pick.ignoreFocusOut = true

		let requestId: string | null = null
		let command = ''
		const stop = () => { if (requestId) llmMessageService.abort(requestId); requestId = null; pick.busy = false }
		const show = (items: Item[]) => { pick.items = items.map(item => ({ ...item, alwaysShow: true })); pick.activeItems = pick.items.slice(0, 1) }
		const showGenerate = (detail?: string) => show(pick.value.trim() ? [{ action: 'generate', label: localize('orbit.terminal.generate', "Generate command"), detail, iconClass: ThemeIcon.asClassName(Codicon.sparkle) }] : [])

		const generate = async () => {
			const request = pick.value.trim()
			if (!request) return
			stop()
			pick.busy = true
			show([{ action: 'generate', label: localize('orbit.terminal.generating', "Generating…") }])

			const { modelSelectionOfFeature, optionsOfModelSelection, overridesOfModel } = settingsService.state
			const modelSelection = modelSelectionOfFeature['Ctrl+K']
			const cwd = terminal.cwd ?? await terminal.getInitialCwd().catch(() => undefined)
			const { messages, separateSystemMessage } = convertToLLMMessageService.prepareLLMSimpleMessages({
				systemMessage: terminalCommand_systemMessage({ os: OS === OperatingSystem.Macintosh ? 'macOS' : OS === OperatingSystem.Windows ? 'Windows' : 'Linux', shell: terminal.shellType ?? 'the default shell' }),
				simpleMessages: [{ role: 'user', content: terminalCommand_userMessage({ request, cwd, recentOutput: terminal.selection ?? '' }) }],
				featureName: 'Ctrl+K', modelSelection,
			})
			const fail = (message: string) => { requestId = null; pick.busy = false; showGenerate(message) }
			requestId = llmMessageService.sendLLMMessage({
				messagesType: 'chatMessages', chatMode: null, messages, separateSystemMessage,
				modelSelection, overridesOfModel,
				modelSelectionOptions: modelSelection ? optionsOfModelSelection['Ctrl+K'][modelSelection.providerName]?.[modelSelection.modelName] : undefined,
				logging: { loggingName: 'Terminal Command' },
				onText: () => { },
				onFinalMessage: ({ fullText }) => {
					command = extractTerminalCommand(fullText)
					if (!command) { fail(localize('orbit.terminal.noCommand', "The model replied without a command. Try again.")); return }
					requestId = null
					pick.busy = false
					show([
						{ action: 'run', label: localize('orbit.terminal.run', "Run"), detail: command, iconClass: ThemeIcon.asClassName(Codicon.play) },
						{ action: 'insert', label: localize('orbit.terminal.insert', "Insert"), detail: localize('orbit.terminal.insertDetail', "Puts it at the prompt, so you can change it first"), iconClass: ThemeIcon.asClassName(Codicon.terminal) },
					])
				},
				onError: ({ message }) => fail(message),
				onAbort: () => { },
			})
		}

		store.add(pick.onDidChangeValue(() => { stop(); showGenerate() }))
		store.add(pick.onDidAccept(async () => {
			const action = pick.activeItems[0]?.action
			if (action === 'generate' && !pick.busy) await generate()
			else if (action === 'run' || action === 'insert') {
				pick.hide()
				await terminal.sendText(command, action === 'run')
				terminal.focus()
			}
		}))
		store.add(pick.onDidHide(() => { stop(); store.dispose() }))
		pick.show()
	}
})
