/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

// past values:
// 'void.settingsServiceStorage'
// 'void.settingsServiceStorageI' // 1.0.2

// 1.0.3
// Legacy: one encrypted blob with settings and API keys. Read once by OrbitSettingsStore, then removed.
export const VOID_SETTINGS_STORAGE_KEY = 'void.settingsServiceStorageII'

/** Settings without credentials, as plain JSON. */
export const ORBIT_SETTINGS_STORAGE_KEY = 'orbit.settings'
/** API keys and other credentials, encrypted by the OS keyring (or readable, if the user agreed to it). */
export const ORBIT_SECRETS_STORAGE_KEY = 'orbit.settings.secrets'
/** Which secret-storage problem the user has already been told about. */
export const ORBIT_SECRETS_NOTICE_STORAGE_KEY = 'orbit.settings.secrets.notice'


// past values:
// 'void.chatThreadStorage'
// 'void.chatThreadStorageI' // 1.0.2

// 1.0.3
// Every chat in one value. Read once and split into one key per chat (see chatThreadStore.ts).
export const THREAD_STORAGE_KEY = 'void.chatThreadStorageII'

/** One chat per key: `orbit.chatThread.{threadId}`. APPLICATION scope. */
export const CHAT_THREAD_STORAGE_PREFIX = 'orbit.chatThread.'

/** Chats open as tabs in the IDE chat panel: `{ ids, activeId }`. WORKSPACE scope. */
export const OPEN_CHAT_TABS_STORAGE_KEY = 'orbit.openChatTabs'


export const OPT_OUT_KEY = 'void.app.optOutAll'

// Persisted per-thread message queue (Cursor-style send-while-running queue). Survives reload/restart;
// rehydrated as PAUSED so a cold thread never auto-fires. Stored as { [threadId]: QueuedUserMessage[] }.
export const QUEUED_MESSAGES_STORAGE_KEY = 'orbit.chatQueuedMessagesI'

// Unsent message text per thread, so a reload does not lose it. WORKSPACE scope. See composerDrafts.ts.
export const COMPOSER_DRAFTS_STORAGE_KEY = 'orbit.composerDraftsI'

// Legacy: encrypted GitHub credentials of the removed hosted Orbit Provider. Only used to delete them on startup.
export const GITHUB_AUTH_STORAGE_KEY = 'orbit.githubAuth.credentials'

/**
 * Persists the pty-host ids of agent-window terminal tabs so they can be
 * reattached after an IDE reload. Stores a JSON array of
 * `{ id, title, cwd, workspaceFolderUri }` entries.
 */
export const AGENT_WINDOW_TERMINAL_STORAGE_KEY = 'orbit.agentWindow.terminals'

/**
 * Agent-window independent project workspace state
 * (`AgentWorkspaceState`: activeWorkspaceId, workspaces, recents).
 * APPLICATION scope — does not affect the main IDE workspace.
 */
export const AGENT_PROJECT_WORKSPACES_STORAGE_KEY = 'orbit.agentProjectWorkspaces'

/**
 * Prefix for per-workspace agent-window UI state
 * (terminals, browser tabs, explorer expansion).
 * Full key: `orbit.agentWindow.stateByWorkspace.{workspaceId}`
 */
export const AGENT_WINDOW_STATE_BY_WORKSPACE_PREFIX = 'orbit.agentWindow.stateByWorkspace.'

/**
 * Agents-window chat history list preferences
 * (grouping, ordering, workspace show mode). APPLICATION scope.
 */
export const AGENT_HISTORY_LIST_PREFS_STORAGE_KEY = 'orbit.agentHistoryListPrefs'

/**
 * Encrypted paired self-hosted runner credentials (device tokens).
 * APPLICATION + MACHINE scope — never log decrypted contents.
 */
export const PAIRED_RUNNERS_STORAGE_KEY = 'orbit.runners.pairedCredentialsI'

/**
 * Active remote task summaries for reconnect/replay after editor restart.
 * APPLICATION scope. Does not store credentials.
 */
export const REMOTE_TASKS_STORAGE_KEY = 'orbit.runners.remoteTasksI'

/** What the user typed in the Cmd+K prompt, newest first (JSON array of strings). APPLICATION scope. */
export const CTRL_K_HISTORY_STORAGE_KEY = 'orbit.ctrlK.history'
