import { SESSION_STATUS_CONFIG, type SessionTileStatus } from './SessionTile'

// Counters, branches and texts of a project row (spec left-panel, Project row).

/** Most important first: a narrow row drops counters from the end. */
const COUNTED_STATUSES = ['failed', 'waiting', 'running'] as const
const ALL_STATUSES = [...COUNTED_STATUSES, 'idle'] as const

export interface StatusCount {
  status: SessionTileStatus
  count: number
}

export function countStatuses(
  items: Array<{ status: SessionTileStatus }>,
  includeIdle: boolean,
): StatusCount[] {
  return (includeIdle ? ALL_STATUSES : COUNTED_STATUSES)
    .map((status) => ({
      status,
      count: items.filter((item) => item.status === status).length,
    }))
    .filter(({ count }) => count > 0)
}

export interface SessionBranch {
  label: string
  branch: string | null
  /** Whether this is the open session, whose branch comes first. */
  open: boolean
}

export interface ProjectBranch {
  name: string
  /** Labels of the sessions on it; empty for the branch of the project folder. */
  sessions: string[]
}

/** Branches outside the main ones; without sessions the project folder counts. */
export function branchesOutsideMain(
  sessions: SessionBranch[],
  folderBranch: string | null,
  mainBranches: ReadonlySet<string>,
): ProjectBranch[] {
  if (sessions.length === 0) {
    return folderBranch === null || mainBranches.has(folderBranch)
      ? []
      : [{ name: folderBranch, sessions: [] }]
  }
  const labels = new Map<string, string[]>()
  for (const { label, branch } of sessions) {
    if (branch === null || mainBranches.has(branch)) continue
    labels.set(branch, [...(labels.get(branch) ?? []), label])
  }
  const branches = Array.from(labels, ([name, names]) => ({ name, sessions: names }))
  const openBranch = sessions.find((session) => session.open)?.branch
  return [
    ...branches.filter(({ name }) => name === openBranch),
    ...branches.filter(({ name }) => name !== openBranch),
  ]
}

function describeBranches(branches: ProjectBranch[]): string[] {
  if (branches.length === 0) return []
  if (branches.length === 1) return [`branch ${branches[0].name}`]
  const names = branches.map(({ name, sessions }) => `${name} (${sessions.join(', ')})`)
  return [`branches ${names.join(', ')}`]
}

/** Hover text of a project row and the end of its accessible name. */
export function describeProjectRow(
  sessions: Array<{ status: SessionTileStatus; waitingReason?: string }>,
  branches: ProjectBranch[],
  includeIdle: boolean,
): string {
  const count = sessions.length
  const reasons = new Set(
    sessions.flatMap(({ status, waitingReason }) =>
      status === 'waiting' && waitingReason ? [waitingReason] : [],
    ),
  )
  const reasonText = reasons.size > 0 ? ` (${[...reasons].join(', ')})` : ''
  return [
    ...(count > 0 ? [`${count} open ${count === 1 ? 'session' : 'sessions'}`] : []),
    ...countStatuses(sessions, includeIdle).map(
      (entry) =>
        `${entry.count} ${SESSION_STATUS_CONFIG[entry.status].label}${entry.status === 'waiting' ? reasonText : ''}`,
    ),
    ...describeBranches(branches),
  ].join(', ')
}
