/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

/** True only for hostnames that are unambiguously local after URL parsing. */
export function isLoopbackHostname(hostname: string): boolean {
	const normalized = hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
	if (normalized === 'localhost' || normalized.endsWith('.localhost') || normalized === '::1') {
		return true;
	}
	if (normalized.startsWith('::ffff:')) {
		return isLoopbackHostname(normalized.slice('::ffff:'.length));
	}
	const octets = normalized.split('.');
	return octets.length === 4
		&& octets.every(part => /^\d{1,3}$/.test(part) && Number(part) <= 255)
		&& Number(octets[0]) === 127;
}

/**
 * Shared policy for endpoints that carry prompts, source, tokens, or API keys:
 * HTTPS is required except for an explicit loopback development service.
 * Returns a user-facing error instead of throwing so callers can surface it in
 * their own settings/config validation flow.
 */
export function remoteHttpEndpointPolicyError(rawEndpoint: string, label: string): string | undefined {
	let endpoint: URL;
	try {
		endpoint = new URL(rawEndpoint);
	} catch {
		return `${label} must be a valid absolute URL.`;
	}
	if (endpoint.username || endpoint.password) {
		return `${label} must not contain credentials in the URL.`;
	}
	if (endpoint.protocol === 'https:') {
		return undefined;
	}
	if (endpoint.protocol === 'http:' && isLoopbackHostname(endpoint.hostname)) {
		return undefined;
	}
	return `${label} must use HTTPS. Plain HTTP is permitted only for loopback development endpoints.`;
}

/** Fetch with every redirect hop revalidated. Native `redirect: follow` checks
 * only the initial URL in application code, so a trusted endpoint could bounce
 * a credential-bearing request onto cleartext or a non-web scheme. */
export async function fetchWithEndpointPolicy(
	input: RequestInfo | URL,
	init: RequestInit | undefined,
	label: string,
	redirectCount = 0,
): Promise<Response> {
	const request = new Request(input, init);
	const url = new URL(request.url);
	const policyError = remoteHttpEndpointPolicyError(url.toString(), label);
	if (policyError) throw new Error(policyError);
	const replayableRequest = request.method === 'GET' || request.method === 'HEAD' ? undefined : request.clone();
	const response = await fetch(request, { redirect: 'manual' });
	if (![301, 302, 303, 307, 308].includes(response.status)) return response;
	if (redirectCount >= 5) throw new Error(`${label} exceeded the maximum redirect count.`);
	const location = response.headers.get('location');
	if (!location) throw new Error(`${label} returned a redirect without a Location header.`);
	const target = new URL(location, url);
	const targetError = remoteHttpEndpointPolicyError(target.toString(), `${label} redirect`);
	if (targetError) throw new Error(targetError);
	if (response.body) await response.body.cancel().catch(() => { /* best-effort redirect body disposal */ });

	let method = request.method.toUpperCase();
	if (response.status === 303 || ((response.status === 301 || response.status === 302) && method === 'POST')) {
		method = 'GET';
	}
	const headers = new Headers(request.headers);
	if (target.origin !== url.origin) {
		// A 307/308 would replay prompts/source to a different service. Refuse it
		// even if the URL is HTTPS; API POST endpoints have no legitimate reason
		// to transfer a body across origins implicitly.
		if (method !== 'GET' && method !== 'HEAD') {
			throw new Error(`${label} refused a cross-origin redirect that would forward a request body.`);
		}
		for (const name of [...headers.keys()]) {
			if (/authorization|cookie|api[-_]?key|token|secret/i.test(name)) headers.delete(name);
		}
	}
	headers.delete('host');
	let body: BodyInit | undefined;
	if (method === 'GET' || method === 'HEAD') {
		headers.delete('content-length');
		headers.delete('content-type');
	} else if (replayableRequest) {
		body = await replayableRequest.arrayBuffer();
	}
	const nextRequest = new Request(target, {
		method,
		headers,
		body,
		signal: request.signal,
		cache: request.cache,
		credentials: request.credentials,
		integrity: request.integrity,
		keepalive: request.keepalive,
		mode: request.mode,
		referrer: request.referrer,
		referrerPolicy: request.referrerPolicy,
	});
	return fetchWithEndpointPolicy(nextRequest, undefined, label, redirectCount + 1);
}

