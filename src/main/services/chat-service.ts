import { randomUUID } from 'node:crypto'
import type { ChatInfo, ChatLaunchIdentity } from '@shared/ipc-contract'
import { AppError } from '@shared/ipc-error'
import type Database from 'better-sqlite3'
import { shellDisplayName } from './terminal/terminal-service'

// ChatService: chat list/create/remove scoped to a project (spec Business
// rules: the name is `[shell]` with an optional agent profile name and duplicates
// within one project are allowed — identity is the id). A chat is removed
// only by project removal (cascade) or by its terminal exiting (spec
// Behaviour 11) — that policy lives in the IPC layer, this service owns the
// row. Application quit never removes chats.

export interface ChatServiceDeps {
  db: Database.Database
  /**
   * Display name for newly created chats (the platform shell, spec
   * Behaviour 3). Injectable for tests; defaults to the same shell
   * configuration the PTY spawns with (process.platform-based). The
   * per-project form (spec project-shell-selection) receives the project id
   * and resolves the project's stored shell choice in the composition root.
   */
  chatName?: () => string
  chatNameForProject?: (projectId: string) => string
}

interface ChatRow {
  id: string
  project_id: string
  name: string
  task_ref: string | null
  agent_name: string | null
  custom_name: string | null
  hidden: number
  created_at: string
}

/** Manual session name limit (spec session-titles Business rules). */
export const CHAT_CUSTOM_NAME_MAX_LENGTH = 120

// Control characters (C0, DEL, C1) are not allowed in a manual session name.
// biome-ignore lint/suspicious/noControlCharactersInRegex: the rule rejects exactly these characters
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f-\u009f]/

function toInfo(row: ChatRow): ChatInfo {
  return {
    id: row.id,
    projectId: row.project_id,
    name: row.name,
    ...(row.task_ref === null ? {} : { taskRef: row.task_ref }),
    ...(row.agent_name === null ? {} : { agentName: row.agent_name }),
    ...(row.custom_name === null ? {} : { customName: row.custom_name }),
    ...(row.hidden === 0 ? {} : { hidden: true }),
  }
}

export class ChatService {
  private readonly db: Database.Database
  private readonly chatName: () => string
  private readonly chatNameForProject: (projectId: string) => string

  constructor(deps: ChatServiceDeps) {
    this.db = deps.db
    this.chatName = deps.chatName ?? (() => shellDisplayName())
    this.chatNameForProject = deps.chatNameForProject ?? (() => this.chatName())
  }

  list(projectId: string): ChatInfo[] {
    const rows = this.db
      .prepare(
        'SELECT id, project_id, name, task_ref, agent_name, custom_name, hidden FROM chats WHERE project_id = ? ORDER BY created_at, name',
      )
      .all(projectId) as ChatRow[]
    return rows.map(toInfo)
  }

  /**
   * Creates a chat with no naming form (spec Behaviour 3): the name is the
   * project's shell display label in brackets (spec project-shell-selection; the
   * platform default, e.g. "PowerShell" on win32, when the project has no
   * shell choice) and may repeat within a project — the generated id is the
   * identity.
   */
  create(projectId: string): ChatInfo {
    return this.insert(projectId, this.formatName(projectId, 'chats:create'), 'chats:create')
  }

  /**
   * Inserts a chat with a main-owned `[shell] profile` name. Task launch supplies
   * the agent profile name. `chats:create` does not accept a name from the
   * renderer; `channel` names the flow that owns the name (and its errors).
   */
  createNamed(
    projectId: string,
    name: string,
    channel: string,
    identity: ChatLaunchIdentity = {},
  ): ChatInfo {
    return this.insert(projectId, this.formatName(projectId, channel, name), channel, identity)
  }

  private formatName(projectId: string, channel: string, profileName?: string): string {
    const shellName = this.chatNameForProject(projectId).trim()
    const profile = profileName?.trim()
    if (shellName.length === 0 || profile === '') {
      throw new AppError('validation', 'Chat name must not be empty.', channel)
    }
    return `[${shellName}]${profile === undefined ? '' : ` ${profile}`}`
  }

