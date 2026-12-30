import { branchOfFolder, resolveMainBranches } from '@shared/git-branches'
import type {
  AgentProfile,
  AgentProfilesDocument,
  AppApi,
  ChatInfo,
  ProjectInfo,
  ProjectListSection,
  SessionStatus,
  SessionTaskProgress,
} from '@shared/ipc-contract'
import { parseAppErrorPayload } from '@shared/ipc-error'
import { projectEnvironment, sshEnvironmentTarget } from '@shared/project-environment'
import type React from 'react'
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useShallow } from 'zustand/react/shallow'
import { useContextUsage } from '../../hooks/app/useContextUsage'
import { useProjectBranches } from '../../hooks/app/useProjectBranches'
import { errorMessage } from '../../lib/app-error-message'
import { focusAndHold } from '../../lib/focus-hold'
import { Icon } from '../../lib/icons'
import { clampMenuPosition } from '../../lib/menu-position'
import { getProjectColor, getProjectInitials } from '../../lib/project-avatar'
import { resolveChatLabel } from '../../lib/session-title'
import { TEST_ID, testIdFor } from '../../lib/test-ids'
import { useChatStore } from '../../stores/useChatStore'
import { useProjectStore } from '../../stores/useProjectStore'
import { useSessionTasks } from '../../stores/useSessionTasks'
import { useSettingsStore } from '../../stores/useSettingsStore'
import { NoticeBanner } from './NoticeBanner'
import { ProgramMark } from './ProgramMark'
import {
  branchesOutsideMain,
  countStatuses,
  describeProjectRow,
  type ProjectBranch,
  type StatusCount,
} from './project-row'
import {
  hasModifier,
  SESSION_STATUS_CONFIG,
  SessionStateMark,
  SessionTile,
  type SessionTileRename,
  type SessionTileStatus,
} from './SessionTile'
import './LeftNavigation.css'

export type SidebarView = 'projects' | 'sessions'

export interface LeftNavigationProps {
  sessionStatuses?: Record<string, SessionStatus>
  floating?: boolean
  attentionBadgeEnabled?: boolean
  attentionActiveIndicatorEnabled?: boolean
  terminalTabActive?: boolean
  onSelectProject: (projectId: string) => void
  onToggleProject: (projectId: string) => void
  onSelectChat: (projectId: string, chatId: string) => void
  onAddProject: () => void
  onRemoveProject: (projectId: string) => void
  /** Marks or unmarks a favorite project (NEKODE-228); absent hides the menu item. */
  onToggleFavoriteProject?: (projectId: string) => void
  /** Collapses or expands a Projects view section shown when favorites exist. */
  onToggleProjectSection?: (section: ProjectListSection) => void
  onOpenProjectFiles: (projectId: string) => void
  /** Two-panel layout opens the tree from this control. Three-panel disables it. */
  fileTreeEnabled?: boolean
  onOpenProjectKanban?: (projectId: string) => void
  onOpenProjectSettings: (projectId: string) => void
  onCreateChat: (projectId: string) => Promise<boolean>
  onCreateAgentChat: (projectId: string, profileId: string) => Promise<boolean>
  loadAgentProfiles: (projectId: string) => Promise<AgentProfilesDocument>
  onConfigureAgents: (projectId: string) => void
  onOpenInFileExplorer: (projectId: string) => void
  /** Copies the registered project path to the clipboard (NEKODE-252). */
  onCopyProjectPath: (projectId: string) => void
  onRequestCloseChat?: (chatId: string) => void
  /**
   * Stores a manual session name; null clears it (spec session-titles).
   * Rejects with the typed IPC error, which the rename editor shows.
   */
  onRenameChat?: (chatId: string, name: string | null) => Promise<void>
  /** Hides a session from the Sessions list and Ctrl+Tab, or shows it again. */
  onSetChatHidden?: (chatId: string, hidden: boolean) => void
  onOpenAppSettings?: (options?: { update?: boolean }) => void
  notice: string | null
  children?: React.ReactNode
  app?: AppApi
}

type ContextMenuState = {
  x: number
  y: number
} & ({ projectId: string } | { projectId: null })

interface NewChatMenuState {
  projectId: string
  x: number
  y: number
}

interface SessionMenuState {
  chatId: string
  label: string
  hidden: boolean
  x: number
  y: number
}

interface RenameState {
  chatId: string
  initialValue: string
  /** Whether the chat had a manual name when editing started. */
  hadCustomName: boolean
  error: string | null
  busy: boolean
  /** Identifies the save in flight; a result for another save is ignored. */
  saveToken: number | null
}

/** Names the heading of the hidden sessions where a chat id names a tile. */
const HIDDEN_HEADING = 'hidden-heading'

function StatusCounts({
  counts,
  titled = true,
}: {
  counts: StatusCount[]
  /** Off where the parent has its own hover text, which these would cover. */
  titled?: boolean
}): React.JSX.Element | null {
  if (counts.length === 0) return null
  return (
    <span className="nk-project-counts">
      {counts.map(({ status, count }) => (
        <span
          key={status}
          className="nk-project-count"
          title={titled ? `${count} ${SESSION_STATUS_CONFIG[status].label}` : undefined}
          style={{ color: SESSION_STATUS_CONFIG[status].color }}
        >
          <SessionStateMark status={status} />
          {count}
        </span>
      ))}
    </span>
  )
}

/** Second line of a project row: one branch and the number of the others. */
function ProjectBranchLine({
  projectId,
  branches,
}: {
  projectId: string
  branches: ProjectBranch[]
}): React.JSX.Element | null {
  if (branches.length === 0) return null
  return (
    <span className="nk-project-branch" data-testid={testIdFor.projectBranch(projectId)}>
      <Icon.git size={12} aria-hidden />
      <span className="nk-project-branch-name">{branches[0].name}</span>
      {branches.length > 1 ? (
        <span className="nk-project-branch-more">+{branches.length - 1}</span>
      ) : null}
    </span>
  )
}

function SectionChevron({ open }: { open: boolean }): React.JSX.Element {
  return (
    <svg
      className="nk-project-chevron"
      width="12"
      height="12"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.2"
      strokeLinecap="round"
      strokeLinejoin="round"
      style={{ transform: open ? 'rotate(90deg)' : 'rotate(0deg)' }}
      aria-hidden="true"
    >
      <path d="M9 6l6 6-6 6" />
    </svg>
  )
}

/** Rows of the Projects list that the arrow keys move between. */
const PROJECT_LIST_ROWS = '[data-project-section], [data-project-toggle], [data-chat-id]'

/** Row that holds a control of the Projects list. */
function projectListRow(control: Element): HTMLElement | null {
  const tile = control.closest('.nk-session-wrapper')?.querySelector<HTMLElement>('[data-chat-id]')
  return (
    tile ??
    control.closest('.nk-project-section')?.querySelector<HTMLElement>('[data-project-toggle]') ??
    control.closest<HTMLElement>('[data-project-section]')
  )
}

function findByData(root: HTMLElement | null, name: 'chatId' | 'projectToggle', id: string) {
  const selector = name === 'chatId' ? '[data-chat-id]' : '[data-project-toggle]'
  const elements = Array.from(root?.querySelectorAll<HTMLElement>(selector) ?? [])
  return elements.find((element) => element.dataset[name] === id)
}

function resolveChatStatus(
  chat: ChatInfo,
  sessionStatuses: Record<string, SessionStatus> | undefined,
  activity: ReadonlySet<string> | undefined,
  badgeVisible: boolean,
  failedChatIds: ReadonlySet<string>,
): SessionTileStatus {
  if (failedChatIds.has(chat.id)) {
    return 'failed'
  }
  if (badgeVisible) {
    return 'waiting'
  }
  if (sessionStatuses?.[chat.id]) {
    return sessionStatuses[chat.id]
  }
  if (chat.status) {
    return chat.status
  }
  if (activity?.has(chat.id)) {
    return 'running'
  }
  return 'idle'
}

