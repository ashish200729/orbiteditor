/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import { disposableTimeout, timeout } from '../../../../../base/common/async.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { Disposable, DisposableMap, MutableDisposable } from '../../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../../base/common/network.js';
import { Position } from '../../../../../editor/common/core/position.js';
import { Range } from '../../../../../editor/common/core/range.js';
import { StandardTokenType } from '../../../../../editor/common/encodedTokenAttributes.js';
import { InlineCompletion, InlineCompletionContext, InlineCompletions } from '../../../../../editor/common/languages.js';
import { EndOfLinePreference, ITextModel } from '../../../../../editor/common/model.js';
import { ILanguageFeaturesService } from '../../../../../editor/common/services/languageFeatures.js';
import { IModelService } from '../../../../../editor/common/services/model.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { InstantiationType, registerSingleton } from '../../../../../platform/instantiation/common/extensions.js';
import { createDecorator } from '../../../../../platform/instantiation/common/instantiation.js';
import { getModelCapabilities } from '../../common/modelCapabilities.js';
import { IVoidSettingsService } from '../../common/orbitSettingsService.js';
import { ModelSelection } from '../../common/orbitSettingsTypes.js';
import { ILLMMessageService } from '../../common/sendLLMMessageService.js';
import { ServiceSendLLMMessageParams } from '../../common/sendLLMMessageTypes.js';
import { IConvertToLLMMessageService } from '../convertToLLMMessageService.js';
import { canSuggest, CursorContext, cursorContext, isMultiline, promptOf, remainderOf, Reply, replyContext, suggestionOf } from './completionText.js';
import { RenameTracker } from './renameTracker.js';

const DEBOUNCE_MS = 120
/** A rename is only worth suggesting once the user has finished typing the new name. */
const RENAME_DEBOUNCE_MS = 350
/** After this, the user has long gone on. */
const TIMEOUT_MS = 8000
const MAX_REPLIES_PER_FILE = 20
/** Reading and comparing the whole file on every key gets too slow above this. */
const MAX_FILE_LENGTH = 1_000_000
/** A chat model that takes longer than this on average only gets in the way. */
const MAX_CHAT_LATENCY_MS = 2500
const MAX_FAILURES = 3
const FAILURE_PAUSE_MS = 60_000

export type TabStatus = {
	kind: 'on' | 'off' | 'snoozed' | 'no-model' | 'paused';
	/** Why it is not on, or which model it uses. */
	detail: string;
}

export interface ITabCompletionService {
	readonly _serviceBrand: undefined;
	readonly status: TabStatus;
	readonly isWorking: boolean;
	readonly onDidChangeStatus: Event<void>;
	/** null ends the snooze. */
	snooze(minutes: number | null): void;
}
export const ITabCompletionService = createDecorator<ITabCompletionService>('orbitTabCompletionService');

type PendingRequest = { reply: Reply, done: Promise<boolean>, abort: () => void, numWaiting: number }
type FileState = { replies: Reply[], pending: PendingRequest | null, renames: RenameTracker, text: string | null }

class TabCompletionService extends Disposable implements ITabCompletionService {
	readonly _serviceBrand: undefined

	private readonly _onDidChangeStatus = this._register(new Emitter<void>())
	readonly onDidChangeStatus = this._onDidChangeStatus.event

	private readonly _files = new Map<ITextModel, FileState>()
	private readonly _modelListeners = this._register(new DisposableMap<ITextModel>())

	private _snoozedUntil = 0
	private readonly _statusTimer = this._register(new MutableDisposable())
	private _numRunning = 0
	private _numFailures = 0
	private _pausedUntil = 0
	private _pauseReason = ''
	private _chatLatencies: number[] = []

