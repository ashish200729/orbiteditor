/*---------------------------------------------------------------------------------------------
 *  Copyright 2025 Glass Devtools, Inc. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------------*/

import React from 'react';
import { ToolMessage } from '../../../../../../common/chatThreadServiceTypes.js';
import { BuiltinToolCallParams, BuiltinToolResultType } from '../../../../../../common/toolsServiceTypes.js';

const truncate = (s: string, max: number) => (s.length <= max ? s : s.slice(0, max - 1) + '…');

export type ShellCardStatus = {
	icon: 'success' | 'running' | 'error' | 'background' | 'timeout' | 'pattern' | 'sleep';
	/** The whole story, for the tooltip and screen readers. */
	text: string;
	/** A few characters next to the icon, when the icon alone does not say enough. */
	short?: string;
};

type ShellMessage = ToolMessage<'Shell'> | ToolMessage<'AwaitShell'>;

export const getShellCardTitle = (
	toolName: 'Shell' | 'AwaitShell',
	params: BuiltinToolCallParams['Shell'] | BuiltinToolCallParams['AwaitShell'],
): string => {
	if (toolName === 'Shell') {
		const shellParams = params as BuiltinToolCallParams['Shell'];
		if (shellParams.description?.trim()) return shellParams.description.trim();
		const cmd = shellParams.command.trim();
		if (!cmd) return 'Run command';
		const firstLine = cmd.split('\n')[0]?.trim() ?? cmd;
		return truncate(firstLine, 48);
	}
	const awaitParams = params as BuiltinToolCallParams['AwaitShell'];
	if (awaitParams.pattern) return 'Wait for output pattern';
	if (awaitParams.shellId) return 'Poll shell output';
	return 'Await';
};

export const getShellCardMetaTags = (
	toolName: 'Shell' | 'AwaitShell',
	params: BuiltinToolCallParams['Shell'] | BuiltinToolCallParams['AwaitShell'],
): string[] => {
	const tags: string[] = [];
	if (toolName === 'Shell') {
		const shellParams = params as BuiltinToolCallParams['Shell'];
		// blockUntilMs is a timeout *budget*, not measured duration. Showing "30s"
		// made every default Shell look like it ran for 30 seconds (or timed out).
		if (shellParams.blockUntilMs === 0) tags.push('bg');
		if (shellParams.notifyOnOutput) tags.push('notify');
	} else {
		const awaitParams = params as BuiltinToolCallParams['AwaitShell'];
		if (awaitParams.shellId) tags.push('poll');
		else tags.push('sleep');
		if (awaitParams.pattern) tags.push('pattern');
		if (awaitParams.blockUntilMs === 0) tags.push('now');
	}
	return tags;
};

export const getShellCardCommandLine = (
	toolName: 'Shell' | 'AwaitShell',
	params: BuiltinToolCallParams['Shell'] | BuiltinToolCallParams['AwaitShell'],
): string | null => {
	if (toolName === 'Shell') {
		const shellParams = params as BuiltinToolCallParams['Shell'];
		return shellParams.command?.trim() || null;
	}
	const awaitParams = params as BuiltinToolCallParams['AwaitShell'];
	if (awaitParams.pattern && awaitParams.shellId) {
		return `# await pattern: ${awaitParams.pattern}`;
	}
	if (awaitParams.shellId) {
		return `# await shell_id=${awaitParams.shellId.slice(0, 8)}…`;
	}
	return `# await ${awaitParams.blockUntilMs}ms`;
};

export const formatShellToolErrorResult = (result: unknown): string => {
	if (typeof result === 'string') {
		return result || 'Command failed';
	}
	if (result && typeof result === 'object' && 'kind' in result) {
		const structured = result as BuiltinToolResultType['Shell'] | BuiltinToolResultType['AwaitShell'];
		if (structured.kind === 'done') {
			const output = structured.result?.trim();
			const exitCode = 'exitCode' in structured ? structured.exitCode : undefined;
			if (output) {
				return exitCode !== undefined ? `${output}\n(exit code ${exitCode})` : output;
			}
			return exitCode !== undefined ? `Command failed (exit code ${exitCode})` : 'Command failed';
		}
		if (structured.kind === 'timeout') {
			const elapsed = 'runningForMs' in structured ? structured.runningForMs : structured.elapsedMs;
			return structured.result?.trim()
				|| `Command timed out after ${elapsed ?? 0}ms`;
		}
		if (structured.kind === 'notfound') {
			return structured.error ?? 'Shell not found';
		}
	}
	return 'Command failed';
};

export const getShellCardOutput = (
	toolMessage: Exclude<ShellMessage, { type: 'invalid_params' | 'tool_request' }>,
	liveOutput: string,
	resultString: string,
): string => {
	switch (toolMessage.type) {
		case 'tool_error': return formatShellToolErrorResult(toolMessage.result);
		case 'rejected': return '';
		// Remote turns have no local terminal to read, so their output is in the message.
		case 'running_now': return liveOutput || toolMessage.content || '';
		case 'success': return resultString;
	}
};