export function LeftNavigation({
  sessionStatuses,
  floating = true,
  attentionBadgeEnabled = true,
  attentionActiveIndicatorEnabled = true,
  terminalTabActive = true,
  onSelectProject,
  onToggleProject,
  onSelectChat,
  onAddProject,
  onRemoveProject,
  onToggleFavoriteProject,
  onToggleProjectSection,
  onOpenProjectFiles,
  fileTreeEnabled = true,
  onOpenProjectSettings,
  onCreateChat,
  onCreateAgentChat,
  loadAgentProfiles,
  onConfigureAgents,
  onOpenInFileExplorer,
  onCopyProjectPath,
  onRequestCloseChat,
  onRenameChat,
  onSetChatHidden,
  onOpenAppSettings,
  notice,
  children,
  app,
}: LeftNavigationProps): React.JSX.Element {
  const {
    projects,
    projectColors,
    expandedProjectIds,
    selectedProjectId,
    setExpandedProjectIds,
    favoriteProjectIds,
    collapsedProjectSections,
  } = useProjectStore(
    useShallow((state) => ({
      setExpandedProjectIds: state.setExpandedProjectIds,
      projects: state.projects,
      projectColors: state.projectColors,
      expandedProjectIds: state.expandedProjectIds,
      selectedProjectId: state.selectedProjectId,
      favoriteProjectIds: state.favoriteProjectIds,
      collapsedProjectSections: state.collapsedProjectSections,
    })),
  )
  const {
    chatsByProject,
    selectedChatId,
    attention,
    activity,
    failedChatIds,
    liveChatIds,
    terminalTitles,
    reportedCwds,
  } = useChatStore(
    useShallow((state) => ({
      chatsByProject: state.chatsByProject,
      selectedChatId: state.selectedChatId,
      attention: state.chatAttention,
      activity: state.chatActivity,
      failedChatIds: state.failedChatIds,
      liveChatIds: state.liveChatIds,
      terminalTitles: state.chatTerminalTitles,
      reportedCwds: state.chatReportedCwds,
    })),
  )
  const [renaming, setRenaming] = useState<RenameState | null>(null)
  const renameSaveTokenRef = useRef(0)
  const sessionTasks = useSessionTasks()
  const contextUsageVisible = useSettingsStore((state) => state.contextUsageVisible)
  const sessionGroups = useSettingsStore((state) => state.sessionGroups)
  const sshTileTemplate = useSettingsStore((state) => state.sshTileTemplate)
  const mainBranches = useSettingsStore((state) => state.mainBranches)
  const projectMainBranches = useSettingsStore((state) => state.projectMainBranches)
  // Keep polling while the count is hidden so main can maintain session claims.
  const contextUsage = useContextUsage(app)
  const [sidebarView, setSidebarView] = useState<SidebarView>('projects')
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null)
  const [newChatMenu, setNewChatMenu] = useState<NewChatMenuState | null>(null)
  const [sessionMenu, setSessionMenu] = useState<SessionMenuState | null>(null)
  const listRef = useRef<HTMLElement>(null)
  const sessionsViewRef = useRef<HTMLButtonElement>(null)
  const hiddenHeadingRef = useRef<HTMLButtonElement>(null)
  const hiddenBodyRef = useRef<HTMLLIElement>(null)
  const [hiddenOpen, setHiddenOpen] = useState(false)
  /** Chat id of the last used tile, or `HIDDEN_HEADING`. */
  const [lastUsedStop, setLastUsedStop] = useState<string | null>(null)
  /** Last used control of the Projects list, such as `project:<id>` or `chat:<id>`. */
  const [lastUsedProjectStop, setLastUsedProjectStop] = useState<string | null>(null)
  const projectKeysId = useId()
  /** Session whose tile (or its X) has focus. */
  const focusedSessionRef = useRef<{ chatId: string; onTile: boolean } | null>(null)
  const releaseFocusRef = useRef<(() => void) | null>(null)
  // Escape closes any open menu
  useEffect(() => {
    if (contextMenu === null && newChatMenu === null && sessionMenu === null) {
      return
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        setContextMenu(null)
        setNewChatMenu(null)
        setSessionMenu(null)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [contextMenu, newChatMenu, sessionMenu])

  function openContextMenu(projectId: string | null, x: number, y: number): void {
    setNewChatMenu(null)
    setSessionMenu(null)
    setContextMenu({ projectId, x, y })
  }

  function openNewChatMenu(projectId: string, x: number, y: number): void {
    setContextMenu(null)
    setSessionMenu(null)
    setNewChatMenu({ projectId, x, y })
  }

  // Flat list of sessions from all projects for the Sessions view
  const allSessions = useMemo(() => {
    const list: Array<{
      project: (typeof projects)[number]
      chat: ChatInfo
      status: SessionTileStatus
      /** Message of the visible attention signal. */
      waitingReason?: string
      task?: SessionTaskProgress
      label: string
      taskHint?: string
      terminalHint?: string
      projectColor: string
      environment: ReturnType<typeof projectEnvironment>
      isChatSelected: boolean
    }> = []

    for (const project of projects) {
      const chats = chatsByProject[project.id] ?? []
      const projectColor = getProjectColor(project, projectColors?.[project.id])
      const environment = projectEnvironment(project.path)

      for (const chat of chats) {
        const isChatSelected = chat.id === selectedChatId && project.id === selectedProjectId
        const attentionState = attention[chat.id]
        const badgeVisible =
          attentionState !== undefined &&
          (isChatSelected ? attentionActiveIndicatorEnabled : attentionBadgeEnabled)

        const task = sessionTasks?.[chat.id]
        const status = resolveChatStatus(
          chat,
          sessionStatuses,
          activity,
          badgeVisible,
          failedChatIds,
        )
        const { label, taskHint, terminalHint } = resolveChatLabel(chat, terminalTitles[chat.id])

        list.push({
          project,
          chat,
          status,
          waitingReason: badgeVisible ? attentionState.message?.trim() : undefined,
          task,
          label,
          taskHint,
          terminalHint,
          projectColor,
          environment,
          isChatSelected,
        })
      }
    }

    return list
  }, [
    projects,
    chatsByProject,
    projectColors,
    selectedChatId,
    selectedProjectId,
    attention,
    activity,
    failedChatIds,
    attentionActiveIndicatorEnabled,
    attentionBadgeEnabled,
    sessionStatuses,
    sessionTasks,
    terminalTitles,
  ])

  const shownSessions = useMemo(
    () => allSessions.filter((item) => item.chat.hidden !== true),
    [allSessions],
  )
  const hiddenSessions = useMemo(
    () => allSessions.filter((item) => item.chat.hidden === true),
    [allSessions],
  )
  // The next hidden session starts a collapsed section again.
  if (hiddenOpen && hiddenSessions.length === 0) setHiddenOpen(false)
  /** Tiles of the Sessions view from top to bottom. */
  const sessionsViewItems = useMemo(
    () => (hiddenOpen ? [...shownSessions, ...hiddenSessions] : shownSessions),
    [shownSessions, hiddenSessions, hiddenOpen],
  )
  /** Sessions that can have a tile in the current view. */
  const listedSessions = sidebarView === 'sessions' ? sessionsViewItems : allSessions
  const previousSessionsRef = useRef(listedSessions)

  function openSessionMenu(item: (typeof allSessions)[number], x: number, y: number): void {
    setContextMenu(null)
    setNewChatMenu(null)
    setSessionMenu({
      chatId: item.chat.id,
      label: item.label,
      hidden: item.chat.hidden === true,
      x,
      y,
    })
  }

  const hiddenHoldsOpenSession = !hiddenOpen && hiddenSessions.some((item) => item.isChatSelected)

  // One Tab stop in the Sessions view: the last used tile or heading, at first
  // the open session, or the heading that hides it. A tile that is gone passes
  // the stop on.
  function resolveTabStop(): string {
    if (lastUsedStop === HIDDEN_HEADING && hiddenSessions.length > 0) return HIDDEN_HEADING
    const lastUsed = sessionsViewItems.find((item) => item.chat.id === lastUsedStop)
    if (lastUsed !== undefined) return lastUsed.chat.id
    if (hiddenHoldsOpenSession) return HIDDEN_HEADING
    const first = sessionsViewItems.find((item) => item.isChatSelected) ?? sessionsViewItems[0]
    return first?.chat.id ?? HIDDEN_HEADING
  }
  const tabStop = resolveTabStop()

  // Favorites list first in source order under their own section; without
  // favorites the list has no section headings (left-panel spec, NEKODE-228).
  const favoriteProjects = projects.filter((project) => favoriteProjectIds.has(project.id))
  const allSections: Array<{
    section: ProjectListSection
    title: string
    members: typeof projects
  }> = [
    { section: 'favorites', title: 'Favorites', members: favoriteProjects },
    {
      section: 'other',
      title: 'Other projects',
      members: projects.filter((project) => !favoriteProjectIds.has(project.id)),
    },
  ]
  const projectSections =
    favoriteProjects.length === 0 ? [] : allSections.filter(({ members }) => members.length > 0)

  function collapsedSectionOf(projectId: string): ProjectListSection | undefined {
    return projectSections.find(
      ({ section, members }) =>
        collapsedProjectSections.has(section) && members.some(({ id }) => id === projectId),
    )?.section
  }

  /**
   * Whether the row of a project gets its Git data. Every read of a WSL project
   * runs wsl.exe, which starts a stopped distribution, so a collapsed one waits
   * until it is expanded or a session of it runs (left-panel spec, rule 29).
   */
  function readsBranches({ id, path }: ProjectInfo): boolean {
    if (sidebarView !== 'projects' || collapsedSectionOf(id) !== undefined) return false
    return (
      expandedProjectIds.has(id) ||
      projectEnvironment(path).kind !== 'wsl' ||
      (chatsByProject[id] ?? []).some((chat) => liveChatIds.has(chat.id))
    )
  }

  const branchProjects = projects.filter(readsBranches)
  const { branches: projectBranches, awaitingFreshRead } = useProjectBranches(
    app,
    branchProjects.map(({ id }) => id),
  )
  const rowBranches = new Map<string, ProjectBranch[]>()
  for (const { id, path } of branchProjects) {
    const git = projectBranches[id]
    if (git === undefined) continue
    rowBranches.set(
      id,
      branchesOutsideMain(
        allSessions
          .filter((item) => item.project.id === id)
          .map((item) => ({
            label: item.label,
            branch: branchOfFolder(git, path, reportedCwds[item.chat.id]),
            open: item.isChatSelected,
          })),
        branchOfFolder(git, path),
        resolveMainBranches(projectMainBranches[id], mainBranches),
      ),
    )
  }
  const [lastRowsWithBranch, setLastRowsWithBranch] = useState<ReadonlySet<string>>(new Set())
  useLayoutEffect(() => {
    const next = new Set(lastRowsWithBranch)
    for (const { id } of branchProjects) {
      if (awaitingFreshRead.has(id)) continue
      if ((rowBranches.get(id)?.length ?? 0) > 0) next.add(id)
      else next.delete(id)
    }
    if (
      next.size !== lastRowsWithBranch.size ||
      [...next].some((id) => !lastRowsWithBranch.has(id))
    ) {
      setLastRowsWithBranch(next)
    }
  }, [awaitingFreshRead, branchProjects, lastRowsWithBranch, rowBranches])

  /** The control itself, or the row that hides it; null when it is gone. */
  function visibleProjectStop(stop: string): string | null {
    const separator = stop.indexOf(':')
    const kind = stop.slice(0, separator)
    const id = stop.slice(separator + 1)
    if (kind === 'section') {
      return projectSections.some(({ section }) => section === id) ? stop : null
    }
    const projectId =
      kind === 'chat' ? allSessions.find((item) => item.chat.id === id)?.project.id : id
    if (projectId === undefined || !projects.some((project) => project.id === projectId)) {
      return null
    }
    const section = collapsedSectionOf(projectId)
    if (section !== undefined) return `section:${section}`
    const onRow =
      (kind === 'chat' && !expandedProjectIds.has(projectId)) ||
      (kind === 'files' && !fileTreeEnabled)
    return onRow ? `project:${projectId}` : stop
  }

  // One Tab stop in the Projects view: the last used control, at first the open
  // session. A control that is gone passes the stop on.
  function resolveProjectStop(): string | null {
    const open = allSessions.find((item) => item.isChatSelected)
    const firstRow =
      projectSections.length > 0
        ? `section:${projectSections[0].section}`
        : projects.length > 0
          ? `project:${projects[0].id}`
          : null
    const candidates = [
      lastUsedProjectStop,
      open === undefined ? null : `chat:${open.chat.id}`,
      selectedProjectId === null ? null : `project:${selectedProjectId}`,
      firstRow,
    ]
    for (const candidate of candidates) {
      const stop = candidate === null ? null : visibleProjectStop(candidate)
      if (stop !== null) return stop
    }
    return null
  }
  const projectStop = resolveProjectStop()
  const projectTabIndex = (stop: string): 0 | -1 => (stop === projectStop ? 0 : -1)

  // React fires no blur for an element it removes, so the ref still names the
  // tile that had focus when its session left the list.
  useLayoutEffect(() => {
    const previous = previousSessionsRef.current
    previousSessionsRef.current = listedSessions
    const focused = focusedSessionRef.current
    if (focused === null) return
    const remaining = new Set(listedSessions.map((item) => item.chat.id))
    if (remaining.has(focused.chatId)) {
      // Hiding or showing moves the tile to the other list as a new element.
      if (document.activeElement === document.body) {
        findByData(listRef.current, 'chatId', focused.chatId)?.focus()
      }
      return
    }
    focusedSessionRef.current = null
    const gone = previous.find((item) => item.chat.id === focused.chatId)
    if (gone === undefined) return
    const list =
      sidebarView === 'sessions'
        ? previous
        : previous.filter((item) => item.project.id === gone.project.id)
    const index = list.indexOf(gone)
    const next = [...list.slice(index + 1), ...list.slice(0, index).reverse()].find((item) =>
      remaining.has(item.chat.id),
    )
    const target =
      next !== undefined
        ? findByData(listRef.current, 'chatId', next.chat.id)
        : sidebarView === 'projects'
          ? findByData(listRef.current, 'projectToggle', gone.project.id)
          : (hiddenHeadingRef.current ?? sessionsViewRef.current)
    if (target === undefined || target === null) return
    // Only closing opens another session, whose terminal would take focus.
    const closed = !allSessions.some((item) => item.chat.id === focused.chatId)
    if (focused.onTile && closed) {
      releaseFocusRef.current?.()
      releaseFocusRef.current = focusAndHold(target)
    } else {
      target.focus()
    }
  }, [allSessions, listedSessions, sidebarView])
  useEffect(() => () => releaseFocusRef.current?.(), [])
  // The tree moved to the right panel: its button is disabled now and cannot
  // keep the focus (spec workspace-layout Behaviour 4).
  useLayoutEffect(() => {
    if (fileTreeEnabled) return
    const stop = (document.activeElement as HTMLElement | null)?.dataset.projectStop
    if (stop?.startsWith('files:') !== true) return
    findByData(listRef.current, 'projectToggle', stop.slice('files:'.length))?.focus()
  }, [fileTreeEnabled])
  // The heading can stand at the lower edge, with its sessions below the view.
  useEffect(() => {
    if (hiddenOpen) hiddenBodyRef.current?.scrollIntoView?.({ block: 'nearest' })
  }, [hiddenOpen])

  function toggleHiddenSection(): void {
    const heading = hiddenHeadingRef.current?.parentElement
    const body = hiddenBodyRef.current
    // Without scrolling the body starts right under its heading. A gap means
    // that the heading is held at the lower edge and its sessions are below.
    if (
      heading &&
      body &&
      body.getBoundingClientRect().top - heading.getBoundingClientRect().bottom > 1
    ) {
      body.scrollIntoView?.({ block: 'nearest' })
      return
    }
    setHiddenOpen(!hiddenOpen)
  }

  function moveBetweenTiles(event: React.KeyboardEvent<HTMLElement>): void {
    if (hasModifier(event)) return
    // The tiles and the heading of the hidden sessions, from top to bottom.
    const stops = Array.from(
      event.currentTarget.querySelectorAll<HTMLElement>('[data-chat-id], [data-hidden-heading]'),
    )
    const index = stops.findIndex((stop) => stop.parentElement?.contains(event.target as Node))
    if (index === -1) return
    const heading = hiddenHeadingRef.current
    if (heading !== null && (event.key === 'ArrowRight' || event.key === 'ArrowLeft')) {
      const onHeading = stops[index] === heading
      const inHidden = hiddenBodyRef.current?.contains(stops[index]) === true
      if (!onHeading && !(inHidden && event.key === 'ArrowLeft')) return
      event.preventDefault()
      if (!onHeading) heading.focus()
      else if (event.key === 'ArrowLeft') setHiddenOpen(false)
      else if (hiddenOpen) stops[index + 1]?.focus()
      else setHiddenOpen(true)
      return
    }
    const targets: Record<string, HTMLElement | undefined> = {
      ArrowUp: stops[index - 1],
      ArrowDown: stops[index + 1],
      Home: stops[0],
      End: stops.at(-1),
    }
    if (!(event.key in targets)) return
    event.preventDefault()
    targets[event.key]?.focus()
  }

  function moveInProjects(event: React.KeyboardEvent<HTMLElement>): void {
    if (hasModifier(event) || !(event.target instanceof Element)) return
    const control = event.target.closest('button')
    const row = control === null ? null : projectListRow(control)
    if (control === null || row === null) return
    const rows = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(PROJECT_LIST_ROWS))
    const index = rows.indexOf(row)
    const expanded = row.getAttribute('aria-expanded')
    // The row, New session and File tree. A disabled File tree is skipped.
    const cells = Array.from(
      row.closest('.nk-project-row')?.querySelectorAll<HTMLElement>('button:enabled') ?? [],
    )
    // The New session button under the sessions counts as its project row.
    const cell = Math.max(0, cells.indexOf(control))
    const targets: Record<string, () => HTMLElement | null | undefined> = {
      ArrowUp: () => rows[index - 1],
      ArrowDown: () => rows[index + 1],
      Home: () => rows[0],
      End: () => rows.at(-1),
      ArrowRight: () => {
        if (cell === 0 && expanded === 'false') {
          row.click()
          return row
        }
        return row.dataset.projectSection === undefined ? cells[cell + 1] : rows[index + 1]
      },
      ArrowLeft: () => {
        if (cell > 0) return cells[cell - 1]
        if (expanded === 'true') {
          // First, because collapsing removes a focused button under the sessions.
          row.focus()
          row.click()
          return null
        }
        if (row.dataset.chatId === undefined) {
          return row
            .closest('.nk-project-group')
            ?.querySelector<HTMLElement>('[data-project-section]')
        }
        // From the X to its tile, from a tile to its project.
        return control === row
          ? row.closest('.nk-project-section')?.querySelector<HTMLElement>('[data-project-toggle]')
          : row
      },
    }
    const target = targets[event.key]
    if (target === undefined) return
    event.preventDefault()
    target()?.focus()
  }

  /** Remembers the last used control of the current view as its Tab stop. */
  function rememberStop(element: HTMLElement, chatId: string | undefined): void {
    if (sidebarView === 'sessions') {
      if (element === hiddenHeadingRef.current) setLastUsedStop(HIDDEN_HEADING)
      else if (chatId !== undefined) setLastUsedStop(chatId)
      return
    }
    const stop =
      chatId === undefined
        ? element.closest<HTMLElement>('[data-project-stop]')?.dataset.projectStop
        : `chat:${chatId}`
    if (stop !== undefined) setLastUsedProjectStop(stop)
  }

  // Rename editor (spec session-titles Behaviour 8-9): prefilled with the
  // manual name, or the current label when none is set.
  function startRename(chatId: string): void {
    const item = allSessions.find((session) => session.chat.id === chatId)
    if (item === undefined) return
    setRenaming({
      chatId,
      initialValue: item.chat.customName ?? item.label,
      hadCustomName: item.chat.customName !== undefined,
      error: null,
      busy: false,
      saveToken: null,
    })
  }

  function renameEditor(item: (typeof allSessions)[number]): SessionTileRename | undefined {
    if (renaming === null || renaming.chatId !== item.chat.id || onRenameChat === undefined) {
      return undefined
    }
    const current = renaming
    return {
      initialValue: current.initialValue,
      error: current.error,
      busy: current.busy,
      onCancel: () => setRenaming(null),
      onSubmit: (value) => {
        const trimmed = value.trim()
        const chatId = item.chat.id
        // An unchanged value writes nothing (Behaviour 8): the prefilled text,
        // or a cleared field when no manual name was stored.
        if (
          trimmed === current.initialValue.trim() ||
          (trimmed.length === 0 && !current.hadCustomName)
        ) {
          setRenaming(null)
          return
        }
        renameSaveTokenRef.current += 1
        const saveToken = renameSaveTokenRef.current
        setRenaming({ ...current, busy: true, error: null, saveToken })
        // A completion touches only the editor of its own save: the user may
        // have cancelled, reopened this editor, or opened another tile's
        // editor while the write was in flight.
        const settle = (next: (state: RenameState) => RenameState | null): void =>
          setRenaming((previous) =>
            previous !== null && previous.saveToken === saveToken ? next(previous) : previous,
          )
        onRenameChat(chatId, trimmed.length === 0 ? null : trimmed).then(
          () => settle(() => null),
          (error: unknown) => {
            // A vanished chat closes the editor; other failures keep it open
            // with the message and the previous label (spec Errors).
            if (parseAppErrorPayload(error)?.code === 'not_found') {
              settle(() => null)
              return
            }
            settle((previous) => ({
              ...previous,
              busy: false,
              saveToken: null,
              error: errorMessage(error, 'Failed to rename the session.'),
            }))
          },
        )
      },
    }
  }

  function renderSession(item: (typeof allSessions)[number], flat = false): React.JSX.Element {
    const attentionState = attention[item.chat.id]
    const attentionVisible =
      attentionState !== undefined &&
      (item.isChatSelected ? attentionActiveIndicatorEnabled : attentionBadgeEnabled)
    return (
      <SessionTile
        chat={item.chat}
        label={item.label}
        taskHint={item.taskHint}
        terminalHint={item.terminalHint}
        rename={renameEditor(item)}
        projectName={item.project.name}
        projectColor={item.projectColor}
        environment={item.environment}
        sshTileTemplate={sshTileTemplate}
        reportedCwd={reportedCwds[item.chat.id]}
        status={item.status}
        active={item.isChatSelected && terminalTabActive}
        flat={flat}
        rovingTabIndex={
          flat ? (item.chat.id === tabStop ? 0 : -1) : projectTabIndex(`chat:${item.chat.id}`)
        }
        task={item.task}
        contextTokens={contextUsageVisible ? contextUsage[item.chat.id] : undefined}
        attentionVisible={attentionVisible}
        attentionMessage={attentionState?.message}
        recentOutput={activity.has(item.chat.id)}
        onSelect={() => onSelectChat(item.project.id, item.chat.id)}
        onClose={onRequestCloseChat ? () => onRequestCloseChat(item.chat.id) : undefined}
        onOpenContextMenu={
          onRenameChat !== undefined ||
          onSetChatHidden !== undefined ||
          onRequestCloseChat !== undefined
            ? (x, y) => openSessionMenu(item, x, y)
            : undefined
        }
      />
    )
  }

  /**
   * Sessions view: the sessions of each project in one group. The list already
   * keeps them together, so the source order stays (spec left-panel Behaviour).
   */
  function renderSessionGroups(sessions: typeof allSessions): React.JSX.Element[] {
    return projects
      .map((project) => sessions.filter((item) => item.project.id === project.id))
      .filter((items) => items.length > 0)
      .map((items) => (
        <li
          key={items[0].project.id}
          className="nk-session-group"
          data-joined={items.length > 1}
          style={{ '--project-color': items[0].projectColor } as React.CSSProperties}
        >
          <ul className="nk-session-group-list">
            {items.map((item) => (
              <li key={item.chat.id} className="nk-session-item">
                {renderSession(item, true)}
              </li>
            ))}
          </ul>
        </li>
      ))
  }

  /**
   * Hidden sessions at the end of the Sessions view. The heading and its
   * sessions are two items, so the heading can stick to the lower edge of the
   * whole list (spec left-panel Behaviour).
   */
  function renderHiddenSessions(): React.JSX.Element | null {
    if (hiddenSessions.length === 0) return null
    const count = hiddenSessions.length
    // Marked under the same condition as an open tile.
    const marksOpen = hiddenHoldsOpenSession && terminalTabActive
    const counts = countStatuses(hiddenSessions)
    const name = [
      'Hidden',
      `${count} ${count === 1 ? 'session' : 'sessions'}`,
      ...counts.map((entry) => `${entry.count} ${SESSION_STATUS_CONFIG[entry.status].label}`),
      ...(marksOpen ? ['has the open session'] : []),
    ].join(', ')
    return (
      <>
        <li className="nk-hidden-heading">
          <button
            ref={hiddenHeadingRef}
            type="button"
            className="nk-project-group-heading"
            aria-expanded={hiddenOpen}
            aria-label={name}
            title={name}
            tabIndex={tabStop === HIDDEN_HEADING ? 0 : -1}
            data-hidden-heading
            data-holds-open={marksOpen}
            data-testid={TEST_ID.hiddenSessionsHeading}
            onClick={toggleHiddenSection}
          >
            <SectionChevron open={hiddenOpen} />
            <span>Hidden</span>
            <span className="nk-project-group-count">{count}</span>
            <StatusCounts counts={counts} />
          </button>
        </li>
        {hiddenOpen ? (
          <li ref={hiddenBodyRef} className="nk-hidden-body">
            <ul
              className="nk-session-groups"
              data-groups={sessionGroups}
              aria-label="Hidden sessions"
            >
              {renderSessionGroups(hiddenSessions)}
            </ul>
          </li>
        ) : null}
      </>
    )
  }

  function renderProject(project: (typeof projects)[number]): React.JSX.Element {
    const isExpanded = expandedProjectIds.has(project.id)
    const isSelected = project.id === selectedProjectId
    const chats = chatsByProject[project.id] ?? []
    const projectColor = getProjectColor(project, projectColors?.[project.id])
    const initials = getProjectInitials(project.name)
    // The stored path alone decides the badge (spec
    // project-environment-clarity Behaviour 7).
    const environment = projectEnvironment(project.path)
    const wslLocation = environment.kind === 'wsl' ? environment : null
    const sshTarget = environment.kind === 'ssh' ? environment.target : null

    const sessions = allSessions.filter((item) => item.project.id === project.id)
    const branches = rowBranches.get(project.id) ?? []
    const hasBranchLine =
      branches.length > 0 ||
      (awaitingFreshRead.has(project.id) && lastRowsWithBranch.has(project.id))
    const details = describeProjectRow(sessions, branches)
    const action = isExpanded ? 'Collapse' : 'Expand'

    return (
      <li key={project.id} style={{ listStyle: 'none' }}>
        <section className="nk-project-section" data-expanded={isExpanded}>
          {/* Project row: 34px, 52px with a branch, rounded (8px) inset tint when active */}
          {/* biome-ignore lint/a11y/noStaticElementInteractions: project row wrapper handles context menu and shortcut gestures */}
          <div
            className="nk-project-row"
            data-testid={testIdFor.projectRow(project.id)}
            data-selected={isSelected ? 'true' : 'false'}
            data-branch={hasBranchLine}
            onContextMenu={(event) => {
              event.preventDefault()
              event.stopPropagation()
              openContextMenu(project.id, event.clientX, event.clientY)
            }}
            onKeyDown={(event) => {
              if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) {
                event.preventDefault()
                event.stopPropagation()
                const rect = event.currentTarget.getBoundingClientRect()
                openContextMenu(project.id, rect.left, rect.bottom)
              }
            }}
            style={{
              borderRadius: floating ? 8 : 0,
              backgroundColor: isSelected
                ? 'color-mix(in srgb, var(--color-accent) 12%, transparent)'
                : 'transparent',
            }}
          >
            {/* Toggle button fills the row */}
            <button
              type="button"
              aria-expanded={isExpanded}
              aria-label={[`${action} ${project.name}`, details].filter(Boolean).join(', ')}
              title={details || undefined}
              tabIndex={projectTabIndex(`project:${project.id}`)}
              onClick={() => onToggleProject(project.id)}
              className="nk-project-toggle"
              data-testid={testIdFor.projectToggle(project.id)}
              data-project-toggle={project.id}
              data-project-stop={`project:${project.id}`}
            >
              {/* 1. Chevron */}
              <svg
                className="nk-project-chevron"
                width="14"
                height="14"
                viewBox="0 0 24 24"
                fill="none"
                stroke="var(--color-ink-muted)"
                strokeWidth="2.2"
                strokeLinecap="round"
                strokeLinejoin="round"
                style={{
                  transform: isExpanded ? 'rotate(90deg)' : 'rotate(0deg)',
                  flexShrink: 0,
                }}
                aria-hidden="true"
              >
                <path d="M9 6l6 6-6 6" />
              </svg>

              {/* 2. Avatar */}
              <span
                aria-hidden="true"
                data-testid={testIdFor.projectAvatar(project.id)}
                style={{
                  width: 22,
                  height: 22,
                  minWidth: 22,
                  borderRadius: floating ? 6 : 0,
                  fontFamily: 'var(--font-mono)',
                  fontSize: 10,
                  fontWeight: 700,
                  color: projectColor,
                  backgroundColor: `color-mix(in srgb, ${projectColor} 18%, transparent)`,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  flexShrink: 0,
                  userSelect: 'none',
                }}
              >
                {initials}
              </span>

              {/* 3. Name */}
              {/* biome-ignore lint/a11y/noStaticElementInteractions: the name selects the project and opens its home tab; the surrounding row button owns expansion */}
              {/* biome-ignore lint/a11y/useKeyWithClickEvents: the surrounding row button handles keyboard events */}
              <span
                data-testid={testIdFor.projectSelect(project.id)}
                onClick={(event) => {
                  event.stopPropagation()
                  onSelectProject(project.id)
                }}
                className={
                  isExpanded || isSelected
                    ? 'text-project-title'
                    : 'text-project-title-collapsed hover:text-project-title transition-colors'
                }
                style={{
                  flex: '1 1 0%',
                  minWidth: 16,
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                  fontFamily: 'var(--font-mono)',
                  fontSize: 13,
                  fontWeight: isExpanded || isSelected ? 700 : 500,
                  color:
                    isExpanded || isSelected ? 'var(--color-ink)' : 'var(--color-ink-secondary)',
                  cursor: 'pointer',
                  display: 'inline-flex',
                  alignItems: 'center',
                }}
              >
                <span className="truncate">{project.name}</span>
                {wslLocation !== null ? (
                  <span
                    style={{
                      borderRadius: floating ? 4 : 0,
                      border: '1px solid var(--color-edge)',
                      backgroundColor: 'var(--color-highlight)',
                      padding: '2px 4px',
                      marginLeft: 6,
                      fontFamily: 'var(--font-mono)',
                      fontSize: 10,
                      lineHeight: 1,
                      color: 'var(--color-ink-muted)',
                      flexShrink: 0,
                    }}
                    title={`WSL: ${wslLocation.distribution}`}
                  >
                    WSL
                  </span>
                ) : null}
                {sshTarget !== null ? (
                  <span
                    style={{
                      borderRadius: floating ? 4 : 0,
                      border: '1px solid var(--color-edge)',
                      backgroundColor: 'var(--color-highlight)',
                      padding: '2px 4px',
                      marginLeft: 6,
                      fontFamily: 'var(--font-mono)',
                      fontSize: 10,
                      lineHeight: 1,
                      color: 'var(--color-ink-muted)',
                      flexShrink: 0,
                    }}
                    title={`SSH: ${sshEnvironmentTarget(sshTarget)}`}
                    data-testid={testIdFor.projectEnvironmentBadge(project.id)}
                  >
                    SSH
                  </span>
                ) : null}
              </span>

              {/* 4. Status counters */}
              <StatusCounts counts={countStatuses(sessions)} titled={false} />

              {/* 5. Second line: branch outside the main ones */}
              <ProjectBranchLine projectId={project.id} branches={branches} />
            </button>

            {/* Row action 1: New session */}
            <button
              type="button"
              aria-label={`New session in ${project.name}`}
              title="New session"
              tabIndex={projectTabIndex(`new:${project.id}`)}
              data-project-stop={`new:${project.id}`}
              onClick={() => void onCreateChat(project.id)}
              onContextMenu={(event) => {
                event.preventDefault()
                event.stopPropagation()
                openNewChatMenu(project.id, event.clientX, event.clientY)
              }}
              onKeyDown={(event) => {
                if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) {
                  event.preventDefault()
                  event.stopPropagation()
                  const rect = event.currentTarget.getBoundingClientRect()
                  openNewChatMenu(project.id, rect.left, rect.bottom)
                }
              }}
              data-testid={TEST_ID.newChatButton}
              className="nk-project-row-action nk-icon-btn flex size-8 shrink-0 items-center justify-center rounded-lg bg-transparent text-ink-muted transition-colors duration-fast ease-standard"
              style={{
                width: 32,
                height: 32,
                minWidth: 32,
                flex: 'none',
                border: 0,
                borderRadius: 8,
              }}
            >
              <svg
                width="16"
                height="16"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
                <path d="M12 7v6M9 10h6" />
              </svg>
            </button>

            {/* Row action 2: File tree */}
            <button
              type="button"
              aria-label={
                fileTreeEnabled
                  ? `Open file tree of ${project.name}`
                  : `File tree of ${project.name}`
              }
              title="File tree"
              tabIndex={projectTabIndex(`files:${project.id}`)}
              data-project-stop={`files:${project.id}`}
              disabled={!fileTreeEnabled}
              onClick={(event) => {
                event.stopPropagation()
                if (!fileTreeEnabled) {
                  return
                }
                onOpenProjectFiles(project.id)
              }}
              data-testid={testIdFor.projectFiles(project.id)}
              className="nk-project-row-action nk-icon-btn flex size-8 shrink-0 items-center justify-center rounded-lg bg-transparent text-ink-muted transition-colors duration-fast ease-standard disabled:cursor-default disabled:opacity-40"
              style={{
                width: 32,
                height: 32,
                minWidth: 32,
                flex: 'none',
                border: 0,
                borderRadius: 8,
              }}
            >
              <svg
                width="16"
                height="16"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M5 12h14M13 6l6 6-6 6" />
              </svg>
            </button>
          </div>

          {isExpanded ? (
            <div>
              {chats.length > 0 ? (
                <div className="nk-recent-sessions-heading">Recent sessions</div>
              ) : null}
              <div className="nk-project-sessions" data-testid={testIdFor.projectChats(project.id)}>
                {chats.length > 0 ? (
                  <ul className="nk-project-session-list">
                    {sessions.map((item) => (
                      <li key={item.chat.id}>{renderSession(item)}</li>
                    ))}
                  </ul>
                ) : null}
                <button
                  type="button"
                  aria-label={`New session in ${project.name}`}
                  tabIndex={-1}
                  data-project-stop={`project:${project.id}`}
                  onClick={() => void onCreateChat(project.id)}
                  onContextMenu={(event) => {
                    event.preventDefault()
                    event.stopPropagation()
                    openNewChatMenu(project.id, event.clientX, event.clientY)
                  }}
                  onKeyDown={(event) => {
                    if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) {
                      event.preventDefault()
                      event.stopPropagation()
                      const rect = event.currentTarget.getBoundingClientRect()
                      openNewChatMenu(project.id, rect.left, rect.bottom)
                    }
                  }}
                  className="nk-new-session-action nk-icon-btn"
                >
                  <svg
                    width="18"
                    height="18"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    aria-hidden="true"
                  >
                    <path d="M12 5v14M5 12h14" />
                  </svg>
                  <span>New session</span>
                </button>
              </div>
            </div>
          ) : null}
        </section>
      </li>
    )
  }

  function renderProjectList(): React.ReactNode {
    if (projectSections.length === 0) return projects.map(renderProject)
    return projectSections.map(({ section, title, members }) => {
      const collapsed = collapsedProjectSections.has(section)
      return (
        <li key={`section-${section}`} className="nk-project-group">
          <button
            type="button"
            className="nk-project-group-heading"
            aria-expanded={!collapsed}
            tabIndex={projectTabIndex(`section:${section}`)}
            data-project-section={section}
            data-project-stop={`section:${section}`}
            data-testid={testIdFor.projectSection(section)}
            onClick={() => onToggleProjectSection?.(section)}
          >
            <SectionChevron open={!collapsed} />
            <span>{title}</span>
            <span className="nk-project-group-count">{members.length}</span>
          </button>
          {collapsed ? null : (
            <ul className="nk-project-group-list" aria-label={title}>
              {members.map(renderProject)}
            </ul>
          )}
        </li>
      )
    })
  }

  return (
    <div className="nk-projects-pane flex h-full min-h-0 w-full flex-col bg-panel">
      <NoticeBanner notice={notice} />

      {/* Header (spec §3): Segmented control on left, Add project on right */}
      <div
        className="nk-sidebar-header flex shrink-0 items-center justify-between"
        style={{ padding: '16px 14px 8px 20px' }}
      >
        {/* biome-ignore lint/a11y/useSemanticElements: spec §3.1 requires role="group" and aria-label="Sidebar view" */}
        <div
          role="group"
          aria-label="Sidebar view"
          style={{
            display: 'flex',
            gap: 2,
            padding: 2,
            borderRadius: floating ? 8 : 0,
            border: '1px solid var(--color-edge)',
            backgroundColor: 'var(--color-dialog)',
          }}
        >
          <button
            type="button"
            aria-pressed={sidebarView === 'projects'}
            onClick={() => setSidebarView('projects')}
            data-testid={TEST_ID.projectsHeader}
            style={{
              height: 26,
              padding: '0 10px',
              gap: 6,
              border: 0,
              borderRadius: 6,
              fontSize: 12,
              fontWeight: 600,
              display: 'flex',
              alignItems: 'center',
              backgroundColor: sidebarView === 'projects' ? 'var(--color-selected)' : 'transparent',
              color:
                sidebarView === 'projects' ? 'var(--color-switch-knob)' : 'var(--color-ink-muted)',
              cursor: 'pointer',
            }}
          >
            Projects
          </button>
          <button
            ref={sessionsViewRef}
            type="button"
            aria-pressed={sidebarView === 'sessions'}
            onClick={() => setSidebarView('sessions')}
            style={{
              height: 26,
              padding: '0 10px',
              gap: 6,
              border: 0,
              borderRadius: 6,
              fontSize: 12,
              fontWeight: 600,
              display: 'flex',
              alignItems: 'center',
              backgroundColor: sidebarView === 'sessions' ? 'var(--color-selected)' : 'transparent',
              color:
                sidebarView === 'sessions' ? 'var(--color-switch-knob)' : 'var(--color-ink-muted)',
              cursor: 'pointer',
            }}
          >
            <span>Sessions</span>
            <span
              style={{
                fontFamily: 'var(--font-mono)',
                fontSize: 11,
                fontWeight: 500,
                // Muted ink falls below 4.5:1 on the selected background.
                color:
                  sidebarView === 'sessions'
                    ? 'var(--color-ink-secondary)'
                    : 'var(--color-ink-muted)',
              }}
            >
              {shownSessions.length}
            </span>
          </button>
        </div>

        {sidebarView === 'projects' ? (
          <div className="nk-header-actions">
            {expandedProjectIds.size > 0 ? (
              <button
                type="button"
                className="nk-collapse-all nk-icon-btn"
                aria-label="Collapse all projects"
                onClick={() => setExpandedProjectIds(new Set())}
              >
                <svg
                  width="16"
                  height="16"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M7 20l5-5 5 5M7 4l5 5 5-5" />
                </svg>
              </button>
            ) : null}
            <button
              type="button"
              className="nk-add-project nk-icon-btn flex size-8 shrink-0 items-center justify-center bg-transparent transition-colors duration-fast ease-standard"
              style={{
                width: 32,
                height: 32,
                borderRadius: 8,
                border: '1px solid var(--color-edge)',
                color: 'var(--color-ink-secondary)',
              }}
              data-testid={TEST_ID.addProjectButton}
              aria-label="Add project"
              title="Add Project"
              onClick={onAddProject}
            >
              <svg
                width="16"
                height="16"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                aria-hidden="true"
              >
                <path d="M12 5v14M5 12h14" />
              </svg>
            </button>
          </div>
        ) : null}
      </div>

      {/* Scrollable list (spec §4 & §5) */}
      <section
        aria-label="Projects"
        tabIndex={-1}
        ref={listRef}
        data-testid={TEST_ID.projectListArea}
        className="min-h-0 flex-1 overflow-y-auto"
        onFocus={(event) => {
          const wrapper = event.target.closest('.nk-session-wrapper')
          const chatId = wrapper?.querySelector<HTMLElement>('[data-chat-id]')?.dataset.chatId
          rememberStop(event.target, chatId)
          if (chatId === undefined) return
          focusedSessionRef.current = {
            chatId,
            onTile: event.target.dataset.chatId !== undefined,
          }
        }}
        onBlur={() => {
          focusedSessionRef.current = null
        }}
        onContextMenu={(event) => {
          if (sidebarView !== 'projects') return
          if (event.target instanceof Element && event.target.closest('li')) return
          event.preventDefault()
          event.currentTarget.focus()
          openContextMenu(null, event.clientX, event.clientY)
        }}
        onKeyDown={(event) => {
          if (sidebarView !== 'projects') return
          if (event.target !== event.currentTarget) return
          if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) {
            event.preventDefault()
            const rect = event.currentTarget.getBoundingClientRect()
            openContextMenu(null, rect.left, rect.top)
          }
        }}
      >
        {sidebarView === 'projects' ? (
          /* Projects view (spec §4) */
          <ul
            aria-describedby={projects.length === 0 ? undefined : projectKeysId}
            onKeyDown={moveInProjects}
            style={{
              listStyle: 'none',
              margin: 0,
              padding: '4px 10px 12px 10px',
              display: 'flex',
              flexDirection: 'column',
              gap: 0,
            }}
            data-testid={TEST_ID.projectList}
          >
            {projects.length === 0 ? (
              <p
                style={{ padding: '4px 12px', fontSize: 12, color: 'var(--color-ink-muted)' }}
                data-testid={TEST_ID.emptyProjectList}
              >
                No projects yet. Add a project to start working.
              </p>
            ) : (
              renderProjectList()
            )}
          </ul>
        ) : (
          // biome-ignore lint/a11y/noStaticElementInteractions: moves focus between the tile buttons inside
          <div
            onKeyDown={moveBetweenTiles}
            style={{ padding: hiddenSessions.length > 0 ? '4px 10px 0' : '4px 10px 12px 10px' }}
          >
            {allSessions.length === 0 ? (
              <p style={{ padding: '4px 12px', fontSize: 12, color: 'var(--color-ink-muted)' }}>
                No active sessions
              </p>
            ) : (
              // Keep the source order (spec left-panel Behaviour). Sorting by
              // status moved a tile the moment selecting it cleared its
              // attention badge, so a waiting session dropped to the bottom.
              <ul className="nk-session-groups" data-groups={sessionGroups}>
                {shownSessions.length === 0 ? (
                  <li className="nk-all-hidden">All sessions are hidden</li>
                ) : (
                  renderSessionGroups(shownSessions)
                )}
                {renderHiddenSessions()}
              </ul>
            )}
          </div>
        )}
      </section>

      <p id={projectKeysId} hidden>
        Up and Down move between rows. Right expands a project, then reaches its New session and
        File tree buttons. Left goes back and collapses. Delete closes a session.
      </p>

      {/* Footer (spec §6) */}
      {children ? (
        children
      ) : (
        <div style={{ padding: '8px 10px', borderTop: '1px solid var(--color-edge)' }}>
          <button
            type="button"
            className="nk-app-settings nk-icon-btn"
            aria-label="App Settings"
            title="App Settings"
            data-testid={TEST_ID.appSettingsButton}
            onClick={() => onOpenAppSettings?.()}
            style={{
              height: 44,
              width: '100%',
              padding: '0 12px',
              gap: 10,
              border: 0,
              borderRadius: 8,
              background: 'transparent',
              fontSize: 13,
              color: 'var(--color-ink-muted)',
              display: 'flex',
              alignItems: 'center',
              cursor: 'pointer',
            }}
          >
            <Icon.settings size={16} aria-hidden strokeWidth={1.8} />
            <span>App settings</span>
          </button>
        </div>
      )}

      {/* Context Menus */}
      {contextMenu?.projectId === null ? (
        <ProjectsContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          onClose={() => setContextMenu(null)}
          onAddProject={() => {
            setContextMenu(null)
            onAddProject()
          }}
        />
      ) : contextMenu !== null ? (
        <ContextMenuOverlay
          state={contextMenu}
          projectName={projects.find((project) => project.id === contextMenu.projectId)?.name ?? ''}
          favorite={favoriteProjectIds.has(contextMenu.projectId)}
          onClose={() => setContextMenu(null)}
          onToggleFavorite={
            onToggleFavoriteProject === undefined
              ? undefined
              : (projectId) => {
                  setContextMenu(null)
                  onToggleFavoriteProject(projectId)
                }
          }
          onRemoveProject={(projectId) => {
            setContextMenu(null)
            onRemoveProject(projectId)
          }}
          onOpenInFileExplorer={(projectId) => {
            setContextMenu(null)
            onOpenInFileExplorer(projectId)
          }}
          onCopyProjectPath={(projectId) => {
            setContextMenu(null)
            onCopyProjectPath(projectId)
          }}
          onOpenProjectSettings={(projectId) => {
            setContextMenu(null)
            onOpenProjectSettings(projectId)
          }}
          onOpenProject={(projectId) => {
            setContextMenu(null)
            onSelectProject(projectId)
          }}
        />
      ) : null}

      {newChatMenu !== null ? (
        <NewChatAgentMenu
          state={newChatMenu}
          loadProfiles={loadAgentProfiles}
          onCreateChat={onCreateAgentChat}
          onConfigureAgents={onConfigureAgents}
          onClose={() => setNewChatMenu(null)}
        />
      ) : null}

      {sessionMenu !== null ? (
        <SessionContextMenu
          state={sessionMenu}
          onRename={onRenameChat === undefined ? undefined : startRename}
          onSetHidden={onSetChatHidden}
          onCloseChat={onRequestCloseChat}
          onClose={() => setSessionMenu(null)}
        />
      ) : null}
    </div>
  )
}

