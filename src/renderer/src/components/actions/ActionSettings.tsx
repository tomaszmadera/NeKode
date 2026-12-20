import type { PluginInfo } from '@shared/contracts/plugins-contract'
import {
  ACTION_FILE_PATH,
  type ActionControl,
  type ActionFileStatus,
  type ActionInput,
  type AppApi,
} from '@shared/ipc-contract'
import { parseAppErrorPayload } from '@shared/ipc-error'
import type React from 'react'
import { useState } from 'react'
import { useMutationGuard } from '../../hooks/useMutationGuard'
import { cn } from '../../lib/cn'
import {
  ACTION_ICON_NAMES,
  ACTION_NONE,
  actionIconGlyph,
  Icon,
  type LucideIcon,
} from '../../lib/icons'
import { getProjectInitials } from '../../lib/project-avatar'
import { TEST_ID } from '../../lib/test-ids'
import { ConfirmDialog } from '../layout/ConfirmDialog'
import { ProjectPluginsSettings, projectScopedPlugins } from '../plugins/ProjectPluginsSettings'
import { AgentProfilesSettings } from '../settings/AgentProfilesSettings'
import { KanbanSettings } from '../settings/KanbanSettings'
import { ProjectAiSettings } from '../settings/ProjectAiSettings'
import { ProjectResumeSettings } from '../settings/ProjectResumeSettings'
import { type SettingsNavItem, SettingsShell } from '../settings/SettingsShell'
import { ShellTab } from '../settings/ShellTab'
import {
  FieldRow,
  GroupBox,
  GroupFooter,
  monoClass,
  PageIntro,
  primaryClass,
  quietClass,
  SectionLabel,
  SettingsGroup,
  SettingsSelect,
  SettingsSwitch,
  StackedRow,
  secondaryClass,
  textClass,
} from '../settings/settings-ui'
import { TaskProgressSettings } from '../settings/TaskProgressSettings'
import { RUN_MODE_LABELS } from './run-mode-labels'

interface Props {
  app: AppApi
  actions: ActionControl[]
  /**
   * Status of this project's `.nekode/actions.json`; an `error` is shown
   * next to the project actions (project-actions-file spec Behaviour 6).
   */
  fileStatus?: ActionFileStatus | null
  projectId: string | null
  /** Project root (Browse fallback when no directory is set yet); null without a project. */
  projectPath: string | null
  onRefresh: () => Promise<void>
  /**
   * Tab selected when the dialog opens (default `shell`). Only a caller that
   * must land on a specific section passes it (e.g. the board's Configure
   * button opening the Kanban tab); every other opener keeps the default.
   */
  initialTab?: SettingsTabId
  onClose: () => void
  onKanbanInvalidate?: (projectId: string | null) => void
  onManageAgents?: () => void
  onManageResumeTemplates?: () => void
  onProjectColorChange?: (projectId: string, color: string | null) => void
  onTaskProgressSaved?: (projectId: string) => void
  /** Shown in the header so the open project stays obvious. */
  projectName?: string | null
  /** Resolved avatar colour (custom or the automatic palette colour). */
  projectColor?: string | null
  libraryRefreshKey?: number
  suspended?: boolean
  /** Live plugin list (App `usePlugins`); a `projectScoped` one adds the Plugins tab. */
  plugins?: PluginInfo[]
}

export type SettingsTabId =
  | 'shell'
  | 'actions'
  | 'kanban'
  | 'workRecord'
  | 'taskProgress'
  | 'agents'
  | 'plugins'

const PROJECT_TABS: Array<{ id: SettingsTabId; label: string; icon: LucideIcon }> = [
  { id: 'shell', label: 'Shell', icon: Icon.terminal },
  { id: 'actions', label: 'Actions', icon: Icon.run },
  { id: 'kanban', label: 'Work items', icon: Icon.kanban },
  { id: 'workRecord', label: 'Work record', icon: Icon.book },
  { id: 'taskProgress', label: 'Step progress', icon: Icon.activity },
  { id: 'agents', label: 'AI profiles', icon: Icon.agent },
  // Shown only when a plugin offers project settings (plugin-system rule 23).
  { id: 'plugins', label: 'Plugins', icon: Icon.plugin },
]

