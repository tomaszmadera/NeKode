import { type ChildProcess, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { statSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import { createBottomTabId } from '@shared/bottom-tab-id'
import {
  type AppNotificationInput,
  NOTIFICATION_MESSAGE_MAX,
  NOTIFICATION_TITLE_MAX,
} from '@shared/contracts/notifications-contract'
import {
  ACTION_FILE_PATH,
  ACTION_UNTRUSTED,
  type ActionControl,
  type ActionExecution,
  type ActionFileStatus,
  type ActionInput,
  type ActionList,
  type ChatInfo,
  type DatabaseActionControl,
  type FileActionControl,
} from '@shared/ipc-contract'
import { AppError } from '@shared/ipc-error'
import { projectEnvironment, projectWslLocation } from '@shared/project-environment'
import type Database from 'better-sqlite3'
import {
  type ActionFileDocument,
  type ActionFileRead,
  ActionFileStore,
  actionFileConflict,
  actionTrustDigest,
  cwdProblem,
  emptyActionFileDocument,
  type FileAction,
  fileActionCwd,
  fileActionId,
  parseActionFileDocument,
  parseFileActionId,
  serializeActionFileDocument,
} from './action-file'
import { isInside } from './kanban/local-task-file'
import { wrapSqliteError } from './project-service'

interface ActionRow {
  id: string
  project_id: string | null
  scope: 'global' | 'project'
  title: string
  icon: string | null
  group_name: string | null
  command: string
  cwd: string | null
  run_mode: ActionInput['runMode']
  confirm: number
  sort_order: number
}

export interface BackgroundChild {
  stop(): void
}

export interface ActionServiceDeps {
  db: Database.Database
  startBackground?: (
    command: string,
    cwd: string,
    done: (exitCode: number | null, error?: string) => void,
  ) => BackgroundChild | undefined
  createChat: (projectId: string) => ChatInfo
  /**
   * Kept on the dependency so a test fails if execute spawns the PTY.
   * The chat view spawns after it subscribes to terminal data.
   */
  createTerminal: (chatId: string, cwd: string) => string
  /**
   * Bottom-terminal delivery: one fresh id per execution, `bottom:<projectId>:<token>`
   * (src/shared/bottom-tab-id.ts). The renderer creates the tab, spawns the
   * PTY through terminals:create, and writes the command after it is ready.
   * Injectable for tests; production wiring uses createBottomTabId.
   */
  createBottomTabId?: (projectId: string) => string
  isDirectory?: (path: string) => boolean
  /** Shows the result of a background run (center-layout spec Behaviour 14). */
  notify?: (input: AppNotificationInput) => void
  /** Reads `.nekode/actions.json` (project-actions-file spec); injectable for tests. */
  files?: ActionFileStore
  now?: () => Date
}

/** A file action as last read, keyed by its IPC id. */
interface CachedFileAction {
  projectId: string
  control: FileActionControl
}

/** Local and WSL projects read `.nekode/actions.json`; SSH and malformed paths do not. */
function isFileCapable(path: string): boolean {
  const kind = projectEnvironment(path).kind
  return kind === 'local' || kind === 'wsl'
}

function fileControl(
  projectId: string,
  action: FileAction,
  revision: number,
  trusted: boolean,
): FileActionControl {
  return {
    id: fileActionId(projectId, action.id),
    source: 'file',
    scope: 'project',
    projectId,
    title: action.title.trim(),
    icon: action.icon,
    group: action.group,
    command: action.command.trim(),
    cwd: action.cwd,
    runMode: action.runMode,
    confirm: action.confirm,
    sortOrder: action.sortOrder,
    fileRevision: revision,
    trusted,
  }
}

/** Same executable fields, so the same trust digest (spec Behaviour 10). */
function sameExecutable(left: FileActionControl, right: FileActionControl): boolean {
  return left.command === right.command && left.cwd === right.cwd && left.runMode === right.runMode
}

function byOrder(left: ActionControl, right: ActionControl): number {
  if (left.sortOrder !== right.sortOrder) return left.sortOrder - right.sortOrder
  if (left.title !== right.title) return left.title < right.title ? -1 : 1
  return left.id < right.id ? -1 : left.id > right.id ? 1 : 0
}

interface RunningChild {
  stop: () => void
  projectId: string | null
  epoch: number
}

// shell: true is cmd.exe on Windows. Killing only that pid leaves the command.
function killSpawnedShell(child: ChildProcess): void {
  if (child.exitCode !== null || child.signalCode !== null) return
  const pid = child.pid
  if (process.platform === 'win32' && pid !== undefined) {
    const killer = spawn('taskkill', ['/PID', String(pid), '/T', '/F'], {
      windowsHide: true,
      stdio: 'ignore',
    })
    killer.unref()
    killer.once('error', () => {
      try {
        child.kill()
      } catch {
        // The pid already exited between the check and the signal.
      }
    })
    return
  }
  // POSIX: shell: true is /bin/sh -c, which may fork the command instead of
  // exec'ing it. The child leads its own process group (detached below), so
  // signalling the negative pid stops the shell and everything it started.
  if (process.platform !== 'win32' && pid !== undefined) {
    try {
      process.kill(-pid, 'SIGTERM')
      return
    } catch {
      // No such group (already gone, or not a group leader): fall back below.
    }
  }
  try {
    child.kill()
  } catch {
    // The pid already exited between the check and the signal.
  }
}

function startBackground(
  command: string,
  cwd: string,
  done: (exitCode: number | null, error?: string) => void,
): BackgroundChild {
  const child = spawn(command, {
    cwd,
    shell: true,
    windowsHide: true,
    stdio: 'ignore',
    // POSIX only: a new process group lets stop() take the whole tree. On
    // Windows detached would open a new console; taskkill /T covers the tree.
    ...(process.platform === 'win32' ? {} : { detached: true }),
  })
  let settled = false
  const finish = (exitCode: number | null, error?: string): void => {
    if (settled) return
    settled = true
    done(exitCode, error)
  }
  child.once('error', (error) => {
    finish(null, error.message)
  })
  child.once('close', (code) => {
    finish(code)
  })
  return {
    stop() {
      killSpawnedShell(child)
    },
  }
}

function cutText(text: string, max: number): string {
  const trimmed = text.trim()
  return trimmed.length > max ? `${trimmed.slice(0, max - 1)}…` : trimmed
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

function toControl(row: ActionRow): DatabaseActionControl {
  return {
    id: row.id,
    source: 'database',
    scope: row.scope,
    projectId: row.project_id,
    title: row.title,
    icon: row.icon,
    group: row.group_name,
    command: row.command,
    cwd: row.cwd,
    runMode: row.run_mode,
    confirm: row.confirm === 1,
    sortOrder: row.sort_order,
  }
}

const FILE_ID = /^[A-Za-z0-9._-]{1,64}$/

/**
 * `Move actions` cwd rule (spec Business rules): an absolute cwd inside the
 * project root becomes relative with `/` separators (the root itself is
 * `null`); any other cwd stays as stored. The comparison is lexical on the
 * stored paths; drive-letter paths compare without case, as Windows does.
 */
function movedCwd(root: string, cwd: string | null): string | null {
  if (cwd === null) return null
  const normalize = (path: string): string => path.replace(/\\/g, '/').replace(/\/+$/, '')
  const base = normalize(root)
  const target = normalize(cwd)
  const fold = /^[A-Za-z]:/.test(base)
  const compareBase = fold ? base.toLowerCase() : base
  const compareTarget = fold ? target.toLowerCase() : target
  if (compareTarget === compareBase) return null
  if (!isInside(compareBase, compareTarget)) return cwd
  return target
    .slice(base.length + 1)
    .split('/')
    .filter((segment) => segment !== '' && segment !== '.')
    .join('/')
}

/** Stored form of a group name: trimmed, and an empty result is no group. */
function groupOf(value: string | null): string | null {
  const trimmed = value?.trim() ?? ''
  return trimmed === '' ? null : trimmed
}

const TRUST_UPSERT = `INSERT INTO action_trust (project_id, action_id, digest, trusted_at) VALUES (?, ?, ?, ?)
  ON CONFLICT (project_id, action_id) DO UPDATE SET digest = excluded.digest, trusted_at = excluded.trusted_at`

/** `actions:moveToFile` found the project's database actions changed during the file write. */
function movedActionsChanged(channel: string): AppError {
  return new AppError(
    'conflict',
    'The actions stored in NeKode changed during the move. Reload and try again.',
    channel,
  )
}

const idle: ActionExecution = { status: 'idle', exitCode: null, completedAt: null, error: null }

export class ActionService {
  readonly #deps: ActionServiceDeps
  readonly #status = new Map<string, ActionExecution>()
  readonly #runEpoch = new Map<string, number>()
  readonly #runs = new Map<string, RunningChild>()
  readonly #files: ActionFileStore
  readonly #fileActions = new Map<string, CachedFileAction>()
  /**
   * Cache ordering (review R1-3): every read of a project's file takes a
   * stamp before it starts, and every cache change records the stamp it
   * applied. A read that finishes after a later-started read or write of
   * the same project is stale and leaves the cache alone, so an older read
   * can never forget a newer action or stop its child.
   */
  #stampCounter = 0
  readonly #appliedStamp = new Map<string, number>()

  constructor(deps: ActionServiceDeps) {
    this.#deps = deps
    this.#files = deps.files ?? new ActionFileStore()
  }

  /** Database actions only, in configured order. */
  list(): DatabaseActionControl[] {
    try {
      return (
        this.#deps.db
          .prepare('SELECT * FROM actions ORDER BY sort_order, title, id')
          .all() as ActionRow[]
      ).map(toControl)
    } catch (error) {
      throw wrapSqliteError(error, 'actions:list')
    }
  }

  /** Registered local and WSL projects: the ones whose `.nekode/actions.json` is read. */
  fileProjects(): Array<{ id: string; path: string; environment: 'local' | 'wsl' }> {
    let projects: Array<{ id: string; path: string }>
    try {
      projects = this.#deps.db.prepare('SELECT id, path FROM projects ORDER BY id').all() as Array<{
        id: string
        path: string
      }>
    } catch (error) {
      throw wrapSqliteError(error, 'actions:list')
    }
    return projects.flatMap((project) => {
      const kind = projectEnvironment(project.path).kind
      return kind === 'local' || kind === 'wsl' ? [{ ...project, environment: kind }] : []
    })
  }

  /**
   * `actions:list` (project-actions-file spec Behaviour 4-5): database actions
   * plus the actions of every file-capable project's `.nekode/actions.json`,
   * and one file status per such project. An invalid or unreadable file lists
   * none of its actions and leaves the other sources unaffected. A file
   * action that disappears from a reload stops its background child, as a
   * deletion does (Behaviour 20).
   */
  async listAll(): Promise<ActionList> {
    const database = this.list()
    const capable = this.fileProjects()
    const reads = await Promise.all(
      capable.map(
        async (
          project,
        ): Promise<
          | { project: { id: string }; stamp: number; read: ActionFileRead; error?: undefined }
          | { project: { id: string }; stamp: number; error: AppError }
        > => {
          const stamp = this.#nextStamp()
          try {
            return { project, stamp, read: await this.#files.read(project.path, 'actions:list') }
          } catch (error) {
            if (!(error instanceof AppError)) throw error
            return { project, stamp, error }
          }
        },
      ),
    )
    const files: ActionFileStatus[] = []
    const fileActions: FileActionControl[] = []
    const listed = new Set(capable.map((project) => project.id))
    for (const [id, cached] of this.#fileActions) {
      if (!listed.has(cached.projectId)) this.#forgetFileAction(id)
    }
    for (const entry of reads) {
      const projectId = entry.project.id
      if (entry.error !== undefined) {
        files.push({ projectId, state: 'error', revision: null, message: entry.error.message })
        // An invalid file stops its children like a deletion; any other read
        // failure (IO error, read deadline) keeps them and their status (Behaviour 20).
        if (entry.error.code === 'validation_error')
          this.#replaceFileActions(projectId, [], entry.stamp)
        continue
      }
      if (entry.read.state === 'absent') {
        files.push({ projectId, state: 'absent', revision: null, message: null })
        this.#replaceFileActions(projectId, [], entry.stamp)
        continue
      }
      const { document } = entry.read
      files.push({ projectId, state: 'ok', revision: document.revision, message: null })
      const controls = document.actions.map((action) =>
        fileControl(
          projectId,
          action,
          document.revision,
          this.#isTrusted(projectId, action.id, actionTrustDigest(action), 'actions:list'),
        ),
      )
      this.#replaceFileActions(projectId, controls, entry.stamp)
      fileActions.push(...controls)
    }
    return { actions: [...database, ...fileActions].sort(byOrder), files }
  }

  create(input: ActionInput): DatabaseActionControl {
    this.#validate(input)
    const id = randomUUID()
    const group = groupOf(input.group)
    try {
      this.#deps.db
        .prepare(`INSERT INTO actions
        (id, project_id, scope, title, icon, group_name, command, cwd, run_mode, confirm, sort_order)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(
          id,
          input.projectId,
          input.scope,
          input.title.trim(),
          input.icon,
          group,
          input.command.trim(),
          input.cwd,
          input.runMode,
          input.confirm ? 1 : 0,
          input.sortOrder,
        )
    } catch (error) {
      throw wrapSqliteError(error, 'actions:create')
    }
    return {
      ...input,
      id,
      source: 'database',
      title: input.title.trim(),
      group,
      command: input.command.trim(),
    }
  }

  update(id: string, input: ActionInput): DatabaseActionControl {
    this.#validate(input)
    const group = groupOf(input.group)
    try {
      const result = this.#deps.db
        .prepare(`UPDATE actions SET
        project_id = ?, scope = ?, title = ?, icon = ?, group_name = ?, command = ?, cwd = ?,
        run_mode = ?, confirm = ?, sort_order = ? WHERE id = ?`)
        .run(
          input.projectId,
          input.scope,
          input.title.trim(),
          input.icon,
          group,
          input.command.trim(),
          input.cwd,
          input.runMode,
          input.confirm ? 1 : 0,
          input.sortOrder,
          id,
        )
      if (result.changes === 0)
        throw new AppError('not_found', 'Action not found.', 'actions:update')
    } catch (error) {
      if (error instanceof AppError) throw error
      throw wrapSqliteError(error, 'actions:update')
    }
    return {
      ...input,
      id,
      source: 'database',
      title: input.title.trim(),
      group,
      command: input.command.trim(),
    }
  }

  delete(id: string): void {
    try {
      const result = this.#deps.db.prepare('DELETE FROM actions WHERE id = ?').run(id)
      if (result.changes === 0)
        throw new AppError('not_found', 'Action not found.', 'actions:delete')
    } catch (error) {
      if (error instanceof AppError) throw error
      throw wrapSqliteError(error, 'actions:delete')
    }
    this.#invalidateRun(id)
    this.#stopChild(id)
    this.#status.delete(id)
  }

  /** Stops background children owned by a project after its row cascade. */
  stopForProject(projectId: string): void {
    for (const [id, cached] of this.#fileActions) {
      if (cached.projectId === projectId) this.#fileActions.delete(id)
    }
    // A read of the removed project still in flight is stale from here on.
    this.#appliedStamp.set(projectId, this.#nextStamp())
    const ids = [...this.#runs.entries()]
      .filter(([, run]) => run.projectId === projectId)
      .map(([id]) => id)
    for (const id of ids) {
      this.#invalidateRun(id)
      this.#stopChild(id)
      this.#status.delete(id)
    }
  }

  /** Stops every active background child on application quit. */
  stopAll(): void {
    const ids = [...this.#runs.keys()]
    for (const id of ids) {
      this.#invalidateRun(id)
      this.#stopChild(id)
      this.#status.delete(id)
    }
  }

  status(id: string): ActionExecution {
    if (parseFileActionId(id) !== null) {
      // A file action is known from the last list or run of its file.
      if (!this.#fileActions.has(id))
        throw new AppError('not_found', 'Action not found.', 'actions:status')
    } else {
      this.#get(id, 'actions:status')
    }
    return this.#status.get(id) ?? idle
  }

  /** Run mode of a stored action; `not_found` for an unknown id. */
  runMode(id: string): ActionControl['runMode'] {
    return this.#get(id, 'actions:execute').runMode
  }

  /**
   * `actions:execute` for a database or a file action. A file action is read
   * again from its file and runs only when the trust store holds the digest
   * of its current executable fields (spec Behaviour 8-12, Authorization).
   */
  async run(id: string, projectId: string | null, confirmed: boolean): Promise<ActionExecution> {
    const ref = parseFileActionId(id)
    if (ref === null) return this.execute(id, projectId, confirmed)
    const channel = 'actions:execute'
    const { root, action, control } = await this.#readFileAction(ref, channel)
    if (projectId !== ref.projectId) {
      throw new AppError('validation', 'Action does not belong to the active project.', channel)
    }
    if (!control.trusted) {
      throw new AppError(
        'validation',
        `Confirm this action from ${ACTION_FILE_PATH} before it runs.`,
        channel,
        undefined,
        ACTION_UNTRUSTED,
        {
          digest: actionTrustDigest(action),
          title: control.title,
          command: control.command,
          cwd: fileActionCwd(root, action.cwd),
          runMode: action.runMode,
        },
      )
    }
    if (control.confirm && !confirmed)
      throw new AppError('validation', 'Action requires confirmation.', channel)
    const cwd =
      action.runMode === 'current-terminal'
        ? null
        : await this.#files.resolveCwd(root, action.cwd, channel)
    // A newer read or a project removal during the cwd check forgot this
    // action; a child started now would never be stopped (Behaviour 20). A
    // newer read that lost its trust (deleted and added again) gates it too.
    const cached = this.#fileActions.get(id)?.control
    if (
      cached === undefined ||
      !cached.trusted ||
      !sameExecutable(cached, control) ||
      this.#projectPath(ref.projectId) === null
    ) {
      throw actionFileConflict(channel)
    }
    return this.#launch(id, control, projectId, cwd)
  }

  /**
   * `actions:trust` (spec Data/API): stores trust for a file action only
   * when `digest` is the digest of its current executable fields; otherwise
   * nothing is stored and the call fails with `conflict` (Behaviour 12).
   */
  async trust(id: string, digest: string): Promise<void> {
    const channel = 'actions:trust'
    const ref = parseFileActionId(id)
    if (ref === null) throw new AppError('not_found', 'Action not found.', channel)
    const { action } = await this.#readFileAction(ref, channel)
    if (actionTrustDigest(action) !== digest) {
      throw new AppError('conflict', 'The action file changed. Reload and try again.', channel)
    }
    try {
      this.#deps.db
        .prepare(TRUST_UPSERT)
        .run(ref.projectId, action.id, digest, (this.#deps.now?.() ?? new Date()).toISOString())
    } catch (error) {
      throw wrapSqliteError(error, channel)
    }
    // A newer read may have replaced the entry with a changed command while
    // this call resumed; only the digest just stored becomes trusted.
    const cached = this.#fileActions.get(id)
    if (cached !== undefined && actionTrustDigest(cached.control) === digest)
      cached.control = { ...cached.control, trusted: true }
  }

  /**
   * `actions:create` (spec Behaviour 2, 13, 16): a project action of a local
   * or WSL project whose `.nekode/actions.json` exists goes into the file,
   * otherwise into the database. `fileRevision` is the revision the renderer
   * listed (undefined: it listed no file); any other current state is a
   * `conflict` and changes nothing. A file write stores trust for the saved
   * command, because the user wrote it.
   */
  async add(input: ActionInput, fileRevision: number | undefined): Promise<ActionControl> {
    const channel = 'actions:create'
    const root = input.projectId === null ? null : this.#projectPath(input.projectId)
    if (input.scope !== 'project' || input.projectId === null || root === null) {
      return this.create(input)
    }
    if (!isFileCapable(root)) return this.create(input)
    const projectId = input.projectId
    return await this.#files.exclusive(root, async () => {
      const read = await this.#files.readForWrite(root, channel)
      if (read.state === 'absent') {
        if (fileRevision !== undefined) throw actionFileConflict(channel)
        return this.create(input)
      }
      if (fileRevision !== read.document.revision) throw actionFileConflict(channel)
      const action = this.#fileActionFrom(input, randomUUID(), channel)
      return await this.#writeFileAction(
        projectId,
        root,
        read.document,
        [...read.document.actions, action],
        action,
        channel,
      )
    })
  }

  /**
   * `actions:update`: a database id updates the row; a file id rewrites that
   * action in its file under the revision check (spec Behaviour 16-17). A
   * file action keeps its project and scope.
   */
  async edit(
    id: string,
    input: ActionInput,
    fileRevision: number | undefined,
  ): Promise<ActionControl> {
    const ref = parseFileActionId(id)
    if (ref === null) return this.update(id, input)
    const channel = 'actions:update'
    if (input.scope !== 'project' || input.projectId !== ref.projectId) {
      throw new AppError(
        'validation',
        `An action stored in ${ACTION_FILE_PATH} stays in its project.`,
        channel,
      )
    }
    const revision = this.#requireRevision(fileRevision, channel)
    const root = this.#fileRoot(ref.projectId, channel)
    return await this.#files.exclusive(root, async () => {
      const document = await this.#readCurrent(root, revision, channel)
      const index = document.actions.findIndex((action) => action.id === ref.fileId)
      if (index < 0) throw new AppError('not_found', 'Action not found.', channel)
      const action = this.#fileActionFrom(input, ref.fileId, channel)
      const actions = document.actions.map((current, at) => (at === index ? action : current))
      return await this.#writeFileAction(ref.projectId, root, document, actions, action, channel)
    })
  }

  /**
   * `actions:delete`: a database id deletes the row; a file id removes the
   * action from its file under the revision check, forgets its trust and
   * stops its background child as a deletion does.
   */
  async remove(id: string, fileRevision: number | undefined): Promise<void> {
    const ref = parseFileActionId(id)
    if (ref === null) {
      this.delete(id)
      return
    }
    const channel = 'actions:delete'
    const revision = this.#requireRevision(fileRevision, channel)
    const root = this.#fileRoot(ref.projectId, channel)
    await this.#files.exclusive(root, async () => {
      const document = await this.#readCurrent(root, revision, channel)
      const actions = document.actions.filter((action) => action.id !== ref.fileId)
      if (actions.length === document.actions.length)
        throw new AppError('not_found', 'Action not found.', channel)
      await this.#writeDocument(root, document, actions, channel)
      try {
        this.#deps.db
          .prepare('DELETE FROM action_trust WHERE project_id = ? AND action_id = ?')
          .run(ref.projectId, ref.fileId)
      } catch (error) {
        throw wrapSqliteError(error, channel)
      }
      if (this.#claim(ref.projectId, this.#nextStamp())) this.#forgetFileAction(id)
    })
  }

  /**
   * `actions:createFile` (spec Behaviour 15): creates an empty document
   * only when no file exists; an existing file is a `conflict`.
   */
  async createFile(projectId: string): Promise<void> {
    const channel = 'actions:createFile'
    const root = this.#fileRoot(projectId, channel)
    const text = serializeActionFileDocument(emptyActionFileDocument())
    await this.#files.exclusive(root, async () => {
      await this.#files.create(root, text, channel)
    })
  }

  /**
   * `actions:moveToFile` (spec Behaviour 14): appends every database action
   * of the project to its file, then deletes the rows and stores trust in
   * one SQLite transaction. Either both stores change or neither: a failed
   * transaction restores the previous file bytes, or removes the file this
   * call created. A moved action keeps its id unless the file already uses
   * it. Running background children of the moved rows stop, as a deletion
   * of the row does.
   */
  async moveToFile(projectId: string): Promise<void> {
    const channel = 'actions:moveToFile'
    const root = this.#fileRoot(projectId, channel)
    await this.#files.exclusive(root, async () => {
      let rows: ActionRow[]
      try {
        rows = this.#deps.db
          .prepare(
            "SELECT * FROM actions WHERE project_id = ? AND scope = 'project' ORDER BY sort_order, title, id",
          )
          .all(projectId) as ActionRow[]
      } catch (error) {
        throw wrapSqliteError(error, channel)
      }
      if (rows.length === 0) {
        throw new AppError('validation', 'This project has no actions stored in NeKode.', channel)
      }
      const read = await this.#files.readForWrite(root, channel)
      const existing = read.state === 'ok' ? read.document.actions : []
      const used = new Set(existing.map((action) => action.id))
      const moved = rows.map((row): FileAction => {
        const id = used.has(row.id) || !FILE_ID.test(row.id) ? randomUUID() : row.id
        used.add(id)
        return {
          id,
          title: row.title.trim(),
          command: row.command.trim(),
          runMode: row.run_mode,
          cwd: movedCwd(root, row.cwd),
          icon: row.icon?.trim() ? row.icon : null,
          group: groupOf(row.group_name),
          confirm: row.confirm === 1,
          sortOrder: row.sort_order,
        }
      })
      const document: ActionFileDocument = {
        schemaVersion: 1,
        revision: read.state === 'ok' ? read.document.revision + 1 : 1,
        actions: [...existing, ...moved],
      }
      const text = this.#checkedText(document, channel)
      let restore: () => Promise<void>
      if (read.state === 'ok') {
        await this.#files.replace(root, text, channel)
        restore = () => this.#files.replace(root, read.text, channel)
      } else {
        const { createdDir } = await this.#files.create(root, text, channel)
        restore = () => this.#files.discard(root, createdDir, channel)
      }
      const trustedAt = (this.#deps.now?.() ?? new Date()).toISOString()
      try {
        const db = this.#deps.db
        const deleteRow = db.prepare('DELETE FROM actions WHERE id = ?')
        const storeTrust = db.prepare(TRUST_UPSERT)
        const current = db.prepare(
          "SELECT * FROM actions WHERE project_id = ? AND scope = 'project' ORDER BY sort_order, title, id",
        )
        db.transaction(() => {
          // Review R2-2: a row edited, added or deleted while the file was
          // written would be lost by deleting the rows read before it, so the
          // move aborts and the file is restored.
          const now = current.all(projectId) as ActionRow[]
          if (JSON.stringify(now) !== JSON.stringify(rows)) throw movedActionsChanged(channel)
          for (const row of rows) deleteRow.run(row.id)
          for (const action of moved) {
            storeTrust.run(projectId, action.id, actionTrustDigest(action), trustedAt)
          }
        })()
      } catch (error) {
        try {
          await restore()
        } catch (restoreError) {
          console.error(`[actions] Could not restore ${ACTION_FILE_PATH} after a failed move:`, {
            error,
            restoreError,
          })
          throw new AppError(
            'unknown',
            `Could not move the actions, and ${ACTION_FILE_PATH} could not be restored.`,
            channel,
          )
        }
        if (error instanceof AppError) throw error
        throw wrapSqliteError(error, channel)
      }
      for (const row of rows) {
        this.#invalidateRun(row.id)
        this.#stopChild(row.id)
        this.#status.delete(row.id)
      }
    })
  }

  execute(id: string, projectId: string | null, confirmed: boolean): ActionExecution {
    const action = this.#get(id, 'actions:execute')
    if (action.confirm && !confirmed)
      throw new AppError('validation', 'Action requires confirmation.', 'actions:execute')
    if (action.scope === 'project' && action.projectId !== projectId) {
      throw new AppError(
        'validation',
        'Action does not belong to the active project.',
        'actions:execute',
      )
    }
    if (projectId !== null && !this.#projectPath(projectId)) {
      throw new AppError('not_found', 'Project not found.', 'actions:execute')
    }
    return this.#launch(
      id,
      action,
      projectId,
      action.cwd ?? (projectId === null ? null : this.#projectPath(projectId)),
    )
  }

  /** Runs a checked action in `cwd` (null: no working directory is known). */
  #launch(
    id: string,
    action: ActionControl,
    projectId: string | null,
    cwd: string | null,
  ): ActionExecution {
    if (action.runMode === 'current-terminal') {
      // Delivery is renderer-side, like the other terminal modes: the caller
      // writes the command into the live terminal it had active at click time.
      // No working directory, project location, or PTY takes part here.
      this.#invalidateRun(id)
      this.#stopChild(id)
      const success: ActionExecution = {
        status: 'success',
        exitCode: null,
        completedAt: new Date().toISOString(),
        error: null,
        terminalCommand: action.command,
        activeTerminal: true,
      }
      this.#status.set(id, success)
      return success
    }
    if (cwd === null)
      throw new AppError(
        'validation',
        'Select a project or configure a working directory.',
        'actions:execute',
      )
    const projectPath = projectId === null ? null : this.#projectPath(projectId)
    const location = projectPath === null ? null : projectWslLocation(projectPath)
    const cwdLocation = projectWslLocation(cwd)
    if (action.runMode === 'background' && (location !== null || cwdLocation !== null)) {
      this.#notify(
        action,
        'error',
        'Background actions are unavailable for WSL projects. Use a terminal action.',
      )
      return { status: 'idle', exitCode: null, completedAt: null, error: null }
    }
    if (location !== null && cwdLocation?.distribution !== location.distribution) {
      throw new AppError(
        'validation',
        'A WSL action must use its project distribution.',
        'actions:execute',
      )
    }
    if (!(this.#deps.isDirectory ?? isDirectory)(cwd)) {
      this.#invalidateRun(id)
      this.#stopChild(id)
      const failed: ActionExecution = {
        status: 'failed',
        exitCode: null,
        completedAt: new Date().toISOString(),
        error: `Working directory does not exist: ${cwd}`,
      }
      this.#status.set(id, failed)
      if (action.runMode === 'background') this.#notifyResult(action, failed)
      return failed
    }
    if (action.runMode === 'new-terminal') {
      if (projectId === null) {
        throw new AppError('validation', 'Select a project to open a terminal.', 'actions:execute')
      }
      // The chat view spawns the PTY after onData. Spawning here drops the prompt.
      const chat = this.#deps.createChat(projectId)
      this.#invalidateRun(id)
      this.#stopChild(id)
      const success: ActionExecution = {
        status: 'success',
        exitCode: null,
        completedAt: new Date().toISOString(),
        error: null,
        chat,
        terminalCommand: action.command,
        terminalCwd: cwd,
      }
      this.#status.set(id, success)
      return success
    }
    if (action.runMode === 'bottom-terminal' || action.runMode === 'modal') {
      if (projectId === null) {
        throw new AppError('validation', 'Select a project to open a terminal.', 'actions:execute')
      }
      this.#invalidateRun(id)
      this.#stopChild(id)
      // Both views use a project-scoped auxiliary PTY. The renderer creates
      // the session after subscribing and owns initial command delivery.
      const sessionId = (this.#deps.createBottomTabId ?? createBottomTabId)(projectId)
      const success: ActionExecution = {
        status: 'success',
        exitCode: null,
        completedAt: new Date().toISOString(),
        error: null,
        ...(action.runMode === 'modal'
          ? { modalTerminal: { id: sessionId, title: action.title, command: action.command, cwd } }
          : { bottomTabId: sessionId, terminalCommand: action.command, terminalCwd: cwd }),
      }
      this.#status.set(id, success)
      return success
    }
    const epoch = this.#invalidateRun(id)
    this.#stopChild(id)
    const running: ActionExecution = {
      status: 'running',
      exitCode: null,
      completedAt: null,
      error: null,
    }
    this.#status.set(id, running)
    let settled = false
    try {
      const handle = (this.#deps.startBackground ?? startBackground)(
        action.command,
        cwd,
        (exitCode, error) => {
          settled = true
          const current = this.#runs.get(id)
          if (current?.epoch === epoch) this.#runs.delete(id)
          if (this.#runEpoch.get(id) !== epoch) return
          const result: ActionExecution = {
            status: error || exitCode !== 0 ? 'failed' : 'success',
            exitCode,
            completedAt: new Date().toISOString(),
            error: error ?? null,
          }
          this.#status.set(id, result)
          this.#notifyResult(action, result)
        },
      )
      if (!settled && handle !== undefined) {
        this.#runs.set(id, { stop: () => handle.stop(), projectId: action.projectId, epoch })
      }
    } catch (error) {
      if (this.#runEpoch.get(id) !== epoch) return this.#status.get(id) ?? running
      const failed: ActionExecution = {
        status: 'failed',
        exitCode: null,
        completedAt: new Date().toISOString(),
        error: error instanceof Error ? error.message : 'Failed to start command.',
      }
      this.#status.set(id, failed)
      this.#notifyResult(action, failed)
    }
    return this.#status.get(id) ?? running
  }

  #notifyResult(action: ActionControl, result: ActionExecution): void {
    if (result.status === 'success') {
      this.#notify(action, 'success', `Finished, exit code ${result.exitCode}.`)
      return
    }
    const code = result.exitCode === null ? 'Failed.' : `Failed, exit code ${result.exitCode}.`
    this.#notify(action, 'error', result.error ?? code)
  }

  #notify(action: ActionControl, kind: 'success' | 'error', message: string): void {
    this.#deps.notify?.({
      kind,
      title: cutText(action.title, NOTIFICATION_TITLE_MAX),
      message: cutText(message, NOTIFICATION_MESSAGE_MAX),
    })
  }

  #invalidateRun(id: string): number {
    const epoch = (this.#runEpoch.get(id) ?? 0) + 1
    this.#runEpoch.set(id, epoch)
    return epoch
  }

  #stopChild(id: string): void {
    const run = this.#runs.get(id)
    if (run === undefined) return
    this.#runs.delete(id)
    run.stop()
  }

  /** Reads one file action from its project's file; `not_found` when it is not there. */
  async #readFileAction(
    ref: { projectId: string; fileId: string },
    channel: string,
  ): Promise<{ root: string; action: FileAction; control: FileActionControl }> {
    const root = this.#projectPath(ref.projectId)
    if (root === null || !isFileCapable(root))
      throw new AppError('not_found', 'Action not found.', channel)
    const stamp = this.#nextStamp()
    let read: ActionFileRead
    try {
      read = await this.#files.read(root, channel)
    } catch (error) {
      // An invalid file stops its children like a deletion (Behaviour 20).
      if (error instanceof AppError && error.code === 'validation_error')
        this.#replaceFileActions(ref.projectId, [], stamp)
      throw error
    }
    if (read.state !== 'ok') {
      this.#replaceFileActions(ref.projectId, [], stamp)
      throw new AppError('not_found', 'Action not found.', channel)
    }
    const { document } = read
    const controls = document.actions.map((candidate) =>
      fileControl(
        ref.projectId,
        candidate,
        document.revision,
        this.#isTrusted(ref.projectId, candidate.id, actionTrustDigest(candidate), channel),
      ),
    )
    const index = document.actions.findIndex((candidate) => candidate.id === ref.fileId)
    // The whole read updates the cache, as a list does, under the same ordering.
    if (!this.#replaceFileActions(ref.projectId, controls, stamp)) {
      // A newer read already replaced the cache. This stale read proceeds with
      // the newest entry only when the action's digest is unchanged there
      // (Behaviour 12); otherwise the file changed in between.
      const cached = this.#fileActions.get(fileActionId(ref.projectId, ref.fileId))?.control
      if (index < 0 || cached === undefined || !sameExecutable(cached, controls[index]))
        throw actionFileConflict(channel)
      return { root, action: document.actions[index], control: cached }
    }
    if (index < 0) throw new AppError('not_found', 'Action not found.', channel)
    return { root, action: document.actions[index], control: controls[index] }
  }

  /** Root of a project whose file a write targets; SSH and malformed paths are `unsupported`. */
  #fileRoot(projectId: string, channel: string): string {
    const root = this.#projectPath(projectId)
    if (root === null) throw new AppError('not_found', 'Project not found.', channel)
    if (!isFileCapable(root)) {
      throw new AppError(
        'unsupported',
        `${ACTION_FILE_PATH} is available only for local and WSL projects.`,
        channel,
      )
    }
    return root
  }

  #requireRevision(fileRevision: number | undefined, channel: string): number {
    if (fileRevision === undefined) {
      throw new AppError(
        'validation_error',
        `A write to ${ACTION_FILE_PATH} needs the revision last read.`,
        channel,
      )
    }
    return fileRevision
  }

  /** The current document when its revision is the expected one; otherwise `conflict`. */
  async #readCurrent(root: string, revision: number, channel: string): Promise<ActionFileDocument> {
    const read = await this.#files.readForWrite(root, channel)
    if (read.state !== 'ok' || read.document.revision !== revision)
      throw actionFileConflict(channel)
    return read.document
  }

  /** A file action from form input; a cwd the file cannot hold is refused before any write. */
  #fileActionFrom(input: ActionInput, id: string, channel: string): FileAction {
    if (input.cwd !== null) {
      const problem = cwdProblem(input.cwd)
      if (problem !== null)
        throw new AppError('validation', `Working directory ${problem}.`, channel)
    }
    return {
      id,
      title: input.title.trim(),
      command: input.command.trim(),
      runMode: input.runMode,
      cwd: input.cwd,
      icon: input.icon,
      group: groupOf(input.group),
      confirm: input.confirm,
      sortOrder: input.sortOrder,
    }
  }

  /** Serialized document, parsed back so NeKode never writes a file its own read rejects. */
  #checkedText(document: ActionFileDocument, channel: string): string {
    const text = serializeActionFileDocument(document)
    parseActionFileDocument(text, channel)
    return text
  }

  /** Writes `actions` as the next revision of `document`; returns that revision. */
  async #writeDocument(
    root: string,
    document: ActionFileDocument,
    actions: FileAction[],
    channel: string,
  ): Promise<number> {
    const revision = document.revision + 1
    const text = this.#checkedText({ schemaVersion: 1, revision, actions }, channel)
    await this.#files.replace(root, text, channel)
    return revision
  }

  /** Writes the document with `saved` in it and trusts its digest (spec Behaviour 13). */
  async #writeFileAction(
    projectId: string,
    root: string,
    document: ActionFileDocument,
    actions: FileAction[],
    saved: FileAction,
    channel: string,
  ): Promise<FileActionControl> {
    const revision = await this.#writeDocument(root, document, actions, channel)
    try {
      this.#deps.db
        .prepare(TRUST_UPSERT)
        .run(
          projectId,
          saved.id,
          actionTrustDigest(saved),
          (this.#deps.now?.() ?? new Date()).toISOString(),
        )
    } catch (error) {
      throw wrapSqliteError(error, channel)
    }
    const control = fileControl(projectId, saved, revision, true)
    if (this.#claim(projectId, this.#nextStamp()))
      this.#fileActions.set(control.id, { projectId, control })
    return control
  }

  #isTrusted(projectId: string, actionId: string, digest: string, channel: string): boolean {
    let row: { digest: string } | undefined
    try {
      row = this.#deps.db
        .prepare('SELECT digest FROM action_trust WHERE project_id = ? AND action_id = ?')
        .get(projectId, actionId) as { digest: string } | undefined
    } catch (error) {
      throw wrapSqliteError(error, channel)
    }
    return row?.digest === digest
  }

  #nextStamp(): number {
    this.#stampCounter += 1
    return this.#stampCounter
  }

  /** True, and recorded, when `stamp` is newer than the project's last cache change. */
  #claim(projectId: string, stamp: number): boolean {
    if ((this.#appliedStamp.get(projectId) ?? 0) > stamp) return false
    this.#appliedStamp.set(projectId, stamp)
    return true
  }

  /**
   * Replaces one project's cached file actions from a read that started at
   * `stamp`; removed ones stop like a deletion. A stale read changes nothing
   * and returns false.
   */
  #replaceFileActions(projectId: string, controls: FileActionControl[], stamp: number): boolean {
    if (!this.#claim(projectId, stamp)) return false
    const kept = new Set(controls.map((control) => control.id))
    for (const [id, cached] of this.#fileActions) {
      if (cached.projectId === projectId && !kept.has(id)) this.#forgetFileAction(id)
    }
    for (const control of controls) this.#fileActions.set(control.id, { projectId, control })
    return true
  }

  #forgetFileAction(id: string): void {
    this.#fileActions.delete(id)
    this.#invalidateRun(id)
    this.#stopChild(id)
    this.#status.delete(id)
  }

  #get(id: string, channel: string): DatabaseActionControl {
    const row = this.#deps.db.prepare('SELECT * FROM actions WHERE id = ?').get(id) as
      | ActionRow
      | undefined
    if (!row) throw new AppError('not_found', 'Action not found.', channel)
    return toControl(row)
  }

  #projectPath(projectId: string): string | null {
    return (
      (
        this.#deps.db.prepare('SELECT path FROM projects WHERE id = ?').get(projectId) as
          | { path: string }
          | undefined
      )?.path ?? null
    )
  }

  #validate(input: ActionInput): void {
    if (!input.title.trim() || !input.command.trim())
      throw new AppError('validation', 'Title and command are required.', 'actions:create')
    if ((input.scope === 'project') !== (input.projectId !== null))
      throw new AppError('validation', 'Project scope requires a project.', 'actions:create')
    if (input.projectId !== null && !this.#projectPath(input.projectId))
      throw new AppError('not_found', 'Project not found.', 'actions:create')
    if (
      input.cwd !== null &&
      (!isAbsolute(input.cwd) ||
        input.cwd.includes('\u0000') ||
        input.cwd.split(/[\\/]+/).includes('..'))
    )
      throw new AppError(
        'validation',
        'Working directory must be an absolute path without traversal.',
        'actions:create',
      )
  }
}