  private insert(
    projectId: string,
    name: string,
    channel: string,
    identity: ChatLaunchIdentity = {},
  ): ChatInfo {
    for (const value of [identity.taskRef, identity.agentName]) {
      if (value !== undefined && (typeof value !== 'string' || value.trim().length === 0)) {
        throw new AppError('validation', 'Chat launch identity must not be empty.', channel)
      }
    }
    const project = this.db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId)
    if (!project) {
      throw new AppError('not_found', 'Project not found.', channel)
    }

    const id = randomUUID()
    try {
      this.db
        .prepare(
          'INSERT INTO chats (id, project_id, name, created_at, task_ref, agent_name) VALUES (?, ?, ?, ?, ?, ?)',
        )
        .run(
          id,
          projectId,
          name,
          new Date().toISOString(),
          identity.taskRef ?? null,
          identity.agentName ?? null,
        )
    } catch (error) {
      console.error(`[sqlite] ${channel} failed:`, error)
      throw new AppError('sqlite', 'Database error.', channel)
    }

    const info: ChatInfo = {
      id,
      projectId,
      name,
      ...(identity.taskRef === undefined ? {} : { taskRef: identity.taskRef }),
      ...(identity.agentName === undefined ? {} : { agentName: identity.agentName }),
    }
    return info
  }

  get(chatId: string): ChatInfo | null {
    const row = this.db
      .prepare(
        'SELECT id, project_id, name, task_ref, agent_name, custom_name, hidden FROM chats WHERE id = ?',
      )
      .get(chatId) as ChatRow | undefined
    return row ? toInfo(row) : null
  }

  /**
   * Sets or clears the user-given session name (spec session-titles
   * Behaviour 8-10). The value is trimmed; null or an empty string clears it.
   * An invalid value is rejected, never truncated.
   */
  rename(chatId: string, name: string | null, channel = 'chats:rename'): ChatInfo {
    const trimmed = name === null ? '' : name.trim()
    // Characters are code points, as in the terminal-title limit.
    if (Array.from(trimmed).length > CHAT_CUSTOM_NAME_MAX_LENGTH) {
      throw new AppError(
        'validation',
        `Session name must be at most ${CHAT_CUSTOM_NAME_MAX_LENGTH} characters.`,
        channel,
      )
    }
    if (CONTROL_CHARACTERS.test(trimmed)) {
      throw new AppError('validation', 'Session name must not contain control characters.', channel)
    }
    let changes: number
    try {
      changes = this.db
        .prepare('UPDATE chats SET custom_name = ? WHERE id = ?')
        .run(trimmed.length === 0 ? null : trimmed, chatId).changes
    } catch (error) {
      console.error(`[sqlite] ${channel} failed:`, error)
      throw new AppError('sqlite', 'Database error.', channel)
    }
    const chat = changes === 0 ? null : this.get(chatId)
    if (chat === null) {
      throw new AppError('not_found', 'Chat not found.', channel)
    }
    return chat
  }

  /** Hides a chat in the Sessions list or shows it again (spec left-panel). */
  setHidden(chatId: string, hidden: boolean): ChatInfo {
    const channel = 'chats:setHidden'
    let changes: number
    try {
      changes = this.db
        .prepare('UPDATE chats SET hidden = ? WHERE id = ?')
        .run(hidden ? 1 : 0, chatId).changes
    } catch (error) {
      console.error(`[sqlite] ${channel} failed:`, error)
      throw new AppError('sqlite', 'Database error.', channel)
    }
    const chat = changes === 0 ? null : this.get(chatId)
    if (chat === null) {
      throw new AppError('not_found', 'Chat not found.', channel)
    }
    return chat
  }

  /**
   * Removes one chat row (terminal-exit close flow). Idempotent: removing an
   * unknown id is a safe no-op so exit races never fail the close flow.
   */
  remove(chatId: string): void {
    this.db.prepare('DELETE FROM chats WHERE id = ?').run(chatId)
  }
}
