import { execFile } from 'node:child_process'
import {
  emptyGitWorktree,
  type GitBranches,
  type GitFileChanges,
  type GitFileHunk,
  type GitFileStatuses,
  type GitFileStatusKind,
  type GitStatus,
  type GitWorktree,
  type GitWorktreeStatus,
} from '@shared/ipc-contract'
import { AppError } from '@shared/ipc-error'
import { projectEnvironment, projectWslLocation } from '@shared/project-environment'
import type { SshTarget } from '@shared/ssh-target'

// Read-only git status for the status bar (UX-UI §14–16) and, since
// NEKODE-31, the per-path map behind the file-tree decoration (spec
// Behaviour 16-19): branch, worktree status and change counts via the git
// CLI. No watchers, no mutations. Any failure (not a repo, git missing,
// permission errors) degrades to the "no git" state instead of failing the
// workspace (spec Errors).
//
// An SSH project runs the same read-only commands on the remote host in the
// project directory (spec ssh-projects Behaviour 12), one invocation per call
// with optional locks disabled, through an injected runner. The parsers stay
// shared, and a failure degrades to the same no-git state.

export interface GitStatusRunResult {
  stdout: string
  stderr: string
  exitCode: number
}

/** Injectable command runner so tests never spawn real processes. */
export type GitStatusRunner = (args: string[], cwd: string) => Promise<GitStatusRunResult>

/** One read-only git call on the remote host of an SSH project. */
export interface GitRemoteRequest {
  target: SshTarget
  /** Remote project directory the command runs in. */
  cwd: string
  args: string[]
}

/** Injectable remote runner so tests never spawn an ssh client. */
export type GitRemoteRunner = (request: GitRemoteRequest) => Promise<GitStatusRunResult>

/** The status-bar read: branch header plus worktree counts. */
const STATUS_ARGS = ['status', '--porcelain=v2', '--branch']

/** The per-path status read behind the file-tree decoration (NEKODE-31). */
const FILE_STATUS_ARGS = ['status', '--porcelain=v2', '--ignored=traditional']

/** Status of one file; an untracked file is listed even in a new folder. */
const fileStateArgs = (path: string): string[] => [
  '--no-optional-locks',
  '--literal-pathspecs',
  'status',
  '--porcelain=v2',
  '--untracked-files=all',
  '--',
  path,
]

/**
 * Changed lines of one file since the last commit. The flags pin the output
 * format against user configuration, so the hunks hold no context lines.
 */
const fileDiffArgs = (path: string): string[] => [
  '--no-optional-locks',
  '--literal-pathspecs',
  'diff',
  'HEAD',
  '--unified=0',
  '--inter-hunk-context=0',
  '--no-color',
  '--no-ext-diff',
  '--no-textconv',
  '--relative',
  '--',
  path,
]

/** The two reads behind the branch line of a project row (spec left-panel, Project row). */
const WORKTREE_ARGS = ['worktree', 'list', '--porcelain']
const PROJECT_FOLDER_ARGS = [
  'rev-parse',
  '--show-toplevel',
  '--show-prefix',
  '--symbolic-full-name',
  'HEAD',
]

const LF = String.fromCharCode(10)
const CR = String.fromCharCode(13)
const TAB = String.fromCharCode(9)

/** The no-git degraded state: no branch, neutral status, zero counts. */
export function degradedGitStatus(): GitStatus {
  return { branch: null, dirty: false, worktree: emptyGitWorktree() }
}

/**
 * Parses `git status --porcelain=v2 --branch` output into the wire shape:
 * branch name, dirty flag and the worktree counts behind the UX-UI §16 forms
 * (ordinary 1/2 entries by their XY status, u = conflicts, ? = untracked) plus
 * the ahead/behind counts from the branch.ab header.
 *
 * Fixtures covered in tests: clean, dirty, detached HEAD, no commits yet,
 * unmerged entries, empty/garbage output (non-repo fallback).
 */
