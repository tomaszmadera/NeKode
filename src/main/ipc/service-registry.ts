import type {
  DesktopDictationSettings,
  DesktopDictationSetup,
} from '@shared/contracts/desktop-dictation-contract'
import type {
  ActionControl,
  ActionExecution,
  ActionInput,
  ActionList,
  ActionsChangedEvent,
  AgentHeadlessTestResult,
  AgentProfilePut,
  AgentProfileRemoval,
  AgentProfilesDocument,
  AgentProfilesLibrary,
  AgentProfileTemplate,
  AgentProjectSelection,
  AgentProjectSelectionInput,
  AiConsumerState,
  AiRunResult,
  AiSelection,
  AiSelectionInput,
  AppUpdateLatest,
  ChatInfo,
  CreateDictionaryEntryInput,
  DictationDestination,
  DictationDictionaryEntry,
  DictationPostProcessingSettings,
  DictationResult,
  DictationSettings,
  DictationStart,
  DictationStatusSnapshot,
  FileEntry,
  FilePreview,
  GitBranches,
  GitFileChanges,
  GitFileStatuses,
  GitStatus,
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
  ProjectInfo,
  ResumeSourceAvailability,
  ResumeSourceBinding,
  ResumeSourceDiscovery,
  ResumeSourceLibrary,
  ResumeSourcePreview,
  ResumeSourcePut,
  ResumeSourcesChanged,
  ResumeSourceUsage,
  ShellInfo,
  SshProjectInput,
  SttProviderSummary,
  TaskProgressAdapterList,
  TaskProgressBinding,
  TaskProgressChangedEvent,
  TaskProgressSnapshot,
  TaskProgressTestResult,
  TerminalCommandState,
  Unsubscribe,
  UpdateDictionaryEntryInput,
  WorkItem,
  WorkRecordSkillPreview,
} from '@shared/ipc-contract'
import type { ClassifiedLine, TerminalOscSpan } from '@shared/terminal-file-link'

/**
 * The window request that owns a cancellable headless run: the sender's
 * webContents id (set by the IPC layer, never by the renderer) and the
 * renderer's request id.
 */
export interface AiRequestOwner {
  senderId: number
  requestId: string
}

// Real service registry (Stage 2: persistence; Stage 3: terminals + git;
// Stage 4: the chat entity). Terminal data/exit events are pushed to the
// renderer by the IPC layer; the registry only owns the service surface the
// handlers invoke.

