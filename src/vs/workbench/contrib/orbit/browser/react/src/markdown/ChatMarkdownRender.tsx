/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import React, { JSX, useMemo, useState, useEffect, useRef } from 'react'
import { marked, MarkedToken, Token } from 'marked'

import { convertToVscodeLang, detectLanguage } from '../../../../common/helpers/languageHelpers.js'
import { useAccessor } from '../util/services.js'
import { URI } from '../../../../../../../base/common/uri.js'
import { isAbsolute } from '../../../../../../../base/common/path.js'
import { separateOutFirstLine } from '../../../../common/helpers/util.js'
import { CodespanLocationLink } from '../../../../common/chatThreadServiceTypes.js'
import { getBasename, getRelative, pathStringToUri, voidOpenFileFn } from '../sidebar-tsx/utils/fileUtils.js'
import { Check, Circle, CircleDot, Minus } from 'lucide-react'
import { isCompactCodeBlock, parseCodeFenceInfo, parseFileReference, splitTextWithFileReferences, FILE_LINK_STYLE_CLASS, FILE_LINK_INLINE_STYLE, INLINE_CODE_STYLE_CLASS } from './markdownStyleHelpers.js'
import { sanitizeSvgForRender } from './svgSanitizer.js'
import { CodeBlock } from './CodeBlock.js'
import { createIncrementalLexer } from './incremental.js'


export type ChatMessageLocation = {
	threadId: string;
	messageIdx: number;
}

type ApplyBoxLocation = ChatMessageLocation & { tokenIdx: string }

export const getApplyBoxId = ({ threadId, messageIdx, tokenIdx }: ApplyBoxLocation) => {
	return `${threadId}-${messageIdx}-${tokenIdx}`
}

function isValidUri(s: string): boolean {
	return s.length > 5 && isAbsolute(s) && !s.includes('//') && !s.includes('/*') // common case that is a false positive is comments like //
}

// Links in chat come from model/tool output. `marked` no longer strips dangerous schemes, so a
// `[x](javascript:...)` (or vbscript:/data:text/html/command:) would execute script when opened.
// Allow only known-safe schemes; scheme-less (relative/anchor) links are safe (no code execution).
const SAFE_LINK_SCHEMES = new Set(['http:', 'https:', 'mailto:', 'tel:', 'file:', 'vscode:', 'vscode-insiders:', 'vscode-remote:'])
function isSafeLinkHref(href: string | null | undefined): boolean {
	if (!href) { return false }
	// Strip control chars (newline/tab/null tricks like `java\nscript:` or `java\x00script:`)
	// FIRST, then trim. Trimming first would leave a control char that, once removed, exposes a
	// new leading space and defeats the `^scheme:` anchor below (`\x01 javascript:` becomes ` javascript:`).
	const cleaned = href.replace(/[\u0000-\u001F]/g, '').trim()
	const m = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(cleaned)
	if (!m) { return true } // no scheme → relative / anchor / protocol-relative — cannot execute script
	return SAFE_LINK_SCHEMES.has(m[1].toLowerCase() + ':')
}

