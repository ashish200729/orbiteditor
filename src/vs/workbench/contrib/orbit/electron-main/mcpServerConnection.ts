/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import { homedir } from 'os';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport, StreamableHTTPError } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';
import { UnauthorizedError } from '@modelcontextprotocol/sdk/client/auth.js';
import { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import { CallToolResultSchema, ToolListChangedNotificationSchema } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { DeferredPromise, raceTimeout } from '../../../../base/common/async.js';
import { IProcessEnvironment } from '../../../../base/common/platform.js';
import { assignMcpToolNames, expandMcpVariables, toMcpToolCallResult } from '../common/mcpProtocolHelpers.js';
import { MCPConfigFileEntryJSON, MCPServer, MCPTool, RawMCPToolCall } from '../common/mcpServiceTypes.js';
import { fetchWithEndpointPolicy, remoteHttpEndpointPolicyError } from '../common/networkSecurity.js';
import { makeOAuthProvider } from './mcpOAuth.js';

/** `npx some-server` may have to download the package first. */
const CONNECT_TIMEOUT_MS = 120_000;
/** The caller decides how long a tool may run (a setting) and cancels the call; the SDK's own limit must not be shorter. */
const TOOL_TIMEOUT_MS = 24 * 60 * 60_000;
const RECONNECT_DELAYS_MS = [1_000, 3_000, 10_000, 30_000];
/** A connection that lasted this long counts as healthy, and the reconnect delays start over. */
const HEALTHY_MS = 60_000;
const MAX_TOOL_PAGES = 50;
const STDERR_TAIL_CHARS = 1_500;

// Some servers return fields that the strict schema rejects. Their content is read defensively instead.
const looseCallToolResultSchema = z.object({ _meta: z.object({}).passthrough().optional() }).passthrough() as unknown as typeof CallToolResultSchema;

// Environment variables an MCP subprocess legitimately needs to launch and behave correctly,
// without leaking the host's secrets (proxy creds, cloud tokens, API keys live in other vars).
const MCP_ENV_ALLOWLIST = [
	'PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'LANG', 'LANGUAGE', 'TERM', 'TZ', 'PWD',
	'TMPDIR', 'TEMP', 'TMP', 'XDG_RUNTIME_DIR', 'XDG_DATA_HOME', 'XDG_CONFIG_HOME',
	// Windows essentials
	'Path', 'SystemRoot', 'SystemDrive', 'WINDIR', 'PATHEXT', 'ComSpec', 'APPDATA', 'LOCALAPPDATA',
	'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'PROCESSOR_ARCHITECTURE', 'NUMBER_OF_PROCESSORS',
	'ProgramFiles', 'ProgramData',
	// Network proxy / TLS trust — many stdio servers (npm/pip/curl-based) need these to
	// reach the network at all from behind a corporate proxy or custom CA bundle.
	'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'ALL_PROXY',
	'http_proxy', 'https_proxy', 'no_proxy', 'all_proxy',
	'NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE', 'SSL_CERT_DIR', 'REQUESTS_CA_BUNDLE', 'CURL_CA_BUNDLE',
	// Language-runtime env that existing server configs commonly rely on being inherited.
	'NODE_OPTIONS', 'NVM_BIN', 'NVM_DIR', 'VIRTUAL_ENV', 'PYTHONPATH', 'PYENV_ROOT', 'CONDA_PREFIX',
	'GOPATH', 'GOROOT', 'CARGO_HOME', 'RUSTUP_HOME', 'JAVA_HOME', 'GEM_HOME', 'BUNDLE_PATH',
];

function minimalEnv(hostEnv: IProcessEnvironment, serverEnv: Record<string, string> | undefined): Record<string, string> {
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(hostEnv)) {
		if (typeof value === 'string' && (MCP_ENV_ALLOWLIST.includes(key) || key.startsWith('LC_'))) { env[key] = value; }
	}
	// The server's declared env wins (explicitly configured by the user for this server).
	return { ...env, ...(serverEnv ?? {}) };
}

