import { randomUUID } from 'node:crypto'
import { isAbsolute } from 'node:path'
import type { ProjectInfo } from '@shared/ipc-contract'
import { AppError } from '@shared/ipc-error'
import { projectWslLocation } from '@shared/project-environment'
import {
  canonicalRemotePath,
  formatSshTarget,
  type SshTarget,
  sshTargetName,
} from '@shared/ssh-target'
import { wslProjectPath } from '@shared/wsl-path'
import type Database from 'better-sqlite3'
import { projectDirectoryName, projectPathIdentity } from '../db/project-identity'

// ProjectService: project CRUD on top of the projects table.
// All rule validation happens here (spec Business rules / Edge cases);
// IPC handlers only validate payload shape before calling in.

export interface FileSystemAdapter {
  /** Synchronous stat; null when the path does not exist. */
  stat(path: string): { isDirectory(): boolean } | null
}

export interface ProjectServiceDeps {
  db: Database.Database
  fs: FileSystemAdapter
}

interface ProjectRow {
  id: string
  name: string
  path: string
  runtime_label: string | null
  created_at: string
}

function toInfo(row: ProjectRow): ProjectInfo {
  return { id: row.id, name: row.name, path: row.path, runtimeLabel: row.runtime_label }
}

export class ProjectService {
  private readonly db: Database.Database
  private readonly fs: FileSystemAdapter

  constructor(deps: ProjectServiceDeps) {
    this.db = deps.db
    this.fs = deps.fs
  }

  list(): ProjectInfo[] {
    const rows = this.db
      .prepare('SELECT id, name, path, runtime_label, created_at FROM projects ORDER BY name')
      .all() as ProjectRow[]
    return rows.map(toInfo)
  }

  add(path: string): ProjectInfo {
    let location: ReturnType<typeof projectWslLocation>
    try {
      location = projectWslLocation(path)
    } catch {
      throw new AppError('validation', 'Invalid WSL project path.', 'projects:add')
    }
    const validation = this.validatePath(path)
    if (validation !== null) {
      throw new AppError('validation', validation, 'projects:add')
    }

    const normalized =
      location === null ? path : wslProjectPath(location.distribution, location.linuxPath)
    const name = projectDirectoryName(normalized, process.platform)
    const pathIdentity = projectPathIdentity(path, process.platform)
    const id = randomUUID()
    try {
      this.db
        .prepare(
          'INSERT INTO projects (id, name, path, path_identity, runtime_label, created_at) VALUES (?, ?, ?, ?, ?, ?)',
        )
        .run(id, name, normalized, pathIdentity, null, new Date().toISOString())
    } catch (error) {
      if (isUniquePathViolation(error)) {
        throw new AppError(
          'conflict',
          'This directory is already registered as a project.',
          'projects:add',
        )
      }
      throw wrapSqliteError(error, 'projects:add')
    }
    return { id, name, path: normalized, runtimeLabel: null }
  }

  /**
   * Registers a validated SSH location (spec ssh-projects Behaviour 3-4). The
   * remote directory check already ran in the composition root; `remotePath`
   * is its `pwd -P` result, so two spellings of one directory share the path
   * identity and conflict. The stored path stays the canonical URL of the
   * entered spelling. `nameOverride` supports the `~` home-directory exception
   * (`user@host` or `host`).
   */
  addSsh(target: SshTarget, remotePath: string, nameOverride?: string): ProjectInfo {
    const channel = 'projects:addSsh'
    if (canonicalRemotePath(target.path) === null) {
      throw new AppError('validation', 'Cannot add a filesystem root as a project.', channel)
    }
    const name = nameOverride ?? sshTargetName(target)
    if (name.length === 0) {
      throw new AppError('validation', 'Cannot add a filesystem root as a project.', channel)
    }
    const path = formatSshTarget(target)
    const identityPath = canonicalRemotePath(remotePath) ?? target.path
    const pathIdentity = formatSshTarget({ ...target, path: identityPath })
    const id = randomUUID()
    try {
      this.db
        .prepare(
          'INSERT INTO projects (id, name, path, path_identity, runtime_label, created_at) VALUES (?, ?, ?, ?, ?, ?)',
        )
        .run(id, name, path, pathIdentity, null, new Date().toISOString())
    } catch (error) {
      if (isUniquePathViolation(error)) {
        throw new AppError(
          'conflict',
          'This remote directory is already registered as a project.',
          channel,
        )
      }
      throw wrapSqliteError(error, channel)
    }
    return { id, name, path, runtimeLabel: null }
  }

  remove(projectId: string): void {
    // FK cascade removes the project's chats; stale selection keys in
    // app_state are handled by AppStateService.cleanupSelection on next read.
    const result = this.db.prepare('DELETE FROM projects WHERE id = ?').run(projectId)
    if (result.changes === 0) {
      throw new AppError('not_found', 'Project not found.', 'projects:remove')
    }
  }

  get(projectId: string): ProjectInfo | null {
    const row = this.db
      .prepare('SELECT id, name, path, runtime_label, created_at FROM projects WHERE id = ?')
      .get(projectId) as ProjectRow | undefined
    return row ? toInfo(row) : null
  }

  private validatePath(path: string): string | null {
    if (typeof path !== 'string' || path.trim().length === 0) {
      return 'Project path must be a non-empty string.'
    }
    if (!isAbsolute(path)) {
      return 'Project path must be an absolute directory path.'
    }
    // Drive roots (C:\, D:\, /) have no usable folder name. A trailing
    // separator on a real directory still yields that directory's name.
    if (projectDirectoryName(path, process.platform).length === 0) {
      return 'Cannot add a drive root as a project.'
    }
    const stat = this.fs.stat(path)
    if (stat === null) {
      return 'Directory does not exist.'
    }
    if (!stat.isDirectory()) {
      return 'Path is not a directory.'
    }
    return null
  }
}

export function isUniquePathViolation(error: unknown): boolean {
  return (
    error instanceof Error &&
    'code' in error &&
    (error as NodeJS.ErrnoException).code === 'SQLITE_CONSTRAINT_UNIQUE'
  )
}

export function wrapSqliteError(error: unknown, channel: string): AppError {
  // Raw SQLite messages can leak paths/SQL internals; keep them on the main
  // side and send a generic message across the bridge.
  console.error(`[sqlite] ${channel} failed:`, error)
  return new AppError('sqlite', 'Database error.', channel)
}
