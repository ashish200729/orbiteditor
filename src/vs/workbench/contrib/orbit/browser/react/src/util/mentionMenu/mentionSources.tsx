/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import type { LucideIcon } from 'lucide-react';
import { AtSign, Braces, CircleAlert, ClipboardPaste, File, FileDiff, Folder, GitCommitHorizontal, GitCompare, History, Link, MessageSquare, SquareTerminal } from 'lucide-react';
import { CancellationToken } from '../../../../../../../../base/common/cancellation.js';
import { basename, dirname, isEqualOrParent, relativePath } from '../../../../../../../../base/common/resources.js';
import { generateUuid } from '../../../../../../../../base/common/uuid.js';
import { URI } from '../../../../../../../../base/common/uri.js';
import { DocumentSymbol, SymbolKind } from '../../../../../../../../editor/common/languages.js';
import { TerminalCapability } from '../../../../../../../../platform/terminal/common/capabilities/capabilities.js';
import { IMarker, MarkerSeverity } from '../../../../../../../../platform/markers/common/markers.js';
import { QueryBuilder } from '../../../../../../../services/search/common/queryBuilder.js';
import { getWorkspaceSymbols } from '../../../../../../search/common/search.js';
import type { ITerminalInstance } from '../../../../../../terminal/browser/terminal.js';
import type { ContextAttachmentKind, StagingSelectionItem } from '../../../../../common/chatThreadServiceTypes.js';
import { createContextAttachment, isLargePaste, labelOfPaste, parseWebUrl } from '../../../../../common/contextAttachments.js';
import { scoreMention } from '../../../../../common/mentionSearch.js';
import type { ThreadType } from '../../../../chatThreadService.js';
import type { useAccessor } from '../services.js';

export type MentionCategoryId = 'files' | 'symbols' | 'git' | 'terminal' | 'problems' | 'chats' | 'link';

export type MentionPick =
	/** `later` replaces the selection once more is known, e.g. a downloaded page. */
	| { selection: StagingSelectionItem; later?: Promise<StagingSelectionItem | null> }
	/** Nothing to attach. The menu stays open and says why. */
	| { notice: string };

export type MentionItem = {
	/** Unique in the menu. */
	id: string;
	label: string;
	detail?: string;
	icon: LucideIcon;
} & (
		| { category: MentionCategoryId; pick?: undefined }
		| { category?: undefined; pick: () => MentionPick | Promise<MentionPick> }
	);

export type MentionContext = {
	accessor: ReturnType<typeof useAccessor>;
	threadId: string | undefined;
	folders: readonly URI[];
	/** Lets the file search reuse one directory scan while the menu is open. */
	cacheKey: string;
};

export const iconOfContextKind: Record<ContextAttachmentKind, LucideIcon> = {
	'git-uncommitted': FileDiff,
	'git-branch': GitCompare,
	'git-commit': GitCommitHorizontal,
	'git-log': History,
	'terminal': SquareTerminal,
	'problems': CircleAlert,
	'chat': MessageSquare,
	'link': Link,
	'paste': ClipboardPaste,
};

export const mentionCategories: readonly { id: MentionCategoryId; label: string; icon: LucideIcon; empty: string }[] = [
	{ id: 'files', label: 'Files & folders', icon: File, empty: 'No matching files' },
	{ id: 'symbols', label: 'Code symbols', icon: Braces, empty: 'Type the name of a function, class or type' },
	{ id: 'git', label: 'Git', icon: GitCompare, empty: 'This project has no Git repository' },
	{ id: 'terminal', label: 'Terminal output', icon: SquareTerminal, empty: 'No terminal is open' },
	{ id: 'problems', label: 'Problems', icon: CircleAlert, empty: 'The editor reports no problems' },
	{ id: 'chats', label: 'Past chats', icon: MessageSquare, empty: 'No earlier chats' },
	{ id: 'link', label: 'Link', icon: AtSign, empty: 'Paste or type a web address' },
];

const plural = (n: number, word: string) => `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`;

// ---------- files, folders ----------

const pathInProject = (ctx: MentionContext, uri: URI): string | null => {
	const folder = ctx.folders.find(f => isEqualOrParent(uri, f));
	if (!folder) return null;
	const rel = relativePath(folder, uri) ?? '';
	return ctx.folders.length > 1 ? `${basename(folder)}/${rel}` : rel;
};