	constructor(
		@ILanguageFeaturesService languageFeaturesService: ILanguageFeaturesService,
		@IModelService modelService: IModelService,
		@ILLMMessageService private readonly _llmMessageService: ILLMMessageService,
		@IVoidSettingsService private readonly _settingsService: IVoidSettingsService,
		@IConvertToLLMMessageService private readonly _convertToLLMMessageService: IConvertToLLMMessageService,
		@ILogService private readonly _logService: ILogService,
	) {
		super()
		this._register(modelService.onModelRemoved(model => this._forget(model)))
		this._register(this._settingsService.onDidChangeState(() => {
			// a different model gets a new chance
			this._pausedUntil = 0
			this._numFailures = 0
			this._chatLatencies = []
			if (this.status.kind !== 'on') for (const model of [...this._files.keys()]) this._forget(model)
			this._onDidChangeStatus.fire()
		}))
		this._register(languageFeaturesService.inlineCompletionsProvider.register('*', {
			displayName: 'Orbit Tab',
			provideInlineCompletions: (model, position, context, token) => this._provide(model, position, context, token),
			handleRejection: (_, item) => { if (item.isInlineEdit) this._files.forEach(file => file.renames.dismiss()) },
			freeInlineCompletions: () => { },
		}))
	}

	private _forget(model: ITextModel) {
		this._files.get(model)?.pending?.abort()
		this._files.delete(model)
		this._modelListeners.deleteAndDispose(model)
	}

	private _fileOf(model: ITextModel): FileState {
		let file = this._files.get(model)
		if (!file) {
			const newFile: FileState = { replies: [], pending: null, renames: new RenameTracker(), text: model.getValue(EndOfLinePreference.LF) }
			file = newFile
			this._files.set(model, file)
			this._modelListeners.set(model, model.onDidChangeContent(e => {
				const before = newFile.text
				const after = newFile.text = model.getValueLength() > MAX_FILE_LENGTH ? null : model.getValue(EndOfLinePreference.LF)
				if (before === null || after === null) return
				if (e.isUndoing || e.isRedoing || e.isFlush || e.changes.length !== 1) { newFile.renames.onChange(before, after, []); return }
				const { range, text } = e.changes[0]
				// offsets of a model with CRLF count the '\\r' too, so go by the range
				const offset = offsetIn(before, range.startLineNumber, range.startColumn)
				newFile.renames.onChange(before, after, [{ offset, length: offsetIn(before, range.endLineNumber, range.endColumn) - offset, text: text.replace(/\r\n/g, '\n') }])
			}))
		}
		return file
	}


	// ---------------------------------------------------------------- status

	private _modelToUse(): { selection: ModelSelection, isChat: boolean } | null {
		const { modelSelectionOfFeature, overridesOfModel, globalSettings } = this._settingsService.state
		const fim = modelSelectionOfFeature['Autocomplete']
		if (fim && getModelCapabilities(fim.providerName, fim.modelName, overridesOfModel).supportsFIM) return { selection: fim, isChat: false }
		const chat = modelSelectionOfFeature['Ctrl+K']
		return chat && globalSettings.autocompleteWithChatModel ? { selection: chat, isChat: true } : null
	}

	get isWorking() { return this._numRunning > 0 }

	get status(): TabStatus {
		if (!this._settingsService.state.globalSettings.enableAutocomplete) return { kind: 'off', detail: 'Tab suggestions are off' }
		const now = Date.now()
		if (now < this._snoozedUntil) return { kind: 'snoozed', detail: `Snoozed for ${Math.ceil((this._snoozedUntil - now) / 60_000)} more min` }
		const model = this._modelToUse()
		if (!model) return { kind: 'no-model', detail: 'No model that can fill in code is set up. Choose one in settings, such as codestral or qwen2.5-coder, or let Tab use the Cmd+K model' }
		if (now < this._pausedUntil) return { kind: 'paused', detail: this._pauseReason }
		return { kind: 'on', detail: model.isChat ? `${model.selection.modelName} (chat model)` : model.selection.modelName }
	}

	/** The status changes by itself when a snooze or a pause ends. */
	private _statusChanged() {
		this._onDidChangeStatus.fire()
		const until = Math.max(this._snoozedUntil, this._pausedUntil) - Date.now()
		this._statusTimer.value = until > 0 ? disposableTimeout(() => this._statusChanged(), Math.min(until + 10, 30_000)) : undefined
	}

