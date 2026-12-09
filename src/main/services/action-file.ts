import { createHash, randomUUID } from 'node:crypto'
import { promises as nodeFs } from 'node:fs'
import { isAbsolute } from 'node:path'
import { ACTION_FILE_PATH, type ActionInput } from '@shared/ipc-contract'
import { AppError } from '@shared/ipc-error'
import { errnoCode, isInside } from './kanban/local-task-file'
import { joinProjectPath } from './project-path'

// Project actions file (project-actions-file spec Business rules, Errors).
// `.nekode/actions.json` at the stored project root of a local or WSL
// project holds project actions an agent can edit. The parse is strict:
// unknown fields are invalid, so a later NeKode write never drops data it
// does not understand. Reads prove containment on the real path of the
// project root, `.nekode`, the file and a working directory.

const ACTION_DIR = '.nekode'
const ACTION_FILE = 'actions.json'
const SCHEMA_VERSION = 1

const RUN_MODES: readonly ActionInput['runMode'][] = [
  'background',
  'new-terminal',
  'bottom-terminal',
  'current-terminal',
  'modal',
]

const DOCUMENT_KEYS = ['schemaVersion', 'revision', 'actions'] as const
const REQUIRED_ACTION_KEYS = ['id', 'title', 'command', 'runMode'] as const
const ACTION_KEYS = [
  'id',
  'title',
  'command',
  'runMode',
  'cwd',
  'icon',
  'group',
  'confirm',
  'sortOrder',
] as const

/** One action as stored in the file, defaults applied. */
export interface FileAction {
  id: string
  title: string
  command: string
  runMode: ActionInput['runMode']
  cwd: string | null
  icon: string | null
  group: string | null
  confirm: boolean
  sortOrder: number
}

export interface ActionFileDocument {
  schemaVersion: 1
  revision: number
  actions: FileAction[]
}

export type ActionFileRead = { state: 'absent' } | { state: 'ok'; document: ActionFileDocument }

/** A read for a write: the parsed document plus the exact bytes a rollback restores. */
export type ActionFileSnapshot =
  | { state: 'absent' }
  | { state: 'ok'; document: ActionFileDocument; text: string }

function invalid(detail: string, channel: string): AppError {
  return new AppError(
    'validation_error',
    `The action file ${ACTION_FILE_PATH} is not valid: ${detail}.`,
    channel,
  )
}

function pathEscape(channel: string): AppError {
  return new AppError(
    'validation_error',
    'The action file must stay inside the project folder.',
    channel,
  )
}

/** Unreadable file or folder (spec Errors); the original goes to the main log. */
function unreadable(error: unknown, channel: string): AppError {
  console.warn(`[actions] Could not read ${ACTION_FILE_PATH}:`, error)
  return new AppError('unknown', `Could not read ${ACTION_FILE_PATH}.`, channel)
}

/** Failed write (spec Errors: no partial file); the original goes to the main log. */
function unwritable(error: unknown, channel: string): AppError {
  console.warn(`[actions] Could not write ${ACTION_FILE_PATH}:`, error)
  return new AppError('unknown', `Could not write ${ACTION_FILE_PATH}.`, channel)
}

