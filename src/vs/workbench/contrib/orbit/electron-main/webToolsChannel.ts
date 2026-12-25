/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import { lookup as dnsLookup } from 'dns';
import { request as httpsRequest } from 'https';
import type { IncomingMessage } from 'http';
import { createBrotliDecompress, createGunzip, createInflate } from 'zlib';
import type { Readable } from 'stream';
import type { LookupFunction } from 'net';
import { session } from 'electron';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Event } from '../../../../base/common/event.js';
import { VSBuffer } from '../../../../base/common/buffer.js';
import { IServerChannel } from '../../../../base/parts/ipc/common/ipc.js';
import { IRequestService } from '../../../../platform/request/common/request.js';
import { isPublicIpAddress } from '../common/networkSecurity.js';
import { fetchPage, searchWeb, validateSearchRequest, WebTransport } from '../common/webToolRequests.js';
import { WebFetchResult } from '../common/webTools.js';

const TIMEOUT_MS = 20_000;
const MAX_BYTES = 5 * 1024 * 1024;
const CACHE_MS = 5 * 60_000;
const CACHE_ENTRIES = 50;

/** Resolves a name and refuses private addresses. The socket connects to the address checked here, so DNS cannot change its answer in between. */
const publicOnlyLookup: LookupFunction = (hostname, options, callback) => {
	dnsLookup(hostname, { ...options, all: true }, (error, addresses) => {
		if (error) { return callback(error, '', 0); }
		const blocked = addresses.find(({ address }) => !isPublicIpAddress(address));
		if (blocked || !addresses.length) {
			return callback(new Error(`${hostname} resolves to a local or private address. Only public web pages can be fetched.`), '', 0);
		}
		if (options.all) {
			(callback as unknown as (error: null, addresses: { address: string; family: number }[]) => void)(null, addresses);
		} else {
			callback(null, addresses[0].address, addresses[0].family);
		}
	});
};

const directTransport: WebTransport = (url, { method, headers, body }, signal) => new Promise((resolve, reject) => {
	const request = httpsRequest(url, { method, headers, signal, lookup: publicOnlyLookup }, (response: IncomingMessage) => {
		const encoding = response.headers['content-encoding'];
		const decoder = encoding === 'gzip' ? createGunzip() : encoding === 'br' ? createBrotliDecompress() : encoding === 'deflate' ? createInflate() : undefined;
		const stream: Readable = decoder ? response.pipe(decoder) : response;
		const chunks: Buffer[] = [];
		let size = 0;
		const finish = (tooLarge: boolean) => resolve({ status: response.statusCode ?? 0, headers: response.headers, body: Buffer.concat(chunks), tooLarge });
		stream.on('data', (chunk: Buffer) => {
			size += chunk.length;
			chunks.push(chunk);
			if (size >= MAX_BYTES) {
				finish(true);
				request.destroy();
				decoder?.destroy();
			}
		});
		stream.on('end', () => finish(false));
		stream.on('error', reject);
		response.on('error', reject);
	});
	request.on('error', reject);
	request.end(body);
});

export class WebToolsChannel implements IServerChannel {
	private readonly cache = new Map<string, { at: number; result: WebFetchResult }>();

	constructor(private readonly requestService: IRequestService) { }

	listen<T>(_: unknown, event: string): Event<T> {
		throw new Error(`Event not found: ${event}`);
	}

	async call<T>(_: unknown, command: string, arg?: unknown, token: CancellationToken = CancellationToken.None): Promise<T> {
		const abort = new AbortController();
		const listener = token.onCancellationRequested(() => abort.abort());
		const timer = setTimeout(() => abort.abort(), TIMEOUT_MS);
		try {
			if (command === 'fetch' && typeof arg === 'string') {
				return await this.fetch(arg, abort.signal) as T;
			}
			if (command === 'search') {
				return await searchWeb(validateSearchRequest(arg), this.transport, abort.signal) as T;
			}
		} catch (error) {
			if (abort.signal.aborted) {
				throw new Error(token.isCancellationRequested ? 'Canceled.' : `No answer within ${TIMEOUT_MS / 1000} seconds.`);
			}
			throw error;
		} finally {
			clearTimeout(timer);
			listener.dispose();
		}
		throw new Error(`Call not found: ${command}`);
	}

	private async fetch(url: string, signal: AbortSignal): Promise<WebFetchResult> {
		const cached = this.cache.get(url);
		if (cached && Date.now() - cached.at < CACHE_MS) {
			return cached.result;
		}
		const result = await fetchPage(url, this.transport, signal);
		this.cache.delete(url);
		this.cache.set(url, { at: Date.now(), result });
		if (this.cache.size > CACHE_ENTRIES) {
			this.cache.delete(this.cache.keys().next().value!);
		}
		return result;
	}

	/** Connect directly when possible, because only then can the resolved address be pinned. Behind a proxy the proxy resolves names. */
	private readonly transport: WebTransport = async (url, init, signal) => {
		const envProxy = process.env.HTTPS_PROXY || process.env.https_proxy;
		const proxy = envProxy ? 'PROXY' : await session.defaultSession.resolveProxy(url).catch(() => 'DIRECT');
		if (proxy.trim().toUpperCase().startsWith('DIRECT')) {
			return directTransport(url, init, signal);
		}
		const { 'Accept-Encoding': _encoding, ...headers } = init.headers;
		const cancellation = { isCancellationRequested: signal.aborted, onCancellationRequested: (fn: () => void) => { signal.addEventListener('abort', fn, { once: true }); return { dispose: () => signal.removeEventListener('abort', fn) }; } } as CancellationToken;
		const context = await this.requestService.request({ type: init.method, url, headers, data: init.body, followRedirects: 0, timeout: TIMEOUT_MS }, cancellation);
		return new Promise((resolve, reject) => {
			const chunks: VSBuffer[] = [];
			let size = 0;
			const finish = (tooLarge: boolean) => resolve({ status: context.res.statusCode ?? 0, headers: context.res.headers, body: VSBuffer.concat(chunks).buffer, tooLarge });
			signal.addEventListener('abort', () => reject(new Error('Aborted')), { once: true });
			context.stream.on('data', chunk => {
				if (size >= MAX_BYTES) { return; }
				size += chunk.byteLength;
				chunks.push(chunk);
				if (size >= MAX_BYTES) { finish(true); context.stream.destroy(); }
			});
			context.stream.on('error', reject);
			context.stream.on('end', () => finish(false));
		});
	};
}
