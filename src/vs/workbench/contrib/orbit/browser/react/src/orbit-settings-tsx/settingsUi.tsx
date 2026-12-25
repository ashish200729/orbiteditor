/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import React, { createContext, useCallback, useContext, useEffect, useId, useRef, useState } from 'react'
import { Check, ChevronDown, ChevronRight, Eye, EyeOff, Loader2, Search, X, type LucideIcon } from 'lucide-react'
import { useAccessor } from '../util/services.js'

// Controls shared by Settings, onboarding and Customize.

// ─── Search ──────────────────────────────────────────────────────────────────────

/** `query` is lower case. `parentMatches` is set once a section or page title matched, so all of its rows show. */
const SearchContext = createContext<{ query: string; parentMatches: boolean }>({ query: '', parentMatches: false })
export const SettingsSearch = ({ query, children }: { query: string; children: React.ReactNode }) => (
	<SearchContext.Provider value={{ query: query.trim().toLowerCase(), parentMatches: false }}>{children}</SearchContext.Provider>
)

const everyWordIn = (query: string, text: string) => query.split(/\s+/).every(word => text.toLowerCase().includes(word))

export const useSettingsQuery = () => {
	const { query, parentMatches } = useContext(SearchContext)
	return { isSearching: !!query, matches: (text: string) => !query || parentMatches || everyWordIn(query, text) }
}

const TitleScope = ({ title, children }: { title: string; children: React.ReactNode }) => {
	const { query, parentMatches } = useContext(SearchContext)
	return <SearchContext.Provider value={{ query, parentMatches: parentMatches || (!!query && everyWordIn(query, title)) }}>{children}</SearchContext.Provider>
}

/** Content without a row of its own that search should still find. */
export const Searchable = ({ text, children, className }: { text: string; children: React.ReactNode; className?: string }) => {
	const { matches } = useSettingsQuery()
	return matches(text) ? <div className={`@@orbit-set-match ${className ?? ''}`}>{children}</div> : null
}

// ─── Layout ──────────────────────────────────────────────────────────────────────

export const Page = ({ title, description, actions, children }: { title: string; description?: React.ReactNode; actions?: React.ReactNode; children: React.ReactNode }) => (
	<section className='@@orbit-set-page' aria-label={title}>
		<header className='@@orbit-set-page-header'>
			<div className='@@orbit-set-page-heading'>
				<h1>{title}</h1>
				{description ? <p>{description}</p> : null}
			</div>
			{actions ? <div className='@@orbit-set-actions'>{actions}</div> : null}
		</header>
		<TitleScope title={title}>{children}</TitleScope>
	</section>
)

/** A titled group of rows on one card. `plain` leaves the card out, for lists that bring their own. */
export const Section = ({ title, description, actions, plain, children }: { title?: string; description?: React.ReactNode; actions?: React.ReactNode; plain?: boolean; children: React.ReactNode }) => (
	<div className='@@orbit-set-section'>
		{title ? <div className='@@orbit-set-section-header'>
			<div className='@@orbit-set-page-heading'>
				<h2>{title}</h2>
				{description ? <p>{description}</p> : null}
			</div>
			{actions ? <div className='@@orbit-set-actions'>{actions}</div> : null}
		</div> : null}
		<TitleScope title={title ?? ''}>
			{plain ? children : <div className='@@orbit-set-card'>{children}</div>}
		</TitleScope>
	</div>
)

/** One setting: title and description on the left, its control on the right, optional detail below. */
export const Row = ({ title, description, keywords = '', badge, leading, control, children, dimmed }: {
	title: React.ReactNode;
	description?: React.ReactNode;
	/** Extra words that search finds this row by. */
	keywords?: string;
	badge?: React.ReactNode;
	leading?: React.ReactNode;
	control?: React.ReactNode;
	children?: React.ReactNode;
	dimmed?: boolean;
}) => {
	const { matches } = useSettingsQuery()
	const text = [title, description, keywords].filter(x => typeof x === 'string').join(' ')
	if (!matches(text)) return null
	return (
		<div className={`@@orbit-set-match @@orbit-set-row${dimmed ? ' @@orbit-set-row--dimmed' : ''}`}>
			<div className='@@orbit-set-row-main'>
				{leading}
				<div className='@@orbit-set-row-text'>
					<div className='@@orbit-set-row-title'><span>{title}</span>{badge}</div>
					{description ? <div className='@@orbit-set-row-desc'>{description}</div> : null}
				</div>
				{control ? <div className='@@orbit-set-row-control'>{control}</div> : null}
			</div>
			{children}
		</div>
	)
}

