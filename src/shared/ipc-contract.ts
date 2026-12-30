import type {
  ActionControl,
  ActionExecution,
  ActionInput,
  ActionList,
  ActionsChangedEvent,
} from './contracts/actions-contract'
import type {
  AgentHeadlessTestResult,
  AgentProfilePut,
  AgentProfileRemoval,
  AgentProfilesDocument,
  AgentProfilesLibrary,
  AgentProfileTemplate,
  AgentProjectSelection,
  AgentProjectSelectionInput,
} from './contracts/agent-profiles-contract'
import type {
  AiConsumerState,
  AiRunResult,
  AiSelection,
  AiSelectionInput,
} from './contracts/ai-selection-contract'
import type { AppUpdateLatest } from './contracts/app-update-contract'
import type { ChatInfo } from './contracts/chats-contract'
import type {
  DesktopDictationSettings,
  DesktopDictationSetup,
} from './contracts/desktop-dictation-contract'
import type {
  CreateDictionaryEntryInput,
  DictationDestination,
  DictationDictionaryEntry,
  DictationPostProcessingSettings,
  DictationResult,
  DictationSettings,
  DictationStart,
  DictationStatusSnapshot,
  SetPostProcessingSettingsInput,
  SttProviderSummary,
  UpdateDictionaryEntryInput,
} from './contracts/dictation-contract'
import type { FileEntry, FilePreview } from './contracts/files-contract'
import type {
  GitBranches,
  GitFileChanges,
  GitFileStatuses,
  GitStatus,
} from './contracts/git-contract'
import type {
  KanbanAdapterInfo,
  KanbanBoard,
  KanbanComment,
  KanbanCreateInput,
  KanbanItemWriteResult,
  KanbanLaunchResult,
  KanbanLaunchTaskInput,
  KanbanProjectConfig,
  KanbanSetConfigInput,
  KanbanSkillPreview,
  KanbanUpdatePatch,
  WorkItem,
  WorkRecordSkillPreview,
} from './contracts/kanban-contract'
import type { ProjectInfo, SshProjectInput } from './contracts/projects-contract'
import type {
  ResumeSourceAvailability,
  ResumeSourceBinding,
  ResumeSourceDiscovery,
  ResumeSourceLibrary,
  ResumeSourcePreview,
  ResumeSourcePut,
  ResumeSourcesChanged,
  ResumeSourceUsage,
} from './contracts/resume-sources-contract'
import type { ShellInfo, TerminalCommandState } from './contracts/shell-contract'
import type {
  TaskProgressAdapterList,
  TaskProgressBinding,
  TaskProgressChangedEvent,
  TaskProgressSnapshot,
  TaskProgressTestResult,
} from './contracts/task-progress-contract'
import type { ClassifiedLine, SourcePositionInput, TerminalOscSpan } from './terminal-file-link'

export * from './contracts/actions-contract'
export * from './contracts/agent-profiles-contract'
export * from './contracts/ai-selection-contract'
export * from './contracts/app-state-contract'
export * from './contracts/app-update-contract'
export * from './contracts/chats-contract'
export type {
  ConfigFieldSchema,
  ConfigFieldType,
  CreateDictionaryEntryInput,
  DictationConnectionState,
  DictationDestination,
  DictationDictionary,
  DictationDictionaryEntry,
  DictationModelSelection,
  DictationPostProcessingLevel,
  DictationPostProcessingMode,
  DictationPostProcessingSettings,
  DictationResult,
  DictationSettings,
  DictationStart,
  DictationStatusSnapshot,
  LocalTranscribeModel,
  SetPostProcessingSettingsInput,
  SttProviderCapabilities,
  SttProviderManifest,
  SttProviderSummary,
  UpdateDictionaryEntryInput,
} from './contracts/dictation-contract'
export * from './contracts/files-contract'
export * from './contracts/git-contract'
export * from './contracts/handoffs-contract'
export * from './contracts/kanban-ai-dictation-contract'
export * from './contracts/kanban-contract'
export * from './contracts/notifications-contract'
export * from './contracts/preview-contract'
export * from './contracts/projects-contract'
export * from './contracts/resume-sources-contract'
export * from './contracts/shell-contract'
export * from './contracts/task-progress-contract'

// Typed IPC contract shared by main, preload and renderer (SDD §6, §44).
// Every channel is served by a real service in main: projects/chats/state by
// the SQLite persistence services, terminals by real PTY sessions
// (TerminalService) and git:status by the git service.

export type Unsubscribe = () => void

