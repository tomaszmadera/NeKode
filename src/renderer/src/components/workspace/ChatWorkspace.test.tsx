import type { DictationResult } from '@shared/contracts/dictation-contract'
import type { AppApi, ChatInfo, ProjectInfo } from '@shared/ipc-contract'
import { emptyGitWorktree } from '@shared/ipc-contract'
import type { RenderResult } from '@testing-library/react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from 'vitest'
import { DEFAULT_ATTENTION_SETTINGS } from '../../lib/attention-settings'
import { playAttentionChime } from '../../lib/chime'
import { DRAFT_STARTUP_FALLBACK_MS } from '../../lib/draft-paste-readiness'
import { TEST_ID, testIdFor } from '../../lib/test-ids'
import { createAppApiStub } from '../../test/app-api-stub'
import { createDictationApiStub } from '../../test/dictation-api-stub'
import { resetMockFitAddons } from '../../test/fit-addon-mock'
import { mockTerminalInstances, resetMockTerminals } from '../../test/xterm-mock'
import { ChatWorkspace } from './ChatWorkspace'

// Session-host tests with the app bridge and xterm.js mocked: chat selection
// opens the workspace, switching chats preserves sessions and scrollback
// (same chatId keeps its session handle), terminal exit closes the chat
// (dispose + chat-close hand-off, spec Behaviour 11) and failed spawns surface
// the spawn-error state with Retry (the only terminal overlay in this slice).

vi.mock('@xterm/xterm', () => import('../../test/xterm-mock'))
vi.mock('@xterm/addon-fit', () => import('../../test/fit-addon-mock'))
// The chime is stubbed at its module boundary: component tests assert call
// gating only; the real Web Audio path has no jsdom AudioContext (its guard
// behavior is covered in chime.test.ts).
vi.mock('../../lib/chime', () => ({ playAttentionChime: vi.fn() }))
// jsdom has no microphone: the workspace-owned dictation controller records
// through this stub take.
vi.mock('../../lib/dictation/recorder', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/dictation/recorder')>()),
  microphoneRecorder: {
    start: vi.fn(async () => ({
      discard: vi.fn(),
      stop: vi.fn(async () => ({ wav: new ArrayBuffer(8), noSpeech: false })),
    })),
  },
}))

const projectA: ProjectInfo = {
  id: 'p1',
  name: 'Demo',
  path: 'D:/code/demo',
  runtimeLabel: 'Node 24',
}
const chatOne: ChatInfo = { id: 't1', projectId: 'p1', name: 'First chat' }
const chatTwo: ChatInfo = { id: 't2', projectId: 'p1', name: 'Second chat' }

interface AppMockBundle {
  app: AppApi
  exitListenersByChat: Map<string, Set<(exitCode: number) => void>>
  emitExit: (chatId: string, exitCode: number) => void
  emitData: (chatId: string, data: string) => void
  countExitListeners: () => number
}

function createAppMock(): AppMockBundle {
  const exitListenersByChat = new Map<string, Set<(exitCode: number) => void>>()
  const dataListenersByChat = new Map<string, Set<(data: string) => void>>()
  const app: AppApi = {
    resumeSources: createAppApiStub().resumeSources,
    usage: createAppApiStub().usage,
    plugins: createAppApiStub().plugins,
    notifications: createAppApiStub().notifications,
    window: createAppApiStub().window,
    appUpdate: createAppApiStub().appUpdate,
    ai: createAppApiStub().ai,
    dictation: createDictationApiStub(),
    actions: {
      list: vi.fn().mockResolvedValue({ actions: [], files: [] }),
      create: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
      execute: vi.fn(),
      status: vi.fn(),
      trust: vi.fn(),
      moveToFile: vi.fn(),
      createFile: vi.fn(),
      onChanged: vi.fn(() => () => undefined),
    },
    projects: {
      wslDirectories: vi.fn(() => Promise.resolve([])),
      wslDistributions: vi.fn().mockResolvedValue([]),
      addWsl: vi.fn(),
      addSsh: vi.fn(),
      list: vi.fn().mockResolvedValue([projectA]),
      add: vi.fn().mockResolvedValue(null),
      remove: vi.fn().mockResolvedValue(undefined),
    },
    chats: {
      list: vi.fn().mockResolvedValue([chatOne, chatTwo]),
      create: vi.fn().mockResolvedValue(chatTwo),
      createWithAgent: vi.fn().mockResolvedValue(chatTwo),
      remove: vi.fn().mockResolvedValue(undefined),
      rename: vi.fn(),
      setHidden: vi.fn(),
      contextUsage: vi.fn().mockResolvedValue({}),
    },
    state: {
      get: vi.fn().mockResolvedValue(null),
      set: vi.fn().mockResolvedValue(undefined),
    },
    terminals: {
      create: vi.fn().mockImplementation((chatId: string) => Promise.resolve(chatId)),
      write: vi.fn().mockResolvedValue(undefined),
      resize: vi.fn().mockResolvedValue(undefined),
      shellName: vi.fn().mockResolvedValue('PowerShell'),
      commandState: vi.fn().mockResolvedValue('running'),
      shellList: vi.fn().mockResolvedValue([]),
      shellDetect: vi.fn().mockResolvedValue([{ id: 'default', label: 'PowerShell' }]),
      shellAddCustom: vi.fn().mockResolvedValue({ id: 'default', label: 'PowerShell' }),
      terminate: vi.fn().mockResolvedValue(undefined),
      pasteImage: vi.fn().mockResolvedValue('/home/u/.cache/nekode/paste/clip.png'),
      onData: vi.fn((chatId: string, cb: (data: string) => void) => {
        const listeners = dataListenersByChat.get(chatId) ?? new Set()
        listeners.add(cb)
        dataListenersByChat.set(chatId, listeners)
        return () => {
          listeners.delete(cb)
        }
      }),
      onExit: vi.fn((chatId: string, cb: (exitCode: number) => void) => {
        const listeners = exitListenersByChat.get(chatId) ?? new Set()
        listeners.add(cb)
        exitListenersByChat.set(chatId, listeners)
        return () => {
          listeners.delete(cb)
        }
      }),
    },
    git: {
      getStatus: vi
        .fn()
        .mockResolvedValue({ branch: 'main', dirty: false, worktree: emptyGitWorktree() }),
      fileStatuses: vi.fn().mockResolvedValue({}),
      fileChanges: vi.fn().mockResolvedValue({ kind: 'none' }),
      branches: vi.fn().mockResolvedValue({ folder: null, worktrees: [] }),
      sync: vi.fn().mockResolvedValue(undefined),
    },
    files: {
      list: vi.fn().mockResolvedValue([]),
      read: vi.fn().mockResolvedValue({ kind: 'text', content: '', language: null }),
      openHtml: vi.fn().mockResolvedValue(undefined),
      openExternal: vi.fn().mockResolvedValue(undefined),
      openRoot: vi.fn().mockResolvedValue(undefined),
      showInFolder: vi.fn().mockResolvedValue(undefined),
      trash: vi.fn().mockResolvedValue(undefined),
      openInWindow: vi.fn().mockResolvedValue(undefined),
      classifyTerminalLine: vi.fn().mockResolvedValue({ projectId: null, links: [] }),
      openHostPath: vi.fn().mockResolvedValue(undefined),
    },
    kanban: {
      adaptersList: vi.fn().mockResolvedValue([]),
      getConfig: vi.fn().mockResolvedValue({ adapterId: null, values: {}, secretKeys: [] }),
      setConfig: vi.fn().mockResolvedValue(undefined),
      test: vi.fn().mockResolvedValue(undefined),
      listBoard: vi.fn().mockResolvedValue({ states: [], items: [] }),
      createItem: vi.fn(),
      updateItem: vi.fn(),
      getItem: vi.fn(),
      getComments: vi.fn().mockResolvedValue([]),
      bindLocalFile: vi.fn().mockResolvedValue(undefined),
      skillPreview: vi.fn(),
      writeSkill: vi.fn().mockResolvedValue(undefined),
      launchTask: vi.fn(),
    },
    taskProgress: {
      adaptersList: vi.fn().mockResolvedValue({ adapters: [], warnings: [] }),
      getBinding: vi.fn().mockResolvedValue({ adapterId: null, config: {} }),
      saveBinding: vi.fn().mockResolvedValue(undefined),
      test: vi.fn(),
      observe: vi.fn().mockResolvedValue(undefined),
      get: vi.fn().mockResolvedValue(null),
      refresh: vi.fn().mockResolvedValue(true),
      onChanged: vi.fn(() => () => undefined),
    },
    agentProfiles: {
      get: vi.fn().mockResolvedValue({ defaultId: null, profiles: [] }),
      libraryGet: vi.fn().mockResolvedValue({ version: 1, profiles: [] }),
      templatesGet: vi.fn().mockResolvedValue([]),
      put: vi.fn().mockResolvedValue({ version: 1, profiles: [] }),
      delete: vi.fn().mockResolvedValue({ version: 1, profiles: [] }),
      selectionGet: vi.fn().mockResolvedValue({ version: 1, selectedIds: [], defaultId: null }),
      selectionSet: vi.fn().mockResolvedValue({ version: 1, selectedIds: [], defaultId: null }),
      assertRemovable: vi.fn().mockResolvedValue(undefined),
      testHeadless: vi.fn().mockResolvedValue({ text: 'OK' }),
    },
    dialogs: {
      pickDirectory: vi.fn().mockResolvedValue(null),
    },
  }
  return {
    app,
    exitListenersByChat,
    emitExit: (chatId, exitCode) => {
      for (const listener of [...(exitListenersByChat.get(chatId) ?? [])]) {
        listener(exitCode)
      }
    },
    emitData: (chatId, data) => {
      for (const listener of [...(dataListenersByChat.get(chatId) ?? [])]) {
        listener(data)
      }
    },
    countExitListeners: () => {
      let total = 0
      for (const listeners of exitListenersByChat.values()) {
        total += listeners.size
      }
      return total
    },
  }
}

