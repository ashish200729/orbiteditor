/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import { InternalToolInfo } from './prompt/prompts.js'
import { ToolName, ToolParamName } from './toolsServiceTypes.js'
import { ChatMode, ModelSelection, ModelSelectionOptions, OverridesOfModel, ProviderName, RefreshableProviderName, SettingsOfProvider } from './orbitSettingsTypes.js'


export const errorDetails = (fullError: Error | null): string | null => {
	if (fullError === null) {
		return null
	}
	else if (typeof fullError === 'object') {
		if (Object.keys(fullError).length === 0) return null
		return JSON.stringify(fullError, null, 2)
	}
	else if (typeof fullError === 'string') {
		return null
	}
	return null
}

export const getErrorMessage: (error: unknown) => string = (error) => {
	if (error instanceof Error) return `${error.name}: ${error.message}`
	return error + ''
}

export type JsonToolSchema = {
	type: string;
	properties?: Record<string, JsonToolSchema>;
	required?: string[];
	description?: string;
	enum?: string[];
	minimum?: number;
	maximum?: number;
	items?: JsonToolSchema;
	minItems?: number;
	default?: boolean | number | string;
}



// Supported image MIME types for Anthropic API
type AnthropicImageMimeType = 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp'

export type AnthropicLLMChatMessage = {
	role: 'assistant',
	content: string | (AnthropicThinkingBlock | { type: 'text'; text: string }
		| { type: 'tool_use'; name: string; input: Record<string, any>; id: string; }
	)[];
} | {
	role: 'user',
	content: string | (
		| { type: 'text'; text: string; }
		| { type: 'tool_result'; tool_use_id: string; content: string; }
		| { type: 'image'; source: { type: 'base64'; media_type: AnthropicImageMimeType; data: string } }
	)[]
}
export type OpenAILLMChatMessage = {
	role: 'system' | 'developer';
	content: string;
} | {
	role: 'assistant',
	content: string | (AnthropicThinkingBlock | { type: 'text'; text: string })[];
	tool_calls?: { type: 'function'; id: string; function: { name: string; arguments: string; } }[];
	/** Reasoning returned to chat-completions servers. Which fields are set depends on the provider. */
	reasoning_content?: string;
	reasoning?: string;
	reasoning_details?: unknown[];
	/** Read only by the Responses API transport, which turns these into `reasoning` input items. */
	responsesReasoning?: OpenAIReasoningItem[];
} | {
	role: 'tool',
	content: string;
	tool_call_id: string;
} | {
	role: 'user';
	content: string | Array<{ type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } }>;
}

export type GeminiLLMChatMessage = {
	role: 'model'
	parts: (
		| { text: string; thoughtSignature?: string }
		| { functionCall: { id: string; name: ToolName, args: Record<string, unknown> }; thoughtSignature?: string }
	)[];
} | {
	role: 'user';
	parts: (
		| { text: string; }
		| { functionResponse: { id: string; name: ToolName, response: { output: string } } }
		| { inlineData: { mimeType: string; data: string } }
	)[];
}

export type LLMChatMessage = AnthropicLLMChatMessage | OpenAILLMChatMessage | GeminiLLMChatMessage



export type LLMFIMMessage = {
	prefix: string;
	suffix: string;
	stopTokens: string[];
}


export type RawToolParamsObj = {
	[paramName in ToolParamName<ToolName>]?: string;
}
export type RawToolCallObj = {
	name: ToolName;
	rawParams: RawToolParamsObj;
	doneParams: ToolParamName<ToolName>[];
	id: string;
	isDone: boolean;
};

export type AnthropicThinkingBlock = { type: 'thinking'; thinking: any; signature: string; } | { type: 'redacted_thinking', data: any }

/** One encrypted reasoning item from an OpenAI-style Responses API. */
export type OpenAIReasoningItem = {
	type: 'openai_reasoning';
	providerName: ProviderName; // encrypted reasoning is only readable by the service that wrote it
	encrypted_content: string;
	summary: { type: 'summary_text'; text: string }[];
	beforeToolId?: string; // the tool call this item came before, if any; otherwise it came before the text
}