// Mermaid diagram renderer
const MermaidRender = ({ code }: { code: string }) => {
	const [svg, setSvg] = useState<string>('')
	const [error, setError] = useState<string>('')
	const [isLoading, setIsLoading] = useState<boolean>(true)
	const containerRef = useRef<HTMLDivElement>(null)

	useEffect(() => {
		let mounted = true

		const renderDiagram = async () => {
			try {
				// Try to dynamically import mermaid
				// Use eval to prevent bundler from trying to resolve at build time
				const importMermaid = new Function('return import("mermaid")')
				const mermaidModule = await importMermaid()
				const mermaid = mermaidModule.default || mermaidModule

				// Initialize mermaid with theme settings
				mermaid.initialize({
					startOnLoad: false,
					theme: 'base',
					themeVariables: {
						primaryColor: 'var(--vscode-button-background)',
						primaryTextColor: 'var(--vscode-button-foreground)',
						primaryBorderColor: 'var(--vscode-button-border)',
						lineColor: 'var(--vscode-foreground)',
						secondaryColor: 'var(--vscode-button-secondaryBackground)',
						tertiaryColor: 'var(--vscode-editor-background)',
						background: 'var(--vscode-editor-background)',
						mainBkg: 'var(--vscode-editor-background)',
						textColor: 'var(--vscode-foreground)',
						fontSize: '14px',
					},
					flowchart: {
						useMaxWidth: true,
						htmlLabels: true,
						curve: 'basis'
					}
				})

				// Generate unique ID for this diagram
				const id = `mermaid-${Math.random().toString(36).substr(2, 9)}`

				// Render the diagram
				const { svg: renderedSvg } = await mermaid.render(id, code)

				if (mounted) {
					setSvg(renderedSvg)
					setError('')
					setIsLoading(false)
				}
			} catch (err) {
				if (mounted) {
					const errorMsg = err instanceof Error ? err.message : 'Failed to render diagram'
					// Check if it's a module loading error
					if (errorMsg.includes('module') || errorMsg.includes('import')) {
						setError('Mermaid library not available. Please install dependencies: npm install')
					} else {
						setError(errorMsg)
					}
					setIsLoading(false)
				}
			}
		}

		renderDiagram()

		return () => {
			mounted = false
		}
	}, [code])

	if (error) {
		return (
			<div className="p-3 my-2 bg-void-bg-1 border border-void-border-1 rounded text-void-fg-2 text-sm">
				<div className="font-medium mb-1">This diagram could not be drawn</div>
				<div className="text-xs text-void-fg-3 mb-2">{error}</div>
				<details className="mt-2">
					<summary className="cursor-pointer text-xs opacity-70 hover:opacity-100 select-none">Show diagram code</summary>
					<pre className="mt-2 text-xs overflow-x-auto p-2 bg-void-bg-2-alt/40 rounded border border-void-border-3/20">{code}</pre>
				</details>
			</div>
		)
	}

	if (isLoading || !svg) {
		return (
			<div className="p-3 my-2 bg-void-bg-1 border border-void-border-1 rounded flex items-center justify-center text-void-fg-3 text-sm">
				<span className="animate-pulse">Rendering diagram...</span>
			</div>
		)
	}

	return (
		<div
			ref={containerRef}
			className="mermaid-diagram my-3 p-3 bg-void-bg-1 border border-void-border-1 rounded overflow-x-auto"
			// Phase 1.9 (C9) fix: Mermaid's SVG output is concatenated into the DOM
			// via `dangerouslySetInnerHTML`. Mermaid's renderer is normally safe, but
			// the input (a Mermaid code block) comes from the LLM, which is
			// user-influenced. We run the SVG through a conservative sanitizer that
			// strips <script>, <foreignObject>, <iframe>, event handler attributes,
			// and javascript: URLs.
			dangerouslySetInnerHTML={{ __html: sanitizeSvgForRender(svg) }}
		/>
	)
}

// Renders a run of latex, e.g. $e^{i\\pi}$. KaTeX rendering is currently disabled; render the
// source as neutral inline text (previously it showed as red "error" text, which read as a failure
// to the user even though nothing was wrong).
const LatexRender = ({ latex }: { latex: string }) => {
	return <span className="font-mono text-[0.95em] opacity-90">{latex}</span>
}

const Codespan = ({ text, className, onClick, tooltip, variant = 'code' }: {
	text: string,
	className?: string,
	onClick?: () => void,
	tooltip?: string,
	variant?: 'code' | 'file',
}) => {
	const tooltipProps = tooltip ? {
		'data-tooltip-id': 'void-tooltip',
		'data-tooltip-content': tooltip,
		'data-tooltip-place': 'top',
	} as const : {};

	if (variant === 'file') {
		return (
			<span
				role={onClick ? 'link' : undefined}
				tabIndex={onClick ? 0 : undefined}
				className={`${FILE_LINK_STYLE_CLASS} ${className || ''}`}
				onClick={onClick}
				onKeyDown={onClick ? (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onClick(); } } : undefined}
				style={FILE_LINK_INLINE_STYLE}
				{...tooltipProps}
			>
				{text}
			</span>
		);
	}

	return (
		<code
			className={`${INLINE_CODE_STYLE_CLASS} ${className || ''}`}
			style={{ fontFamily: 'var(--vscode-editor-font-family, var(--monaco-monospace-font, monospace))' }}
			{...tooltipProps}
		>
			{text}
		</code>
	);
};

