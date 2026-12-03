import type { ActionInput } from './actions-schema'
import type { ChatInfo } from './chats-contract'

export type { ActionInput } from './actions-schema'

export interface ActionControl extends ActionInput {
  id: string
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
