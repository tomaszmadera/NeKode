import type {
  ActionControl,
  ActionFileStatus,
  ActionList,
  ProjectListSection,
} from '@shared/ipc-contract'
import {
  projectColorKey,
  projectFavoriteKey,
  projectSectionCollapsedKey,
} from '@shared/ipc-contract'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { errorMessage } from '../../lib/app-error-message'
import { useChatStore } from '../../stores/useChatStore'
import { useProjectStore, useProjectStoreApi } from '../../stores/useProjectStore'
import { useSettingsStore } from '../../stores/useSettingsStore'
import type { AppApi, SetNotice } from './useWorkspaceRuntime'

/**
 * The configured actions shown in the action row and Project Settings, and
 * the status of each project's `.nekode/actions.json`. The list is read again
 * on every `actions:changed` (project-actions-file spec Behaviour 18).
 */
export function useActionsList(app: AppApi, setNotice: SetNotice) {
  const [actions, setActions] = useState<ActionControl[]>([])
  const [actionFiles, setActionFiles] = useState<ActionFileStatus[]>([])

  // Overlapping lists finish in any order; only the latest started one applies.
  const listCall = useRef(0)

  const refreshActions = useCallback(async (): Promise<void> => {
    listCall.current += 1
    const call = listCall.current
    let list: ActionList
    try {
      list = await app.actions.list()
    } catch (error) {
      // A newer call reports its own result; a superseded failure is not shown.
      if (call === listCall.current) throw error
      return
    }
    if (call !== listCall.current) return
    setActions(list.actions)
    setActionFiles(list.files)
  }, [app])

  useEffect(() => {
    const reload = (): void => {
      void refreshActions().catch((error: unknown) => {
        setNotice(errorMessage(error, 'Failed to load actions.'))
      })
    }
    const unsubscribe = app.actions.onChanged(reload)
    reload()
    return unsubscribe
  }, [app, refreshActions, setNotice])

  return { actions, actionFiles, refreshActions }
}

// Global `Show usage quota` switch (spec rule 1), off until main reports it
// on. A failed read keeps the button hidden; Usage settings shows the error
// when it loads the switch.
export function useUsageQuota(app: AppApi) {
  const [usageVersion, setUsageVersion] = useState(0)
  const [usageEnabled, setUsageEnabled] = useState(false)
  useEffect(() => {
    let alive = true
    app.usage.getEnabled().then(
      (enabled) => {
        if (alive) setUsageEnabled(enabled)
      },
      () => {
        if (alive) setUsageEnabled(false)
      },
    )
    return () => {
      alive = false
    }
  }, [app])
  const handleUsageSaved = useCallback(() => {
    setUsageVersion((v) => v + 1)
    app.usage.getEnabled().then(setUsageEnabled, () => setUsageEnabled(false))
  }, [app])
  return { usageEnabled, usageVersion, handleUsageSaved }
}

interface ProjectTaskProgressObservation {
  bindingRevision: number
  readError?: string
}