	snooze(minutes: number | null) {
		this._snoozedUntil = minutes === null ? 0 : Date.now() + minutes * 60_000
		this._statusChanged()
	}

	private _pause(reason: string) {
		this._pausedUntil = Date.now() + FAILURE_PAUSE_MS
		this._pauseReason = reason
		this._numFailures = 0
		this._chatLatencies = []
		this._logService.warn('[Orbit Tab] paused:', reason)
		this._statusChanged()
	}


	// ---------------------------------------------------------------- suggestions

	private async _provide(model: ITextModel, position: Position, context: InlineCompletionContext, token: CancellationToken): Promise<InlineCompletions> {
		const none: InlineCompletions = { items: [] }
		if (this.status.kind !== 'on') return none
		if (![Schemas.file, Schemas.untitled, Schemas.vscodeRemote, Schemas.vscodeNotebookCell].includes(model.uri.scheme)) return none
		if (context.selectedSuggestionInfo) return none // the suggest widget is open
		if (model.getValueLength() > MAX_FILE_LENGTH) return none

		const file = this._fileOf(model)
		const text = file.text ?? model.getValue(EndOfLinePreference.LF)
		const offset = offsetIn(text, position.lineNumber, position.column)

		if (context.includeInlineEdits) {
			const edit = await this._suggestRename(model, file, text, offset, token)
			if (token.isCancellationRequested) return none
			if (edit) return { items: [edit] }
		}
		if (!context.includeInlineCompletions) return none

		const cursor = cursorContext(text, offset)
		if (!canSuggest(cursor) || isInStringOrComment(model, position)) return none

		// typing along with a suggestion keeps it, without asking again
		for (const reply of file.replies) {
			const item = this._itemOf(reply, cursor, model, position)
			if (item) return { items: [item], enableForwardStability: true }
		}

		// a request that is still running is worth waiting for if the user has not left its place
		const running = file.pending
		if (running && remainderOf({ ...running.reply, text: cursor.prefix.slice(running.reply.offset) }, cursor) !== null) {
			if (await this._waitFor(running, token)) {
				const item = this._itemOf(running.reply, cursor, model, position)
				if (item) return { items: [item], enableForwardStability: true }
			}
			if (token.isCancellationRequested) return none
		}

		try { await timeout(DEBOUNCE_MS, token) } catch { return none }
		if (model.isDisposed() || !this._files.has(model)) return none

		file.pending?.abort() // superseded: the user is somewhere else now
		const request = this._request(file, cursor, model)
		if (!request || !await this._waitFor(request, token)) return none
		const item = this._itemOf(request.reply, cursor, model, position)
		return item ? { items: [item], enableForwardStability: true } : none
	}

	/** Whether the request finished. Once nobody waits for it any more, and nobody comes back for it soon, it is stopped. */
	private async _waitFor(request: PendingRequest, token: CancellationToken): Promise<boolean> {
		request.numWaiting += 1
		let isWaiting = true
		const leave = () => {
			if (!isWaiting) return
			isWaiting = false
			request.numWaiting -= 1
			// the next key arrives right after this one was cancelled, and may still want the reply
			if (request.numWaiting === 0) setTimeout(() => { if (request.numWaiting === 0) request.abort() }, DEBOUNCE_MS)
		}
		const listener = token.onCancellationRequested(leave)
		try { return await request.done && !token.isCancellationRequested }
		finally { listener.dispose(); isWaiting = false }
	}

	private _itemOf(reply: Reply, cursor: CursorContext, model: ITextModel, position: Position): InlineCompletion | null {
		const remainder = remainderOf(reply, cursor)
		const suggestion = remainder ? suggestionOf(remainder, cursor, reply.multiline) : null
		if (!suggestion) return null
		const [firstLine, ...otherLines] = suggestion.text.split('\n')
		const endColumn = suggestion.replacesAfter ? model.getLineMaxColumn(position.lineNumber) : position.column
		return {
			insertText: [firstLine, ...otherLines.map(line => model.normalizeIndentation(line))].join('\n'),
			range: new Range(position.lineNumber, position.column, position.lineNumber, endColumn),
		}
	}

