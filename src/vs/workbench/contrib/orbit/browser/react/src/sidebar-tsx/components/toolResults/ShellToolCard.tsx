/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronRight, CircleAlert, Clock, Square, SquareTerminal, Zap } from 'lucide-react';
import { ToolMessage } from '../../../../../../common/chatThreadServiceTypes.js';
import { useAccessor } from '../../../util/services.js';
import { useStreamSelector } from '../../hooks/useStreamSelector.js';
import { EditToolCardWrapper } from '../editTool/EditToolCardWrapper.js';
import { TextShimmer } from '../../../util/TextShimmer.js';
import { CopyButton } from '../../../markdown/ApplyBlockHoverButtons.js';
import { IconAction } from '../../../markdown/IconAction.js';
import {
	getShellCardCommandLine,
	getShellCardMetaTags,
	getShellCardOutput,
	getShellCardStatus,
	getShellCardTitle,
	ShellCardStatus,
	ShellCommandHighlight,
	shellOutputTone,
	formatShellToolErrorResult,
	stripAnsi,
} from './shellToolCardHelpers.js';
import { useIsReadOnlyChat } from '../../contexts/ReadOnlyChatContext.js';
import { CollapsibleSection } from '../wrappers/CollapsibleSection.js';

type SettledShellMessage = Exclude<ToolMessage<'Shell'> | ToolMessage<'AwaitShell'>, { type: 'invalid_params' | 'tool_request' }>;

type ShellToolCardProps = {
	toolMessage: Exclude<ToolMessage<'Shell'> | ToolMessage<'AwaitShell'>, { type: 'invalid_params' }>;
	threadId: string;
};

/** More output than this is not drawn. The terminal has all of it. */
const MAX_OUTPUT_LINES = 400;

const STATUS_ICONS = {
	success: [Check, 'var(--vscode-charts-green)'],
	error: [CircleAlert, 'var(--vscode-charts-red)'],
	background: [Zap, 'var(--vscode-charts-yellow)'],
	timeout: [Clock, 'var(--vscode-charts-yellow)'],
	sleep: [Clock, 'var(--vscode-charts-yellow)'],
	pattern: [Check, 'var(--vscode-charts-blue)'],
} as const;

const ShellStatus = ({ status }: { status: ShellCardStatus | null }) => {
	if (!status || status.icon === 'running') {
		return null;
	}
	const [Icon, color] = STATUS_ICONS[status.icon];
	return (
		<span
			className='@@ot-shell-status'
			style={{ color }}
			role='img'
			aria-label={status.text}
			data-tooltip-id='void-tooltip'
			data-tooltip-content={status.text}
			data-tooltip-place='top'
		>
			{status.short}
			<Icon size={13} strokeWidth={2} aria-hidden />
		</span>
	);
};

const ShellWaitingFooter = ({
	waitingCount,
	onRunInBackground,
}: {
	waitingCount: number;
	onRunInBackground: () => void;
}) => (
	<div className="flex items-center gap-1.5 mt-1 px-0.5 text-xs text-void-fg-4">
		<span className='truncate'>
			Waiting for {waitingCount} command{waitingCount === 1 ? '' : 's'} to finish
		</span>
		<button type="button" className='@@ot-text-action' onClick={onRunInBackground}>
			Run in background
		</button>
	</div>
);

const ShellOutput = ({ command, output, isError, isRunning }: { command: string | null; output: string; isError: boolean; isRunning: boolean }) => {
	const viewportRef = useRef<HTMLPreElement>(null);
	const isAtEndRef = useRef(true);
	const lines = useMemo(() => {
		const all = stripAnsi(output).trimEnd().split('\n');
		return all.length > MAX_OUTPUT_LINES ? all.slice(-MAX_OUTPUT_LINES) : all;
	}, [output]);

	useLayoutEffect(() => {
		const viewport = viewportRef.current;
		if (viewport && isRunning && isAtEndRef.current) {
			viewport.scrollTop = viewport.scrollHeight;
		}
	}, [lines, isRunning]);

	return (
		<pre
			ref={viewportRef}
			className='@@ot-shell-output'
			tabIndex={0}
			aria-label='Command output'
			onScroll={event => {
				const { scrollTop, scrollHeight, clientHeight } = event.currentTarget;
				isAtEndRef.current = scrollHeight - clientHeight - scrollTop < 8;
			}}
		>
			{command && <div className='@@ot-shell-command' data-prompt={true}><ShellCommandHighlight command={command} /></div>}
			{output.trim()
				? lines.map((line, i) => <div key={i} data-tone={isError ? 'error' : shellOutputTone(line)}>{line || '\n'}</div>)
				: <div data-tone='muted'>{isRunning ? 'Waiting for output…' : 'No output'}</div>}
		</pre>
	);
};

/**
 * One command: a header line that never changes shape, and its output below. Open while it runs, so
 * the output can be read as it arrives; closed when the chat is opened again later.
 */
