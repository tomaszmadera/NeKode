import { actionCwdError } from '@shared/action-cwd'
import type { PluginInfo } from '@shared/contracts/plugins-contract'
import {
  ACTION_FILE_PATH,
  type ActionControl,
  type ActionFileStatus,
  type ActionInput,
  type AppApi,
} from '@shared/ipc-contract'
import { parseAppErrorPayload } from '@shared/ipc-error'
import { isSshProjectPath } from '@shared/ssh-target'
import type React from 'react'
import { useEffect, useRef, useState } from 'react'
import { useMutationGuard } from '../../hooks/useMutationGuard'
import { cn } from '../../lib/cn'
import {
  ACTION_ICON_NAMES,
  ACTION_NONE,
  actionIconGlyph,
  Icon,
  type LucideIcon,
} from '../../lib/icons'
import { getProjectInitials, projectColorCss } from '../../lib/project-avatar'
import { TEST_ID } from '../../lib/test-ids'
import { useSettingsStore } from '../../stores/useSettingsStore'
import { ConfirmDialog } from '../layout/ConfirmDialog'
import { ProjectPluginsSettings, projectScopedPlugins } from '../plugins/ProjectPluginsSettings'
import { AgentProfilesSettings } from '../settings/AgentProfilesSettings'
import { KanbanSettings } from '../settings/KanbanSettings'
import { ProjectAiSettings } from '../settings/ProjectAiSettings'
import { ProjectResumeSettings } from '../settings/ProjectResumeSettings'
import type { ProjectSetupDrafts } from '../settings/project-setup-drafts'
import { MidnightSettings, SettingsIcon } from '../settings/SettingsIcon'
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
  /**
   * Changed action forms by project, owned by the opener so that they outlive
   * this dialog (`project-actions.draft`). Without it a form lives only here.
   */
  drafts?: ActionDrafts
  /** Unsaved values of the Work items, Work record and Step progress pages, kept the same way. */
  setupDrafts?: ProjectSetupDrafts
  /** Live plugin list (App `usePlugins`); a `projectScoped` one adds the Plugins tab. */
  plugins?: PluginInfo[]
}

/** One open action form: what it edits, its content and its opening shape. */
export interface ActionDraft {
  /** Edited action, or null for a new one. */
  editingId: string | null
  form: ActionInput
  runWithPowerShell: boolean
  opened: string
}

export type ActionDrafts = Map<string | null, ActionDraft>

// Reopened settings share the same drafts. Track pending writes alongside that
// store so they can be superseded even while their draft is hidden.
const pendingDraftSaves = new WeakMap<ActionDrafts, Map<string | null, symbol>>()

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

/** Form content as one comparable value; an emptied optional field equals an unset one. */
function formShape(form: ActionInput, runWithPowerShell: boolean): string {
  return JSON.stringify([
    form.scope,
    form.title,
    form.icon || null,
    form.group || null,
    form.command,
    form.cwd,
    form.runMode,
    form.confirm,
    runWithPowerShell,
  ])
}

const FIELD_ID = {
  title: 'settings-action-title',
  command: 'settings-action-command',
  cwd: 'settings-action-cwd',
} as const
type CheckedField = keyof typeof FIELD_ID
type FieldErrors = Partial<Record<CheckedField, string>>

function FieldError({
  field,
  errors,
}: {
  field: CheckedField
  errors: FieldErrors
}): React.JSX.Element | null {
  const message = errors[field]
  if (message === undefined) return null
  return (
    <p id={`${FIELD_ID[field]}-error`} role="alert" className="text-xs text-error">
      {message}
    </p>
  )
}

function RequiredLabel({ children }: { children: string }): React.JSX.Element {
  return (
    <>
      {children} <span className="text-xs font-normal text-ink-muted">(required)</span>
    </>
  )
}

/** The action's icon as its row shows it; no icon gives the Play glyph. */
function ActionIconTile({
  icon,
  testId,
}: {
  icon: string | null
  testId?: string
}): React.JSX.Element {
  const Glyph = actionIconGlyph(icon)
  const emoji = icon?.trim()
  return (
    <span
      aria-hidden
      data-testid={testId}
      className="flex h-7 w-7 shrink-0 items-center justify-center overflow-hidden rounded-[7px] bg-button text-ink-secondary"
    >
      {Glyph ? (
        <Glyph size={14} />
      ) : emoji ? (
        <span className="text-sm">{emoji}</span>
      ) : (
        <Icon.run size={14} />
      )}
    </span>
  )
}

