/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import { hash } from '../../../../base/common/hash.js';
import { ParseError, parse, getNodeType } from '../../../../base/common/json.js';
import { getParseErrorMessage } from '../../../../base/common/jsonErrorMessages.js';
import { MCPConfigFileEntryJSON, MCPConfigFileJSON, RawMCPToolCall } from './mcpServiceTypes.js';
import type { JsonToolSchema } from './sendLLMMessageTypes.js';

// ---- config files ------------------------------------------------------------------------

/** Parse an mcp.json. Comments and trailing commas are fine. Errors name the line, or the server that is wrong. */
export function parseMcpConfig(contents: string): { config: MCPConfigFileJSON | undefined; problems: string[] } {
	if (!contents.trim()) {
		return { config: { mcpServers: {} }, problems: [] };
	}
	const errors: ParseError[] = [];
	const root = parse(contents, errors, { allowTrailingComma: true }) as { mcpServers?: unknown } | undefined;
	if (errors.length > 0) {
		const before = contents.slice(0, errors[0].offset).split('\n');
		return { config: undefined, problems: [`${getParseErrorMessage(errors[0].error)} (line ${before.length}, column ${before[before.length - 1].length + 1})`] };
	}
	if (!root || getNodeType(root) !== 'object' || !root.mcpServers || getNodeType(root.mcpServers) !== 'object') {
		return { config: undefined, problems: ['The file must contain an object with a "mcpServers" property.'] };
	}
	const mcpServers: Record<string, MCPConfigFileEntryJSON> = {};
	const problems: string[] = [];
	for (const [name, raw] of Object.entries(root.mcpServers as Record<string, unknown>)) {
		const problem = problemOfEntry(raw);
		if (problem) {
			problems.push(`Server "${name}": ${problem}`);
		} else {
			mcpServers[name] = raw as MCPConfigFileEntryJSON;
		}
	}
	return { config: { mcpServers }, problems };
}

function problemOfEntry(raw: unknown): string | undefined {
	if (!raw || getNodeType(raw) !== 'object') { return 'must be an object.'; }
	const entry = raw as Record<string, unknown>;
	const isStringMap = (value: unknown) => value === undefined || (getNodeType(value) === 'object' && Object.values(value as object).every(item => typeof item === 'string'));
	if (typeof entry.url !== 'string' && typeof entry.command !== 'string') { return 'needs a "command" or a "url".'; }
	if (typeof entry.url === 'string') {
		if (!entry.url.includes('${') && !URL.canParse(entry.url)) { return `"${entry.url}" is not a valid URL.`; }
	} else if (!(entry.command as string).trim()) {
		return '"command" must not be empty.';
	}
	if (entry.args !== undefined && !(Array.isArray(entry.args) && entry.args.every(arg => typeof arg === 'string'))) { return '"args" must be a list of strings.'; }
	if (!isStringMap(entry.env)) { return '"env" must map names to strings.'; }
	if (!isStringMap(entry.headers)) { return '"headers" must map names to strings.'; }
	return undefined;
}

/** Replace `${workspaceFolder}`, `${userHome}`, `${env:NAME}` and the like. Unknown variables are reported, not passed on. */
export function expandMcpVariables(entry: MCPConfigFileEntryJSON, lookup: (name: string) => string | undefined): { entry: MCPConfigFileEntryJSON; unresolved: string[] } {
	const unresolved = new Set<string>();
	const expand = (text: string) => text.replace(/\$\{([^}]+)\}/g, (whole, name: string) => {
		const value = lookup(name);
		if (value === undefined) { unresolved.add(name); }
		return value ?? whole;
	});
	const expandMap = (map: Record<string, string> | undefined) => map && Object.fromEntries(Object.entries(map).map(([key, value]) => [key, expand(value)]));
	return {
		entry: {
			...entry,
			...(entry.command !== undefined ? { command: expand(entry.command) } : {}),
			...(entry.args ? { args: entry.args.map(expand) } : {}),
			...(entry.cwd ? { cwd: expand(entry.cwd) } : {}),
			...(entry.url !== undefined ? { url: expand(String(entry.url)) as unknown as URL } : {}),
			...(entry.env ? { env: expandMap(entry.env) } : {}),
			...(entry.headers ? { headers: expandMap(entry.headers) } : {}),
		},
		unresolved: [...unresolved],
	};
}

// ---- tool names --------------------------------------------------------------------------

/** The strictest limit of the model providers. */
const MAX_TOOL_NAME_LENGTH = 64;

/** Short stable id. It starts with a letter because Gemini requires that of function names. */
export const mcpShortHash = (text: string) => `m${(hash(text) >>> 0).toString(36).padStart(5, '0').slice(-5)}`;