function workspaceProps(
  bundle: AppMockBundle,
  options: {
    chatId: string | null
    selectionNonce: number
    chatsByProject?: Record<string, ChatInfo[]>
  },
) {
  return {
    app: bundle.app,
    projects: [projectA],
    chatsByProject: options.chatsByProject ?? { p1: [chatOne, chatTwo] },
    chatsLoaded: true,
    selectedProjectId: 'p1',
    selectedChatId: options.chatId,
    selectionNonce: options.selectionNonce,
    attention: {},
    onAttentionChange: vi.fn(),
    attentionSettings: DEFAULT_ATTENTION_SETTINGS,
    onChatClosed: vi.fn(),
    onStartNewChat: vi.fn(),
    onAddProject: vi.fn(),
  }
}

describe('ChatWorkspace session host', () => {
  beforeEach(() => {
    resetMockTerminals()
    resetMockFitAddons()
  })

  afterEach(() => {
    cleanup()
    vi.mocked(playAttentionChime).mockClear()
  })

  it('shows the welcome surface until a chat is selected, then opens the workspace', async () => {
    const bundle = createAppMock()
    const props = workspaceProps(bundle, { chatId: null, selectionNonce: 0 })
    const { rerender } = render(<ChatWorkspace {...props} />)
    expect(screen.getByTestId(TEST_ID.welcomeSurface)).toBeTruthy()
    expect(screen.queryByTestId(TEST_ID.chatWorkspace)).toBeNull()
    expect(bundle.app.terminals.create).not.toHaveBeenCalled()
    expect(screen.getByRole('heading').textContent).toBe('Welcome to NeKode')
    const newSessionButton = screen.getByRole('button', { name: 'New session' })
    expect(newSessionButton.textContent).toContain('Ctrl N')
    fireEvent.click(newSessionButton)
    expect(props.onStartNewChat).toHaveBeenCalledTimes(1)
    expect(props.onAddProject).not.toHaveBeenCalled()

    rerender(<ChatWorkspace {...workspaceProps(bundle, { chatId: 't1', selectionNonce: 1 })} />)
    expect(screen.queryByTestId(TEST_ID.welcomeSurface)).toBeNull()
    const workspace = screen.getByTestId(TEST_ID.chatWorkspace)
    // The chat name lives in the terminal-chat tab label (tab model); the
    // workspace itself hosts the terminal view.
    expect(workspace).toBeTruthy()
    await waitFor(() => expect(screen.getByTestId(testIdFor.terminalView('t1'))).toBeTruthy())
    await waitFor(() =>
      expect(bundle.app.terminals.create).toHaveBeenCalledWith('t1', 'D:/code/demo'),
    )
  })

  it('shows the Start new chat empty state when the project has no chats left', () => {
    const bundle = createAppMock()
    const props = workspaceProps(bundle, {
      chatId: null,
      selectionNonce: 0,
      chatsByProject: { p1: [] },
    })
    render(<ChatWorkspace {...props} />)
    expect(screen.getByTestId(TEST_ID.startNewChatState)).toBeTruthy()
    expect(screen.queryByTestId(TEST_ID.welcomeSurface)).toBeNull()

    fireEvent.click(screen.getByTestId(TEST_ID.startNewChatButton))
    expect(props.onStartNewChat).toHaveBeenCalledTimes(1)
  })

  it('preserves sessions across chat switches (same chatId keeps its session handle)', async () => {
    const bundle = createAppMock()
    const view = render(
      <ChatWorkspace {...workspaceProps(bundle, { chatId: 't1', selectionNonce: 1 })} />,
    )
    await waitFor(() => expect(bundle.app.terminals.create).toHaveBeenCalledTimes(1))
    const firstTerminal = mockTerminalInstances[0]
    expect(document.activeElement).toBe(firstTerminal.textarea)
    screen.getByTestId(TEST_ID.terminalPromptSend).focus()

    // Switch to chat two: its own lazy spawn; chat one stays alive and hidden.
    view.rerender(
      <ChatWorkspace {...workspaceProps(bundle, { chatId: 't2', selectionNonce: 2 })} />,
    )
    await waitFor(() => expect(bundle.app.terminals.create).toHaveBeenCalledTimes(2))
    expect(bundle.app.terminals.create).toHaveBeenLastCalledWith('t2', 'D:/code/demo')
    expect(firstTerminal.dispose).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(mockTerminalInstances[1].textarea)
    expect(screen.getByTestId(testIdFor.terminalView('t1')).style.display).toBe('none')
    expect(screen.getByTestId(testIdFor.terminalView('t2')).style.display).toBe('block')

    // Back to chat one: re-attach to the same session — no respawn, no
    // scrollback reset (the same xterm instance keeps its buffer).
    view.rerender(
      <ChatWorkspace {...workspaceProps(bundle, { chatId: 't1', selectionNonce: 3 })} />,
    )
    expect(bundle.app.terminals.create).toHaveBeenCalledTimes(2)
    expect(mockTerminalInstances).toHaveLength(2)
    expect(firstTerminal.dispose).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(firstTerminal.textarea)
    expect(screen.getByTestId(testIdFor.terminalView('t1')).style.display).toBe('block')

    // Background data keeps flowing into the hidden terminal's scrollback.
    act(() => {
      bundle.emitData('t1', 'background output')
    })
    expect(firstTerminal.written).toContain('background output')
  })

  it('session-titles: reports each terminal title under its chat id and clears it on unmount', async () => {
    const bundle = createAppMock()
    const onTerminalTitleChange = vi.fn()
    const view = render(
      <ChatWorkspace
        {...workspaceProps(bundle, { chatId: 't1', selectionNonce: 1 })}
        onTerminalTitleChange={onTerminalTitleChange}
      />,
    )
    await waitFor(() => expect(bundle.app.terminals.create).toHaveBeenCalledTimes(1))
    act(() => {
      bundle.emitData('t1', '\x1b]2;\u2802 Fix login bug\x07')
    })
    expect(onTerminalTitleChange).toHaveBeenCalledWith('t1', 'Fix login bug')
    view.unmount()
    expect(onTerminalTitleChange).toHaveBeenLastCalledWith('t1', '')
  })

  it('terminal exit disposes the view and hands the chat-close flow to the host', async () => {
    const bundle = createAppMock()
    const props = workspaceProps(bundle, { chatId: 't1', selectionNonce: 1 })
    render(<ChatWorkspace {...props} />)
    await waitFor(() => expect(bundle.app.terminals.create).toHaveBeenCalledTimes(1))
    const firstTerminal = mockTerminalInstances[0]

    act(() => {
      bundle.emitExit('t1', 3)
    })

    // Spec Behaviour 11: the terminal view is disposed (unsubscribed xterm)
    // and the host removes the chat from the tree and the database.
    await waitFor(() => expect(firstTerminal.dispose).toHaveBeenCalledTimes(1))
    expect(screen.queryByTestId(testIdFor.terminalView('t1'))).toBeNull()
    expect(props.onChatClosed).toHaveBeenCalledTimes(1)
    expect(props.onChatClosed).toHaveBeenCalledWith('t1')
    // Bridge subscriptions die with the view; no "session ended" state exists.
    expect(bundle.countExitListeners()).toBe(0)
    expect(screen.queryByTestId(TEST_ID.terminalSpawnError)).toBeNull()
  })

  it('restores a fresh session record and terminal view when onChatClosed reports removal failure', async () => {
    const bundle = createAppMock()
    const onChatClosed = vi.fn().mockResolvedValue(false)
    const props = workspaceProps(bundle, { chatId: 't1', selectionNonce: 1 })
    render(<ChatWorkspace {...props} onChatClosed={onChatClosed} />)
    await waitFor(() => expect(bundle.app.terminals.create).toHaveBeenCalledTimes(1))

    act(() => {
      bundle.emitExit('t1', 1)
    })

    await waitFor(() => expect(onChatClosed).toHaveBeenCalledWith('t1'))
    await waitFor(() => expect(screen.getByTestId(testIdFor.terminalView('t1'))).toBeTruthy())
    expect(bundle.app.terminals.create).toHaveBeenCalledTimes(2)
  })

  it('a duplicate exit event closes the chat exactly once', async () => {
    const bundle = createAppMock()
    const props = workspaceProps(bundle, { chatId: 't1', selectionNonce: 1 })
    render(<ChatWorkspace {...props} />)
    await waitFor(() => expect(bundle.app.terminals.create).toHaveBeenCalledTimes(1))

    act(() => {
      bundle.emitExit('t1', 0)
      bundle.emitExit('t1', 0)
    })
    expect(props.onChatClosed).toHaveBeenCalledTimes(1)
  })

  it('a background chat exit closes that chat without touching the viewed one', async () => {
    const bundle = createAppMock()
    const view = render(
      <ChatWorkspace {...workspaceProps(bundle, { chatId: 't1', selectionNonce: 1 })} />,
    )
    await waitFor(() => expect(bundle.app.terminals.create).toHaveBeenCalledTimes(1))
    view.rerender(
      <ChatWorkspace {...workspaceProps(bundle, { chatId: 't2', selectionNonce: 2 })} />,
    )
    await waitFor(() => expect(bundle.app.terminals.create).toHaveBeenCalledTimes(2))
    const viewedTerminal = mockTerminalInstances[1]

    act(() => {
      bundle.emitExit('t1', 3)
    })

    await waitFor(() => expect(screen.queryByTestId(testIdFor.terminalView('t1'))).toBeNull())
    expect(mockTerminalInstances[0].dispose).toHaveBeenCalledTimes(1)
    expect(viewedTerminal.dispose).not.toHaveBeenCalled()
    expect(screen.getByTestId(testIdFor.terminalView('t2'))).toBeTruthy()
  })

  it('a projects/chats reload never retries a failed spawn (explicit re-selection only)', async () => {
    const bundle = createAppMock()
    vi.mocked(bundle.app.terminals.create).mockRejectedValueOnce({
      nekodeAppError: true,
      code: 'not_found',
      message: 'The project directory does not exist.',
    })
    const view = render(
      <ChatWorkspace {...workspaceProps(bundle, { chatId: 't1', selectionNonce: 1 })} />,
    )
    await screen.findByTestId(TEST_ID.terminalSpawnError)

    // The spawn-error state survives the same refresh unaltered.
    view.rerender(
      <ChatWorkspace
        {...workspaceProps(bundle, { chatId: 't1', selectionNonce: 1 })}
        projects={[{ ...projectA }]}
        chatsByProject={{ p1: [{ ...chatOne }, { ...chatTwo }] }}
      />,
    )
    expect(bundle.app.terminals.create).toHaveBeenCalledTimes(1)
    expect(screen.getByTestId(TEST_ID.terminalSpawnError)).toBeTruthy()

    // Explicit re-selection retries the spawn.
    view.rerender(
      <ChatWorkspace {...workspaceProps(bundle, { chatId: 't1', selectionNonce: 2 })} />,
    )
    await waitFor(() => expect(bundle.app.terminals.create).toHaveBeenCalledTimes(2))
  })

  it('evicts session views for removed chats and disposes their xterm instances', async () => {
    const bundle = createAppMock()
    const view = render(
      <ChatWorkspace {...workspaceProps(bundle, { chatId: 't1', selectionNonce: 1 })} />,
    )
    await waitFor(() => expect(bundle.app.terminals.create).toHaveBeenCalledTimes(1))
    const firstTerminal = mockTerminalInstances[0]

    // The chat disappears from every project's chat list (project deletion
    // cascade): its view must unmount and tear down the xterm + subscriptions.
    view.rerender(
      <ChatWorkspace
        {...workspaceProps(bundle, { chatId: null, selectionNonce: 1 })}
        projects={[]}
        chatsByProject={{}}
        selectedProjectId={null}
      />,
    )
    expect(screen.queryByTestId(testIdFor.terminalView('t1'))).toBeNull()
    await waitFor(() => expect(firstTerminal.dispose).toHaveBeenCalledTimes(1))
    // Bridge subscriptions are torn down with the view (exit listeners gone).
    expect(bundle.countExitListeners()).toBe(0)
    act(() => {
      bundle.emitData('t1', 'after eviction')
    })
    expect(firstTerminal.written).not.toContain('after eviction')
  })

  it('reports a chat as failed on a spawn error and clears it on a successful retry', async () => {
    const bundle = createAppMock()
    vi.mocked(bundle.app.terminals.create).mockRejectedValueOnce(new Error('failed'))
    const publish = vi.fn()
    const props = {
      ...workspaceProps(bundle, { chatId: 't1', selectionNonce: 1 }),
      onFailedChatsChange: publish,
    }
    const view = render(<ChatWorkspace {...props} />)
    await screen.findByTestId(TEST_ID.terminalSpawnError)
    expect(publish.mock.calls).toEqual([[new Set(['t1'])]])

    // Opening another session changes no failed state, so nothing is reported.
    view.rerender(<ChatWorkspace {...props} selectedChatId="t2" selectionNonce={2} />)
    await waitFor(() => expect(bundle.app.terminals.create).toHaveBeenCalledTimes(2))
    expect(publish).toHaveBeenCalledTimes(1)

    // Selecting the failed chat again retries it.
    view.rerender(<ChatWorkspace {...props} selectionNonce={3} />)
    await waitFor(() => expect(bundle.app.terminals.create).toHaveBeenCalledTimes(3))
    expect(publish).toHaveBeenCalledTimes(2)
    expect(publish.mock.lastCall?.[0]).toEqual(new Set())
  })

  it('drops a removed chat from the failed chats', async () => {
    const bundle = createAppMock()
    vi.mocked(bundle.app.terminals.create).mockRejectedValueOnce(new Error('failed'))
    const publish = vi.fn()
    const props = {
      ...workspaceProps(bundle, { chatId: 't1', selectionNonce: 1 }),
      onFailedChatsChange: publish,
    }
    const view = render(<ChatWorkspace {...props} />)
    await screen.findByTestId(TEST_ID.terminalSpawnError)
    view.rerender(<ChatWorkspace {...props} selectedChatId={null} chatsByProject={{ p1: [] }} />)
    expect(publish.mock.lastCall?.[0]).toEqual(new Set())
  })

  it('surfaces the spawn-error state with a retry affordance', async () => {
    const bundle = createAppMock()
    vi.mocked(bundle.app.terminals.create)
      .mockRejectedValueOnce({
        nekodeAppError: true,
        code: 'not_found',
        message: 'The project directory does not exist.',
      })
      .mockImplementation((chatId: string) => Promise.resolve(chatId))

    const publish = vi.fn()
    render(
      <ChatWorkspace
        {...workspaceProps(bundle, { chatId: 't1', selectionNonce: 1 })}
        onFailedChatsChange={publish}
      />,
    )
    const errorState = await screen.findByTestId(TEST_ID.terminalSpawnError)
    expect(errorState.textContent).toContain('The project directory does not exist.')
    expect(publish.mock.calls).toEqual([[new Set(['t1'])]])

    fireEvent.click(screen.getByTestId(TEST_ID.terminalRetry))
    await waitFor(() => expect(bundle.app.terminals.create).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(screen.queryByTestId(TEST_ID.terminalSpawnError)).toBeNull())
    expect(publish).toHaveBeenCalledTimes(2)
    expect(publish.mock.lastCall?.[0]).toEqual(new Set())
  })

  it('a failed spawn never closes the chat (only terminal exit does)', async () => {
    const bundle = createAppMock()
    const props = workspaceProps(bundle, { chatId: 't1', selectionNonce: 1 })
    vi.mocked(bundle.app.terminals.create).mockRejectedValue({
      nekodeAppError: true,
      code: 'not_found',
      message: 'The project directory does not exist.',
    })
    render(<ChatWorkspace {...props} />)
    await screen.findByTestId(TEST_ID.terminalSpawnError)
    expect(props.onChatClosed).not.toHaveBeenCalled()
  })

  it('a failed close leaves the chat closable: a fresh session closes it again', async () => {
    const bundle = createAppMock()
    const props = workspaceProps(bundle, { chatId: 't1', selectionNonce: 1 })
    const view = render(<ChatWorkspace {...props} />)
    await waitFor(() => expect(bundle.app.terminals.create).toHaveBeenCalledTimes(1))

    // The host fails to remove the chat (chats.remove rejected), so the chat
    // stays in the tree — with this exit already handed to the host once.
    act(() => {
      bundle.emitExit('t1', 0)
    })
    expect(props.onChatClosed).toHaveBeenCalledTimes(1)

    // Re-selecting the chat opens a fresh session for it…
    view.rerender(<ChatWorkspace {...props} selectionNonce={2} />)
    await waitFor(() => expect(bundle.app.terminals.create).toHaveBeenCalledTimes(2))

    // …whose exit must close the chat: the stale close guard from the failed
    // attempt must not swallow it (the chat would be permanently un-closable).
    act(() => {
      bundle.emitExit('t1', 0)
    })
    expect(props.onChatClosed).toHaveBeenCalledTimes(2)
    expect(props.onChatClosed).toHaveBeenLastCalledWith('t1')
  })

  // --- Attention state (chat attention badge spec) --------------------------
  // The workspace owns signal/clear wiring for every mounted (hidden included)
  // chat view; the host renders the state. A fresh workspaceProps() carries
  // empty attention, so each test drives the state through a controlled
  // onAttentionChange spy and feeds it back on rerender.
  describe('chat attention', () => {
    async function renderTwoChatWorkspace(
      bundle: AppMockBundle,
      attentionSettings = DEFAULT_ATTENTION_SETTINGS,
    ): Promise<{
      view: RenderResult
      onAttentionChange: Mock<(attention: Record<string, { message: string | null }>) => void>
    }> {
      const onAttentionChange = vi.fn()
      const view = render(
        <ChatWorkspace
          {...workspaceProps(bundle, { chatId: 't1', selectionNonce: 1 })}
          attentionSettings={attentionSettings}
          onAttentionChange={onAttentionChange}
        />,
      )
      await waitFor(() => expect(bundle.app.terminals.create).toHaveBeenCalledTimes(1))
      // Select the second chat: the first stays mounted (hidden) and keeps
      // detecting — the retention contract this feature leans on.
      view.rerender(
        <ChatWorkspace
          {...workspaceProps(bundle, { chatId: 't2', selectionNonce: 2 })}
          attentionSettings={attentionSettings}
          onAttentionChange={onAttentionChange}
        />,
      )
      await waitFor(() => expect(bundle.app.terminals.create).toHaveBeenCalledTimes(2))
      return { view, onAttentionChange }
    }

    function rerenderWith(
      view: RenderResult,
      bundle: AppMockBundle,
      options: { chatId: string; selectionNonce: number; attention: Record<string, unknown> },
      onAttentionChange: Mock<(attention: Record<string, { message: string | null }>) => void>,
    ): void {
      view.rerender(
        <ChatWorkspace
          {...workspaceProps(bundle, {
            chatId: options.chatId,
            selectionNonce: options.selectionNonce,
          })}
          attention={options.attention as Record<string, { message: string | null }>}
          onAttentionChange={onAttentionChange}
        />,
      )
    }

    it('AC10 + AC9: a signal on a hidden chat marks exactly that chat', async () => {
      const bundle = createAppMock()
      const { onAttentionChange } = await renderTwoChatWorkspace(bundle)

      act(() => {
        bundle.emitData('t1', '\x07')
      })
      expect(onAttentionChange).toHaveBeenLastCalledWith({ t1: { message: null } })

      act(() => {
        bundle.emitData('t1', '\x1b]9;needs permission\x07')
      })
      // A newer OSC 9 message replaces the tooltip text (Edge cases).
      expect(onAttentionChange).toHaveBeenLastCalledWith({
        t1: { message: 'needs permission' },
      })
      // Never a second chat's entry: the key is the chat id only.
      expect(onAttentionChange).toHaveBeenLastCalledWith(
        expect.not.objectContaining({ t2: expect.anything() }),
      )
    })

    it('keeps both notifications and clears only the typed-in chat before rerender', async () => {
      const bundle = createAppMock()
      const { onAttentionChange } = await renderTwoChatWorkspace(bundle)

      act(() => {
        bundle.emitData('t1', '\x1b]9;turn complete\x07')
        bundle.emitData('t2', '\x07')
      })
      expect(onAttentionChange).toHaveBeenLastCalledWith({
        t1: { message: 'turn complete' },
        t2: { message: null },
      })

      act(() => mockTerminalInstances[1].emitInput('next'))
      expect(onAttentionChange).toHaveBeenLastCalledWith({ t1: { message: 'turn complete' } })
    })

    it('AC4 (attention-alert-settings): a signal on the selected chat marks it and chimes by default', async () => {
      const bundle = createAppMock()
      const { onAttentionChange } = await renderTwoChatWorkspace(bundle)

      act(() => {
        bundle.emitData('t2', '\x1b]9;while watched\x07')
      })
      // The active-indicator default is ON: the selected chat's signal sets
      // state so its row can show the indicator dot (spec Behaviour 3).
      expect(onAttentionChange).toHaveBeenLastCalledWith({
        t2: { message: 'while watched' },
      })
      expect(playAttentionChime).toHaveBeenCalledTimes(1)
    })

    it.each([
      [
        'AC3 (attention-alert-settings): active-indicator off suppresses the selected chat state, chime still fires',
        { ...DEFAULT_ATTENTION_SETTINGS, activeIndicator: false },
        't2',
        null,
        1,
      ],
      [
        'AC4 (attention-alert-settings): active chime off silences the selected chat, indicator still marks',
        { ...DEFAULT_ATTENTION_SETTINGS, activeChime: false },
        't2',
        { t2: { message: null } },
        0,
      ],
      [
        'AC5 (attention-alert-settings): background chime off silences hidden-chat signals, state still marks',
        { ...DEFAULT_ATTENTION_SETTINGS, chime: false },
        't1',
        { t1: { message: null } },
        0,
      ],
    ] as Array<
      [
        string,
        typeof DEFAULT_ATTENTION_SETTINGS,
        string,
        Record<string, { message: string | null }> | null,
        number,
      ]
    >)('%s', async (_name, settings, chatId, expectedMark, chimeTimes) => {
      const bundle = createAppMock()
      const { onAttentionChange } = await renderTwoChatWorkspace(bundle, settings)

      act(() => {
        bundle.emitData(chatId, '\x07')
      })
      if (expectedMark === null) {
        expect(onAttentionChange).toHaveBeenCalledTimes(0)
      } else {
        expect(onAttentionChange).toHaveBeenLastCalledWith(expectedMark)
      }
      if (chimeTimes === 0) {
        expect(playAttentionChime).not.toHaveBeenCalled()
      } else {
        expect(playAttentionChime).toHaveBeenCalledTimes(chimeTimes)
      }
    })

    it('AC6 (attention-alert-settings): clearing a badge never chimes', async () => {
      const bundle = createAppMock()
      const { view } = await renderTwoChatWorkspace(bundle)
      act(() => {
        bundle.emitData('t1', '\x07')
      })
      const chimesAfterSignal = vi.mocked(playAttentionChime).mock.calls.length
      expect(chimesAfterSignal).toBe(1)

      // Delivered input clears t1's state — and must not sound.
      rerenderWith(
        view,
        bundle,
        { chatId: 't2', selectionNonce: 2, attention: { t1: { message: null } } },
        vi.fn(),
      )
      const send = within(screen.getByTestId(testIdFor.terminalView('t1'))).getByTestId(
        TEST_ID.terminalPromptSend,
      )
      fireEvent.click(send)
      await waitFor(() => expect(bundle.app.terminals.write).toHaveBeenCalledWith('t1', '\r'))
      expect(vi.mocked(playAttentionChime).mock.calls.length).toBe(chimesAfterSignal)
    })

    it('AC6: submitting input to a badged chat clears its badge and writes the PTY', async () => {
      const bundle = createAppMock()
      const { view } = await renderTwoChatWorkspace(bundle)
      act(() => {
        bundle.emitData('t1', '\x07')
      })
      const writeSpy = vi.fn()
      rerenderWith(
        view,
        bundle,
        { chatId: 't2', selectionNonce: 2, attention: { t1: { message: null } } },
        writeSpy,
      )

      // The hidden chat's Send action delivers Enter to exactly that chat.
      const send = within(screen.getByTestId(testIdFor.terminalView('t1'))).getByTestId(
        TEST_ID.terminalPromptSend,
      )
      fireEvent.click(send)
      await waitFor(() => expect(bundle.app.terminals.write).toHaveBeenCalledWith('t1', '\r'))
      expect(writeSpy).toHaveBeenLastCalledWith({})
    })

    it('Behaviour 7: removing the chat removes its attention state with it', async () => {
      const bundle = createAppMock()
      const { view } = await renderTwoChatWorkspace(bundle)
      const state = { t1: { message: null } }

      const removeSpy = vi.fn()
      view.rerender(
        <ChatWorkspace
          {...workspaceProps(bundle, { chatId: 't2', selectionNonce: 2 })}
          chatsByProject={{ p1: [chatTwo] }}
          attention={state as Record<string, { message: string | null }>}
          onAttentionChange={removeSpy}
        />,
      )
      await waitFor(() => expect(removeSpy).toHaveBeenLastCalledWith({}))
    })
  })
})