function ProjectsContextMenu({
  x,
  y,
  onClose,
  onAddProject,
}: {
  x: number
  y: number
  onClose: () => void
  onAddProject: () => void
}): React.JSX.Element {
  const menuRef = useRef<HTMLDivElement>(null)
  const actionRef = useRef<HTMLButtonElement>(null)
  const position = clampMenuPosition(x, y, { menuWidth: 160, menuHeight: 40 })

  useLayoutEffect(() => {
    const opener = document.activeElement
    actionRef.current?.focus()
    return () => {
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus()
    }
  }, [])

  useLayoutEffect(() => {
    const menu = menuRef.current
    if (!menu) return
    const rect = menu.getBoundingClientRect()
    if (rect.width > 0 && rect.height > 0) {
      const refined = clampMenuPosition(x, y, { menuWidth: rect.width, menuHeight: rect.height })
      menu.style.left = `${refined.left}px`
      menu.style.top = `${refined.top}px`
    }
  }, [x, y])

  return createPortal(
    <div
      role="menu"
      aria-label="Projects"
      className="fixed inset-0 z-40"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
      onKeyDown={(event) => {
        if (event.key === 'Tab') onClose()
        if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) event.preventDefault()
      }}
      onContextMenu={(event) => {
        event.preventDefault()
        onClose()
      }}
    >
      <div
        ref={menuRef}
        className="absolute min-w-40 rounded-md border border-edge bg-panel py-1 shadow-lg"
        style={position}
      >
        <button
          ref={actionRef}
          type="button"
          role="menuitem"
          className="block w-full px-3 py-1.5 text-left text-xs text-ink-secondary hover:bg-highlight hover:text-ink whitespace-nowrap"
          onClick={onAddProject}
        >
          Add Project
        </button>
      </div>
    </div>,
    document.body,
  )
}