/** A row that opens to show more. */
export const ExpandableRow = ({ title, description, keywords, badge, leading, status, isOpen, onToggle, children }: {
	title: string;
	description?: string;
	keywords?: string;
	badge?: React.ReactNode;
	leading?: React.ReactNode;
	status?: React.ReactNode;
	isOpen: boolean;
	onToggle: () => void;
	children: React.ReactNode;
}) => {
	const { matches } = useSettingsQuery()
	const panelId = useId()
	if (!matches([title, description, keywords].join(' '))) return null
	return (
		<div className='@@orbit-set-match @@orbit-set-row @@orbit-set-row--expandable'>
			<button type='button' className='@@orbit-set-row-main' aria-expanded={isOpen} aria-controls={panelId} onClick={onToggle}>
				<ChevronRight size={14} className={`@@orbit-set-chevron${isOpen ? ' @@orbit-set-chevron--open' : ''}`} aria-hidden />
				{leading}
				<span className='@@orbit-set-row-text'>
					<span className='@@orbit-set-row-title'><span>{title}</span>{badge}</span>
					{description ? <span className='@@orbit-set-row-desc'>{description}</span> : null}
				</span>
				{status ? <span className='@@orbit-set-row-control'>{status}</span> : null}
			</button>
			{isOpen ? <div id={panelId} className='@@orbit-set-row-panel'>{children}</div> : null}
		</div>
	)
}

export const EmptyState = ({ title, description, children }: { title: string; description?: React.ReactNode; children?: React.ReactNode }) => (
	<div className='@@orbit-set-empty'>
		<div className='@@orbit-set-row-title'>{title}</div>
		{description ? <div className='@@orbit-set-row-desc'>{description}</div> : null}
		{children ? <div className='@@orbit-set-actions'>{children}</div> : null}
	</div>
)

export const Badge = ({ children }: { children: React.ReactNode }) => <span className='@@orbit-set-badge'>{children}</span>

export type StatusTone = 'ok' | 'warning' | 'error' | 'busy' | 'idle'
export const Status = ({ tone, children }: { tone: StatusTone; children: React.ReactNode }) => (
	<span className={`@@orbit-set-status @@orbit-set-status--${tone}`}>
		{tone === 'busy' ? <Loader2 size={12} className='@@orbit-set-spin' aria-hidden /> : <span className='@@orbit-set-dot' aria-hidden />}
		<span>{children}</span>
	</span>
)

export const Callout = ({ tone, children, actions }: { tone: 'warning' | 'error' | 'info'; children: React.ReactNode; actions?: React.ReactNode }) => (
	<div className={`@@orbit-set-callout @@orbit-set-callout--${tone}`} role={tone === 'error' ? 'alert' : 'status'}>
		<div>{children}</div>
		{actions ? <div className='@@orbit-set-actions'>{actions}</div> : null}
	</div>
)

// ─── Controls ────────────────────────────────────────────────────────────────────

type ButtonProps = Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, 'className'> & { variant?: 'primary' | 'secondary' | 'ghost' | 'danger'; icon?: LucideIcon; busy?: boolean }
export const Button = ({ variant = 'secondary', icon: Icon, busy, disabled, children, ...rest }: ButtonProps) => (
	<button type='button' {...rest} disabled={disabled || busy} className={`@@orbit-set-button @@orbit-set-button--${variant}`}>
		{busy ? <Loader2 size={14} className='@@orbit-set-spin' aria-hidden /> : Icon ? <Icon size={14} aria-hidden /> : null}
		{children}
	</button>
)

export const IconButton = ({ label, icon: Icon, onClick, disabled, busy, pressed }: { label: string; icon: LucideIcon; onClick: () => void; disabled?: boolean; busy?: boolean; pressed?: boolean }) => (
	<button
		type='button' className='@@orbit-set-icon-button' aria-label={label} aria-pressed={pressed} disabled={disabled || busy} onClick={onClick}
		data-tooltip-id='void-tooltip' data-tooltip-content={label} data-tooltip-place='top'
	>
		{busy ? <Loader2 size={16} className='@@orbit-set-spin' aria-hidden /> : <Icon size={16} aria-hidden />}
	</button>
)

export const Switch = ({ label, value, onChange, disabled, disabledReason }: { label: string; value: boolean; onChange: (value: boolean) => void; disabled?: boolean; disabledReason?: string }) => (
	<button
		type='button' role='switch' className='@@orbit-set-switch' aria-label={label} aria-checked={value} disabled={disabled}
		onClick={() => onChange(!value)}
		{...disabled && disabledReason ? { 'data-tooltip-id': 'void-tooltip', 'data-tooltip-content': disabledReason, 'data-tooltip-place': 'left' } : {}}
	><span aria-hidden /></button>
)