export function parseGitStatus(output: string): GitStatus {
  const lines = output
    .split(LF)
    .map((line) => (line.endsWith(CR) ? line.slice(0, -1) : line))
    .filter((line) => line.length > 0)
  let branch: string | null = null
  let dirty = false
  const worktree: GitWorktreeStatus = emptyGitWorktree()
  for (const line of lines) {
    if (line.startsWith('# branch.head ')) {
      const value = line.slice('# branch.head '.length).trim()
      if (value === '(detached)') {
        // Porcelain v2 reports detached HEADs as "(detached)".
        branch = 'HEAD (detached)'
      } else if (value.length > 0) {
        branch = value
      }
      continue
    }
    if (line.startsWith('# branch.ab ')) {
      const values = line.slice('# branch.ab '.length).trim().split(' ')
      for (const value of values) {
        const amount = Number.parseInt(value.slice(1), 10)
        if (!Number.isFinite(amount)) {
          continue
        }
        if (value.startsWith('+')) {
          worktree.ahead = amount
        } else if (value.startsWith('-')) {
          worktree.behind = amount
        }
      }
      continue
    }
    if (line.startsWith('#')) {
      continue
    }
    // 1/2 (changed), u (unmerged), ? (untracked), ! (ignored) entries.
    dirty = true
    if (line.startsWith('u ')) {
      worktree.conflicts += 1
    } else if (line.startsWith('? ')) {
      worktree.untracked += 1
    } else if (line.startsWith('1 ') || line.startsWith('2 ')) {
      // The XY status field: X = staged, Y = unstaged. Deletes win over
      // other marks (a staged delete is XY D.), adds next, everything else
      // (modified/renamed/copied) counts as modified.
      const xy = line.split(' ')[1] ?? ''
      if (xy.includes('D')) {
        worktree.deleted += 1
      } else if (xy.startsWith('A')) {
        worktree.added += 1
      } else {
        worktree.modified += 1
      }
    }
  }
  if (branch === null) {
    // No branch header: not usable git output — the honest "no git" state.
    return degradedGitStatus()
  }
  return { branch, dirty, worktree }
}

// C-style escapes git uses when it quotes a path (`core.quotePath`, on by
// default). Octal escapes carry UTF-8 bytes, so decoding runs on bytes.
const SIMPLE_ESCAPES: Readonly<Record<string, number>> = {
  a: 7,
  b: 8,
  f: 12,
  n: 10,
  r: 13,
  t: 9,
  v: 11,
  '\\': 92,
  '"': 34,
}

const textEncoder = new TextEncoder()
const textDecoder = new TextDecoder('utf-8')

/** Undoes git's C-quoting of a path field. */
function unquoteGitPath(value: string): string {
  if (!value.startsWith('"')) {
    return value
  }
  const end = value.endsWith('"') && value.length > 1 ? value.length - 1 : value.length
  const inner = value.slice(1, end)
  const bytes: number[] = []
  for (let index = 0; index < inner.length; index += 1) {
    const char = inner[index] ?? ''
    if (char !== '\\') {
      for (const byte of textEncoder.encode(char)) {
        bytes.push(byte)
      }
      continue
    }
    const escaped = inner[index + 1]
    if (escaped === undefined) {
      break
    }
    const simple = SIMPLE_ESCAPES[escaped]
    if (simple !== undefined) {
      bytes.push(simple)
      index += 1
      continue
    }
    const octal = /^[0-7]{1,3}/.exec(inner.slice(index + 1))?.[0]
    if (octal !== undefined) {
      bytes.push(Number.parseInt(octal, 8) & 0xff)
      index += octal.length
      continue
    }
    for (const byte of textEncoder.encode(escaped)) {
      bytes.push(byte)
    }
    index += 1
  }
  return textDecoder.decode(new Uint8Array(bytes))
}

/** A directory entry keys without its slash; it covers its whole subtree. */
function withoutTrailingSlash(path: string): string {
  return path.endsWith('/') ? path.replace(/\/+$/, '') : path
}

/** XY status of an ordinary/renamed entry: only a staged add is its own kind. */
function statusKindForXy(xy: string): GitFileStatusKind {
  return xy.startsWith('A') && !xy.includes('D') ? 'added' : 'modified'
}

/** Field count before the path field, by porcelain v2 marker. */
const PATH_FIELD_COUNT: Readonly<Record<'1' | '2' | 'u', number>> = { '1': 8, '2': 9, u: 10 }

