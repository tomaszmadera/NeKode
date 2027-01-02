import type { ModalTerminalSession } from '@shared/contracts/actions-contract'
import { formatErrorMessage } from '@shared/ipc-error'
import type React from 'react'
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { ActionBar } from './components/actions/ActionBar'
import { ActionSettings } from './components/actions/ActionSettings'
import { HandoffPicker } from './components/actions/HandoffPicker'
import {
  DEFAULT_MARKDOWN_VIEW,
  isMarkdownPath,
  markdownViewKey,
  shownFileView,
} from './components/files/markdown-path'
import { ProjectFilesPanel } from './components/files/ProjectFilesPanel'
import { KanbanNotice, useKanbanNotice } from './components/kanban/KanbanNotice'
import { KanbanSessions } from './components/kanban/KanbanSessions'
import { TaskIconTheme } from './components/kanban/TaskIcon'
import { TaskResumeModal } from './components/kanban/TaskResumeModal'
import { TaskStartModal } from './components/kanban/TaskStartModal'
import { AddProject } from './components/layout/AddProject'
import { AppBrand } from './components/layout/AppBrand'
import { ConfirmDialog } from './components/layout/ConfirmDialog'
import { LeftNavigation } from './components/layout/LeftNavigation'
import { LeftPanelTrack } from './components/layout/LeftPanelTrack'
import { NoticeBanner } from './components/layout/NoticeBanner'
import { PanelFooter } from './components/layout/PanelFooter'
import { RightPanel } from './components/layout/RightPanel'
import { StatusBar } from './components/layout/StatusBar'
import { NotificationCenter } from './components/notifications/NotificationCenter'
import { NotificationToasts } from './components/notifications/NotificationToasts'
import { useNotificationActions } from './components/notifications/useNotificationActions'
import { useNotifications } from './components/notifications/useNotifications'
import {
  PluginLeftNavigation,
  PluginRightPanel,
  pluginTabState,
} from './components/plugins/PluginSlots'
import { PluginTitleBar } from './components/plugins/PluginTitleBar'
import { usePlugins } from './components/plugins/usePlugins'
import { AppSettings } from './components/settings/AppSettings'
import { CenterTabs, homeTabStateFor } from './components/tabs/CenterTabs'
import {
  activateTab,
  closeFileTab,
  closePluginTab,
  emptyTabsSession,
  leavePluginTab,
  openFileTab,
  openPluginTab,
  retainPluginTabs,
  type TabId,
} from './components/tabs/tabs-session'
import { ProjectTaskProgressButton } from './components/task-progress/ProjectTaskProgressButton'
import { ActionTerminalDialog } from './components/terminal/ActionTerminalDialog'
import { BottomPanel } from './components/terminal/BottomPanel'
import { allBottomTabs, runningActionTabs } from './components/terminal/bottom-tabs'
import { UsageToolbar } from './components/usage/UsageToolbar'
import { ChatWorkspace } from './components/workspace/ChatWorkspace'
import { useBottomTerminals } from './hooks/app/useBottomTerminals'
import { useChatChords } from './hooks/app/useChatChords'
import { useChatClose } from './hooks/app/useChatClose'
import { useChatHidden, useChatRename } from './hooks/app/useChatRename'
import { useChatSelection } from './hooks/app/useChatSelection'
import { useChatTerminals } from './hooks/app/useChatTerminals'
import { useKanbanHome } from './hooks/app/useKanbanHome'
import { useLayoutRegions } from './hooks/app/useLayoutRegions'
import { useProjectFiles } from './hooks/app/useProjectFiles'
import { useProjectLifecycle } from './hooks/app/useProjectLifecycle'
import {
  useActionsList,
  useProjectColors,
  useProjectFavorites,
  useProjectMainBranches,
  useTaskProgressObservation,
  useUsageQuota,
} from './hooks/app/useProjectMetadata'
import { useAppSettingsDialog, useProjectSettingsDialog } from './hooks/app/useSettingsDialogs'
import { useSpokenTask } from './hooks/app/useSpokenTask'
import { useTaskLaunches } from './hooks/app/useTaskLaunches'
import { useWorkspaceHydration } from './hooks/app/useWorkspaceHydration'
import { type SetNotice, useWorkspaceRuntime } from './hooks/app/useWorkspaceRuntime'
import { useDesktopDictation } from './hooks/useDesktopDictation'
import { useDictation } from './hooks/useDictation'
import { parseActionBarLayout } from './lib/action-bar-layout'
import { errorMessage } from './lib/app-error-message'
import { installDictationHotkey } from './lib/dictation/hotkey'
import { getProjectColor } from './lib/project-avatar'
import { sessionTaskProgress } from './lib/task-progress'
import { defaultTerminalFontSize } from './lib/terminal-font'
import { TEST_ID } from './lib/test-ids'
import { THEMES } from './lib/theme'
import { AppStoresProvider } from './stores/AppStoresProvider'
import { useChatStore, useChatStoreApi } from './stores/useChatStore'
import { useProjectStore } from './stores/useProjectStore'
import { useSettingsStore, useSettingsStoreApi } from './stores/useSettingsStore'
import { useTabsStore } from './stores/useTabsStore'

// Re-exported so existing imports keep working; the definitions live in
// lib/test-ids.ts to break the App ↔ component import cycle.
export { TEST_ID, testIdFor } from './lib/test-ids'

export function App({ app = window.app }: { app?: typeof window.app }): React.JSX.Element {
  // The shell notice belongs to the App mount; stores report into it too.
  const [notice, setNotice] = useState<string | null>(null)
  return (
    <AppStoresProvider app={app} reportError={setNotice}>
      <TaskIconTheme>
        <AppContent app={app} notice={notice} setNotice={setNotice} />
      </TaskIconTheme>
    </AppStoresProvider>
  )
}

