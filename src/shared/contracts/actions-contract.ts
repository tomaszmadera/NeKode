import type { ActionInput } from './actions-schema'
import type { ChatInfo } from './chats-contract'

export type { ActionInput } from './actions-schema'

/** Path of the project actions file, relative to the project root. */
export const ACTION_FILE_PATH = '.nekode/actions.json'

/**
 * `AppErrorPayload.detail` of an `actions:execute` refusal for an untrusted
 * file action (project-actions-file spec Data/API). The payload `data` holds
 * the fields of `ActionTrustPrompt`; the renderer opens the trust dialog.
 */
export const ACTION_UNTRUSTED = 'ACTION_UNTRUSTED'

/** Configured action stored in SQLite. */
export interface DatabaseActionControl extends ActionInput {
  id: string
  source: 'database'
}

/**
 * Action read from `.nekode/actions.json`: scope `project`, id
 * `file:<projectId>:<file id>`, the document revision it was read from, and
 * whether the trust store holds the digest of its executable fields.
 */
export interface FileActionControl extends ActionInput {
  id: string
  source: 'file'
  fileRevision: number
  trusted: boolean
}

export type ActionControl = DatabaseActionControl | FileActionControl

/** State of one file-capable project's `.nekode/actions.json`. */
export interface ActionFileStatus {
  projectId: string
  state: 'absent' | 'ok' | 'error'
  /** Document revision when `ok`; otherwise null. */
  revision: number | null
  /** Error message when `error`; otherwise null. */
  message: string | null
}

/** `actions:list` result: database and file actions plus one status per project file. */
export interface ActionList {
  actions: ActionControl[]
  files: ActionFileStatus[]
}

/**
 * `actions:changed` payload (project-actions-file spec Behaviour 18-19): the
 * project's `.nekode/actions.json` changed outside an `actions:*` call, or
 * the project was added; the renderer lists the actions again.
 */
export interface ActionsChangedEvent {
  projectId: string
}

/** Structural guard for the preload event listener. */
export function isActionsChangedEvent(value: unknown): value is ActionsChangedEvent {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as Record<string, unknown>).projectId === 'string'
  )
}

/** What the trust dialog shows, and the digest `actions:trust` must echo. */
export interface ActionTrustPrompt {
  digest: string
  title: string
  command: string
  /** Working directory the action would run in, resolved against the project root. */
  cwd: string
  runMode: ActionInput['runMode']
}

const RUN_MODES: readonly string[] = [
  'background',
  'new-terminal',
  'bottom-terminal',
  'current-terminal',
  'modal',
]

/** The trust prompt carried by an `ACTION_UNTRUSTED` error, or null for any other error. */
export function actionTrustPromptOf(error: {
  detail?: string
  data?: Readonly<Record<string, string>>
}): ActionTrustPrompt | null {
  const data = error.data
  if (error.detail !== ACTION_UNTRUSTED || data === undefined) return null
  const { digest, title, command, cwd, runMode } = data
  if (
    typeof digest !== 'string' ||
    typeof title !== 'string' ||
    typeof command !== 'string' ||
    typeof cwd !== 'string' ||
    typeof runMode !== 'string' ||
    !RUN_MODES.includes(runMode)
  )
    return null
  return { digest, title, command, cwd, runMode: runMode as ActionInput['runMode'] }
}

export interface ModalTerminalSession {
  id: string
  title: string
  command: string
  cwd: string
}

export interface ActionExecution {
  status: 'idle' | 'running' | 'success' | 'failed'
  exitCode: number | null
  completedAt: string | null
  error: string | null
  chat?: ChatInfo
  /**
   * New-terminal delivery waits until its terminal view is subscribed and ready.
   */
  terminalCommand?: string
  terminalCwd?: string
  /**
   * Bottom-terminal delivery addresses the new bottom tab (never a chat): the
   * renderer opens the panel, adds the tab, and writes terminalCommand plus CR
   * once that tab's terminal is subscribed. Success means delivery, so the
   * exit code is null and the shell command's later exit is not tracked.
   */
  bottomTabId?: string
  /**
   * Current-terminal delivery: the renderer writes terminalCommand plus one CR
   * into the chat that was active when the action was invoked, through the
   * existing terminals:write and split-write helper. Success means delivery
   * acceptance; the exit code is null and nothing is tracked afterwards.
   */
  activeTerminal?: boolean
  /** One fresh auxiliary terminal owned by the action dialog. */
  modalTerminal?: ModalTerminalSession
}