/**
 * Cuts the first `count` space-separated fields off a porcelain line and
 * returns them with the untouched remainder. `git status --porcelain=v2`
 * separates its fields with single spaces but leaves a plain space inside a
 * path alone, so the path field is the remainder of the line: a limited
 * `split(' ', count)` would truncate a spaced path to its first word.
 */
function cutFields(line: string, count: number): { fields: string[]; rest: string } | null {
  const fields: string[] = []
  let index = 0
  for (let taken = 0; taken < count; taken += 1) {
    const space = line.indexOf(' ', index)
    if (space === -1) {
      return null
    }
    fields.push(line.slice(index, space))
    index = space + 1
  }
  return { fields, rest: line.slice(index) }
}

function parseFileStatusLine(line: string): [string, GitFileStatusKind] | null {
  const marker = line[0]
  if (marker === '?' || marker === '!') {
    const kind: GitFileStatusKind = marker === '?' ? 'untracked' : 'ignored'
    return [withoutTrailingSlash(unquoteGitPath(line.slice(2))), kind]
  }
  if (marker !== '1' && marker !== '2' && marker !== 'u') {
    return null
  }
  // u <XY> <sub> <m1> <m2> <m3> <mW> <h1> <h2> <h3> <path>
  // 1 <XY> <sub> <mH> <mI> <mW> <hH> <hI> <path>
  // 2 <XY> <sub> <mH> <mI> <mW> <hH> <hI> <X><score> <path><TAB><origPath>
  const cut = cutFields(line, PATH_FIELD_COUNT[marker])
  if (cut === null || cut.rest.length === 0) {
    return null
  }
  if (marker === 'u') {
    return [unquoteGitPath(cut.rest), 'conflict']
  }
  // A rename keys its new path (the part before the TAB).
  const path = unquoteGitPath(cut.rest.split(TAB)[0] ?? '')
  return [path, statusKindForXy(cut.fields[1] ?? '')]
}

/**
 * Parses `git status --porcelain=v2 --ignored=traditional` into the per-path
 * map behind the file-tree decoration (spec Behaviour 16-19): ordinary (1),
 * renamed (2), unmerged (u), untracked (?) and ignored (!) entries. Deleted,
 * renamed and type-changed entries read as `modified`; an untracked or
 * ignored directory key loses its trailing slash and covers its subtree.
 * Unusable output yields the empty map.
 */
export function parseGitFileStatuses(output: string): GitFileStatuses {
  const statuses: Record<string, GitFileStatusKind> = {}
  for (const raw of output.split(LF)) {
    const line = raw.endsWith(CR) ? raw.slice(0, -1) : raw
    if (line.length === 0 || line.startsWith('#')) {
      continue
    }
    const entry = parseFileStatusLine(line)
    if (entry !== null && entry[0].length > 0) {
      statuses[entry[0]] = entry[1]
    }
  }
  return statuses
}

/**
 * How Git status describes one file: `added` for an untracked or a newly added
 * one, `changed` for any other listed state, `none` for an unchanged or an
 * ignored file. An untracked entry that ends with a slash is a nested
 * repository around the file, not the file. A file removed from the index
 * (`D.`) and not listed as untracked is ignored now.
 */