function AppContent({
  app,
  notice,
  setNotice,
}: {
  app: typeof window.app
  notice: string | null
  setNotice: SetNotice
}): React.JSX.Element {
  const desktopDictation = useDesktopDictation(app)
  const dictation = useDictation({ api: app.dictation })
  const { notice: shellMessage, notify, clear: clearShellMessage } = useKanbanNotice()
  const closeShellMessage = useCallback(() => clearShellMessage(), [clearShellMessage])
  const dictationControl = { ...dictation, refuse: notify }
  // One F8 listener routes to the registered dictation surfaces (spec dictation-hotkey).
  useEffect(() => installDictationHotkey(), [])
  const usage = useUsageQuota(app)
  const plugins = usePlugins(app.plugins)
  const notifications = useNotificationActions(
    app.notifications,
    useNotifications(app.notifications),
  )
  const appSettings = useAppSettingsDialog()
  const [modalTerminal, setModalTerminal] = useState<
    (ModalTerminalSession & { projectId: string | null }) | null
  >(null)
  const settingsStore = useSettingsStoreApi()
  const settings = useSettingsStore(
    useShallow((state) => ({
      theme: state.theme,
      setTheme: state.setTheme,
      quickThemeSwitch: state.quickThemeSwitch,
      mascotVisible: state.mascotVisible,
      mascotError: state.mascotError,
      toggleMascot: state.toggleMascot,
      attentionSettings: state.attentionSettings,
      terminalFontSize: state.terminalFontSize ?? defaultTerminalFontSize(state.theme),
      terminalFontFamilies: state.terminalFontFamilies,
      terminalCtrlVPaste: state.terminalCtrlVPaste,
      terminalCopyAllNormalBuffer: state.terminalCopyAllNormalBuffer,
      terminalActionsVisible: state.terminalActionsVisible,
      terminalKeypadVisible: state.terminalKeypadVisible,
      autoSendHandoff: state.autoSendHandoff,
      setAutoSendHandoff: state.setAutoSendHandoff,
      handoffInstruction: state.handoffInstruction,
      continueInstruction: state.continueInstruction,
      startInstruction: state.startInstruction,
      resumeInstruction: state.resumeInstruction,
      actionBarLayout: state.actionBarLayout,
    })),
  )
  const actionBarLayout = useMemo(
    () => parseActionBarLayout(settings.actionBarLayout),
    [settings.actionBarLayout],
  )

  useEffect(() => {
    document.documentElement.dataset.theme = settings.theme
  }, [settings.theme])

  // Domain state is read per field: chat activity ticks and task snapshots
  // of other projects must not re-render the whole shell.
  const {
    projects,
    selectedProjectId,
    projectColors,
    kanbanProjectIds,
    localFileProjectIds,
    subtaskProjectIds,
    settledKanbanProjects,
    kanbanBindingsError,
  } = useProjectStore(
    useShallow((state) => ({
      projects: state.projects,
      selectedProjectId: state.selectedProjectId,
      projectColors: state.projectColors,
      kanbanProjectIds: state.kanbanProjectIds,
      localFileProjectIds: state.localFileProjectIds,
      subtaskProjectIds: state.subtaskProjectIds,
      settledKanbanProjects: state.settledKanbanProjects,
      kanbanBindingsError: state.kanbanBindingsError,
    })),
  )
  const chatStoreApi = useChatStoreApi()
  const chat = useChatStore(
    useShallow((state) => ({
      chatsByProject: state.chatsByProject,
      loadedChatProjectIds: state.loadedChatProjectIds,
      selectedChatId: state.selectedChatId,
      selectionNonce: state.selectionNonce,
      liveChatIds: state.liveChatIds,
      chatAttention: state.chatAttention,
      setChatAttention: state.setChatAttention,
      setChatActivity: state.setChatActivity,
      setFailedChatIds: state.setFailedChatIds,
      setChatTerminalTitle: state.setChatTerminalTitle,
      setChatReportedCwd: state.setChatReportedCwd,
    })),
  )
  const {
    tabsByProject,
    markdownViewByKey,
    fileTextByKey,
    wrapFileLines,
    updateTabsSession,
    setMarkdownView,
    setFileText,
    toggleWrapFileLines,
  } = useTabsStore(
    useShallow((state) => ({
      tabsByProject: state.tabsByProject,
      markdownViewByKey: state.markdownViewByKey,
      fileTextByKey: state.fileTextByKey,
      wrapFileLines: state.wrapFileLines,
      updateTabsSession: state.updateTabsSession,
      setMarkdownView: state.setMarkdownView,
      setFileText: state.setFileText,
      toggleWrapFileLines: state.toggleWrapFileLines,
    })),
  )

  const runtime = useWorkspaceRuntime(app, setNotice)
  const handleRenameChat = useChatRename(app, runtime.applyChatsUpdate)
  const handleSetChatHidden = useChatHidden(runtime)
  const { actions, actionFiles, refreshActions } = useActionsList(app, setNotice)
  const reloadActions = useCallback((): void => {
    void refreshActions().catch((error: unknown) => {
      setNotice(errorMessage(error, 'Failed to load actions.'))
    })
  }, [refreshActions, setNotice])
  const kanban = useKanbanHome(runtime)
  const taskProgress = useTaskProgressObservation(app, setNotice)
  useEffect(() => settingsStore.getState().hydrate(), [settingsStore])
  const handleProjectColorChange = useProjectColors(app)
  useProjectMainBranches()
  const favorites = useProjectFavorites(app, setNotice)
  const projectSettings = useProjectSettingsDialog(setNotice, kanban.refreshKanbanBindings)
  const terminals = useChatTerminals(runtime)
  const selection = useChatSelection(runtime, terminals.setTerminalCwds)
  const launches = useTaskLaunches(runtime, {
    adoptLaunchedChat: selection.adoptLaunchedChat,
    selectChat: selection.handleSelectChat,
    fillDraftPrompt: terminals.fillDraftPrompt,
    openAgentsSettings: projectSettings.openAgentsSettings,
    openProjectSettings: projectSettings.openProjectSettings,
  })
  const closing = useChatClose(runtime, {
    dropHeldLaunch: launches.dropHeldLaunch,
    setTerminalCwds: terminals.setTerminalCwds,
  })
  const layout = useLayoutRegions(app, setNotice, settings.theme)
  const leftPanelId = useId()
  const leftPanelRef = useRef<HTMLDivElement>(null)
  const drawerToggleRef = useRef<HTMLButtonElement>(null)
  const drawerWasOpen = useRef(false)
  const drawerOpen = layout.leftDrawer && layout.leftOpen
  useLayoutEffect(() => {
    if (drawerOpen) {
      leftPanelRef.current
        ?.querySelector<HTMLElement>(
          `:is(.nk-sidebar-view[aria-pressed="true"], [data-testid="${TEST_ID.filesBackButton}"]):not([inert] *)`,
        )
        ?.focus()
    } else if (drawerWasOpen.current && layout.leftDrawer) {
      drawerToggleRef.current?.focus()
    }
    drawerWasOpen.current = drawerOpen
  }, [drawerOpen, layout.leftDrawer])

  useEffect(() => {
    if (!drawerOpen) return
    const closeOnEscapeWithoutFocus = (event: KeyboardEvent): void => {
      if (
        event.key === 'Escape' &&
        !event.defaultPrevented &&
        document.activeElement === document.body &&
        document.querySelector('[aria-modal="true"]') === null
      ) {
        event.preventDefault()
        layout.setLeftOpen(false)
      }
    }
    window.addEventListener('keydown', closeOnEscapeWithoutFocus)
    return () => window.removeEventListener('keydown', closeOnEscapeWithoutFocus)
  }, [drawerOpen, layout.setLeftOpen])

  function closeDrawer(restoreFocus: boolean): void {
    if (!drawerOpen) return
    drawerWasOpen.current = restoreFocus
    layout.setLeftOpen(false)
  }

  function handleDrawerKeyDown(event: React.KeyboardEvent<HTMLElement>): void {
    if (!drawerOpen || event.defaultPrevented || !(event.target instanceof HTMLElement)) return
    const panel = leftPanelRef.current
    if (!panel?.contains(event.target)) return
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      closeDrawer(true)
      return
    }
    if (event.key !== 'Tab') return
    const stops = Array.from(
      panel.querySelectorAll<HTMLElement>('button, [tabindex], a[href]'),
    ).filter(
      (control) =>
        control.tabIndex >= 0 &&
        !control.matches(':disabled') &&
        control.closest('[inert], [hidden]') === null,
    )
    const first = stops[0]
    const last = stops.at(-1)
    if (event.target === (event.shiftKey ? first : last)) {
      event.preventDefault()
      ;(event.shiftKey ? last : first)?.focus()
    }
  }
  const bottom = useBottomTerminals(runtime)
  const hydrated = useWorkspaceHydration(runtime, {
    restoreRegionSizes: layout.restoreRegionSizes,
    restoreBottomOpen: bottom.restoreBottomOpen,
    restoreWorkspaceLayout: layout.restoreWorkspaceLayout,
  })
  // Project overrides of plugins follow the selected project (plugin-system
  // rule 23). Main starts with the stored project; the first report waits
  // for hydration, so a restored project is never preceded by null.
  const pluginsApi = app.plugins
  useEffect(() => {
    if (!hydrated) {
      return
    }
    pluginsApi.setActiveProject(selectedProjectId).catch((reason: unknown) => {
      setNotice(formatErrorMessage(reason, 'Cannot apply the project plugin settings.'))
    })
  }, [hydrated, pluginsApi, selectedProjectId, setNotice])
  const files = useProjectFiles(runtime)
  // A manual file-tree refresh also rereads the status bar Git status at once
  // instead of waiting for its next poll.
  const [statusGitRefresh, setStatusGitRefresh] = useState(0)
  // The tree's Refresh also reads the open file of the same project again
  // (project-files-view spec Behaviour 29).
  const [fileRefreshToken, setFileRefreshToken] = useState(0)
  const { handleRefreshProjectFiles } = files
  const treeShowsTabProject = files.filesProject?.id === selectedProjectId
  const handleRefreshFilesAndGitStatus = useCallback((): void => {
    handleRefreshProjectFiles()
    setStatusGitRefresh((value) => value + 1)
    if (treeShowsTabProject) setFileRefreshToken((value) => value + 1)
  }, [handleRefreshProjectFiles, treeShowsTabProject])
  // Three-panel tree follows the selected session's project, else the selected
  // project. Two-panel keeps the chevron's project until the user leaves it.
  useEffect(() => {
    if (layout.mode !== 'three') {
      return
    }
    if (selectedProjectId === null) {
      if (files.filesProject !== null) {
        files.handleCloseProjectFiles()
      }
      return
    }
    if (!projects.some((project) => project.id === selectedProjectId)) {
      return
    }
    if (files.filesProject?.id !== selectedProjectId) {
      files.handleOpenProjectFiles(selectedProjectId)
    }
  }, [
    layout.mode,
    projects,
    selectedProjectId,
    files.filesProject,
    files.handleCloseProjectFiles,
    files.handleOpenProjectFiles,
  ])
  const openProjectFilesFromLeft = useCallback(
    (projectId: string): void => {
      layout.setLeftOpen(true)
      selection.handleSwitchToProject(projectId)
      files.handleOpenProjectFiles(projectId)
    },
    [files.handleOpenProjectFiles, layout.setLeftOpen, selection.handleSwitchToProject],
  )
  const lifecycle = useProjectLifecycle(runtime, {
    refreshActions,
    dropProjectLaunches: launches.dropProjectLaunches,
    setTerminalCwds: terminals.setTerminalCwds,
    dropFilesProject: files.dropFilesProject,
    bottomTabIdsOf: bottom.bottomTabIdsOf,
    dropProjectBottomTabs: bottom.dropProjectBottomTabs,
  })
  useChatChords(runtime, {
    handleSwitchChat: selection.handleSwitchChat,
    handleCreateChat: selection.handleCreateChat,
  })

  // The tab strip and the main surface belong to the selected project.
  // Entering Project Files of another project switches to that project
  // (openProjectFilesFromLeft), so the tree and the center show the same one.
  const tabProjectId = selectedProjectId
  const handleSelectTab = useCallback(
    (tab: TabId): void => {
      if (tabProjectId !== null) {
        updateTabsSession(tabProjectId, (session) => activateTab(session, tab))
      }
    },
    [tabProjectId, updateTabsSession],
  )
  // The path of an invalid task record opens its file in Code from line 1, also
  // when the file is open and scrolled (task-progress-adapters spec Behaviour 33).
  const [codeAtTopKey, setCodeAtTopKey] = useState<string | null>(null)
  const handleCodeTopShown = useCallback(() => setCodeAtTopKey(null), [])
  const openRecordFile = (projectId: string, relativePath: string): void => {
    const key = markdownViewKey(projectId, relativePath)
    setMarkdownView(key, 'code')
    setCodeAtTopKey(key)
    updateTabsSession(projectId, (session) => openFileTab(session, relativePath))
  }
  const handleCloseFileTab = useCallback(
    (relativePath: string): void => {
      if (tabProjectId !== null) {
        const closedKey = markdownViewKey(tabProjectId, relativePath)
        setCodeAtTopKey((key) => (key === closedKey ? null : key))
        updateTabsSession(tabProjectId, (session) => closeFileTab(session, relativePath))
      }
    },
    [tabProjectId, updateTabsSession],
  )
  const handleOpenPluginTab = useCallback(
    (pluginId: string): void => {
      if (tabProjectId !== null) {
        updateTabsSession(tabProjectId, (session) => openPluginTab(session, pluginId))
      }
    },
    [tabProjectId, updateTabsSession],
  )
  const handleClosePluginTab = useCallback(
    (pluginId: string): void => {
      if (tabProjectId !== null) {
        updateTabsSession(tabProjectId, (session) => closePluginTab(session, pluginId))
      }
    },
    [tabProjectId, updateTabsSession],
  )
  // Plugin tabs close per project (plugin-system spec rule 21): only where
  // the plugin cannot run, when it is removed, or when it leaves the `tab`
  // slot. A project `Off` keeps the tabs but hides them (rule 23), so an
  // active hidden plugin tab falls back instead of leaving the center blank.
  // Decided from each plugin's per-project overrides, not from `shown`, which
  // follows main's active project and lags a project switch.
  const pluginList = plugins.plugins
  useEffect(() => {
    for (const [projectId, session] of Object.entries(tabsByProject)) {
      const kept = pluginList
        .filter((plugin) => pluginTabState(plugin, projectId) !== 'closed')
        .map((plugin) => plugin.id)
      if (retainPluginTabs(session, kept) !== session) {
        updateTabsSession(projectId, (current) => retainPluginTabs(current, kept))
      }
    }
    const active = tabProjectId === null ? null : tabsByProject[tabProjectId]?.active
    if (tabProjectId !== null && active?.kind === 'plugin') {
      const plugin = pluginList.find((item) => item.id === active.pluginId)
      if (plugin !== undefined && pluginTabState(plugin, tabProjectId) === 'hidden') {
        updateTabsSession(tabProjectId, (current) => leavePluginTab(current, active.pluginId))
      }
    }
  }, [pluginList, tabProjectId, tabsByProject, updateTabsSession])
  const { openProjectSettings } = projectSettings
  // Board not-configured state: Configure opens Project Settings on its Kanban
  // tab (mirrors the Resume picker's Configure affordance, spec Behaviour 14).
  const handleOpenKanbanSettings = useCallback((): void => {
    if (tabProjectId !== null) {
      setNotice(null)
      openProjectSettings(tabProjectId, 'kanban')
    }
  }, [openProjectSettings, setNotice, tabProjectId])
  // The board's not-configured handoff notice opens Project Settings on the
  // tab that owns the per-project handoff directory.
  const handleConfigureProjectHandoffs = useCallback(
    (projectId: string): void => {
      setNotice(null)
      openProjectSettings(projectId, 'kanban')
    },
    [openProjectSettings, setNotice],
  )
  const [handoffPickerOpen, setHandoffPickerOpen] = useState(false)
  const resumeSnapshot = useChatStore((state) =>
    launches.taskResume === null ? undefined : state.taskSnapshots[launches.taskResume.projectId],
  )
  const tabSnapshot = useChatStore((state) =>
    tabProjectId === null ? undefined : state.taskSnapshots[tabProjectId],
  )

  const selectedProject = projects.find((project) => project.id === selectedProjectId) ?? null
  const tabProject = selectedProject
  const tabsSession =
    tabProjectId === null ? emptyTabsSession() : (tabsByProject[tabProjectId] ?? emptyTabsSession())
  const activeTab = tabsSession.active
  const projectProgressObservation =
    tabProjectId === null ? undefined : taskProgress.observations[tabProjectId]
  // Controls of the active file tab (project-files-view spec Behaviours 26 and
  // 30): the view switch when the file has more than Code, and Wrap for code.
  const activeFile =
    tabProject !== null && activeTab.kind === 'file'
      ? { path: activeTab.path, key: markdownViewKey(tabProject.id, activeTab.path) }
      : null
  const activeFileText = activeFile === null ? undefined : fileTextByKey[activeFile.key]
  const activeFileChanges = activeFileText?.changes ?? null
  const activeFileIsMarkdown = activeFile !== null && isMarkdownPath(activeFile.path)
  const activeFileView =
    activeFile === null
      ? 'code'
      : shownFileView(
          markdownViewByKey[activeFile.key] ?? DEFAULT_MARKDOWN_VIEW,
          activeFile.path,
          activeFileChanges !== null,
        )
  // Home tab contents (project-home spec Behaviour 2, Edge cases): see
  // homeTabStateFor.
  const homeTabState = homeTabStateFor({
    project: tabProject,
    active: activeTab,
    bound: tabProject !== null && kanbanProjectIds.has(tabProject.id),
    bindingsError: kanbanBindingsError,
    settled: tabProject !== null && settledKanbanProjects.has(tabProject.id),
  })
  // The terminal-chat tab shows the active chat's name when the active project
  // has a chat selected.
  const activeChat =
    selectedProject !== null
      ? (chat.chatsByProject[selectedProject.id]?.find((item) => item.id === chat.selectedChatId) ??
        null)
      : null
  const terminalTabName =
    activeChat !== null && activeChat.projectId === tabProjectId
      ? activeChat.customName?.trim() || activeChat.name
      : null
  // Only the active chat's task progress reaches the action row.
  const activeTaskSnapshot = useChatStore((state) =>
    activeChat === null ? undefined : state.taskSnapshots[activeChat.projectId],
  )
  const activeTask = useMemo(
    () => (activeChat === null ? undefined : sessionTaskProgress(activeChat, activeTaskSnapshot)),
    [activeChat, activeTaskSnapshot],
  )
  // The toolbar microphone belongs to the shell, so its task outlives the board.
  const [closePopovers, setClosePopovers] = useState(0)
  const kanbanControls =
    tabProjectId !== null && homeTabState === 'list'
      ? (kanban.kanbanToolbarByProject[tabProjectId] ?? null)
      : null
  const { control: spokenTask, spoken } = useSpokenTask({
    app,
    dictation: dictationControl,
    desktopDictation: desktopDictation.control,
    projects,
    boundProjectIds: kanbanProjectIds,
    shownProjectId: homeTabState === 'list' ? tabProjectId : null,
    todo: kanbanControls?.todoState,
    versions: kanban.kanbanVersions,
    settingsOpen: appSettings.open || projectSettings.open,
    notify,
    showNotification: notifications.show,
    reportError: setNotice,
    reloadBoard: (projectId) => kanban.invalidateKanban(projectId, false),
    openBoard: (projectId) => {
      if (appSettings.open) appSettings.closeAppSettings()
      if (projectSettings.open) projectSettings.closeProjectSettings()
      launches.setTaskStart(null)
      launches.setTaskResume(null)
      closing.cancelCloseChat()
      setHandoffPickerOpen(false)
      setClosePopovers((current) => current + 1)
      selection.handleOpenProjectKanban(projectId)
    },
  })
  const { taskStart, taskResume } = launches
  const actionSettingsProject =
    projects.find((project) => project.id === projectSettings.projectId) ?? null

  // Floating shell theme (NeKode Midnight): the title bar strip stays (without
  // its hairline), the left panel floats detached with rounded corners and
  // the center content below the tab strip sits in a rounded frame with the
  // tabs attached to its top. Attached themes keep the window-edge shell.
  const floatingTheme = THEMES[settings.theme].layout === 'floating'
  const midnight = settings.theme === 'nekode-midnight'
  const emptyMidnightWorkspace = midnight && tabProject === null
  const treeInLeft = layout.mode === 'two' && files.filesProject !== null
  const treeInRight = layout.mode === 'three' && layout.rightOpen && files.filesProject !== null
  const panelFooter = (
    <>
      <PluginLeftNavigation plugins={plugins.plugins} api={app.plugins} />
      <PanelFooter
        midnight={settings.theme === 'nekode-midnight'}
        onOpenAppSettings={appSettings.openAppSettings}
        mascotVisible={settings.mascotVisible}
        mascotError={settings.mascotError}
        onToggleMascot={settings.toggleMascot}
      />
    </>
  )
  const projectFilesPanel = (showBack: boolean): React.JSX.Element | null => {
    const project = files.filesProject
    if (project === null) {
      return null
    }
    return (
      <ProjectFilesPanel
        project={project}
        projectColor={projectColors?.[project.id]}
        homeDir={app.homeDir}
        platform={app.platform}
        session={files.filesSession}
        showBack={showBack}
        onBack={showBack ? files.handleCloseProjectFiles : undefined}
        onRefresh={handleRefreshFilesAndGitStatus}
        lastRow={files.lastTreeRow}
        onRowFocus={files.handleFilesRowFocus}
        onToggleDirectory={files.handleFilesToggleDirectory}
        onSelectFile={files.handleFilesSelectFile}
        onShowInFolder={files.handleFilesShowInFolder}
        onOpenInWindow={files.handleFilesOpenInWindow}
        onCopyPath={files.handleFilesCopyPath}
        onCopyRelativePath={files.handleFilesCopyRelativePath}
        onTrash={files.handleFilesTrash}
        notice={showBack && !layout.leftOpen ? null : notice}
      >
        {showBack ? panelFooter : null}
      </ProjectFilesPanel>
    )
  }

  return (
    <div
      className="nk-app-shell flex h-screen w-screen flex-col overflow-hidden bg-app text-ink antialiased"
      data-testid={TEST_ID.appShell}
    >
      {/* Window title bar (user decision 2026-10-01): one continuous
          full-width drag strip; the brand on the left, Windows caption
          buttons overlay the top-right corner. Tab strip and panel headers
          sit one level below. Every theme keeps the strip (user decision
          2026-10-04: the app name stays top-left beside the caption
          buttons); the floating theme only drops the hairline under it. */}
      <div
        className="nk-title-bar drag-region flex h-10 shrink-0 items-center bg-app px-4"
        data-testid={TEST_ID.titleBar}
      >
        {layout.leftDrawer ? (
          <button
            ref={drawerToggleRef}
            type="button"
            className="nk-left-drawer-toggle no-drag"
            data-testid={TEST_ID.leftDrawerToggle}
            aria-expanded={drawerOpen}
            aria-controls={leftPanelId}
            onClick={() => layout.toggleLeft()}
            onKeyDown={(event) => {
              if (event.key !== 'Escape' || !drawerOpen) return
              event.preventDefault()
              closeDrawer(true)
            }}
          >
            <svg
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              aria-hidden="true"
            >
              <path d="M4 6h16M4 12h16M4 18h16" />
            </svg>
            Projects
          </button>
        ) : null}
        <AppBrand />
        <div className="contents" inert={drawerOpen}>
          {usage.usageEnabled ? (
            <UsageToolbar
              api={app.usage}
              version={usage.usageVersion}
              onConfigure={appSettings.openUsageSettings}
            />
          ) : null}
          <PluginTitleBar
            plugins={plugins.plugins}
            api={app.plugins}
            notify={app.notifications.show}
            dictation={dictationControl}
            desktopDictation={desktopDictation.control}
            closeSignal={closePopovers}
          />
        </div>
      </div>
      {!layout.leftOpen && !treeInRight ? <NoticeBanner notice={notice} /> : null}
      {/* The hairline under the title bar is owned by the content row
          (border-t, design doc 26.2 convention), not by the strip itself;
          the floating theme drops only the hairline. */}
      <div
        data-left-drawer={layout.leftDrawer || undefined}
        className={
          floatingTheme
            ? 'nk-workspace-row flex min-h-0 flex-1'
            : 'flex min-h-0 flex-1 border-t border-edge'
        }
      >
        {/* biome-ignore lint/a11y/noStaticElementInteractions: the drawer handles Escape and wraps focus between its controls */}
        <div
          ref={leftPanelRef}
          className={layout.leftOpen ? 'contents' : 'hidden'}
          inert={!layout.leftOpen}
          onKeyDown={handleDrawerKeyDown}
          onKeyDownCapture={(event) => {
            // In the drawer, Escape dismisses it from Files too. Keep the
            // file tree's own menu dismissal first.
            if (
              treeInLeft &&
              event.key === 'Escape' &&
              !document.querySelector('[data-testid="file-tree-context-menu"]')
            ) {
              handleDrawerKeyDown(event)
            }
          }}
        >
          <LeftPanelTrack
            id={leftPanelId}
            view={treeInLeft ? 'files' : 'projects'}
            width={layout.leftWidth}
            floating={floatingTheme}
            drawer={layout.leftDrawer}
            onResizeStart={layout.leftRegion.startResize}
            onResizeNudge={layout.leftRegion.nudge}
            projects={
              <LeftNavigation
                terminalTabActive={activeTab.kind === 'terminal'}
                app={app}
                floating={floatingTheme}
                drawerOpen={drawerOpen}
                visible={layout.leftOpen}
                attentionBadgeEnabled={settings.attentionSettings.badge}
                attentionActiveIndicatorEnabled={settings.attentionSettings.activeIndicator}
                onSelectProject={(projectId) => {
                  closeDrawer(false)
                  kanban.requestKanbanList(projectId)
                  selection.handleOpenProjectKanban(projectId)
                }}
                onToggleProject={selection.handleToggleProject}
                onSelectChat={(projectId, chatId) => {
                  closeDrawer(false)
                  selection.handleSelectChat(projectId, chatId)
                }}
                onAddProject={lifecycle.handleAddProject}
                onRemoveProject={lifecycle.handleRemoveProject}
                onToggleFavoriteProject={favorites.toggleFavoriteProject}
                onToggleProjectSection={favorites.toggleProjectSection}
                onOpenProjectFiles={openProjectFilesFromLeft}
                fileTreeEnabled={layout.mode === 'two'}
                onOpenProjectKanban={selection.handleOpenProjectKanban}
                onOpenInFileExplorer={lifecycle.handleOpenInFileExplorer}
                onCopyProjectPath={lifecycle.handleCopyProjectPath}
                onOpenProjectSettings={(projectId) =>
                  projectSettings.openProjectSettings(projectId, 'shell')
                }
                onCreateChat={async (projectId) => {
                  const created = await selection.handleCreateChat(projectId)
                  if (created) closeDrawer(false)
                  return created
                }}
                onCreateAgentChat={async (projectId, profileId) => {
                  const created = await selection.handleCreateAgentChat(projectId, profileId)
                  if (created) closeDrawer(false)
                  return created
                }}
                loadAgentProfiles={selection.loadAgentProfiles}
                onConfigureAgents={projectSettings.openAgentsSettings}
                onRequestCloseChat={closing.handleRequestCloseChat}
                onRenameChat={handleRenameChat}
                onSetChatHidden={handleSetChatHidden}
                onOpenAppSettings={appSettings.openAppSettings}
                notice={layout.leftOpen && !treeInLeft && !treeInRight ? notice : null}
              >
                {panelFooter}
              </LeftNavigation>
            }
            files={treeInLeft ? projectFilesPanel(true) : null}
          />
        </div>
        {drawerOpen ? (
          <button
            type="button"
            className="nk-left-drawer-overlay"
            aria-hidden="true"
            tabIndex={-1}
            data-testid={TEST_ID.leftDrawerOverlay}
            onClick={() => closeDrawer(true)}
          />
        ) : null}
        <div className="contents" inert={drawerOpen}>
          <CenterTabs
            app={app}
            floating={floatingTheme}
            midnight={midnight}
            project={tabProject}
            chatName={terminalTabName}
            emptyWorkspace={emptyMidnightWorkspace}
            session={tabsSession}
            homeTabState={homeTabState}
            bindingsError={kanbanBindingsError}
            onRetryBindings={kanban.refreshKanbanBindings}
            markdownViewByKey={markdownViewByKey}
            wrapFileLines={wrapFileLines}
            fileRefreshToken={fileRefreshToken}
            codeAtTopKey={codeAtTopKey}
            onCodeTopShown={handleCodeTopShown}
            onFileViewChange={setMarkdownView}
            onFileTextChange={setFileText}
            surfaceRef={bottom.centerSurfaceRef}
            onSelectTab={handleSelectTab}
            onCloseFile={handleCloseFileTab}
            onOpenSettings={() => projectSettings.openProjectSettings(tabProjectId, 'shell')}
            onUseLocalTaskList={kanban.handleUseLocalTaskList}
            onConnectTracker={handleOpenKanbanSettings}
            onOpenExternalError={setNotice}
            onNotice={setNotice}
            plugins={plugins.plugins}
            onOpenPlugin={handleOpenPluginTab}
            onClosePlugin={handleClosePluginTab}
            actionRow={
              <ActionBar
                app={app}
                actions={actions}
                fileStatus={actionFiles.find((status) => status.projectId === tabProjectId) ?? null}
                onReloadActions={reloadActions}
                projectId={tabProjectId}
                emptyWorkspace={emptyMidnightWorkspace}
                filePath={midnight ? activeFile?.path : undefined}
                activeChatId={activeChat?.id ?? null}
                chatIsLive={activeChat !== null && chat.liveChatIds.has(activeChat.id)}
                chatAgentName={activeChat?.agentName ?? null}
                task={activeTask}
                projectTaskProgress={
                  tabProject !== null && activeTab.kind === 'kanban' ? (
                    <ProjectTaskProgressButton
                      key={tabProject.id}
                      taskProgress={app.taskProgress}
                      projectId={tabProject.id}
                      bindingRevision={projectProgressObservation?.bindingRevision ?? 0}
                      readError={projectProgressObservation?.readError}
                      onRefresh={() => taskProgress.requestRead(tabProject.id)}
                      onOpenFile={(relativePath) => openRecordFile(tabProject.id, relativePath)}
                      onNotice={setNotice}
                      onOpenSettings={() =>
                        projectSettings.openProjectSettings(tabProject.id, 'taskProgress')
                      }
                    />
                  ) : null
                }
                isKanban={homeTabState === 'list'}
                kanbanControls={kanbanControls}
                spokenTask={spokenTask}
                onNewChat={selection.handleStartNewChat}
                loadAgentProfiles={selection.loadAgentProfiles}
                onCreateAgentChat={selection.handleCreateAgentChat}
                onConfigureAgents={projectSettings.openAgentsSettings}
                onNewTerminal={selection.handleNewTerminalAction}
                onBottomTerminal={bottom.handleBottomTerminalAction}
                runningBottomTabs={runningActionTabs(bottom.bottomTabs, tabProjectId)}
                onShowBottomTab={bottom.revealTab}
                onModalTerminal={(session, projectId) =>
                  setModalTerminal((current) => current ?? { ...session, projectId })
                }
                onPromptCommand={terminals.handlePromptCommand}
                handoffInstruction={settings.handoffInstruction}
                continueInstruction={settings.continueInstruction}
                layout={actionBarLayout}
                onResume={() => {
                  if (tabProjectId !== null) {
                    setHandoffPickerOpen(true)
                  }
                }}
                onError={setNotice}
                markdownView={
                  activeFile !== null && (activeFileIsMarkdown || activeFileChanges !== null)
                    ? {
                        mode: activeFileView,
                        onChange: (mode) => setMarkdownView(activeFile.key, mode),
                        preview: activeFileIsMarkdown,
                        changes: activeFileChanges,
                      }
                    : null
                }
                fileWrap={
                  activeFileText !== undefined && activeFileView !== 'preview'
                    ? { on: wrapFileLines, onToggle: toggleWrapFileLines }
                    : null
                }
              />
            }
            chatSurface={
              <ChatWorkspace
                onFileLinkError={setNotice}
                dictation={desktopDictation.control}
                dictationControl={dictationControl}
                app={app}
                projects={projects}
                chatsByProject={chat.chatsByProject}
                chatsLoaded={
                  selectedProjectId !== null && chat.loadedChatProjectIds.has(selectedProjectId)
                }
                selectedProjectId={selectedProjectId}
                selectedChatId={chat.selectedChatId}
                selectionNonce={chat.selectionNonce}
                attention={chat.chatAttention}
                onActivityChange={chat.setChatActivity}
                onFailedChatsChange={chat.setFailedChatIds}
                onAttentionChange={chat.setChatAttention}
                onTerminalTitleChange={chat.setChatTerminalTitle}
                terminalTitle={(chatId) => chatStoreApi.getState().chatTerminalTitles[chatId]}
                onReportedCwdChange={chat.setChatReportedCwd}
                attentionSettings={settings.attentionSettings}
                terminalCwds={terminals.terminalCwds}
                terminalFontSize={settings.terminalFontSize}
                terminalFontFamilies={settings.terminalFontFamilies}
                terminalCtrlVPaste={settings.terminalCtrlVPaste}
                terminalCopyAllNormalBuffer={settings.terminalCopyAllNormalBuffer}
                terminalActionsVisible={settings.terminalActionsVisible}
                terminalKeypadVisible={settings.terminalKeypadVisible}
                onSessionStatus={terminals.handleSessionStatus}
                onSessionReady={terminals.handleSessionReady}
                onChatClosed={closing.handleChatClosed}
                onStartNewChat={selection.handleStartNewChat}
                onAddProject={lifecycle.handleAddProject}
                unopenedProjectName={lifecycle.unopenedProject?.name}
                onOpenUnopened={lifecycle.handleOpenUnopened}
                promptInjection={terminals.promptInjection}
                onPromptInjected={terminals.handlePromptInjected}
                heldLaunches={launches.heldLaunches}
                onRetryHeldLaunch={launches.handleRetryHeldLaunch}
                retryingLaunchChatId={launches.retryingLaunchChatId}
              />
            }
            renderKanban={(activeKanbanProjectId) => (
              <KanbanSessions
                app={app}
                projectIds={
                  new Set(
                    projects
                      .filter((project) => kanbanProjectIds.has(project.id))
                      .map((project) => project.id),
                  )
                }
                activeProjectId={activeKanbanProjectId}
                versions={kanban.kanbanVersions}
                reloads={kanban.kanbanReloads}
                listRequests={kanban.kanbanListRequests}
                localFileProjectIds={localFileProjectIds}
                subtaskProjectIds={subtaskProjectIds}
                onUseLocalTaskList={kanban.handleUseLocalTaskList}
                onConfigure={handleOpenKanbanSettings}
                onConfigureHandoffs={handleConfigureProjectHandoffs}
                onStart={launches.handleStartTask}
                onStartDraft={launches.handleStartTaskDraft}
                onResume={launches.handleResumeTask}
                onResumeDraft={launches.handleResumeTaskDraft}
                onToolbarControls={kanban.handleKanbanToolbarControls}
                dictation={dictationControl}
                desktopDictation={desktopDictation.control}
                spoken={spoken}
              />
            )}
          />
        </div>
        {layout.mode === 'three' && layout.rightOpen ? (
          <RightPanel
            width={layout.rightWidth}
            floating={floatingTheme}
            inert={drawerOpen}
            onResizeStart={layout.rightRegion.startResize}
            onResizeNudge={layout.rightRegion.nudge}
          >
            <div className="flex h-full min-h-0 flex-col">
              <div className="min-h-0 flex-1">
                {files.filesProject !== null ? (
                  projectFilesPanel(false)
                ) : (
                  <p
                    className="px-3 py-3 text-sm text-ink-muted"
                    data-testid={TEST_ID.rightFilesEmpty}
                  >
                    Select a project to browse its files.
                  </p>
                )}
              </div>
              <PluginRightPanel plugins={plugins.plugins} api={app.plugins} />
            </div>
          </RightPanel>
        ) : null}
      </div>
      {taskStart !== null ? (
        <TaskStartModal
          key={`${taskStart.projectId}:${taskStart.item.id}`}
          app={app}
          projectId={taskStart.projectId}
          item={taskStart.item}
          draft={taskStart.draft}
          openSessionCount={launches.taskStartSessions.length}
          onOpenSession={launches.handleOpenTaskSession}
          onCancel={() => launches.setTaskStart(null)}
          onConfigureAgents={launches.handleConfigureTaskAgents}
          onLaunched={(result) => launches.handleTaskLaunched(taskStart.projectId, result)}
        />
      ) : null}
      {taskResume !== null ? (
        <TaskResumeModal
          key={`resume:${taskResume.projectId}:${taskResume.item.id}:${taskResume.draft}`}
          app={app}
          projectId={taskResume.projectId}
          item={taskResume.item}
          taskSnapshot={resumeSnapshot}
          draft={taskResume.draft}
          onCancel={() => launches.setTaskResume(null)}
          onConfigureHandoffs={launches.handleConfigureTaskHandoffs}
          onConfigureAgents={launches.handleConfigureResumeAgents}
          onLaunched={(result) => launches.handleTaskLaunched(taskResume.projectId, result)}
        />
      ) : null}
      {closing.chatToClose !== null ? (
        /* Close-chat confirmation (user request 2026-10-04): the row's X only
            requests the close; this dialog owns the destructive action.
            Cancel / backdrop / Escape keep everything untouched. */
        <ConfirmDialog
          title="Close session"
          body={`Close "${closing.chatToClose.name}"? Its terminal session ends and the chat is removed.`}
          confirmLabel="Close session"
          destructive
          onConfirm={closing.handleCloseChatConfirmed}
          onCancel={closing.cancelCloseChat}
        />
      ) : null}
      {appSettings.open ? (
        <AppSettings
          app={app}
          initialTab={appSettings.initialTab}
          usageEnabled={usage.usageEnabled}
          onUsageSaved={usage.handleUsageSaved}
          dictationApi={app.dictation}
          desktopDictation={desktopDictation}
          onClose={appSettings.closeAppSettings}
        />
      ) : null}
      {projectSettings.open ? (
        <ActionSettings
          key={projectSettings.projectId}
          drafts={projectSettings.actionDrafts}
          setupDrafts={projectSettings.setupDrafts}
          suspended={appSettings.open}
          libraryRefreshKey={appSettings.agentLibraryRefreshKey}
          onManageAgents={appSettings.openAgentSettings}
          onManageResumeTemplates={appSettings.openWorkRecordSources}
          app={app}
          actions={actions}
          fileStatus={
            actionFiles.find((status) => status.projectId === projectSettings.projectId) ?? null
          }
          projectId={projectSettings.projectId}
          projectPath={actionSettingsProject?.path ?? null}
          projectName={actionSettingsProject?.name ?? null}
          projectColor={
            projectSettings.projectId === null
              ? null
              : getProjectColor(
                  { id: projectSettings.projectId },
                  projectColors[projectSettings.projectId],
                )
          }
          onRefresh={refreshActions}
          initialTab={projectSettings.tab}
          onClose={projectSettings.closeProjectSettings}
          plugins={plugins.plugins}
          onKanbanInvalidate={kanban.invalidateKanban}
          onProjectColorChange={handleProjectColorChange}
          onTaskProgressSaved={taskProgress.refreshBinding}
        />
      ) : null}
      {handoffPickerOpen && tabProjectId !== null ? (
        <HandoffPicker
          autoSend={settings.autoSendHandoff}
          onLaunched={(result) => launches.handleTaskLaunched(tabProjectId, result)}
          key={`${tabProjectId}:${chat.selectedChatId}`}
          app={app}
          projectId={tabProjectId}
          projectPath={tabProject?.path ?? null}
          taskSnapshot={tabSnapshot}
          onPick={terminals.handlePromptCommand}
          onConfigure={() => {
            setHandoffPickerOpen(false)
            projectSettings.openProjectSettings(tabProjectId, 'workRecord')
          }}
          onClose={() => setHandoffPickerOpen(false)}
        />
      ) : null}
      {lifecycle.addProjectOpen ? (
        <AddProject
          app={app}
          onAdded={lifecycle.handleProjectAdded}
          onClose={lifecycle.closeAddProject}
        />
      ) : null}
      {modalTerminal !== null ? (
        <ActionTerminalDialog
          key={modalTerminal.id}
          app={app}
          session={modalTerminal}
          projectId={modalTerminal.projectId}
          terminalFontSize={settings.terminalFontSize}
          terminalFontFamilies={settings.terminalFontFamilies}
          terminalCtrlVPaste={settings.terminalCtrlVPaste}
          terminalCopyAllNormalBuffer={settings.terminalCopyAllNormalBuffer}
          onClose={() => setModalTerminal(null)}
        />
      ) : null}
      <div className="contents" inert={drawerOpen}>
        <BottomPanel
          onFileLinkError={setNotice}
          app={app}
          open={bottom.bottomOpen}
          height={layout.bottomHeight}
          maxHeight={layout.bottomMaxHeight}
          activeProjectId={tabProjectId}
          tabs={allBottomTabs(bottom.bottomTabs)}
          terminalFontSize={settings.terminalFontSize}
          terminalFontFamilies={settings.terminalFontFamilies}
          terminalCtrlVPaste={settings.terminalCtrlVPaste}
          terminalCopyAllNormalBuffer={settings.terminalCopyAllNormalBuffer}
          activeTabId={
            tabProjectId === null
              ? null
              : (bottom.bottomTabs.byProject[tabProjectId]?.activeId ?? null)
          }
          onNewTerminal={bottom.handleNewBottomTerminal}
          onSelectTab={(tabId) => {
            if (tabProjectId !== null) {
              bottom.selectTab(tabProjectId, tabId)
            }
          }}
          onCloseTab={bottom.handleCloseBottomTab}
          onExit={bottom.handleBottomExit}
          onSessionReady={bottom.handleBottomSessionReady}
          onLineStarted={bottom.handleLineStarted}
          onLineSubmitted={bottom.handleLineSubmitted}
          onSpawnError={bottom.markSpawnError}
          onRetry={bottom.retryTab}
          onOpenSettings={() => projectSettings.openProjectSettings(tabProjectId, 'shell')}
          onResizeStart={layout.bottomRegion.startResize}
          onResizeNudge={layout.bottomRegion.nudge}
          onResizeReset={layout.resetBottomHeight}
        />
        {/* Status bar: the very bottom of the window, full width (spec
          Behaviour 18). */}
        <StatusBar
          app={app}
          project={tabProject}
          refreshTrigger={statusGitRefresh}
          theme={settings.theme}
          quickThemeSwitch={settings.quickThemeSwitch}
          onThemeChange={settings.setTheme}
          bottomOpen={bottom.bottomOpen}
          onToggleBottom={bottom.handleToggleBottom}
          leftOpen={layout.leftOpen}
          rightOpen={layout.mode === 'three' && layout.rightOpen}
          onToggleLeft={layout.toggleLeft}
          onToggleRight={layout.toggleRight}
          onScreenshotError={setNotice}
          notificationCenter={
            <NotificationCenter notifications={notifications} closeSignal={closePopovers} />
          }
        />
      </div>
      <NotificationToasts
        toasts={notifications.toasts}
        actionOf={(id) => notifications.actions.get(id)}
        onAction={(id) => void notifications.runAction(id)}
        onClose={notifications.closeToast}
      />
      <KanbanNotice
        notice={shellMessage}
        onClose={closeShellMessage}
        shell
        onBoard={activeTab.kind === 'kanban'}
      />
    </div>
  )
}

export default App
