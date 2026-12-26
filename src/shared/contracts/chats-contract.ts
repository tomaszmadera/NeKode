export type SessionStatus = 'running' | 'waiting' | 'idle'

export interface SessionTaskProgress {
  taskId: string
  step: number
  totalSteps: number
  taskTitle?: string
  stepName?: string
  fix?: number
  review?: number
  stepNames?: readonly string[]
  ariaLabel?: string
  label?: string
  stale?: boolean
  staleReason?: string
}

/** Launch-time display identity, independent of mutable agent profile definitions. */
export interface ChatLaunchIdentity {
  taskRef?: string
  agentName?: string
}

// A chat is a terminal session listed under a project (spec Data/API).
export interface ChatInfo extends ChatLaunchIdentity {
  id: string
  projectId: string
  name: string
  /** User-given session name (spec session-titles); outranks every other label. */
  customName?: string
  /** Set aside in the Sessions list and skipped by Ctrl+Tab (spec left-panel); absent when visible. */
  hidden?: true
  status?: SessionStatus
}