type Live = { client: Client; originalNameOf: Map<string, string>; since: number };

/** One configured MCP server: connects, reconnects after a crash, follows tool list changes, runs tools. */
export class McpServerConnection {
	private state: MCPServer;
	private live: Live | undefined;
	/** Still offered to the model while the server restarts: a call waits for it. */
	private lastTools: MCPTool[] = [];
	/** Every start and stop takes a new number. Work that belongs to an older one is discarded. */
	private generation = 0;
	private failedAttempts = 0;
	private reconnectTimer: ReturnType<typeof setTimeout> | undefined;
	private settled = new DeferredPromise<void>();
	/** Whether the server was reached over SSE, so that signing in uses the same transport. */
	isSSE: boolean;

	constructor(
		readonly name: string,
		readonly entry: MCPConfigFileEntryJSON,
		private readonly getHostEnv: () => Promise<IProcessEnvironment>,
		private readonly onState: (server: MCPServer) => void,
	) {
		this.isSSE = entry.type === 'sse';
		this.state = { status: 'offline', tools: [], command: this.commandText() };
	}

	get current(): MCPServer { return this.state; }

	/** Never shows secrets: header and env values stay out. */
	private commandText(): string {
		return this.entry.url ? String(this.entry.url) : [this.entry.command, ...this.entry.args ?? []].join(' ');
	}

	private setState(state: MCPServer): void {
		this.state = state;
		if (state.status !== 'loading') { this.settled.complete(); }
		this.onState(state);
	}

	// ---- lifecycle -----------------------------------------------------------------------

	/** Connect, or connect again. */
	async start(): Promise<void> {
		const generation = ++this.generation;
		clearTimeout(this.reconnectTimer);
		await this.closeClient();
		if (generation !== this.generation) { return; }
		if (this.settled.isSettled) { this.settled = new DeferredPromise(); }
		this.setState({ status: 'loading', tools: this.lastTools, command: this.commandText() });
		const stderr = { text: '' };
		try {
			const { client, tools } = await this.connect(stderr, generation);
			if (generation !== this.generation) {
				await client.close().catch(() => { });
				return;
			}
			this.live = { client, originalNameOf: new Map(), since: Date.now() };
			client.onclose = () => { if (this.live?.client === client) { this.onConnectionLost(stderr.text); } };
			this.publishTools(tools);
		} catch (error) {
			if (generation === this.generation) { this.onStartFailed(error, stderr.text); }
		}
	}

	async stop(): Promise<void> {
		this.generation++;
		clearTimeout(this.reconnectTimer);
		this.lastTools = [];
		await this.closeClient();
		this.setState({ status: 'offline', tools: [], command: this.commandText() });
	}

	private async closeClient(): Promise<void> {
		const { live } = this;
		this.live = undefined;
		await live?.client.close().catch(() => { });
	}

	private onStartFailed(error: unknown, stderr: string): void {
		this.lastTools = [];
		if (error instanceof UnauthorizedError) {
			// Only offer to sign in when no static credentials are configured. With an API key in place, a 401
			// means that the key is wrong, and that is a real error.
			const hasStaticCredentials = [this.entry.headers, this.entry.env].some(map => map && Object.values(map).some(Boolean));
			this.setState(hasStaticCredentials
				? { status: 'error', error: 'The server rejected the configured credentials (401). Check the headers in mcp.json.', command: this.commandText() }
				: { status: 'needs-auth', tools: [], command: this.commandText() });
			return;
		}
		console.error(`[mcp] Could not start "${this.name}":`, error);
		this.setState({ status: 'error', error: describeStartError(error, stderr, this.entry), command: this.commandText() });
	}