function ContextMenuOverlay({
  state,
  projectName,
  favorite,
  onClose,
  onToggleFavorite,
  onRemoveProject,
  onOpenInFileExplorer,
  onCopyProjectPath,
  onOpenProjectSettings,
  onOpenProject,
}: {
  state: ContextMenuState & { projectId: string }
  projectName: string
  favorite: boolean
  onClose: () => void
  onToggleFavorite?: (projectId: string) => void
  onRemoveProject: (projectId: string) => void
  onOpenInFileExplorer: (projectId: string) => void
  onCopyProjectPath: (projectId: string) => void
  onOpenProjectSettings: (projectId: string) => void
  onOpenProject: (projectId: string) => void
}): React.JSX.Element {
  const menuRef = useRef<HTMLDivElement>(null)
  const position = clampMenuPosition(state.x, state.y, { menuWidth: 180, menuHeight: 190 })

  useLayoutEffect(() => {
    const menu = menuRef.current
    if (!menu) return
    const rect = menu.getBoundingClientRect()
    if (rect.width > 0 && rect.height > 0) {
      const refined = clampMenuPosition(state.x, state.y, {
        menuWidth: rect.width,
        menuHeight: rect.height,
      })
      menu.style.left = `${refined.left}px`
      menu.style.top = `${refined.top}px`
    }
  }, [state.x, state.y])

  return createPortal(
    <div
      role="menu"
      aria-label={`Project ${projectName}`}
      className="fixed inset-0 z-40"
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          onClose()
        }
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          onClose()
        }
      }}
      onContextMenu={(event) => {
        event.preventDefault()
        onClose()
      }}
    >
      <div
        ref={menuRef}
        className="absolute min-w-40 rounded-md border border-edge bg-panel py-1 shadow-lg"
        style={position}
        data-testid={TEST_ID.projectContextMenu}
      >
        <button
          type="button"
          role="menuitem"
          className="block w-full px-3 py-1.5 text-left text-xs text-ink-secondary hover:bg-highlight hover:text-ink whitespace-nowrap"
          onClick={() => onOpenInFileExplorer(state.projectId)}
        >
          Open in file explorer
        </button>
        <button
          type="button"
          role="menuitem"
          className="block w-full px-3 py-1.5 text-left text-xs text-ink-secondary hover:bg-highlight hover:text-ink whitespace-nowrap"
          onClick={() => onCopyProjectPath(state.projectId)}
        >
          Copy project path
        </button>
        <button
          type="button"
          role="menuitem"
          className="block w-full px-3 py-1.5 text-left text-xs text-ink-secondary hover:bg-highlight hover:text-ink whitespace-nowrap"
          onClick={() => onOpenProject(state.projectId)}
        >
          Open project tasks
        </button>
        <button
          type="button"
          role="menuitem"
          className="block w-full px-3 py-1.5 text-left text-xs text-ink-secondary hover:bg-highlight hover:text-ink whitespace-nowrap"
          onClick={() => onOpenProjectSettings(state.projectId)}
        >
          Project Settings
        </button>
        {onToggleFavorite !== undefined ? (
          <>
            <hr className="my-1 border-edge" />
            <button
              type="button"
              role="menuitem"
              className="block w-full px-3 py-1.5 text-left text-xs text-ink-secondary hover:bg-highlight hover:text-ink whitespace-nowrap"
              data-testid={testIdFor.toggleFavoriteProject(state.projectId)}
              onClick={() => onToggleFavorite(state.projectId)}
            >
              {favorite ? 'Remove from favorites' : 'Add to favorites'}
            </button>
          </>
        ) : null}
        <hr className="my-1 border-edge" />
        <button
          type="button"
          role="menuitem"
          className="block w-full px-3 py-1.5 text-left text-xs text-error hover:bg-error/10 whitespace-nowrap"
          data-testid={testIdFor.removeProject(state.projectId)}
          aria-label={`Remove Project ${projectName}`}
          onClick={() => onRemoveProject(state.projectId)}
        >
          Remove Project
        </button>
      </div>
    </div>,
    document.body,
  )
}

