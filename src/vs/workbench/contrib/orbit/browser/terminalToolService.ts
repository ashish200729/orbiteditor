/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import { DeferredPromise, raceTimeout, timeout } from '../../../../base/common/async.js';
import { Disposable, IDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { isEqual } from '../../../../base/common/extpath.js';
import { isLinux, isWindows } from '../../../../base/common/platform.js';
import { URI } from '../../../../base/common/uri.js';
import { registerSingleton, InstantiationType } from '../../../../platform/instantiation/common/extensions.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { IMainProcessService } from '../../../../platform/ipc/common/mainProcessService.js';
import { TerminalCapability } from '../../../../platform/terminal/common/capabilities/capabilities.js';
import { ITerminalEnvironment, TerminalLocation } from '../../../../platform/terminal/common/terminal.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { IWorkbenchEnvironmentService } from '../../../services/environment/common/environmentService.js';
import { ITerminalService, ITerminalInstance } from '../../terminal/browser/terminal.js';
import { MAX_TERMINAL_CHARS } from '../common/prompt/prompts.js';
import { HeadTailBuffer, looksLikeInteractivePrompt, renderTerminalOutput, ShellMark, ShellMarkParser, toSingleLineCommand } from '../common/shellOutput.js';
import { PROCESS_TREE_CHANNEL, validateShellRegexPattern } from '../common/shellToolHelpers.js';
import { assertNoWorkspaceSymlinkTraversal } from '../common/agentPathSecurity.js';

export type ShellRunResult = {
	kind: 'done' | 'timeout' | 'backgrounded';
	result?: string;
	/** Undefined when the shell does not report exit codes. */
	exitCode?: number;
	shellId: string;
	durationMs?: number;
	elapsedMs?: number;
	pid?: number;
};

export type AwaitShellResult = {
	kind: 'done' | 'timeout' | 'backgrounded' | 'notfound';
	result?: string;
	exitCode?: number;
	runningForMs: number;
	matchedPattern?: boolean;
	error?: string;
};

type NotifyWatcher = {
	pattern: RegExp;
	debounceMs: number;
	onMatch: (matchedText: string) => void;
	lastFiredAt: number;
	timer: ReturnType<typeof setTimeout> | null;
	lastMatchedText: string;
};

/** One visible terminal. It runs one command at a time and is reused when idle. */
type AgentTerminal = {
	instance: ITerminalInstance;
	threadId: string | null;
	/** Where the shell is now, as far as it reports it. */
	cwd: string | null;
	/** Commands without a working_directory share this terminal, so that `cd` lasts. */
	isDefault: boolean;
	parser: ShellMarkParser;
	/** Settles when the shell shows its first prompt, or when it turns out not to report prompts. */
	ready: DeferredPromise<void>;
	reportsCommands: boolean;
	run: ShellRun | undefined;
	lastUsedAt: number;
	disposed: boolean;
};

/** One command. Its id is what the model and the chat UI call `shell_id`. */
type ShellRun = {
	id: string;
	terminal: AgentTerminal;
	state: 'pending' | 'running' | 'finished';
	exitCode: number | undefined;
	output: HeadTailBuffer;
	/** Text between dispatch and execution: normally the echoed command, but also syntax errors. */
	preamble: string;
	/** Marks of the shell are ignored until the command has been sent. */
	dispatched: boolean;
	continuationTimer: ReturnType<typeof setTimeout> | undefined;
	finished: DeferredPromise<void>;
	/** Ends a blocking wait early while the command keeps running. */
	release: DeferredPromise<void>;
	canceled: boolean;
	lastDataAt: number;
	watchers: NotifyWatcher[];
	onData: Set<() => void>;
};

export interface ITerminalToolService {
	readonly _serviceBrand: undefined;

	/** Open a terminal for one command that is not tied to an idle terminal of a thread. */
	createShell(opts: { shellId: string; workingDirectory: string | null; threadId?: string | null }): Promise<{ shellId: string; pid: number | null }>;
	/** Reserve a terminal for one command of a thread. `workingDirectory: null` continues where the thread's last such command left off. */
	getOrCreateShellForThread(opts: { threadId: string; proposedShellId: string; workingDirectory: string | null; defaultDirectory: string | null }): Promise<{ shellId: string; pid: number | null }>;
	killShell(shellId: string): Promise<void>;
	killShellsForThread(threadId: string): Promise<void>;
	/** Stop the command: Ctrl+C first, then end its whole process tree if it does not react. */
	interruptShell(shellId: string): void;
	/** Commands that are still running. */
	listShellIds(): string[];
	listShellIdsForThread(threadId: string): string[];

	runShell(shellId: string, command: string, opts: { blockUntilMs: number }): Promise<ShellRunResult>;
	awaitShell(shellId: string | null, threadId: string | null, opts: { blockUntilMs: number; pattern: string | null; kill?: boolean }): Promise<AwaitShellResult>;

	/** Output of the command so far. */
	readShell(shellId: string): Promise<string>;
	focusShell(shellId: string): Promise<void>;
	/** Release a blocking runShell/awaitShell wait early (command keeps running). */
	releaseShellWait(shellId: string | null | undefined): void;

	addNotifyWatcher(shellId: string, w: { pattern: string; debounceMs: number; reason: string; onMatch: (m: string) => void }): IDisposable;
}

export const ITerminalToolService = createDecorator<ITerminalToolService>('TerminalToolService');

const TERMINAL_NAME = 'Orbit Agent';
const MAX_IDLE_TERMINALS_PER_THREAD = 2;
const MAX_REMEMBERED_RUNS = 50;
const HALF_BUFFER_CHARS = 200_000;
const PATTERN_WINDOW_CHARS = 32_768;
/** A shell that has not reported anything by then has no shell integration. */
const INTEGRATION_WAIT_MS = 5_000;
const FIRST_PROMPT_WAIT_MS = 15_000;
const INTERRUPT_GRACE_MS = 2_500;
/** A command that asked a question and then stayed silent this long is waiting for an answer that nobody can give. */
const QUESTION_QUIET_MS = 8_000;

/** Nobody can page or answer questions in these terminals. */
const NON_INTERACTIVE_ENV: ITerminalEnvironment = {
	PAGER: 'cat',
	GIT_PAGER: 'cat',
	GH_PAGER: 'cat',
	MANPAGER: 'cat',
	SYSTEMD_PAGER: 'cat',
	AWS_PAGER: '',
	GIT_EDITOR: 'true',
	GIT_TERMINAL_PROMPT: '0',
	DEBIAN_FRONTEND: 'noninteractive',
	PIP_NO_INPUT: '1',
};

export class TerminalToolService extends Disposable implements ITerminalToolService {
	readonly _serviceBrand: undefined;

	private readonly terminals = new Set<AgentTerminal>();
	private readonly runs = new Map<string, ShellRun>();
	private sleepRelease: (() => void) | undefined;

	constructor(
		@ITerminalService private readonly terminalService: ITerminalService,
		@IWorkspaceContextService private readonly workspaceContextService: IWorkspaceContextService,
		@IFileService private readonly fileService: IFileService,
		@IMainProcessService private readonly mainProcessService: IMainProcessService,
		@IWorkbenchEnvironmentService private readonly environmentService: IWorkbenchEnvironmentService,
	) {
		super();
		const folder = this._defaultCwdUri();
		if (folder) void this._cleanupLegacyShellOutputFiles(folder);
	}

	// ---- lookup --------------------------------------------------------------------------

	private _runningIds(filter: (run: ShellRun) => boolean): string[] {
		return [...this.runs.values()].filter(run => run.state !== 'finished' && filter(run)).map(run => run.id);
	}
	listShellIds(): string[] { return this._runningIds(() => true); }
	listShellIdsForThread(threadId: string): string[] { return this._runningIds(run => run.terminal.threadId === threadId); }

	/**
	 * Uses the IDE workspace only: agent and thread shells get their directory from ToolsService. Preferring
	 * the Agents window's project here would leak its directory into the main window's "Run in terminal".
	 */
	private _defaultCwdUri(): URI | undefined {
		return this.workspaceContextService.getWorkspace().folders[0]?.uri;
	}

	// ---- terminals -----------------------------------------------------------------------

	private async _createTerminal(opts: { threadId: string | null; cwd: string | null; isDefault: boolean }): Promise<AgentTerminal> {
		await this.terminalService.whenConnected;
		const cwd = opts.cwd ?? this._defaultCwdUri();
		if (!cwd) {
			throw new Error('Select a workspace to run shell commands. Use the workspace picker in the Agents window, or open a folder in the IDE.');
		}
		const instance = await this.terminalService.createTerminal({
			cwd,
			location: TerminalLocation.Panel,
			// Transient: a window reload must not bring back terminals that no chat knows about.
			config: { name: TERMINAL_NAME, forceShellIntegration: true, isTransient: true, env: NON_INTERACTIVE_ENV },
			skipContributedProfileCheck: true,
		});
		const terminal: AgentTerminal = {
			instance,
			threadId: opts.threadId,
			cwd: opts.cwd ?? this._defaultCwdUri()?.fsPath ?? null,
			isDefault: opts.isDefault,
			parser: new ShellMarkParser(),
			ready: new DeferredPromise(),
			reportsCommands: false,
			run: undefined,
			lastUsedAt: Date.now(),
			disposed: false,
		};
		this.terminals.add(terminal);

		const onData = instance.onData(data => {
			for (const mark of terminal.parser.push(data)) { this._onMark(terminal, mark); }
		});
		const onExit = instance.onExit(exit => this._onTerminalGone(terminal, typeof exit === 'number' ? exit : undefined));
		const onDisposed = instance.onDisposed(() => {
			onData.dispose(); onExit.dispose(); onDisposed.dispose();
			this._onTerminalGone(terminal, instance.exitCode);
		});

		setTimeout(() => {
			if (!terminal.parser.hasIntegration) { terminal.ready.complete(); }
		}, INTEGRATION_WAIT_MS);
		setTimeout(() => terminal.ready.complete(), FIRST_PROMPT_WAIT_MS);
		return terminal;
	}

	private _onTerminalGone(terminal: AgentTerminal, exitCode: number | undefined): void {
		if (terminal.disposed) { return; }
		terminal.disposed = true;
		this.terminals.delete(terminal);
		terminal.ready.complete();
		if (terminal.run) { this._finish(terminal.run, exitCode); }
	}

	private _onMark(terminal: AgentTerminal, mark: ShellMark): void {
		const run = terminal.run;
		switch (mark.type) {
			case 'cwd':
				terminal.cwd = mark.cwd;
				return;
			case 'promptReady':
				terminal.reportsCommands = true;
				terminal.ready.complete();
				return;
		}
		if (!run?.dispatched) { return; }
		switch (mark.type) {
			case 'data':
				run.lastDataAt = Date.now();
				if (run.state === 'running') {
					run.output.push(mark.data);
				} else {
					run.preamble = (run.preamble + mark.data).slice(-8_000);
				}
				this._runNotifyWatchers(run);
				run.onData.forEach(listener => listener());
				return;
			case 'executed':
				clearTimeout(run.continuationTimer);
				run.state = 'running';
				return;
			case 'finished':
				if (!run.canceled && mark.exitCode === undefined) {
					// Nothing ran. The shell printed a syntax error, or the command was only a comment.
					const message = renderTerminalOutput(run.preamble.slice(run.preamble.lastIndexOf('\x1b[?2004l') + 1).replace(/^\[\?2004l/, ''));
					run.output.push(message);
					this._finish(run, message ? 2 : 0);
					return;
				}
				this._finish(run, mark.exitCode);
				return;
			case 'continuation':
				run.continuationTimer ??= setTimeout(() => {
					if (run.state !== 'pending') { return; }
					run.canceled = true;
					run.output.push('The command was not run: the shell is waiting for the rest of it. A quote, bracket or heredoc is not closed.');
					void terminal.instance.sendText('\x03', false);
					this._finish(run, 2);
				}, 1_000);
				return;
		}
	}

	private _isIdle(terminal: AgentTerminal): boolean {
		return !terminal.disposed && !terminal.run;
	}

	private _disposeTerminal(terminal: AgentTerminal): void {
		const pid = terminal.instance.processId;
		const wasBusy = !!terminal.run;
		this._onTerminalGone(terminal, undefined);
		if (!wasBusy || !pid || this.environmentService.remoteAuthority) { // remote processes are not ours to list
			terminal.instance.dispose();
			return;
		}
		// A busy terminal may run programs, or be a shell, that ignores the hang-up signal. End its children while
		// they can still be found through it, close it, then make sure that the shell itself is gone.
		const processes = this.mainProcessService.getChannel(PROCESS_TREE_CHANNEL);
		void (async () => {
			await raceTimeout(processes.call('killChildren', pid), 5_000).catch(() => { /* closing the terminal is the fallback */ });
			terminal.instance.dispose();
			await timeout(500);
			await processes.call('kill', pid).catch(() => { /* already gone */ });
		})();
	}

	private _pruneIdleTerminals(threadId: string | null): void {
		if (threadId === null) { return; } // opened by the user from a code block
		const idle = [...this.terminals].filter(terminal => terminal.threadId === threadId && this._isIdle(terminal)).sort((a, b) => b.lastUsedAt - a.lastUsedAt);
		for (const terminal of idle.slice(MAX_IDLE_TERMINALS_PER_THREAD)) { this._disposeTerminal(terminal); }
	}

	// ---- runs ----------------------------------------------------------------------------

	private _reserve(terminal: AgentTerminal, id: string): ShellRun {
		const run: ShellRun = {
			id, terminal, state: 'pending', exitCode: undefined, output: new HeadTailBuffer(HALF_BUFFER_CHARS), preamble: '', dispatched: false, continuationTimer: undefined,
			finished: new DeferredPromise(), release: new DeferredPromise(), canceled: false, lastDataAt: Date.now(), watchers: [], onData: new Set(),
		};
		terminal.run = run;
		terminal.lastUsedAt = Date.now();
		this.runs.set(id, run);
		for (const [oldId, old] of this.runs) {
			if (this.runs.size <= MAX_REMEMBERED_RUNS) { break; }
			if (old.state === 'finished') { this.runs.delete(oldId); }
		}
		return run;
	}

	private _finish(run: ShellRun, exitCode: number | undefined): void {
		if (run.state === 'finished') { return; }
		run.state = 'finished';
		run.exitCode = exitCode;
		clearTimeout(run.continuationTimer);
		for (const watcher of run.watchers) {
			if (watcher.timer) { this._checkWatcher(run, watcher); } // output that arrived just before the end
		}
		run.watchers = [];
		if (run.terminal.run === run) {
			run.terminal.run = undefined;
			run.terminal.lastUsedAt = Date.now();
		}
		run.finished.complete();
		this._pruneIdleTerminals(run.terminal.threadId);
	}

	createShell: ITerminalToolService['createShell'] = async ({ shellId, workingDirectory, threadId }) => {
		const terminal = await this._createTerminal({ threadId: threadId ?? null, cwd: workingDirectory, isDefault: false });
		this._reserve(terminal, shellId);
		return { shellId, pid: terminal.instance.processId ?? null };
	};

	getOrCreateShellForThread: ITerminalToolService['getOrCreateShellForThread'] = async ({ threadId, proposedShellId, workingDirectory, defaultDirectory }) => {
		// The directory of a running shell cannot be changed from outside, and `cd <model path> && ...` would
		// put untrusted text into the command. So reuse a shell that is already there, or open a new one there.
		const idle = [...this.terminals].filter(terminal => terminal.threadId === threadId && this._isIdle(terminal));
		const reusable = workingDirectory === null
			? idle.find(terminal => terminal.isDefault)
			: idle.find(terminal => terminal.cwd !== null && isEqual(terminal.cwd, workingDirectory, !isLinux));
		if (reusable) {
			this._reserve(reusable, proposedShellId);
			return { shellId: proposedShellId, pid: reusable.instance.processId ?? null };
		}
		const terminal = await this._createTerminal({ threadId, cwd: workingDirectory ?? defaultDirectory, isDefault: workingDirectory === null });
		this._reserve(terminal, proposedShellId);
		return { shellId: proposedShellId, pid: terminal.instance.processId ?? null };
	};

	private async _dispatch(run: ShellRun, command: string): Promise<void> {
		const { terminal } = run;
		await terminal.ready.p;
		if (terminal.disposed || run.state === 'finished') { return; }
		const supportsPaste = !!terminal.instance.xterm?.raw.modes.bracketedPasteMode;
		const text = command.trimEnd();
		run.dispatched = true;
		run.lastDataAt = Date.now();
		if (!terminal.reportsCommands) { run.state = 'running'; }
		// Pasting keeps a multi-line command in one piece and stops tabs from triggering completion.
		await terminal.instance.sendText(supportsPaste ? text : toSingleLineCommand(text, terminal.instance.shellType), true, supportsPaste);
		if (!terminal.reportsCommands) { this._finishWhenPromptReturns(run); }
	}

	/** For shells without shell integration: the command is over when output stops at something that looks like a prompt. */
	private _finishWhenPromptReturns(run: ShellRun): void {
		const interval = setInterval(() => {
			if (run.state === 'finished') {
				clearInterval(interval);
				return;
			}
			if (Date.now() - run.lastDataAt < 600) { return; }
			const lines = run.output.render(MAX_TERMINAL_CHARS).split('\n');
			const lastLine = lines[lines.length - 1];
			if (lines.length > 1 && lastLine.length < 120 && /[$#%>❯]\s*$/.test(lastLine)) {
				clearInterval(interval);
				this._finish(run, undefined);
			}
		}, 200);
	}

	runShell: ITerminalToolService['runShell'] = async (shellId, command, { blockUntilMs }) => {
		const run = this.runs.get(shellId);
		if (!run) { throw new Error(`Shell with ID ${shellId} does not exist.`); }
		const startedAt = Date.now();
		const dispatched = this._dispatch(run, command);
		if (blockUntilMs === 0) {
			await dispatched;
			return { kind: 'backgrounded', shellId, pid: run.terminal.instance.processId };
		}
		dispatched.catch(() => this._finish(run, undefined));

		const outcome = await this._wait(run, blockUntilMs);
		const durationMs = Date.now() - startedAt;
		const result = await this.readShell(shellId);
		const pid = run.terminal.instance.processId;
		switch (outcome) {
			case 'finished': return { kind: 'done', result, exitCode: run.exitCode, shellId, durationMs, pid };
			case 'released': return { kind: 'backgrounded', result, shellId, durationMs, pid };
			default: return { kind: 'timeout', result, shellId, durationMs, elapsedMs: durationMs, pid };
		}
	};

	/** Wait for the command to finish, for `pattern`, for the user to release it, or for the deadline. */
	private async _wait(run: ShellRun, blockUntilMs: number, pattern?: RegExp): Promise<'finished' | 'released' | 'matched' | 'timeout'> {
		if (run.state === 'finished') { return 'finished'; }
		if (run.release.isSettled) { run.release = new DeferredPromise(); }
		return new Promise(resolve => {
			const done = (outcome: 'finished' | 'released' | 'matched' | 'timeout') => {
				clearTimeout(deadline);
				clearInterval(question);
				run.onData.delete(check);
				resolve(outcome);
			};
			const check = () => {
				if (pattern && this._match(run, pattern)) { done('matched'); }
			};
			const deadline = setTimeout(() => done('timeout'), blockUntilMs);
			const question = setInterval(() => {
				if (run.state === 'running' && Date.now() - run.lastDataAt > QUESTION_QUIET_MS && looksLikeInteractivePrompt(renderTerminalOutput(run.output.recent(2_000)))) { done('timeout'); }
			}, 1_000);
			run.finished.p.then(() => done('finished'));
			run.release.p.then(() => done('released'));
			run.onData.add(check);
			check();
		});
	}

	awaitShell: ITerminalToolService['awaitShell'] = async (shellId, threadId, { blockUntilMs, pattern, kill }) => {
		const start = Date.now();
		if (!shellId) {
			// Sleep-only mode (matches Cursor's Await contract).
			await new Promise<void>(resolve => {
				const timer = setTimeout(resolve, blockUntilMs);
				this.sleepRelease = () => { clearTimeout(timer); resolve(); };
			});
			this.sleepRelease = undefined;
			return { kind: 'timeout', result: '', runningForMs: Date.now() - start, matchedPattern: false };
		}

		const run = this.runs.get(shellId);
		if (!run || !threadId || run.terminal.threadId !== threadId) {
			return { kind: 'notfound', error: `Shell with id "${shellId}" does not exist.`, runningForMs: 0 };
		}
		let regex: RegExp | undefined;
		if (pattern) {
			validateShellRegexPattern('pattern', pattern);
			regex = new RegExp(pattern, 'm');
		}
		if (kill) {
			this.interruptShell(shellId);
			await raceTimeout(run.finished.p, INTERRUPT_GRACE_MS + 6_000);
		}

		const outcome = await this._wait(run, blockUntilMs, regex);
		const result = await this.readShell(shellId);
		const runningForMs = Date.now() - start;
		switch (outcome) {
			case 'finished': return { kind: 'done', result, exitCode: run.exitCode, runningForMs, matchedPattern: !!regex && !!this._match(run, regex) };
			case 'released': return { kind: 'backgrounded', result, runningForMs };
			default: return { kind: 'timeout', result, runningForMs, matchedPattern: outcome === 'matched' };
		}
	};

	readShell: ITerminalToolService['readShell'] = async (shellId) => {
		const run = this.runs.get(shellId);
		if (!run) { throw new Error(`Read Shell: Shell with ID ${shellId} does not exist.`); }
		// Never write raw output into the repository: commands often print credentials.
		if (isWindows && run.state === 'finished' && !run.terminal.disposed) {
			// ConPTY repaints the screen with absolute cursor moves, which only a real terminal can follow.
			const command = run.terminal.instance.capabilities.get(TerminalCapability.CommandDetection)?.commands.at(-1);
			const text = run.terminal.run === undefined ? command?.getOutput() : undefined;
			if (text) { return text.length <= MAX_TERMINAL_CHARS ? text.trimEnd() : run.output.render(MAX_TERMINAL_CHARS); }
		}
		return run.output.render(MAX_TERMINAL_CHARS);
	};

	// ---- control -------------------------------------------------------------------------

	releaseShellWait(shellId: string | null | undefined): void {
		if (shellId) {
			this.runs.get(shellId)?.release.complete();
		} else {
			this.sleepRelease?.();
		}
	}

	interruptShell(shellId: string): void {
		const run = this.runs.get(shellId);
		if (!run || run.state === 'finished' || run.canceled) { return; }
		run.canceled = true;
		if (!run.dispatched) {
			this._finish(run, undefined); // the command has not been sent and never will be
			return;
		}
		void (async () => {
			for (let attempt = 0; attempt < 2 && run.state !== 'finished'; attempt++) {
				await run.terminal.instance.sendText('\x03', false);
				await raceTimeout(run.finished.p, INTERRUPT_GRACE_MS / 2);
			}
			if (run.state !== 'finished') { this._disposeTerminal(run.terminal); }
		})();
	}

	async killShell(shellId: string): Promise<void> {
		const run = this.runs.get(shellId);
		if (run && !run.terminal.disposed) { this._disposeTerminal(run.terminal); }
	}

	async killShellsForThread(threadId: string): Promise<void> {
		for (const terminal of [...this.terminals]) {
			if (terminal.threadId === threadId) { this._disposeTerminal(terminal); }
		}
		for (const [id, run] of this.runs) {
			if (run.terminal.threadId === threadId) { this.runs.delete(id); }
		}
	}

	focusShell: ITerminalToolService['focusShell'] = async (shellId) => {
		const terminal = this.runs.get(shellId)?.terminal;
		if (!terminal || terminal.disposed) { return; }
		this.terminalService.setActiveInstance(terminal.instance);
		await this.terminalService.focusActiveInstance();
	};

	// ---- pattern matching ----------------------------------------------------------------

	private _match(run: ShellRun, pattern: RegExp): RegExpExecArray | null {
		// Validation admits only linear-time patterns. The window bounds the work for chatty commands.
		return pattern.exec(renderTerminalOutput(run.output.recent(PATTERN_WINDOW_CHARS)));
	}

	private _runNotifyWatchers(run: ShellRun): void {
		for (const watcher of run.watchers) {
			// One check per 250ms, not one per chunk.
			watcher.timer ??= setTimeout(() => this._checkWatcher(run, watcher), 250);
		}
	}

	private _checkWatcher(run: ShellRun, watcher: NotifyWatcher): void {
		if (watcher.timer) { clearTimeout(watcher.timer); }
		watcher.timer = null;
		const match = this._match(run, watcher.pattern);
		if (!match || Date.now() - watcher.lastFiredAt < watcher.debounceMs || match[0] === watcher.lastMatchedText) { return; }
		watcher.lastFiredAt = Date.now();
		watcher.lastMatchedText = match[0];
		watcher.onMatch(match[0]);
	}

	addNotifyWatcher: ITerminalToolService['addNotifyWatcher'] = (shellId, w) => {
		const run = this.runs.get(shellId);
		if (!run) { return Disposable.None; }
		validateShellRegexPattern('notify_on_output.pattern', w.pattern);
		const watcher: NotifyWatcher = { pattern: new RegExp(w.pattern, 'm'), debounceMs: w.debounceMs, onMatch: w.onMatch, lastFiredAt: 0, timer: null, lastMatchedText: '' };
		run.watchers.push(watcher);
		return toDisposable(() => {
			if (watcher.timer) { clearTimeout(watcher.timer); }
			run.watchers = run.watchers.filter(other => other !== watcher);
		});
	};

	/** Best-effort migration cleanup for plaintext files written by older builds. */
	private async _cleanupLegacyShellOutputFiles(folder: URI): Promise<void> {
		await timeout(5_000); // not worth slowing down startup
		const historyDir = URI.joinPath(folder, '.orbit', 'history');
		try {
			await assertNoWorkspaceSymlinkTraversal(historyDir, [folder], uri => this.fileService.stat(uri));
			const stat = await this.fileService.resolve(historyDir);
			for (const child of stat.children ?? []) {
				if (/^shell-output-\d+\.log$/.test(child.name)) {
					await assertNoWorkspaceSymlinkTraversal(child.resource, [folder], uri => this.fileService.stat(uri));
					await this.fileService.del(child.resource).catch(() => { /* best-effort */ });
				}
			}
		} catch { /* directory is normally absent */ }
	}

	override dispose(): void {
		for (const terminal of [...this.terminals]) { this._onTerminalGone(terminal, undefined); }
		super.dispose();
	}
}

registerSingleton(ITerminalToolService, TerminalToolService, InstantiationType.Delayed);