const fileItem = (ctx: MentionContext, uri: URI, path: string): MentionItem => ({
	id: `file:${uri.toString()}`, label: basename(uri), detail: path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : undefined, icon: File,
	pick: () => ({ selection: { type: 'File', uri, language: ctx.accessor.get('ILanguageService').guessLanguageIdByFilepathOrFirstLine(uri) || '', state: { wasAddedAsCurrentFile: false } } }),
});

const recentFiles = (ctx: MentionContext, limit: number): MentionItem[] => {
	const items = new Map<string, MentionItem>();
	for (const entry of ctx.accessor.get('IHistoryService').getHistory()) {
		const uri = entry.resource;
		const path = uri && pathInProject(ctx, uri);
		if (!uri || !path) continue;
		const item = fileItem(ctx, uri, path);
		if (!items.has(item.id)) items.set(item.id, item);
		if (items.size === limit) break;
	}
	return [...items.values()];
};

const searchFiles = async (ctx: MentionContext, query: string, token: CancellationToken): Promise<MentionItem[]> => {
	if (ctx.folders.length === 0) return [];
	const builder = ctx.accessor.get('IInstantiationService').createInstance(QueryBuilder);
	const { results } = await ctx.accessor.get('ISearchService').fileSearch(builder.file([...ctx.folders], {
		_reason: 'orbitMention', filePattern: query, sortByScore: true, maxResults: 200, cacheKey: ctx.cacheKey, disregardSearchExcludeSettings: false,
	}), token);

	const files: MentionItem[] = [];
	const folders = new Map<string, MentionItem>();
	for (const { resource } of results) {
		const path = pathInProject(ctx, resource);
		if (!path) continue;
		files.push(fileItem(ctx, resource, path));
		for (let uri = dirname(resource), rel = pathInProject(ctx, uri); rel; uri = dirname(uri), rel = pathInProject(ctx, uri)) {
			const id = `folder:${uri.toString()}`;
			if (folders.has(id)) break;
			const folder = uri;
			folders.set(id, { id, label: basename(uri), detail: rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : undefined, icon: Folder, pick: () => ({ selection: { type: 'Folder', uri: folder } }) });
		}
	}
	return [...folders.values(), ...files];
};

/** Close the file search cache that a menu session opened. */
export const endMentionSession = (ctx: MentionContext) => { void ctx.accessor.get('ISearchService').clearCache(ctx.cacheKey); };

// ---------- symbols ----------

const containerKinds: ReadonlySet<SymbolKind> = new Set([SymbolKind.Class, SymbolKind.Interface, SymbolKind.Namespace, SymbolKind.Module, SymbolKind.Enum, SymbolKind.Struct, SymbolKind.Object]);

const symbolItem = (ctx: MentionContext, uri: URI, name: string, range: { startLineNumber: number; endLineNumber: number }): MentionItem => ({
	id: `symbol:${uri.toString()}:${range.startLineNumber}:${name}`, label: name, detail: `${pathInProject(ctx, uri) ?? basename(uri)}:${range.startLineNumber}`, icon: Braces,
	pick: () => ({
		selection: {
			type: 'CodeSelection', uri, symbolName: name, range: [range.startLineNumber, range.endLineNumber],
			language: ctx.accessor.get('ILanguageService').guessLanguageIdByFilepathOrFirstLine(uri) || '', state: { wasAddedAsCurrentFile: false },
		}
	}),
});

const symbolsOfActiveFile = async (ctx: MentionContext, token: CancellationToken): Promise<MentionItem[]> => {
	const editor = ctx.accessor.get('ICodeEditorService').getActiveCodeEditor();
	const model = editor?.getModel();
	if (!model || model.uri.scheme !== 'file') return [];
	const [provider] = ctx.accessor.get('ILanguageFeaturesService').documentSymbolProvider.ordered(model);
	const symbols = await provider?.provideDocumentSymbols(model, token);
	const items: MentionItem[] = [];
	const visit = (symbol: DocumentSymbol, parent: string) => {
		const name = parent ? `${parent}.${symbol.name}` : symbol.name;
		items.push(symbolItem(ctx, model.uri, name, symbol.range));
		if (containerKinds.has(symbol.kind)) symbol.children?.forEach(child => visit(child, name));
	};
	symbols?.forEach(symbol => visit(symbol, ''));
	return items;
};