/**
 * Opaque reasoning that a provider needs back, unchanged, on the next request. Stored on the assistant
 * message; each transport replays only the kinds it wrote. The name is historical (it is persisted).
 */
export type AnthropicReasoning =
	| AnthropicThinkingBlock
	/** Original order of the blocks in one Anthropic response. `text` holds the length of that text block. */
	| { type: 'anthropic_order'; order: ({ thinking: number } | { text: number } | { tool: string })[] }
	| OpenAIReasoningItem
	| { type: 'gemini_signature'; signature: string; toolId?: string }
	| { type: 'openrouter_reasoning'; details: unknown[] }

/** Set as the only tool parameter when the model's arguments could not be read as JSON. */
export const MALFORMED_TOOL_ARGS_KEY = '_malformed_arguments'

/** The error to give the model when its tool arguments were not valid JSON, or undefined when they were. */
export const malformedToolArgsMessage = (rawParams: object): string | undefined => {
	const raw = (rawParams as Record<string, unknown>)[MALFORMED_TOOL_ARGS_KEY]
	if (typeof raw !== 'string') return undefined
	return `The tool was not run: its arguments were not valid JSON, or were cut off before the end. Call it again with complete, valid JSON arguments. For a large file, write it in smaller pieces.`
}

/** Real token usage reported by a provider for a single completion. All fields optional
 * because providers report different subsets; consumers must tolerate missing values and
 * never assume this reflects the full request (some providers omit usage entirely). */
export type LLMUsage = {
	promptTokens?: number;
	completionTokens?: number;
	totalTokens?: number;
	/** Prompt-cache read/write token counts, when available. Both are already included in promptTokens. */
	cacheReadTokens?: number;
	cacheWriteTokens?: number;
}

export type OnText = (p: { fullText: string; fullReasoning: string; toolCall?: RawToolCallObj; toolCalls?: RawToolCallObj[] }) => void
export type OnFinalMessage = (p: { fullText: string; fullReasoning: string; toolCall?: RawToolCallObj; toolCalls?: RawToolCallObj[]; anthropicReasoning: AnthropicReasoning[] | null; usage?: LLMUsage }) => void // id is tool_use_id
export type OnError = (p: { message: string; fullError: Error | null }) => void
export type OnAbort = () => void
export type AbortRef = { current: (() => void) | null }


export type ToolPolicy = {
	/** Allowlist of built-in tool names. If omitted, all built-in tools allowed unless denied. */
	allowedBuiltinTools?: ToolName[];
	/** Deny-list of built-in tool names. Applied before allowedBuiltinTools (deny-first). */
	disallowedBuiltinTools?: ToolName[];
	/** When true, only MCP tools annotated readOnly are allowed. */
	allowReadOnlyMcpOnly?: boolean;
	/** When true, the `task` (delegation) tool and similar are blocked. Sub-agents must always have this true. */
	denyDelegation?: boolean;
}

type SendLLMPolicyType = {
	toolPolicy?: ToolPolicy;
}

// service types
type SendLLMType = {
	messagesType: 'chatMessages';
	messages: LLMChatMessage[]; // the type of raw chat messages that we send to Anthropic, OAI, etc
	separateSystemMessage: string | undefined;
	chatMode: ChatMode | null;
} | {
	messagesType: 'FIMMessage';
	messages: LLMFIMMessage;
	separateSystemMessage?: undefined;
	chatMode?: undefined;
}

export type ServiceSendLLMMessageParams = {
	onText: OnText;
	onFinalMessage: OnFinalMessage;
	onError: OnError;
	logging: { loggingName: string, loggingExtras?: { [k: string]: any } };
	modelSelection: ModelSelection | null;
	modelSelectionOptions: ModelSelectionOptions | undefined;
	overridesOfModel: OverridesOfModel | undefined;
	onAbort: OnAbort;
	/** When true, main process skips IPC onText events (e.g. sub-agents). */
	suppressStreamingEvents?: boolean;
	/** Thread-scoped MCP tool set; avoids consulting the UI workspace at send time. */
	mcpToolsOverride?: InternalToolInfo[];
} & SendLLMType & SendLLMPolicyType;

