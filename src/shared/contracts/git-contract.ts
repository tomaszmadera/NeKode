// Worktree/change counts behind the UX-UI §16 status forms and hover details.
export interface GitWorktreeStatus {
  modified: number
  added: number
  deleted: number
  untracked: number
  conflicts: number
  ahead: number
  behind: number
}

export function emptyGitWorktree(): GitWorktreeStatus {
  return { modified: 0, added: 0, deleted: 0, untracked: 0, conflicts: 0, ahead: 0, behind: 0 }
}

export interface GitStatus {
  branch: string | null
  dirty: boolean
  worktree: GitWorktreeStatus
}

// Per-path Git status behind the file-tree decoration (spec
// project-files-view Behaviour 16-19). `modified` also covers a deletion, a
// rename and a type change; an untracked or ignored directory is keyed
// without its trailing slash and covers its whole subtree.
export type GitFileStatusKind = 'modified' | 'added' | 'untracked' | 'conflict' | 'ignored'

/** Project-root-relative path to decoration kind; empty when git is absent. */
export type GitFileStatuses = Readonly<Record<string, GitFileStatusKind>>

/** One worktree of the project repository; `branch` is null for a detached HEAD. */
export interface GitWorktree {
  path: string
  branch: string | null
}

/**
 * Worktrees behind the branch line of a project row (spec left-panel, Project
 * row). `folder` is the real path of the project folder, so its branch is the
 * branch of the worktree that holds it. Null and empty without a repository.
 */
export interface GitBranches {
  folder: string | null
  worktrees: GitWorktree[]
}
