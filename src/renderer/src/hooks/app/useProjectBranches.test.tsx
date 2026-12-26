import type { AppApi, GitBranches } from '@shared/ipc-contract'
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useProjectBranches } from './useProjectBranches'

// Spec left-panel, Project row: when branches are read, and what a failure leaves.
describe('useProjectBranches', () => {
  let visibility: DocumentVisibilityState = 'visible'
  beforeEach(() => {
    vi.useFakeTimers()
    visibility = 'visible'
    vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility)
  })
  afterEach(() => {
    cleanup()
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  const on = (branch: string): GitBranches => ({
    folder: '/app',
    worktrees: [{ path: '/app', branch }],
  })

  function setup(initial: string[], branches = vi.fn(async (id: string) => on(id))) {
    const app = { git: { branches } } as unknown as AppApi
    const hook = renderHook(({ ids }) => useProjectBranches(app, ids), {
      initialProps: { ids: initial },
    })
    const read = () => branches.mock.calls.splice(0).map(([id]) => id)
    return { hook, branches, read, settle: () => act(async () => undefined) }
  }

  it('reads added projects, then all of them on focus and every 30 seconds', async () => {
    const { hook, read, settle } = setup(['p1'])
    await settle()
    expect(read()).toEqual(['p1'])
    expect(hook.result.current).toEqual({ p1: on('p1') })
    hook.rerender({ ids: ['p1', 'p2'] })
    await settle()
    expect(read()).toEqual(['p2'])
    await act(async () => window.dispatchEvent(new Event('focus')))
    expect(read()).toEqual(['p1', 'p2'])
    await act(async () => vi.advanceTimersByTimeAsync(30_000))
    expect(read()).toEqual(['p1', 'p2'])
    hook.rerender({ ids: ['p2'] })
    await act(async () => window.dispatchEvent(new Event('focus')))
    expect(read()).toEqual(['p2'])
  })

  it('reads nothing while the window is hidden and catches up on focus', async () => {
    visibility = 'hidden'
    const { read, settle } = setup(['p1'])
    await settle()
    await act(async () => vi.advanceTimersByTimeAsync(60_000))
    expect(read()).toEqual([])
    visibility = 'visible'
    await act(async () => window.dispatchEvent(new Event('focus')))
    expect(read()).toEqual(['p1'])
  })

  it('runs one read of a project at a time and keeps it when the list changes', async () => {
    let finish: (value: GitBranches) => void = () => undefined
    const slow = vi.fn(
      (id: string) =>
        new Promise<GitBranches>((resolve) => {
          if (id === 'p1') finish = resolve
          else resolve(on(id))
        }),
    )
    const { hook, read, settle } = setup(['p1'], slow)
    await act(async () => window.dispatchEvent(new Event('focus')))
    hook.rerender({ ids: ['p1', 'p2'] })
    await settle()
    expect(read()).toEqual(['p1', 'p2'])
    await act(async () => finish(on('late')))
    expect(hook.result.current).toEqual({ p1: on('late'), p2: on('p2') })
  })

  it('drops a read that ends after its project left the list', async () => {
    let finish: (value: GitBranches) => void = () => undefined
    const slow = vi.fn(
      (id: string) =>
        new Promise<GitBranches>((resolve) => {
          if (id === 'p1') finish = resolve
          else resolve(on(id))
        }),
    )
    const { hook, settle } = setup(['p1', 'p2'], slow)
    hook.rerender({ ids: ['p2'] })
    await settle()
    await act(async () => finish(on('late')))
    expect(hook.result.current).toEqual({ p2: on('p2') })
  })

  it('removes the data of a project whose read fails, also without the channel', async () => {
    const { hook, branches, settle } = setup(['p1', 'p2'])
    await settle()
    branches.mockImplementation(async (id: string) => {
      if (id === 'p1') throw new Error('failed')
      return on(id)
    })
    await act(async () => window.dispatchEvent(new Event('focus')))
    expect(hook.result.current).toEqual({ p2: on('p2') })

    // A preload from before the channel existed.
    const old = renderHook(() => useProjectBranches({ git: {} } as unknown as AppApi, ['p1']))
    await settle()
    expect(old.result.current).toEqual({})
  })
})