	private onConnectionLost(stderr: string): void {
		const wasHealthy = !!this.live && Date.now() - this.live.since > HEALTHY_MS;
		this.live = undefined;
		this.failedAttempts = wasHealthy ? 0 : this.failedAttempts;
		const delay = RECONNECT_DELAYS_MS[this.failedAttempts++];
		const details = stderr.trim() ? `\n${stderr.trim()}` : '';
		if (delay === undefined) {
			this.lastTools = [];
			this.setState({ status: 'error', error: `The server keeps stopping. Retry it from the MCP settings.${details}`, command: this.commandText() });
			return;
		}
		if (this.settled.isSettled) { this.settled = new DeferredPromise(); }
		this.setState({ status: 'loading', tools: this.lastTools, error: `The server stopped. Restarting it in ${delay / 1000} s.${details}`, command: this.commandText() });
		this.reconnectTimer = setTimeout(() => { void this.start(); }, delay);
	}

	// ---- connecting ----------------------------------------------------------------------

	private async connect(stderr: { text: string }, generation: number): Promise<{ client: Client; tools: MCPTool[] }> {
		const hostEnv = await this.getHostEnv();
		const { entry, unresolved } = expandMcpVariables(this.entry, name => name.startsWith('env:') ? hostEnv[name.slice(4)] : undefined);
		if (unresolved.length > 0) {
			throw new Error(`mcp.json uses variables that have no value: ${unresolved.map(name => `\${${name}}`).join(', ')}.`);
		}
		if (!entry.url) {
			const transport = new StdioClientTransport({ command: entry.command!, args: entry.args, env: minimalEnv(hostEnv, entry.env), cwd: entry.cwd ?? homedir(), stderr: 'pipe' });
			transport.stderr?.on('data', chunk => { stderr.text = (stderr.text + String(chunk)).slice(-STDERR_TAIL_CHARS); });
			return this.connectOver(transport, generation);
		}

		const url = new URL(String(entry.url));
		const endpointError = remoteHttpEndpointPolicyError(url.toString(), `MCP server "${this.name}" URL`);
		if (endpointError) { throw new Error(endpointError); }
		const options = {
			// Reuses saved tokens and refreshes them, but never opens a browser by itself. Without a usable
			// token the SDK throws UnauthorizedError, which becomes the 'needs-auth' state.
			authProvider: Object.keys(entry.headers ?? {}).some(name => name.toLowerCase() === 'authorization') ? undefined : makeOAuthProvider(this.name, url, false),
			requestInit: entry.headers ? { headers: entry.headers } : undefined,
			fetch: (input: string | URL, init?: RequestInit) => fetchWithEndpointPolicy(input, init, `MCP server "${this.name}"`),
		};
		if (entry.type !== 'sse') {
			try {
				const result = await this.connectOver(new StreamableHTTPClientTransport(url, options), generation);
				this.isSSE = false;
				return result;
			} catch (httpError) {
				// Older servers only speak SSE and answer the first request with 4xx. Anything else is the real problem.
				const mayBeSSE = httpError instanceof StreamableHTTPError && httpError.code !== undefined && httpError.code >= 400 && httpError.code < 500 && httpError.code !== 401;
				if (!mayBeSSE || entry.type === 'http') { throw httpError; }
				try {
					const result = await this.connectOver(new SSEClientTransport(url, options), generation);
					this.isSSE = true;
					return result;
				} catch (sseError) {
					this.isSSE = sseError instanceof UnauthorizedError;
					throw this.isSSE ? sseError : httpError;
				}
			}
		}
		this.isSSE = true;
		return this.connectOver(new SSEClientTransport(url, options), generation);
	}

	private async connectOver(transport: Transport, generation: number): Promise<{ client: Client; tools: MCPTool[] }> {
		const client = new Client({ name: 'orbit-editor', version: '1.0.0' });
		client.setNotificationHandler(ToolListChangedNotificationSchema, async () => {
			if (generation !== this.generation || this.live?.client !== client) { return; }
			try {
				this.publishTools(await listAllTools(client));
			} catch (error) {
				console.warn(`[mcp] Could not refresh the tools of "${this.name}":`, error);
			}
		});
		try {
			await client.connect(transport, { timeout: CONNECT_TIMEOUT_MS });
			return { client, tools: client.getServerCapabilities()?.tools ? await listAllTools(client) : [] };
		} catch (error) {
			await client.close().catch(() => { });
			throw error;
		}
	}