describe('ChatWorkspace held task launch', () => {
  beforeEach(() => {
    resetMockTerminals()
    resetMockFitAddons()
  })

  afterEach(() => {
    cleanup()
  })

  it('does not spawn the project shell and retries the same attempt', async () => {
    const bundle = createAppMock()
    const retry = vi.fn()
    const publishFailed = vi.fn()
    const input = {
      projectId: 'p1',
      itemId: 'native-1',
      ref: 'NK-1',
      profileId: 'prof-1',
      attemptId: 'attempt-1',
      mode: 'start' as const,
    }
    const held = {
      t1: { message: 'Failed to start the terminal for this chat.', input },
    }
    const view = render(
      <ChatWorkspace
        {...workspaceProps(bundle, { chatId: 't1', selectionNonce: 1 })}
        heldLaunches={held}
        onRetryHeldLaunch={retry}
        onFailedChatsChange={publishFailed}
      />,
    )
    expect(await screen.findByTestId(TEST_ID.terminalSpawnError)).toBeTruthy()
    expect(bundle.app.terminals.create).not.toHaveBeenCalled()
    expect(publishFailed.mock.calls).toEqual([[new Set(['t1'])]])
    fireEvent.click(screen.getByTestId(TEST_ID.terminalRetry))
    expect(retry).toHaveBeenCalledWith('t1')
    expect(bundle.app.terminals.create).not.toHaveBeenCalled()

    view.rerender(
      <ChatWorkspace
        {...workspaceProps(bundle, { chatId: 't1', selectionNonce: 1 })}
        heldLaunches={{}}
        onRetryHeldLaunch={retry}
        onFailedChatsChange={publishFailed}
      />,
    )
    await waitFor(() => {
      expect(bundle.app.terminals.create).toHaveBeenCalledWith('t1', 'D:/code/demo')
    })
    expect(publishFailed).toHaveBeenCalledTimes(2)
    expect(publishFailed.mock.lastCall?.[0]).toEqual(new Set())
  })
})

