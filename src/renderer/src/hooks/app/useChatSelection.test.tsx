import type { ActionExecution, ChatInfo } from '@shared/ipc-contract'
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import type React from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AppStoresProvider } from '../../stores/AppStoresProvider'
import { useChatStore } from '../../stores/useChatStore'
import { useProjectStore } from '../../stores/useProjectStore'
import { useChatSelection } from './useChatSelection'
import { type AppApi, useWorkspaceRuntime, type WorkspaceRuntime } from './useWorkspaceRuntime'

afterEach(() => {
  cleanup()
  localStorage.clear()
})

function wrapper() {
  const app = { state: { get: vi.fn(async () => null), set: vi.fn(async () => undefined) } }
  return ({ children }: { children: React.ReactNode }) => (
    <AppStoresProvider app={app} reportError={vi.fn()}>
      {children}
    </AppStoresProvider>
  )
}

function createMockRuntime(loadChats = vi.fn().mockResolvedValue([])): WorkspaceRuntime {
  return {
    app: {
      state: { get: vi.fn().mockResolvedValue(null), set: vi.fn().mockResolvedValue(undefined) },
      chats: { list: vi.fn().mockResolvedValue([]), create: vi.fn(), close: vi.fn() },
    } as unknown as WorkspaceRuntime['app'],
    setNotice: vi.fn(),
    removedProjectIdsRef: { current: new Set() },
    removedChatIdsRef: { current: new Set() },
    projectRemovalsRef: { current: new Map() },
    chatsByProjectRef: { current: {} },
    selectionRef: { current: { projectId: null, chatId: null } },
    projectsRef: { current: [] },
    tabProjectIdRef: { current: null },
    pendingTerminalCommandsRef: { current: {} },
    pendingBottomCommandsRef: { current: {} },
    applyChatsUpdate: vi.fn(),
    addCreatedChat: vi.fn(),
    persistSelection: vi.fn().mockResolvedValue(undefined),
    loadChats,
  } as unknown as WorkspaceRuntime
}

describe('useChatSelection - handleToggleProject', () => {
  it('toggles expansion state and only triggers loadChats when expanding', async () => {
    const loadChats = vi.fn().mockResolvedValue([])
    const runtime = createMockRuntime(loadChats)
    const setTerminalCwds = vi.fn()

    const { result } = renderHook(
      () => ({
        selection: useChatSelection(runtime, setTerminalCwds),
        project: useProjectStore((state) => state),
      }),
      { wrapper: wrapper() },
    )

    expect(result.current.project.expandedProjectIds.has('p1')).toBe(false)

    // Expand p1
    act(() => {
      result.current.selection.handleToggleProject('p1')
    })

    expect(result.current.project.expandedProjectIds.has('p1')).toBe(true)
    expect(loadChats).toHaveBeenCalledTimes(1)
    expect(loadChats).toHaveBeenCalledWith('p1')

    // Collapse p1
    act(() => {
      result.current.selection.handleToggleProject('p1')
    })

    expect(result.current.project.expandedProjectIds.has('p1')).toBe(false)
    // loadChats is not called on collapse
    expect(loadChats).toHaveBeenCalledTimes(1)
  })

  it('correctly calculates next state inside updater on rapid consecutive calls', () => {
    const loadChats = vi.fn().mockResolvedValue([])
    const runtime = createMockRuntime(loadChats)
    const setTerminalCwds = vi.fn()

    const { result } = renderHook(
      () => ({
        selection: useChatSelection(runtime, setTerminalCwds),
        project: useProjectStore((state) => state),
      }),
      { wrapper: wrapper() },
    )

    // Rapid double toggle in the same act/tick
    act(() => {
      result.current.selection.handleToggleProject('p1')
      result.current.selection.handleToggleProject('p1')
    })

    // Expanded then collapsed -> should not be expanded
    expect(result.current.project.expandedProjectIds.has('p1')).toBe(false)
    // loadChats was triggered by the expanding invocation
    expect(loadChats).toHaveBeenCalledTimes(1)
  })
})

