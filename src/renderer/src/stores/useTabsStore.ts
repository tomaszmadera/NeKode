import { createContext, useContext } from 'react'
import { useStore } from 'zustand'
import { createStore } from 'zustand/vanilla'
import type { FileTextInfo } from '../components/files/file-changes'
import type { FileViewMode } from '../components/files/markdown-path'
import { emptyTabsSession, type ProjectTabsSession } from '../components/tabs/tabs-session'

// Center tab-strip state for this app session only. None of it is ever
// persisted: the per-project tab sessions (center-layout-tabs-actions spec
// Behaviour 3-5), the chosen view of a file (user decision 2026-10-06), what
// its preview reports, and the wrapping of long lines (project-files-view spec
// Behaviours 26 and 30).
interface TabsState {
  tabsByProject: Record<string, ProjectTabsSession>
  markdownViewByKey: Record<string, FileViewMode>
  /** Open files that show text; a file without a text preview has no entry. */
  fileTextByKey: Record<string, FileTextInfo>
  /** One choice for every file (project-files-view spec Behaviour 30). */
  wrapFileLines: boolean
}

interface TabsActions {
  /** Applies a pure tabs-session reducer to one project's session (created on first use). */
  updateTabsSession: (
    projectId: string,
    updater: (session: ProjectTabsSession) => ProjectTabsSession,
  ) => void
  /** Drops a removed project's session; a missing session changes nothing. */
  dropProject: (projectId: string) => void
  setMarkdownView: (key: string, mode: FileViewMode) => void
  setFileText: (key: string, info: FileTextInfo | null) => void
  toggleWrapFileLines: () => void
}

export type TabsStore = TabsState & TabsActions

function initialState(): TabsState {
  return { tabsByProject: {}, markdownViewByKey: {}, fileTextByKey: {}, wrapFileLines: false }
}

export function createTabsStore() {
  return createStore<TabsStore>()((set) => ({
    ...initialState(),
    updateTabsSession: (projectId, updater) =>
      set((state) => ({
        tabsByProject: {
          ...state.tabsByProject,
          [projectId]: updater(state.tabsByProject[projectId] ?? emptyTabsSession()),
        },
      })),
    dropProject: (projectId) =>
      set((state) => {
        if (!(projectId in state.tabsByProject)) return state
        const tabsByProject = { ...state.tabsByProject }
        delete tabsByProject[projectId]
        return { tabsByProject }
      }),
    setMarkdownView: (key, mode) =>
      set((state) =>
        state.markdownViewByKey[key] === mode
          ? state
          : { markdownViewByKey: { ...state.markdownViewByKey, [key]: mode } },
      ),
    setFileText: (key, info) =>
      set((state) => {
        if (info !== null) return { fileTextByKey: { ...state.fileTextByKey, [key]: info } }
        if (!(key in state.fileTextByKey)) return state
        const fileTextByKey = { ...state.fileTextByKey }
        delete fileTextByKey[key]
        return { fileTextByKey }
      }),
    toggleWrapFileLines: () => set((state) => ({ wrapFileLines: !state.wrapFileLines })),
  }))
}

export type TabsStoreApi = ReturnType<typeof createTabsStore>
export const TabsStoreContext = createContext<TabsStoreApi | null>(null)

export function useTabsStore<T>(selector: (state: TabsStore) => T): T {
  const store = useContext(TabsStoreContext)
  if (store === null) throw new Error('useTabsStore requires AppStoresProvider.')
  return useStore(store, selector)
}