/** Expands an IPv6 literal to its eight 16-bit groups. */
function parseIPv6(address: string): number[] | undefined {
	let text = address.replace(/^\[|\]$/g, '').replace(/%.*$/, '').toLowerCase();
	const embedded = /^(.*:)(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(text);
	if (embedded) {
		const [a, b, c, d] = embedded.slice(2).map(Number);
		text = `${embedded[1]}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
	}
	const halves = text.split('::');
	if (halves.length > 2) return undefined;
	const groups = (half: string) => half ? half.split(':').map(group => /^[0-9a-f]{1,4}$/.test(group) ? parseInt(group, 16) : NaN) : [];
	const head = groups(halves[0]);
	const tail = halves.length === 2 ? groups(halves[1]) : [];
	const missing = 8 - head.length - tail.length;
	if (halves.length === 1 ? missing !== 0 : missing < 1) return undefined;
	const all = [...head, ...Array<number>(missing).fill(0), ...tail];
	return all.some(Number.isNaN) ? undefined : all;
}

function isPublicIPv4([a, b, c]: readonly number[]): boolean {
	return !(a === 0 || a === 10 || a === 127 || a >= 224
		|| (a === 100 && b >= 64 && b <= 127)
		|| (a === 169 && b === 254)
		|| (a === 172 && b >= 16 && b <= 31)
		|| (a === 192 && b === 168)
		|| (a === 192 && b === 0 && (c === 0 || c === 2))
		|| (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100)))
		|| (a === 203 && b === 0 && c === 113));
}

/** True only for an IP address on the public internet. Loopback, private, link-local (cloud metadata),
 * multicast, documentation and reserved ranges are not, nor are IPv6 forms that embed one of those. */
export function isPublicIpAddress(address: string): boolean {
	if (/^\d+\.\d+\.\d+\.\d+$/.test(address)) {
		const octets = address.split('.').map(Number);
		return octets.every(octet => octet <= 255) && isPublicIPv4(octets);
	}
	const groups = parseIPv6(address);
	if (!groups) return false;
	const embeddedIPv4 = (hi: number, lo: number) => isPublicIPv4([hi >> 8, hi & 0xff, lo >> 8, lo & 0xff]);
	if (groups.slice(0, 5).every(group => group === 0) && groups[5] === 0xffff) return embeddedIPv4(groups[6], groups[7]); // ::ffff:a.b.c.d
	if (groups[0] === 0x64 && groups[1] === 0xff9b) return embeddedIPv4(groups[6], groups[7]); // NAT64
	if (groups[0] === 0x2002) return embeddedIPv4(groups[1], groups[2]); // 6to4
	if (groups[0] === 0x2001 && (groups[1] === 0xdb8 || groups[1] === 0)) return false; // documentation, Teredo
	return (groups[0] & 0xe000) === 0x2000; // global unicast is 2000::/3
}

/** Policy for a URL chosen by a model or a web page: public HTTPS only. The resolved address must be
 * checked separately with {@link isPublicIpAddress}, because a public name can point anywhere. */
export function publicWebUrlPolicyError(rawUrl: string): string | undefined {
	let url: URL;
	try {
		url = new URL(rawUrl);
	} catch {
		return `"${rawUrl}" is not a valid URL.`;
	}
	if (url.protocol !== 'https:') return 'Only https:// pages can be fetched.';
	if (url.username || url.password) return 'The URL must not contain credentials.';
	const hostname = url.hostname.toLowerCase().replace(/\.$/, '');
	const isIpLiteral = hostname.startsWith('[') || /^\d+\.\d+\.\d+\.\d+$/.test(hostname);
	if (isIpLiteral ? !isPublicIpAddress(hostname) : isLoopbackHostname(hostname) || !hostname.includes('.') || /\.(?:local|internal|lan|home|corp|intranet|home\.arpa)$/.test(hostname)) {
		return `${hostname} is a local or private address. Only public web pages can be fetched.`;
	}
	return undefined;
}