export interface AppServices {
  /**
   * Plugin host (docs/features/plugin-system/spec.md). `startAll`,
   * `onChanged`, `setVisible` and `shutdown` are main-only.
   */
  plugins: Pick<
    import('../services/plugins/plugin-service').PluginService,
    | 'list'
    | 'setEnabled'
    | 'restart'
    | 'saveConfig'
    | 'saveSlots'
    | 'invokeAction'
    | 'quickNotes'
    | 'quickNotesQuitWarning'
    | 'setQuickNotesQuitWarning'
    | 'openLink'
    | 'pickFile'
    | 'legacyAdapters'
    | 'environmentOptions'
    | 'install'
    | 'confirmInstall'
    | 'checkUpdates'
    | 'prepareUpdate'
    | 'confirmUpdate'
    | 'remove'
    | 'reload'
    | 'setActiveProject'
    | 'projectOverrides'
    | 'saveProjectOverrides'
    | 'onChanged'
    | 'setVisible'
    | 'shutdown'
    | 'startAll'
  >
  /**
   * In-app notification history (docs/features/notifications/spec.md).
   * `onChanged` is main-only.
   */
  notifications: Pick<
    import('../services/notifications/notification-service').NotificationService,
    'show' | 'list' | 'dismiss' | 'clear' | 'markAllRead' | 'onChanged'
  >
  usage: Pick<
    import('../services/usage/usage-service').UsageService,
    | 'listAdapters'
    | 'getSettings'
    | 'saveSettings'
    | 'read'
    | 'refresh'
    | 'test'
    | 'getEnabled'
    | 'setEnabled'
    | 'setVisible'
    | 'shutdown'
  > & { pickFile(output: boolean): Promise<string | null> }
  appUpdate: {
    latest(): Promise<AppUpdateLatest>
    download(): Promise<void>
    launch(): Promise<void>
  }
  dictation: {
    desktopSetup(): DesktopDictationSetup
    desktopConfigure(settings: DesktopDictationSettings): DesktopDictationSetup
    desktopActivate(handle: string): Promise<void>
    status(): DictationStatusSnapshot
    testConnection(): Promise<DictationStatusSnapshot>
    refreshModels(): Promise<DictationStatusSnapshot>
    dictionaryList(
      projectId?: string,
    ): DictationDictionaryEntry[] | Promise<DictationDictionaryEntry[]>
    getSettings(): DictationSettings
    setSettings(settings: DictationSettings): DictationSettings
    start(target: string | DictationDestination, retrySessionId: string | null): DictationStart
    audio(sessionId: string, wav: ArrayBuffer): Promise<void>
    cancel(sessionId: string): void
    onResult(callback: (result: DictationResult) => void): Unsubscribe
    shutdown(): void

    providersList(): Promise<SttProviderSummary[]> | SttProviderSummary[]
    providersTestConnection(
      providerId: string,
      config?: Record<string, unknown>,
    ): Promise<{ ok: boolean; message: string }>
    providersDiscoverModels(
      providerId: string,
      config?: Record<string, unknown>,
    ): Promise<Array<{ id: string; name: string }>>
    providersGetConfig(
      providerId: string,
    ): Promise<Record<string, unknown>> | Record<string, unknown>
    providersSetConfig(providerId: string, config: Record<string, unknown>): Promise<void> | void
    getActiveProvider(): Promise<string> | string
    setActiveProvider(providerId: string): Promise<void> | void
    dictionaryAdd(
      entry: CreateDictionaryEntryInput,
    ): Promise<DictationDictionaryEntry> | DictationDictionaryEntry
    dictionaryUpdate(
      id: string,
      updates: UpdateDictionaryEntryInput,
    ): Promise<DictationDictionaryEntry> | DictationDictionaryEntry
    dictionaryDelete(id: string): Promise<void> | void
    dictionaryToggle(
      id: string,
      enabled: boolean,
    ): Promise<DictationDictionaryEntry> | DictationDictionaryEntry
    postProcessingGetSettings():
      | Promise<DictationPostProcessingSettings>
      | DictationPostProcessingSettings
    postProcessingSetSettings(settings: {
      mode: string
      level: string
      model?: string
      apiKey?: string
    }): Promise<void> | void
  }
  actions: {
    list(): Promise<ActionList>
    create(input: ActionInput, fileRevision?: number): Promise<ActionControl>
    update(id: string, input: ActionInput, fileRevision?: number): Promise<ActionControl>
    delete(id: string, fileRevision?: number): Promise<void>
    execute(id: string, projectId: string | null, confirmed: boolean): Promise<ActionExecution>
    status(id: string): ActionExecution
    trust(id: string, digest: string): Promise<void>
    moveToFile(projectId: string): Promise<void>
    createFile(projectId: string): Promise<void>
    /**
     * Stops background children owned by a project after `projects:remove`,
     * and stops watching its `.nekode/actions.json`. Not part of the
     * renderer bridge.
     */
    stopForProject(projectId: string): void
    /**
     * Stops every active background child and every actions file watcher
     * on application quit.
     */
    stopAll(): void
    /**
     * Starts watching `.nekode/actions.json` of every local and WSL project
     * (project-actions-file spec Behaviour 18-21). Main-only; projects added
     * later start through `projects.add` and `projects.addWsl`.
     */
    watchFiles(): void
    /** `actions:changed` source for the IPC broadcast. Main-only. */
    onChanged(listener: (event: ActionsChangedEvent) => void): Unsubscribe
  }
  projects: {
    list(): ProjectInfo[]
    add(path: string): ProjectInfo
    wslDistributions(): Promise<string[]> | string[]
    wslDirectories(distribution: string, linuxPath: string): Promise<string[]> | string[]
    addWsl(distribution: string, linuxPath: string): Promise<ProjectInfo> | ProjectInfo
    /** SSH registration: the remote directory check runs before the insert. */
    addSsh(input: SshProjectInput): Promise<ProjectInfo> | ProjectInfo
    remove(projectId: string): void
  }
  chats: {
    list(projectId: string): ChatInfo[]
    /** Name is derived from the platform shell (spec Behaviour 3); duplicates allowed. */
    create(projectId: string): ChatInfo
    /**
     * Creates one `[shell] <profile name>` chat and starts the profile's agent
     * in its terminal (new-chat-agent-menu). Rolls the chat back and throws a
     * typed error when the agent cannot start.
     */
    createWithAgent(projectId: string, profileId: string): ChatInfo | Promise<ChatInfo>
    /** Removes one chat row (terminal-exit close flow, spec Behaviour 11). */
    remove(chatId: string): void
    /** Sets or clears the manual session name (spec session-titles). */
    rename(chatId: string, name: string | null): ChatInfo
    setHidden(chatId: string, hidden: boolean): ChatInfo
    /**
     * Context tokens in use per agent chat, read from the agent's transcript
     * (spec left-panel Behaviour). Chats with no readable transcript are
     * absent, so their tile shows no number.
     */
    contextUsage(): Record<string, number>
  }
  state: {
    get(key: string): string | null
    set(key: string, value: string): void
    /** Main-side cleanup of per-entity keys (removed project handoff dirs). */
    delete(key: string): void
  }
  terminals: {
    /**
     * Lazily spawns one PTY per chat (idempotent while the session lives).
     * Main resolves the id's project and spawns its stored shell (spec
     * project-shell-selection); the renderer payload is unchanged.
     */
    create(chatId: string, cwd: string): string | Promise<string>
    write(chatId: string, data: string): void
    resize(chatId: string, cols: number, rows: number): void
    /** Display label of the project's resolved shell (fallback: platform default). */
    shellName(projectId: string): string
    /** Whether a bottom tab's shell runs a command; `unknown` when it cannot tell. */
    commandState(tabId: string): Promise<TerminalCommandState>
    /** Cached shell list; never probes (spec project-shell-selection). */
    shellList(projectId?: string | null): ShellInfo[]
    /** One explicit detection run; replaces the cache, prunes dead custom paths. */
    shellDetect(projectId?: string | null): Promise<ShellInfo[]> | ShellInfo[]
    /** Validates and adds an absolute executable path as a custom shell. */
    shellAddCustom(path: string, projectId?: string | null): Promise<ShellInfo> | ShellInfo
    /**
     * Per-session teardown. The renderer bridge exposes this only for bottom
     * tab ids. Project removal and chat close call it in main.
     */
    terminate(chatId: string): void
    /**
     * Uploads a clipboard PNG to the SSH host of the terminal's project and
     * returns the remote path (spec ssh-terminal-image-paste). Rejects a
     * terminal whose project is not an SSH project.
     */
    pasteImage(terminalId: string, png: ArrayBuffer): Promise<string>
    /** Bottom-tab PTYs whose id belongs to the removed project. */
    terminateProjectBottom(projectId: string): void
    /** App-quit teardown (spec Behaviour 8); not part of the renderer bridge. */
    terminateAll(): void
    /** App-quit wait. A seven-second report does not settle this promise. */
    shutdown(reportTimeout?: (error: unknown) => void): Promise<void>
    /** Running PTYs plus creates that have not spawned yet. Not on the bridge. */
    runningCount(): number
    onData(listener: (chatId: string, data: string) => void): Unsubscribe
    onExit(listener: (chatId: string, exitCode: number) => void): Unsubscribe
  }
  git: {
    getStatus(projectId: string): Promise<GitStatus>
    /**
     * Per-path working-tree status for the file-tree decoration (NEKODE-31).
     * One read-only call; any failure degrades to the empty map.
     */
    fileStatuses(projectId: string): Promise<GitFileStatuses>
    /**
     * Difference between the last commit and one contained working file. Any
     * Git failure degrades to `none`.
     */
    fileChanges(projectId: string, relativePath: string): Promise<GitFileChanges>
    /** Read-only worktree list; any failure degrades to no worktrees. */
    branches(projectId: string): Promise<GitBranches>
    sync(projectId: string): Promise<void>
  }
  files: {
    /** One directory level of the project tree (null = project root). */
    list(projectId: string, relativePath: string | null): Promise<FileEntry[]>
    /** Read-only preview classification of one project file. */
    read(projectId: string, relativePath: string): Promise<FilePreview>
    /** Opens a contained HTML file in the default browser. */
    openHtml(projectId: string, relativePath: string): Promise<void>
    /** Opens the file with the OS default application (main-process only). */
    openExternal(projectId: string, relativePath: string): Promise<void>
    /**
     * Opens the registered project root in the OS file manager. Unknown
     * project or missing root directory: not_found.
     */
    openRoot(projectId: string): Promise<void>
    showInFolder(projectId: string, relativePath: string): Promise<void>
    trash(projectId: string, relativePath: string): Promise<void>
    classifyTerminalLine(
      projectId: string,
      text: string,
      osc?: string | TerminalOscSpan[],
    ): Promise<ClassifiedLine>
    openHostPath(projectId: string, absolutePath: string): Promise<void>
  }
  resumeSources: {
    list(): ResumeSourceLibrary
    put(input: ResumeSourcePut): ResumeSourceLibrary
    duplicate(id: string, revision: number): ResumeSourceLibrary
    delete(id: string, revision: number): ResumeSourceLibrary
    restore(id: string): ResumeSourceLibrary
    test(
      templateId: string,
      projectId: string,
      revision: number,
      requestId: string,
    ): Promise<ResumeSourcePreview>
    cancel(requestId: string): void
    onChanged(callback: (event: ResumeSourcesChanged) => void): Unsubscribe
    bind(projectId: string, templateId: string | null): ResumeSourceBinding
    binding(projectId: string): ResumeSourceBinding
    usage(templateId: string): ResumeSourceUsage
    discover(projectId: string, requestId: string): Promise<ResumeSourceDiscovery>
    availability(projectId: string, requestId: string): Promise<ResumeSourceAvailability>
    prepare(projectId: string, token: string, requestId: string): Promise<string>
    importLegacy(): Promise<string | null>
    /** Work record `Teach agents` preview: text, current file, and write token. */
    skillPreview(projectId: string): Promise<WorkRecordSkillPreview>
    /** Writes the previewed work record skill while the token still matches. */
    writeSkill(projectId: string, token: string): Promise<void>
    dropProject(projectId: string): void
    shutdown(): Promise<void>
  }
  kanban: {
    /** Adapters discovered in the configured adapters directory (fresh scan). */
    adaptersList(): KanbanAdapterInfo[]
    /** Binding + stored values; secret values never leave main. */
    getConfig(projectId: string): KanbanProjectConfig
    /** Persists binding and values (empty string clears; missing secret key keeps). */
    setConfig(projectId: string, config: KanbanSetConfigInput): void
    /** Adapter `test` invocation; optional unsaved-values override. */
    test(projectId: string, values?: Record<string, string>): Promise<void>
    /** Normalized states + items of the bound adapter's backend. */
    listBoard(projectId: string): Promise<KanbanBoard>
    /** `revision` is the `local-file` document revision; process adapters ignore it. */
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
    /** Creates `.nekode/tasks.json` when absent, then binds `local-file`. */
    bindLocalFile(projectId: string): Promise<void>
    /** `Teach agents` preview: exact text, current file, and write token. */
    skillPreview(projectId: string): Promise<KanbanSkillPreview>
    /** Writes the previewed skill text while the token still matches; main builds the text. */
    writeSkill(projectId: string, token: string): Promise<void>
    /** Adapter `getItem` `{ ref }`. Not the cached board. */
    getItem(projectId: string, ref: string): Promise<WorkItem>
    /** Comments for one work item via the adapter `listComments` action (`{ ref }`). */
    getComments(projectId: string, ref: string): Promise<KanbanComment[]>
    /** Start one task chat. Same attempt id returns the same chat. */
    launchTask(input: KanbanLaunchTaskInput): Promise<KanbanLaunchResult>
    /** Per-project key cleanup on projects:remove; not on the renderer bridge. */
    cleanupProject(projectId: string): void
    /** Drops in-flight Start launches for a removed project. Not on the renderer bridge. */
    dropLaunchProject(projectId: string): void
    /**
     * True while a launch chat is waiting for a profile spawn. Renderer
     * `terminals:create` must not start the project shell for that chat.
     */
    blocksProjectShell(chatId: string): boolean
  }
  taskProgress: {
    /** Fresh scan of the fixed task progress adapters directory. */
    adaptersList(): TaskProgressAdapterList
    getBinding(projectId: string): TaskProgressBinding
    saveBinding(projectId: string, adapterId: string | null, config: Record<string, string>): void
    /** Adapter `test` action with possibly unsaved values; persists nothing. */
    test(
      projectId: string,
      adapterId: string,
      config: Record<string, string>,
    ): Promise<TaskProgressTestResult>
    /** Full visible project set; bound ones are observed, the rest stop. */
    observe(projectIds: string[]): void
    get(projectId: string): TaskProgressSnapshot | null
    /** Requests one read of an observed project; false when there is nothing to read. */
    refresh(projectId: string): boolean
    /** taskProgress:changed source; not on the renderer bridge. */
    onChanged(callback: (event: TaskProgressChangedEvent) => void): Unsubscribe
    /** Any window visible and not minimized (spec Behaviour 18); not on the bridge. */
    setVisible(visible: boolean): void
    /** App quit: stop observations, kill adapter processes; not on the bridge. */
    shutdown(): void
    /** Per-project key cleanup on projects:remove; not on the renderer bridge. */
    cleanupProject(projectId: string): void
  }
  agentProfiles: {
    /** Selected current global definitions, in library order. */
    get(projectId: string): AgentProfilesDocument
    libraryGet(): AgentProfilesLibrary
    templatesGet(): AgentProfileTemplate[]
    put(input: AgentProfilePut): AgentProfilesLibrary
    delete(profileId: string): AgentProfilesLibrary
    assertRemovable(profileId: string, removal: AgentProfileRemoval): void
    selectionGet(projectId: string): AgentProjectSelection
    selectionSet(projectId: string, input: AgentProjectSelectionInput): AgentProjectSelection
    testHeadless(profileId: string, owner: AiRequestOwner): Promise<AgentHeadlessTestResult>
    /** App quit: cancel every headless run; not on the renderer bridge. */
    shutdownHeadless(): void
    /** Per-project key cleanup on projects:remove; not on the renderer bridge. */
    cleanupProject(projectId: string): void
  }
  /** AI profile selection by consumers (spec ai-profiles rules 12-18, 23). */
  ai: {
    selectionGet(): AiSelection
    selectionSet(input: AiSelectionInput): AiSelection
    projectSelectionGet(projectId: string): AiSelection
    projectSelectionSet(projectId: string, input: AiSelectionInput): AiSelection
    consumersList(projectId: string | null): AiConsumerState[]
    run(
      consumerId: string,
      projectId: string | null,
      prompt: string,
      owner: AiRequestOwner,
    ): Promise<AiRunResult>
    cancel(owner: AiRequestOwner): void
    /** Deletes the project's AI overrides on projects:remove; not on the renderer bridge. */
    cleanupProject(projectId: string): void
  }
  dialogs: {
    /**
     * Native directory picker behind the typed channel; the OS dialog is
     * injected at the composition root (shell/dialog stay out of
     * create-services). Absolute path or null on cancel.
     */
    pickDirectory(defaultPath: string | null): Promise<string | null>
  }
  /** Closes the SQLite database connection on application quit. */
  closeDatabase?(): void
}