// params to the true sendLLMMessage function
export type SendLLMMessageParams = {
	onText: OnText;
	onFinalMessage: OnFinalMessage;
	onError: OnError;
	logging: { loggingName: string, loggingExtras?: { [k: string]: any } };
	abortRef: AbortRef;

	modelSelection: ModelSelection;
	modelSelectionOptions: ModelSelectionOptions | undefined;
	overridesOfModel: OverridesOfModel | undefined;

	settingsOfProvider: SettingsOfProvider;
	mcpTools: InternalToolInfo[] | undefined;
} & SendLLMType & SendLLMPolicyType



// can't send functions across a proxy, use listeners instead
export type BlockedMainLLMMessageParams = 'onText' | 'onFinalMessage' | 'onError' | 'abortRef'
export type MainSendLLMMessageParams = Omit<SendLLMMessageParams, BlockedMainLLMMessageParams> & { requestId: string; suppressStreamingEvents?: boolean } & SendLLMType

export type MainLLMMessageAbortParams = { requestId: string }

export type EventLLMMessageOnTextParams = Parameters<OnText>[0] & { requestId: string }
export type EventLLMMessageOnFinalMessageParams = Parameters<OnFinalMessage>[0] & { requestId: string }
export type EventLLMMessageOnErrorParams = Parameters<OnError>[0] & { requestId: string }

// service -> main -> internal -> event (back to main)
// (browser)









// These are from 'ollama' SDK
interface OllamaModelDetails {
	parent_model: string;
	format: string;
	family: string;
	families: string[];
	parameter_size: string;
	quantization_level: string;
}

export type OllamaModelResponse = {
	name: string;
	modified_at: Date;
	size: number;
	digest: string;
	details: OllamaModelDetails;
	expires_at: Date;
	size_vram: number;
}

export type OpenaiCompatibleModelResponse = {
	id: string;
	created: number;
	object: 'model';
	owned_by: string;
}

/** What a provider's own API reports about one of its models. Every field is optional: servers report different subsets. */
export type DetectedModelInfo = {
	modelName: string;
	contextWindow?: number;
	maxOutputTokens?: number;
	supportsTools?: boolean;
	supportsVision?: boolean;
	/** Whether the model can think, when the server says so. */
	supportsReasoning?: boolean;
	supportsFIM?: boolean;
}

export type TestConnectionResult = { ok: true, latencyMs: number, modelCount?: number } | { ok: false, message: string }

export type ClinePassModelResponse = {
	modelName: string;
	contextWindow?: number;
	maxTokens?: number;
	supportsTools?: boolean;
	supportsReasoning?: boolean;
	supportsImages?: boolean;
	inputPrice?: number;
	outputPrice?: number;
}



// params to the true list fn
export type ModelListParams<ModelResponse> = {
	providerName: ProviderName;
	settingsOfProvider: SettingsOfProvider;
	onSuccess: (param: { models: ModelResponse[], detected?: DetectedModelInfo[] }) => void;
	onError: (param: { error: string }) => void;
}

// params to the service
export type ServiceModelListParams<modelResponse> = {
	providerName: RefreshableProviderName;
	onSuccess: (param: { models: modelResponse[], detected?: DetectedModelInfo[] }) => void;
	onError: (param: { error: any }) => void;
}

export type ClinePassServiceModelListParams<modelResponse> = {
	onSuccess: (param: { models: modelResponse[] }) => void;
	onError: (param: { error: any }) => void;
}

type BlockedMainModelListParams = 'onSuccess' | 'onError'
export type MainModelListParams<modelResponse> = Omit<ModelListParams<modelResponse>, BlockedMainModelListParams> & { providerName: RefreshableProviderName, requestId: string }
export type MainClinePassProviderListParams<modelResponse> = Omit<ModelListParams<modelResponse>, BlockedMainModelListParams> & { providerName: 'clinePass', requestId: string }

export type EventModelListOnSuccessParams<modelResponse> = Parameters<ModelListParams<modelResponse>['onSuccess']>[0] & { requestId: string }
export type EventModelListOnErrorParams<modelResponse> = Parameters<ModelListParams<modelResponse>['onError']>[0] & { requestId: string }


