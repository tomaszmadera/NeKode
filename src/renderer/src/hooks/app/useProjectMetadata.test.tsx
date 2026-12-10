import type { ActionList } from '@shared/ipc-contract'
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import type React from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createProjectStore, ProjectStoreContext } from '../../stores/useProjectStore'
import { useActionsList, useProjectFavorites } from './useProjectMetadata'
import type { AppApi } from './useWorkspaceRuntime'

afterEach(cleanup)

function deferred<T>() {
  let resolve: (value: T) => void = () => undefined
  let reject: (error: unknown) => void = () => undefined
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function listOf(revision: number): ActionList {
  return { actions: [], files: [{ projectId: 'p1', state: 'ok', revision, message: null }] }
}

// Review R3-2: overlapping `actions:list` reloads (project-actions-file spec
// Behaviour 18) apply only the latest started one, whatever order they finish in.
describe('useActionsList', () => {
  function setup() {
    const older = deferred<ActionList>()
    const newer = deferred<ActionList>()
    const list = vi.fn().mockReturnValueOnce(older.promise).mockReturnValueOnce(newer.promise)
    let changed: () => void = () => undefined
    const app = {
      actions: {
        list,
        onChanged: (listener: () => void) => {
          changed = listener
          return () => undefined
        },
      },
    } as unknown as AppApi
    const setNotice = vi.fn()
    const hook = renderHook(() => useActionsList(app, setNotice))
    act(() => changed())
    expect(list).toHaveBeenCalledTimes(2)
    return { older, newer, setNotice, hook }
  }

  it('keeps the newer list when an older one finishes later', async () => {
    const { older, newer, hook } = setup()
    await act(async () => newer.resolve(listOf(2)))
    await act(async () => older.resolve(listOf(1)))
    expect(hook.result.current.actionFiles).toEqual(listOf(2).files)
  })

  it('shows no notice for an older list that fails after a newer one loaded', async () => {
    const { older, newer, setNotice, hook } = setup()
    await act(async () => newer.resolve(listOf(2)))
    await act(async () => older.reject(new Error('read failed')))
    expect(setNotice).not.toHaveBeenCalled()
    expect(hook.result.current.actionFiles).toEqual(listOf(2).files)
  })
})

// NEKODE-228: favorites and section collapse live in app_state per device.
describe('useProjectFavorites', () => {
  function setup(initial: Record<string, string>, options: { failSet?: boolean } = {}) {
    const values = new Map(Object.entries(initial))
    const get = vi.fn(async (key: string) => values.get(key) ?? null)
    const set = vi.fn(async (key: string, value: string) => {
      if (options.failSet) throw new Error('disk full')
      values.set(key, value)
    })
    const app = { state: { get, set } } as unknown as AppApi
    const store = createProjectStore()
    store.setState({
      projects: [
        { id: 'p1', name: 'One', path: '/one', runtimeLabel: null },
        { id: 'p2', name: 'Two', path: '/two', runtimeLabel: null },
      ],
    })
    const setNotice = vi.fn()
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <ProjectStoreContext.Provider value={store}>{children}</ProjectStoreContext.Provider>
    )
    const hook = renderHook(() => useProjectFavorites(app, setNotice), { wrapper })
    return { values, set, store, setNotice, hook }
  }

  it('loads stored favorites and collapsed sections', async () => {
    const { store } = setup({
      'project.favorite:p2': 'true',
      'project.favorite:p1': 'false',
      'projects.section.other.collapsed': 'true',
    })
    await waitFor(() => expect([...store.getState().favoriteProjectIds]).toEqual(['p2']))
    expect([...store.getState().collapsedProjectSections]).toEqual(['other'])
  })

  it('persists a favorite toggle and a section toggle', async () => {
    const { values, store, hook } = setup({})
    await waitFor(() => expect(hook.result.current).toBeDefined())
    await act(async () => hook.result.current.toggleFavoriteProject('p1'))
    expect(values.get('project.favorite:p1')).toBe('true')
    expect([...store.getState().favoriteProjectIds]).toEqual(['p1'])
    await act(async () => hook.result.current.toggleFavoriteProject('p1'))
    expect(values.get('project.favorite:p1')).toBe('false')
    expect(store.getState().favoriteProjectIds.size).toBe(0)
    await act(async () => hook.result.current.toggleProjectSection('favorites'))
    expect(values.get('projects.section.favorites.collapsed')).toBe('true')
    expect([...store.getState().collapsedProjectSections]).toEqual(['favorites'])
  })

  it('toggles twice on two quick clicks before the first write finishes', async () => {
    const { values, set, store, hook } = setup({})
    const pending = deferred<void>()
    set.mockImplementationOnce(async (key: string, value: string) => {
      await pending.promise
      values.set(key, value)
    })
    act(() => hook.result.current.toggleProjectSection('other'))
    expect([...store.getState().collapsedProjectSections]).toEqual(['other'])
    act(() => hook.result.current.toggleProjectSection('other'))
    expect(store.getState().collapsedProjectSections.size).toBe(0)
    await act(async () => pending.resolve())
    expect(set.mock.calls.map(([, value]) => value)).toEqual(['true', 'false'])
    expect(store.getState().collapsedProjectSections.size).toBe(0)
  })

  it('reports a failed write and restores the previous value', async () => {
    const { store, setNotice, hook } = setup({}, { failSet: true })
    await act(async () => hook.result.current.toggleFavoriteProject('p1'))
    expect(setNotice).toHaveBeenCalledWith('Failed to update favorite projects.')
    expect(store.getState().favoriteProjectIds.size).toBe(0)
  })
})