/** A switch with its row, for plain on/off settings. */
export const SwitchRow = ({ title, value, onChange, disabled, disabledReason, ...row }: { title: string; value: boolean; onChange: (value: boolean) => void; disabled?: boolean; disabledReason?: string } & Pick<React.ComponentProps<typeof Row>, 'description' | 'keywords' | 'badge' | 'children'>) => (
	<Row title={title} {...row} control={<Switch label={title} value={value} onChange={onChange} disabled={disabled} disabledReason={disabledReason} />} />
)

export const Select = <T extends string>({ label, value, options, onChange, disabled }: { label: string; value: T; options: readonly { value: T; label: string }[]; onChange: (value: T) => void; disabled?: boolean }) => (
	<span className='@@orbit-set-select'>
		<select aria-label={label} value={value} disabled={disabled} onChange={e => onChange(e.target.value as T)}>
			{options.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
		</select>
		<ChevronDown size={14} aria-hidden />
	</span>
)

/** One choice out of a few, shown side by side. */
export const Segmented = <T extends string>({ label, value, options, onChange }: { label: string; value: T; options: readonly { value: T; label: string; disabled?: boolean; tooltip?: string }[]; onChange: (value: T) => void }) => (
	<div className='@@orbit-set-segmented' role='group' aria-label={label}>
		{options.map(o => (
			<button key={o.value} type='button' aria-pressed={o.value === value} disabled={o.disabled} onClick={() => onChange(o.value)}
				{...o.tooltip ? { 'data-tooltip-id': 'void-tooltip', 'data-tooltip-content': o.tooltip } : {}}>{o.label}</button>
		))}
	</div>
)

/**
 * Text that is saved when the user stops: on blur, on Enter, or after a pause in typing. Saving every keystroke would
 * hand half a key to everything that listens to settings. Escape brings the saved value back.
 */
const useDraft = (saved: string, onSave: (value: string) => void) => {
	const [draft, setDraft] = useState(saved)
	const [justSaved, setJustSaved] = useState(false)
	const latest = useRef({ draft, saved, onSave })
	latest.current = { draft, saved, onSave }
	const pause = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
	const tick = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

	// A new saved value replaces the text unless the user is in the middle of an edit. What was submitted may come back
	// in another form, such as "128k" as "128000".
	const previousSaved = useRef(saved), submitted = useRef<string>(undefined)
	useEffect(() => {
		const { draft } = latest.current
		if (draft === previousSaved.current || draft === submitted.current) setDraft(saved)
		previousSaved.current = saved
	}, [saved])

	const flush = useCallback(() => {
		clearTimeout(pause.current)
		const { draft, saved, onSave } = latest.current
		if (draft === saved || draft === submitted.current) return
		submitted.current = draft
		onSave(draft)
		setJustSaved(true)
		clearTimeout(tick.current)
		tick.current = setTimeout(() => setJustSaved(false), 1500)
	}, [])
	useEffect(() => () => { flush(); clearTimeout(tick.current) }, [flush])

	return {
		draft, justSaved, flush,
		change: (value: string) => { submitted.current = undefined; setDraft(value); setJustSaved(false); clearTimeout(pause.current); pause.current = setTimeout(flush, 800) },
		revert: () => { clearTimeout(pause.current); setDraft(latest.current.saved) },
	}
}

const SavedTick = ({ visible }: { visible: boolean }) => (
	<span className={`@@orbit-set-saved${visible ? ' @@orbit-set-saved--visible' : ''}`} role='status'>{visible ? <><Check size={12} aria-hidden /> Saved</> : null}</span>
)

export const TextField = ({ label, hint, error, value, onSave, placeholder, secret, disabled, hideLabel, onEnter, autoFocus, inputMode }: {
	label: string;
	hint?: React.ReactNode;
	error?: string;
	value: string;
	onSave: (value: string) => void;
	placeholder?: string;
	secret?: boolean;
	disabled?: boolean;
	hideLabel?: boolean;
	onEnter?: () => void;
	autoFocus?: boolean;
	inputMode?: 'numeric' | 'url';
}) => {
	const id = useId()
	const { draft, justSaved, flush, change, revert } = useDraft(value, onSave)
	const [revealed, setRevealed] = useState(false)
	return (
		<div className='@@orbit-set-field'>
			<div className={hideLabel ? '@@orbit-set-sr-only' : '@@orbit-set-field-label'}><label htmlFor={id}>{label}</label><SavedTick visible={justSaved} /></div>
			<div className={`@@orbit-set-input${error ? ' @@orbit-set-input--error' : ''}`}>
				<input
					id={id} value={draft} placeholder={placeholder} disabled={disabled} autoFocus={autoFocus} inputMode={inputMode}
					spellCheck={false} autoCapitalize='none' autoComplete='off' aria-invalid={!!error} aria-describedby={error || hint ? `${id}-hint` : undefined}
					// A password input would break paste in the workbench, so the characters are masked instead.
					style={secret && !revealed ? { WebkitTextSecurity: 'disc' } as React.CSSProperties : undefined}
					onChange={e => change(e.target.value)}
					onBlur={flush}
					onKeyDown={e => {
						if (e.key === 'Enter') { flush(); onEnter?.() }
						else if (e.key === 'Escape' && draft !== value) { e.stopPropagation(); revert() }
					}}
				/>
				{secret && draft ? <IconButton label={revealed ? 'Hide' : 'Show'} icon={revealed ? EyeOff : Eye} onClick={() => setRevealed(v => !v)} /> : null}
			</div>
			{error || hint ? <div id={`${id}-hint`} className={error ? '@@orbit-set-field-error' : '@@orbit-set-field-hint'}>{error ?? hint}</div> : null}
		</div>
	)
}

export const TextArea = ({ label, value, onSave, placeholder, rows = 6, error }: { label: string; value: string; onSave: (value: string) => void; placeholder?: string; rows?: number; error?: string }) => {
	const { draft, justSaved, flush, change, revert } = useDraft(value, onSave)
	return (
		<div className='@@orbit-set-field'>
			<div className={`@@orbit-set-input${error ? ' @@orbit-set-input--error' : ''}`}>
				<textarea aria-label={label} value={draft} placeholder={placeholder} rows={rows} spellCheck={false} onChange={e => change(e.target.value)} onBlur={flush}
					onKeyDown={e => { if (e.key === 'Escape' && draft !== value) { e.stopPropagation(); revert() } }} />
			</div>
			{error ? <div className='@@orbit-set-field-error' role='alert'>{error}</div> : <SavedTick visible={justSaved} />}
		</div>
	)
}

export const SearchField = ({ value, onChange, placeholder, inputRef }: { value: string; onChange: (value: string) => void; placeholder: string; inputRef?: React.Ref<HTMLInputElement> }) => (
	<div className='@@orbit-set-input @@orbit-set-search'>
		<Search size={14} aria-hidden />
		<input ref={inputRef} role='searchbox' aria-label={placeholder} placeholder={placeholder} value={value} spellCheck={false}
			onChange={e => onChange(e.target.value)}
			onKeyDown={e => { if (e.key === 'Escape' && value) { e.stopPropagation(); onChange('') } }} />
		{value ? <IconButton label='Clear search' icon={X} onClick={() => onChange('')} /> : null}
	</div>
)

// ─── Helpers ─────────────────────────────────────────────────────────────────────

/** Ask before something that cannot be taken back. */
export const useConfirm = () => {
	const dialogService = useAccessor().get('IDialogService')
	return useCallback(async (message: string, detail: string, primaryButton: string) =>
		(await dialogService.confirm({ type: 'warning', message, detail, primaryButton })).confirmed, [dialogService])
}

export const errorMessage = (error: unknown) => error instanceof Error ? error.message : String(error)

/** Run an action, report its failure, and tell whether it is running. */
export const useAction = () => {
	const notificationService = useAccessor().get('INotificationService')
	const [busy, setBusy] = useState(false)
	const run = useCallback(async (failure: string, action: () => Promise<unknown>) => {
		setBusy(true)
		try { await action() }
		catch (error) { notificationService.error(`${failure}: ${errorMessage(error)}`) }
		finally { setBusy(false) }
	}, [notificationService])
	return { busy, run }
}

export const ExternalLink = ({ href, children }: { href: string; children: React.ReactNode }) => {
	const openerService = useAccessor().get('IOpenerService')
	return <a href={href} className='@@orbit-set-link' onClick={e => { e.preventDefault(); void openerService.open(href, { openExternal: true }) }}>{children}</a>
}

/** Turns the `[text](url)` links of a short sentence into links. */
export const TextWithLinks = ({ text }: { text: string }) => (
	<>{text.split(/(\[[^\]]+\]\([^)]+\))/).map((part, i) => {
		const link = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(part)
		return link ? <ExternalLink key={i} href={link[2]}>{link[1]}</ExternalLink> : part
	})}</>
)