	private async _suggestRename(model: ITextModel, file: FileState, text: string, offset: number, token: CancellationToken): Promise<InlineCompletion | null> {
		const isCode = (at: number) => !isInStringOrComment(model, positionIn(text, at + 1))
		if (!file.renames.next(text, offset, isCode)) return null
		try { await timeout(RENAME_DEBOUNCE_MS, token) } catch { return null }
		const rename = file.renames.next(text, offset, isCode)
		if (!rename) return null
		const start = positionIn(text, rename.offset)
		return {
			insertText: rename.to,
			range: new Range(start.lineNumber, start.column, start.lineNumber, start.column + rename.from.length),
			isInlineEdit: true,
		}
	}


	// ---------------------------------------------------------------- requests

	private _request(file: FileState, cursor: CursorContext, model: ITextModel): PendingRequest | null {
		const modelToUse = this._modelToUse()
		if (!modelToUse) return null
		const { selection, isChat } = modelToUse
		const multiline = isMultiline(cursor)
		const { optionsOfModelSelection, overridesOfModel } = this._settingsService.state
		const startTime = Date.now()

		const reply: Reply = { ...replyContext(cursor), multiline, text: '' }
		let requestId: string | null = null
		let finish: (isDone: boolean) => void = () => { }
		const request: PendingRequest = {
			reply,
			numWaiting: 0,
			done: new Promise<boolean>(resolve => { finish = resolve }),
			abort: () => { if (requestId) this._llmMessageService.abort(requestId); settle(false) },
		}
		let isSettled = false
		const settle = (isDone: boolean) => {
			if (isSettled) return
			isSettled = true
			clearTimeout(timer)
			requestId = null
			if (file.pending === request) file.pending = null
			this._numRunning -= 1
			this._onDidChangeStatus.fire()
			finish(isDone)
		}
		const fail = (message: string) => {
			if (isSettled) return
			settle(false)
			this._numFailures += 1
			if (this._numFailures >= MAX_FAILURES) this._pause(`Paused for a minute, because ${selection.modelName} failed ${MAX_FAILURES} times: ${message}`)
		}
		const timer = setTimeout(() => {
			if (requestId) this._llmMessageService.abort(requestId)
			fail(`no reply after ${TIMEOUT_MS / 1000} seconds`)
		}, TIMEOUT_MS)

		file.pending = request
		this._numRunning += 1
		this._onDidChangeStatus.fire()

		const params: Pick<ServiceSendLLMMessageParams, 'onText' | 'onFinalMessage' | 'onError' | 'onAbort' | 'modelSelection' | 'overridesOfModel' | 'suppressStreamingEvents'> = {
			modelSelection: selection,
			overridesOfModel,
			suppressStreamingEvents: true,
			onText: () => { },
			onFinalMessage: ({ fullText }) => {
				if (isSettled) return
				this._numFailures = 0
				reply.text = fullText.replace(/\r\n?/g, '\n')
				if (isChat) reply.text = chatReplyText(reply.text, cursor)
				if (reply.text) file.replies = [reply, ...file.replies].slice(0, MAX_REPLIES_PER_FILE)
				settle(true)
				if (isChat) this._addChatLatency(Date.now() - startTime, selection.modelName)
			},
			onError: ({ message }) => fail(message),
			onAbort: () => settle(false),
		}

		const { prefix, suffix } = promptOf(cursor)
		if (isChat) {
			const { messages, separateSystemMessage } = this._convertToLLMMessageService.prepareLLMSimpleMessages({
				systemMessage: chatSystemMessage(multiline),
				simpleMessages: [{ role: 'user', content: `File: ${model.uri.path.split('/').pop()}\n\n${prefix}<CURSOR>${suffix}` }],
				featureName: 'Ctrl+K', modelSelection: selection,
			})
			requestId = this._llmMessageService.sendLLMMessage({
				...params, messagesType: 'chatMessages', messages, separateSystemMessage, chatMode: null,
				modelSelectionOptions: optionsOfModelSelection['Ctrl+K'][selection.providerName]?.[selection.modelName],
				logging: { loggingName: 'Autocomplete - Chat' },
			})
		}
		else {
			requestId = this._llmMessageService.sendLLMMessage({
				...params, messagesType: 'FIMMessage',
				messages: { prefix: importsAbove(cursor.prefix, prefix) + prefix, suffix, stopTokens: multiline ? ['\n\n\n'] : ['\n'] },
				modelSelectionOptions: optionsOfModelSelection['Autocomplete'][selection.providerName]?.[selection.modelName],
				logging: { loggingName: 'Autocomplete' },
			})
		}
		return request
	}

