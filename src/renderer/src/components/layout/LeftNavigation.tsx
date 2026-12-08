import type {
  AgentProfile,
  AgentProfilesDocument,
  AppApi,
  ChatInfo,
  SessionStatus,
  SessionTaskProgress,
} from '@shared/ipc-contract'
import { parseAppErrorPayload } from '@shared/ipc-error'
import { projectEnvironment, sshEnvironmentTarget } from '@shared/project-environment'
import type React from 'react'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useShallow } from 'zustand/react/shallow'
import { useContextUsage } from '../../hooks/app/useContextUsage'
import { errorMessage } from '../../lib/app-error-message'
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
import { ProjectGitLabel } from './ProjectGitLabel'
import { SessionTile, type SessionTileRename } from './SessionTile'
import './LeftNavigation.css'

export type SidebarView = 'projects' | 'sessions'

export interface LeftNavigationProps {
  projectNamesUppercase?: boolean
  showProjectIcons?: boolean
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
  onRequestCloseChat?: (chatId: string) => void
  /**
   * Stores a manual session name; null clears it (spec session-titles).
   * Rejects with the typed IPC error, which the rename editor shows.
   */
  onRenameChat?: (chatId: string, name: string | null) => Promise<void>
  onOpenAppSettings?: (options?: { scrollToUpdate?: boolean }) => void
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
  projectId: string
  chatId: string
  label: string
  /** Sessions view tiles keep the project actions; project-tree tiles only rename. */
  flat: boolean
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

function resolveChatStatus(
  chat: ChatInfo,
  sessionStatuses: Record<string, SessionStatus> | undefined,
  activity: ReadonlySet<string> | undefined,
  badgeVisible: boolean,
): SessionStatus {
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
  projectNamesUppercase = true,
  showProjectIcons = true,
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
  onOpenProjectFiles,
  fileTreeEnabled = true,
  onOpenProjectSettings,
  onCreateChat,
  onCreateAgentChat,
  loadAgentProfiles,
  onConfigureAgents,
  onOpenInFileExplorer,
  onRequestCloseChat,
  onRenameChat,
  onOpenAppSettings,
  notice,
  children,
  app,
}: LeftNavigationProps): React.JSX.Element {
  const { projects, projectColors, expandedProjectIds, selectedProjectId, setExpandedProjectIds } =
    useProjectStore(
      useShallow((state) => ({
        setExpandedProjectIds: state.setExpandedProjectIds,
        projects: state.projects,
        projectColors: state.projectColors,
        expandedProjectIds: state.expandedProjectIds,
        selectedProjectId: state.selectedProjectId,
      })),
    )
  const { chatsByProject, selectedChatId, attention, activity, terminalTitles } = useChatStore(
    useShallow((state) => ({
      chatsByProject: state.chatsByProject,
      selectedChatId: state.selectedChatId,
      attention: state.chatAttention,
      activity: state.chatActivity,
      terminalTitles: state.chatTerminalTitles,
    })),
  )
  const [renaming, setRenaming] = useState<RenameState | null>(null)
  const renameSaveTokenRef = useRef(0)
  const sessionTasks = useSessionTasks()
  const contextUsageVisible = useSettingsStore((state) => state.contextUsageVisible)
  const sshTileTemplate = useSettingsStore((state) => state.sshTileTemplate)
  // Keep polling while the count is hidden so main can maintain session claims.
  const contextUsage = useContextUsage(app)
  const [sidebarView, setSidebarView] = useState<SidebarView>('projects')
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null)
  const [newChatMenu, setNewChatMenu] = useState<NewChatMenuState | null>(null)
  const [sessionMenu, setSessionMenu] = useState<SessionMenuState | null>(null)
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

  const totalSessionCount = useMemo(() => {
    let count = 0
    for (const project of projects) {
      count += (chatsByProject[project.id] ?? []).length
    }
    return count
  }, [projects, chatsByProject])

  // Flat list of sessions from all projects for the Sessions view
  const allSessions = useMemo(() => {
    const list: Array<{
      project: (typeof projects)[number]
      chat: ChatInfo
      status: SessionStatus
      task?: SessionTaskProgress
      label: string
      taskHint?: string
      terminalHint?: string
      projectColor: string
      initials: string
      folderName: string
      environment: ReturnType<typeof projectEnvironment>
      isChatSelected: boolean
    }> = []

    for (const project of projects) {
      const chats = chatsByProject[project.id] ?? []
      const projectColor = getProjectColor(project, projectColors?.[project.id])
      const initials = getProjectInitials(project.name)
      const environment = projectEnvironment(project.path)
      const folderName =
        project.path.replace(/\\/g, '/').split('/').filter(Boolean).pop() || project.name

      for (const chat of chats) {
        const isChatSelected = chat.id === selectedChatId && project.id === selectedProjectId
        const attentionState = attention[chat.id]
        const badgeVisible =
          attentionState !== undefined &&
          (isChatSelected ? attentionActiveIndicatorEnabled : attentionBadgeEnabled)

        const task = sessionTasks?.[chat.id]
        const status = resolveChatStatus(chat, sessionStatuses, activity, badgeVisible)
        const { label, taskHint, terminalHint } = resolveChatLabel(chat, terminalTitles[chat.id])

        list.push({
          project,
          chat,
          status,
          task,
          label,
          taskHint,
          terminalHint,
          projectColor,
          initials,
          folderName,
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
    attentionActiveIndicatorEnabled,
    attentionBadgeEnabled,
    sessionStatuses,
    sessionTasks,
    terminalTitles,
  ])

  function openSessionMenu(
    item: (typeof allSessions)[number],
    flat: boolean,
    x: number,
    y: number,
  ): void {
    setContextMenu(null)
    setNewChatMenu(null)
    setSessionMenu({
      projectId: item.project.id,
      chatId: item.chat.id,
      label: item.label,
      flat,
      x,
      y,
    })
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
        folderName={item.folderName}
        projectColor={item.projectColor}
        initials={item.initials}
        environment={item.environment}
        sshTileTemplate={sshTileTemplate}
        status={item.status}
        active={item.isChatSelected && terminalTabActive}
        flat={flat}
        task={item.task}
        contextTokens={contextUsageVisible ? contextUsage[item.chat.id] : undefined}
        attentionVisible={attentionVisible}
        attentionMessage={attentionState?.message}
        recentOutput={activity.has(item.chat.id)}
        onSelect={() => onSelectChat(item.project.id, item.chat.id)}
        onClose={onRequestCloseChat ? () => onRequestCloseChat(item.chat.id) : undefined}
        onOpenContextMenu={
          flat || onRenameChat !== undefined
            ? (x, y) => {
                openSessionMenu(item, flat, x, y)
              }
            : undefined
        }
      />
    )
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
                color: 'var(--color-ink-disabled)',
              }}
            >
              {totalSessionCount}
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
        data-testid={TEST_ID.projectListArea}
        className="min-h-0 flex-1 overflow-y-auto"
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
                style={{ padding: '4px 12px', fontSize: 12, color: 'var(--color-ink-disabled)' }}
                data-testid={TEST_ID.emptyProjectList}
              >
                No projects yet. Add a project to start working.
              </p>
            ) : (
              projects.map((project) => {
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

                let runningCount = 0
                let waitingCount = 0
                for (const chat of chats) {
                  const attentionState = attention[chat.id]
                  const isChatSelected = chat.id === selectedChatId && isSelected
                  const badgeVisible =
                    attentionState !== undefined &&
                    (isChatSelected ? attentionActiveIndicatorEnabled : attentionBadgeEnabled)
                  const st = resolveChatStatus(chat, sessionStatuses, activity, badgeVisible)
                  if (st === 'running') runningCount++
                  if (st === 'waiting') waitingCount++
                }

                return (
                  <li key={project.id} style={{ listStyle: 'none' }}>
                    <section className="nk-project-section" data-expanded={isExpanded}>
                      {/* Project row: 34px, rounded (8px) inset tint when active */}
                      {/* biome-ignore lint/a11y/noStaticElementInteractions: project row wrapper handles context menu and shortcut gestures */}
                      <div
                        className="nk-project-row"
                        data-testid={testIdFor.projectRow(project.id)}
                        data-selected={isSelected ? 'true' : 'false'}
                        onContextMenu={(event) => {
                          event.preventDefault()
                          event.stopPropagation()
                          openContextMenu(project.id, event.clientX, event.clientY)
                        }}
                        onKeyDown={(event) => {
                          if (
                            event.key === 'ContextMenu' ||
                            (event.key === 'F10' && event.shiftKey)
                          ) {
                            event.preventDefault()
                            event.stopPropagation()
                            const rect = event.currentTarget.getBoundingClientRect()
                            openContextMenu(project.id, rect.left, rect.bottom)
                          }
                        }}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: 4,
                          minHeight: 34,
                          height: 34,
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
                          aria-label={
                            isExpanded ? `Collapse ${project.name}` : `Expand ${project.name}`
                          }
                          onClick={() => onToggleProject(project.id)}
                          data-testid={testIdFor.projectToggle(project.id)}
                          style={{
                            flex: '1 1 0%',
                            minWidth: 0,
                            minHeight: 34,
                            height: 34,
                            padding: '0 4px 0 6px',
                            gap: 8,
                            border: 0,
                            borderRadius: 8,
                            background: 'transparent',
                            display: 'flex',
                            alignItems: 'center',
                            textAlign: 'left',
                            color: 'var(--color-ink-secondary)',
                            cursor: 'pointer',
                          }}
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
                          {showProjectIcons ? (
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
                          ) : null}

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
                              minWidth: 0,
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              whiteSpace: 'nowrap',
                              fontFamily: 'var(--font-mono)',
                              fontSize: 13,
                              fontWeight: isExpanded || isSelected ? 700 : 500,
                              color:
                                isExpanded || isSelected
                                  ? 'var(--color-ink)'
                                  : 'var(--color-ink-secondary)',
                              cursor: 'pointer',
                              display: 'inline-flex',
                              alignItems: 'center',
                            }}
                          >
                            <span className="truncate">
                              {projectNamesUppercase ? project.name.toUpperCase() : project.name}
                            </span>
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

                          {isExpanded && app ? (
                            <ProjectGitLabel app={app} projectId={project.id} />
                          ) : null}

                          {/* 5. Status badges (collapsed only) */}
                          {!isExpanded && (runningCount > 0 || waitingCount > 0) ? (
                            <span
                              style={{
                                display: 'flex',
                                gap: 8,
                                fontFamily: 'var(--font-mono)',
                                fontSize: 11,
                                flexShrink: 0,
                              }}
                            >
                              {runningCount > 0 ? (
                                <span style={{ color: 'var(--color-success)' }}>
                                  ● {runningCount}
                                </span>
                              ) : null}
                              {waitingCount > 0 ? (
                                <span style={{ color: 'var(--color-warning)' }}>
                                  ● {waitingCount}
                                </span>
                              ) : null}
                            </span>
                          ) : null}
                        </button>

                        {/* Row action 1: New session */}
                        <button
                          type="button"
                          aria-label={`New session in ${project.name}`}
                          title="New session"
                          onClick={() => void onCreateChat(project.id)}
                          onContextMenu={(event) => {
                            event.preventDefault()
                            event.stopPropagation()
                            openNewChatMenu(project.id, event.clientX, event.clientY)
                          }}
                          onKeyDown={(event) => {
                            if (
                              event.key === 'ContextMenu' ||
                              (event.key === 'F10' && event.shiftKey)
                            ) {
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
                          <div
                            className="nk-project-sessions"
                            data-testid={testIdFor.projectChats(project.id)}
                          >
                            {chats.length > 0 ? (
                              <ul className="nk-project-session-list">
                                {allSessions
                                  .filter((item) => item.project.id === project.id)
                                  .map((item) => (
                                    <li key={item.chat.id}>{renderSession(item)}</li>
                                  ))}
                              </ul>
                            ) : null}
                            <button
                              type="button"
                              aria-label={`New session in ${project.name}`}
                              onClick={() => void onCreateChat(project.id)}
                              onContextMenu={(event) => {
                                event.preventDefault()
                                event.stopPropagation()
                                openNewChatMenu(project.id, event.clientX, event.clientY)
                              }}
                              onKeyDown={(event) => {
                                if (
                                  event.key === 'ContextMenu' ||
                                  (event.key === 'F10' && event.shiftKey)
                                ) {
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
              })
            )}
          </ul>
        ) : (
          <div
            style={{
              padding: '4px 10px 12px 10px',
              display: 'flex',
              flexDirection: 'column',
              gap: 6,
            }}
          >
            {allSessions.length === 0 ? (
              <p style={{ padding: '4px 12px', fontSize: 12, color: 'var(--color-ink-disabled)' }}>
                No active sessions
              </p>
            ) : (
              // Keep the source order (spec left-panel Behaviour). Sorting by
              // status moved a tile the moment selecting it cleared its
              // attention badge, so a waiting session dropped to the bottom.
              allSessions.map((item) => <div key={item.chat.id}>{renderSession(item, true)}</div>)
            )}
          </div>
        )}
      </section>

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
          onClose={() => setContextMenu(null)}
          onRemoveProject={(projectId) => {
            setContextMenu(null)
            onRemoveProject(projectId)
          }}
          onOpenInFileExplorer={(projectId) => {
            setContextMenu(null)
            onOpenInFileExplorer(projectId)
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
          loadProfiles={loadAgentProfiles}
          onCreateChat={onCreateChat}
          onCreateAgentChat={onCreateAgentChat}
          onOpenInFileExplorer={onOpenInFileExplorer}
          onRename={onRenameChat === undefined ? undefined : startRename}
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
  onClose,
  onRemoveProject,
  onOpenInFileExplorer,
  onOpenProjectSettings,
  onOpenProject,
}: {
  state: ContextMenuState & { projectId: string }
  projectName: string
  onClose: () => void
  onRemoveProject: (projectId: string) => void
  onOpenInFileExplorer: (projectId: string) => void
  onOpenProjectSettings: (projectId: string) => void
  onOpenProject: (projectId: string) => void
}): React.JSX.Element {
  const menuRef = useRef<HTMLDivElement>(null)
  const position = clampMenuPosition(state.x, state.y, { menuWidth: 180, menuHeight: 160 })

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

/** Loads a project's agent profiles for a menu; a null project loads nothing. */
function useAgentProfiles(
  projectId: string | null,
  loadProfiles: (projectId: string) => Promise<AgentProfilesDocument>,
): { phase: AgentProfilesPhase; profiles: AgentProfile[] } {
  const [phase, setPhase] = useState<AgentProfilesPhase>(projectId === null ? 'ready' : 'loading')
  const [profiles, setProfiles] = useState<AgentProfile[]>([])
  useEffect(() => {
    if (projectId === null) return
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
  loadProfiles,
  onCreateChat,
  onCreateAgentChat,
  onOpenInFileExplorer,
  onRename,
  onClose,
}: {
  state: SessionMenuState
  loadProfiles: (projectId: string) => Promise<AgentProfilesDocument>
  onCreateChat: (projectId: string) => Promise<boolean>
  onCreateAgentChat: (projectId: string, profileId: string) => Promise<boolean>
  onOpenInFileExplorer: (projectId: string) => void
  onRename?: (chatId: string) => void
  onClose: () => void
}): React.JSX.Element {
  // Project-tree tiles show only Rename, so they load no agent profiles.
  const { phase, profiles } = useAgentProfiles(state.flat ? state.projectId : null, loadProfiles)
  const menuRef = useRef<HTMLDivElement>(null)
  const firstActionRef = useRef<HTMLButtonElement>(null)
  const position = clampMenuPosition(state.x, state.y, { menuWidth: 200, menuHeight: 220 })

  useLayoutEffect(() => {
    const opener = document.activeElement
    firstActionRef.current?.focus()
    return () => {
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus()
    }
  }, [])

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
        {state.flat ? (
          <SessionProjectActions
            state={state}
            phase={phase}
            profiles={profiles}
            itemClass={itemClass}
            firstActionRef={onRename === undefined ? firstActionRef : undefined}
            separatorBefore={onRename !== undefined}
            onCreateChat={onCreateChat}
            onCreateAgentChat={onCreateAgentChat}
            onOpenInFileExplorer={onOpenInFileExplorer}
            onClose={onClose}
          />
        ) : null}
      </div>
    </div>,
    document.body,
  )
}

/** Sessions view tile actions on the session's project (left-panel spec). */
function SessionProjectActions({
  state,
  phase,
  profiles,
  itemClass,
  firstActionRef,
  separatorBefore,
  onCreateChat,
  onCreateAgentChat,
  onOpenInFileExplorer,
  onClose,
}: {
  state: SessionMenuState
  phase: AgentProfilesPhase
  profiles: AgentProfile[]
  itemClass: string
  firstActionRef?: React.RefObject<HTMLButtonElement | null>
  separatorBefore: boolean
  onCreateChat: (projectId: string) => Promise<boolean>
  onCreateAgentChat: (projectId: string, profileId: string) => Promise<boolean>
  onOpenInFileExplorer: (projectId: string) => void
  onClose: () => void
}): React.JSX.Element {
  return (
    <>
      {separatorBefore ? <hr className="my-1 border-edge" /> : null}
      <button
        ref={firstActionRef}
        type="button"
        role="menuitem"
        className={itemClass}
        onClick={() => {
          onClose()
          onOpenInFileExplorer(state.projectId)
        }}
      >
        Open in file explorer
      </button>
      <hr className="my-1 border-edge" />
      <button
        type="button"
        role="menuitem"
        className={itemClass}
        onClick={() => {
          onClose()
          void onCreateChat(state.projectId)
        }}
      >
        Shell
      </button>
      {phase === 'loading' ? (
        <p className="px-3 py-1.5 text-xs text-ink-muted whitespace-nowrap">Loading…</p>
      ) : null}
      {phase === 'error' ? (
        <p className="px-3 py-1.5 text-xs text-ink-muted whitespace-nowrap">
          Failed to load agent profiles.
        </p>
      ) : null}
      {phase === 'ready'
        ? profiles.map((profile) => (
            <button
              key={profile.id}
              type="button"
              role="menuitem"
              className={itemClass}
              onClick={() => {
                onClose()
                void onCreateAgentChat(state.projectId, profile.id)
              }}
            >
              {profile.name}
            </button>
          ))
        : null}
    </>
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

  const itemClass =
    'block w-full px-3 py-1.5 text-left text-xs text-ink-secondary hover:bg-highlight hover:text-ink whitespace-nowrap'

  return createPortal(
    <div
      role="menu"
      aria-label="New chat with agent"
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
        {phase === 'ready' && profiles.length === 0 ? (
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
            Configure agents
          </button>
        ) : null}
        {phase === 'ready' && profiles.length > 0 ? (
          <>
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
                {profile.name}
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
              Add profile…
            </button>
          </>
        ) : null}
      </div>
    </div>,
    document.body,
  )
}
