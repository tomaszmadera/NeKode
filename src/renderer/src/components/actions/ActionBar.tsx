import type { ModalTerminalSession } from '@shared/contracts/actions-contract'
import {
  ACTION_FILE_PATH,
  type ActionControl,
  type ActionExecution,
  type ActionFileStatus,
  type ActionTrustPrompt,
  type AgentProfilesDocument,
  type AppApi,
  actionTrustPromptOf,
} from '@shared/ipc-contract'
import { parseAppErrorPayload } from '@shared/ipc-error'
import type React from 'react'
import { Fragment, useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  type ActionBarButton,
  type ActionBarEntry,
  DEFAULT_ACTION_BAR_LAYOUT,
  parseActionBarLayout,
} from '../../lib/action-bar-layout'
import { cn } from '../../lib/cn'
import { Icon, type LucideIcon } from '../../lib/icons'
import { writeSubmitLine } from '../../lib/pty-submit'
import type { SessionTaskProgressWithDetails } from '../../lib/task-progress'
import { terminalClipboardFor } from '../../lib/terminal-clipboard-registry'
import { TEST_ID, testIdFor } from '../../lib/test-ids'
import { FileViewSwitch } from '../files/FileViewSwitch'
import type { FileViewMode } from '../files/markdown-path'
import { KanbanSearch } from '../kanban/KanbanSearch'
import type { KanbanSortBy, KanbanToolbarControls } from '../kanban/kanban-board-logic'
import { AddTaskGroup, type SpokenTaskControl, SpokenTaskStatus } from '../kanban/SpokenTaskButtons'
import { TaskIcon } from '../kanban/TaskIcon'
import { ConfirmDialog } from '../layout/ConfirmDialog'
import { NewChatAgentMenu } from '../layout/LeftNavigation'
import { SessionTaskProgressPanel, TaskProgressButton } from '../task-progress/TaskProgressButton'
import { TaskProgressSlot, useTaskProgressDisclosure } from '../task-progress/useTaskProgressPanel'
import { ActionContextMenu } from './ActionContextMenu'
import { ActionGlyph } from './ActionGlyph'
import {
  ActionGroupMenu,
  type ActionMenuSection,
  type ActionMenuTool,
  NAME_FITS,
} from './ActionGroupMenu'
import { ActionMenuTrigger } from './ActionMenuTrigger'
import { RUN_MODE_LABELS } from './run-mode-labels'
import { useActionRowFit } from './useActionRowFit'

interface ActionBarProps {
  app: AppApi
  actions: ActionControl[]
  /**
   * Status of the active project's `.nekode/actions.json`; an `error` is
   * shown next to the project actions (project-actions-file spec Behaviour 6).
   */
  fileStatus?: ActionFileStatus | null
  /** Reloads the action list, for example after a file action was trusted. */
  onReloadActions?: () => void
  projectId: string | null
  /** Midnight without a project only offers actions that can run independently. */
  emptyWorkspace?: boolean
  /** Midnight replaces the action row with this file's path and controls. */
  filePath?: string
  activeChatId: string | null
  chatIsLive: boolean
  /**
   * Launch-time agent display name of the active chat (`ChatInfo.agentName`).
   * OpenCode 2 binds its interrupt to Escape, while Ctrl+C clears the prompt
   * or exits the app (center-layout spec Behaviour 11).
   */
  chatAgentName?: string | null
  /** Create a new session in the active project. */
  onNewChat?: () => void
  loadAgentProfiles?: (projectId: string) => Promise<AgentProfilesDocument>
  onCreateAgentChat?: (projectId: string, profileId: string) => Promise<boolean>
  onConfigureAgents?: (projectId: string) => void
  onNewTerminal: (execution: ActionExecution) => void
  /** Bottom-terminal delivery: opens the panel and adds a new bottom tab. */
  onBottomTerminal: (execution: ActionExecution, projectId: string, action: ActionControl) => void
  /**
   * Bottom tab id by action id, for the actions whose command still runs in the
   * active project's bottom terminal (bottom-auxiliary-terminal Behaviour 19).
   */
  runningBottomTabs?: ReadonlyMap<string, string>
  /** Shows and focuses the bottom tab of a running action. */
  onShowBottomTab?: (projectId: string, tabId: string) => void
  onModalTerminal?: (session: ModalTerminalSession, projectId: string | null) => void
  /**
   * Handoff/Resume delivery (spec handoff-resume-flow Behaviour 3): the host
   * pastes the command into the active console, or sends it straight to the
   * PTY when auto-send is on.
   */
  onPromptCommand: (text: string) => void
  /** Effective Handoff instruction shared by every project (NEKODE-172). */
  handoffInstruction: string
  /** Effective Continue instruction shared by every project (NEKODE-172). */
  continueInstruction: string
  /** Resume opens the handoff picker (lazy list, spec Behaviour 4). */
  onResume: () => void
  onError: (message: string) => void
  /**
   * View switch of the active file tab: Code / Preview of a markdown file
   * (user decision 2026-10-06), and Changes of a file that differs from the
   * last commit. Null when the file has only Code, or no file tab is active.
   */
  markdownView: {
    mode: FileViewMode
    onChange: (mode: FileViewMode) => void
    /** The file has a rendered Markdown view; true by default. */
    preview?: boolean
    /** Numbers of changed lines; null or absent without Changes. */
    changes?: { added: number; removed: number } | null
  } | null
  /** Line wrapping of the active file tab; absent when it shows no code. */
  fileWrap?: { on: boolean; onToggle: () => void } | null
  /**
   * Optional normalized adapter progress for the active session.
   */
  task?: SessionTaskProgressWithDetails
  /** Progress for the visible project home tab. */
  projectTaskProgress?: React.ReactNode
  /**
   * Kanban view: suppresses fixed actions (handoff, resume, stop, continue)
   * and renders Kanban controls on the left.
   */
  isKanban?: boolean
  /** Active board's toolbar controls when isKanban is true. */
  kanbanControls?: KanbanToolbarControls | null
  /** The microphone beside New task; the app shell owns its dictation. */
  spokenTask?: SpokenTaskControl
  /**
   * Parsed effective layout of the chat-view row (spec action-bar-layout).
   * Defaults to the built-in layout; the Kanban view ignores it.
   */
  layout?: ActionBarEntry[]
}

