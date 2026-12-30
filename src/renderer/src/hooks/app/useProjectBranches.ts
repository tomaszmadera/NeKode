import type { AppApi, GitBranches } from '@shared/ipc-contract'
import { useCallback, useEffect, useRef, useState } from 'react'

const REFRESH_INTERVAL_MS = 30_000

/**
 * Worktrees and branches of the listed projects (spec left-panel, Project
 * row). Reads a project when it joins the list, then all of them on window
 * focus and every 30 seconds, and nothing while the window is hidden. A failed
 * read leaves the project without data, so its row shows no branch.
 */
export function useProjectBranches(
  app: AppApi | undefined,
  projectIds: string[],
): {
  branches: Readonly<Record<string, GitBranches>>
  awaitingFreshRead: ReadonlySet<string>
} {
  const [reads, setReads] = useState<Readonly<Record<string, GitBranches | null>>>({})
  const listedRef = useRef(new Map<string, symbol>())
  const pendingRef = useRef(new Set<string>())

  const read = useCallback(
    async (projectId: string): Promise<void> => {
      if (app === undefined || document.visibilityState === 'hidden') return
      if (pendingRef.current.has(projectId)) return
      pendingRef.current.add(projectId)
      try {
        let membership = listedRef.current.get(projectId)
        while (membership !== undefined && document.visibilityState === 'visible') {
          let result: GitBranches | null = null
          try {
            result = await app.git.branches(projectId)
          } catch {
            // The status bar reports Git problems; the row only loses its branch.
          }
          const currentMembership = listedRef.current.get(projectId)
          if (membership === currentMembership) {
            setReads((previous) => {
              const { [projectId]: _previous, ...rest } = previous
              return result === null ? rest : { ...rest, [projectId]: result }
            })
            break
          }
          // A project that returned while this read ran needs a new read.
          membership = currentMembership
        }
      } finally {
        pendingRef.current.delete(projectId)
      }
    },
    [app],
  )

  // The list is a new array on every render; its text changes only with it.
  const listKey = JSON.stringify(projectIds)
  useEffect(() => {
    const ids = new Set(JSON.parse(listKey) as string[])
    const listed = listedRef.current
    const removed = Array.from(listed.keys()).filter((id) => !ids.has(id))
    for (const id of removed) listed.delete(id)
    if (removed.length > 0) {
      setReads((previous) => {
        const next = { ...previous }
        for (const id of removed) {
          if (next[id] !== undefined) next[id] = null
        }
        return next
      })
    }
    const added = Array.from(ids).filter((id) => !listed.has(id))
    for (const id of added) listed.set(id, Symbol())
    for (const id of added) void read(id)
  }, [listKey, read])

  useEffect(() => {
    const refresh = (): void => {
      for (const id of listedRef.current.keys()) void read(id)
    }
    window.addEventListener('focus', refresh)
    const timer = window.setInterval(refresh, REFRESH_INTERVAL_MS)
    return () => {
      window.removeEventListener('focus', refresh)
      window.clearInterval(timer)
    }
  }, [read])

  const branches: Record<string, GitBranches> = {}
  const awaitingFreshRead = new Set<string>()
  for (const id of projectIds) {
    const entry = reads[id]
    if (entry === null) awaitingFreshRead.add(id)
    else if (entry !== undefined) branches[id] = entry
  }
  return { branches, awaitingFreshRead }
}