const symbolsOfProject = async (ctx: MentionContext, query: string, token: CancellationToken): Promise<MentionItem[]> => {
	if (query.trim().length < 2) return [];
	const symbols = await getWorkspaceSymbols(query.trim(), token);
	return symbols
		.filter(({ symbol }) => pathInProject(ctx, symbol.location.uri) !== null)
		.slice(0, 100)
		.map(({ symbol }) => symbolItem(ctx, symbol.location.uri, symbol.name, symbol.location.range));
};

// ---------- git ----------

const repoRoot = async (ctx: MentionContext): Promise<string | null> => {
	const git = ctx.accessor.get('IAgentGitService');
	for (const folder of ctx.folders) {
		const root = await git.resolveRepoRootFromPath(folder.fsPath).catch(() => null);
		if (root) return root;
	}
	return null;
};

const pickDiff = async (ctx: MentionContext, kind: 'uncommitted' | 'branch'): Promise<MentionPick> => {
	const root = await repoRoot(ctx);
	if (!root) return { notice: 'This project has no Git repository.' };
	const diff = await ctx.accessor.get('IAgentGitService').getContextDiff(root, { kind });
	if (kind === 'branch' && !diff.base) return { notice: 'This repository has no main branch to compare with.' };
	if (!diff.text) return { notice: kind === 'branch' ? `This branch is the same as ${diff.base}.` : 'There are no uncommitted changes.' };
	return {
		selection: kind === 'branch'
			? createContextAttachment('git-branch', { id: root, label: `Changes vs ${diff.base}`, content: diff.text, fullLength: diff.fullLength })
			: createContextAttachment('git-uncommitted', { id: root, label: 'Uncommitted changes', content: diff.text, fullLength: diff.fullLength }),
	};
};

export const uncommittedChangesItem = (ctx: MentionContext): MentionItem => ({
	id: 'git:uncommitted', label: 'Uncommitted changes', detail: 'Diff of your working files', icon: FileDiff, pick: () => pickDiff(ctx, 'uncommitted'),
});

const gitItems = (ctx: MentionContext): MentionItem[] => ctx.folders.length === 0 ? [] : [
	uncommittedChangesItem(ctx),
	{ id: 'git:branch', label: 'Branch changes', detail: 'Diff against the main branch', icon: GitCompare, pick: () => pickDiff(ctx, 'branch') },
	{
		id: 'git:log', label: 'Recent commits', detail: 'Last 20 messages', icon: History,
		pick: async () => {
			const root = await repoRoot(ctx);
			const commits = root ? await ctx.accessor.get('IAgentGitService').getRecentCommits(root, 20) : [];
			if (!root || commits.length === 0) return { notice: 'There are no commits yet.' };
			return { selection: createContextAttachment('git-log', { id: root, label: 'Recent commits', content: commits.map(c => `${c.hash} ${c.subject} (${c.author}, ${c.when})`).join('\n') }) };
		},
	},
];

const commitItems = async (ctx: MentionContext): Promise<MentionItem[]> => {
	const root = await repoRoot(ctx);
	if (!root) return [];
	const git = ctx.accessor.get('IAgentGitService');
	return (await git.getRecentCommits(root, 30)).map((commit): MentionItem => ({
		id: `commit:${commit.hash}`, label: commit.subject, detail: `${commit.hash}, ${commit.when}`, icon: GitCommitHorizontal,
		pick: async () => {
			const diff = await git.getContextDiff(root, { kind: 'commit', hash: commit.hash });
			return { selection: createContextAttachment('git-commit', { id: commit.hash, label: `${commit.hash} ${commit.subject}`, content: diff.text, fullLength: diff.fullLength }) };
		},
	}));
};

// ---------- terminal ----------

const readTerminal = (terminal: ITerminalInstance): string => {
	const last = terminal.capabilities.get(TerminalCapability.CommandDetection)?.commands.at(-1);
	const output = last?.getOutput()?.trimEnd();
	if (last && output) return `$ ${last.command}\n${output}${last.exitCode ? `\n(exit code ${last.exitCode})` : ''}`;
	const lines: string[] = [];
	for (const line of terminal.xterm?.getBufferReverseIterator() ?? []) {
		if (lines.length || line.trim()) lines.push(line);
		if (lines.length === 1_000) break;
	}
	return lines.reverse().join('\n').trimStart();
};

