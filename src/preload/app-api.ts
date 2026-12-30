import type { DesktopDictationSetup } from '@shared/contracts/desktop-dictation-contract'
import {
  type DictationDictionaryEntry,
  type DictationPostProcessingSettings,
  type DictationSettings,
  type DictationStart,
  type DictationStatusSnapshot,
  isDictationResult,
  type SttProviderSummary,
} from '@shared/contracts/dictation-contract'
import {
  type AppNotification,
  isNotificationsSnapshot,
  type NotificationsSnapshot,
} from '@shared/contracts/notifications-contract'
import {
  isPluginsChangedEvent,
  type LegacyUserAdapterNotice,
  type PluginEnvironmentOption,
  type PluginInfo,
  type PluginInstallPreview,
  type PluginProjectOverride,
  type PluginUpdatePreview,
} from '@shared/contracts/plugins-contract'
import { isResumeSourcesChanged } from '@shared/contracts/resume-sources-contract'
import type {
  ActionControl,
  ActionExecution,
  ActionList,
  AgentHeadlessTestResult,
  AgentProfilesDocument,
  AgentProfilesLibrary,
  AgentProfileTemplate,
  AgentProjectSelection,
  AiConsumerState,
  AiRunResult,
  AiSelection,
  AppApi,
  ChatInfo,
  FileEntry,
  FilePreview,
  GitBranches,
  GitFileChanges,
  GitFileStatuses,
  GitStatus,
  KanbanAdapterInfo,
  KanbanBoard,
  KanbanComment,
  KanbanItemWriteResult,
  KanbanLaunchResult,
  KanbanProjectConfig,
  KanbanSkillPreview,
  ProjectInfo,
  ResumeSourceAvailability,
  ResumeSourceBinding,
  ResumeSourceDiscovery,
  ResumeSourceLibrary,
  ResumeSourcePreview,
  ResumeSourceUsage,
  ShellInfo,
  TaskProgressAdapterList,
  TaskProgressBinding,
  TaskProgressSnapshot,
  TaskProgressTestResult,
  TerminalCommandState,
  Unsubscribe,
  WorkItem,
  WorkRecordSkillPreview,
} from '@shared/ipc-contract'
import {
  IPC_CHANNEL,
  isActionsChangedEvent,
  isTaskProgressChangedEvent,
} from '@shared/ipc-contract'
import { parseAppErrorPayload } from '@shared/ipc-error'
import type { ClassifiedLine } from '@shared/terminal-file-link'
import type { IpcRendererLike } from './bridge-types'

// Structural subset of Electron's IpcRenderer so the bridge can be unit-tested
// without importing electron (SDD §6: the bridge is the only renderer access path).

