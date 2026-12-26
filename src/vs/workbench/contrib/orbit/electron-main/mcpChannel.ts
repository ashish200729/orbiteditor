/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

// registered in app.ts
// can't make a service responsible for this, because it needs
// to be connected to the main process and node dependencies

import { equals } from '../../../../base/common/objects.js';
import { IProcessEnvironment } from '../../../../base/common/platform.js';
import { IServerChannel } from '../../../../base/parts/ipc/common/ipc.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { MCPServerEventResponse, MCPServersOfWindow, MCPToolCallParams, RawMCPToolCall } from '../common/mcpServiceTypes.js';
import { OrbitBuiltinMcpRegistry } from './builtinMcp/orbitBuiltinMcpRegistry.js';
import { clearStoredMcpTokens, runMcpOAuthFlow } from './mcpOAuth.js';
import { McpServerConnection } from './mcpServerConnection.js';

/** A window that reloads comes back within this time. Its servers keep running until then. */
const WINDOW_GONE_DELAY_MS = 10_000;

/**
 * Runs the MCP servers for all windows. Each window sends the full list of servers it wants; a server runs
 * once, for as long as some window wants it, and only restarts when its own configuration changes.
 */
export class MCPChannel implements IServerChannel<string> {

	private readonly servers = new Map<string, { connection: McpServerConnection; isOn: boolean }>();
	private readonly wantedByWindow = new Map<string, MCPServersOfWindow>();
	private readonly goneTimers = new Map<string, ReturnType<typeof setTimeout>>();
	private readonly onServer = new Emitter<MCPServerEventResponse>();

	constructor(
		private readonly builtinRegistry?: OrbitBuiltinMcpRegistry,
		/** The user's login shell environment: an app started from the Dock or a launcher does not have their PATH. */
		private readonly getHostEnv: () => Promise<IProcessEnvironment> = async () => process.env,
	) {
		builtinRegistry?.onDidChangeServer(({ response }) => this.onServer.fire({ response: { ...response, isBuiltin: true } }));
	}

	/** Mutable enabled flag for browser automation, synced from the renderer setting. */
	private _browserAutomationEnabled = true;
	private _onBrowserAutomationEnabledChange: ((enabled: boolean) => void) | undefined;

	/** Sets the callback fired when the browser automation enabled flag changes. */
	setOnBrowserAutomationEnabledChange(cb: (enabled: boolean) => void): void {
		this._onBrowserAutomationEnabledChange = cb;
	}

	/** Returns the current browser automation enabled flag. */
	getBrowserAutomationEnabled(): boolean {
		return this._browserAutomationEnabled;
	}

	/** Announces the enabled built-in servers to a window that has just connected. */
	private emitBuiltinServers(): void {
		for (const { name, server } of this.builtinRegistry?.listEnabledServers() ?? []) {
			this.onServer.fire({ response: { name, newServer: server, isBuiltin: true } });
		}
	}

	listen<T>(_: string, event: string): Event<T> {
		if (event === 'onServer') { return this.onServer.event as Event<unknown> as Event<T>; }
		throw new Error(`Event not found: ${event}`);
	}

	async call<T>(ctx: string, command: string, params?: any, token?: CancellationToken): Promise<T> {
		switch (command) {
			case 'setServers': return this.setServers(ctx, params) as T;
			case 'callTool': return await this.callTool(params, token) as T;
			case 'restartServer': {
				const server = this.servers.get(params.serverName);
				if (server?.isOn) { void server.connection.start(); }
				return undefined as T;
			}
			case 'authenticateMCPServer': return await this.authenticate(params.serverName) as T;
			case 'forgetSignIn':
				if (URL.canParse(params.url)) { clearStoredMcpTokens(params.serverName, new URL(params.url)); }
				return undefined as T;
			case 'emitBuiltinServers': return this.emitBuiltinServers() as T;
			case 'setBrowserAutomationEnabled':
				// The built-in browser server appears and disappears live, without a restart.
				this._browserAutomationEnabled = params?.enabled === true;
				this._onBrowserAutomationEnabledChange?.(this._browserAutomationEnabled);
				return undefined as T;
			case 'getBuiltinInstructions': return (this.builtinRegistry?.get(params.serverName)?.getInstructions() ?? '') as T;
		}
		throw new Error(`MCP command "${command}" not recognized.`);
	}

	// ---- which servers run ---------------------------------------------------------------

