import { matchesResumeCandidateRef } from '@shared/contracts/resume-sources-contract'
import type { AppApi, ResumeSourceBinding, ResumeSourceDiscovery } from '@shared/ipc-contract'
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TEST_ID } from '../../lib/test-ids'
import { kanbanWorkItem } from '../../test/kanban-fixtures'
import { HandoffNotices, useHandoffAvailability } from './KanbanHandoffNotices'

afterEach(() => {
  cleanup()
})

describe('matchesResumeCandidateRef', () => {
  // One table for the ref-prefix rule: equality ignores case, a hyphen starts a
  // suffix, and a longer number or a non-prefix candidate never matches.
  it.each([
    ['NEKODE-2', 'nekode-2', true],
    ['nekode-2', 'NEKODE-2', true],
    ['NEKODE-2', 'nekode-2-stage-3', true],
    ['demo-1', 'DEMO-1-fix-bug', true],
    ['NEKODE-2', 'nekode-20', false],
    ['NEKODE-2', 'nekode-21-slug', false],
    ['NEKODE-2', 'old-nekode-2', false],
    ['NEKODE-2', 'prefix-nekode-2-notes', false],
    ['T-1', 'T-10', false],
    ['T-1', 'T-1', true],
  ] as Array<[string, string, boolean]>)(
    'matches ref %s against candidate %s -> %s',
    (ref, candidate, expected) => {
      expect(matchesResumeCandidateRef(ref, candidate)).toBe(expected)
    },
  )
})

describe('HandoffNotices', () => {
  it('offers Configure Resume, Retry, and named warnings by phase', () => {
    const onConfigureHandoffs = vi.fn()
    const onRetry = vi.fn()
    const { rerender, container } = render(
      <HandoffNotices
        phase="not-configured"
        error={null}
        warnings={[]}
        onConfigureHandoffs={onConfigureHandoffs}
        onRetry={onRetry}
      />,
    )
    expect(screen.getByTestId(TEST_ID.kanbanHandoffNotConfigured).textContent).toContain(
      'No work record source is configured for this project.',
    )
    fireEvent.click(screen.getByTestId(TEST_ID.kanbanHandoffConfigure))
    expect(onConfigureHandoffs).toHaveBeenCalledTimes(1)

    rerender(<HandoffNotices phase="error" error={null} warnings={[]} onRetry={onRetry} />)
    expect(screen.getByTestId(TEST_ID.kanbanHandoffError).textContent).toContain(
      'Failed to discover work records.',
    )
    fireEvent.click(screen.getByTestId(TEST_ID.kanbanHandoffRetry))
    expect(onRetry).toHaveBeenCalledTimes(1)

    rerender(
      <HandoffNotices
        phase="ready"
        error={null}
        warnings={[{ name: 'NK-1.md', path: 'h/NK-1.md', reason: 'Too large' }]}
        onRetry={onRetry}
      />,
    )
    expect(screen.getByTestId(TEST_ID.kanbanHandoffWarnings).textContent).toBe('NK-1.md: Too large')

    rerender(<HandoffNotices phase="ready" error={null} warnings={[]} onRetry={onRetry} />)
    expect(container.textContent).toBe('')
  })
})