	private publishTools(tools: readonly MCPTool[]): void {
		if (!this.live) { return; }
		this.live.originalNameOf = assignMcpToolNames(this.name, tools.map(tool => tool.name));
		const nameOf = new Map([...this.live.originalNameOf].map(([name, original]) => [original, name]));
		this.lastTools = tools.map(tool => ({ ...tool, name: nameOf.get(tool.name)! }));
		this.setState({ status: 'success', tools: this.lastTools, command: this.commandText() });
	}

	// ---- tools ---------------------------------------------------------------------------

	async callTool(toolName: string, args: Record<string, unknown>, signal: AbortSignal): Promise<RawMCPToolCall> {
		const call = { toolName, serverName: this.name };
		if (!this.live && this.state.status === 'error') {
			this.failedAttempts = 0;
			void this.start(); // the user wants this tool now, so do not wait for the next automatic attempt
		}
		if (!this.live) { await raceTimeout(this.settled.p, 15_000); }
		if (!this.live) { return { ...call, event: 'error', text: this.unavailableText() }; }

		const run = async (live: Live) => {
			const original = live.originalNameOf.get(toolName);
			if (original === undefined) { throw new Error('The server no longer offers this tool.'); }
			const result = await live.client.callTool({ name: original, arguments: args }, looseCallToolResultSchema, { signal, timeout: TOOL_TIMEOUT_MS });
			return toMcpToolCallResult(result, call);
		};
		try {
			return await run(this.live);
		} catch (error) {
			if (error instanceof UnauthorizedError) {
				await this.closeClient();
				this.setState({ status: 'needs-auth', tools: [], command: this.commandText() });
				return { ...call, event: 'error', text: 'The sign-in for this server has expired. Ask the user to sign in again under Settings > MCP.' };
			}
			// The server forgot the session (it restarted), so it did not run anything: a new session may retry.
			if (error instanceof StreamableHTTPError && error.code === 404 && !signal.aborted) {
				await this.start();
				if (this.live) { return run(this.live); }
			}
			throw this.live || signal.aborted ? error : new Error(`The server stopped while the tool was running. ${this.state.error ?? ''}`.trim());
		}
	}

	private unavailableText(): string {
		switch (this.state.status) {
			case 'offline': return 'This MCP server is turned off.';
			case 'loading': return 'This MCP server is still starting. Try again in a moment.';
			case 'needs-auth': return 'This MCP server needs a sign-in. Ask the user to sign in under Settings > MCP.';
			default: return this.state.error ?? 'This MCP server is not available.';
		}
	}
}

async function listAllTools(client: Client): Promise<MCPTool[]> {
	const tools: MCPTool[] = [];
	let cursor: string | undefined;
	for (let page = 0; page < MAX_TOOL_PAGES; page++) {
		const result = await client.listTools(cursor ? { cursor } : undefined, { timeout: CONNECT_TIMEOUT_MS });
		tools.push(...result.tools.map(({ name, description, inputSchema, annotations }) => ({ name, description, inputSchema, annotations })));
		cursor = result.nextCursor;
		if (!cursor) { break; }
	}
	return tools;
}

function describeStartError(error: unknown, stderr: string, entry: MCPConfigFileEntryJSON): string {
	const message = error instanceof Error ? error.message : String(error);
	const cause = error instanceof Error && error.cause instanceof Error ? ` (${error.cause.message})` : '';
	if ((error as { code?: unknown } | undefined)?.code === 'ENOENT' && entry.command) {
		return `"${entry.command}" was not found. Install it, or use its full path in mcp.json.`;
	}
	if (entry.command && /Connection closed/.test(message)) {
		return `The server exited while starting.${stderr.trim() ? `\n${stderr.trim()}` : ''}`;
	}
	return `${message}${cause}${stderr.trim() ? `\n${stderr.trim()}` : ''}`;
}
