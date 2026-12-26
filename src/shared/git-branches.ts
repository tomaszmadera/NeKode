// Branch rules of the Projects list (spec left-panel, Project row): the list of
// main branches and the worktree a session works in. Pure: no Git, no IPC.

import type { GitBranches } from './contracts/git-contract'
import { projectEnvironment } from './project-environment'

export const DEFAULT_MAIN_BRANCHES = 'main, master, develop'

/** Names of a comma separated list, each once. Case matters. */
export function parseMainBranches(text: string): string[] {
  const names = text.split(',').map((name) => name.trim())
  return [...new Set(names.filter((name) => name.length > 0))]
}

/** Characters Git forbids anywhere in a branch name, besides control characters. */
const FORBIDDEN_CHARACTERS = /[ ~^:?*[\\]/

function hasControlCharacter(name: string): boolean {
  return Array.from(name).some((char) => char < ' ' || char === '\u007f')
}

/** The rules of `git check-ref-format --branch`. */
export function isBranchName(name: string): boolean {
  if (name.startsWith('-') || name === 'HEAD' || name.endsWith('.')) return false
  if (FORBIDDEN_CHARACTERS.test(name) || hasControlCharacter(name)) return false
  if (name.includes('..') || name.includes('@{')) return false
  return name
    .split('/')
    .every((part) => part.length > 0 && !part.startsWith('.') && !part.endsWith('.lock'))
}

/** Message for the first name Git does not allow, or null for a valid list. */
export function mainBranchesError(text: string): string | null {
  const invalid = parseMainBranches(text).find((name) => !isBranchName(name))
  return invalid === undefined
    ? null
    : `"${invalid}" is not a branch name. Enter full names separated with commas.`
}

/** Main branches of one project: its own list, else the app list, else the default. */
export function resolveMainBranches(
  projectList: string | undefined,
  appList: string,
): ReadonlySet<string> {
  for (const text of [projectList ?? '', appList]) {
    const names = parseMainBranches(text)
    if (names.length > 0) return new Set(names)
  }
  return new Set(parseMainBranches(DEFAULT_MAIN_BRANCHES))
}

/**
 * Segments of a folder in a form that can be compared. A shell on Windows
 * reports `/C:/x` where Git prints `C:/x`, and only drive-letter paths ignore
 * letter case.
 */
function pathSegments(path: string): string[] {
  const slashed = path.replaceAll('\\', '/').replace(/^\/(?=[A-Za-z]:(\/|$))/, '')
  const comparable = /^[A-Za-z]:(\/|$)/.test(slashed) ? slashed.toLowerCase() : slashed
  return comparable.split('/').filter((segment) => segment.length > 0)
}

function contains(parent: string[], child: string[]): boolean {
  return parent.length <= child.length && parent.every((segment, index) => segment === child[index])
}

/** The project folder as the shells and the Git of the project name it. */
function projectFolder(projectPath: string): string {
  const environment = projectEnvironment(projectPath)
  if (environment.kind === 'ssh') return environment.target.path
  return environment.kind === 'wsl' ? environment.linuxPath : projectPath
}

/**
 * Branch of the worktree that holds the folder a session reported, or the
 * project folder without a report. Null outside every worktree and for a
 * detached HEAD.
 */
export function branchOfFolder(
  { folder, worktrees }: GitBranches,
  projectPath: string,
  reportedFolder?: string,
): string | null {
  const root = folder === null ? null : pathSegments(folder)
  let target = root
  if (reportedFolder !== undefined) {
    target = pathSegments(reportedFolder)
    const stored = pathSegments(projectFolder(projectPath))
    // A shell names a folder through the symlinks the user followed, Git by its
    // real path.
    if (root !== null && contains(stored, target)) {
      target = [...root, ...target.slice(stored.length)]
    }
  }
  if (target === null) return null
  let branch: string | null = null
  let longest = -1
  for (const worktree of worktrees) {
    const segments = pathSegments(worktree.path)
    if (segments.length > longest && contains(segments, target)) {
      longest = segments.length
      branch = worktree.branch
    }
  }
  return branch
}
