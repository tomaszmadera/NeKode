import type { ActionList } from '@shared/ipc-contract'
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useActionsList } from './useProjectMetadata'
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