type AgentProfilesPhase = 'loading' | 'ready' | 'error'

/** Loads a project's agent profiles for a menu. */
function useAgentProfiles(
  projectId: string,
  loadProfiles: (projectId: string) => Promise<AgentProfilesDocument>,
): { phase: AgentProfilesPhase; profiles: AgentProfile[] } {
  const [phase, setPhase] = useState<AgentProfilesPhase>('loading')
  const [profiles, setProfiles] = useState<AgentProfile[]>([])
  useEffect(() => {
    let active = true
    void loadProfiles(projectId)
      .then((document) => {
        if (!active) {
          return
        }
        setProfiles(document.profiles)
        setPhase('ready')
      })
      .catch(() => {
        if (!active) {
          return
        }
        setPhase('error')
      })
    return () => {
      active = false
    }
  }, [loadProfiles, projectId])
  return { phase, profiles }
}

function SessionContextMenu({
  state,
  onRename,
  onSetHidden,
  onCloseChat,
  onClose,
}: {
  state: SessionMenuState
  onRename?: (chatId: string) => void
  onSetHidden?: (chatId: string, hidden: boolean) => void
  onCloseChat?: (chatId: string) => void
  onClose: () => void
}): React.JSX.Element {
  const menuRef = useRef<HTMLDivElement>(null)
  const firstActionRef = useRef<HTMLButtonElement>(null)
  const position = clampMenuPosition(state.x, state.y, { menuWidth: 200, menuHeight: 100 })

  // Not a layout effect: React drops focus events while it commits, and the
  // list must learn that its tile has focus again to move it after hiding.
  useEffect(() => {
    const opener = document.activeElement
    firstActionRef.current?.focus()
    return () => {
      // An action may have moved focus already, for example to a dialog.
      const free = document.activeElement === document.body
      if (free && opener instanceof HTMLElement && opener.isConnected) opener.focus()
    }
  }, [])

  useLayoutEffect(() => {
    const menu = menuRef.current
    if (!menu) return
    const rect = menu.getBoundingClientRect()
    if (rect.width > 0 && rect.height > 0) {
      const refined = clampMenuPosition(state.x, state.y, {
        menuWidth: rect.width,
        menuHeight: rect.height,
      })
      menu.style.left = `${refined.left}px`
      menu.style.top = `${refined.top}px`
    }
  }, [state.x, state.y])

  const itemClass =
    'block w-full px-3 py-1.5 text-left text-xs text-ink-secondary hover:bg-highlight hover:text-ink whitespace-nowrap'

  return createPortal(
    <div
      role="menu"
      aria-label={`Session ${state.label}`}
      className="no-drag fixed inset-0 z-40"
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          onClose()
        }
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          onClose()
        }
      }}
      onContextMenu={(event) => {
        event.preventDefault()
        onClose()
      }}
    >
      <div
        ref={menuRef}
        className="absolute min-w-40 rounded-md border border-edge bg-panel py-1 shadow-lg"
        style={position}
        data-testid={TEST_ID.sessionContextMenu}
      >
        {onRename !== undefined ? (
          <button
            ref={firstActionRef}
            type="button"
            role="menuitem"
            className={itemClass}
            onClick={() => {
              onClose()
              onRename(state.chatId)
            }}
          >
            Rename session
          </button>
        ) : null}
        {onSetHidden !== undefined ? (
          <button
            ref={onRename === undefined ? firstActionRef : undefined}
            type="button"
            role="menuitem"
            className={itemClass}
            onClick={() => {
              onClose()
              onSetHidden(state.chatId, !state.hidden)
            }}
          >
            {state.hidden ? 'Show session' : 'Hide session'}
          </button>
        ) : null}
        {onCloseChat !== undefined ? (
          <button
            ref={onRename === undefined && onSetHidden === undefined ? firstActionRef : undefined}
            type="button"
            role="menuitem"
            className={itemClass}
            onClick={() => {
              onClose()
              onCloseChat(state.chatId)
            }}
          >
            Close session
          </button>
        ) : null}
      </div>
    </div>,
    document.body,
  )
}

