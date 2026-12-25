/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import React, { useEffect, useState } from 'react'
import { useAccessor, useSettingsState } from '../util/services.js'
import type { SemanticIndexStatus } from '../../../../common/semanticRetrievalTypes.js'
import { SettingSwitch } from './pagesAgent.js'
import { Button, Callout, Page, Row, Section, Select, Status, StatusTone, TextField, useConfirm } from './settingsUi.js'

const adviceFor = (error: string): string => {
	if (/context length|context window|too many tokens|input length/i.test(error)) return 'Choose an embedding model with a larger context window.'
	if (/401|403|authentication|API key|permission/i.test(error)) return 'Check the API key and whether it may use this model.'
	if (/404|not found/i.test(error)) return 'Check the endpoint and the model name.'
	if (/ECONNREFUSED|CONNECTION_REFUSED|Failed to fetch|timed? out|network|socket/i.test(error)) return 'Check that the provider is running and reachable from this computer.'
	return 'Check the provider settings below. The last complete index is kept.'
}

const describeIndex = ({ state, error, phase, operation }: SemanticIndexStatus): { tone: StatusTone; label: string } => {
	switch (state) {
		case 'ready': return error ? { tone: 'warning', label: 'Last update failed' } : { tone: 'ok', label: 'Up to date' }
		case 'error': return { tone: 'error', label: 'Indexing failed' }
		case 'paused': return { tone: 'idle', label: 'Paused' }
		case 'empty': return { tone: 'idle', label: 'Not indexed yet' }
		case 'disabled': return { tone: 'idle', label: 'Off' }
		case 'loading': return { tone: 'busy', label: 'Loading the index' }
		case 'indexing': return { tone: 'busy', label: phase === 'loading' ? 'Loading the index' : phase === 'scanning' ? 'Scanning files' : phase === 'saving' ? 'Saving' : operation === 'incremental' ? 'Updating changed files' : 'Indexing' }
	}
}

const IndexStatus = () => {
	const semanticService = useAccessor().get('ISemanticRetrievalService')
	const { semanticEmbeddingEndpoint, semanticEmbeddingModel } = useSettingsState().globalSettings
	const confirm = useConfirm()
	const [status, setStatus] = useState(() => semanticService.getStatus())
	const [isDeleting, setIsDeleting] = useState(false)
	useEffect(() => {
		setStatus(semanticService.getStatus())
		const listener = semanticService.onDidChangeStatus(setStatus)
		return () => listener.dispose()
	}, [semanticService])

	const { tone, label } = describeIndex(status)
	const isIndexing = status.state === 'indexing'
	const progress = status.progress === undefined ? undefined : Math.max(0, Math.min(100, Math.round(status.progress)))
	const hasIndex = status.indexedChunks > 0 || status.lastIndexedAt !== undefined || status.state === 'paused' || status.state === 'error'
	const details = isIndexing
		? status.processedFiles !== undefined && status.totalFiles !== undefined ? `${status.processedFiles.toLocaleString()} of ${status.totalFiles.toLocaleString()} files` : undefined
		: status.indexedFiles ? `${status.indexedFiles.toLocaleString()} files, ${status.indexedChunks.toLocaleString()} chunks${status.lastIndexedAt ? `, updated ${new Date(status.lastIndexedAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}` : ''}` : undefined

	const deleteIndex = async () => {
		if (!await confirm('Delete the index of this project?', 'Your files are not changed. You can build the index again at any time.', 'Delete Index')) return
		setIsDeleting(true)
		try { await semanticService.deleteIndex() } finally { setIsDeleting(false) }
	}
	return <>
		<Row title='This project' description={details} keywords='index status progress' control={<>
			<Status tone={tone}>{label}{isIndexing && progress !== undefined ? ` ${progress}%` : ''}</Status>
			{isIndexing ? <Button onClick={() => semanticService.pause()}>Pause</Button>
				: status.state === 'loading' ? null
					: <Button disabled={!semanticEmbeddingEndpoint.trim() || !semanticEmbeddingModel.trim()} onClick={() => void semanticService.rebuild()}>
						{status.state === 'paused' ? 'Resume' : status.error ? 'Try again' : hasIndex ? 'Rebuild' : 'Build index'}
					</Button>}
			{hasIndex && !isIndexing ? <Button variant='danger' busy={isDeleting} onClick={() => void deleteIndex()}>Delete…</Button> : null}
		</>}>
			{isIndexing ? <div className='@@orbit-set-row-extra @@orbit-set-index-progress'>
				<progress max={100} value={progress} aria-label={label} />
				<span title={status.currentFile}>{status.currentFile}</span>
			</div> : null}
			{status.error ? <div className='@@orbit-set-row-extra'><Callout tone='error'>{status.error.replace(/\.?\s*$/, '.')} {adviceFor(status.error)}</Callout></div> : null}
		</Row>
	</>
}

export const IndexingPage = () => {
	const settingsService = useAccessor().get('IVoidSettingsService')
	const { globalSettings: settings } = useSettingsState()
	return (
		<Page title='Indexing' description='Lets the agent find code by meaning, not only by exact words. The index stays on this computer.'>
			<Section title='Semantic search'>
				<SettingSwitch name='semanticSearchEnabled' title='Index this codebase' description='Pieces of your code and the search queries are sent to the embedding provider below.' keywords='embedding semantic search codebase' />
				{settings.semanticSearchEnabled ? <IndexStatus /> : null}
			</Section>
			{settings.semanticSearchEnabled ? <Section title='Embedding provider'>
				<Row title='Provider' keywords='embedding ollama' control={<Select label='Embedding provider' value={settings.semanticEmbeddingProvider}
					options={[{ value: 'ollama', label: 'Ollama' }, { value: 'openAICompatible', label: 'OpenAI-compatible' }]}
					onChange={v => void settingsService.setGlobalSetting('semanticEmbeddingProvider', v)} />} />
				<Row title='Connection' keywords='embedding endpoint model api key'>
					<div className='@@orbit-set-row-extra @@orbit-set-form'>
						<TextField label='Endpoint' value={settings.semanticEmbeddingEndpoint} placeholder='http://localhost:11434' inputMode='url' onSave={v => void settingsService.setGlobalSetting('semanticEmbeddingEndpoint', v.trim())} />
						<TextField label='Model' value={settings.semanticEmbeddingModel} placeholder='nomic-embed-text' onSave={v => void settingsService.setGlobalSetting('semanticEmbeddingModel', v.trim())} />
						{settings.semanticEmbeddingProvider === 'openAICompatible' ? <TextField label='API key (optional)' secret value={settings.semanticEmbeddingApiKey} onSave={v => void settingsService.setGlobalSetting('semanticEmbeddingApiKey', v.trim())} /> : null}
					</div>
				</Row>
			</Section> : null}
		</Page>
	)
}