const TAB_TEST_ID: Record<SettingsTabId, string> = {
  shell: TEST_ID.settingsShellTab,
  actions: TEST_ID.settingsActionsTab,
  kanban: TEST_ID.settingsKanbanTab,
  workRecord: TEST_ID.settingsWorkRecordTab,
  taskProgress: TEST_ID.settingsTaskProgressTab,
  agents: TEST_ID.settingsAgentsTab,
  plugins: TEST_ID.settingsPluginsTab,
}

const POWERSHELL_PREFIX = 'powershell -NoProfile -ExecutionPolicy Bypass -File '

function powerShellCommand(command: string): string {
  return POWERSHELL_PREFIX + command
}

function actionCommand(command: string): { command: string; powerShell: boolean } {
  if (command.startsWith(POWERSHELL_PREFIX)) {
    return { command: command.slice(POWERSHELL_PREFIX.length), powerShell: true }
  }
  return { command, powerShell: false }
}

function nextSortOrder(actions: ActionControl[]): number {
  let max = -1
  for (const action of actions) {
    if (action.sortOrder > max) max = action.sortOrder
  }
  return max + 1
}

function emptyInput(projectId: string | null, sortOrder: number): ActionInput {
  return {
    scope: projectId === null ? 'global' : 'project',
    projectId,
    title: '',
    icon: null,
    group: null,
    command: '',
    cwd: null,
    runMode: 'background',
    confirm: false,
    sortOrder,
  }
}

/** Icon picker mode derived from the stored value: a palette name selects
    that preset, any other text is a custom emoji, null is "none". */
function iconModeOf(icon: string | null): string {
  if (icon === null) return ACTION_NONE
  if (actionIconGlyph(icon) !== null) return icon
  return 'custom'
}

/** Icon names rendered for the picker, ordered like the button palette. */
const ICON_OPTIONS: ReadonlyArray<{ value: string; label: string }> = [
  { value: ACTION_NONE, label: 'None' },
  ...ACTION_ICON_NAMES.map((name) => ({ value: name, label: name })),
  { value: 'custom', label: 'Custom (emoji)' },
]