	private _addChatLatency(ms: number, modelName: string) {
		this._chatLatencies = [...this._chatLatencies, ms].slice(-5)
		const average = this._chatLatencies.reduce((a, b) => a + b, 0) / this._chatLatencies.length
		if (this._chatLatencies.length >= 3 && average > MAX_CHAT_LATENCY_MS) this._pause(`Paused for a minute, because ${modelName} takes ${(average / 1000).toFixed(1)} seconds per suggestion`)
	}

	override dispose() {
		for (const model of [...this._files.keys()]) this._forget(model)
		super.dispose()
	}
}

const chatSystemMessage = (multiline: boolean) => `\
You complete code as the user types. The cursor is at <CURSOR>.
Reply with only the text to insert at the cursor: no code fence, no explanation, and nothing that is already in the file.
${multiline ? 'Write at most the block at the cursor, up to 15 lines.' : 'Complete only the current line.'}`

/** Chat models tend to repeat the line they complete. */
const chatReplyText = (text: string, { before }: CursorContext) => {
	const reply = text.replace(/^\s*```[^\n]*\n/, '').replace(/\n?```\s*$/, '').replace('<CURSOR>', '')
	const line = before.trimStart()
	return line.trim() && reply.trimStart().startsWith(line) ? reply.trimStart().slice(line.length) : reply
}

/** The imports of a long file, which the part that is sent would leave out. */
const importsAbove = (filePrefix: string, sentPrefix: string) => {
	const above = filePrefix.slice(0, filePrefix.length - sentPrefix.length)
	const imports = above.split('\n', 100).filter(line => /^\s*(import\b|from\s+\S+\s+import\b|#include\b|use\s|using\s|package\s|(const|let|var)\s.*=\s*require\()/.test(line)).slice(0, 40)
	return imports.length ? imports.join('\n') + '\n\n' : ''
}

const offsetIn = (text: string, lineNumber: number, column: number): number => {
	let lineStart = 0
	for (let i = 1; i < lineNumber; i += 1) {
		const at = text.indexOf('\n', lineStart)
		if (at === -1) return text.length
		lineStart = at + 1
	}
	return Math.min(lineStart + column - 1, text.length)
}
const positionIn = (text: string, offset: number): Position => {
	const before = text.slice(0, offset)
	return new Position(before.split('\n').length, before.length - before.lastIndexOf('\n'))
}

const isInStringOrComment = (model: ITextModel, position: Position): boolean => {
	if (position.column === 1) return false
	const tokens = model.tokenization.getLineTokens(position.lineNumber)
	const index = tokens.findTokenIndexAtOffset(position.column - 2) // the character before the cursor
	const type = tokens.getStandardTokenType(index)
	if (type === StandardTokenType.Comment) return true
	// right behind the closing quote is not in the string any more
	return type === StandardTokenType.String && !(/["'`]/.test(model.getLineContent(position.lineNumber)[position.column - 2]) && tokens.getEndOffset(index) === position.column - 1 && tokens.getCount() > 1)
}

registerSingleton(ITabCompletionService, TabCompletionService, InstantiationType.Eager)