	private setServers(ctx: string, wanted: MCPServersOfWindow): void {
		clearTimeout(this.goneTimers.get(ctx));
		this.goneTimers.delete(ctx);
		this.wantedByWindow.set(ctx, wanted);
		this.reconcile();
		// This window may have missed earlier events.
		for (const name of Object.keys(wanted)) {
			const server = this.servers.get(name);
			if (server) { this.onServer.fire({ response: { name, newServer: server.connection.current } }); }
		}
	}

	/** Call when a window's connection ends. */
	windowGone(ctx: string): void {
		if (!this.wantedByWindow.has(ctx)) { return; }
		clearTimeout(this.goneTimers.get(ctx));
		this.goneTimers.set(ctx, setTimeout(() => {
			this.goneTimers.delete(ctx);
			this.wantedByWindow.delete(ctx);
			this.reconcile();
		}, WINDOW_GONE_DELAY_MS));
	}

	private reconcile(): void {
		const wanted: MCPServersOfWindow = {};
		for (const servers of this.wantedByWindow.values()) {
			for (const [name, server] of Object.entries(servers)) {
				wanted[name] = { entry: server.entry, isOn: server.isOn || !!wanted[name]?.isOn };
			}
		}
		for (const [name, { connection }] of this.servers) {
			const entry = wanted[name]?.entry;
			if (entry && equals(entry, connection.entry)) { continue; }
			this.servers.delete(name);
			void connection.stop();
			if (!entry) { this.onServer.fire({ response: { name } }); }
		}
		for (const [name, { entry, isOn }] of Object.entries(wanted)) {
			let server = this.servers.get(name);
			if (!server) {
				const connection: McpServerConnection = new McpServerConnection(name, entry, this.getHostEnv, newServer => {
					if (this.servers.get(name)?.connection === connection) { this.onServer.fire({ response: { name, newServer } }); }
				});
				server = { connection, isOn: false };
				this.servers.set(name, server);
			}
			if (server.isOn !== isOn) {
				server.isOn = isOn;
				void (isOn ? server.connection.start() : server.connection.stop());
			}
		}
	}

	async stopAll(): Promise<void> {
		const connections = [...this.servers.values()].map(({ connection }) => connection);
		this.servers.clear();
		this.wantedByWindow.clear();
		await Promise.all(connections.map(connection => connection.stop()));
	}

	// ---- tools and sign-in ---------------------------------------------------------------

	private async callTool({ serverName, toolName, params }: MCPToolCallParams, token?: CancellationToken): Promise<RawMCPToolCall> {
		const builtin = this.builtinRegistry?.get(serverName);
		const abort = new AbortController();
		if (token?.isCancellationRequested) { abort.abort(); }
		const listener = token?.onCancellationRequested(() => abort.abort());
		try {
			if (builtin) {
				return builtin.isEnabled()
					? await builtin.callTool(toolName, params)
					: { event: 'error', text: `Built-in MCP server "${serverName}" is disabled. Enable it in Settings > Browser Automation.`, toolName, serverName };
			}
			const server = this.servers.get(serverName);
			if (!server) { throw new Error('This MCP server is not configured any more.'); }
			return await server.connection.callTool(toolName, params, abort.signal);
		} catch (error) {
			const code = (error as { code?: unknown } | undefined)?.code;
			const text = error instanceof Error ? error.message : String(error);
			return { event: 'error', text: code === -32602 ? `${text}\nCheck the arguments against the tool's parameters.` : text, toolName, serverName };
		} finally {
			listener?.dispose();
		}
	}

	/** Run the interactive OAuth login for a remote server, then reconnect it. */
	private async authenticate(serverName: string): Promise<{ ok: boolean; error?: string }> {
		const server = this.servers.get(serverName);
		if (!server?.isOn) { return { ok: false, error: 'Enable this MCP server before authenticating it.' }; }
		const { connection } = server;
		if (!connection.entry.url) { return { ok: false, error: 'This server does not use OAuth (no URL configured).' }; }
		this.onServer.fire({ response: { name: serverName, newServer: { status: 'loading', tools: [] } } });
		try {
			await runMcpOAuthFlow(serverName, new URL(String(connection.entry.url)), connection.isSSE);
		} catch (error) {
			this.onServer.fire({ response: { name: serverName, newServer: connection.current } }); // so that the user can retry
			return { ok: false, error: error instanceof Error ? error.message : String(error) };
		}
		await connection.start();
		const { current } = connection;
		return current.status === 'success' ? { ok: true } : { ok: false, error: current.error ?? 'The server still asks for a sign-in.' };
	}
}