type FixedAction = 'handoff' | 'resume' | 'stop' | 'continue' | 'copy' | 'paste'

const fixed: Array<{ label: string; action: FixedAction; icon: LucideIcon; iconOnly?: boolean }> = [
  { label: 'Handoff', action: 'handoff', icon: Icon.handoff },
  { label: 'Resume', action: 'resume', icon: Icon.resume },
  { label: 'Stop', action: 'stop', icon: Icon.stop },
  { label: 'Continue', action: 'continue', icon: Icon.continue },
  // Icon-only (user decision 2026-12-12); the label stays the accessible name and tooltip.
  { label: 'Copy', action: 'copy', icon: Icon.copy, iconOnly: true },
  { label: 'Paste', action: 'paste', icon: Icon.paste, iconOnly: true },
]

/** Buttons that `More actions` takes over in a narrow row (action-bar-layout Behaviour 9). */
function isMoreTool(button: ActionBarButton): boolean {
  return button === 'copy' || button === 'paste'
}

const fixedByAction = new Map(fixed.map((item) => [item.action, item]))

const NEW_CHAT_LABEL = 'New session'

/**
 * Built-in layout: today's row (center-layout Behaviour 9,
 * window-screenshot-terminal-clipboard Behaviour 4, action-bar-layout Behaviour 4).
 */
const DEFAULT_LAYOUT = parseActionBarLayout(DEFAULT_ACTION_BAR_LAYOUT)

function buttonLabel(button: ActionBarButton): string {
  return button === 'newChat' ? NEW_CHAT_LABEL : (fixedByAction.get(button)?.label ?? button)
}

/** Accessible group name: `Handoff and Resume`, or `A, B and C`. */
function groupName(buttons: ActionBarButton[]): string {
  const labels = buttons.map(buttonLabel)
  if (labels.length === 1) return labels[0]
  return `${labels.slice(0, -1).join(', ')} and ${labels[labels.length - 1]}`
}

export const COPY_NOTHING_SELECTED = 'Select text in the terminal to copy.'
export const COPY_FAILED = 'Failed to copy from the terminal.'
export const PASTE_FAILED = 'Failed to paste into the terminal.'

const MORE_ACTIONS_LABEL = 'More actions'
const NO_TERMINAL = 'Open a terminal to run this action.'
const NO_BOTTOM_TABS: ReadonlyMap<string, string> = new Map()

/** Stop byte for the active chat's launch identity (center-layout spec Behaviour 11). */
function stopBytes(agentName: string | null): string {
  return agentName?.trim().toLowerCase() === 'opencode' ? '\x1b' : '\x03'
}

function message(error: unknown): string {
  return parseAppErrorPayload(error)?.message ?? 'Action failed.'
}

function epochOf(epochs: Record<string, number>, id: string): number {
  return epochs[id] ?? 0
}

interface GroupEntry {
  kind: 'group'
  name: string
  actions: ActionControl[]
}

type ActionEntry = { kind: 'action'; action: ActionControl } | GroupEntry

/** Global actions plus the active project's (center-layout spec Behaviour 13). */
function visibleActions(actions: ActionControl[], projectId: string | null): ActionControl[] {
  return actions.filter((action) => action.scope === 'global' || action.projectId === projectId)
}

/**
 * Action row entries in configured order (action-groups spec Behaviour 4): an
 * action with a group joins the entry anchored at that group's first visible
 * member; an action without one keeps its own button.
 */
function actionEntries(visible: ActionControl[]): ActionEntry[] {
  const entries: ActionEntry[] = []
  const groups = new Map<string, GroupEntry>()
  for (const action of visible) {
    const name = action.group?.trim() ?? ''
    if (name === '') {
      entries.push({ kind: 'action', action })
      continue
    }
    const existing = groups.get(name)
    if (existing) {
      existing.actions.push(action)
      continue
    }
    const entry: GroupEntry = { kind: 'group', name, actions: [action] }
    groups.set(name, entry)
    entries.push(entry)
  }
  return entries
}

/** Menu blocks of `More actions`: every group with its name, the rest without one. */
function menuSections(entries: ActionEntry[]): ActionMenuSection[] {
  const sections: ActionMenuSection[] = []
  for (const entry of entries) {
    if (entry.kind === 'group' && entry.actions.length > 1) {
      sections.push({ title: entry.name, actions: entry.actions })
      continue
    }
    const actions = entry.kind === 'group' ? entry.actions : [entry.action]
    const last = sections.at(-1)
    if (last !== undefined && last.title === null) last.actions.push(...actions)
    else sections.push({ title: null, actions: [...actions] })
  }
  return sections
}

