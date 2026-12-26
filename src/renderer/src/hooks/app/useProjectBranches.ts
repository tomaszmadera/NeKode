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
): Readonly<Record<string, GitBranches>> {
  const [branches, setBranches] = useState<Readonly<Record<string, GitBranches>>>({})
  const listedRef = useRef<ReadonlySet<string>>(new Set())
  const pendingRef = useRef(new Set<string>())

  const read = useCallback(
    async (projectId: string): Promise<void> => {
      if (app === undefined || document.visibilityState === 'hidden') return
      if (pendingRef.current.has(projectId)) return
      pendingRef.current.add(projectId)
      let result: GitBranches | null = null
      try {
        result = await app.git.branches(projectId)
      } catch {
        // The status bar reports Git problems; the row only loses its branch.
      }
      pendingRef.current.delete(projectId)
      setBranches((previous) => {
        const { [projectId]: _previous, ...rest } = previous
        return result === null || !listedRef.current.has(projectId)
          ? rest
          : { ...rest, [projectId]: result }
      })
    },
    [app],
  )

  // The list is a new array on every render; its text changes only with it.
  const listKey = JSON.stringify(projectIds)
  useEffect(() => {
    const ids = JSON.parse(listKey) as string[]
    const added = ids.filter((id) => !listedRef.current.has(id))
    listedRef.current = new Set(ids)
    for (const id of added) void read(id)
  }, [listKey, read])

  useEffect(() => {
    const refresh = (): void => {
      for (const id of listedRef.current) void read(id)
    }
    window.addEventListener('focus', refresh)
    const timer = window.setInterval(refresh, REFRESH_INTERVAL_MS)
    return () => {
      window.removeEventListener('focus', refresh)
      window.clearInterval(timer)
    }
  }, [read])

  return branches
}