/**
 * Links resolved so far, so a file named twenty times is looked up once. A miss is only kept for the
 * message it was in: the agent may create the file later in the same chat.
 */
const linkCache = new Map<string, Promise<CodespanLocationLink>>();

const useFileReferenceLink = (text: string, { messageIdx, threadId }: ChatMessageLocation) => {
	const accessor = useAccessor();
	const chatThreadService = accessor.get('IChatThreadService');
	const reference = parseFileReference(text);
	const target = reference?.path;

	const stored = chatThreadService.getCodespanLink({ codespanStr: target ?? text, messageIdx, threadId });
	const [resolved, setResolved] = useState<CodespanLocationLink>(null);
	const link = stored ?? resolved;

	useEffect(() => {
		if (stored || !target) return;
		let cancelled = false;
		const hitKey = `${threadId}\n${target}`;
		const missKey = `${hitKey}\n${messageIdx}`;
		const request = linkCache.get(hitKey) ?? linkCache.get(missKey) ?? chatThreadService.generateCodespanLink({ codespanStr: target.replace(/^\.\//, ''), threadId });
		if (!linkCache.has(hitKey)) {
			linkCache.set(missKey, request);
		}
		request.then(result => {
			if (result) {
				linkCache.delete(missKey);
				linkCache.set(hitKey, request);
			}
			if (!cancelled) setResolved(result);
		}, () => { linkCache.delete(missKey); });
		return () => { cancelled = true; };
	}, [stored, target, threadId, messageIdx, chatThreadService]);

	if (!link) {
		return { displayText: text, onClick: undefined, tooltip: undefined };
	}

	const name = link.displayText || target || text;
	const lines = reference?.lines ?? (link.selection ? [link.selection.startLineNumber, link.selection.endLineNumber] as [number, number] : undefined);
	return {
		displayText: (isValidUri(name) ? getBasename(name) : name) + (reference?.suffix ?? ''),
		tooltip: getRelative(link.uri, accessor),
		onClick: () => voidOpenFileFn(link.uri, accessor, lines),
	};
};

// A name is only drawn as a link once it resolves. "Node.js" and "Next.js" look like files too.
const FileReferenceLink = ({ text, chatMessageLocation }: { text: string, chatMessageLocation: ChatMessageLocation }) => {
	const { displayText, onClick, tooltip } = useFileReferenceLink(text, chatMessageLocation);
	return onClick ? <Codespan text={displayText} variant="file" onClick={onClick} tooltip={tooltip} /> : <span>{text}</span>;
};

const CodespanWithLink = ({ text, chatMessageLocation }: { text: string, chatMessageLocation: ChatMessageLocation }) => {
	const { displayText, onClick, tooltip } = useFileReferenceLink(text, chatMessageLocation);
	return <Codespan text={displayText} onClick={onClick} variant={onClick ? 'file' : 'code'} tooltip={tooltip} />;
};

const ProjectLink = ({ href, text, chatMessageLocation }: { href: string, text: string, chatMessageLocation: ChatMessageLocation }) => {
	const { onClick, tooltip } = useFileReferenceLink(href, chatMessageLocation);
	return onClick ? <Codespan text={text} variant="file" onClick={onClick} tooltip={tooltip} /> : <span title={href}>{text}</span>;
};

const TextWithFileReferences = ({ text, chatMessageLocation }: { text: string, chatMessageLocation: ChatMessageLocation }) => {
	const segments = splitTextWithFileReferences(text);

	if (segments.length === 1 && segments[0].type === 'text') {
		return <span>{text}</span>;
	}

	return (
		<span>
			{segments.map((segment, index) => (
				segment.type === 'file'
					? <FileReferenceLink key={index} text={segment.value} chatMessageLocation={chatMessageLocation} />
					: <span key={index}>{segment.value}</span>
			))}
		</span>
	);
};

const TODO_ITEM_RE = /^\[(PENDING|IN_PROGRESS|\u2713|CANCELLED)\]\s+(.+?)(?:\s*<!--.*?-->)?$/;

const PlanStatusIcon = ({ status }: { status: string }) => {
	const [Icon, color] = status === '\u2713' ? [Check, 'var(--vscode-charts-green)'] as const
		: status === 'IN_PROGRESS' ? [CircleDot, 'var(--vscode-foreground)'] as const
			: status === 'CANCELLED' ? [Minus, 'var(--vscode-descriptionForeground)'] as const
				: [Circle, 'var(--vscode-descriptionForeground)'] as const;
	return <Icon size={14} strokeWidth={1.75} className='flex-shrink-0 mt-0.5' style={{ color }} aria-hidden />;
};

const paragraphToLatexSegments = (paragraphText: string) => {

	const segments: React.ReactNode[] = [];

	// Only treat `$...$` as LaTeX when the delimited span actually looks like math.
	// Prevents mangling ordinary currency in chat (e.g. "it costs $5 and $10 total"),
	// which previously got captured as an inline-math run and rendered as monospace.
	const looksLikeLatexMath = (input: string): boolean => {
		const candidate = /\$\$[\s\S]+?\$\$/.test(input)
			? input.match(/\$\$([\s\S]+?)\$\$/)?.[1]
			: input.match(/\$((?!\$).*?)\$/)?.[1];
		if (!candidate) { return false; }
		// LaTeX signals: backslash command, ^/_ scripts, braces, or common math operators.
		// A bare "$5 and $10" has none of these, so it stays plain text.
		return /[\\^_{}]|\\(frac|sqrt|sum|int|alpha|beta|pi|theta|cdot|times)/.test(candidate);
	};

	if (paragraphText
		&& !(paragraphText.includes('#') || paragraphText.includes('`')) // don't process latex if a codespan or header tag
		&& !/^[\w\s.()[\]{}]+$/.test(paragraphText) // don't process latex if string only contains alphanumeric chars, whitespace, periods, and brackets
		&& looksLikeLatexMath(paragraphText) // don't process latex unless the $...$ span actually looks like math (avoids currency false positives)
	) {
		const rawText = paragraphText;
		// Regular expressions to match LaTeX delimiters
		const displayMathRegex = /\$\$(.*?)\$\$/g;  // Display math: $$...$$
		const inlineMathRegex = /\$((?!\$).*?)\$/g; // Inline math: $...$ (but not $$)

		// Check if the paragraph contains any LaTeX expressions
		if (displayMathRegex.test(rawText) || inlineMathRegex.test(rawText)) {
			// Reset the regex state (since we used .test earlier)
			displayMathRegex.lastIndex = 0;
			inlineMathRegex.lastIndex = 0;

			// Parse the text into segments of regular text and LaTeX
			let lastIndex = 0;
			let segmentId = 0;

			// First replace display math ($$...$$)
			let match;
			while ((match = displayMathRegex.exec(rawText)) !== null) {
				const [fullMatch, formula] = match;
				const matchIndex = match.index;

				// Add text before the LaTeX expression
				if (matchIndex > lastIndex) {
					const textBefore = rawText.substring(lastIndex, matchIndex);
					segments.push(
						<span key={`text-${segmentId++}`}>
							{textBefore}
						</span>
					);
				}

				// Add the LaTeX expression
				segments.push(
					<LatexRender key={`latex-${segmentId++}`} latex={fullMatch} />
				);

				lastIndex = matchIndex + fullMatch.length;
			}

			// Add any remaining text (which might contain inline math)
			if (lastIndex < rawText.length) {
				const remainingText = rawText.substring(lastIndex);

				// Process inline math in the remaining text
				lastIndex = 0;
				inlineMathRegex.lastIndex = 0;
				const inlineSegments: React.ReactNode[] = [];

				while ((match = inlineMathRegex.exec(remainingText)) !== null) {
					const [fullMatch] = match;
					const matchIndex = match.index;

					// Add text before the inline LaTeX
					if (matchIndex > lastIndex) {
						const textBefore = remainingText.substring(lastIndex, matchIndex);
						inlineSegments.push(
							<span key={`inline-text-${segmentId++}`}>
								{textBefore}
							</span>
						);
					}

					// Add the inline LaTeX
					inlineSegments.push(
						<LatexRender key={`inline-latex-${segmentId++}`} latex={fullMatch} />
					);

					lastIndex = matchIndex + fullMatch.length;
				}

				// Add any remaining text after all inline math
				if (lastIndex < remainingText.length) {
					inlineSegments.push(
						<span key={`inline-final-${segmentId++}`}>
							{remainingText.substring(lastIndex)}
						</span>
					);
				}

				segments.push(...inlineSegments);
			}


		}
	}


	return segments
}


const resolveWorkspacePath = (path: string, accessor: ReturnType<typeof useAccessor>, threadId: string | undefined): URI | undefined => {
	if (path.includes('://') || isAbsolute(path)) {
		return pathStringToUri(path)
	}
	const folder = threadId ? accessor.get('IChatThreadService').getFolderUrisForThread(threadId)[0] : accessor.get('IWorkspaceContextService').getWorkspace().folders[0]?.uri
	return folder ? URI.joinPath(folder, path) : undefined
}

export type RenderTokenOptions = { isApplyEnabled?: boolean, isLinkDetectionEnabled?: boolean }
const RenderToken = ({ token, inPTag, codeURI, chatMessageLocation, tokenIdx, ...options }: { token: Token | string, inPTag?: boolean, codeURI?: URI, chatMessageLocation?: ChatMessageLocation, tokenIdx: string, } & RenderTokenOptions): React.ReactNode => {
	const accessor = useAccessor()
	const languageService = accessor.get('ILanguageService')

	// deal with built-in tokens first (assume marked token)
	const t = token as MarkedToken

	if (t.raw.trim() === '') {
		return null;
	}

	if (t.type === 'space') {
		return <span>{t.raw}</span>
	}

	if (t.type === 'code') {
		const [firstLine, remainingContents] = separateOutFirstLine(t.text)
		const firstLineIsURI = isValidUri(firstLine) && !codeURI
		const contents = firstLineIsURI ? (remainingContents?.trimStart() || '') : t.text // exclude first-line URI from contents

		if (!contents) return null

		// Check for mermaid diagrams
		if (t.lang === 'mermaid') {
			return <MermaidRender code={contents} />
		}

		// Single-line output/commands → compact pill (Cursor-style), not a full block
		if (isCompactCodeBlock(contents, options)) {
			return (
				<code className="@@orbit-inline-code">
					{contents.trim()}
				</code>
			)
		}

		const fence = parseCodeFenceInfo(t.lang)
		const uri = codeURI ?? (firstLineIsURI ? URI.file(firstLine) : fence.path ? resolveWorkspacePath(fence.path, accessor, chatMessageLocation?.threadId) : undefined)
		// markdown names differ from VS Code's (bash is shellscript); without a name, go by the file and its contents
		const language = fence.lang ? convertToVscodeLang(languageService, fence.lang) : detectLanguage(languageService, { uri: uri ?? null, fileContents: contents })
		const isClosed = /(^|\n)\s*(`{3,}|~{3,})\s*$/.test(t.raw.trimEnd()) && t.raw.trimEnd().length > (t.lang?.length ?? 0) + 3

		return <CodeBlock
			code={contents.trimEnd()}
			language={language}
			languageLabel={fence.lang}
			uri={uri}
			startLine={fence.startLine}
			isClosed={isClosed}
			applyBoxId={options.isApplyEnabled && chatMessageLocation ? getApplyBoxId({ ...chatMessageLocation, tokenIdx }) : undefined}
		/>
	}

	if (t.type === 'heading') {

		const HeadingTag = `h${t.depth}` as keyof JSX.IntrinsicElements

		return <HeadingTag>
			<ChatMarkdownRender chatMessageLocation={chatMessageLocation} string={t.text} inPTag={true} codeURI={codeURI} {...options} />
		</HeadingTag>
	}

	if (t.type === 'table') {
		const cell = (text: string) => <ChatMarkdownRender chatMessageLocation={chatMessageLocation} string={text} inPTag={true} codeURI={codeURI} {...options} />
		return (
			<div className='@@ot-table' tabIndex={0} role='region' aria-label='Table'>
				<table>
					<thead>
						<tr>{t.header.map((h, i) => <th key={i} style={{ textAlign: t.align[i] ?? 'left' }}>{cell(h.text)}</th>)}</tr>
					</thead>
					<tbody>
						{t.rows.map((row, i) => <tr key={i}>{row.map((r, j) => <td key={j} style={{ textAlign: t.align[j] ?? 'left' }}>{cell(r.text)}</td>)}</tr>)}
					</tbody>
				</table>
			</div>
		)
	}

	if (t.type === 'hr') {
		return <hr />
	}

	if (t.type === 'blockquote') {
		return (
			<blockquote>
				<ChatMarkdownRender
					chatMessageLocation={chatMessageLocation}
					string={t.text}
					inPTag={true}
					codeURI={codeURI}
					{...options}
				/>
			</blockquote>
		)
	}

	if (t.type === 'list_item') {
		// Default checkbox rendering for non-numbered todos
		return <li>
			<input type='checkbox' checked={t.checked} readOnly />
			<span>
				<ChatMarkdownRender chatMessageLocation={chatMessageLocation} string={t.text} inPTag={true} codeURI={codeURI} {...options} />
			</span>
		</li>
	}

	if (t.type === 'list') {
		if (t.ordered && t.items.some(item => TODO_ITEM_RE.test(item.text))) {
			return (
				<ul className="list-none @@ot-plan-list">
					{t.items.map((item, index) => {
						const [, status, content] = TODO_ITEM_RE.exec(item.text) ?? [undefined, 'PENDING', item.text]
						const isDone = status === '\u2713' || status === 'CANCELLED'
						return (
							<li key={index} className="flex items-start gap-2">
								<PlanStatusIcon status={status} />
								<span className={`flex-1 min-w-0 ${isDone ? 'line-through opacity-60' : ''}`}>
									<ChatMarkdownRender chatMessageLocation={chatMessageLocation} string={content} inPTag={true} codeURI={codeURI} {...options} />
								</span>
							</li>
						)
					})}
				</ul>
			)
		}

		// Regular list rendering for non-todo lists
		const ListTag = t.ordered ? 'ol' : 'ul'
		const listClassName = t.ordered
			? 'list-decimal'
			: 'list-disc'

		return (
			<ListTag start={t.start ? t.start : undefined} className={listClassName}>
				{t.items.map((item, index) => (
					<li key={index}>
						{item.task && (
							<input type='checkbox' checked={item.checked} readOnly className="mr-1.5" />
						)}
						<span className="inline">
							<ChatMarkdownRender chatMessageLocation={chatMessageLocation} string={item.text} inPTag={true} {...options} />
						</span>
					</li>
				))}
			</ListTag>
		)
	}

	if (t.type === 'paragraph') {

		// check for latex
		const latexSegments = paragraphToLatexSegments(t.raw)
		if (latexSegments.length !== 0) {
			if (inPTag) {
				return <span className='block'>{latexSegments}</span>;
			}
			return <p>{latexSegments}</p>;
		}

		// if no latex, default behavior
		const contents = <>
			{t.tokens.map((token, index) => (
				<RenderToken key={index}
					token={token}
					tokenIdx={`${tokenIdx ? `${tokenIdx}-` : ''}${index}`} // assign a unique tokenId to inPTag components
					chatMessageLocation={chatMessageLocation}
					inPTag={true}
					{...options}
				/>
			))}
		</>

		if (inPTag) return <span className='block'>{contents}</span>
		return <p>{contents}</p>
	}

	if (t.type === 'text' || t.type === 'escape') {
		if (options.isLinkDetectionEnabled && chatMessageLocation) {
			return <TextWithFileReferences text={t.raw} chatMessageLocation={chatMessageLocation} />;
		}
		return <span>{t.raw}</span>;
	}

	if (t.type === 'html') {
		// Handle collapsible details/summary tags
		const htmlContent = t.raw.trim()

		// Check if this is a details block
		if (htmlContent.startsWith('<details>') || htmlContent.startsWith('<details ')) {
			// Extract content between details tags
			const detailsMatch = htmlContent.match(/<details[^>]*>([\s\S]*?)<\/details>/i)
			if (detailsMatch) {
				const innerContent = detailsMatch[1]
				const summaryMatch = innerContent.match(/<summary[^>]*>([\s\S]*?)<\/summary>/i)
				const summaryText = summaryMatch ? summaryMatch[1].trim() : 'Details'
				const restContent = summaryMatch
					? innerContent.replace(summaryMatch[0], '').trim()
					: innerContent.trim()

				return (
					<details className="my-2 p-3 bg-void-bg-1/50 border border-void-border-3/30 rounded">
						<summary className="cursor-pointer font-medium text-void-fg-1 hover:text-void-fg-2 select-none">
							{summaryText}
						</summary>
						<div className="mt-2 pl-2">
							<ChatMarkdownRender
								chatMessageLocation={chatMessageLocation}
								string={restContent}
								inPTag={false}
								codeURI={codeURI}
								{...options}
							/>
						</div>
					</details>
				)
			}
		}

		// For other HTML, just render as text for safety
		return <span>{t.raw}</span>
	}

	if (t.type === 'def') {
		return <></> // Definitions are typically not rendered
	}

	if (t.type === 'link') {
		// A link to a file in the project, e.g. [math](src/math.ts#L6)
		const href = t.href.replace(/^file:\/\//, '')
		if (options.isLinkDetectionEnabled && chatMessageLocation && !/^[a-z][a-z0-9+.-]*:/i.test(href) && parseFileReference(href)) {
			return <ProjectLink href={decodeURI(href)} text={t.text} chatMessageLocation={chatMessageLocation} />
		}

		// Links can contain other tokens (like code, strong, em), need to render them
		const linkContent = ('tokens' in t && t.tokens) ? (
			t.tokens.map((token, index) => (
				<RenderToken
					key={index}
					token={token}
					tokenIdx={`${tokenIdx}-link-${index}`}
					chatMessageLocation={chatMessageLocation}
					inPTag={true}
					codeURI={codeURI}
					{...options}
					isLinkDetectionEnabled={false} // a file link inside a link would open twice
				/>
			))
		) : t.text

		// Model/tool output can contain dangerous link schemes (javascript:, data:text/html, …).
		// Render only known-safe schemes as clickable links; downgrade anything else to plain text.
		if (!isSafeLinkHref(t.href)) {
			return <span title={t.href}>{linkContent}</span>
		}
		return (
			<a
				// Phase 2.18 (H25) fix: add rel="noopener noreferrer" and target="_blank"
				// to defend against tab-nabbing (a window.open()'d page can read
				// window.opener and navigate the original tab). Also pass the same
				// windowFeatures string to window.open for older browsers that don't
				// honor the rel attribute from a programmatic open.
				onClick={(e) => { e.preventDefault(); window.open(t.href, '_blank', 'noopener,noreferrer') }}
				href={t.href}
				target="_blank"
				rel="noopener noreferrer"
				title={t.title ?? undefined}
				className='cursor-pointer underline underline-offset-2 transition-colors duration-150 text-[var(--vscode-textLink-foreground,var(--void-link-color))] decoration-[color-mix(in_srgb,var(--vscode-textLink-foreground,#3794ff)_35%,transparent)] hover:decoration-[var(--vscode-textLink-foreground,var(--void-link-color))]'
			>
				{linkContent}
			</a>
		)
	}

	if (t.type === 'image') {
		// Only render images from safe schemes (http/https/file/vscode or data:image). A model can
		// otherwise emit `![x](javascript:...)`-style or other dangerous src values; unsafe ones fall
		// back to the alt text.
		const isSafeImg = /^data:image\//i.test((t.href ?? '').trim()) || isSafeLinkHref(t.href)
		if (!isSafeImg) {
			return <span title={t.href}>{t.text || t.href}</span>
		}
		return <img
			src={t.href}
			alt={t.text}
			title={t.title ?? undefined}

		/>
	}

	if (t.type === 'strong') {
		if (parseFileReference(t.text) && options.isLinkDetectionEnabled && chatMessageLocation) {
			return (
				<strong className='font-semibold'>
					<FileReferenceLink text={t.text} chatMessageLocation={chatMessageLocation} />
				</strong>
			);
		}

		if ('tokens' in t && t.tokens) {
			return <strong className='font-semibold text-void-fg-1'>
				{t.tokens.map((token, index) => (
					<RenderToken
						key={index}
						token={token}
						tokenIdx={`${tokenIdx}-strong-${index}`}
						chatMessageLocation={chatMessageLocation}
						inPTag={true}
						codeURI={codeURI}
						{...options}
					/>
				))}
			</strong>
		}
		return <strong className='font-semibold text-void-fg-1'>{t.text}</strong>
	}

	if (t.type === 'em') {
		// Em tags can contain other tokens, need to render them
		if ('tokens' in t && t.tokens) {
			return <em>
				{t.tokens.map((token, index) => (
					<RenderToken
						key={index}
						token={token}
						tokenIdx={`${tokenIdx}-em-${index}`}
						chatMessageLocation={chatMessageLocation}
						inPTag={true}
						codeURI={codeURI}
						{...options}
					/>
				))}
			</em>
		}
		return <em>{t.text}</em>
	}

	// inline code
	if (t.type === 'codespan') {

		if (options.isLinkDetectionEnabled && chatMessageLocation) {
			return <CodespanWithLink
				text={t.text}
				chatMessageLocation={chatMessageLocation}
			/>
		}

		return <Codespan text={t.text} />
	}

	if (t.type === 'br') {
		return <br />
	}

	// strikethrough
	if (t.type === 'del') {
		// Del tags can contain other tokens, need to render them
		if ('tokens' in t && t.tokens) {
			return <del>
				{t.tokens.map((token, index) => (
					<RenderToken
						key={index}
						token={token}
						tokenIdx={`${tokenIdx}-del-${index}`}
						chatMessageLocation={chatMessageLocation}
						inPTag={true}
						codeURI={codeURI}
						{...options}
					/>
				))}
			</del>
		}
		return <del>{t.text}</del>
	}
	return <span>{(t as Token).raw}</span>
}


// Streaming performance: during token streaming the parent re-lexes the growing string on every
// chunk, producing a fresh token array each time. Without memoization React re-renders EVERY block
// (hundreds of DOM nodes diffed per token = O(n²) jank). marked gives each block token a stable
// `.raw` source string, so a block that has already "closed" has identical `raw` across renders —
// we skip re-rendering it and only the last, still-streaming block updates.
const MemoRenderToken = React.memo(
	RenderToken,
	(prev, next) => {
		const pRaw = typeof prev.token === 'object' ? prev.token.raw : prev.token
		const nRaw = typeof next.token === 'object' ? next.token.raw : next.token
		return (
			pRaw === nRaw &&
			prev.inPTag === next.inPTag &&
			prev.tokenIdx === next.tokenIdx &&
			prev.codeURI === next.codeURI &&
			prev.chatMessageLocation === next.chatMessageLocation &&
			prev.isApplyEnabled === next.isApplyEnabled &&
			prev.isLinkDetectionEnabled === next.isLinkDetectionEnabled
		)
	},
)

export const ChatMarkdownRender = ({ string, inPTag = false, chatMessageLocation, ...options }: { string: string, inPTag?: boolean, codeURI?: URI, chatMessageLocation: ChatMessageLocation | undefined } & RenderTokenOptions) => {
	const [lex] = useState(() => createIncrementalLexer<Token>(source => marked.lexer(source))) // https://marked.js.org/using_pro#renderer
	const tokens = useMemo(() => lex(string.replaceAll('\n•', '\n\n•')), [lex, string])
	return (
		<>
			{tokens.map((token, index) => (
				<MemoRenderToken key={index} token={token} inPTag={inPTag} chatMessageLocation={chatMessageLocation} tokenIdx={index + ''} {...options} />
			))}
		</>
	)
}