export function parseGitFileState(output: string): 'none' | 'added' | 'changed' {
  const lines = outputLines(output).filter((line) => line.length > 0 && !line.startsWith('#'))
  const added = lines.some(
    (line) => (line.startsWith('? ') && !/\/"?$/.test(line)) || /^[12] (A|\.A)/.test(line),
  )
  if (added) return 'added'
  return lines.some((line) => /^[12u] (?!D\. )/.test(line)) ? 'changed' : 'none'
}

const HUNK_HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/

/**
 * Parses `git diff --unified=0` of one file. Lines are taken by the counts of
 * the hunk header, so file content that looks like a diff header stays
 * content. The CR of a CRLF line and a byte order mark are not part of the
 * text the preview shows. Output without hunks (binary, mode change), with a
 * broken hunk, or with a lone CR inside a line is `none`. Git splits lines
 * only on LF, while Monaco also splits on that CR, so the marks would shift.
 */
export function parseGitFileDiff(output: string): GitFileChanges {
  const lines = output.split(LF)
  const hunks: GitFileHunk[] = []
  let index = 0
  const take = (sign: string, count: number, firstOfFile: boolean): string[] | null => {
    const taken: string[] = []
    while (taken.length < count) {
      const line = lines[index]
      index += 1
      // "\ No newline at end of file" belongs to the line above it.
      if (line?.startsWith('\\')) continue
      if (line?.[0] !== sign) return null
      const text = line.endsWith(CR) ? line.slice(1, -1) : line.slice(1)
      // A CR that remains is not the CRLF mark: it sits inside the line.
      if (text.includes(CR)) return null
      taken.push(firstOfFile && taken.length === 0 ? text.replace(/^\uFEFF/, '') : text)
    }
    return taken
  }
  while (index < lines.length) {
    const line = lines[index] ?? ''
    index += 1
    if (hunks.length === 0 && line.startsWith('new file mode ')) return { kind: 'added' }
    const header = HUNK_HEADER.exec(line)
    if (header === null) continue
    const count = (value: string | undefined): number => (value === undefined ? 1 : Number(value))
    const newStart = Number(header[3])
    const newCount = count(header[4])
    const removed = take('-', count(header[2]), header[1] === '1')
    const added = removed === null ? null : take('+', newCount, newStart === 1)
    if (removed === null || added === null) return { kind: 'none' }
    // For a pure removal Git names the line before it.
    hunks.push({ start: newCount === 0 ? newStart + 1 : newStart, removed, added })
  }
  return hunks.length === 0 ? { kind: 'none' } : { kind: 'modified', hunks }
}

function outputLines(output: string): string[] {
  return output.split(LF).map((line) => (line.endsWith(CR) ? line.slice(0, -1) : line))
}

/** Short name of a full ref, or null for anything but a branch (a detached HEAD). */
function branchOfRef(ref: string | undefined): string | null {
  const prefix = 'refs/heads/'
  return ref?.startsWith(prefix) ? ref.slice(prefix.length) : null
}

/**
 * Parses `git worktree list --porcelain`: blocks separated by empty lines. A
 * bare repository has no files and a prunable worktree no folder, so no
 * session can work in them. A detached worktree stays: it can lie inside
 * another one, whose branch it must not take.
 */
export function parseGitWorktrees(output: string): GitWorktree[] {
  const worktrees: GitWorktree[] = []
  let block: string[] = []
  // The added empty line ends the last block.
  for (const line of [...outputLines(output), '']) {
    if (line.length > 0) {
      block.push(line)
      continue
    }
    const value = (label: string): string | undefined =>
      block.find((entry) => entry.startsWith(`${label} `))?.slice(label.length + 1)
    const path = value('worktree')
    const unusable = block.some((entry) => entry === 'bare' || /^prunable( |$)/.test(entry))
    if (path !== undefined && !unusable) {
      worktrees.push({ path, branch: branchOfRef(value('branch')) })
    }
    block = []
  }
  return worktrees
}

/** Combines the worktree list with the `git rev-parse` output of the project folder. */
function gitBranchesOf(worktrees: GitWorktree[], projectFolder: string): GitBranches {
  const [topLevel = '', prefix = '', ref] = outputLines(projectFolder)
  // A bare repository has no top level, but its linked worktrees count.
  if (topLevel.length === 0) return { folder: null, worktrees }
  const folder =
    prefix.length === 0
      ? topLevel
      : `${withoutTrailingSlash(topLevel)}/${withoutTrailingSlash(prefix)}`
  // For a submodule Git lists its Git directory instead of its work folder.
  const listed = worktrees.some((worktree) => worktree.path === topLevel)
  return {
    folder,
    worktrees: listed ? worktrees : [...worktrees, { path: topLevel, branch: branchOfRef(ref) }],
  }
}

export const GIT_TIMEOUT_MS = 15000
export const GIT_MAX_BUFFER_BYTES = 16 * 1024 * 1024

export interface GitProjectLookup {
  get(projectId: string): { path: string } | null
}

export interface GitServiceOptions {
  run?: GitStatusRunner
  projects?: GitProjectLookup
  /** Remote read-only runner for an SSH project; absent means no-git. */
  remote?: GitRemoteRunner
}

export class GitService {
  readonly #run: GitStatusRunner
  readonly #projects?: GitProjectLookup
  readonly #remote?: GitRemoteRunner
  readonly #syncingProjects = new Set<string>()

  constructor(options: GitServiceOptions = {}) {
    this.#run = options.run ?? execFileRunner
    this.#projects = options.projects
    this.#remote = options.remote
  }

  #resolveProjectPath(target: string, channel: string): string {
    if (this.#projects !== undefined) {
      const project = this.#projects.get(target)
      if (project === null) {
        throw new AppError('not_found', 'Project not found.', channel)
      }
      return project.path
    }
    return target
  }

  /**
   * One remote read-only call. Any failure degrades to the no-git state; the
   * runner owns the sanitized logging, so no remote path, command line or raw
   * stderr is written here (spec ssh-projects Business rules).
   */
  async #remoteRead(target: SshTarget, args: string[]): Promise<GitStatusRunResult | null> {
    if (this.#remote === undefined) return null
    try {
      return await this.#remote({ target, cwd: target.path, args })
    } catch {
      return null
    }
  }

  async getStatus(projectId: string): Promise<GitStatus> {
    const projectPath = this.#resolveProjectPath(projectId, 'git:status')
    const environment = projectEnvironment(projectPath)
    if (environment.kind === 'ssh') {
      const result = await this.#remoteRead(environment.target, STATUS_ARGS)
      return result === null || result.exitCode !== 0
        ? degradedGitStatus()
        : parseGitStatus(result.stdout)
    }
    try {
      const result = await this.#run(STATUS_ARGS, projectPath)
      if (result.exitCode !== 0) {
        if (result.exitCode !== 128) {
          console.warn(
            `[git] git:status exited with code ${result.exitCode} for "${projectPath}": ${result.stderr.trim()}`,
          )
        }
        return degradedGitStatus()
      }
      return parseGitStatus(result.stdout)
    } catch (error) {
      console.warn(`[git] git:status failed for "${projectPath}":`, error)
      return degradedGitStatus()
    }
  }

  /**
   * Per-path working-tree status for the file-tree decoration (spec
   * Behaviour 16-19). One read-only
   * `git status --porcelain=v2 --ignored=traditional`; `--ignored=traditional`
   * keeps ignored directories collapsed, so a large repository still returns
   * a bounded map. Any failure degrades to the empty map: the tree renders
   * undecorated instead of failing.
   */
  async getFileStatuses(projectId: string): Promise<GitFileStatuses> {
    const projectPath = this.#resolveProjectPath(projectId, 'git:fileStatuses')
    const environment = projectEnvironment(projectPath)
    if (environment.kind === 'ssh') {
      const result = await this.#remoteRead(environment.target, FILE_STATUS_ARGS)
      return result === null || result.exitCode !== 0 ? {} : parseGitFileStatuses(result.stdout)
    }
    try {
      const result = await this.#run(FILE_STATUS_ARGS, projectPath)
      if (result.exitCode !== 0) {
        if (result.exitCode !== 128) {
          console.warn(
            `[git] git:fileStatuses exited with code ${result.exitCode} for "${projectPath}": ${result.stderr.trim()}`,
          )
        }
        return {}
      }
      return parseGitFileStatuses(result.stdout)
    } catch (error) {
      console.warn(`[git] git:fileStatuses failed for "${projectPath}":`, error)
      return {}
    }
  }

  /**
   * Changes of one file since the last commit (spec project-files-view
   * Behaviour 26). `relativePath` is already contained in the project. The
   * status answers first: it settles an unchanged and an untracked file in one
   * call and works before the first commit, where no diff exists. Any failure
   * degrades to `none`, so the file shows without marks.
   */
  async getFileChanges(projectId: string, relativePath: string): Promise<GitFileChanges> {
    const projectPath = this.#resolveProjectPath(projectId, 'git:fileChanges')
    const environment = projectEnvironment(projectPath)
    const read = (args: string[]): Promise<GitStatusRunResult | null> =>
      environment.kind === 'ssh'
        ? this.#remoteRead(environment.target, args)
        : this.#run(args, projectPath)
    try {
      const status = await read(fileStateArgs(relativePath))
      if (status === null || status.exitCode !== 0) return { kind: 'none' }
      const state = parseGitFileState(status.stdout)
      if (state !== 'changed') return { kind: state }
      const diff = await read(fileDiffArgs(relativePath))
      return diff === null || diff.exitCode !== 0 ? { kind: 'none' } : parseGitFileDiff(diff.stdout)
    } catch (error) {
      console.warn(`[git] git:fileChanges failed for "${projectPath}":`, error)
      return { kind: 'none' }
    }
  }

  /**
   * Worktrees of the project repository and the real path of the project
   * folder. Any failure degrades to no worktrees, so the row shows no branch.
   */
  async getBranches(projectId: string): Promise<GitBranches> {
    const projectPath = this.#resolveProjectPath(projectId, 'git:branches')
    const environment = projectEnvironment(projectPath)
    const read = (args: string[]): Promise<GitStatusRunResult | null> =>
      environment.kind === 'ssh'
        ? this.#remoteRead(environment.target, args)
        : this.#run(args, projectPath)
    try {
      const list = await read(WORKTREE_ARGS)
      if (list === null || list.exitCode !== 0) return { folder: null, worktrees: [] }
      // Without a first commit this read exits with 128 after it printed the folder.
      const folder = await read(PROJECT_FOLDER_ARGS)
      return gitBranchesOf(parseGitWorktrees(list.stdout), folder?.stdout ?? '')
    } catch (error) {
      console.warn(`[git] git:branches failed for "${projectPath}":`, error)
      return { folder: null, worktrees: [] }
    }
  }

  /**
   * Synchronizes the project repository with its remote: git pull, git push,
   * git push --tags. Halts immediately on the first non-zero exit code.
   */
  async sync(projectId: string): Promise<void> {
    if (this.#syncingProjects.has(projectId)) {
      throw new AppError('conflict', 'Git sync is already running for this project.', 'git:sync')
    }
    this.#syncingProjects.add(projectId)
    try {
      const projectPath = this.#resolveProjectPath(projectId, 'git:sync')
      if (projectEnvironment(projectPath).kind === 'ssh') {
        throw new AppError(
          'unsupported',
          'This action is not available for SSH projects.',
          'git:sync',
        )
      }
      const steps: Array<{ name: string; args: string[] }> = [
        { name: 'git pull', args: ['pull', '--no-edit'] },
        { name: 'git push', args: ['push'] },
        { name: 'git push --tags', args: ['push', '--tags'] },
      ]

      for (const step of steps) {
        const result = await this.#run(step.args, projectPath)
        if (result.exitCode !== 0) {
          const detail = result.stderr.trim() || result.stdout.trim() || 'command failed'
          console.warn(
            `[git] ${step.name} exited with code ${result.exitCode} for "${projectPath}": ${detail}`,
          )
          throw new AppError('git_error', `${step.name} failed: ${detail}`, 'git:sync')
        }
      }
    } finally {
      this.#syncingProjects.delete(projectId)
    }
  }
}

export function execFileRunner(args: string[], cwd: string): Promise<GitStatusRunResult> {
  return new Promise((resolve) => {
    const location = projectWslLocation(cwd)
    const file = location === null ? 'git' : 'wsl.exe'
    const commandArgs =
      location === null
        ? args
        : [
            '--distribution',
            location.distribution,
            '--cd',
            location.linuxPath,
            '--exec',
            'git',
            ...args,
          ]
    execFile(
      file,
      commandArgs,
      {
        cwd: location === null ? cwd : process.cwd(),
        timeout: GIT_TIMEOUT_MS,
        maxBuffer: GIT_MAX_BUFFER_BYTES,
        windowsHide: true,
      },
      (error, stdout, stderr) => {
        const exitCode =
          error !== null && typeof (error as { code?: unknown }).code === 'number'
            ? (error as { code: number }).code
            : error !== null
              ? 1
              : 0
        if (error !== null && exitCode !== 128) {
          console.warn(
            `[git] runner failed for "${cwd}" (${args.join(' ')}):`,
            (error as Error).message || error,
          )
        }
        resolve({ stdout, stderr, exitCode })
      },
    )
  })
}