describe('ChatWorkspace recent terminal output', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    resetMockTerminals()
    resetMockFitAddons()
  })
  afterEach(() => {
    cleanup()
    vi.useRealTimers()
  })

  it('discards activity on a held launch and starts its retry inactive', async () => {
    const bundle = createAppMock()
    const publish = vi.fn()
    const props = {
      ...workspaceProps(bundle, { chatId: 't1', selectionNonce: 1 }),
      onActivityChange: publish,
    }
    const view = render(<ChatWorkspace {...props} />)
    await act(async () => {})
    const oldOutput = vi.mocked(bundle.app.terminals.onData).mock.calls[0][1]
    act(() => bundle.emitData('t1', 'before hold'))
    act(() => vi.advanceTimersByTime(250))
    expect(publish.mock.lastCall?.[0]).toEqual(new Set(['t1']))
    view.rerender(
      <ChatWorkspace
        {...props}
        heldLaunches={{
          t1: {
            message: 'Launch failed',
            input: {
              projectId: 'p1',
              itemId: 'i1',
              ref: 'NK-1',
              profileId: 'prof',
              attemptId: 'try',
              mode: 'start',
            },
          },
        }}
      />,
    )
    expect(publish.mock.lastCall?.[0]).toEqual(new Set())
    act(() => oldOutput('after hold'))
    act(() => vi.advanceTimersByTime(250))
    expect(publish).toHaveBeenCalledTimes(2)
    view.rerender(<ChatWorkspace {...props} />)
    await act(async () => {})
    expect(bundle.app.terminals.create).toHaveBeenCalledTimes(2)
    act(() => oldOutput('old callback after retry'))
    act(() => vi.advanceTimersByTime(250))
    expect(publish).toHaveBeenCalledTimes(2)
    act(() => bundle.emitData('t1', 'fresh profile output'))
    act(() => vi.advanceTimersByTime(250))
    expect(publish.mock.lastCall?.[0]).toEqual(new Set(['t1']))
  })

  it('observes hidden output and preserves its deadline across selection and delivered input', async () => {
    const bundle = createAppMock()
    const publish = vi.fn()
    const props = {
      ...workspaceProps(bundle, { chatId: 't1', selectionNonce: 1 }),
      onActivityChange: publish,
    }
    const view = render(<ChatWorkspace {...props} />)
    await act(async () => {})
    view.rerender(<ChatWorkspace {...props} selectedChatId="t2" selectionNonce={2} />)
    await act(async () => {})
    act(() => bundle.emitData('t1', 'hidden'))
    act(() => vi.advanceTimersByTime(250))
    expect(publish.mock.lastCall?.[0]).toEqual(new Set(['t1']))
    expect(screen.getByTestId(testIdFor.terminalView('t1')).style.display).toBe('none')
    act(() => vi.advanceTimersByTime(299_250))
    view.rerender(<ChatWorkspace {...props} selectionNonce={3} />)
    act(() => mockTerminalInstances[0].emitInput('typed input'))
    expect(bundle.app.terminals.write).toHaveBeenCalledWith('t1', 'typed input')
    expect(publish).toHaveBeenCalledTimes(1)
    act(() => vi.advanceTimersByTime(500))
    expect(publish.mock.lastCall?.[0]).toEqual(new Set())
  })

  it('clears on exit, restores fresh after failed close, and rejects the old stream', async () => {
    const bundle = createAppMock()
    const publish = vi.fn()
    const props = {
      ...workspaceProps(bundle, { chatId: 't1', selectionNonce: 1 }),
      onActivityChange: publish,
      onChatClosed: vi.fn().mockResolvedValue(false),
    }
    const view = render(<ChatWorkspace {...props} />)
    await act(async () => {})
    const oldOutput = vi.mocked(bundle.app.terminals.onData).mock.calls[0][1]
    act(() => bundle.emitData('t1', 'output'))
    act(() => vi.advanceTimersByTime(250))
    expect(publish.mock.lastCall?.[0]).toEqual(new Set(['t1']))
    await act(async () => bundle.emitExit('t1', 0))
    expect(props.onChatClosed).toHaveBeenCalledWith('t1')
    expect(publish.mock.lastCall?.[0]).toEqual(new Set())
    expect(bundle.app.terminals.create).toHaveBeenCalledTimes(2)
    act(() => oldOutput('stale'))
    act(() => vi.advanceTimersByTime(250))
    expect(publish).toHaveBeenCalledTimes(2)
    act(() => bundle.emitData('t1', 'fresh'))
    act(() => vi.advanceTimersByTime(250))
    expect(publish.mock.lastCall?.[0]).toEqual(new Set(['t1']))
    view.unmount()
    act(() => oldOutput('after unmount'))
    expect(publish.mock.lastCall?.[0]).toEqual(new Set())
    expect(vi.getTimerCount()).toBe(0)
  })

  it('invalidates output after spawn failure and retry, then chat removal and reopen', async () => {
    const bundle = createAppMock()
    let rejectSpawn!: (error: Error) => void
    vi.mocked(bundle.app.terminals.create).mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          rejectSpawn = reject
        }),
    )
    const publish = vi.fn()
    const props = {
      ...workspaceProps(bundle, { chatId: 't1', selectionNonce: 1 }),
      onActivityChange: publish,
    }
    const view = render(<ChatWorkspace {...props} />)
    const oldOutput = vi.mocked(bundle.app.terminals.onData).mock.calls[0][1]
    act(() => bundle.emitData('t1', 'starting'))
    act(() => vi.advanceTimersByTime(250))
    await act(async () => rejectSpawn(new Error('failed')))
    expect(screen.getByTestId(TEST_ID.terminalSpawnError)).toBeTruthy()
    expect(publish.mock.lastCall?.[0]).toEqual(new Set())
    act(() => oldOutput('after failure'))
    act(() => vi.advanceTimersByTime(250))
    expect(publish).toHaveBeenCalledTimes(2)
    fireEvent.click(screen.getByTestId(TEST_ID.terminalRetry))
    await act(async () => {})
    act(() => bundle.emitData('t1', 'retried'))
    act(() => vi.advanceTimersByTime(250))
    expect(publish.mock.lastCall?.[0]).toEqual(new Set(['t1']))
    const retryOutput = vi.mocked(bundle.app.terminals.onData).mock.calls[1][1]
    view.rerender(<ChatWorkspace {...props} selectedChatId={null} chatsByProject={{ p1: [] }} />)
    expect(publish.mock.lastCall?.[0]).toEqual(new Set())
    view.rerender(<ChatWorkspace {...props} selectionNonce={2} />)
    await act(async () => {})
    act(() => {
      oldOutput('old')
      retryOutput('old retry')
    })
    act(() => vi.advanceTimersByTime(250))
    expect(publish).toHaveBeenCalledTimes(4)
    // The reopened view's shell never drew a prompt: its startup gate falls
    // back (NEKODE-220) and leaves no timer behind.
    act(() => vi.advanceTimersByTime(DRAFT_STARTUP_FALLBACK_MS))
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('ChatWorkspace dictation (AC-013)', () => {
  beforeEach(() => {
    resetMockTerminals()
    resetMockFitAddons()
  })

  afterEach(cleanup)

  /** Records and submits one take from chat t1, leaving it in transcription. */
  async function dictateInChatOne(bundle: AppMockBundle) {
    let emitResult!: (result: DictationResult) => void
    vi.mocked(bundle.app.dictation.onResult).mockImplementation((callback) => {
      emitResult = callback
      return () => undefined
    })
    vi.mocked(bundle.app.dictation.start).mockResolvedValue({ sessionId: 's1', error: null })
    vi.mocked(bundle.app.dictation.audio).mockResolvedValue(undefined)
    vi.mocked(bundle.app.dictation.cancel).mockResolvedValue(undefined)
    const view = render(
      <ChatWorkspace {...workspaceProps(bundle, { chatId: 't1', selectionNonce: 1 })} />,
    )
    await waitFor(() => expect(bundle.app.terminals.create).toHaveBeenCalledTimes(1))
    const button = within(screen.getByTestId(testIdFor.terminalView('t1'))).getByTestId(
      TEST_ID.terminalPromptDictation,
    )
    await act(async () => {
      fireEvent.click(button)
    })
    await waitFor(() => expect(button.textContent).toContain('Recording'))
    await act(async () => {
      fireEvent.click(button)
    })
    await waitFor(() => expect(bundle.app.dictation.audio).toHaveBeenCalledOnce())
    const result: DictationResult = {
      sessionId: 's1',
      chatId: 't1',
      outcome: 'success',
      text: 'git status',
      warning: null,
      error: null,
      retryable: false,
    }
    return { view, emit: () => act(() => emitResult(result)) }
  }

  it('keeps a take across a chat switch and offers it in the visible prompt', async () => {
    const bundle = createAppMock()
    const { view, emit } = await dictateInChatOne(bundle)

    view.rerender(
      <ChatWorkspace {...workspaceProps(bundle, { chatId: 't2', selectionNonce: 2 })} />,
    )
    await waitFor(() => expect(bundle.app.terminals.create).toHaveBeenCalledTimes(2))
    emit()

    expect(bundle.app.dictation.cancel).not.toHaveBeenCalled()
    expect(mockTerminalInstances[0].paste).not.toHaveBeenCalled()
    const visible = within(screen.getByTestId(testIdFor.terminalView('t2')))
    expect(visible.getByTestId('orphaned-transcript-banner').textContent).toContain(
      'Recovered transcript for First chat in Demo',
    )
    fireEvent.click(visible.getByTestId('insert-orphaned-transcript'))
    expect(mockTerminalInstances[1].paste).toHaveBeenCalledWith('git status')
    expect(screen.queryByTestId('orphaned-transcript-banner')).toBeNull()
  })

  // Spec session-titles Behaviour 11: the recovered-transcript label is the
  // tile's resolved label (manual name, then terminal title here).
  it.each([
    {
      source: 'manual name',
      chats: { p1: [{ ...chatOne, customName: 'Login work' }, chatTwo] },
      terminalTitle: () => 'vim notes.md',
      expected: 'Recovered transcript for Login work in Demo',
    },
    {
      source: 'terminal title',
      chats: { p1: [chatOne, chatTwo] },
      terminalTitle: (chatId: string) => (chatId === 't1' ? 'vim notes.md' : undefined),
      expected: 'Recovered transcript for vim notes.md in Demo',
    },
  ])(
    'labels a recovered transcript with the $source',
    async ({ chats, terminalTitle, expected }) => {
      const bundle = createAppMock()
      const { view, emit } = await dictateInChatOne(bundle)

      view.rerender(
        <ChatWorkspace
          {...workspaceProps(bundle, { chatId: 't2', selectionNonce: 2, chatsByProject: chats })}
          terminalTitle={terminalTitle}
        />,
      )
      await waitFor(() => expect(bundle.app.terminals.create).toHaveBeenCalledTimes(2))
      emit()

      const visible = within(screen.getByTestId(testIdFor.terminalView('t2')))
      expect(visible.getByTestId('orphaned-transcript-banner').textContent).toContain(expected)
    },
  )

  it('does not abort an in-flight take when its chat tab closes', async () => {
    const bundle = createAppMock()
    const { view, emit } = await dictateInChatOne(bundle)

    view.rerender(
      <ChatWorkspace
        {...workspaceProps(bundle, {
          chatId: 't2',
          selectionNonce: 2,
          chatsByProject: { p1: [chatTwo] },
        })}
      />,
    )
    await waitFor(() => expect(screen.queryByTestId(testIdFor.terminalView('t1'))).toBeNull())
    emit()

    expect(bundle.app.dictation.cancel).not.toHaveBeenCalled()
    const visible = within(screen.getByTestId(testIdFor.terminalView('t2')))
    expect(visible.getByTestId('orphaned-transcript-banner').textContent).toContain('git status')
  })

  it('keeps the recovered transcript banner visible when terminal actions are hidden (recovered-transcript.banner)', async () => {
    const bundle = createAppMock()
    const { view, emit } = await dictateInChatOne(bundle)

    view.rerender(
      <ChatWorkspace
        {...workspaceProps(bundle, { chatId: 't2', selectionNonce: 2 })}
        terminalActionsVisible={false}
      />,
    )
    await waitFor(() => expect(bundle.app.terminals.create).toHaveBeenCalledTimes(2))
    emit()

    const visible = within(screen.getByTestId(testIdFor.terminalView('t2')))
    expect(visible.getByTestId('orphaned-transcript-banner').textContent).toContain(
      'Recovered transcript for First chat in Demo',
    )
    expect(visible.queryByTestId(TEST_ID.terminalPromptSend)).toBeNull()
  })

  it('keeps the banner and notifies when inserting while the terminal session is still connecting (recovered-transcript.locked)', async () => {
    const bundle = createAppMock()
    let resolveSecondCreate: (() => void) | undefined
    let createCount = 0
    vi.mocked(bundle.app.terminals.create).mockImplementation(async (chatId) => {
      createCount += 1
      if (createCount === 2) {
        await new Promise<void>((resolve) => {
          resolveSecondCreate = resolve
        })
      }
      return chatId
    })
    const { view, emit } = await dictateInChatOne(bundle)

    view.rerender(
      <ChatWorkspace {...workspaceProps(bundle, { chatId: 't2', selectionNonce: 2 })} />,
    )
    await waitFor(() => expect(bundle.app.terminals.create).toHaveBeenCalledTimes(2))
    emit()

    const visible = within(screen.getByTestId(testIdFor.terminalView('t2')))
    fireEvent.click(visible.getByTestId('insert-orphaned-transcript'))

    expect(mockTerminalInstances[1].paste).not.toHaveBeenCalled()
    expect(visible.getByTestId('orphaned-transcript-banner')).toBeTruthy()
    expect(bundle.app.notifications.show).toHaveBeenCalledExactlyOnceWith({
      kind: 'info',
      title: 'Recovered transcript',
      message: 'Sign in or reconnect the session first. The transcript stays here.',
    })

    if (resolveSecondCreate) resolveSecondCreate()
    await waitFor(() => {
      fireEvent.click(visible.getByTestId('insert-orphaned-transcript'))
      expect(mockTerminalInstances[1].paste).toHaveBeenCalledWith('git status')
    })
    expect(screen.queryByTestId('orphaned-transcript-banner')).toBeNull()
  })
})