export function createAppApi(ipc: IpcRendererLike, platform?: string, homeDir?: string): AppApi {
  // The main process serializes typed AppError rejections into the error
  // message; decode them so the renderer always sees structured payloads.
  async function invoke<T>(channel: string, ...args: unknown[]): Promise<T> {
    try {
      return (await ipc.invoke(channel, ...args)) as T
    } catch (error) {
      const payload = parseAppErrorPayload(error)
      if (payload !== null) {
        throw payload
      }
      throw error
    }
  }

  function subscribe<T>(
    channel: string,
    chatId: string,
    callback: (payload: T) => void,
    guard: (payload: unknown) => payload is T,
  ): Unsubscribe {
    const listener = (...args: unknown[]) => {
      const [, eventChatId, payload] = args // event, chatId, payload
      if (eventChatId === chatId && guard(payload)) {
        callback(payload)
      }
    }
    ipc.on(channel, listener)
    return () => {
      ipc.off(channel, listener)
    }
  }

  return {
    platform,
    homeDir,
    window: {
      copyScreenshot: () => invoke<void>(IPC_CHANNEL.windowCopyScreenshot),
    },
    appUpdate: {
      latest: () => invoke(IPC_CHANNEL.appUpdateLatest),
      download: () => invoke(IPC_CHANNEL.appUpdateDownload),
      launch: () => invoke(IPC_CHANNEL.appUpdateLaunch),
    },
    plugins: {
      list: () => invoke<PluginInfo[]>(IPC_CHANNEL.pluginsList),
      setEnabled: (pluginId, enabled) =>
        invoke<void>(IPC_CHANNEL.pluginsSetEnabled, pluginId, enabled),
      restart: (pluginId) => invoke<void>(IPC_CHANNEL.pluginsRestart, pluginId),
      saveConfig: (pluginId, config) =>
        invoke<void>(IPC_CHANNEL.pluginsSaveConfig, pluginId, config),
      saveSlots: (pluginId, slots) => invoke<void>(IPC_CHANNEL.pluginsSaveSlots, pluginId, slots),
      invokeAction: (pluginId, actionId, targetId, editor) =>
        invoke(
          IPC_CHANNEL.pluginsInvokeAction,
          pluginId,
          actionId,
          targetId,
          ...(editor ? [editor] : []),
        ),
      quickNotes: (instanceId, action) => invoke(IPC_CHANNEL.pluginsQuickNotes, instanceId, action),
      setQuickNotesQuitWarning: (atRisk) =>
        invoke<void>(IPC_CHANNEL.pluginsSetQuickNotesQuitWarning, atRisk),
      openLink: (pluginId, href) => invoke<void>(IPC_CHANNEL.pluginsOpenLink, pluginId, href),
      pickFile: () => invoke<string | null>(IPC_CHANNEL.pluginsPickFile),
      legacyAdapters: () => invoke<LegacyUserAdapterNotice[]>(IPC_CHANNEL.pluginsLegacyAdapters),
      environmentOptions: () =>
        invoke<PluginEnvironmentOption[]>(IPC_CHANNEL.pluginsEnvironmentOptions),
      install: () => invoke<PluginInstallPreview>(IPC_CHANNEL.pluginsInstall),
      confirmInstall: (token) => invoke<void>(IPC_CHANNEL.pluginsConfirmInstall, token),
      checkUpdates: () => invoke<void>(IPC_CHANNEL.pluginsCheckUpdates),
      prepareUpdate: (pluginId) =>
        invoke<PluginUpdatePreview>(IPC_CHANNEL.pluginsPrepareUpdate, pluginId),
      confirmUpdate: (token) => invoke<void>(IPC_CHANNEL.pluginsConfirmUpdate, token),
      remove: (pluginId) => invoke<void>(IPC_CHANNEL.pluginsRemove, pluginId),
      reload: () => invoke<void>(IPC_CHANNEL.pluginsReload),
      setActiveProject: (projectId) => invoke<void>(IPC_CHANNEL.pluginsSetActiveProject, projectId),
      projectOverrides: (projectId) =>
        invoke<Record<string, PluginProjectOverride>>(
          IPC_CHANNEL.pluginsProjectOverrides,
          projectId,
        ),
      saveProjectOverrides: (projectId, pluginId, input) =>
        invoke<void>(IPC_CHANNEL.pluginsSaveProjectOverrides, projectId, pluginId, input),
      onChanged: (callback) => {
        const listener = (...args: unknown[]) => {
          if (isPluginsChangedEvent(args[1])) callback(args[1])
        }
        ipc.on(IPC_CHANNEL.pluginsChanged, listener)
        return () => ipc.off(IPC_CHANNEL.pluginsChanged, listener)
      },
    },
    notifications: {
      show: (input) => invoke<AppNotification>(IPC_CHANNEL.notificationsShow, input),
      list: () => invoke<NotificationsSnapshot>(IPC_CHANNEL.notificationsList),
      dismiss: (id) => invoke<void>(IPC_CHANNEL.notificationsDismiss, id),
      clear: () => invoke<void>(IPC_CHANNEL.notificationsClear),
      markAllRead: () => invoke<void>(IPC_CHANNEL.notificationsMarkAllRead),
      onChanged: (callback) => {
        const listener = (...args: unknown[]) => {
          if (isNotificationsSnapshot(args[1])) callback(args[1])
        }
        ipc.on(IPC_CHANNEL.notificationsChanged, listener)
        return () => ipc.off(IPC_CHANNEL.notificationsChanged, listener)
      },
    },
    usage: {
      listAdapters: () => invoke(IPC_CHANNEL.usageListAdapters),
      getSettings: () => invoke(IPC_CHANNEL.usageGetSettings),
      saveSettings: (settings) => invoke(IPC_CHANNEL.usageSaveSettings, settings),
      read: () => invoke(IPC_CHANNEL.usageRead),
      refresh: (request) => invoke(IPC_CHANNEL.usageRefresh, request),
      test: (connection) => invoke(IPC_CHANNEL.usageTest, connection),
      pickFile: (output) => invoke(IPC_CHANNEL.usagePickFile, output),
      getEnabled: () => invoke(IPC_CHANNEL.usageGetEnabled),
      setEnabled: (enabled) => invoke(IPC_CHANNEL.usageSetEnabled, enabled),
    },
    dictation: {
      desktopSetup: () => invoke<DesktopDictationSetup>(IPC_CHANNEL.dictationDesktopSetup),
      desktopConfigure: (settings) =>
        invoke<DesktopDictationSetup>(IPC_CHANNEL.dictationDesktopConfigure, settings),
      desktopActivate: () => invoke<void>(IPC_CHANNEL.dictationDesktopActivate),
      status: () => invoke<DictationStatusSnapshot>(IPC_CHANNEL.dictationStatus),
      testConnection: () => invoke<DictationStatusSnapshot>(IPC_CHANNEL.dictationTestConnection),
      refreshModels: () => invoke<DictationStatusSnapshot>(IPC_CHANNEL.dictationRefreshModels),
      dictionaryList: (projectId?: string) =>
        invoke<DictationDictionaryEntry[]>(
          IPC_CHANNEL.dictationDictionaryList,
          ...(projectId !== undefined ? [projectId] : []),
        ),
      getSettings: () => invoke<DictationSettings>(IPC_CHANNEL.dictationGetSettings),
      setSettings: (settings) =>
        invoke<DictationSettings>(IPC_CHANNEL.dictationSetSettings, settings),
      start: (target, retrySessionId) =>
        invoke<DictationStart>(IPC_CHANNEL.dictationStart, target, retrySessionId),
      audio: (sessionId, wav) => invoke<void>(IPC_CHANNEL.dictationAudio, sessionId, wav),
      cancel: (sessionId) => invoke<void>(IPC_CHANNEL.dictationCancel, sessionId),
      onResult: (callback) => {
        const listener = (...args: unknown[]) => {
          if (isDictationResult(args[1])) callback(args[1])
        }
        ipc.on(IPC_CHANNEL.dictationResult, listener)
        return () => ipc.off(IPC_CHANNEL.dictationResult, listener)
      },

      providersList: () => invoke<SttProviderSummary[]>(IPC_CHANNEL.dictationProvidersList),
      providersTestConnection: (providerId, config) =>
        invoke<{ ok: boolean; message: string }>(
          IPC_CHANNEL.dictationProvidersTestConnection,
          ...(config !== undefined ? [providerId, config] : [providerId]),
        ),
      providersDiscoverModels: (providerId, config) =>
        invoke<Array<{ id: string; name: string }>>(
          IPC_CHANNEL.dictationProvidersDiscoverModels,
          ...(config !== undefined ? [providerId, config] : [providerId]),
        ),
      providersGetConfig: (providerId) =>
        invoke<Record<string, unknown>>(IPC_CHANNEL.dictationProvidersGetConfig, providerId),
      providersSetConfig: (providerId, config) =>
        invoke<void>(IPC_CHANNEL.dictationProvidersSetConfig, providerId, config),
      getActiveProvider: () => invoke<string>(IPC_CHANNEL.dictationGetActiveProvider),
      setActiveProvider: (providerId) =>
        invoke<void>(IPC_CHANNEL.dictationSetActiveProvider, providerId),
      dictionaryAdd: (entry) =>
        invoke<DictationDictionaryEntry>(IPC_CHANNEL.dictationDictionaryAdd, entry),
      dictionaryUpdate: (id, updates) =>
        invoke<DictationDictionaryEntry>(IPC_CHANNEL.dictationDictionaryUpdate, id, updates),
      dictionaryDelete: (id) => invoke<void>(IPC_CHANNEL.dictationDictionaryDelete, id),
      dictionaryToggle: (id, enabled) =>
        invoke<DictationDictionaryEntry>(IPC_CHANNEL.dictationDictionaryToggle, id, enabled),
      postProcessingGetSettings: () =>
        invoke<DictationPostProcessingSettings>(IPC_CHANNEL.dictationPostProcessingGetSettings),
      postProcessingSetSettings: (settings) =>
        invoke<void>(IPC_CHANNEL.dictationPostProcessingSetSettings, settings),
    },
    actions: {
      list: () => invoke<ActionList>(IPC_CHANNEL.actionsList),
      // The file revision is sent only when the caller has one, so a database
      // write keeps its one-argument payload.
      create: (input, fileRevision) =>
        fileRevision === undefined
          ? invoke<ActionControl>(IPC_CHANNEL.actionsCreate, input)
          : invoke<ActionControl>(IPC_CHANNEL.actionsCreate, input, fileRevision),
      update: (id, input, fileRevision) =>
        fileRevision === undefined
          ? invoke<ActionControl>(IPC_CHANNEL.actionsUpdate, id, input)
          : invoke<ActionControl>(IPC_CHANNEL.actionsUpdate, id, input, fileRevision),
      delete: (id, fileRevision) =>
        fileRevision === undefined
          ? invoke<void>(IPC_CHANNEL.actionsDelete, id)
          : invoke<void>(IPC_CHANNEL.actionsDelete, id, fileRevision),
      execute: (id, projectId, confirmed) =>
        invoke<ActionExecution>(IPC_CHANNEL.actionsExecute, id, projectId, confirmed),
      status: (id) => invoke<ActionExecution>(IPC_CHANNEL.actionsStatus, id),
      trust: (id, digest) => invoke<void>(IPC_CHANNEL.actionsTrust, id, digest),
      moveToFile: (projectId) => invoke<void>(IPC_CHANNEL.actionsMoveToFile, projectId),
      createFile: (projectId) => invoke<void>(IPC_CHANNEL.actionsCreateFile, projectId),
      onChanged: (callback) => {
        const listener = (...args: unknown[]) => {
          if (isActionsChangedEvent(args[1])) callback(args[1])
        }
        ipc.on(IPC_CHANNEL.actionsChanged, listener)
        return () => ipc.off(IPC_CHANNEL.actionsChanged, listener)
      },
    },
    projects: {
      list: () => invoke<ProjectInfo[]>(IPC_CHANNEL.projectsList),
      // No path argument: the native directory dialog opens in main.
      // Resolves null when the user cancels the dialog.
      add: () => invoke<ProjectInfo | null>(IPC_CHANNEL.projectsAdd),
      wslDistributions: () => invoke<string[]>(IPC_CHANNEL.projectsWslDistributions),
      wslDirectories: (distribution, linuxPath) =>
        invoke<string[]>(IPC_CHANNEL.projectsWslDirectories, distribution, linuxPath),
      addWsl: (distribution, linuxPath) =>
        invoke<ProjectInfo>(IPC_CHANNEL.projectsAddWsl, distribution, linuxPath),
      addSsh: (input) => invoke<ProjectInfo>(IPC_CHANNEL.projectsAddSsh, input),
      remove: (projectId) => invoke<void>(IPC_CHANNEL.projectsRemove, projectId),
    },
    chats: {
      list: (projectId) => invoke<ChatInfo[]>(IPC_CHANNEL.chatsList, projectId),
      // No name argument: the main process derives it from the shell.
      create: (projectId) => invoke<ChatInfo>(IPC_CHANNEL.chatsCreate, projectId),
      // The profile choice is an AgentProfile.id; main owns the name and the
      // agent process (spec Data/API).
      createWithAgent: (projectId, profileId) =>
        invoke<ChatInfo>(IPC_CHANNEL.chatsCreateWithAgent, projectId, profileId),
      remove: (chatId) => invoke<void>(IPC_CHANNEL.chatsRemove, chatId),
      rename: (chatId, name) => invoke<ChatInfo>(IPC_CHANNEL.chatsRename, chatId, name),
      setHidden: (chatId, hidden) => invoke<ChatInfo>(IPC_CHANNEL.chatsSetHidden, chatId, hidden),
      // Context tokens in use per agent chat; empty object when no transcript
      // can be read, so the tile renders no number instead of a guess.
      contextUsage: () => invoke<Record<string, number>>(IPC_CHANNEL.chatsContextUsage),
    },
    state: {
      get: (key) => invoke<string | null>(IPC_CHANNEL.stateGet, key),
      set: (key, value) => invoke<void>(IPC_CHANNEL.stateSet, key, value),
    },
    terminals: {
      create: (chatId, cwd) => invoke<string>(IPC_CHANNEL.terminalsCreate, chatId, cwd),
      write: (chatId, data) => invoke<void>(IPC_CHANNEL.terminalsWrite, chatId, data),
      resize: (chatId, cols, rows) => invoke<void>(IPC_CHANNEL.terminalsResize, chatId, cols, rows),
      // Shell selection (spec project-shell-selection): the label resolves
      // the project's stored choice; list reads the cache, detect runs one
      // explicit detection, addCustom validates the path in main.
      shellName: (projectId) => invoke<string>(IPC_CHANNEL.terminalsShellName, projectId),
      commandState: (tabId) =>
        invoke<TerminalCommandState>(IPC_CHANNEL.terminalsCommandState, tabId),
      shellList: (projectId) =>
        projectId == null
          ? invoke<ShellInfo[]>(IPC_CHANNEL.terminalsShellList)
          : invoke<ShellInfo[]>(IPC_CHANNEL.terminalsShellList, projectId),
      shellDetect: (projectId) =>
        projectId == null
          ? invoke<ShellInfo[]>(IPC_CHANNEL.terminalsShellDetect)
          : invoke<ShellInfo[]>(IPC_CHANNEL.terminalsShellDetect, projectId),
      shellAddCustom: (path, projectId) =>
        projectId == null
          ? invoke<ShellInfo>(IPC_CHANNEL.terminalsShellAddCustom, path)
          : invoke<ShellInfo>(IPC_CHANNEL.terminalsShellAddCustom, path, projectId),
      terminate: (bottomTabId) => invoke<void>(IPC_CHANNEL.terminalsTerminate, bottomTabId),
      pasteImage: (terminalId, png) =>
        invoke<string>(IPC_CHANNEL.terminalsPasteImage, terminalId, png),
      onData: (chatId, callback) =>
        subscribe<string>(
          IPC_CHANNEL.terminalsData,
          chatId,
          callback,
          (p): p is string => typeof p === 'string',
        ),
      onExit: (chatId, callback) =>
        subscribe<number>(
          IPC_CHANNEL.terminalsExit,
          chatId,
          callback,
          (p): p is number => typeof p === 'number',
        ),
    },
    git: {
      getStatus: (projectId) => invoke<GitStatus>(IPC_CHANNEL.gitStatus, projectId),
      fileStatuses: (projectId) => invoke<GitFileStatuses>(IPC_CHANNEL.gitFileStatuses, projectId),
      fileChanges: (projectId, relativePath) =>
        invoke<GitFileChanges>(IPC_CHANNEL.gitFileChanges, projectId, relativePath),
      branches: (projectId) => invoke<GitBranches>(IPC_CHANNEL.gitBranches, projectId),
      sync: (projectId) => invoke<void>(IPC_CHANNEL.gitSync, projectId),
    },
    files: {
      list: (projectId, relativePath) =>
        invoke<FileEntry[]>(IPC_CHANNEL.filesList, projectId, relativePath),
      read: (projectId, relativePath) =>
        invoke<FilePreview>(IPC_CHANNEL.filesRead, projectId, relativePath),
      openHtml: (projectId, relativePath) =>
        invoke<void>(IPC_CHANNEL.filesOpenHtml, projectId, relativePath),
      openExternal: (projectId, relativePath) =>
        invoke<void>(IPC_CHANNEL.filesOpenExternal, projectId, relativePath),
      openRoot: (projectId) => invoke<void>(IPC_CHANNEL.filesOpenRoot, projectId),
      showInFolder: (projectId, relativePath) =>
        invoke<void>(IPC_CHANNEL.filesShowInFolder, projectId, relativePath),
      trash: (projectId, relativePath) =>
        invoke<void>(IPC_CHANNEL.filesTrash, projectId, relativePath),
      openInWindow: (projectId, relativePath, position) =>
        position === undefined
          ? invoke<void>(IPC_CHANNEL.filesOpenInWindow, projectId, relativePath)
          : invoke<void>(IPC_CHANNEL.filesOpenInWindow, projectId, relativePath, position),
      classifyTerminalLine: (projectId, text, oscLabel) =>
        oscLabel === undefined
          ? invoke<ClassifiedLine>(IPC_CHANNEL.filesClassifyTerminalLine, projectId, text)
          : invoke<ClassifiedLine>(
              IPC_CHANNEL.filesClassifyTerminalLine,
              projectId,
              text,
              oscLabel,
            ),
      openHostPath: (projectId, absolutePath) =>
        invoke<void>(IPC_CHANNEL.filesOpenHostPath, projectId, absolutePath),
    },
    resumeSources: {
      list: () => invoke<ResumeSourceLibrary>(IPC_CHANNEL.resumeSourcesList),
      put: (input) => invoke<ResumeSourceLibrary>(IPC_CHANNEL.resumeSourcesPut, input),
      duplicate: (id, revision) =>
        invoke<ResumeSourceLibrary>(IPC_CHANNEL.resumeSourcesDuplicate, id, revision),
      delete: (id, revision) =>
        invoke<ResumeSourceLibrary>(IPC_CHANNEL.resumeSourcesDelete, id, revision),
      restore: (id) => invoke<ResumeSourceLibrary>(IPC_CHANNEL.resumeSourcesRestore, id),
      test: (templateId, projectId, revision, requestId) =>
        invoke<ResumeSourcePreview>(
          IPC_CHANNEL.resumeSourcesTest,
          templateId,
          projectId,
          revision,
          requestId,
        ),
      cancel: (requestId) => invoke<void>(IPC_CHANNEL.resumeSourcesCancel, requestId),
      bind: (projectId, templateId) =>
        invoke<ResumeSourceBinding>(IPC_CHANNEL.resumeSourcesBind, projectId, templateId),
      binding: (projectId) =>
        invoke<ResumeSourceBinding>(IPC_CHANNEL.resumeSourcesBinding, projectId),
      usage: (templateId) => invoke<ResumeSourceUsage>(IPC_CHANNEL.resumeSourcesUsage, templateId),
      discover: (projectId, requestId) =>
        invoke<ResumeSourceDiscovery>(IPC_CHANNEL.resumeSourcesDiscover, projectId, requestId),
      availability: (projectId, requestId) =>
        invoke<ResumeSourceAvailability>(
          IPC_CHANNEL.resumeSourcesAvailability,
          projectId,
          requestId,
        ),
      prepare: (projectId, token, requestId) =>
        invoke<string>(IPC_CHANNEL.resumeSourcesPrepare, projectId, token, requestId),
      importLegacy: () => invoke<string | null>(IPC_CHANNEL.resumeSourcesImportLegacy),
      skillPreview: (projectId) =>
        invoke<WorkRecordSkillPreview>(IPC_CHANNEL.resumeSourcesSkillPreview, projectId),
      writeSkill: (projectId, token) =>
        invoke<void>(IPC_CHANNEL.resumeSourcesWriteSkill, projectId, token),
      onChanged: (callback) => {
        const listener = (_event: unknown, payload: unknown) => {
          if (isResumeSourcesChanged(payload)) callback(payload)
        }
        ipc.on(IPC_CHANNEL.resumeSourcesChanged, listener)
        return () => ipc.off(IPC_CHANNEL.resumeSourcesChanged, listener)
      },
    },
    kanban: {
      adaptersList: () => invoke<KanbanAdapterInfo[]>(IPC_CHANNEL.kanbanAdaptersList),
      getConfig: (projectId) => invoke<KanbanProjectConfig>(IPC_CHANNEL.kanbanGetConfig, projectId),
      setConfig: (projectId, config) =>
        invoke<void>(IPC_CHANNEL.kanbanSetConfig, projectId, config),
      test: (projectId, values) => invoke<void>(IPC_CHANNEL.kanbanTest, projectId, values),
      listBoard: (projectId) => invoke<KanbanBoard>(IPC_CHANNEL.kanbanListBoard, projectId),
      // The `local-file` revision is sent only when the caller has one, so a
      // process-adapter write keeps its original arity.
      createItem: (projectId, input, revision) =>
        revision === undefined
          ? invoke<KanbanItemWriteResult>(IPC_CHANNEL.kanbanCreateItem, projectId, input)
          : invoke<KanbanItemWriteResult>(IPC_CHANNEL.kanbanCreateItem, projectId, input, revision),
      updateItem: (projectId, ref, patch, revision) =>
        revision === undefined
          ? invoke<KanbanItemWriteResult>(IPC_CHANNEL.kanbanUpdateItem, projectId, ref, patch)
          : invoke<KanbanItemWriteResult>(
              IPC_CHANNEL.kanbanUpdateItem,
              projectId,
              ref,
              patch,
              revision,
            ),
      getItem: (projectId, ref) => invoke<WorkItem>(IPC_CHANNEL.kanbanGetItem, projectId, ref),
      getComments: (projectId, ref) =>
        invoke<KanbanComment[]>(IPC_CHANNEL.kanbanGetComments, projectId, ref),
      bindLocalFile: (projectId) => invoke<void>(IPC_CHANNEL.kanbanBindLocalFile, projectId),
      skillPreview: (projectId) =>
        invoke<KanbanSkillPreview>(IPC_CHANNEL.kanbanSkillPreview, projectId),
      writeSkill: (projectId, token) =>
        invoke<void>(IPC_CHANNEL.kanbanWriteSkill, projectId, token),
      launchTask: (input) => invoke<KanbanLaunchResult>(IPC_CHANNEL.kanbanLaunchTask, input),
    },
    taskProgress: {
      adaptersList: () => invoke<TaskProgressAdapterList>(IPC_CHANNEL.taskProgressAdaptersList),
      getBinding: (projectId) =>
        invoke<TaskProgressBinding>(IPC_CHANNEL.taskProgressGetBinding, projectId),
      saveBinding: (projectId, adapterId, config) =>
        invoke<void>(IPC_CHANNEL.taskProgressSaveBinding, projectId, adapterId, config),
      test: (projectId, adapterId, config) =>
        invoke<TaskProgressTestResult>(IPC_CHANNEL.taskProgressTest, projectId, adapterId, config),
      observe: (projectIds) => invoke<void>(IPC_CHANNEL.taskProgressObserve, projectIds),
      get: (projectId) =>
        invoke<TaskProgressSnapshot | null>(IPC_CHANNEL.taskProgressGet, projectId),
      refresh: (projectId) => invoke<boolean>(IPC_CHANNEL.taskProgressRefresh, projectId),
      onChanged: (callback) => {
        const listener = (...args: unknown[]) => {
          if (isTaskProgressChangedEvent(args[1])) callback(args[1])
        }
        ipc.on(IPC_CHANNEL.taskProgressChanged, listener)
        return () => ipc.off(IPC_CHANNEL.taskProgressChanged, listener)
      },
    },
    agentProfiles: {
      get: (projectId) => invoke<AgentProfilesDocument>(IPC_CHANNEL.agentProfilesGet, projectId),
      libraryGet: () => invoke<AgentProfilesLibrary>(IPC_CHANNEL.agentProfilesLibraryGet),
      templatesGet: () => invoke<AgentProfileTemplate[]>(IPC_CHANNEL.agentProfilesTemplatesGet),
      put: (input) => invoke<AgentProfilesLibrary>(IPC_CHANNEL.agentProfilesPut, input),
      delete: (profileId) =>
        invoke<AgentProfilesLibrary>(IPC_CHANNEL.agentProfilesDelete, profileId),
      assertRemovable: (profileId, removal) =>
        invoke<void>(IPC_CHANNEL.agentProfilesAssertRemovable, profileId, removal),
      selectionGet: (projectId) =>
        invoke<AgentProjectSelection>(IPC_CHANNEL.agentProfilesSelectionGet, projectId),
      selectionSet: (projectId, input) =>
        invoke<AgentProjectSelection>(IPC_CHANNEL.agentProfilesSelectionSet, projectId, input),
      testHeadless: (profileId, requestId) =>
        invoke<AgentHeadlessTestResult>(
          IPC_CHANNEL.agentProfilesTestHeadless,
          profileId,
          requestId,
        ),
    },
    ai: {
      selectionGet: () => invoke<AiSelection>(IPC_CHANNEL.aiSelectionGet),
      selectionSet: (input) => invoke<AiSelection>(IPC_CHANNEL.aiSelectionSet, input),
      projectSelectionGet: (projectId) =>
        invoke<AiSelection>(IPC_CHANNEL.aiProjectSelectionGet, projectId),
      projectSelectionSet: (projectId, input) =>
        invoke<AiSelection>(IPC_CHANNEL.aiProjectSelectionSet, projectId, input),
      consumersList: (projectId) =>
        invoke<AiConsumerState[]>(IPC_CHANNEL.aiConsumersList, projectId),
      run: (consumerId, projectId, prompt, requestId) =>
        invoke<AiRunResult>(IPC_CHANNEL.aiRun, consumerId, projectId, prompt, requestId),
      cancel: (requestId) => invoke<void>(IPC_CHANNEL.aiCancel, requestId),
    },
    dialogs: {
      pickDirectory: (defaultPath) =>
        invoke<string | null>(IPC_CHANNEL.dialogsPickDirectory, defaultPath),
    },
  }
}