/**
 * Names under which a server's tools are offered to the model. They are unique across servers, accepted by
 * every provider, and the same after a reconnect or restart, so chat history and prompt caches stay valid.
 */
export function assignMcpToolNames(serverName: string, toolNames: readonly string[]): Map<string, string> {
	const originalOf = new Map<string, string>();
	const prefix = `${mcpShortHash(serverName)}_`;
	const room = MAX_TOOL_NAME_LENGTH - prefix.length;
	for (const original of toolNames) {
		let name = original.replace(/[^a-zA-Z0-9_-]/g, '_');
		if (name.length > room || originalOf.has(prefix + name)) {
			const suffix = `_${mcpShortHash(original)}`;
			name = name.slice(0, room - suffix.length) + suffix;
		}
		originalOf.set(prefix + name, original);
	}
	return originalOf;
}

// ---- tool arguments ----------------------------------------------------------------------

type RawSchema = Record<string, unknown>;
const isSchema = (value: unknown): value is RawSchema => !!value && typeof value === 'object' && !Array.isArray(value);

/**
 * Reduce a server's JSON Schema to the subset that every model provider accepts. References are inlined,
 * unions become their first concrete member, and unsupported keywords are dropped.
 */
export function toProviderSchema(raw: unknown): JsonToolSchema {
	const root = isSchema(raw) ? raw : {};
	const convert = (input: unknown, depth: number): JsonToolSchema => {
		if (!isSchema(input) || depth > 12) { return { type: 'string' }; }
		let schema = input;
		if (typeof schema.$ref === 'string') {
			const target = schema.$ref.startsWith('#/') ? schema.$ref.slice(2).split('/').reduce<unknown>((node, key) => isSchema(node) ? node[key.replace(/~1/g, '/').replace(/~0/g, '~')] : undefined, root) : undefined;
			schema = isSchema(target) ? { ...target, ...schema, $ref: undefined } : { ...schema, $ref: undefined };
			if (typeof (target as RawSchema | undefined)?.$ref === 'string') { return convert({ ...schema, $ref: (target as RawSchema).$ref }, depth + 1); }
		}
		for (const key of ['allOf', 'anyOf', 'oneOf']) {
			const members = Array.isArray(schema[key]) ? (schema[key] as unknown[]).filter(isSchema).filter(member => member.type !== 'null') : [];
			if (members.length === 0) { continue; }
			const consts = members.map(member => member.const);
			if (key !== 'allOf' && consts.every(value => typeof value === 'string')) {
				schema = { ...schema, type: 'string', enum: consts, [key]: undefined };
			} else {
				const merged = key === 'allOf' ? members.reduce((all, member) => ({ ...all, ...member, properties: { ...(all.properties as object), ...(member.properties as object) }, required: [...(all.required as string[] ?? []), ...(member.required as string[] ?? [])] }), {}) : members[0];
				schema = { ...merged, ...schema, ...(key === 'allOf' && schema.properties ? { properties: { ...(merged.properties as object), ...(schema.properties as object) } } : {}), [key]: undefined };
				if (typeof schema.$ref === 'string') { return convert(schema, depth + 1); }
			}
		}

		const types = (Array.isArray(schema.type) ? schema.type : [schema.type]).filter(type => typeof type === 'string' && type !== 'null') as string[];
		const type = types[0] ?? (schema.properties ? 'object' : schema.items ? 'array' : 'string');
		const result: JsonToolSchema = { type };
		if (typeof schema.description === 'string') { result.description = schema.description; }
		if (type === 'object') {
			const properties = isSchema(schema.properties) ? schema.properties : {};
			result.properties = Object.fromEntries(Object.entries(properties).map(([name, value]) => [name, convert(value, depth + 1)]));
			const required = Array.isArray(schema.required) ? [...new Set(schema.required)].filter((name): name is string => typeof name === 'string' && name in properties) : [];
			if (required.length > 0) { result.required = required; }
		}
		if (type === 'array') {
			result.items = convert(schema.items, depth + 1);
			if (typeof schema.minItems === 'number') { result.minItems = schema.minItems; }
		}
		if (type === 'string') {
			const values = Array.isArray(schema.enum) ? schema.enum : schema.const !== undefined ? [schema.const] : [];
			if (values.length > 0 && values.every(value => typeof value === 'string')) { result.enum = values as string[]; }
		}
		if (type === 'number' || type === 'integer') {
			if (typeof schema.minimum === 'number') { result.minimum = schema.minimum; }
			if (typeof schema.maximum === 'number') { result.maximum = schema.maximum; }
		}
		if (['boolean', 'number', 'string'].includes(typeof schema.default)) { result.default = schema.default as string; }
		return result;
	};
	return { ...convert({ ...root, type: 'object' }, 0), type: 'object' };
}