export function ActionBar({
  app,
  actions,
  fileStatus = null,
  onReloadActions,
  projectId,
  emptyWorkspace = false,
  filePath,
  activeChatId,
  chatIsLive,
  chatAgentName = null,
  onNewChat,
  loadAgentProfiles,
  onCreateAgentChat,
  onConfigureAgents,
  onNewTerminal,
  onBottomTerminal,
  runningBottomTabs = NO_BOTTOM_TABS,
  onShowBottomTab,
  onModalTerminal,
  onPromptCommand,
  handoffInstruction,
  continueInstruction,
  onResume,
  onError,
  markdownView,
  fileWrap = null,
  task,
  projectTaskProgress,
  isKanban = false,
  kanbanControls = null,
  spokenTask,
  layout = DEFAULT_LAYOUT,
}: ActionBarProps): React.JSX.Element | null {
  const sessionTask = isKanban || projectTaskProgress != null ? undefined : task
  const [progressSlot, setProgressSlot] = useState<HTMLElement | null>(null)
  const taskPanel = useTaskProgressDisclosure(
    sessionTask ? JSON.stringify([projectId, activeChatId, sessionTask.details.id]) : undefined,
  )
  const [newChatMenu, setNewChatMenu] = useState<{
    projectId: string
    x: number
    y: number
  } | null>(null)
  useEffect(() => {
    if (newChatMenu === null) return
    const close = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setNewChatMenu(null)
    }
    window.addEventListener('keydown', close)
    return () => window.removeEventListener('keydown', close)
  }, [newChatMenu])
  const [states, setStates] = useState<Record<string, ActionExecution>>({})
  const [contextMenu, setContextMenu] = useState<{
    action: ActionControl
    x: number
    y: number
  } | null>(null)
  /**
   * Open menu of actions: the group name, or null for `More actions`; the
   * project it was opened in, and the trigger anchor (action-groups spec
   * Behaviour 7, action-bar-layout Behaviour 9).
   */
  const [groupMenu, setGroupMenu] = useState<{
    name: string | null
    projectId: string | null
    x: number
    y: number
    trigger: HTMLButtonElement
  } | null>(null)
  const { rowRef, narrow, small } = useActionRowFit(groupMenu !== null)
  const [confirmation, setConfirmation] = useState<{
    action: ActionControl
    projectId: string | null
    chatId: string | null
  } | null>(null)
  /**
   * Trust dialog of a file action main refused as untrusted (spec Behaviour
   * 11): the prompt main sent, for the project it was opened in.
   */
  const [trustRequest, setTrustRequest] = useState<{
    action: ActionControl
    projectId: string | null
    prompt: ActionTrustPrompt
  } | null>(null)
  // A status read is stamped with the run epoch. execute() bumps it first, so
  // an earlier read (mount hydration included) cannot overwrite that run.
  const runEpochRef = useRef<Record<string, number>>({})
  const executeLockRef = useRef<Set<string>>(new Set())
  // status not_found means the row is gone. Further polls would report
  // "Action not found" for a process that is no longer an action.
  const forgottenRef = useRef<Set<string>>(new Set())
  const dropMissing = useCallback((id: string): void => {
    forgottenRef.current.add(id)
    setStates((previous) => {
      if (!(id in previous)) return previous
      const next = { ...previous }
      delete next[id]
      return next
    })
  }, [])
  const visible = visibleActions(actions, projectId)
  // The current-terminal mode delivers to the chat active at invocation, not
  // to whatever chat is active when the IPC call returns (spec Behaviour 22).
  const terminalUnavailable = !activeChatId || !chatIsLive
  // A small home tab, with or without a task list, has no room for actions that
  // cannot run there (Exh, /new without a live chat; kanban-adapter-interface,
  // NEKODE-277 rule 4). Only the home tab has `projectTaskProgress`.
  const entries = actionEntries(
    emptyWorkspace
      ? visible.filter((action) => action.runMode === 'background' && action.cwd)
      : (isKanban || projectTaskProgress != null) && small && terminalUnavailable
        ? visible.filter((action) => action.runMode !== 'current-terminal')
        : visible,
  )
  // Pending Continue CR timer (split-write submission); cancelled on unmount.
  const cancelContinueCrRef = useRef<(() => void) | null>(null)
  // The last pending current-terminal CR timer; cancelled on unmount, like
  // Continue. Earlier timers still fire normally.
  const cancelActionSubmitRef = useRef<(() => void) | null>(null)
  // Delivery and error reporting stop after this row unmounts.
  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      cancelContinueCrRef.current?.()
      cancelContinueCrRef.current = null
      cancelActionSubmitRef.current?.()
      cancelActionSubmitRef.current = null
    }
  }, [])

  useEffect(() => {
    if (contextMenu !== null && !actions.some((action) => action.id === contextMenu.action.id)) {
      setContextMenu(null)
    }
  }, [actions, contextMenu])

  useEffect(() => {
    let alive = true
    const ids = new Set(actions.map((action) => action.id))
    setStates((previous) =>
      Object.fromEntries(Object.entries(previous).filter(([id]) => ids.has(id))),
    )
    for (const action of actions) {
      const epoch = epochOf(runEpochRef.current, action.id)
      void Promise.resolve(app.actions.status(action.id))
        .then((state) => {
          if (
            !alive ||
            epochOf(runEpochRef.current, action.id) !== epoch ||
            !state ||
            forgottenRef.current.has(action.id)
          )
            return
          setStates((previous) => ({ ...previous, [action.id]: state }))
        })
        .catch((error: unknown) => {
          if (!alive || epochOf(runEpochRef.current, action.id) !== epoch) return
          if (parseAppErrorPayload(error)?.code === 'not_found') {
            dropMissing(action.id)
            return
          }
          onError(message(error))
        })
    }
    return () => {
      alive = false
    }
  }, [actions, app, dropMissing, onError])

  const runningActionIds = Object.entries(states)
    .filter(([, state]) => state.status === 'running')
    .map(([id]) => id)
    .sort()
    .join(',')

  useEffect(() => {
    if (!runningActionIds) return
    const ids = runningActionIds.split(',')
    let alive = true
    const poll = window.setInterval(() => {
      for (const id of ids) {
        if (forgottenRef.current.has(id)) continue
        const epoch = epochOf(runEpochRef.current, id)
        void app.actions
          .status(id)
          .then((state) => {
            if (
              !alive ||
              epochOf(runEpochRef.current, id) !== epoch ||
              forgottenRef.current.has(id)
            )
              return
            setStates((previous) => ({ ...previous, [id]: state }))
          })
          .catch((error: unknown) => {
            if (!alive || epochOf(runEpochRef.current, id) !== epoch) return
            if (parseAppErrorPayload(error)?.code === 'not_found') {
              dropMissing(id)
              return
            }
            onError(message(error))
          })
      }
    }, 250)
    return () => {
      alive = false
      window.clearInterval(poll)
    }
  }, [app, dropMissing, runningActionIds, onError])

  async function sendFixed(data: string): Promise<void> {
    if (!activeChatId || !chatIsLive) return
    try {
      await app.terminals.write(activeChatId, data)
    } catch (error) {
      onError(message(error))
    }
  }

  // Stop/Continue write straight to the PTY; Handoff/Resume go through the
  // host (prompt-input paste, or direct send with auto-send on). Resume opens
  // the handoff picker instead of pasting a fixed command (spec Behaviour 4).
  // Continue submits through the split-write helper (lib/pty-submit.ts): a
  // single `Continue\r` chunk parses as an unterminated bracketed paste in
  // prompt_toolkit agent TUIs and never reaches the agent.
  function runFixed(action: FixedAction): void {
    if (!activeChatId || !chatIsLive) return
    if (action === 'handoff') {
      onPromptCommand(handoffInstruction)
    } else if (action === 'resume') {
      onResume()
    } else if (action === 'stop') {
      void sendFixed(stopBytes(chatAgentName))
    } else if (action === 'copy' || action === 'paste') {
      // Copy and Paste act on the chat active at click time through its
      // registered terminal (window-screenshot-terminal-clipboard Behaviour 6-8).
      const terminal = terminalClipboardFor(activeChatId)
      if (terminal === null) return
      if (action === 'copy') {
        terminal.copy().then(
          (copied) => {
            if (!copied) onError(COPY_NOTHING_SELECTED)
          },
          () => onError(COPY_FAILED),
        )
      } else {
        terminal.paste().catch(() => onError(PASTE_FAILED))
      }
    } else {
      cancelContinueCrRef.current?.()
      cancelContinueCrRef.current = writeSubmitLine((data) => {
        void sendFixed(data)
      }, continueInstruction)
    }
  }

  const unavailable = (action: ActionControl): boolean =>
    action.runMode === 'current-terminal' && terminalUnavailable

  // A command that still runs in the bottom terminal: a click shows its tab.
  const bottomTabOf = (action: ActionControl): string | undefined =>
    action.runMode === 'bottom-terminal' ? runningBottomTabs.get(action.id) : undefined
  const statusOf = (action: ActionControl): ActionExecution['status'] =>
    bottomTabOf(action) !== undefined ? 'running' : (states[action.id]?.status ?? 'idle')
  const disabledOf = (action: ActionControl): boolean =>
    bottomTabOf(action) === undefined && (statusOf(action) === 'running' || unavailable(action))
  /** Hover details: the reason of the state, the full name, the command and the last run. */
  const detailsOf = (action: ActionControl): string => {
    // The last run says nothing about the one in progress.
    const state = statusOf(action) === 'running' ? undefined : states[action.id]
    const reason =
      bottomTabOf(action) !== undefined
        ? `Show the terminal of ${action.title}`
        : statusOf(action) === 'running'
          ? `${action.title} is running.`
          : unavailable(action)
            ? NO_TERMINAL
            : null
    return [
      reason,
      action.title.length > NAME_FITS ? action.title : null,
      action.command,
      state?.exitCode !== null && state?.exitCode !== undefined
        ? `Exit code: ${state.exitCode}`
        : null,
      state?.error,
      state?.completedAt ? `Completed: ${state.completedAt}` : null,
    ]
      .filter(Boolean)
      .join('\n')
  }

  // An in-app confirmation can outlive its originating project, action or PTY.
  if (
    confirmation !== null &&
    (confirmation.projectId !== projectId ||
      !visible.includes(confirmation.action) ||
      (confirmation.action.runMode === 'current-terminal' &&
        (confirmation.chatId !== activeChatId || terminalUnavailable)))
  ) {
    setConfirmation(null)
  }
  if (
    trustRequest !== null &&
    (trustRequest.projectId !== projectId ||
      !visible.some((action) => action.id === trustRequest.action.id))
  ) {
    setTrustRequest(null)
  }

  function requestExecution(action: ActionControl): void {
    if (executeLockRef.current.has(action.id)) return
    const runningTab = bottomTabOf(action)
    if (runningTab !== undefined && projectId !== null) {
      onShowBottomTab?.(projectId, runningTab)
      return
    }
    // An untrusted file action goes straight to main, whose refusal opens the
    // trust dialog; that dialog replaces the ordinary confirmation.
    // `confirmed` stays false, so a stale list never skips a confirmation.
    if (action.source === 'file' && !action.trusted) {
      void execute(action, false)
      return
    }
    if (action.confirm) {
      setConfirmation({ action, projectId, chatId: activeChatId })
      return
    }
    void execute(action)
  }

  async function execute(action: ActionControl, confirmed = action.confirm): Promise<void> {
    if (executeLockRef.current.has(action.id)) return
    const targetChatId = activeChatId
    executeLockRef.current.add(action.id)
    const epoch = epochOf(runEpochRef.current, action.id) + 1
    runEpochRef.current[action.id] = epoch
    try {
      const state = await app.actions.execute(action.id, projectId, confirmed)
      if (!mountedRef.current || epochOf(runEpochRef.current, action.id) !== epoch) return
      setStates((previous) => ({ ...previous, [action.id]: state }))
      if (state.chat) onNewTerminal(state)
      if (state.bottomTabId !== undefined && projectId !== null) {
        onBottomTerminal(state, projectId, action)
      }
      if (state.modalTerminal !== undefined) onModalTerminal?.(state.modalTerminal, projectId)
      if (state.activeTerminal) {
        if (targetChatId === null || state.terminalCommand === undefined) {
          onError(NO_TERMINAL)
        } else {
          const cancel = writeSubmitLine((data) => {
            void app.terminals.write(targetChatId, data).catch((error: unknown) => {
              if (mountedRef.current) onError(message(error))
            })
          }, state.terminalCommand)
          cancelActionSubmitRef.current = cancel
        }
      }
    } catch (error) {
      if (mountedRef.current && epochOf(runEpochRef.current, action.id) === epoch) {
        const payload = parseAppErrorPayload(error)
        const prompt = payload === null ? null : actionTrustPromptOf(payload)
        if (prompt !== null) setTrustRequest({ action, projectId, prompt })
        else onError(message(error))
      }
    } finally {
      executeLockRef.current.delete(action.id)
    }
  }

  /**
   * `Run` in the trust dialog: trust exactly the digest shown, then run once
   * (spec Behaviour 11). A changed file fails the trust with `conflict`, so
   * nothing runs and the list reloads (Behaviour 12).
   */
  async function trustAndRun(action: ActionControl, prompt: ActionTrustPrompt): Promise<void> {
    try {
      await app.actions.trust(action.id, prompt.digest)
    } catch (error) {
      if (mountedRef.current) {
        onError(message(error))
        onReloadActions?.()
      }
      return
    }
    if (!mountedRef.current) return
    onReloadActions?.()
    await execute(action, true)
  }

  const renderAction = (action: ActionControl): React.JSX.Element => {
    const status = statusOf(action)
    const isRunning = status === 'running'
    return (
      <div key={action.id} className="nk-btn-group shrink-0" data-in-more="action">
        <button
          type="button"
          disabled={disabledOf(action)}
          title={detailsOf(action)}
          data-status={status}
          data-active={isRunning ? 'true' : 'false'}
          data-testid={testIdFor.actionButton(action.id)}
          className={cn(
            'nk-tb',
            isRunning && 'active text-info',
            status === 'failed' && 'text-error',
          )}
          onClick={() => requestExecution(action)}
          onContextMenu={(event) => {
            event.preventDefault()
            event.stopPropagation()
            setContextMenu({ action, x: event.clientX, y: event.clientY })
          }}
          onKeyDown={(event) => {
            if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) {
              event.preventDefault()
              const rect = event.currentTarget.getBoundingClientRect()
              setContextMenu({ action, x: rect.left, y: rect.bottom })
            }
          }}
        >
          <ActionGlyph action={action} status={status} />
          <span className="nk-action-name">{action.title}</span>
        </button>
      </div>
    )
  }

  const toggleMenu = (name: string | null, trigger: HTMLButtonElement): void => {
    if (groupMenu !== null && groupMenu.name === name) {
      setGroupMenu(null)
      return
    }
    const rect = trigger.getBoundingClientRect()
    setGroupMenu({ name, projectId, x: rect.left, y: rect.bottom, trigger })
  }

  // A group with two or more visible members is one trigger plus a menu; a
  // single member keeps its own button (action-groups spec Behaviour 5-6).
  const renderGroup = (entry: GroupEntry): React.JSX.Element => (
    <div key={`group:${entry.name}`} className="nk-btn-group shrink-0" data-in-more="action">
      <ActionMenuTrigger
        name={entry.name}
        title={`${entry.name} actions`}
        testId={testIdFor.actionGroup(entry.name)}
        actions={entry.actions}
        statusOf={statusOf}
        open={groupMenu?.name === entry.name}
        onToggle={(trigger) => toggleMenu(entry.name, trigger)}
      />
    </div>
  )

  const renderEntry = (entry: ActionEntry): React.JSX.Element => {
    if (entry.kind === 'action') return renderAction(entry.action)
    if (entry.actions.length === 1) return renderAction(entry.actions[0])
    return renderGroup(entry)
  }

  const hasActionsEntry = layout.some((entry) => entry.kind === 'actions')
  // Copy and Paste move into `More actions` only when the template has them.
  const moreTools: ActionMenuTool[] =
    isKanban || emptyWorkspace
      ? []
      : fixed
          .filter(
            ({ action }) =>
              isMoreTool(action) &&
              layout.some((entry) => entry.kind === 'buttons' && entry.buttons.includes(action)),
          )
          .map(({ label, action, icon }) => ({
            label,
            icon,
            disabled: terminalUnavailable,
            onSelect: () => {
              closeMenu()
              runFixed(action)
            },
          }))
  const moreEntries = isKanban || hasActionsEntry ? entries : []
  const hasMore = narrow && (moreTools.length > 0 || moreEntries.length > 0)

  /** Closes the menu of actions and gives focus back to its trigger. */
  function closeMenu(): void {
    groupMenu?.trigger.focus()
    setGroupMenu(null)
  }

  const openGroup = entries.find(
    (entry): entry is GroupEntry =>
      entry.kind === 'group' && entry.name === groupMenu?.name && entry.actions.length > 1,
  )
  // What the open menu lists now. It has nothing to show after a project
  // switch, when its group disappears, or when the row changes between buttons
  // and `More actions`; then it closes.
  const openMenu =
    filePath !== undefined || groupMenu === null || groupMenu.projectId !== projectId
      ? null
      : groupMenu.name === null
        ? hasMore
          ? {
              label: MORE_ACTIONS_LABEL,
              testId: TEST_ID.actionMoreMenu,
              tools: moreTools,
              sections: menuSections(moreEntries),
            }
          : null
        : openGroup !== undefined && !narrow
          ? {
              label: `${openGroup.name} actions`,
              testId: testIdFor.actionGroupMenu(openGroup.name),
              tools: [],
              sections: [{ title: null, actions: openGroup.actions }],
            }
          : null
  if (groupMenu !== null && openMenu === null) setGroupMenu(null)
  if (filePath !== undefined && newChatMenu !== null) setNewChatMenu(null)
  if (filePath !== undefined && contextMenu !== null) setContextMenu(null)

  const newChatButton = (
    <button
      type="button"
      disabled={!projectId || !onNewChat}
      className="nk-tb !px-2"
      aria-label={NEW_CHAT_LABEL}
      title={NEW_CHAT_LABEL}
      data-testid={TEST_ID.actionNewChat}
      onClick={() => {
        onNewChat?.()
      }}
      onContextMenu={(event) => {
        if (!projectId || !loadAgentProfiles || !onCreateAgentChat || !onConfigureAgents) return
        event.preventDefault()
        setNewChatMenu({ projectId, x: event.clientX, y: event.clientY })
      }}
      onKeyDown={(event) => {
        if (!projectId || !loadAgentProfiles || !onCreateAgentChat || !onConfigureAgents) return
        if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) {
          event.preventDefault()
          const rect = event.currentTarget.getBoundingClientRect()
          setNewChatMenu({ projectId, x: rect.left, y: rect.bottom })
        }
      }}
    >
      {isKanban ? (
        <TaskIcon
          icon={Icon.newChat}
          size={15}
          className={!projectId || !onNewChat ? 'text-ink-disabled' : 'text-ink-secondary'}
        />
      ) : (
        <Icon.newChat
          size={15}
          aria-hidden
          className={!projectId || !onNewChat ? 'text-ink-disabled' : 'text-ink-secondary'}
        />
      )}
    </button>
  )

  const renderFixedButton = (action: FixedAction): React.JSX.Element | null => {
    const item = fixedByAction.get(action)
    if (item === undefined) return null
    const isDisabled = !chatIsLive || !activeChatId
    const iconClass = isDisabled ? 'text-ink-disabled' : 'text-ink-secondary'
    return (
      <button
        type="button"
        disabled={isDisabled}
        className={item.iconOnly ? 'nk-tb !px-2' : 'nk-tb'}
        aria-label={item.iconOnly ? item.label : undefined}
        title={item.iconOnly ? item.label : undefined}
        data-fixed-action={item.action}
        onClick={() => {
          runFixed(item.action)
        }}
      >
        {item.iconOnly ? (
          // The prototype has the shared Copy and Paste shapes here.
          <item.icon size={15} aria-hidden className={iconClass} />
        ) : (
          <TaskIcon icon={item.icon} size={15} className={iconClass} />
        )}
        {item.iconOnly ? null : item.label}
      </button>
    )
  }

  const renderButton = (button: ActionBarButton): React.JSX.Element | null =>
    button === 'newChat' ? newChatButton : renderFixedButton(button)

  // A lone New session keeps its plain button group; every other group is a
  // named fieldset with the 1px hairline between its buttons (action-bar-layout
  // Behaviour 3).
  const renderButtonGroup = (buttons: ActionBarButton[]): React.JSX.Element => {
    const key = `buttons:${buttons.join('|')}`
    if (buttons.length === 1 && buttons[0] === 'newChat') {
      return (
        <div key={key} className="nk-btn-group nk-new-session-group shrink-0">
          {newChatButton}
        </div>
      )
    }
    return (
      <fieldset key={key} className="nk-btn-group max-w-full shrink-0 flex-wrap">
        <legend className="sr-only">{groupName(buttons)}</legend>
        {buttons.map((button, index) => (
          <div
            key={button}
            className="flex items-center"
            data-in-more={isMoreTool(button) ? 'tool' : undefined}
          >
            {index > 0 ? (
              // Toolbar separator from design reference (1px x 16px hairline)
              <span aria-hidden="true" className="h-4 w-px bg-edge" />
            ) : null}
            {renderButton(button)}
          </div>
        ))}
      </fieldset>
    )
  }

  const progressNode =
    projectTaskProgress ??
    (sessionTask ? <TaskProgressButton task={sessionTask} panel={taskPanel} /> : null)
  const fileAlert =
    fileStatus?.state === 'error' ? (
      <span
        role="alert"
        title={fileStatus.message ?? undefined}
        className="flex max-w-[320px] shrink items-center gap-1 truncate text-xs text-error"
      >
        <Icon.fail size={13} aria-hidden className="shrink-0" />
        <span className="truncate">{fileStatus.message}</span>
      </span>
    ) : null
  const moreButton = hasMore ? (
    <div className="nk-btn-group shrink-0">
      <ActionMenuTrigger
        more
        name={MORE_ACTIONS_LABEL}
        title={MORE_ACTIONS_LABEL}
        testId={TEST_ID.actionMore}
        actions={moreEntries.flatMap((entry) =>
          entry.kind === 'group' ? entry.actions : [entry.action],
        )}
        statusOf={statusOf}
        open={groupMenu !== null && groupMenu.name === null}
        onToggle={(trigger) => toggleMenu(null, trigger)}
      />
    </div>
  ) : null
  // Task progress and the actions-file alert travel with the configurable
  // actions (action-bar-layout Behaviour 6). An empty cluster renders nothing,
  // so it leaves no gap; a full one wraps inside itself (Behaviour 11).
  const actionsCluster =
    progressNode !== null || fileAlert !== null || moreButton !== null || entries.length > 0 ? (
      <div className="flex min-w-0 flex-wrap items-center gap-2 [.ml-auto_&]:justify-end">
        {progressNode}
        {fileAlert}
        {narrow ? moreButton : entries.map(renderEntry)}
      </div>
    ) : null
  const fileControls = (
    <>
      {fileWrap !== null ? (
        <div className="nk-btn-group nk-file-wrap shrink-0">
          <button
            type="button"
            className="nk-tb"
            aria-pressed={fileWrap.on}
            aria-label="Wrap lines"
            title="Wrap lines"
            data-testid={TEST_ID.fileWrap}
            onClick={fileWrap.onToggle}
          >
            <Icon.wrap
              size={15}
              aria-hidden
              className={fileWrap.on ? 'text-ink' : 'text-ink-secondary'}
            />
            <span className="[@media(max-width:640px)]:hidden">Wrap</span>
          </button>
        </div>
      ) : null}
      {markdownView !== null ? <FileViewSwitch {...markdownView} /> : null}
    </>
  )

  const renderLayoutEntry = (entry: ActionBarEntry): React.ReactNode => {
    if (entry.kind === 'buttons') {
      if (emptyWorkspace) return null
      const buttons = narrow ? entry.buttons.filter((item) => !isMoreTool(item)) : entry.buttons
      return buttons.length > 0 ? renderButtonGroup(buttons) : null
    }
    if (entry.kind === 'actions') return <Fragment key="actions">{actionsCluster}</Fragment>
    return null
  }
  // Entries after `{spacer}` join the right-aligned part of the row.
  const spacerIndex = layout.findIndex((entry) => entry.kind === 'spacer')
  const leftEntries = spacerIndex === -1 ? layout : layout.slice(0, spacerIndex)
  const rightEntries = spacerIndex === -1 ? [] : layout.slice(spacerIndex + 1)

  const newTaskButton =
    kanbanControls?.phase === 'ready' && !kanbanControls.isReviewing ? (
      <button
        type="button"
        className="nk-tb"
        data-testid={TEST_ID.kanbanNewTask}
        data-new-task
        disabled={kanbanControls.creatingBusy}
        onClick={kanbanControls.onNewTask}
      >
        <TaskIcon icon={Icon.plus} size={15} className="nk-tb-icon text-ink-secondary" />
        New task
      </button>
    ) : null
  const spokenTaskActive = spokenTask !== undefined && spokenTask.phase !== 'idle'
  if (emptyWorkspace && (!hasActionsEntry || entries.length === 0)) return null

  const toolbar = (
    <div
      ref={rowRef}
      role="toolbar"
      aria-label="Agent controls"
      className="nk-action-row flex shrink-0 flex-wrap items-center gap-2 bg-panel border-b border-edge px-3 py-2"
      data-testid={TEST_ID.actionRowSlot}
      data-kanban={isKanban ? 'true' : undefined}
    >
      {isKanban ? (
        <>
          {kanbanControls?.isReviewing ? (
            <div className="nk-btn-group nk-btn-solo shrink-0">
              <button
                type="button"
                className="nk-tb"
                data-testid={TEST_ID.kanbanReviewBack}
                aria-label="Back"
                title="Back"
                onClick={kanbanControls.onCloseReview}
              >
                <TaskIcon icon={Icon.back} size={15} className="nk-tb-icon text-ink-secondary" />
                Back
              </button>
            </div>
          ) : null}
          <div className="nk-btn-group nk-btn-solo nk-btn-icon shrink-0">{newChatButton}</div>
          <div className="nk-btn-group nk-btn-solo nk-btn-icon shrink-0">
            <button
              type="button"
              className="nk-tb !px-2"
              aria-label="Refresh"
              title="Refresh"
              data-testid={TEST_ID.kanbanBoardRefresh}
              disabled={!kanbanControls || kanbanControls.refreshing}
              onClick={kanbanControls?.onRefresh}
            >
              <TaskIcon
                icon={Icon.retry}
                size={15}
                className={cn('text-ink-secondary', kanbanControls?.refreshing && 'animate-spin')}
              />
            </button>
          </div>
          {spokenTask ? (
            <AddTaskGroup newTask={newTaskButton} control={spokenTask} />
          ) : newTaskButton !== null ? (
            <div className="nk-btn-group shrink-0">{newTaskButton}</div>
          ) : null}
          {spokenTask ? <SpokenTaskStatus phase={spokenTask.phase} /> : null}
          {kanbanControls?.listShown ? (
            <>
              <fieldset className="nk-btn-group nk-task-sort shrink-0" data-list-controls>
                <legend className="sr-only">Task sort</legend>
                <label htmlFor="kanban-sort-by" className="sr-only">
                  Sort by
                </label>
                <select
                  id="kanban-sort-by"
                  className="h-[30px] rounded-[var(--radius-md)] border-none bg-transparent px-2 text-sm text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink cursor-pointer"
                  value={kanbanControls.sortState.sortBy}
                  onChange={(event) => {
                    kanbanControls.onSortByChange(event.target.value as KanbanSortBy)
                  }}
                  data-testid={TEST_ID.kanbanSortBy}
                >
                  <option value="slug">Slug</option>
                  <option value="priority">Priority</option>
                </select>
                <span aria-hidden="true" className="nk-btn-divider h-4 w-px bg-edge" />
                <button
                  type="button"
                  className="nk-tb !px-2"
                  aria-label={
                    kanbanControls.sortState.direction === 'asc'
                      ? 'Sort ascending'
                      : 'Sort descending'
                  }
                  title={kanbanControls.sortState.direction === 'asc' ? 'Ascending' : 'Descending'}
                  data-testid={TEST_ID.kanbanSortDirection}
                  onClick={kanbanControls.onToggleSortDirection}
                >
                  {kanbanControls.sortState.direction === 'asc' ? (
                    <TaskIcon icon={Icon.sortAsc} size={15} className="text-ink-secondary" />
                  ) : (
                    <TaskIcon icon={Icon.sortDesc} size={15} className="text-ink-secondary" />
                  )}
                </button>
              </fieldset>
              <div className="nk-btn-group nk-task-search-group shrink-0" data-list-controls>
                <KanbanSearch
                  query={kanbanControls.searchQuery}
                  onQueryChange={kanbanControls.onSearchQueryChange}
                  compact={spokenTaskActive}
                />
              </div>
            </>
          ) : null}
          <div className="nk-action-end ml-auto flex min-w-0 flex-wrap items-center justify-end gap-2">
            {actionsCluster}
            {fileControls}
          </div>
        </>
      ) : (
        <>
          {leftEntries.map(renderLayoutEntry)}
          <div className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-2">
            {rightEntries.map(renderLayoutEntry)}
            {hasActionsEntry ? null : (
              <>
                {progressNode}
                {fileAlert}
                {moreButton}
              </>
            )}
            {fileControls}
          </div>
        </>
      )}
      {newChatMenu && loadAgentProfiles && onCreateAgentChat && onConfigureAgents ? (
        <NewChatAgentMenu
          state={newChatMenu}
          loadProfiles={loadAgentProfiles}
          onCreateChat={onCreateAgentChat}
          onConfigureAgents={onConfigureAgents}
          onClose={() => setNewChatMenu(null)}
        />
      ) : null}
      {contextMenu !== null ? (
        <ActionContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          command={contextMenu.action.command}
          onClose={() => setContextMenu(null)}
        />
      ) : null}
      {openMenu !== null && groupMenu !== null ? (
        <ActionGroupMenu
          {...openMenu}
          x={groupMenu.x}
          y={groupMenu.y}
          statusOf={statusOf}
          disabledOf={disabledOf}
          detailsOf={detailsOf}
          onSelect={(action) => {
            closeMenu()
            requestExecution(action)
          }}
          onCopy={(action, x, y) => {
            closeMenu()
            setContextMenu({ action, x, y })
          }}
          onClose={closeMenu}
        />
      ) : null}
    </div>
  )

  const fileNameOffset = filePath === undefined ? 0 : filePath.lastIndexOf('/') + 1
  return (
    <>
      {filePath === undefined ? (
        <>
          <TaskProgressSlot.Provider value={progressSlot}>{toolbar}</TaskProgressSlot.Provider>
          {projectTaskProgress ? <div ref={setProgressSlot} className="contents" /> : null}
        </>
      ) : (
        <div role="toolbar" aria-label="File controls" className="nk-file-bar">
          <h1 className="nk-file-bar-path" title={filePath}>
            <span className="text-ink-secondary">{filePath.slice(0, fileNameOffset)}</span>
            {filePath.slice(fileNameOffset)}
          </h1>
          {fileControls}
        </div>
      )}
      {filePath === undefined && sessionTask && taskPanel.isOpen ? (
        <SessionTaskProgressPanel task={sessionTask} panel={taskPanel} />
      ) : null}
      {confirmation !== null
        ? createPortal(
            <ConfirmDialog
              title={`Run ${confirmation.action.title}?`}
              body={confirmation.action.command}
              confirmLabel="Run"
              onCancel={() => setConfirmation(null)}
              onConfirm={() => {
                setConfirmation(null)
                void execute(confirmation.action)
              }}
            />,
            document.body,
          )
        : null}
      {trustRequest !== null
        ? createPortal(
            <ConfirmDialog
              title={`Run ${trustRequest.prompt.title}?`}
              body={`This action comes from ${ACTION_FILE_PATH} in the repository. Check the command before it runs.`}
              confirmLabel="Run"
              onCancel={() => setTrustRequest(null)}
              onConfirm={() => {
                const { action, prompt } = trustRequest
                setTrustRequest(null)
                void trustAndRun(action, prompt)
              }}
            >
              <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 text-xs">
                <dt className="text-ink-muted">Command</dt>
                <dd className="m-0 min-w-0">
                  <code className="whitespace-pre-wrap break-all font-mono text-ink">
                    {trustRequest.prompt.command}
                  </code>
                </dd>
                <dt className="text-ink-muted">Working directory</dt>
                <dd className="m-0 min-w-0 break-all font-mono text-ink">
                  {trustRequest.prompt.cwd}
                </dd>
                <dt className="text-ink-muted">Run mode</dt>
                <dd className="m-0 text-ink">{RUN_MODE_LABELS[trustRequest.prompt.runMode]}</dd>
              </dl>
            </ConfirmDialog>,
            document.body,
          )
        : null}
    </>
  )
}
