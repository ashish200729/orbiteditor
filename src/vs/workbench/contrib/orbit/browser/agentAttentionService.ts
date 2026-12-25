/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import { getActiveWindow } from '../../../../base/browser/dom.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable, DisposableMap, toDisposable } from '../../../../base/common/lifecycle.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { IHostService } from '../../../services/host/browser/host.js';
import { AgentEvent, agentEventOf, AgentRunStatus, agentRunStatusOf } from '../common/agentAttention.js';
import { getThreadTitle } from '../common/agentHistoryListHelpers.js';
import { IVoidSettingsService } from '../common/orbitSettingsService.js';
import { IAgentWindowService } from './agentWindowService.interface.js';
import { IChatThreadService } from './chatThreadService.js';
import { IVoidNativeNotificationService } from './nativeNotificationService.js';

export const IAgentAttentionService = createDecorator<IAgentAttentionService>('agentAttentionService');

/** Tracks agents that finished, failed or stopped for approval while the user was looking elsewhere. */
export interface IAgentAttentionService {
	readonly _serviceBrand: undefined;
	readonly onDidChange: Event<void>;
	/** Threads with an event the user has not seen yet. A new set on every change. */
	readonly unread: ReadonlySet<string>;
}

/** A queued message or a background task restarts a finished thread right away; that is not "finished". */
const SETTLE_MS = 400;

const NOTIFICATION_TITLE: Record<AgentEvent, string> = {
	finished: 'Agent finished',
	needsApproval: 'Agent needs your approval',
	failed: 'Agent stopped with an error',
};

class AgentAttentionService extends Disposable implements IAgentAttentionService {
	declare readonly _serviceBrand: undefined;

	private readonly _onDidChange = this._register(new Emitter<void>());
	readonly onDidChange = this._onDidChange.event;

	unread: ReadonlySet<string> = new Set();

	private readonly settled = new Map<string, AgentRunStatus>();
	private readonly pending = this._register(new DisposableMap<string>());

	constructor(
		@IChatThreadService private readonly chatThreadService: IChatThreadService,
		@IAgentWindowService private readonly agentWindowService: IAgentWindowService,
		@IHostService private readonly hostService: IHostService,
		@IVoidSettingsService private readonly settingsService: IVoidSettingsService,
		@IVoidNativeNotificationService private readonly nativeNotificationService: IVoidNativeNotificationService,
	) {
		super();
		// Fires for every streamed token: compare first, do anything only on a change.
		this._register(this.chatThreadService.onDidChangeStreamState(({ threadId }) => {
			if (this.statusOf(threadId) === this.settled.get(threadId)) {
				this.pending.deleteAndDispose(threadId);
			} else if (!this.pending.has(threadId)) {
				const timer = setTimeout(() => this.settle(threadId), SETTLE_MS);
				this.pending.set(threadId, toDisposable(() => clearTimeout(timer)));
			}
		}));
		this._register(this.chatThreadService.onDidChangeCurrentThread(() => this.markVisibleRead()));
		this._register(this.hostService.onDidChangeFocus(() => this.markVisibleRead()));
		this._register(this.hostService.onDidChangeActiveWindow(() => this.markVisibleRead()));
	}

	private statusOf(threadId: string): AgentRunStatus {
		return agentRunStatusOf(this.chatThreadService.streamState[threadId]);
	}

	private settle(threadId: string): void {
		this.pending.deleteAndDispose(threadId);
		const from = this.settled.get(threadId);
		const to = this.statusOf(threadId);
		if (to) {
			this.settled.set(threadId, to);
		} else {
			this.settled.delete(threadId);
		}
		const thread = this.chatThreadService.getThread(threadId);
		const event = agentEventOf(from, to);
		if (!thread || !event) {
			this.setUnread(threadId, false);
			return;
		}
		this.setUnread(threadId, thread.sessionKind !== 'side-chat' && !this.isOnScreen(threadId));
		if (this.settingsService.state.globalSettings.enableAgentCompletionNotification) {
			// Shown by the service only while no Orbit window has focus.
			void this.nativeNotificationService.showNotification(NOTIFICATION_TITLE[event], getThreadTitle(thread).replace(/\s+/g, ' ').slice(0, 120), {
				onClick: () => void this.agentWindowService.showThread(threadId),
			});
		}
	}

	private isOnScreen(threadId: string): boolean {
		if (!this.hostService.hasFocus) {
			return false;
		}
		const { agentWindowThreadId, currentThreadId } = this.chatThreadService.state;
		const active = getActiveWindow();
		return active === mainWindow ? threadId === currentThreadId
			: active === this.agentWindowService.getAuxiliaryDomWindow() && threadId === agentWindowThreadId;
	}

	private markVisibleRead(): void {
		for (const threadId of this.unread) {
			if (this.isOnScreen(threadId) || !this.chatThreadService.getThread(threadId)) {
				this.setUnread(threadId, false);
			}
		}
	}

	private setUnread(threadId: string, unread: boolean): void {
		if (this.unread.has(threadId) === unread) {
			return;
		}
		const next = new Set(this.unread);
		if (unread) {
			next.add(threadId);
		} else {
			next.delete(threadId);
		}
		this.unread = next;
		this.agentWindowService.setAttentionCount([...next].filter(id => this.chatThreadService.getThread(id)?.agentWorkspaceId !== undefined).length);
		this._onDidChange.fire();
	}
}

registerSingleton(IAgentAttentionService, AgentAttentionService, InstantiationType.Delayed);