describe('useChatSelection - creating a chat in a project whose list was never loaded', () => {
  const stored: ChatInfo[] = [
    { id: 'c1', projectId: 'p1', name: 'First' },
    { id: 'c2', projectId: 'p1', name: 'Second' },
  ]
  const created: ChatInfo = { id: 'c3', projectId: 'p1', name: 'Created' }

  function renderSelection() {
    const setNotice = vi.fn()
    const chats = {
      list: vi.fn(async () => [...stored, created]),
      create: vi.fn(async () => created),
      createWithAgent: vi.fn(async () => created),
    }
    const app = {
      state: { get: vi.fn(async () => null), set: vi.fn(async () => undefined) },
      chats,
    } as unknown as AppApi
    const { result } = renderHook(
      () => {
        const runtime = useWorkspaceRuntime(app, setNotice)
        return {
          runtime,
          selection: useChatSelection(runtime, vi.fn()),
          chat: useChatStore((state) => state),
        }
      },
      { wrapper: wrapper() },
    )
    const ids = () => result.current.chat.chatsByProject.p1?.map((chat) => chat.id)
    return { result, chats, setNotice, ids }
  }
  type Selection = ReturnType<typeof useChatSelection>

  it.each<[string, (selection: Selection) => unknown]>([
    ['New Chat', (selection) => selection.handleCreateChat('p1')],
    ['the agent menu', (selection) => selection.handleCreateAgentChat('p1', 'profile')],
    ['a Kanban launch', (selection) => selection.adoptLaunchedChat('p1', created)],
    [
      'a new-terminal action',
      (selection) =>
        selection.handleNewTerminalAction({
          chat: created,
          terminalCommand: 'ls',
          terminalCwd: '/p1',
        } as ActionExecution),
    ],
  ])('%s keeps the earlier chats and puts the new one last', async (_name, create) => {
    const { result, ids } = renderSelection()

    await act(async () => {
      await create(result.current.selection)
    })

    await waitFor(() => expect(ids()).toEqual(['c1', 'c2', 'c3']))
    expect(result.current.chat.selectedChatId).toBe('c3')
    expect(result.current.chat.loadedChatProjectIds.has('p1')).toBe(true)
  })

  // task-launch.running opens the last session of the list as the latest one.
  it('keeps the creation order when a held launch is retried', async () => {
    const { result, ids } = renderSelection()
    act(() => result.current.selection.adoptLaunchedChat('p1', created))
    await waitFor(() => expect(ids()).toEqual(['c1', 'c2', 'c3']))
    act(() => result.current.selection.adoptLaunchedChat('p1', { ...stored[0], name: 'Retried' }))
    expect(ids()).toEqual(['c1', 'c2', 'c3'])
    expect(result.current.chat.chatsByProject.p1?.[0]?.name).toBe('Retried')
  })

  it('does not revive a chat closed while the list was loading', async () => {
    const { result, chats, ids } = renderSelection()
    let resolveList: (list: ChatInfo[]) => void = () => {}
    chats.list.mockReturnValue(
      new Promise((resolve) => {
        resolveList = resolve
      }),
    )

    act(() => result.current.selection.adoptLaunchedChat('p1', created))
    act(() => {
      result.current.runtime.removedChatIdsRef.current.add('c3')
      result.current.runtime.applyChatsUpdate(() => ({ p1: [] }))
    })
    await act(async () => resolveList([...stored, created]))

    expect(ids()).toEqual(['c1', 'c2'])
  })

  it('keeps the new chat and reports the error when the list cannot be read', async () => {
    const { result, chats, setNotice, ids } = renderSelection()
    chats.list.mockRejectedValue(new Error('database is locked'))

    await act(async () => {
      await result.current.selection.handleCreateChat('p1')
    })

    expect(ids()).toEqual(['c3'])
    expect(setNotice).toHaveBeenLastCalledWith('Failed to load chats.')
  })
})

describe('useChatSelection - switching past hidden chats', () => {
  const chat = (id: string, projectId: string, hidden = false): ChatInfo => ({
    id,
    projectId,
    name: id,
    ...(hidden ? { hidden: true } : {}),
  })

  it.each([
    ['skips a hidden chat forward, across projects', 'a1', 1, 'b1'],
    ['skips a hidden chat backward, across projects', 'b1', -1, 'a1'],
    ['wraps past a hidden last chat', 'b1', 1, 'a1'],
    ['goes forward from the place of an open hidden chat', 'a2', 1, 'b1'],
    ['goes backward from the place of an open hidden chat', 'a2', -1, 'a1'],
    ['starts with the last visible chat backward without a selection', null, -1, 'b1'],
  ] as const)('%s', (_name, current, direction, expected) => {
    const runtime = createMockRuntime()
    runtime.projectsRef.current = [{ id: 'a' }, { id: 'b' }] as typeof runtime.projectsRef.current
    runtime.chatsByProjectRef.current = {
      a: [chat('a1', 'a'), chat('a2', 'a', true)],
      b: [chat('b1', 'b'), chat('b2', 'b', true)],
    }
    runtime.selectionRef.current = { projectId: 'a', chatId: current }
    const { result } = renderHook(() => useChatSelection(runtime, vi.fn()), { wrapper: wrapper() })
    act(() => result.current.handleSwitchChat(direction))
    expect(runtime.persistSelection).toHaveBeenCalledWith(expected.slice(0, 1), expected)
  })

  it('does nothing without another visible chat', () => {
    const runtime = createMockRuntime()
    runtime.projectsRef.current = [{ id: 'a' }] as typeof runtime.projectsRef.current
    runtime.chatsByProjectRef.current = { a: [chat('a1', 'a'), chat('a2', 'a', true)] }
    runtime.selectionRef.current = { projectId: 'a', chatId: 'a1' }
    const { result } = renderHook(() => useChatSelection(runtime, vi.fn()), { wrapper: wrapper() })
    act(() => result.current.handleSwitchChat(1))
    expect(runtime.persistSelection).not.toHaveBeenCalled()
  })
})