export function NewChatAgentMenu({
  state,
  loadProfiles,
  onCreateChat,
  onConfigureAgents,
  onClose,
}: {
  state: NewChatMenuState
  loadProfiles: (projectId: string) => Promise<AgentProfilesDocument>
  onCreateChat: (projectId: string, profileId: string) => Promise<boolean>
  onConfigureAgents: (projectId: string) => void
  onClose: () => void
}): React.JSX.Element {
  const { phase, profiles } = useAgentProfiles(state.projectId, loadProfiles)
  const menuRef = useRef<HTMLDivElement>(null)
  // Read while rendering: an effect that runs twice would see the menu itself.
  const [opener] = useState(() => document.activeElement)
  const escaped = useRef(false)
  /** A press made in the open menu, not the one that opened it. */
  const pressed = useRef(false)
  const position = clampMenuPosition(state.x, state.y, { menuWidth: 180, menuHeight: 160 })

  useLayoutEffect(() => {
    void phase
    void profiles.length
    const menu = menuRef.current
    if (!menu) return
    const rect = menu.getBoundingClientRect()
    if (rect.width > 0 && rect.height > 0) {
      const refined = clampMenuPosition(state.x, state.y, {
        menuWidth: rect.width,
        menuHeight: rect.height,
      })
      menu.style.left = `${refined.left}px`
      menu.style.top = `${refined.top}px`
    }
  }, [state.x, state.y, phase, profiles.length])

  // Without an active row the menu itself has the focus, so Escape reaches it.
  useEffect(() => {
    const menu = menuRef.current
    const first =
      phase === 'ready'
        ? menu?.querySelector<HTMLButtonElement>('[role="menuitem"]:not(:disabled)')
        : null
    ;(first ?? menu)?.focus()
  }, [phase])

  useEffect(
    () => () => {
      // Only Escape: after a choice a held Enter would press the opener again.
      if (escaped.current && opener instanceof HTMLElement && opener.isConnected) opener.focus()
    },
    [opener],
  )

  const itemClass =
    'block w-full px-3 py-1.5 text-left text-xs text-ink-secondary hover:bg-highlight hover:text-ink focus-visible:bg-highlight focus-visible:text-ink whitespace-nowrap'

  return createPortal(
    <div
      role="menu"
      aria-label="New session with agent"
      className="no-drag fixed inset-0 z-40"
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          onClose()
        }
      }}
      onPointerDown={() => {
        pressed.current = true
      }}
      onKeyDown={(event) => {
        if (!event.repeat) pressed.current = true
        if (event.key === 'Escape') {
          escaped.current = true
          onClose()
        }
      }}
      onContextMenu={(event) => {
        event.preventDefault()
        // Windows sends this event when the Menu key goes up, so the key that
        // opened the menu would close it through the focused row.
        if (event.target !== event.currentTarget && !pressed.current) return
        onClose()
      }}
    >
      <div
        ref={menuRef}
        tabIndex={-1}
        className="absolute min-w-40 outline-none rounded-md border border-edge bg-panel py-1 shadow-lg"
        style={position}
        data-testid={TEST_ID.newChatAgentMenu}
      >
        {phase === 'loading' ? (
          <p
            className="px-3 py-1.5 text-xs text-ink-muted whitespace-nowrap"
            data-testid={TEST_ID.newChatAgentMenuLoading}
          >
            Loading…
          </p>
        ) : null}
        {phase === 'error' ? (
          <p
            className="px-3 py-1.5 text-xs text-ink-muted whitespace-nowrap"
            data-testid={TEST_ID.newChatAgentMenuError}
          >
            Failed to load agent profiles.
          </p>
        ) : null}
        {phase === 'ready' ? (
          <>
            {profiles.length === 0 ? (
              <button
                type="button"
                role="menuitem"
                disabled
                className="block w-full px-3 py-1.5 text-left text-xs text-ink-muted whitespace-nowrap"
              >
                No AI profiles selected
              </button>
            ) : null}
            {profiles.map((profile) => (
              <button
                key={profile.id}
                type="button"
                role="menuitem"
                className={itemClass}
                data-testid={testIdFor.newChatAgentProfile(profile.id)}
                onClick={() => {
                  onClose()
                  void onCreateChat(state.projectId, profile.id)
                }}
              >
                <span className="flex items-center gap-2">
                  <ProgramMark executable={profile.executable} />
                  {profile.name}
                </span>
              </button>
            ))}
            <div className="my-1 border-t border-edge" />
            <button
              type="button"
              role="menuitem"
              className={itemClass}
              data-testid={TEST_ID.newChatAgentConfigure}
              onClick={() => {
                onClose()
                onConfigureAgents(state.projectId)
              }}
            >
              Choose AI profiles…
            </button>
          </>
        ) : null}
      </div>
    </div>,
    document.body,
  )
}
