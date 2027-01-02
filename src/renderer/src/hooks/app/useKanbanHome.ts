import { LOCAL_FILE_ADAPTER_ID, projectKanbanAdapterKey } from '@shared/ipc-contract'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import type { KanbanToolbarControls } from '../../components/kanban/kanban-board-logic'
import { errorMessage } from '../../lib/app-error-message'
import { useProjectStore } from '../../stores/useProjectStore'
import type { WorkspaceRuntime } from './useWorkspaceRuntime'

/**
 * Project home tab data (project-home spec Behaviour 2): which projects are
 * bound to a task source, board versions and reloads, and the board toolbar state
 * that the action row renders.
 */
export function useKanbanHome(runtime: WorkspaceRuntime) {
  const { app, projectsRef, setNotice } = runtime
  const {
    projects,
    localFileProjectIds,
    setKanbanProjectIds,
    setLocalFileProjectIds,
    setSubtaskProjectIds,
    setSettledKanbanProjects,
    setKanbanBindingsError,
  } = useProjectStore(
    useShallow((state) => ({
      projects: state.projects,
      localFileProjectIds: state.localFileProjectIds,
      setKanbanProjectIds: state.setKanbanProjectIds,
      setLocalFileProjectIds: state.setLocalFileProjectIds,
      setSubtaskProjectIds: state.setSubtaskProjectIds,
      setSettledKanbanProjects: state.setSettledKanbanProjects,
      setKanbanBindingsError: state.setKanbanBindingsError,
    })),
  )
  // A bound project's home tab shows the task list; an unbound one's shows
  // the setup welcome. `settledKanbanProjects` marks the projects whose read
  // has finished. `kanbanBindingsError` holds the message of the latest
  // failed read (null after a successful one); the read covers all projects
  // in one batch and fails as a whole, so the error is global. Bound projects
  // whose source is the built-in `local-file` are tracked too (project-home
  // spec Edge cases: a missing task file offers `Use a local task list`), and
  // so are bound projects whose source declares `subtasks` (NEKODE-212). A
  // failed capability read is not a bindings failure: the boards still show,
  // without subtask UI, and the error goes to the shell notice.
  const kanbanBindingsGeneration = useRef(0)
  const [kanbanVersions, setKanbanVersions] = useState<Record<string, number>>({})
  const [kanbanReloads, setKanbanReloads] = useState<Record<string, number>>({})
  const [kanbanListRequests, setKanbanListRequests] = useState<Record<string, number>>({})
  const [kanbanToolbarByProject, setKanbanToolbarByProject] = useState<
    Record<string, KanbanToolbarControls | null>
  >({})

  /**
   * After a save of the task source. Another source gets a new board, which
   * ends the drafts of the old one; the same source only loads again
   * (kanban-adapter-interface, NEKODE-277 rule 6).
   */
  const invalidateKanban = useCallback(
    (projectId: string | null, sourceChanged = true): void => {
      const bump = sourceChanged ? setKanbanVersions : setKanbanReloads
      bump((previous) => {
        const next = { ...previous }
        for (const id of projectId === null ? projectsRef.current.map((p) => p.id) : [projectId]) {
          next[id] = (next[id] ?? 0) + 1
        }
        return next
      })
    },
    [projectsRef],
  )

  /** The project was opened by its name: its board shows the list (project-home Behaviour 4). */
  const requestKanbanList = useCallback((projectId: string): void => {
    setKanbanListRequests((previous) => ({
      ...previous,
      [projectId]: (previous[projectId] ?? 0) + 1,
    }))
  }, [])

  const handleKanbanToolbarControls = useCallback(
    (projectId: string, controls: KanbanToolbarControls | null) => {
      setKanbanToolbarByProject((previous) => {
        if (controls === null) {
          if (previous[projectId] === null || !(projectId in previous)) return previous
          return { ...previous, [projectId]: null }
        }
        const existing = previous[projectId]
        if (
          existing &&
          existing.phase === controls.phase &&
          existing.listShown === controls.listShown &&
          existing.refreshing === controls.refreshing &&
          existing.isReviewing === controls.isReviewing &&
          existing.creatingBusy === controls.creatingBusy &&
          existing.todoState?.id === controls.todoState?.id &&
          existing.todoState?.name === controls.todoState?.name &&
          existing.sortState.sortBy === controls.sortState.sortBy &&
          existing.sortState.direction === controls.sortState.direction &&
          existing.searchQuery === controls.searchQuery
        ) {
          return previous
        }
        return { ...previous, [projectId]: controls }
      })
    },
    [],
  )

  // Task-source bindings: a project is bound when its per-project adapter key
  // holds a value. Read through the generic `state:get` (no new IPC channel);
  // recomputed on every projects-list change and when Project Settings
  // closes, so a bind/unbind switches the home tab between the list and the
  // welcome without a restart.
  const refreshKanbanBindings = useCallback(async (): Promise<void> => {
    const requestGen = ++kanbanBindingsGeneration.current
    const targetProjects = projects
    try {
      const [bindings, sources] = await Promise.all([
        Promise.all(
          targetProjects.map(async (project) => ({
            id: project.id,
            adapterId: await app.state.get(projectKanbanAdapterKey(project.id)),
          })),
        ),
        app.kanban.adaptersList().then(
          (list) => ({ list, error: null }),
          (error: unknown) => ({ list: [], error }),
        ),
      ])
      if (requestGen !== kanbanBindingsGeneration.current) return
      if (sources.error !== null) {
        setNotice(errorMessage(sources.error, 'Failed to read task source capabilities.'))
      }
      const subtaskSources = new Set(
        sources.list.filter((source) => source.subtasks === true).map((source) => source.id),
      )
      setKanbanProjectIds(
        new Set(bindings.filter((binding) => binding.adapterId).map((binding) => binding.id)),
      )
      setLocalFileProjectIds(
        new Set(
          bindings
            .filter((binding) => binding.adapterId === LOCAL_FILE_ADAPTER_ID)
            .map((binding) => binding.id),
        ),
      )
      setSubtaskProjectIds(
        new Set(
          bindings
            .filter(
              (binding) => binding.adapterId !== null && subtaskSources.has(binding.adapterId),
            )
            .map((binding) => binding.id),
        ),
      )
      setSettledKanbanProjects(new Set(targetProjects.map((project) => project.id)))
      setKanbanBindingsError(null)
    } catch (error) {
      if (requestGen !== kanbanBindingsGeneration.current) return
      // Shown inline on the home tab (project-home spec Errors), not as the
      // shell notice, which later actions clear.
      setKanbanBindingsError(errorMessage(error, 'Failed to load task sources.'))
    }
  }, [
    app,
    projects,
    setNotice,
    setLocalFileProjectIds,
    setSubtaskProjectIds,
    setKanbanBindingsError,
    setSettledKanbanProjects,
    setKanbanProjectIds,
  ])

  useEffect(() => {
    void refreshKanbanBindings()
  }, [refreshKanbanBindings])

  // `Use a local task list` (project-home spec Behaviour 7): main creates the
  // task file when absent and binds `local-file`; the binding re-read then
  // switches the home tab to the list. A rejection reaches the caller, which
  // shows it inline.
  const handleUseLocalTaskList = useCallback(
    async (projectId: string): Promise<void> => {
      await app.kanban.bindLocalFile(projectId)
      // A bound project only gets its missing task file back.
      invalidateKanban(projectId, !localFileProjectIds.has(projectId))
      await refreshKanbanBindings()
    },
    [app, invalidateKanban, localFileProjectIds, refreshKanbanBindings],
  )

  return {
    kanbanVersions,
    kanbanReloads,
    kanbanListRequests,
    kanbanToolbarByProject,
    invalidateKanban,
    requestKanbanList,
    handleKanbanToolbarControls,
    refreshKanbanBindings,
    handleUseLocalTaskList,
  }
}
