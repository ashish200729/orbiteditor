/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import { GitFileChange, GitRepoStatus } from './orbitSCMTypes.js';

export interface GitNumStat {
	file: string;
	added: number;
	removed: number;
}

/** Parse `git diff --numstat -z`. A rename spans three fields: counts, old path, new path. */
export function parseGitNumStat(out: string): GitNumStat[] {
	const fields = out.split('\0');
	const result: GitNumStat[] = [];
	for (let i = 0; i < fields.length; i++) {
		const match = /^(\d+|-)\t(\d+|-)\t([\s\S]*)$/.exec(fields[i]);
		if (!match) { continue; }
		const file = match[3] || fields[i += 2];
		if (file) { result.push({ file, added: parseInt(match[1], 10) || 0, removed: parseInt(match[2], 10) || 0 }); }
	}
	return result;
}

/** Parse `git status --porcelain=v2 --branch -z`. With -z, paths are never quoted, whatever they contain. */
export function parseGitStatus(root: string, out: string): GitRepoStatus {
	const status: GitRepoStatus = { root, branch: null, detachedHead: null, upstream: null, ahead: 0, behind: 0, hasRemote: false, files: [] };
	const records = out.split('\0');
	for (let i = 0; i < records.length; i++) {
		const record = records[i];
		const field = (index: number) => record.split(' ').slice(index).join(' ');
		switch (record[0]) {
			case '#': readBranchHeader(status, record.slice(2)); break;
			case '1': status.files.push(toChange(record.slice(2, 4), field(8))); break;
			case '2': status.files.push({ ...toChange(record.slice(2, 4), field(9)), origPath: records[++i] }); break;
			case 'u': status.files.push({ ...toChange(record.slice(2, 4), field(10)), conflicted: true }); break;
			case '?': status.files.push({ path: record.slice(2), index: '?', worktree: '?', staged: false, unstaged: true, untracked: true, conflicted: false }); break;
		}
	}
	return status;
}

function readBranchHeader(status: GitRepoStatus, header: string): void {
	const [key, ...rest] = header.split(' ');
	const value = rest.join(' ').trim();
	switch (key) {
		case 'branch.head': status.branch = value === '(detached)' ? null : value; break;
		case 'branch.oid': status.detachedHead = value === '(initial)' ? null : value.slice(0, 7); break;
		case 'branch.upstream': status.upstream = value || null; break;
		case 'branch.ab': {
			const match = /^\+(\d+) -(\d+)$/.exec(value);
			if (match) { status.ahead = Number(match[1]); status.behind = Number(match[2]); }
			break;
		}
	}
}

function toChange(xy: string, path: string): GitFileChange {
	const index = xy[0] ?? ' ';
	const worktree = xy[1] ?? ' ';
	return { path, index, worktree, staged: index !== '.' && index !== ' ' && index !== '?', unstaged: worktree !== '.' && worktree !== ' ', untracked: false, conflicted: false };
}

/**
 * The commit message in a model answer, while it streams and once it is complete. The model is asked to
 * wrap it in <output> tags; small models often do not, so an answer without tags is taken as the message.
 */
export function extractCommitMessage(answer: string, isComplete: boolean): string {
	const open = /<output>\s*/i.exec(answer);
	if (open) {
		const rest = answer.slice(open.index + open[0].length);
		const end = rest.search(/<\/output>|<reasoning>/i);
		// Hold back a closing tag that has only partly arrived.
		return clean(end !== -1 ? rest.slice(0, end) : rest.replace(/<\/?[a-z]*$/i, ''));
	}
	return isComplete ? clean(answer.replace(/<(think|thinking|reasoning)>[\s\S]*?(?:<\/\1>|$)/gi, '')) : '';
}

const clean = (text: string) => text.trim().replace(/^```\w*\n([\s\S]*?)\n?```$/, '$1').replace(/^(["'`])([^\n]*)\1$/, '$2').trim();