function emptyInput(
  projectId: string | null,
  sortOrder: number,
  runMode: ActionInput['runMode'],
): ActionInput {
  return {
    scope: projectId === null ? 'global' : 'project',
    projectId,
    title: '',
    icon: null,
    group: null,
    command: '',
    cwd: null,
    runMode,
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
  drafts: sharedDrafts,
  setupDrafts,
  plugins = [],
}: Props): React.JSX.Element {
  // Tab state is renderer-local (spec project-shell-selection Stage 4): the
  // Shell tab is the default, each tab keeps its own unsaved edits, and an
  // explicit `initialTab` (the board's Configure button) overrides the default
  // for this mount only.
  const [selectedTab, setActiveTab] = useState<SettingsTabId>(initialTab ?? 'shell')
  const midnight = useSettingsStore((state) => state.theme === 'nekode-midnight')
  const [localDrafts] = useState<ActionDrafts>(() => new Map())
  const drafts = sharedDrafts ?? localDrafts
  const [draft, setDraft] = useState<ActionDraft | null>(() => drafts.get(projectId) ?? null)
  const editingId = draft?.editingId ?? null
  const form = draft?.form ?? null
  const runWithPowerShell = draft?.runWithPowerShell ?? false
  const [error, setError] = useState<string | null>(null)
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({})
  const [discarding, setDiscarding] = useState(false)
  /** Result of the last page action: at one action's row, or above the list. */
  const [note, setNote] = useState<{ actionId: string | null; text: string } | null>(null)
  /** Edit of this action takes focus once the page is idle; null means Add action. */
  const [focusEdit, setFocusEdit] = useState<{ actionId: string | null } | null>(null)
  const editButtons = useRef(new Map<string, HTMLButtonElement>())
  const addButton = useRef<HTMLButtonElement>(null)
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
  const moveCount = `${databaseProjectActions.length} ${databaseProjectActions.length === 1 ? 'action' : 'actions'}`
  const canCreateFile =
    projectId !== null && fileStatus?.state === 'absent' && databaseProjectActions.length === 0
  const editedAction =
    editingId === null ? undefined : actions.find((action) => action.id === editingId)
  // The form edits a file action, or creates a project action that main
  // writes into the existing file (spec Behaviour 2, 16-17).
  const formTargetsFile =
    editedAction !== undefined
      ? editedAction.source === 'file'
      : form?.scope === 'project' && fileStatus !== null && fileStatus.state !== 'absent'
  const noteRowId = visible.some((action) => action.id === note?.actionId) ? note?.actionId : null

  // Saving, cloning, deleting and moving remove the control that had focus.
  // The confirmation returns focus to its opener first, so this waits for it.
  const dialogOpen = actionToDelete !== null || confirmMove
  useEffect(() => {
    if (focusEdit === null || guard.busy || dialogOpen) return
    const button =
      focusEdit.actionId === null ? undefined : editButtons.current.get(focusEdit.actionId)
    ;(button ?? addButton.current)?.focus()
    setFocusEdit(null)
  }, [focusEdit, guard.busy, dialogOpen])

  /** Starts a page action: results of the previous one disappear. */
  function begin(): void {
    setError(null)
    setNote(null)
    setFieldErrors({})
  }

  /** Shows `next` and keeps it for this project while it holds changes. */
  function putDraft(next: ActionDraft | null): void {
    pendingDraftSaves.get(drafts)?.delete(projectId)
    setDraft(next)
    if (next !== null && formShape(next.form, next.runWithPowerShell) !== next.opened)
      drafts.set(projectId, next)
    else drafts.delete(projectId)
  }

  function openForm(id: string | null, input: ActionInput, powerShell: boolean): void {
    begin()
    putDraft({
      editingId: id,
      form: input,
      runWithPowerShell: powerShell,
      opened: formShape(input, powerShell),
    })
  }

  function setForm(next: ActionInput): void {
    if (draft !== null) putDraft({ ...draft, form: next })
  }

  /** One edited field: its message no longer describes the content. */
  function changeField(field: CheckedField, next: ActionInput): void {
    setForm(next)
    setFieldErrors(({ [field]: _cleared, ...rest }) => rest)
    setError(null)
  }

  /** Whether the directory is valid depends on the storage, which follows the scope. */
  function changeScope(scope: ActionInput['scope']): void {
    if (form === null) return
    changeField('cwd', { ...form, scope, projectId: scope === 'global' ? null : projectId })
  }

  function closeForm(): void {
    begin()
    setDiscarding(false)
    putDraft(null)
  }

  /** Back looks like moving around, so it asks before dropping changes; Cancel does not. */
  function goBack(): void {
    if (draft !== null && formShape(draft.form, draft.runWithPowerShell) !== draft.opened)
      setDiscarding(true)
    else closeForm()
  }

  /** Every wrong field with its own message, by the rules main applies on save. */
  function checkForm(input: ActionInput): FieldErrors {
    const cwd = input.cwd?.trim()
    const cwdError = cwd
      ? actionCwdError(
          cwd,
          formTargetsFile ? 'file' : 'database',
          (app.platform ?? 'win32') === 'win32',
        )
      : null
    return {
      ...(input.title.trim() ? {} : { title: 'Title is required.' }),
      ...(input.command.trim() ? {} : { command: 'Command is required.' }),
      ...(cwdError === null ? {} : { cwd: cwdError }),
    }
  }

  function fieldProps(field: CheckedField) {
    const wrong = fieldErrors[field] !== undefined
    return {
      id: FIELD_ID[field],
      'aria-invalid': wrong,
      'aria-describedby': wrong ? `${FIELD_ID[field]}-error` : undefined,
    }
  }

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

  /** Reloads the list after a successful write; a failure is an error of its own. */
  async function refreshList(): Promise<void> {
    try {
      await onRefresh()
    } catch (cause) {
      setError(parseAppErrorPayload(cause)?.message ?? 'Failed to refresh actions.')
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
    openForm(
      action.id,
      {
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
      },
      decoded.powerShell,
    )
  }

  async function save(): Promise<void> {
    // The in-flight check stays before the validation error: while a save is
    // in flight a second activation must return silently, not re-report.
    if (!form || guard.inFlight()) return
    begin()
    const wrong = checkForm(form)
    setFieldErrors(wrong)
    const first = (Object.keys(FIELD_ID) as CheckedField[]).find((key) => wrong[key] !== undefined)
    if (first !== undefined) {
      document.getElementById(FIELD_ID[first])?.focus()
      return
    }
    // A kept draft can outlive the action it edits.
    if (editingId !== null && editedAction === undefined) {
      // A broken file lists none of its actions, so the file is the reason.
      if (editingId.startsWith('file:') && fileStatus?.state === 'error') {
        setError(fileStatus.message ?? `Could not read ${ACTION_FILE_PATH}.`)
        return
      }
      setError('This action no longer exists. Cancel this form and add the action again.')
      return
    }
    const input = {
      ...form,
      icon: form.icon?.trim() ? form.icon.trim() : null,
      group: form.group?.trim() ? form.group.trim() : null,
      command: runWithPowerShell ? powerShellCommand(form.command) : form.command,
      cwd: form.cwd?.trim() ? form.cwd.trim() : null,
      // A kept draft may be older than the list, so the position comes from now.
      sortOrder: editedAction?.sortOrder ?? nextSortOrder(actions),
    }
    const fileRevision = fileRevisionFor(editedAction, input)
    await guard.run(async () => {
      // A page reopened during the write must not offer the same content again.
      const kept = drafts.get(projectId)
      drafts.delete(projectId)
      const pending = pendingDraftSaves.get(drafts) ?? new Map<string | null, symbol>()
      pendingDraftSaves.set(drafts, pending)
      const saveId = Symbol()
      pending.set(projectId, saveId)
      let saved: ActionControl
      try {
        if (editingId) {
          saved =
            fileRevision === undefined
              ? await app.actions.update(editingId, input)
              : await app.actions.update(editingId, input, fileRevision)
        } else {
          saved =
            fileRevision === undefined
              ? await app.actions.create(input)
              : await app.actions.create(input, fileRevision)
        }
      } catch (cause) {
        if (pending.get(projectId) === saveId) {
          pending.delete(projectId)
          if (kept !== undefined) drafts.set(projectId, kept)
        }
        await reportWriteError(cause, 'Failed to save action.')
        return
      }

      const closesForm = pending.get(projectId) === saveId
      if (closesForm) closeForm()
      await refreshList()
      setNote({ actionId: saved.id, text: `Action saved: ${saved.title}` })
      if (closesForm) setFocusEdit({ actionId: saved.id })
    })
  }

  async function remove(action: ActionControl): Promise<void> {
    const { id } = action
    const index = visible.findIndex((candidate) => candidate.id === id)
    const rest = visible.filter((candidate) => candidate.id !== id)
    const next = rest[index] ?? rest.at(-1)
    begin()
    await guard.run(async () => {
      try {
        if (action.source === 'file') await app.actions.delete(id, action.fileRevision)
        else await app.actions.delete(id)
      } catch (cause) {
        await reportWriteError(cause, 'Failed to delete action.')
        return
      }
      await refreshList()
      setFocusEdit({ actionId: next?.id ?? null })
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
    begin()
    await guard.run(async () => {
      let copy: ActionControl
      try {
        copy =
          fileRevision === undefined
            ? await app.actions.create(input)
            : await app.actions.create(input, fileRevision)
      } catch (cause) {
        await reportWriteError(cause, 'Failed to clone action.')
        return
      }
      await refreshList()
      setNote({ actionId: copy.id, text: `Action cloned: ${copy.title}` })
      setFocusEdit({ actionId: copy.id })
    })
  }

  /** `Move actions to` / `Create` the project file (spec Behaviour 14-15). */
  async function writeProjectFile(
    write: (projectId: string) => Promise<void>,
    fallback: string,
    done: string | null,
  ): Promise<void> {
    if (projectId === null) return
    begin()
    await guard.run(async () => {
      try {
        await write(projectId)
      } catch (cause) {
        await reportWriteError(cause, fallback)
        return
      }
      await refreshList()
      if (done !== null) setNote({ actionId: null, text: done })
      setFocusEdit({ actionId: null })
    })
  }

  const remote = projectPath !== null && isSshProjectPath(projectPath)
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
      midnight={midnight}
      ariaLabel="Project Settings"
      leading={
        <span
          aria-hidden
          className="nk-project-avatar flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-[6px] bg-button font-mono text-[10px] font-bold text-ink-secondary"
          data-color={projectColor?.toLowerCase()}
          style={
            projectColor
              ? {
                  color: projectColorCss(projectColor),
                  backgroundColor: `var(--midnight-avatar-background, ${projectColor}2e)`,
                }
              : undefined
          }
        >
          {initials}
        </span>
      }
      title={projectName ?? 'Project'}
      titleNote={midnight ? 'Project Settings' : 'project settings'}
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
          <KanbanSettings
            app={app}
            projectId={projectId}
            onInvalidate={onKanbanInvalidate}
            drafts={setupDrafts}
            remote={remote}
            plugins={plugins}
          />
        </div>
      ) : activeTab === 'workRecord' ? (
        <div className="flex max-w-[660px] flex-col gap-7">
          <ProjectResumeSettings
            app={app}
            projectId={projectId}
            onManageTemplates={onManageResumeTemplates}
            drafts={setupDrafts}
            remote={remote}
            suspended={suspended}
          />
        </div>
      ) : activeTab === 'taskProgress' ? (
        <TaskProgressSettings
          app={app}
          projectId={projectId}
          onSaved={onTaskProgressSaved}
          drafts={setupDrafts}
          remote={remote}
        />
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
                      ref={addButton}
                      type="button"
                      className={secondaryClass}
                      onClick={() =>
                        openForm(
                          null,
                          emptyInput(
                            projectId,
                            nextSortOrder(actions),
                            // Over SSH only actions of the current terminal run.
                            projectPath !== null && isSshProjectPath(projectPath)
                              ? 'current-terminal'
                              : 'background',
                          ),
                          false,
                        )
                      }
                    >
                      <SettingsIcon icon={Icon.plus} size={14} />
                      Add action
                    </button>
                  }
                />
                {note !== null && noteRowId === null ? (
                  <p role="status" className="text-xs text-success">
                    {note.text}
                  </p>
                ) : null}
                {fileStatus?.state === 'error' ? (
                  <p role="alert" className="text-xs text-error">
                    {fileStatus.message}
                  </p>
                ) : null}
                {visible.length === 0 ? (
                  <MidnightSettings.Consumer>
                    {(midnight) =>
                      midnight ? (
                        <p className="nk-settings-help text-xs">
                          No actions. Add one to get a button in the toolbar.
                        </p>
                      ) : (
                        <GroupBox>
                          <ul />
                        </GroupBox>
                      )
                    }
                  </MidnightSettings.Consumer>
                ) : (
                  <GroupBox>
                    <ul>
                      {visible.map((action, index) => {
                        const decoded = actionCommand(action.command)
                        const locked = action.source === 'file' && !action.trusted
                        const mode = RUN_MODE_LABELS[action.runMode]
                        return (
                          <li
                            key={action.id}
                            className={cn(
                              'flex items-center gap-3 px-4 py-3',
                              index > 0 && 'border-t border-edge',
                            )}
                          >
                            <ActionIconTile icon={action.icon} />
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
                              {locked ? (
                                <span
                                  id={`action-clone-locked-${index}`}
                                  className="text-xs text-ink-muted"
                                >
                                  Confirm this file action before cloning it.
                                </span>
                              ) : null}
                              {noteRowId === action.id ? (
                                <span role="status" className="text-xs text-success">
                                  {note?.text}
                                </span>
                              ) : null}
                            </span>
                            <button
                              ref={(element) => {
                                if (element === null) editButtons.current.delete(action.id)
                                else editButtons.current.set(action.id, element)
                              }}
                              type="button"
                              className={quietClass}
                              onClick={() => edit(action)}
                            >
                              <SettingsIcon icon={Icon.edit} size={13} />
                              Edit
                            </button>
                            <button
                              type="button"
                              disabled={guard.busy || locked}
                              className={quietClass}
                              aria-describedby={locked ? `action-clone-locked-${index}` : undefined}
                              onClick={() => void clone(action)}
                            >
                              <SettingsIcon icon={Icon.copy} size={13} />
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
                              <SettingsIcon icon={Icon.trash} size={13} />
                              Delete
                            </button>
                          </li>
                        )
                      })}
                    </ul>
                  </GroupBox>
                )}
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
                            null,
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
                  onClick={goBack}
                >
                  <SettingsIcon icon={Icon.back} size={15} />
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
                    label={<RequiredLabel>Title</RequiredLabel>}
                    htmlFor="settings-action-title"
                    description="Label of the toolbar button."
                  >
                    <div className="flex min-w-0 flex-col gap-1">
                      <input
                        {...fieldProps('title')}
                        aria-required
                        className={textClass}
                        value={form.title}
                        onChange={(event) =>
                          changeField('title', { ...form, title: event.target.value })
                        }
                      />
                      <FieldError field="title" errors={fieldErrors} />
                    </div>
                  </FieldRow>
                  <FieldRow
                    label="Icon"
                    htmlFor="settings-action-icon"
                    description="A Lucide glyph, or Custom to paste any emoji."
                    divided
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <ActionIconTile icon={form.icon} testId={TEST_ID.settingsActionIconPreview} />
                      <div className="min-w-0 flex-1">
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
                      </div>
                    </div>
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
                      onChange={(value) => changeScope(value as ActionInput['scope'])}
                    >
                      <option value="project" disabled={projectId === null}>
                        Project
                      </option>
                      <option value="global">Global</option>
                    </SettingsSelect>
                  </FieldRow>
                  <StackedRow
                    label={<RequiredLabel>Command</RequiredLabel>}
                    htmlFor="settings-action-command"
                    divided
                  >
                    <input
                      {...fieldProps('command')}
                      aria-required
                      className={monoClass}
                      value={form.command}
                      spellCheck={false}
                      onChange={(event) =>
                        changeField('command', { ...form, command: event.target.value })
                      }
                    />
                    <FieldError field="command" errors={fieldErrors} />
                  </StackedRow>
                  <SettingsSwitch
                    id="action-powershell"
                    label="Run as a PowerShell script"
                    description={`Wraps the command in ${POWERSHELL_PREFIX.trim()}`}
                    checked={runWithPowerShell}
                    divided
                    onChange={(next) => {
                      if (draft !== null) putDraft({ ...draft, runWithPowerShell: next })
                    }}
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
                    <div className="flex min-w-0 flex-col gap-1">
                      <input
                        {...fieldProps('cwd')}
                        className={monoClass}
                        value={form.cwd ?? ''}
                        placeholder="Project root"
                        spellCheck={false}
                        onChange={(event) =>
                          changeField('cwd', { ...form, cwd: event.target.value || null })
                        }
                      />
                      <FieldError field="cwd" errors={fieldErrors} />
                    </div>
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
                    <button type="button" className={secondaryClass} onClick={closeForm}>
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
      {discarding ? (
        <ConfirmDialog
          title="Discard changes?"
          body="The changes to this action are not saved."
          confirmLabel="Discard"
          destructive
          onConfirm={closeForm}
          onCancel={() => setDiscarding(false)}
        />
      ) : null}
      {actionToDelete ? (
        <ConfirmDialog
          title="Delete action"
          body={`Delete action "${actionToDelete.title}"${actionToDelete.scope === 'global' ? ' from all projects' : ''}? This cannot be undone.`}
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
          body={`Move ${moveCount} stored in NeKode to ${ACTION_FILE_PATH}? The file will appear in the repository's working tree.`}
          confirmLabel="Move actions"
          confirmDisabled={guard.busy}
          onConfirm={async () => {
            try {
              await writeProjectFile(
                (id) => app.actions.moveToFile(id),
                `Failed to move actions to ${ACTION_FILE_PATH}.`,
                `Moved ${moveCount} to ${ACTION_FILE_PATH}.`,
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