describe('useHandoffAvailability', () => {
  it('marks only matching candidates available and coalesces an identical in-flight check', async () => {
    let resolveBinding!: (value: ResumeSourceBinding) => void
    let resolveDiscovery!: (value: ResumeSourceDiscovery) => void
    const binding = vi.fn(
      () =>
        new Promise<ResumeSourceBinding>((yes) => {
          resolveBinding = yes
        }),
    )
    const availability = vi.fn(
      () =>
        new Promise<ResumeSourceDiscovery>((yes) => {
          resolveDiscovery = yes
        }),
    )
    let _changeListener: ((event: unknown) => void) | undefined
    const onChanged = vi.fn((cb: (event: unknown) => void) => {
      _changeListener = cb
      return () => {
        _changeListener = undefined
      }
    })
    const app = {
      resumeSources: { binding, availability, onChanged },
    } as unknown as AppApi
    const { result } = renderHook(() => useHandoffAvailability(app, 'p1'))
    const items = [
      { itemId: 'id-NK-1', ref: 'NK-1' },
      { itemId: 'id-NK-2', ref: 'NK-2' },
    ]
    act(() => {
      void result.current.load(items)
      void result.current.load(items)
    })
    expect(binding).toHaveBeenCalledTimes(1)
    expect(binding).toHaveBeenCalledWith('p1')

    await act(async () => {
      resolveBinding({ projectId: 'p1', templateId: 'tmpl-1' })
    })

    expect(availability).toHaveBeenCalledTimes(1)
    expect(availability).toHaveBeenCalledWith('p1', expect.stringMatching(/^kanban-avail-/))

    await act(async () => {
      resolveDiscovery({
        projectId: 'p1',
        templateId: 'tmpl-1',
        revision: 1,
        candidates: [
          {
            token: 'tok-1',
            id: 'nk-1-notes',
            title: 'NK 1 notes',
            displayPath: 'h/nk-1-notes.md',
            modifiedAt: new Date(100).toISOString(),
          },
          {
            token: 'tok-2',
            id: 'nk-20',
            title: 'NK 20 other',
            displayPath: 'h/nk-20.md',
            modifiedAt: new Date(100).toISOString(),
          },
        ],
        rejections: [],
      })
    })
    expect(result.current.phase).toBe('ready')
    expect(result.current.itemResumable(kanbanWorkItem('NK-1', 'A', 's1'))).toBe(true)
    // NK-2 did not match nk-20
    expect(result.current.itemResumable(kanbanWorkItem('NK-2', 'B', 's1'))).toBe(false)

    act(() => {
      result.current.reset()
    })
    expect(result.current.phase).toBe('loading')
    expect(result.current.itemResumable(kanbanWorkItem('NK-1', 'A', 's1'))).toBe(false)
  })

  it('project-work-record.save and .none: a changed binding repeats the check for the shown items', async () => {
    let notify: () => void = () => undefined
    const binding = vi.fn().mockResolvedValue({ projectId: 'p1', templateId: 'tmpl-1' })
    const availability = vi.fn().mockResolvedValue({ candidates: [{ id: 'nk-1' }], rejections: [] })
    const app = {
      resumeSources: {
        binding,
        availability,
        onChanged: vi.fn((callback: () => void) => {
          notify = callback
          return () => undefined
        }),
      },
    } as unknown as AppApi
    const { result } = renderHook(() => useHandoffAvailability(app, 'p1'))
    await act(async () => notify())
    expect(binding).not.toHaveBeenCalled()
    await act(async () => {
      await result.current.load([{ itemId: 'id-NK-1', ref: 'NK-1' }])
    })
    const item = kanbanWorkItem('NK-1', 'A', 's1')
    expect(result.current.itemResumable(item)).toBe(true)

    binding.mockResolvedValue({ projectId: 'p1', templateId: null })
    await act(async () => notify())
    expect(result.current.phase).toBe('not-configured')
    expect(result.current.itemResumable(item)).toBe(false)

    binding.mockResolvedValue({ projectId: 'p1', templateId: 'tmpl-1' })
    await act(async () => notify())
    expect(result.current.itemResumable(item)).toBe(true)
  })

  it('sets not-configured when no template is bound', async () => {
    const binding = vi.fn().mockResolvedValue({ projectId: 'p1', templateId: null })
    const availability = vi.fn()
    const app = {
      resumeSources: { binding, availability, onChanged: vi.fn() },
    } as unknown as AppApi
    const { result } = renderHook(() => useHandoffAvailability(app, 'p1'))

    await act(async () => {
      await result.current.load([{ itemId: 'a', ref: 'A' }])
    })
    expect(result.current.phase).toBe('not-configured')
    expect(availability).not.toHaveBeenCalled()
  })

  it('reports the typed error and ignores a result that a reset made stale', async () => {
    const binding = vi.fn().mockResolvedValue({ projectId: 'p1', templateId: 'tmpl-1' })
    const availability = vi
      .fn()
      .mockRejectedValueOnce({ nekodeAppError: true, code: 'network', message: 'Offline' })
      .mockResolvedValueOnce({
        projectId: 'p1',
        templateId: 'tmpl-1',
        revision: 1,
        candidates: [],
        rejections: [],
      })
    const app = {
      resumeSources: { binding, availability, onChanged: vi.fn() },
    } as unknown as AppApi
    const { result } = renderHook(() => useHandoffAvailability(app, 'p1'))

    await act(async () => {
      await result.current.load([])
    })
    expect(result.current.phase).toBe('error')
    expect(result.current.error).toBe('Offline')

    let pending!: Promise<void>
    act(() => {
      pending = result.current.load([{ itemId: 'a', ref: 'A' }])
      result.current.reset()
    })
    await act(async () => {
      await pending
    })
    await waitFor(() => {
      expect(result.current.phase).toBe('loading')
    })
  })
})