// Channel names mirror the spec Data/API bridge. terminals:terminate accepts
// only a bottom tab id (tab close). Chat teardown and application quit stay
// in the main process: chats:remove, projects:remove, and
// TerminalService.terminateAll on app quit. Quit never goes through the renderer.
export const IPC_CHANNEL = {
  appUpdateLatest: 'appUpdate:latest',
  appUpdateDownload: 'appUpdate:download',
  appUpdateLaunch: 'appUpdate:launch',
  usageListAdapters: 'usage:listAdapters',
  usageGetSettings: 'usage:getSettings',
  usageSaveSettings: 'usage:saveSettings',
  usageRead: 'usage:read',
  usageRefresh: 'usage:refresh',
  usageTest: 'usage:test',
  usagePickFile: 'usage:pickFile',
  usageGetEnabled: 'usage:getEnabled',
  usageSetEnabled: 'usage:setEnabled',
  dictationStatus: 'dictation:status',
  dictationDesktopSetup: 'dictation:desktopSetup',
  dictationDesktopConfigure: 'dictation:desktopConfigure',
  dictationDesktopActivate: 'dictation:desktopActivate',
  dictationTestConnection: 'dictation:testConnection',
  dictationRefreshModels: 'dictation:refreshModels',
  dictationDictionaryList: 'dictation:dictionaryList',
  dictationDictionaryAdd: 'dictation:dictionaryAdd',
  dictationDictionaryUpdate: 'dictation:dictionaryUpdate',
  dictationDictionaryDelete: 'dictation:dictionaryDelete',
  dictationDictionaryToggle: 'dictation:dictionaryToggle',
  dictationProvidersList: 'dictation:providersList',
  dictationProvidersTestConnection: 'dictation:providersTestConnection',
  dictationProvidersDiscoverModels: 'dictation:providersDiscoverModels',
  dictationProvidersGetConfig: 'dictation:providersGetConfig',
  dictationProvidersSetConfig: 'dictation:providersSetConfig',
  dictationGetActiveProvider: 'dictation:getActiveProvider',
  dictationSetActiveProvider: 'dictation:setActiveProvider',
  dictationPostProcessingGetSettings: 'dictation:postProcessingGetSettings',
  dictationPostProcessingSetSettings: 'dictation:postProcessingSetSettings',
  dictationGetSettings: 'dictation:getSettings',
  dictationSetSettings: 'dictation:setSettings',
  dictationStart: 'dictation:start',
  dictationAudio: 'dictation:audio',
  dictationCancel: 'dictation:cancel',
  dictationResult: 'dictation:result',
  projectsList: 'projects:list',
  projectsAdd: 'projects:add',
  projectsWslDistributions: 'projects:wslDistributions',
  projectsWslDirectories: 'projects:wslDirectories',
  projectsAddWsl: 'projects:addWsl',
  projectsAddSsh: 'projects:addSsh',
  projectsRemove: 'projects:remove',
  chatsList: 'chats:list',
  chatsCreate: 'chats:create',
  /** Creates a chat with one agent profile running in its terminal. */
  chatsCreateWithAgent: 'chats:createWithAgent',
  chatsRemove: 'chats:remove',
  /** Sets or clears a chat's manual session name (spec session-titles). */
  chatsRename: 'chats:rename',
  /** Hides a chat in the Sessions list or shows it again (spec left-panel). */
  chatsSetHidden: 'chats:setHidden',
  /** Current context tokens per agent chat (left-panel session tiles). */
  chatsContextUsage: 'chats:contextUsage',
  stateGet: 'state:get',
  stateSet: 'state:set',
  terminalsCreate: 'terminals:create',
  terminalsWrite: 'terminals:write',
  terminalsResize: 'terminals:resize',
  terminalsTerminate: 'terminals:terminate',
  terminalsShellName: 'terminals:shellName',
  terminalsCommandState: 'terminals:commandState',
  terminalsPasteImage: 'terminals:pasteImage',
  terminalsShellList: 'terminals:shellList',
  terminalsShellDetect: 'terminals:shellDetect',
  terminalsShellAddCustom: 'terminals:shellAddCustom',
  terminalsData: 'terminals:data',
  terminalsExit: 'terminals:exit',
  gitStatus: 'git:status',
  gitFileStatuses: 'git:fileStatuses',
  gitFileChanges: 'git:fileChanges',
  gitBranches: 'git:branches',
  gitSync: 'git:sync',
  filesList: 'files:list',
  filesRead: 'files:read',
  filesOpenHtml: 'files:openHtml',
  filesOpenExternal: 'files:openExternal',
  filesOpenRoot: 'files:openRoot',
  filesShowInFolder: 'files:showInFolder',
  filesTrash: 'files:trash',
  filesOpenInWindow: 'files:openInWindow',
  filesClassifyTerminalLine: 'files:classifyTerminalLine',
  filesOpenHostPath: 'files:openHostPath',
  /** Copies an image of the invoking main window to the clipboard (window-screenshot-terminal-clipboard). */
  windowCopyScreenshot: 'window:copyScreenshot',
  actionsList: 'actions:list',
  actionsCreate: 'actions:create',
  actionsUpdate: 'actions:update',
  actionsDelete: 'actions:delete',
  actionsExecute: 'actions:execute',
  actionsStatus: 'actions:status',
  actionsTrust: 'actions:trust',
  actionsMoveToFile: 'actions:moveToFile',
  actionsCreateFile: 'actions:createFile',
  /** Push event: a project's `.nekode/actions.json` changed (project-actions-file Behaviour 18). */
  actionsChanged: 'actions:changed',
  resumeSourcesList: 'resumeSources:list',
  resumeSourcesPut: 'resumeSources:put',
  resumeSourcesDuplicate: 'resumeSources:duplicate',
  resumeSourcesDelete: 'resumeSources:delete',
  resumeSourcesRestore: 'resumeSources:restore',
  resumeSourcesTest: 'resumeSources:test',
  resumeSourcesCancel: 'resumeSources:cancel',
  resumeSourcesChanged: 'resumeSources:changed',
  resumeSourcesBind: 'resumeSources:bind',
  resumeSourcesBinding: 'resumeSources:binding',
  resumeSourcesUsage: 'resumeSources:usage',
  resumeSourcesDiscover: 'resumeSources:discover',
  resumeSourcesAvailability: 'resumeSources:availability',
  resumeSourcesPrepare: 'resumeSources:prepare',
  resumeSourcesImportLegacy: 'resumeSources:importLegacy',
  resumeSourcesSkillPreview: 'resumeSources:skillPreview',
  resumeSourcesWriteSkill: 'resumeSources:writeSkill',
  dialogsPickDirectory: 'dialogs:pickDirectory',
  kanbanAdaptersList: 'kanban:adaptersList',
  kanbanGetConfig: 'kanban:getConfig',
  kanbanSetConfig: 'kanban:setConfig',
  kanbanTest: 'kanban:test',
  kanbanListBoard: 'kanban:listBoard',
  kanbanCreateItem: 'kanban:createItem',
  kanbanUpdateItem: 'kanban:updateItem',
  kanbanGetItem: 'kanban:getItem',
  kanbanGetComments: 'kanban:getComments',
  kanbanBindLocalFile: 'kanban:bindLocalFile',
  kanbanSkillPreview: 'kanban:skillPreview',
  kanbanWriteSkill: 'kanban:writeSkill',
  kanbanLaunchTask: 'kanban:launchTask',
  taskProgressAdaptersList: 'taskProgress:adaptersList',
  taskProgressGetBinding: 'taskProgress:getBinding',
  taskProgressSaveBinding: 'taskProgress:saveBinding',
  taskProgressTest: 'taskProgress:test',
  taskProgressObserve: 'taskProgress:observe',
  taskProgressGet: 'taskProgress:get',
  taskProgressRefresh: 'taskProgress:refresh',
  taskProgressChanged: 'taskProgress:changed',
  pluginsList: 'plugins:list',
  pluginsSetEnabled: 'plugins:setEnabled',
  pluginsRestart: 'plugins:restart',
  pluginsSaveConfig: 'plugins:saveConfig',
  pluginsSaveSlots: 'plugins:saveSlots',
  pluginsInvokeAction: 'plugins:invokeAction',
  pluginsSetQuickNotesQuitWarning: 'plugins:setQuickNotesQuitWarning',
  pluginsQuickNotes: 'plugins:quickNotes',
  pluginsOpenLink: 'plugins:openLink',
  pluginsPickFile: 'plugins:pickFile',
  pluginsLegacyAdapters: 'plugins:legacyAdapters',
  pluginsEnvironmentOptions: 'plugins:environmentOptions',
  pluginsInstall: 'plugins:install',
  pluginsConfirmInstall: 'plugins:confirmInstall',
  pluginsCheckUpdates: 'plugins:checkUpdates',
  pluginsPrepareUpdate: 'plugins:prepareUpdate',
  pluginsConfirmUpdate: 'plugins:confirmUpdate',
  pluginsRemove: 'plugins:remove',
  pluginsReload: 'plugins:reload',
  pluginsSetActiveProject: 'plugins:setActiveProject',
  pluginsProjectOverrides: 'plugins:projectOverrides',
  pluginsSaveProjectOverrides: 'plugins:saveProjectOverrides',
  /** Push event: plugin statuses and views (plugin-system Data/API). */
  pluginsChanged: 'plugins:changed',
  notificationsShow: 'notifications:show',
  notificationsList: 'notifications:list',
  notificationsDismiss: 'notifications:dismiss',
  notificationsClear: 'notifications:clear',
  notificationsMarkAllRead: 'notifications:markAllRead',
  /** Push event: notification history and unread count (notifications spec rule 5). */
  notificationsChanged: 'notifications:changed',
  agentProfilesGet: 'agentProfiles:get',
  agentProfilesPut: 'agentProfiles:put',
  agentProfilesDelete: 'agentProfiles:delete',
  agentProfilesAssertRemovable: 'agentProfiles:assertRemovable',
  agentProfilesLibraryGet: 'agentProfiles:libraryGet',
  agentProfilesSelectionGet: 'agentProfiles:selectionGet',
  agentProfilesSelectionSet: 'agentProfiles:selectionSet',
  agentProfilesTemplatesGet: 'agentProfiles:templatesGet',
  agentProfilesTestHeadless: 'agentProfiles:testHeadless',
  /** AI profile selection by consumers (spec ai-profiles rules 12-18, 23). */
  aiSelectionGet: 'ai:selectionGet',
  aiSelectionSet: 'ai:selectionSet',
  aiProjectSelectionGet: 'ai:projectSelectionGet',
  aiProjectSelectionSet: 'ai:projectSelectionSet',
  aiConsumersList: 'ai:consumersList',
  aiRun: 'ai:run',
  /** Cancels a headless request (`ai:run` or `agentProfiles:testHeadless`) of the same window. */
  aiCancel: 'ai:cancel',
} as const