export const ShellToolCard = ({ toolMessage, threadId }: ShellToolCardProps) => {
	if (toolMessage.type === 'tool_request') {
		return null;
	}
	return <SettledShellCard toolMessage={toolMessage} threadId={threadId} />;
};

const SettledShellCard = ({ toolMessage, threadId }: { toolMessage: SettledShellMessage; threadId: string }) => {
	const accessor = useAccessor();
	const isReadOnlyChat = useIsReadOnlyChat();
	const terminalToolsService = accessor.get('ITerminalToolService');
	const chatThreadsService = accessor.get('IChatThreadService');

	const isRunning = toolMessage.type === 'running_now';
	const isError = toolMessage.type === 'tool_error';
	const isRejected = toolMessage.type === 'rejected';

	const [liveOutput, setLiveOutput] = useState('');
	const [isExpanded, setIsExpanded] = useState(isRunning);

	// The agent is stopped at this command. Remote turns never set this, so they have no controls here.
	const isBlockingAgent = useStreamSelector(threadId, state => isRunning && state?.isRunning === 'tool' && state.toolInfo.id === toolMessage.id) && !isReadOnlyChat;

	const shellId = toolMessage.params.shellId;
	const command = getShellCardCommandLine(toolMessage.name, toolMessage.params);
	const title = getShellCardTitle(toolMessage.name, toolMessage.params);
	const tags = getShellCardMetaTags(toolMessage.name, toolMessage.params);
	const workingDirectory = 'workingDirectory' in toolMessage.params ? toolMessage.params.workingDirectory : null;
	const status = useMemo(() => getShellCardStatus(toolMessage), [toolMessage]);

	const output = useMemo(() => {
		if (toolMessage.type === 'tool_error') {
			return formatShellToolErrorResult(toolMessage.result);
		}
		const result = toolMessage.type === 'success' ? toolMessage.result.result ?? '' : '';
		return getShellCardOutput(toolMessage, liveOutput, result);
	}, [toolMessage, liveOutput]);

	useEffect(() => {
		if (isRunning) {
			setIsExpanded(true);
		}
	}, [isRunning]);

	// Read the terminal while the command runs and the card is open.
	useEffect(() => {
		if (!isBlockingAgent || !isExpanded || !shellId) return;
		let cancelled = false;
		const poll = () => terminalToolsService.readShell(shellId).then(
			text => { if (!cancelled) setLiveOutput(text); },
			() => { /* the shell may not be ready yet */ },
		);
		void poll();
		const interval = setInterval(poll, 450);
		return () => {
			cancelled = true;
			clearInterval(interval);
		};
	}, [isBlockingAgent, isExpanded, shellId, terminalToolsService]);

	const stopCommand = useCallback(() => { void chatThreadsService.abortRunning(threadId); }, [chatThreadsService, threadId]);
	const runInBackground = useCallback(() => chatThreadsService.releaseRunningShellToBackground(threadId), [chatThreadsService, threadId]);

	const firstLine = command?.split('\n')[0] ?? title;

	return (
		<>
			<EditToolCardWrapper className={isRejected ? '@@ot-card-muted' : ''}>
				<div className='@@ot-card-header'>
					<button
						type='button'
						className='@@ot-shell-header'
						onClick={() => setIsExpanded(v => !v)}
						aria-expanded={isExpanded}
						data-tooltip-id='void-tooltip'
						data-tooltip-content={[title, ...tags, workingDirectory && `in ${workingDirectory}`].filter(Boolean).join(' · ')}
						data-tooltip-place='top'
						data-tooltip-delay-show={600}
					>
						<ChevronRight size={12} className='@@ot-row-caret' aria-hidden />
						<SquareTerminal size={14} strokeWidth={1.75} className='shrink-0 opacity-70' aria-hidden />
						<span className='@@ot-shell-title'>
							{isRunning ? <TextShimmer duration={2}>{firstLine}</TextShimmer> : firstLine}
						</span>
					</button>
					<div className='@@ot-card-actions'>
						<CopyButton codeStr={() => [command ? `$ ${command}` : '', stripAnsi(output)].filter(Boolean).join('\n\n')} toolTipName='Copy command and output' />
						{shellId && <IconAction Icon={SquareTerminal} label='Open terminal' onClick={() => { void terminalToolsService.focusShell(shellId); }} />}
						{isBlockingAgent && <IconAction Icon={Square} size={12} label='Stop' onClick={stopCommand} />}
					</div>
					{isRejected ? <span className='@@ot-card-note'>Skipped</span> : <ShellStatus status={status} />}
				</div>
				<CollapsibleSection isOpen={isExpanded} duration={0.15}>
					{/* The header already shows a command of one line. */}
					<ShellOutput command={command !== firstLine ? command : null} output={output} isError={isError} isRunning={isRunning} />
				</CollapsibleSection>
			</EditToolCardWrapper>
			{isBlockingAgent && <ShellWaitingFooter waitingCount={1} onRunInBackground={runInBackground} />}
		</>
	);
};