/** Models that call tools through text send every argument as a string. Restore the types the server asks for. */
export function coerceMcpArguments(args: Record<string, unknown>, schema: JsonToolSchema): Record<string, unknown> {
	const coerce = (value: unknown, type: string | undefined): unknown => {
		if (typeof value !== 'string' || !type || type === 'string') { return value; }
		if (type === 'number' || type === 'integer') {
			const number = Number(value);
			return value.trim() && Number.isFinite(number) ? number : value;
		}
		if (type === 'boolean') { return value === 'true' ? true : value === 'false' ? false : value; }
		try {
			const parsed = JSON.parse(value);
			return (type === 'array') === Array.isArray(parsed) && typeof parsed === 'object' ? parsed : value;
		} catch {
			return value;
		}
	};
	return Object.fromEntries(Object.entries(args).filter(([, value]) => value !== undefined).map(([name, value]) => [name, coerce(value, schema.properties?.[name]?.type)]));
}

// ---- tool results ------------------------------------------------------------------------

export const MCP_MAX_RESULT_CHARS = 100_000;
/** Base64 characters. Providers reject images above 5 MB. */
const MAX_IMAGE_CHARS = 5 * 1024 * 1024;
const MODEL_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'] as const;
type ModelImageType = typeof MODEL_IMAGE_TYPES[number];

type ContentItem = { type?: string; text?: unknown; data?: unknown; mimeType?: unknown; uri?: unknown; name?: unknown; resource?: { uri?: unknown; mimeType?: unknown; text?: unknown; blob?: unknown } };

/** Turn a tool result of any shape into text plus at most one image, within the limits of the model providers. */
export function toMcpToolCallResult(result: { content?: unknown; structuredContent?: unknown; toolResult?: unknown; isError?: unknown }, call: { toolName: string; serverName: string }): RawMCPToolCall {
	const text: string[] = [];
	let image: { data: string; mimeType: ModelImageType } | undefined;
	const addImage = (data: unknown, mimeType: unknown) => {
		const isSupported = MODEL_IMAGE_TYPES.includes(mimeType as ModelImageType);
		if (typeof data !== 'string' || !isSupported) {
			text.push(`[An image of type ${mimeType ?? 'unknown'} was left out: models cannot read this type.]`);
		} else if (data.length > MAX_IMAGE_CHARS) {
			text.push(`[An image was left out: it is larger than ${MAX_IMAGE_CHARS / 1024 / 1024} MB.]`);
		} else if (image) {
			text.push('[Another image was left out: only the first one is shown.]');
		} else {
			image = { data, mimeType: mimeType as ModelImageType };
		}
	};
	for (const item of Array.isArray(result.content) ? result.content as ContentItem[] : []) {
		switch (item?.type) {
			case 'text': text.push(String(item.text ?? '')); break;
			case 'image': addImage(item.data, item.mimeType); break;
			case 'audio': text.push(`[Audio of type ${item.mimeType ?? 'unknown'} was left out.]`); break;
			case 'resource_link': text.push(`[Resource: ${item.name ? `${item.name} ` : ''}${item.uri}]`); break;
			case 'resource':
				if (typeof item.resource?.text === 'string') {
					text.push(item.resource.text);
				} else if (String(item.resource?.mimeType).startsWith('image/')) {
					addImage(item.resource?.blob, item.resource?.mimeType);
				} else {
					text.push(`[Resource: ${item.resource?.uri ?? 'unknown'}${item.resource?.mimeType ? ` (${item.resource.mimeType})` : ''}]`);
				}
				break;
		}
	}
	const structured = result.structuredContent ?? result.toolResult;
	if (text.length === 0 && !image && structured !== undefined) {
		text.push(typeof structured === 'string' ? structured : JSON.stringify(structured, null, 2));
	}

	let joined = text.join('\n');
	if (joined.length > MCP_MAX_RESULT_CHARS) {
		const half = MCP_MAX_RESULT_CHARS / 2;
		joined = `${joined.slice(0, half)}\n\n... [${joined.length - 2 * half} characters left out. Ask the tool for less, if it allows that.] ...\n\n${joined.slice(-half)}`;
	}
	if (result.isError) {
		return { ...call, event: 'error', text: joined || 'The tool reported an error without a message.' };
	}
	return image
		? { ...call, event: 'image', image, text: joined || undefined }
		: { ...call, event: 'text', text: joined || '(The tool returned nothing.)' };
}