// Task progress observation (spec task-progress-adapters Behaviour 15): main
// reads bound projects that are visible, meaning selected or expanded in the
// left navigation. The full set is reported on every change.
export function useTaskProgressObservation(app: AppApi, setNotice: SetNotice) {
  const { projects, expandedProjectIds, selectedProjectId } = useProjectStore(
    useShallow((state) => ({
      projects: state.projects,
      expandedProjectIds: state.expandedProjectIds,
      selectedProjectId: state.selectedProjectId,
    })),
  )
  const setTaskSnapshots = useChatStore((state) => state.setTaskSnapshots)
  const [observations, setObservations] = useState<Record<string, ProjectTaskProgressObservation>>(
    {},
  )
  const refreshBinding = useCallback((projectId: string): void => {
    setObservations((previous) => ({
      ...previous,
      [projectId]: { bindingRevision: (previous[projectId]?.bindingRevision ?? 0) + 1 },
    }))
  }, [])
  const visibleProjectKey = useMemo(() => {
    const known = new Set(projects.map((project) => project.id))
    const visible = new Set([...expandedProjectIds].filter((id) => known.has(id)))
    if (selectedProjectId !== null && known.has(selectedProjectId)) visible.add(selectedProjectId)
    return JSON.stringify([...visible].sort())
  }, [projects, expandedProjectIds, selectedProjectId])
  const visibleProjectKeyRef = useRef(visibleProjectKey)
  visibleProjectKeyRef.current = visibleProjectKey

  // `Try again` (spec Behaviour 35, 45). True when a read is requested; its
  // result arrives as a changed event.
  const requestRead = useCallback(
    async (projectId: string): Promise<boolean> => {
      if (await app.taskProgress.refresh(projectId)) return true
      // Main observes nothing when the earlier `observe` failed.
      await app.taskProgress.observe(JSON.parse(visibleProjectKeyRef.current) as string[])
      return app.taskProgress.refresh(projectId)
    },
    [app],
  )

  useEffect(() => {
    let alive = true
    const ids = JSON.parse(visibleProjectKey) as string[]
    const visible = new Set(ids)
    const revisions = new Map(ids.map((id) => [id, 0]))
    const clearReadError = (projectId: string): void => {
      setObservations((previous) => {
        const observation = previous[projectId]
        if (observation?.readError === undefined) return previous
        return { ...previous, [projectId]: { bindingRevision: observation.bindingRevision } }
      })
    }
    const reportReadError = (projectId: string, message: string): void => {
      if (!alive || revisions.get(projectId) !== 0) return
      setObservations((previous) => ({
        ...previous,
        [projectId]: {
          bindingRevision: previous[projectId]?.bindingRevision ?? 0,
          readError: message,
        },
      }))
    }
    setTaskSnapshots((previous) =>
      Object.fromEntries(Object.entries(previous).filter(([id]) => visible.has(id))),
    )
    const unsubscribe = app.taskProgress.onChanged((event) => {
      if (!alive || !visible.has(event.projectId)) return
      revisions.set(event.projectId, (revisions.get(event.projectId) ?? 0) + 1)
      setTaskSnapshots((previous) => {
        const next = { ...previous }
        if ('cleared' in event) delete next[event.projectId]
        else next[event.projectId] = event
        return next
      })
      if ('cleared' in event) refreshBinding(event.projectId)
      else clearReadError(event.projectId)
    })
    void app.taskProgress
      .observe(ids)
      .then(() =>
        Promise.all(
          ids.map(async (id) => {
            // A changed/cleared event supersedes the startup read, including one
            // emitted while observe was pending. A retired effect cannot publish.
            let snapshot: Awaited<ReturnType<AppApi['taskProgress']['get']>>
            try {
              snapshot = await app.taskProgress.get(id)
            } catch (error) {
              if (!alive || revisions.get(id) !== 0) return
              const message = errorMessage(error, 'Failed to load task progress.')
              reportReadError(id, message)
              setNotice(message)
              return
            }
            if (!alive || revisions.get(id) !== 0) return
            setTaskSnapshots((previous) => {
              const next = { ...previous }
              if (snapshot === null) delete next[id]
              else next[id] = snapshot
              return next
            })
            clearReadError(id)
          }),
        ),
      )
      .catch((error: unknown) => {
        if (!alive) return
        const message = errorMessage(error, 'Failed to observe task progress.')
        for (const id of ids) reportReadError(id, message)
        setNotice(message)
      })
    return () => {
      alive = false
      unsubscribe()
    }
  }, [app, visibleProjectKey, setNotice, setTaskSnapshots, refreshBinding])

  return { observations, refreshBinding, requestRead }
}

// Per-project avatar colors from app_state, re-read when the project list
// changes; Project Settings reports a saved change live.
export function useProjectColors(app: AppApi) {
  const projects = useProjectStore((state) => state.projects)
  const setProjectColors = useProjectStore((state) => state.setProjectColors)

  useEffect(() => {
    let alive = true
    if (projects.length === 0) return
    void Promise.all(
      projects.map(async (project) => {
        const color = await app.state.get(projectColorKey(project.id)).catch(() => null)
        return [project.id, color] as const
      }),
    ).then((entries) => {
      if (!alive) return
      const map: Record<string, string> = {}
      for (const [id, color] of entries) {
        if (color) map[id] = color
      }
      setProjectColors(map)
    })
    return () => {
      alive = false
    }
  }, [projects, app.state, setProjectColors])

  return useCallback(
    (projectId: string, color: string | null): void => {
      setProjectColors((previous) => {
        const next = { ...previous }
        if (color) {
          next[projectId] = color
        } else {
          delete next[projectId]
        }
        return next
      })
    },
    [setProjectColors],
  )
}