export function ActionSettings({
  app,
  actions,
  fileStatus = null,
  projectId,
  projectPath,
  onRefresh,
  initialTab,
  onClose,
  onKanbanInvalidate,
  onManageAgents,
  onManageResumeTemplates,
  onProjectColorChange,
  onTaskProgressSaved,
  projectName = null,
  projectColor = null,
  libraryRefreshKey,
  suspended = false,
  plugins = [],
}: Props): React.JSX.Element {
  // Tab state is renderer-local (spec project-shell-selection Stage 4): the
  // Shell tab is the default, each tab keeps its own unsaved edits, and an
  // explicit `initialTab` (the board's Configure button) overrides the default
  // for this mount only.
  const [selectedTab, setActiveTab] = useState<SettingsTabId>(initialTab ?? 'shell')
  const [editingId, setEditingId] = useState<string | null>(null)
  const [form, setForm] = useState<ActionInput | null>(null)
  const [runWithPowerShell, setRunWithPowerShell] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [actionToDelete, setActionToDelete] = useState<ActionControl | null>(null)
  const [confirmMove, setConfirmMove] = useState(false)
  const visible = actions.filter(
    (action) => action.scope === 'global' || action.projectId === projectId,
  )
  // Suggestion list for the form's group field: existing names of the actions
  // visible in this project (action-groups spec Behaviour 12).
  const groupNameOptions = [
    ...new Set(visible.map((action) => action.group?.trim() ?? '').filter((name) => name !== '')),
  ].sort()

  const guard = useMutationGuard()
  // A non-null file status marks a local or WSL project, the only kind that
  // can keep its actions in `.nekode/actions.json` (spec Behaviour 1).
  const databaseProjectActions = visible.filter(
    (action) => action.source === 'database' && action.scope === 'project',
  )
  const canMove = projectId !== null && fileStatus !== null && databaseProjectActions.length > 0
  const canCreateFile =
    projectId !== null && fileStatus?.state === 'absent' && databaseProjectActions.length === 0
  const editedAction =
    editingId === null ? undefined : actions.find((action) => action.id === editingId)
  // The form edits a file action, or creates a project action that main
  // writes into the existing file (spec Behaviour 2, 16-17).
  const formTargetsFile =
    editedAction !== undefined
      ? editedAction.source === 'file'
      : form?.scope === 'project' && fileStatus?.state === 'ok'

  /**
   * Reports a failed write. A `conflict` means the file changed on disk: the
   * list reloads so the next attempt uses the current revision (Behaviour 16).
   */
  async function reportWriteError(cause: unknown, fallback: string): Promise<void> {
    const payload = parseAppErrorPayload(cause)
    setError(payload?.message ?? fallback)
    if (payload?.code !== 'conflict') return
    try {
      await onRefresh()
    } catch (refreshCause) {
      setError(parseAppErrorPayload(refreshCause)?.message ?? 'Failed to refresh actions.')
    }
  }

  /** File revision a write carries: the listed one for a file target, none for the database. */
  function fileRevisionFor(
    action: ActionControl | undefined,
    input: ActionInput,
  ): number | undefined {
    if (action !== undefined) return action.source === 'file' ? action.fileRevision : undefined
    if (input.scope !== 'project' || fileStatus?.state !== 'ok') return undefined
    return fileStatus.revision ?? undefined
  }

  function edit(action: ActionControl): void {
    const decoded = actionCommand(action.command)
    setRunWithPowerShell(decoded.powerShell)
    setEditingId(action.id)
    setForm({
      scope: action.scope,
      projectId: action.projectId,
      title: action.title,
      icon: action.icon,
      group: action.group,
      command: decoded.command,
      cwd: action.cwd,
      runMode: action.runMode,
      confirm: action.confirm,
      sortOrder: action.sortOrder,
    })
    setError(null)
  }

  async function save(): Promise<void> {
    // The in-flight check stays before the validation error: while a save is
    // in flight a second activation must return silently, not re-report.
    if (!form || guard.inFlight()) return
    if (!form.title.trim() || !form.command.trim()) {
      setError('Title and command are required.')
      return
    }
    const input = {
      ...form,
      icon: form.icon?.trim() ? form.icon.trim() : null,
      group: form.group?.trim() ? form.group.trim() : null,
      command: runWithPowerShell ? powerShellCommand(form.command) : form.command,
    }
    const fileRevision = fileRevisionFor(editedAction, input)
    await guard.run(async () => {
      try {
        if (editingId) {
          if (fileRevision === undefined) await app.actions.update(editingId, input)
          else await app.actions.update(editingId, input, fileRevision)
        } else if (fileRevision === undefined) await app.actions.create(input)
        else await app.actions.create(input, fileRevision)
      } catch (cause) {
        await reportWriteError(cause, 'Failed to save action.')
        return
      }

      setForm(null)
      setEditingId(null)
      setError(null)

      try {
        await onRefresh()
      } catch (cause) {
        setError(parseAppErrorPayload(cause)?.message ?? 'Failed to refresh actions.')
      }
    })
  }

  async function remove(action: ActionControl): Promise<void> {
    const { id } = action
    await guard.run(async () => {
      try {
        if (action.source === 'file') await app.actions.delete(id, action.fileRevision)
        else await app.actions.delete(id)
      } catch (cause) {
        await reportWriteError(cause, 'Failed to delete action.')
        return
      }
      try {
        await onRefresh()
        if (editingId === id) {
          setForm(null)
          setEditingId(null)
        }
        setError(null)
      } catch (cause) {
        setError(parseAppErrorPayload(cause)?.message ?? 'Failed to refresh actions.')
      }
    })
  }

  /**
   * Copies an action under the same scope with a `copy` title suffix
   * (NEKODE-237). A file action is appended to its `.nekode/actions.json`
   * under the listed revision; a project action without a file follows the
   * same storage rule as Add action. An untrusted file action is never
   * cloned, because creating it would store trust the user has not given.
   */
  async function clone(action: ActionControl): Promise<void> {
    if (action.source === 'file' && !action.trusted) return
    const input: ActionInput = {
      scope: action.scope,
      projectId: action.projectId,
      title: `${action.title} copy`,
      icon: action.icon,
      group: action.group,
      command: action.command,
      cwd: action.cwd,
      runMode: action.runMode,
      confirm: action.confirm,
      sortOrder: nextSortOrder(actions),
    }
    const fileRevision = fileRevisionFor(action.source === 'file' ? action : undefined, input)
    await guard.run(async () => {
      try {
        if (fileRevision === undefined) await app.actions.create(input)
        else await app.actions.create(input, fileRevision)
      } catch (cause) {
        await reportWriteError(cause, 'Failed to clone action.')
        return
      }
      setError(null)
      try {
        await onRefresh()
      } catch (cause) {
        setError(parseAppErrorPayload(cause)?.message ?? 'Failed to refresh actions.')
      }
    })
  }

  /** `Move actions to` / `Create` the project file (spec Behaviour 14-15). */
  async function writeProjectFile(
    write: (projectId: string) => Promise<void>,
    fallback: string,
  ): Promise<void> {
    if (projectId === null) return
    await guard.run(async () => {
      try {
        await write(projectId)
      } catch (cause) {
        await reportWriteError(cause, fallback)
        return
      }
      setError(null)
      try {
        await onRefresh()
      } catch (cause) {
        setError(parseAppErrorPayload(cause)?.message ?? 'Failed to refresh actions.')
      }
    })
  }

  const showPlugins = projectId !== null && projectScopedPlugins(plugins).length > 0
  // The Plugins page disappears with its last projectScoped plugin (e.g. Remove).
  const activeTab = selectedTab === 'plugins' && !showPlugins ? 'shell' : selectedTab
  const navItems: SettingsNavItem[] = PROJECT_TABS.filter(
    (tab) => tab.id !== 'plugins' || showPlugins,
  ).map((tab) => ({
    id: tab.id,
    label: tab.label,
    icon: tab.icon,
    testId: TAB_TEST_ID[tab.id],
    tabDomId: `settings-tab-${tab.id}`,
    panelDomId: `settings-panel-${tab.id}`,
  }))
  const pageLabel = PROJECT_TABS.find((tab) => tab.id === activeTab)?.label ?? 'Shell'
  const initials = projectName ? getProjectInitials(projectName) : ''

  return (
    <SettingsShell
      ariaLabel="Project Settings"
      leading={
        <span
          aria-hidden
          className="flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-[6px] bg-button font-mono text-[10px] font-bold text-ink-secondary"
          style={
            projectColor ? { color: projectColor, backgroundColor: `${projectColor}2e` } : undefined
          }
        >
          {initials}
        </span>
      }
      title={projectName ?? 'Project'}
      titleNote="project settings"
      pageLabel={pageLabel}
      closeLabel="Close settings"
      items={navItems}
      activeId={activeTab}
      onSelect={(id) => setActiveTab(id as SettingsTabId)}
      onClose={onClose}
      suspended={suspended}
      keyboard="window"
    >
      {activeTab === 'shell' ? (
        <ShellTab
          app={app}
          projectId={projectId}
          projectPath={projectPath}
          onProjectColorChange={onProjectColorChange}
        />
      ) : activeTab === 'kanban' ? (
        <div className="flex max-w-[660px] flex-col gap-7">
          <KanbanSettings app={app} projectId={projectId} onInvalidate={onKanbanInvalidate} />
        </div>
      ) : activeTab === 'workRecord' ? (
        <div className="flex max-w-[660px] flex-col gap-7">
          <ProjectResumeSettings
            app={app}
            projectId={projectId}
            onManageTemplates={onManageResumeTemplates}
          />
        </div>
      ) : activeTab === 'taskProgress' ? (
        <TaskProgressSettings app={app} projectId={projectId} onSaved={onTaskProgressSaved} />
      ) : activeTab === 'plugins' && projectId !== null ? (
        <ProjectPluginsSettings
          api={app.plugins}
          ai={app}
          projectId={projectId}
          plugins={plugins}
        />
      ) : activeTab === 'agents' ? (
        <div className="flex max-w-[660px] flex-col gap-7">
          <PageIntro
            title="AI profiles"
            description="Choose which AI profiles this project uses."
          />
          <AgentProfilesSettings
            app={app}
            projectId={projectId}
            onManageAgents={onManageAgents}
            libraryRefreshKey={libraryRefreshKey}
          />
          {projectId !== null ? (
            <ProjectAiSettings key={libraryRefreshKey} app={app} projectId={projectId} />
          ) : null}
        </div>
      ) : (
        <div className="flex max-w-[660px] flex-col gap-7">
          <PageIntro title="Actions" description="Command buttons in this project's toolbar." />
          {form === null ? (
            <>
              <SettingsGroup label="Toolbar actions">
                <SectionLabel
                  title={`Toolbar actions · ${visible.length}`}
                  action={
                    <button
                      type="button"
                      className={secondaryClass}
                      onClick={() => {
                        setEditingId(null)
                        setForm(emptyInput(projectId, nextSortOrder(actions)))
                        setRunWithPowerShell(false)
                        setError(null)
                      }}
                    >
                      <Icon.plus size={14} aria-hidden />
                      Add action
                    </button>
                  }
                />
                {fileStatus?.state === 'error' ? (
                  <p role="alert" className="text-xs text-error">
                    {fileStatus.message}
                  </p>
                ) : null}
                <GroupBox>
                  <ul>
                    {visible.map((action, index) => {
                      const decoded = actionCommand(action.command)
                      const Glyph = actionIconGlyph(action.icon)
                      const mode = RUN_MODE_LABELS[action.runMode]
                      return (
                        <li
                          key={action.id}
                          className={cn(
                            'flex items-center gap-3 px-4 py-3',
                            index > 0 && 'border-t border-edge',
                          )}
                        >
                          <span
                            aria-hidden
                            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[7px] bg-button text-ink-secondary"
                          >
                            {Glyph ? (
                              <Glyph size={14} />
                            ) : action.icon ? (
                              <span className="text-sm">{action.icon}</span>
                            ) : (
                              <Icon.run size={14} />
                            )}
                          </span>
                          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                            <span className="truncate text-[13px] font-semibold text-project-title">
                              {action.title}
                            </span>
                            <code
                              title={action.command}
                              className="truncate font-mono text-xs text-ink-secondary"
                            >
                              {decoded.command}
                            </code>
                            <span className="text-[11px] text-ink-muted">
                              {mode} · {action.scope}
                              {action.group ? ` · Group: ${action.group}` : ''}
                              {action.scope === 'project'
                                ? ` · ${action.source === 'file' ? ACTION_FILE_PATH : 'Stored in NeKode'}`
                                : ''}
                            </span>
                          </span>
                          <button type="button" className={quietClass} onClick={() => edit(action)}>
                            <Icon.edit size={13} aria-hidden />
                            Edit
                          </button>
                          <button
                            type="button"
                            disabled={guard.busy || (action.source === 'file' && !action.trusted)}
                            className={quietClass}
                            title={
                              action.source === 'file' && !action.trusted
                                ? 'Confirm this file action before cloning it.'
                                : undefined
                            }
                            onClick={() => void clone(action)}
                          >
                            <Icon.copy size={13} aria-hidden />
                            Clone
                          </button>
                          <button
                            type="button"
                            disabled={guard.busy}
                            className={cn(quietClass, 'text-error')}
                            onClick={() => {
                              setActionToDelete(action)
                            }}
                          >
                            <Icon.trash size={13} aria-hidden />
                            Delete
                          </button>
                        </li>
                      )
                    })}
                  </ul>
                </GroupBox>
                {canMove || canCreateFile ? (
                  <div className="flex flex-wrap items-center gap-2">
                    {canMove ? (
                      <button
                        type="button"
                        disabled={guard.busy}
                        className={secondaryClass}
                        onClick={() => setConfirmMove(true)}
                      >
                        Move actions to {ACTION_FILE_PATH}
                      </button>
                    ) : null}
                    {canCreateFile ? (
                      <button
                        type="button"
                        disabled={guard.busy}
                        className={secondaryClass}
                        onClick={() => {
                          void writeProjectFile(
                            (id) => app.actions.createFile(id),
                            `Failed to create ${ACTION_FILE_PATH}.`,
                          )
                        }}
                      >
                        Create {ACTION_FILE_PATH}
                      </button>
                    ) : null}
                  </div>
                ) : null}
              </SettingsGroup>
              {error ? (
                <p role="alert" className="text-xs text-error">
                  {error}
                </p>
              ) : null}
            </>
          ) : (
            <SettingsGroup label={editingId ? 'Edit action' : 'New action'}>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  aria-label="Back to actions"
                  title="Back to actions"
                  className={quietClass}
                  onClick={() => {
                    setForm(null)
                    setError(null)
                  }}
                >
                  <Icon.back size={15} aria-hidden />
                </button>
                <h3 className="m-0 text-xs font-semibold tracking-[0.08em] text-ink-muted uppercase">
                  {editingId ? 'Edit action' : 'New action'}
                </h3>
              </div>
              <form
                onSubmit={(event) => {
                  event.preventDefault()
                  void save()
                }}
              >
                <GroupBox>
                  <FieldRow
                    label="Title"
                    htmlFor="settings-action-title"
                    description="Label of the toolbar button."
                  >
                    <input
                      id="settings-action-title"
                      className={textClass}
                      value={form.title}
                      onChange={(event) => setForm({ ...form, title: event.target.value })}
                    />
                  </FieldRow>
                  <FieldRow
                    label="Icon"
                    htmlFor="settings-action-icon"
                    description="A Lucide glyph, or Custom to paste any emoji."
                    divided
                  >
                    <SettingsSelect
                      id="settings-action-icon"
                      value={iconModeOf(form.icon)}
                      testId={TEST_ID.settingsActionIconSelect}
                      onChange={(value) => {
                        setForm({
                          ...form,
                          icon: value === ACTION_NONE ? null : value === 'custom' ? '' : value,
                        })
                      }}
                    >
                      {ICON_OPTIONS.map((option) => (
                        <option key={option.value} value={option.value}>
                          {option.label}
                        </option>
                      ))}
                    </SettingsSelect>
                  </FieldRow>
                  {iconModeOf(form.icon) === 'custom' ? (
                    <FieldRow label="Icon emoji" htmlFor="settings-action-emoji" divided>
                      <input
                        id="settings-action-emoji"
                        className={textClass}
                        value={form.icon ?? ''}
                        placeholder="e.g. 🚀"
                        data-testid={TEST_ID.settingsActionIconEmoji}
                        onChange={(event) => setForm({ ...form, icon: event.target.value })}
                      />
                    </FieldRow>
                  ) : null}
                  <FieldRow
                    label="Group"
                    htmlFor="settings-action-group"
                    description="Actions with the same group share one toolbar control."
                    divided
                  >
                    <input
                      id="settings-action-group"
                      className={textClass}
                      value={form.group ?? ''}
                      list="settings-action-group-options"
                      placeholder="No group"
                      data-testid={TEST_ID.settingsActionGroup}
                      onChange={(event) => setForm({ ...form, group: event.target.value })}
                    />
                    <datalist
                      id="settings-action-group-options"
                      data-testid={TEST_ID.settingsActionGroupOptions}
                    >
                      {groupNameOptions.map((name) => (
                        <option key={name} value={name} />
                      ))}
                    </datalist>
                  </FieldRow>
                  <FieldRow
                    label="Scope"
                    htmlFor="settings-action-scope"
                    description={
                      editedAction?.source === 'file'
                        ? `Stored in ${ACTION_FILE_PATH}, so it stays a project action.`
                        : 'Where this action is available.'
                    }
                    divided
                  >
                    <SettingsSelect
                      id="settings-action-scope"
                      disabled={editedAction?.source === 'file'}
                      value={form.scope}
                      onChange={(value) =>
                        setForm({
                          ...form,
                          scope: value as ActionInput['scope'],
                          projectId: value === 'global' ? null : projectId,
                        })
                      }
                    >
                      <option value="project" disabled={projectId === null}>
                        Project
                      </option>
                      <option value="global">Global</option>
                    </SettingsSelect>
                  </FieldRow>
                  <StackedRow label="Command" htmlFor="settings-action-command" divided>
                    <input
                      id="settings-action-command"
                      className={monoClass}
                      value={form.command}
                      spellCheck={false}
                      onChange={(event) => setForm({ ...form, command: event.target.value })}
                    />
                  </StackedRow>
                  <SettingsSwitch
                    id="action-powershell"
                    label="Run as a PowerShell script"
                    description={`Wraps the command in ${POWERSHELL_PREFIX.trim()}`}
                    checked={runWithPowerShell}
                    divided
                    onChange={setRunWithPowerShell}
                  />
                  <FieldRow
                    label="Working directory"
                    htmlFor="settings-action-cwd"
                    description={
                      formTargetsFile
                        ? 'Relative to the project root, or an absolute path. Project root when empty.'
                        : 'Project root when empty.'
                    }
                    divided
                  >
                    <input
                      id="settings-action-cwd"
                      className={monoClass}
                      value={form.cwd ?? ''}
                      placeholder="Project root"
                      spellCheck={false}
                      onChange={(event) => setForm({ ...form, cwd: event.target.value || null })}
                    />
                  </FieldRow>
                  <FieldRow
                    label="Run in"
                    htmlFor="settings-action-run"
                    description="Where the command runs."
                    divided
                  >
                    <SettingsSelect
                      id="settings-action-run"
                      value={form.runMode}
                      onChange={(value) =>
                        setForm({ ...form, runMode: value as ActionInput['runMode'] })
                      }
                    >
                      {Object.entries(RUN_MODE_LABELS).map(([value, label]) => (
                        <option key={value} value={value}>
                          {label}
                        </option>
                      ))}
                    </SettingsSelect>
                  </FieldRow>
                  <SettingsSwitch
                    id="action-confirm"
                    label="Ask for confirmation"
                    checked={form.confirm}
                    divided
                    onChange={(next) => setForm({ ...form, confirm: next })}
                  />
                  {error ? (
                    <p role="alert" className="border-t border-edge px-4 py-2 text-xs text-error">
                      {error}
                    </p>
                  ) : null}
                  <GroupFooter>
                    <button
                      type="button"
                      className={secondaryClass}
                      onClick={() => {
                        setForm(null)
                        setError(null)
                      }}
                    >
                      Cancel
                    </button>
                    <button type="submit" disabled={guard.busy} className={primaryClass}>
                      Save action
                    </button>
                  </GroupFooter>
                </GroupBox>
              </form>
            </SettingsGroup>
          )}
        </div>
      )}
      {actionToDelete ? (
        <ConfirmDialog
          title="Delete action"
          body={`Delete action "${actionToDelete.title}"? This cannot be undone.`}
          confirmLabel="Delete"
          destructive
          confirmDisabled={guard.busy}
          onConfirm={async () => {
            try {
              await remove(actionToDelete)
            } finally {
              setActionToDelete(null)
            }
          }}
          onCancel={() => setActionToDelete(null)}
        />
      ) : null}
      {confirmMove ? (
        <ConfirmDialog
          title={`Move actions to ${ACTION_FILE_PATH}`}
          body={`Move ${databaseProjectActions.length} ${databaseProjectActions.length === 1 ? 'action' : 'actions'} stored in NeKode to ${ACTION_FILE_PATH}? The file will appear in the repository's working tree.`}
          confirmLabel="Move actions"
          confirmDisabled={guard.busy}
          onConfirm={async () => {
            try {
              await writeProjectFile(
                (id) => app.actions.moveToFile(id),
                `Failed to move actions to ${ACTION_FILE_PATH}.`,
              )
            } finally {
              setConfirmMove(false)
            }
          }}
          onCancel={() => setConfirmMove(false)}
        />
      ) : null}
    </SettingsShell>
  )
}