/** Revision mismatch on write, digest mismatch on trust, or a file created meanwhile. */
export function actionFileConflict(channel: string): AppError {
  return new AppError('conflict', 'The action file changed. Reload and try again.', channel)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function nonBlank(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

const DRIVE = /^[A-Za-z]:/

/**
 * `cwd` rule: null, a relative path with `/` separators and no `..`, or an
 * absolute path under the database rule (absolute, no `..`, no NUL). A path
 * that starts with `/`, `\` or a drive letter is judged as absolute.
 */
export function cwdProblem(cwd: string): string | null {
  if (cwd.includes('\u0000')) return 'must not contain NUL characters'
  if (cwd.startsWith('/') || cwd.startsWith('\\') || DRIVE.test(cwd)) {
    if (!isAbsolute(cwd)) return 'must be an absolute path or a relative path'
    if (cwd.split(/[\\/]+/).includes('..')) return 'must not contain ".." segments'
    return null
  }
  if (cwd.trim().length === 0) return 'must be a non-empty path or null'
  if (cwd.includes('\\')) return 'must use "/" separators in a relative path'
  if (cwd.split('/').includes('..')) return 'must not contain ".." segments'
  return null
}

/** Strict parse of `.nekode/actions.json` (spec Business rules). */
export function parseActionFileDocument(text: string, channel: string): ActionFileDocument {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw invalid('it is not valid JSON', channel)
  }
  if (!isRecord(parsed)) throw invalid('the document is not an object', channel)
  for (const key of Object.keys(parsed)) {
    if (!(DOCUMENT_KEYS as readonly string[]).includes(key))
      throw invalid(`the document has an unknown field "${key}"`, channel)
  }
  for (const key of DOCUMENT_KEYS) {
    if (!(key in parsed)) throw invalid(`the document is missing "${key}"`, channel)
  }
  if (parsed.schemaVersion !== SCHEMA_VERSION)
    throw invalid(`schemaVersion must be ${SCHEMA_VERSION}`, channel)
  const revision = parsed.revision
  if (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 1)
    throw invalid('revision must be a positive integer', channel)
  if (!Array.isArray(parsed.actions)) throw invalid('actions must be an array', channel)

  const ids = new Set<string>()
  const actions = parsed.actions.map((raw: unknown, index): FileAction => {
    const label = `actions[${index}]`
    if (!isRecord(raw)) throw invalid(`${label} is not an object`, channel)
    for (const key of Object.keys(raw)) {
      if (!(ACTION_KEYS as readonly string[]).includes(key))
        throw invalid(`${label} has an unknown field "${key}"`, channel)
    }
    for (const key of REQUIRED_ACTION_KEYS) {
      if (!(key in raw)) throw invalid(`${label} is missing "${key}"`, channel)
    }
    const { id, title, command, runMode } = raw
    if (typeof id !== 'string' || !/^[A-Za-z0-9._-]{1,64}$/.test(id))
      throw invalid(
        `${label}.id must be 1 to 64 characters from A-Z, a-z, 0-9, ".", "_", "-"`,
        channel,
      )
    if (ids.has(id)) throw invalid(`action id "${id}" is duplicated`, channel)
    ids.add(id)
    if (!nonBlank(title)) throw invalid(`${label}.title must be a non-empty string`, channel)
    if (!nonBlank(command)) throw invalid(`${label}.command must be a non-empty string`, channel)
    if (typeof runMode !== 'string' || !(RUN_MODES as readonly string[]).includes(runMode))
      throw invalid(`${label}.runMode must be one of ${RUN_MODES.join('|')}`, channel)
    const cwd = raw.cwd ?? null
    if (cwd !== null) {
      if (typeof cwd !== 'string') throw invalid(`${label}.cwd must be a string or null`, channel)
      const problem = cwdProblem(cwd)
      if (problem !== null) throw invalid(`${label}.cwd ${problem}`, channel)
    }
    const icon = raw.icon ?? null
    if (icon !== null && !nonBlank(icon))
      throw invalid(`${label}.icon must be a non-empty string or null`, channel)
    const group = raw.group ?? null
    if (group !== null && typeof group !== 'string')
      throw invalid(`${label}.group must be a string or null`, channel)
    if (group !== null && group.trim().length > 60)
      throw invalid(`${label}.group must be at most 60 characters`, channel)
    const confirm = raw.confirm ?? false
    if (typeof confirm !== 'boolean') throw invalid(`${label}.confirm must be a boolean`, channel)
    const sortOrder = raw.sortOrder ?? index
    if (typeof sortOrder !== 'number' || !Number.isSafeInteger(sortOrder))
      throw invalid(`${label}.sortOrder must be an integer`, channel)
    return {
      id,
      title,
      command,
      runMode: runMode as ActionInput['runMode'],
      cwd: cwd as string | null,
      icon: icon as string | null,
      group: group === null || group.trim() === '' ? null : group.trim(),
      confirm,
      sortOrder,
    }
  })
  return { schemaVersion: SCHEMA_VERSION, revision, actions }
}

/** Stable key order, two-space indent, one final newline; every field written. */
export function serializeActionFileDocument(document: ActionFileDocument): string {
  const ordered = {
    schemaVersion: document.schemaVersion,
    revision: document.revision,
    actions: document.actions.map((action) => ({
      id: action.id,
      title: action.title,
      command: action.command,
      runMode: action.runMode,
      cwd: action.cwd,
      icon: action.icon,
      group: action.group,
      confirm: action.confirm,
      sortOrder: action.sortOrder,
    })),
  }
  return `${JSON.stringify(ordered, null, 2)}\n`
}

/**
 * Trust digest (spec Business rules): SHA-256 of the canonical JSON of the
 * executable fields, `command` trimmed and `cwd` exactly as stored.
 */
export function actionTrustDigest(action: Pick<FileAction, 'command' | 'cwd' | 'runMode'>): string {
  const canonical = JSON.stringify({
    command: action.command.trim(),
    cwd: action.cwd,
    runMode: action.runMode,
  })
  return createHash('sha256').update(canonical, 'utf8').digest('hex')
}

const FILE_ID_PREFIX = 'file:'

/** IPC id of a file action: `file:<projectId>:<id>` (spec Business rules). */
export function fileActionId(projectId: string, id: string): string {
  return `${FILE_ID_PREFIX}${projectId}:${id}`
}

/** Project id and file id of a file action IPC id, or null for a database id. */
export function parseFileActionId(id: string): { projectId: string; fileId: string } | null {
  if (!id.startsWith(FILE_ID_PREFIX)) return null
  // The file id has no colon (its character set), so the last one separates.
  const rest = id.slice(FILE_ID_PREFIX.length)
  const split = rest.lastIndexOf(':')
  if (split <= 0 || split === rest.length - 1) return null
  return { projectId: rest.slice(0, split), fileId: rest.slice(split + 1) }
}

/** A cwd that starts with `/`, `\\` or a drive letter is judged as absolute. */
function isAbsoluteCwd(cwd: string): boolean {
  return cwd.startsWith('/') || cwd.startsWith('\\') || DRIVE.test(cwd)
}

/**
 * Lexical working directory of a file action: `null` is the project root, a
 * relative path joins the root, an absolute path stays as written.
 */
export function fileActionCwd(root: string, cwd: string | null): string {
  if (cwd === null) return root
  if (isAbsoluteCwd(cwd)) return cwd
  return joinProjectPath(root, cwd)
}

/** `realpath` outcome: the canonical path, absent, or present but unresolvable. */
type Resolved = { kind: 'real'; path: string } | { kind: 'absent' } | { kind: 'unresolvable' }

async function resolveReal(path: string, channel: string): Promise<Resolved> {
  try {
    return { kind: 'real', path: await nodeFs.realpath(path) }
  } catch (error) {
    if (errnoCode(error) !== 'ENOENT') throw unreadable(error, channel)
  }
  // `lstat` sees the entry itself: a link `realpath` cannot follow still exists.
  try {
    await nodeFs.lstat(path)
    return { kind: 'unresolvable' }
  } catch (error) {
    if (errnoCode(error) === 'ENOENT') return { kind: 'absent' }
    throw unreadable(error, channel)
  }
}

async function removeTemp(temp: string): Promise<void> {
  try {
    await nodeFs.rm(temp, { force: true })
  } catch (error) {
    // The primary failure is already being reported; a leftover temp file
    // is logged, never mistaken for the document.
    console.warn(`[actions] Could not remove the temporary action file ${temp}:`, error)
  }
}

/** Removes a `.nekode` folder this process created; a folder that gained other files stays. */
async function removeDir(dir: string): Promise<void> {
  try {
    await nodeFs.rmdir(dir)
  } catch (error) {
    console.warn(`[actions] Could not remove the folder ${dir}:`, error)
  }
}

/**
 * Write-site containment (spec Authorization): the real paths of the root,
 * `.nekode` and `actions.json` stay inside the real root. An absent `.nekode`
 * or file is left for the write itself to report; an unresolvable one escapes.
 */
async function assertContained(normalized: string, channel: string): Promise<void> {
  const realRoot = await resolveReal(normalized, channel)
  if (realRoot.kind !== 'real')
    throw new AppError('not_found', 'The project folder was not found.', channel)
  const dir = joinProjectPath(normalized, ACTION_DIR)
  const file = joinProjectPath(normalized, ACTION_DIR, ACTION_FILE)
  for (const path of [dir, file]) {
    const real = await resolveReal(path, channel)
    if (real.kind === 'absent') continue
    if (real.kind === 'unresolvable' || !isInside(realRoot.path, real.path))
      throw pathEscape(channel)
  }
}

export interface ActionFileStoreDeps {
  /** Upper bound of one project read; a stopped WSL distribution must not hang the list. */
  readTimeoutMs?: number
}

const DEFAULT_READ_TIMEOUT_MS = 5000

/** Empty document of `Create .nekode/actions.json` (spec Behaviour 15). */
export function emptyActionFileDocument(): ActionFileDocument {
  return { schemaVersion: SCHEMA_VERSION, revision: 1, actions: [] }
}

/**
 * `.nekode/actions.json` with the containment checks of spec Authorization.
 * Writes follow `.nekode/tasks.json`: callers run read-check-write inside
 * `exclusive` for the project root, a replace goes through a temp file in
 * `.nekode` plus a rename, and a create never overwrites (`wx`).
 */
export class ActionFileStore {
  readonly #readTimeoutMs: number
  /** Per-root write queue: one read-check-write at a time in this process. */
  readonly #queues = new Map<string, Promise<void>>()

  constructor(deps: ActionFileStoreDeps = {}) {
    this.#readTimeoutMs = deps.readTimeoutMs ?? DEFAULT_READ_TIMEOUT_MS
  }

  /**
   * Reads the document under a project root. A missing root, `.nekode` or
   * file is `absent`; an unreadable or escaping path, or an invalid
   * document, throws the typed error of spec Errors.
   */
  async read(root: string, channel: string): Promise<ActionFileRead> {
    const snapshot = await this.readForWrite(root, channel)
    return snapshot.state === 'ok' ? { state: 'ok', document: snapshot.document } : snapshot
  }

  /** `read` plus the exact file text, for a write that may restore it. */
  async readForWrite(root: string, channel: string): Promise<ActionFileSnapshot> {
    let timer: NodeJS.Timeout | undefined
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(unreadable(new Error(`read timed out after ${this.#readTimeoutMs} ms`), channel))
      }, this.#readTimeoutMs)
    })
    try {
      return await Promise.race([this.#read(root, channel), deadline])
    } finally {
      clearTimeout(timer)
    }
  }

  async #read(root: string, channel: string): Promise<ActionFileSnapshot> {
    const normalized = root.replace(/\\/g, '/')
    const realRoot = await resolveReal(normalized, channel)
    if (realRoot.kind === 'absent') return { state: 'absent' }
    if (realRoot.kind === 'unresolvable') throw unreadable(new Error('unresolvable root'), channel)
    const dir = joinProjectPath(normalized, ACTION_DIR)
    const file = joinProjectPath(normalized, ACTION_DIR, ACTION_FILE)
    for (const path of [dir, file]) {
      const real = await resolveReal(path, channel)
      if (real.kind === 'absent') return { state: 'absent' }
      if (real.kind === 'unresolvable') throw unreadable(new Error(`unresolvable ${path}`), channel)
      if (!isInside(realRoot.path, real.path)) throw pathEscape(channel)
    }
    let text: string
    try {
      text = await nodeFs.readFile(file, 'utf8')
    } catch (error) {
      if (errnoCode(error) === 'ENOENT') return { state: 'absent' }
      throw unreadable(error, channel)
    }
    return { state: 'ok', document: parseActionFileDocument(text, channel), text }
  }

  /** Runs `run` after every earlier queued write of the same project root settles. */
  async exclusive<T>(root: string, run: () => Promise<T>): Promise<T> {
    const key = root.replace(/\\/g, '/')
    const previous = this.#queues.get(key) ?? Promise.resolve()
    const result = previous.then(run)
    const settled = result.then(
      () => undefined,
      () => undefined,
    )
    this.#queues.set(key, settled)
    void settled.then(() => {
      if (this.#queues.get(key) === settled) this.#queues.delete(key)
    })
    return await result
  }

  /**
   * Replaces an existing document: a temp file in `.nekode`, then a rename,
   * so a failure never leaves a partial file. Call it inside `exclusive`
   * after `readForWrite`; containment is checked again here, because
   * `.nekode` may have been swapped for a link since that read.
   */
  async replace(root: string, text: string, channel: string): Promise<void> {
    const normalized = root.replace(/\\/g, '/')
    await assertContained(normalized, channel)
    const dir = joinProjectPath(normalized, ACTION_DIR)
    const file = joinProjectPath(normalized, ACTION_DIR, ACTION_FILE)
    const temp = joinProjectPath(dir, `${ACTION_FILE}.${randomUUID()}.tmp`)
    try {
      await nodeFs.writeFile(temp, text, { encoding: 'utf8', flag: 'wx' })
    } catch (error) {
      await removeTemp(temp)
      throw unwritable(error, channel)
    }
    try {
      await nodeFs.rename(temp, file)
    } catch (error) {
      await removeTemp(temp)
      throw unwritable(error, channel)
    }
  }

  /**
   * Creates the document only when no file exists (`wx`); an existing file
   * is a `conflict` and stays untouched. Creates `.nekode` when missing and
   * reports whether it did, so `discard` can undo exactly this call.
   */
  async create(root: string, text: string, channel: string): Promise<{ createdDir: boolean }> {
    const normalized = root.replace(/\\/g, '/')
    const realRoot = await resolveReal(normalized, channel)
    if (realRoot.kind !== 'real')
      throw new AppError('not_found', 'The project folder was not found.', channel)
    const dir = joinProjectPath(normalized, ACTION_DIR)
    const file = joinProjectPath(normalized, ACTION_DIR, ACTION_FILE)
    let createdDir = false
    try {
      // Only `.nekode` is created; the root itself must already exist.
      await nodeFs.mkdir(dir)
      createdDir = true
    } catch (error) {
      if (errnoCode(error) !== 'EEXIST') throw unwritable(error, channel)
    }
    const realDir = await resolveReal(dir, channel)
    if (realDir.kind !== 'real' || !isInside(realRoot.path, realDir.path)) {
      throw pathEscape(channel)
    }
    try {
      await nodeFs.writeFile(file, text, { encoding: 'utf8', flag: 'wx' })
    } catch (error) {
      if (createdDir) await removeDir(dir)
      if (errnoCode(error) === 'EEXIST') throw actionFileConflict(channel)
      throw unwritable(error, channel)
    }
    return { createdDir }
  }

  /** Undoes `create`: removes the file, and `.nekode` when that call made it. */
  async discard(root: string, createdDir: boolean, channel: string): Promise<void> {
    const normalized = root.replace(/\\/g, '/')
    await assertContained(normalized, channel)
    try {
      await nodeFs.rm(joinProjectPath(normalized, ACTION_DIR, ACTION_FILE), { force: true })
    } catch (error) {
      throw unwritable(error, channel)
    }
    if (createdDir) await removeDir(joinProjectPath(normalized, ACTION_DIR))
  }

  /**
   * Working directory of a file action (spec Behaviour 9). A relative cwd is
   * checked for containment on the real path; an absolute cwd may point
   * anywhere, because the trust dialog shows it. Returns the lexical path to
   * run in; a path that does not exist is returned as is, so the run reports
   * the missing directory.
   */
  async resolveCwd(root: string, cwd: string | null, channel: string): Promise<string> {
    // A null cwd runs in the stored root, exactly as a database action does.
    const lexical = fileActionCwd(root, cwd)
    if (cwd !== null && isAbsoluteCwd(cwd)) return lexical
    const realRoot = await resolveReal(root.replace(/\\/g, '/'), channel)
    if (realRoot.kind !== 'real')
      throw new AppError('not_found', 'The project folder was not found.', channel)
    const real = await resolveReal(lexical, channel)
    if (real.kind === 'absent') return lexical
    if (real.kind === 'unresolvable' || !isInside(realRoot.path, real.path)) {
      throw new AppError(
        'validation_error',
        'The working directory of a file action must stay inside the project folder.',
        channel,
      )
    }
    return lexical
  }
}