const terminalItems = (ctx: MentionContext): MentionItem[] => ctx.accessor.get('ITerminalService').instances
	.filter(terminal => !terminal.shellLaunchConfig.hideFromUser)
	.map((terminal): MentionItem => ({
		id: `terminal:${terminal.instanceId}`, label: terminal.title || 'Terminal', icon: SquareTerminal,
		detail: terminal.capabilities.get(TerminalCapability.CommandDetection)?.commands.at(-1)?.command || 'Last output',
		pick: () => {
			const content = readTerminal(terminal);
			if (!content) return { notice: 'This terminal has no output yet.' };
			return { selection: createContextAttachment('terminal', { id: String(terminal.instanceId), label: terminal.title || 'Terminal', content }) };
		},
	}));

// ---------- problems ----------

export const projectProblems = (ctx: MentionContext): IMarker[] => ctx.accessor.get('IMarkerService')
	.read({ severities: MarkerSeverity.Error | MarkerSeverity.Warning })
	.filter(marker => pathInProject(ctx, marker.resource) !== null);

const summaryOfProblems = (markers: readonly IMarker[]): string => {
	const errors = markers.filter(m => m.severity === MarkerSeverity.Error).length;
	return [errors && plural(errors, 'error'), markers.length - errors && plural(markers.length - errors, 'warning')].filter(Boolean).join(', ');
};

const problemsItem = (ctx: MentionContext, id: string, label: string, markers: readonly IMarker[]): MentionItem => ({
	id: `problems:${id}`, label, detail: summaryOfProblems(markers), icon: CircleAlert,
	pick: () => ({
		selection: createContextAttachment('problems', {
			id, label, content: [...markers].sort((a, b) => b.severity - a.severity).map(m =>
				`${pathInProject(ctx, m.resource)}:${m.startLineNumber}:${m.startColumn} ${m.severity === MarkerSeverity.Error ? 'error' : 'warning'}: ${m.message}${m.source ? ` (${m.source})` : ''}`).join('\n'),
		})
	}),
});

export const allProblemsItem = (ctx: MentionContext, markers: readonly IMarker[]): MentionItem => problemsItem(ctx, 'all', 'All problems', markers);

const problemItems = (ctx: MentionContext): MentionItem[] => {
	const markers = projectProblems(ctx);
	if (markers.length === 0) return [];
	const byFile = new Map<string, IMarker[]>();
	for (const marker of markers) {
		const key = marker.resource.toString();
		byFile.set(key, [...byFile.get(key) ?? [], marker]);
	}
	return [
		allProblemsItem(ctx, markers),
		...[...byFile].slice(0, 50).map(([key, list]) => problemsItem(ctx, key, `Problems in ${basename(list[0].resource)}`, list)),
	];
};

// ---------- chats ----------

/** The first line the user wrote, which is how chats are named everywhere. */
export const titleOfThread = (thread: ThreadType): string => {
	const first = thread.messages.find(m => m.role === 'user');
	return first?.role === 'user' ? first.displayContent.replace(/\s+/g, ' ').trim() : '';
};

const transcriptOf = (thread: ThreadType): string => thread.messages.flatMap(m =>
	m.role === 'user' && m.displayContent.trim() ? [`User: ${m.displayContent.trim()}`]
		: m.role === 'assistant' && m.displayContent.trim() ? [`Assistant: ${m.displayContent.trim()}`]
			: []).join('\n\n');

export const formatAge = (iso: string): string => {
	const minutes = Math.max(0, (Date.now() - new Date(iso).getTime()) / 60_000);
	if (minutes < 1) return 'now';
	if (minutes < 60) return `${Math.floor(minutes)}m`;
	if (minutes < 24 * 60) return `${Math.floor(minutes / 60)}h`;
	return `${Math.floor(minutes / 60 / 24)}d`;
};

/** Other chats of the same surface, newest first. */
export const otherThreads = (ctx: MentionContext): ThreadType[] => {
	const { allThreads } = ctx.accessor.get('IChatThreadService').state;
	const scope = ctx.threadId ? allThreads[ctx.threadId]?.agentWorkspaceId : undefined;
	return Object.values(allThreads)
		.filter((t): t is ThreadType => !!t && t.id !== ctx.threadId && t.sessionKind !== 'side-chat' && t.agentWorkspaceId === scope && titleOfThread(t) !== '')
		.sort((a, b) => b.lastModified.localeCompare(a.lastModified));
};

