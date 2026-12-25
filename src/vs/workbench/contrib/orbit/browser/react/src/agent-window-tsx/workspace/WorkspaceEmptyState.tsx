/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import * as React from 'react';
import { useAccessor, useAgentWorkspaceState } from '../../util/services.js';
import { PANEL_METAS, PanelKind } from './workspaceTypes.js';

type ChangeSummary = 'loading' | 'no-repo' | number;

/** Changed files of the selected project, kept current while mounted. */
const useChangeSummary = (): ChangeSummary => {
	const accessor = useAccessor();
	const gitService = accessor.get('IAgentGitService');
	const { activeWorkspaceId } = useAgentWorkspaceState();
	const [summary, setSummary] = React.useState<ChangeSummary>('loading');
	React.useEffect(() => {
		let latest = 0;
		const refresh = async () => {
			const seq = ++latest;
			let next: ChangeSummary = 'no-repo';
			try {
				const root = await gitService.resolveRepoRoot();
				if (root) {
					next = (await gitService.getStatus(root)).files.length;
				}
			} catch { /* the panel itself reports the error */ }
			if (seq === latest) {
				setSummary(next);
			}
		};
		setSummary('loading');
		void refresh();
		const sub = gitService.onDidChange(() => void refresh());
		return () => { latest = -1; sub.dispose(); };
	}, [gitService, activeWorkspaceId]);
	return summary;
};

const changesHint = (summary: ChangeSummary): string =>
	summary === 'loading' ? '' : summary === 'no-repo' ? 'No Git repository' : summary === 0 ? 'No changes' : `${summary} file${summary === 1 ? '' : 's'}`;

/** What the workspace column offers while nothing is open in it. */
export const WorkspaceEmptyState = ({ onOpen }: { onOpen: (kind: PanelKind) => void }) => {
	const keybindingService = useAccessor().get('IKeybindingService');
	const summary = useChangeSummary();
	return (
		<div className="agent-workspace-empty">
			<div className="agent-workspace-launch-list">
				{PANEL_METAS.map(meta => {
					const Icon = meta.icon;
					const shortcut = keybindingService.lookupKeybinding(meta.command)?.getLabel();
					return (
						<button key={meta.kind} type="button" className="agent-workspace-launch-row" onClick={() => onOpen(meta.kind)}>
							<Icon size={16} strokeWidth={1.6} className="agent-workspace-launch-icon" />
							<span className="agent-workspace-launch-label">{meta.label}</span>
							<span className="agent-workspace-launch-hint">{meta.kind === 'changes' ? changesHint(summary) : meta.hint}</span>
							{shortcut && <kbd className="agent-workspace-launch-kbd">{shortcut}</kbd>}
						</button>
					);
				})}
			</div>
		</div>
	);
};