const formatDuration = (ms: number): string => ms < 1000 ? `${ms}ms` : ms < 60_000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.round(ms / 60_000)}m`;

const finishedStatus = (exitCode: number | undefined, durationMs: number | undefined): ShellCardStatus => {
	const duration = durationMs === undefined ? '' : ` in ${formatDuration(durationMs)}`;
	return exitCode
		? { icon: 'error', text: `Exit code ${exitCode}${duration}`, short: `exit ${exitCode}` }
		: { icon: 'success', text: `Finished${duration}` };
};

export const getShellCardStatus = (toolMessage: Exclude<ShellMessage, { type: 'invalid_params' | 'tool_request' }>): ShellCardStatus => {
	switch (toolMessage.type) {
		case 'running_now': return { icon: 'running', text: toolMessage.name === 'Shell' ? 'Running' : 'Waiting' };
		case 'tool_error': return { icon: 'error', text: 'The command failed' };
		case 'rejected': return { icon: 'error', text: 'Skipped' };
		case 'success': break;
	}
	if (toolMessage.name === 'Shell') {
		const { kind, exitCode, durationMs, elapsedMs = 0, pid } = toolMessage.result;
		switch (kind) {
			case 'backgrounded': return { icon: 'background', text: `Running in the background${pid ? `, process ${pid}` : ''}` };
			case 'done': return finishedStatus(exitCode, durationMs);
			case 'timeout': return { icon: 'timeout', text: `Still running after ${formatDuration(elapsedMs)}`, short: formatDuration(elapsedMs) };
		}
	}
	const { kind, exitCode, runningForMs, matchedPattern, error } = toolMessage.result;
	const elapsed = formatDuration(runningForMs);
	if (kind === 'notfound') {
		return { icon: 'error', text: error ?? 'That shell no longer exists' };
	}
	if (kind === 'backgrounded') {
		return { icon: 'background', text: `Left running in the background after ${elapsed}` };
	}
	if (matchedPattern) {
		return { icon: 'pattern', text: `Saw the expected output after ${elapsed}` };
	}
	if (kind === 'done') {
		return finishedStatus(exitCode, runningForMs);
	}
	return toolMessage.params.shellId
		? { icon: 'timeout', text: `Still running after ${elapsed}`, short: elapsed }
		: { icon: 'sleep', text: `Waited ${elapsed}` };
};

/** Lightweight shell syntax highlighting for the command line */
export const ShellCommandHighlight = ({ command }: { command: string }) => {
	const parts: React.ReactNode[] = [];
	const tokenRe = /(\s+|&&|\|\||\||;|>>?|\$[A-Za-z_][A-Za-z0-9_]*|"[^"]*"|'[^']*'|\S+)/g;
	let match: RegExpExecArray | null;
	let i = 0;
	while ((match = tokenRe.exec(command)) !== null) {
		const token = match[0];
		const key = `t-${i++}`;
		if (/^\s+$/.test(token)) {
			parts.push(token);
			continue;
		}
		if (/^(cd|export|npm|node|yarn|pnpm|bun|python|python3|go|cargo|make|git|docker|kubectl|curl|wget|echo|sleep|cat|ls|mkdir|rm|cp|mv|grep|rg|find|tail|head|chmod|bash|sh|zsh)$/.test(token)) {
			parts.push(<span key={key} style={{ color: 'var(--vscode-charts-blue)' }}>{token}</span>);
		} else if (/^(&&|\|\||\||;|>>?)$/.test(token)) {
			parts.push(<span key={key} className="opacity-60">{token}</span>);
		} else if (/^["']/.test(token)) {
			parts.push(<span key={key} style={{ color: 'var(--vscode-charts-green)' }}>{token}</span>);
		} else if (/^\$/.test(token)) {
			parts.push(<span key={key} style={{ color: 'var(--vscode-charts-purple)' }}>{token}</span>);
		} else if (/^-?\d+$/.test(token)) {
			parts.push(<span key={key} style={{ color: 'var(--vscode-charts-purple)' }}>{token}</span>);
		} else {
			parts.push(<span key={key}>{token}</span>);
		}
	}
	return <>{parts}</>;
};

/** Color codes and cursor moves, which only a terminal can act on. */
// eslint-disable-next-line no-control-regex
const ANSI_RE = /\u001b(?:\[[0-9;?]*[ -/]*[@-~]|\][^\u0007\u001b]*(?:\u0007|\u001b\\)|[@-_])/g;
export const stripAnsi = (text: string): string => text.replace(ANSI_RE, '').replace(/\r+\n/g, '\n').replace(/^.*\r(?!\n)/gm, '');

export const shellOutputTone = (line: string): 'success' | 'error' | 'warning' | undefined => {
	if (/\b(error|failed|failure|fatal|exception)\b/i.test(line) && !/\b(0|no) (errors?|failed|failures)\b/i.test(line)) {
		return 'error';
	}
	if (/\bwarn(ing)?\b/i.test(line)) {
		return 'warning';
	}
	return /[\u2705\u2714\u2713]|\bpass(ed|ing)\b|\bsuccess(ful|fully)?\b/i.test(line) ? 'success' : undefined;
};