const chatItems = (ctx: MentionContext): MentionItem[] => otherThreads(ctx).slice(0, 100).map((thread): MentionItem => {
	const label = titleOfThread(thread).slice(0, 120);
	return {
		id: `chat:${thread.id}`, label, detail: formatAge(thread.lastModified), icon: MessageSquare,
		pick: () => ({ selection: createContextAttachment('chat', { id: thread.id, label, content: transcriptOf(thread) }) }),
	};
});

// ---------- links ----------

/** The page as text, read in a hidden window with scripts off. Null when it cannot be read; the address is still attached. */
const download = async (ctx: MentionContext, url: string): Promise<StagingSelectionItem | null> => {
	const [content] = await ctx.accessor.get('IWebContentExtractorService').extract([URI.parse(url)]).catch(() => ['']);
	return content?.trim() ? createContextAttachment('link', { id: url, label: labelOfUrl(url), content: content.trim() }) : null;
};

const labelOfUrl = (url: string): string => url.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '');

const linkItem = (ctx: MentionContext, query: string): MentionItem[] => {
	const url = parseWebUrl(query);
	return url ? [{
		id: `link:${url}`, label: labelOfUrl(url), detail: 'Attach this page', icon: Link,
		pick: () => ({ selection: createContextAttachment('link', { id: url, label: labelOfUrl(url), content: '' }), later: download(ctx, url) }),
	}] : [];
};

// ---------- pasted text ----------

/** A chip for a very large paste, or null when the text belongs in the message box. */
export const attachmentForPaste = (text: string): StagingSelectionItem | null =>
	isLargePaste(text) ? createContextAttachment('paste', { id: generateUuid(), label: labelOfPaste(text), content: text }) : null;

// ---------- all together ----------

const MAX_ITEMS = 60;

/** Best matches first. The order of `items` breaks ties. */
export const rankMentions = (query: string, items: readonly MentionItem[]): MentionItem[] => {
	const seen = new Set<string>();
	return items
		.map((item, i) => ({ item, i, score: item.id.startsWith('link:') ? 1_000 : scoreMention(query, item.label, item.detail) }))
		.filter(({ item, score }) => score > 0 && !seen.has(item.id) && !!seen.add(item.id))
		.sort((a, b) => b.score - a.score || a.i - b.i)
		.slice(0, MAX_ITEMS)
		.map(({ item }) => item);
};

/** What can be listed at once, and what has to be looked up. */
export const listMentions = (ctx: MentionContext, category: MentionCategoryId | null, query: string): { now: MentionItem[]; lookups: ((token: CancellationToken) => Promise<MentionItem[]>)[] } => {
	switch (category) {
		case 'files': return { now: recentFiles(ctx, 10), lookups: [token => searchFiles(ctx, query, token)] };
		case 'symbols': return { now: [], lookups: [token => symbolsOfActiveFile(ctx, token), token => symbolsOfProject(ctx, query, token)] };
		case 'git': return { now: gitItems(ctx), lookups: [() => commitItems(ctx)] };
		case 'terminal': return { now: terminalItems(ctx), lookups: [] };
		case 'problems': return { now: problemItems(ctx), lookups: [] };
		case 'chats': return { now: chatItems(ctx), lookups: [] };
		case 'link': return { now: linkItem(ctx, query), lookups: [] };
		case null: {
			const categories = mentionCategories.map(({ id, label, icon }): MentionItem => ({ id: `category:${id}`, label, icon, category: id }));
			if (!query.trim()) return { now: [...recentFiles(ctx, 4), ...categories], lookups: [] };
			return {
				now: [...linkItem(ctx, query), ...recentFiles(ctx, 20), ...categories, ...gitItems(ctx), ...problemItems(ctx).slice(0, 1), ...terminalItems(ctx), ...chatItems(ctx)],
				lookups: [token => searchFiles(ctx, query, token), token => symbolsOfActiveFile(ctx, token), token => symbolsOfProject(ctx, query, token)],
			};
		}
	}
};
