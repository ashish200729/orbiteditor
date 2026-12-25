/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import { publicWebUrlPolicyError } from './networkSecurity.js';
import { decodeFileText } from './readFileToolHelpers.js';
import { htmlToMarkdown, isSameSite, parseWebSearchResponse, WEB_FETCH_MAX_CHARS, WebFetchResult, webSearchHttpRequest, webSearchProviders, WebSearchRequest, WebSearchResult } from './webTools.js';

const MAX_REDIRECTS = 5;

export type WebResponse = { status: number; headers: Record<string, string | string[] | undefined>; body: Uint8Array; tooLarge: boolean };
/** Sends one request without following redirects. */
export type WebTransport = (url: string, init: { method: 'GET' | 'POST'; headers: Record<string, string>; body?: string }, signal: AbortSignal) => Promise<WebResponse>;

const headerOf = (response: WebResponse, name: string): string => {
	const value = response.headers[name];
	return (Array.isArray(value) ? value[0] : value) ?? '';
};

/** Fetches one public page as markdown. Every redirect hop goes through the same URL policy. */
export async function fetchPage(startUrl: string, transport: WebTransport, signal: AbortSignal): Promise<WebFetchResult> {
	let url = startUrl;
	for (let hop = 0; ; hop++) {
		const policyError = publicWebUrlPolicyError(url);
		if (policyError) {
			throw new Error(hop === 0 ? policyError : `The page redirects to an address that is not allowed. ${policyError}`);
		}
		const response = await transport(url, { method: 'GET', headers: { 'User-Agent': 'OrbitEditor (WebFetch)', Accept: 'text/markdown, text/html;q=0.9, text/plain;q=0.8, */*;q=0.5', 'Accept-Encoding': 'gzip, deflate, br' } }, signal);

		if ([301, 302, 303, 307, 308].includes(response.status)) {
			const location = headerOf(response, 'location');
			if (!location) { throw new Error(`HTTP ${response.status} without a redirect target.`); }
			if (hop >= MAX_REDIRECTS) { throw new Error('Too many redirects.'); }
			const next = new URL(location, url).toString();
			const nextError = publicWebUrlPolicyError(next);
			if (nextError) { throw new Error(`The page redirects to an address that is not allowed. ${nextError}`); }
			// Approval was given for one site. Let the model ask again for another one.
			if (!isSameSite(next, startUrl)) {
				return { url: startUrl, title: '', content: '', truncated: false, redirectedTo: next };
			}
			url = next;
			continue;
		}
		if (response.status < 200 || response.status >= 300) {
			throw new Error(`The server answered HTTP ${response.status}${response.status === 404 ? ' (page not found)' : response.status === 401 || response.status === 403 ? ' (access denied)' : ''}.`);
		}
		return readPage(url, response);
	}
}

function readPage(url: string, response: WebResponse): WebFetchResult {
	const contentType = headerOf(response, 'content-type').toLowerCase();
	const isHtml = /html/.test(contentType);
	if (contentType && !isHtml && !/^text\/|json|xml|javascript|yaml|markdown/.test(contentType)) {
		throw new Error(`The URL is not a text page (${contentType.split(';')[0]}).`);
	}
	const charset = /charset=["']?([\w-]+)/.exec(contentType)?.[1]
		?? (isHtml ? /<meta[^>]{0,200}charset=["']?([\w-]+)/i.exec(new TextDecoder('latin1').decode(response.body.subarray(0, 2048)))?.[1] : undefined);
	let text: string | undefined;
	try {
		text = charset ? new TextDecoder(charset).decode(response.body) : decodeFileText(response.body);
	} catch {
		text = decodeFileText(response.body); // unknown charset label
	}
	if (text === undefined) {
		throw new Error('The URL returned binary data.');
	}
	const looksHtml = isHtml || (!contentType && /^\s*<(?:!doctype html|html)/i.test(text));
	const { title, markdown } = looksHtml ? htmlToMarkdown(text, url) : { title: '', markdown: text.trim() };
	if (!markdown) {
		throw new Error('The page has no readable text. It may need JavaScript; the browser tools can open it.');
	}
	return { url, title, content: markdown.slice(0, WEB_FETCH_MAX_CHARS), truncated: response.tooLarge || markdown.length > WEB_FETCH_MAX_CHARS };
}

export async function searchWeb(request: WebSearchRequest, transport: WebTransport, signal: AbortSignal): Promise<WebSearchResult> {
	const { url, ...init } = webSearchHttpRequest(request);
	const response = await transport(url, init, signal);
	if (response.status === 401 || response.status === 403) {
		throw new Error(`${request.provider} rejected the web search key. Ask the user to check it in Orbit Settings.`);
	}
	if (response.status === 429) {
		throw new Error(`${request.provider} is rate limiting web search. Try again later.`);
	}
	if (response.status < 200 || response.status >= 300) {
		throw new Error(`Web search failed: ${request.provider} answered HTTP ${response.status}.`);
	}
	let body: unknown;
	try {
		body = JSON.parse(new TextDecoder().decode(response.body));
	} catch {
		throw new Error(`Web search failed: ${request.provider} returned invalid JSON.`);
	}
	return parseWebSearchResponse(request.provider, body);
}

export function validateSearchRequest(arg: unknown): WebSearchRequest {
	const { provider, apiKey, query } = (arg ?? {}) as Partial<WebSearchRequest>;
	if (!provider || !webSearchProviders.includes(provider) || typeof apiKey !== 'string' || !apiKey.trim() || typeof query !== 'string' || !query.trim()) {
		throw new Error('Web search is not configured. The user can add a search key in Orbit Settings.');
	}
	return { provider, apiKey: apiKey.trim(), query: query.trim().slice(0, 400) };
}