/** Lists of main branches of the single projects (spec left-panel rule 34). */
export function useProjectMainBranches(): void {
  const projects = useProjectStore((state) => state.projects)
  const load = useSettingsStore((state) => state.loadProjectMainBranches)
  useEffect(() => load(projects.map((project) => project.id)), [projects, load])
}

const PROJECT_LIST_SECTIONS: readonly ProjectListSection[] = ['favorites', 'other']

// Favorite projects and the collapse state of the Projects view sections
// (left-panel spec, NEKODE-228), kept in app_state on this device. A toggle
// shows at once and is computed from the current store state, so quick
// repeated clicks each toggle; a failed read or write is reported, and a
// failed write restores the previous value unless a later toggle replaced it.
export function useProjectFavorites(app: AppApi, setNotice: SetNotice) {
  const projectStore = useProjectStoreApi()
  const projects = useProjectStore((state) => state.projects)
  const setFavoriteProjectIds = useProjectStore((state) => state.setFavoriteProjectIds)
  const setCollapsedProjectSections = useProjectStore((state) => state.setCollapsedProjectSections)
  // A write started after a read began makes that read stale.
  const writeGenerationRef = useRef(0)

  useEffect(() => {
    let alive = true
    if (projects.length === 0) return
    const generation = writeGenerationRef.current
    void Promise.all(
      projects.map(async (project) => {
        const value = await app.state.get(projectFavoriteKey(project.id))
        return [project.id, value === 'true'] as const
      }),
    ).then(
      (entries) => {
        if (!alive || generation !== writeGenerationRef.current) return
        setFavoriteProjectIds(new Set(entries.filter(([, favorite]) => favorite).map(([id]) => id)))
      },
      (error: unknown) => {
        if (alive) setNotice(errorMessage(error, 'Failed to load favorite projects.'))
      },
    )
    return () => {
      alive = false
    }
  }, [projects, app.state, setFavoriteProjectIds, setNotice])

  useEffect(() => {
    let alive = true
    const generation = writeGenerationRef.current
    void Promise.all(
      PROJECT_LIST_SECTIONS.map(async (section) => {
        const value = await app.state.get(projectSectionCollapsedKey(section))
        return [section, value === 'true'] as const
      }),
    ).then(
      (entries) => {
        if (!alive || generation !== writeGenerationRef.current) return
        setCollapsedProjectSections(
          new Set(entries.filter(([, collapsed]) => collapsed).map(([section]) => section)),
        )
      },
      (error: unknown) => {
        if (alive) setNotice(errorMessage(error, 'Failed to load project list sections.'))
      },
    )
    return () => {
      alive = false
    }
  }, [app.state, setCollapsedProjectSections, setNotice])

  const toggleFavoriteProject = useCallback(
    (projectId: string): void => {
      writeGenerationRef.current += 1
      const favorite = !projectStore.getState().favoriteProjectIds.has(projectId)
      setFavoriteProjectIds((previous) => withMember(previous, projectId, favorite))
      app.state
        .set(projectFavoriteKey(projectId), favorite ? 'true' : 'false')
        .catch((error: unknown) => {
          setFavoriteProjectIds((current) =>
            current.has(projectId) === favorite
              ? withMember(current, projectId, !favorite)
              : current,
          )
          setNotice(errorMessage(error, 'Failed to update favorite projects.'))
        })
    },
    [app.state, projectStore, setFavoriteProjectIds, setNotice],
  )

  const toggleProjectSection = useCallback(
    (section: ProjectListSection): void => {
      writeGenerationRef.current += 1
      const collapsed = !projectStore.getState().collapsedProjectSections.has(section)
      setCollapsedProjectSections((previous) => withMember(previous, section, collapsed))
      app.state
        .set(projectSectionCollapsedKey(section), collapsed ? 'true' : 'false')
        .catch((error: unknown) => {
          setCollapsedProjectSections((current) =>
            current.has(section) === collapsed ? withMember(current, section, !collapsed) : current,
          )
          setNotice(errorMessage(error, 'Failed to save the project list section.'))
        })
    },
    [app.state, projectStore, setCollapsedProjectSections, setNotice],
  )

  return { toggleFavoriteProject, toggleProjectSection }
}

function withMember<T>(set: ReadonlySet<T>, member: T, present: boolean): ReadonlySet<T> {
  const next = new Set(set)
  if (present) next.add(member)
  else next.delete(member)
  return next
}