export interface AppApi {
  /**
   * Host platform (process.platform), set by the preload. Absent (older test
   * doubles) means Windows behaviour, the app's primary platform.
   */
  platform?: string
  /**
   * The user's home directory (USERPROFILE on Windows, HOME elsewhere), set by
   * the preload. Display only: paths under it show as `~`. Absent means no
   * shortening.
   */
  homeDir?: string
  window: {
    /**
     * Copies an image of the main window's content to the system clipboard
     * (window-screenshot-terminal-clipboard spec Behaviour 2). Rejects with a
     * typed `unknown` AppError when the capture is empty or fails.
     */
    copyScreenshot(): Promise<void>
  }
  appUpdate: {
    latest(): Promise<AppUpdateLatest>
    /** Download and checksum the latest published Windows installer when it is newer. */
    download(): Promise<void>
    /** Start the checked installer with no arguments, then quit NeKode. */
    launch(): Promise<void>
  }
  usage: import('./contracts/usage-contract').UsageApi
  /** Plugin system (docs/features/plugin-system/spec.md). */
  plugins: import('./contracts/plugins-contract').PluginsApi
  /** In-app notifications (docs/features/notifications/spec.md). */
  notifications: import('./contracts/notifications-contract').NotificationsApi
  dictation: {
    desktopSetup(): Promise<DesktopDictationSetup>
    desktopConfigure(settings: DesktopDictationSettings): Promise<DesktopDictationSetup>
    desktopActivate(): Promise<void>
    status(): Promise<DictationStatusSnapshot>
    testConnection(): Promise<DictationStatusSnapshot>
    refreshModels(): Promise<DictationStatusSnapshot>
    dictionaryList(projectId?: string): Promise<DictationDictionaryEntry[]>
    getSettings(): Promise<DictationSettings>
    setSettings(settings: DictationSettings): Promise<DictationSettings>
    start(
      target: string | DictationDestination,
      retrySessionId: string | null,
    ): Promise<DictationStart>
    audio(sessionId: string, wav: ArrayBuffer): Promise<void>
    cancel(sessionId: string): Promise<void>
    onResult(callback: (result: DictationResult) => void): Unsubscribe

    providersList(): Promise<SttProviderSummary[]>
    providersTestConnection(
      providerId: string,
      config?: Record<string, unknown>,
    ): Promise<{ ok: boolean; message: string }>
    providersDiscoverModels(
      providerId: string,
      config?: Record<string, unknown>,
    ): Promise<Array<{ id: string; name: string }>>
    providersGetConfig(providerId: string): Promise<Record<string, unknown>>
    providersSetConfig(providerId: string, config: Record<string, unknown>): Promise<void>
    getActiveProvider(): Promise<string>
    setActiveProvider(providerId: string): Promise<void>
    dictionaryAdd(entry: CreateDictionaryEntryInput): Promise<DictationDictionaryEntry>
    dictionaryUpdate(
      id: string,
      updates: UpdateDictionaryEntryInput,
    ): Promise<DictationDictionaryEntry>
    dictionaryDelete(id: string): Promise<void>
    dictionaryToggle(id: string, enabled: boolean): Promise<DictationDictionaryEntry>
    postProcessingGetSettings(): Promise<DictationPostProcessingSettings>
    postProcessingSetSettings(settings: SetPostProcessingSettingsInput): Promise<void>
  }
  projects: {
    list(): Promise<ProjectInfo[]>
    /** Opens the native directory dialog in main. Resolves null when the user cancels. */
    add(): Promise<ProjectInfo | null>
    wslDistributions(): Promise<string[]>
    /** Advisory directory completions in the selected distribution; never registers a project. */
    wslDirectories(distribution: string, linuxPath: string): Promise<string[]>
    addWsl(distribution: string, linuxPath: string): Promise<ProjectInfo>
    /**
     * Registers an SSH project: main validates the fields, checks that the
     * host answers and that the remote directory exists, then writes the
     * canonical `ssh://` path. Nothing is stored when the check fails.
     */
    addSsh(input: SshProjectInput): Promise<ProjectInfo>
    remove(projectId: string): Promise<void>
  }
  chats: {
    list(projectId: string): Promise<ChatInfo[]>
    /**
     * Creates a chat with no naming form (spec Behaviour 3): the name is
     * the project's compact shell code in brackets (e.g. "[PS7]") and may
     * repeat within a project. Returns the created chat (selected by the
     * renderer).
     */
    create(projectId: string): Promise<ChatInfo>
    /**
     * Creates one chat named `[shell] <profile name>` and starts the profile's
     * agent process in that chat's terminal at the project root (the Kanban
     * launch path: argv, never a shell; the `{prompt}` element is removed so
     * the agent starts interactively). A spawn failure removes the chat again
     * and rejects with a typed error; there is no fallback to a shell chat.
     */
    createWithAgent(projectId: string, profileId: string): Promise<ChatInfo>
    /**
     * Removes a chat from the tree and the database (the terminal-exit close
     * flow, spec Behaviour 11). Main also drops the chat's terminal session.
     * Application quit never goes through this path.
     */
    remove(chatId: string): Promise<void>
    /**
     * Sets the manual session name (spec session-titles Behaviour 8-10);
     * null or a blank name clears it. Rejects with a typed `validation`,
     * `not_found` or `sqlite` error.
     */
    rename(chatId: string, name: string | null): Promise<ChatInfo>
    setHidden(chatId: string, hidden: boolean): Promise<ChatInfo>
    /**
     * Context tokens currently in use per agent chat (spec left-panel
     * Behaviour): read from the agent CLI's own transcript, keyed by chat id.
     * Chats without a readable transcript are absent, so the tile shows no
     * number rather than a guess.
     */
    contextUsage(): Promise<Record<string, number>>
  }
  state: {
    get(key: string): Promise<string | null>
    set(key: string, value: string): Promise<void>
  }
  terminals: {
    create(chatId: string, cwd: string): Promise<string>
    write(chatId: string, data: string): Promise<void>
    resize(chatId: string, cols: number, rows: number): Promise<void>
    /**
     * Display label of the project's resolved shell (spec
     * project-shell-selection): the stored per-project choice, or the
     * platform default (e.g. "PowerShell") when unset/unresolvable. Bottom
     * tabs take their label from this. It does not create a chat.
     */
    shellName(projectId: string): Promise<string>
    /** Whether a bottom tab's shell runs a command (bottom-auxiliary-terminal Behaviour 19). */
    commandState(tabId: string): Promise<TerminalCommandState>
    /**
     * Cached shell list (spec project-shell-selection): `default` plus the
     * last detection of this app run plus persisted custom entries. Never
     * probes the machine — detection runs only via `shellDetect`.
     */
    shellList(projectId?: string | null): Promise<ShellInfo[]>
    /**
     * Runs one detection (the Shell settings tab calls this on entry):
     * fixed-path probing plus one WSL enumeration in main, cache replaced,
     * custom paths re-validated (dead pruned). Returns the full list.
     */
    shellDetect(projectId?: string | null): Promise<ShellInfo[]>
    /**
     * Validates an absolute executable path in main and adds it as a
     * `custom:<path>` entry (persisted app-level). Rejects invalid input.
     */
    shellAddCustom(path: string, projectId?: string | null): Promise<ShellInfo>
    /**
     * Terminates one bottom-tab PTY. Rejects any other id. Chat sessions and
     * application quit do not use this method.
     */
    terminate(bottomTabId: string): Promise<void>
    /**
     * Uploads a clipboard PNG to the SSH host of the terminal's project and
     * resolves the remote absolute path to paste (spec
     * ssh-terminal-image-paste). Rejects non-SSH projects with `unsupported`.
     */
    pasteImage(terminalId: string, png: ArrayBuffer): Promise<string>
    onData(chatId: string, callback: (data: string) => void): Unsubscribe
    onExit(chatId: string, callback: (exitCode: number) => void): Unsubscribe
  }
  git: {
    getStatus(projectId: string): Promise<GitStatus>
    /**
     * One read of the project's per-path working-tree status for the file
     * tree decoration. Any failure (not a repository, git missing, timeout)
     * degrades to the empty map; the caller never sees an error state.
     */
    fileStatuses(projectId: string): Promise<GitFileStatuses>
    /**
     * Difference between the last commit and one working file. The path passes
     * the containment rules of `files.read`; any Git failure resolves to
     * `none`, so the file still shows.
     */
    fileChanges(projectId: string, relativePath: string): Promise<GitFileChanges>
    /**
     * Worktrees of the project repository with their branches. Any failure
     * degrades to no worktrees.
     */
    branches(projectId: string): Promise<GitBranches>
    sync(projectId: string): Promise<void>
  }
  files: {
    /**
     * One directory level of the project tree (null = project root). The
     * listing is filtered in main (default directory exclusions) and never
     * resolves outside the registered project root.
     */
    list(projectId: string, relativePath: string | null): Promise<FileEntry[]>
    /** Read-only preview classification of one project file. */
    read(projectId: string, relativePath: string): Promise<FilePreview>
    /** Opens a contained HTML file in the default browser. */
    openHtml(projectId: string, relativePath: string): Promise<void>
    /** Opens the file with the OS default application (main: shell.openPath). */
    openExternal(projectId: string, relativePath: string): Promise<void>
    /**
     * Opens the project root directory in the OS file manager (main:
     * shell.openPath on the registered root). Unknown project: not_found.
     */
    openRoot(projectId: string): Promise<void>
    /**
     * Reveals the entry in the OS file manager (main: shell.showItemInFolder
     * on the contained lexical path). Unknown project or a rejected path:
     * not_found.
     */
    showInFolder(projectId: string, relativePath: string): Promise<void>
    /**
     * Moves the entry to the Windows Recycle Bin (main: shell.trashItem).
     * A failure leaves the file in place. There is no direct-remove fallback.
     */
    trash(projectId: string, relativePath: string): Promise<void>
    /**
     * Opens the file in a read-only preview window, or focuses the window
     * already open for it (file-preview-window Behaviour 2-4). A directory or
     * a path outside the project: not_found.
     */
    openInWindow(
      projectId: string,
      relativePath: string,
      position?: SourcePositionInput,
    ): Promise<void>
    /** Confirm existing files on a logical terminal line or in an OSC 8 file URL. */
    classifyTerminalLine(
      projectId: string,
      text: string,
      osc?: string | TerminalOscSpan[],
    ): Promise<ClassifiedLine>
    /** Open an existing regular file outside the terminal's project after confirmation. */
    openHostPath(projectId: string, absolutePath: string): Promise<void>
  }
  actions: {
    /**
     * Database actions plus the actions of every local or WSL project's
     * `.nekode/actions.json`, with one file status per such project
     * (project-actions-file spec Behaviour 4-5).
     */
    list(): Promise<ActionList>
    /**
     * A project action of a project whose `.nekode/actions.json` exists is
     * written into the file; `fileRevision` is the file revision last listed
     * (omitted when no file was listed). A different current state rejects
     * with `conflict` and changes nothing (project-actions-file spec
     * Behaviour 2, 16).
     */
    create(input: ActionInput, fileRevision?: number): Promise<ActionControl>
    /** A file action needs `fileRevision`; it keeps its project and scope. */
    update(id: string, input: ActionInput, fileRevision?: number): Promise<ActionControl>
    /** A file action needs `fileRevision`. */
    delete(id: string, fileRevision?: number): Promise<void>
    /**
     * An untrusted file action rejects with `validation` and detail
     * `ACTION_UNTRUSTED`; the error `data` is the trust prompt.
     */
    execute(id: string, projectId: string | null, confirmed: boolean): Promise<ActionExecution>
    status(id: string): Promise<ActionExecution>
    /**
     * Stores trust for a file action when `digest` is the digest of its
     * current executable fields; otherwise `conflict` (spec Behaviour 11-12).
     */
    trust(id: string, digest: string): Promise<void>
    /**
     * Moves every database action of a local or WSL project into its
     * `.nekode/actions.json`, all or nothing (spec Behaviour 14). SSH:
     * `unsupported`.
     */
    moveToFile(projectId: string): Promise<void>
    /**
     * Creates an empty `.nekode/actions.json`; an existing file rejects with
     * `conflict` (spec Behaviour 15). SSH: `unsupported`.
     */
    createFile(projectId: string): Promise<void>
    /** `actions:changed` events; returns the unsubscribe function. */
    onChanged(callback: (event: ActionsChangedEvent) => void): Unsubscribe
  }
  resumeSources: {
    list(): Promise<ResumeSourceLibrary>
    put(input: ResumeSourcePut): Promise<ResumeSourceLibrary>
    duplicate(id: string, revision: number): Promise<ResumeSourceLibrary>
    delete(id: string, revision: number): Promise<ResumeSourceLibrary>
    /** Puts the last deleted source back at its place (NEKODE-269). */
    restore(id: string): Promise<ResumeSourceLibrary>
    test(
      templateId: string,
      projectId: string,
      revision: number,
      requestId: string,
    ): Promise<ResumeSourcePreview>
    cancel(requestId: string): Promise<void>
    onChanged(callback: (event: ResumeSourcesChanged) => void): Unsubscribe
    bind(projectId: string, templateId: string | null): Promise<ResumeSourceBinding>
    binding(projectId: string): Promise<ResumeSourceBinding>
    /** Registered projects using this template, read-only (NEKODE-172). */
    usage(templateId: string): Promise<ResumeSourceUsage>
    discover(projectId: string, requestId: string): Promise<ResumeSourceDiscovery>
    availability(projectId: string, requestId: string): Promise<ResumeSourceAvailability>
    prepare(projectId: string, token: string, requestId: string): Promise<string>
    importLegacy(): Promise<string | null>
    /**
     * `Teach agents` preview in Project Settings, Work record (separation
     * spec): the exact work record skill text for the bound source, the
     * current `.agents/skills/nekode-work-record/SKILL.md`, and the write
     * token. Read-only, with the same containment checks as the write.
     */
    skillPreview(projectId: string): Promise<WorkRecordSkillPreview>
    /**
     * Writes the previewed work record skill after the confirm gesture.
     * Main rebuilds the text from the bound source; the renderer sends only
     * the preview token. A stale token rejects with `conflict`; rejects
     * while no source is bound.
     */
    writeSkill(projectId: string, token: string): Promise<void>
  }
  kanban: {
    /** Adapters discovered in the configured adapters directory (fresh scan). */
    adaptersList(): Promise<KanbanAdapterInfo[]>
    /** Binding + stored values; secret values read as null (never leave main). */
    getConfig(projectId: string): Promise<KanbanProjectConfig>
    /**
     * Persists binding and field values. A missing (vs empty) secret entry
     * keeps the stored secret; an empty string clears any stored value.
     */
    setConfig(projectId: string, config: KanbanSetConfigInput): Promise<void>
    /** Invokes the adapter's `test` action; `values` falls back to stored config. */
    test(projectId: string, values?: Record<string, string>): Promise<void>
    /**
     * Normalized states + items of the bound source. For `local-file` the
     * board also carries the document `revision`.
     */
    listBoard(projectId: string): Promise<KanbanBoard>
    /**
     * `revision` is the `local-file` document revision last read; process
     * adapters ignore it and the renderer omits it for them. A stale revision
     * rejects with `conflict` and changes nothing.
     */
    createItem(
      projectId: string,
      input: KanbanCreateInput,
      revision?: number,
    ): Promise<KanbanItemWriteResult>
    updateItem(
      projectId: string,
      ref: string,
      patch: KanbanUpdatePatch,
      revision?: number,
    ): Promise<KanbanItemWriteResult>
    /** Live item via the adapter `getItem` action (`{ ref }`). */
    getItem(projectId: string, ref: string): Promise<WorkItem>
    /** Comments for one work item via the adapter `listComments` action (`{ ref }`). */
    getComments(projectId: string, ref: string): Promise<KanbanComment[]>
    /**
     * `Use a local task list` (project-home spec Behaviour 7) and the Tasks
     * section's Save with `Local file` selected: creates `.nekode/tasks.json`
     * only when it is absent, then binds `local-file`.
     * An existing file is left unchanged.
     */
    bindLocalFile(projectId: string): Promise<void>
    /**
     * `Teach agents` preview (project-home spec Behaviour 11, 13): the exact
     * text for the bound source, the current
     * `.agents/skills/nekode-tasks/SKILL.md`, and the write token. Read-only,
     * with the same containment checks as the write.
     */
    skillPreview(projectId: string): Promise<KanbanSkillPreview>
    /**
     * Writes `.agents/skills/nekode-tasks/SKILL.md` after the confirm gesture.
     * Main rebuilds the text from the bound source; the renderer sends only
     * the preview token. A stale token rejects with `conflict`; rejects while
     * no source is bound.
     */
    writeSkill(projectId: string, token: string): Promise<void>
    /**
     * Starts one task chat. Main owns the profile, the prompt, and the
     * process. The same `attemptId` returns the same chat.
     */
    launchTask(input: KanbanLaunchTaskInput): Promise<KanbanLaunchResult>
  }
  taskProgress: {
    /** Plugins with the `task-progress` capability, plus legacy adapter and plugin notices. */
    adaptersList(): Promise<TaskProgressAdapterList>
    /** Stored binding; `adapterId` null keeps the saved field values. */
    getBinding(projectId: string): Promise<TaskProgressBinding>
    /**
     * Saves the adapter id and field values (validated against the manifest).
     * `null` removes the binding and keeps the stored values.
     */
    saveBinding(
      projectId: string,
      adapterId: string | null,
      config: Record<string, string>,
    ): Promise<void>
    /** Runs the adapter `test` action with the given, possibly unsaved, values; saves nothing. */
    test(
      projectId: string,
      adapterId: string,
      config: Record<string, string>,
    ): Promise<TaskProgressTestResult>
    /**
     * The full set of visible projects (selected or expanded in the left
     * navigation). Bound projects in the set are observed; the rest stop.
     */
    observe(projectIds: string[]): Promise<void>
    /** Current in-memory snapshot of the project, or null. */
    get(projectId: string): Promise<TaskProgressSnapshot | null>
    /**
     * Lifts a pause after an error and requests one read of an observed
     * project; its result arrives as `taskProgress:changed`. False when the
     * project is not observed or has no binding.
     */
    refresh(projectId: string): Promise<boolean>
    /** `taskProgress:changed` events; returns the unsubscribe function. */
    onChanged(callback: (event: TaskProgressChangedEvent) => void): Unsubscribe
  }
  agentProfiles: {
    /** Current global definitions selected by this project, in library order. */
    get(projectId: string): Promise<AgentProfilesDocument>
    libraryGet(): Promise<AgentProfilesLibrary>
    templatesGet(): Promise<AgentProfileTemplate[]>
    /** Creates or edits a global definition; never selects it for a project. */
    put(input: AgentProfilePut): Promise<AgentProfilesLibrary>
    /** Refuses a definition still selected in any project. */
    delete(profileId: string): Promise<AgentProfilesLibrary>
    /**
     * Rejects with the refusal that `delete`, or a save without headless mode,
     * would give now, naming every place that selects the profile.
     */
    assertRemovable(profileId: string, removal: AgentProfileRemoval): Promise<void>
    selectionGet(projectId: string): Promise<AgentProjectSelection>
    selectionSet(
      projectId: string,
      input: AgentProjectSelectionInput,
    ): Promise<AgentProjectSelection>
    /**
     * Runs the saved profile's headless mode once with a fixed short prompt,
     * locally in the user's home directory. Resolves its stdout or rejects
     * with a typed error (spec ai-profiles rule 4). `requestId` lets
     * `ai.cancel` stop it.
     */
    testHeadless(profileId: string, requestId: string): Promise<AgentHeadlessTestResult>
  }
  /** Selection of AI profiles by app features and projects (spec ai-profiles rules 12-18). */
  ai: {
    /** App `Default AI profile` and per-consumer app selections. */
    selectionGet(): Promise<AiSelection>
    selectionSet(input: AiSelectionInput): Promise<AiSelection>
    /** A project's overrides; empty values inherit the app selection. */
    projectSelectionGet(projectId: string): Promise<AiSelection>
    projectSelectionSet(projectId: string, input: AiSelectionInput): Promise<AiSelection>
    /** Registered consumers with their effective profiles, in a project or app-wide (null). */
    consumersList(projectId: string | null): Promise<AiConsumerState[]>
    /**
     * Runs the consumer's effective profile headless (rule 17). Main resolves
     * the profile; a consumer without one is refused.
     */
    run(
      consumerId: string,
      projectId: string | null,
      prompt: string,
      requestId: string,
    ): Promise<AiRunResult>
    /** Cancels a running request of this window; a finished or unknown id is ignored. */
    cancel(requestId: string): Promise<void>
  }
  dialogs: {
    /**
     * Opens the native directory picker (main process). Resolves the chosen
     * absolute path, or null when the user cancels. Persists nothing.
     */
    pickDirectory(defaultPath: string | null): Promise<string | null>
  }
}
