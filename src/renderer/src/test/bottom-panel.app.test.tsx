import type { ChatInfo, ProjectInfo } from '@shared/ipc-contract'
import { APP_STATE_KEY, type AppApi } from '@shared/ipc-contract'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { App, TEST_ID, testIdFor } from '../App'
import { createAppApiStub as appApiStub } from './app-api-stub'
import { resetMockFitAddons } from './fit-addon-mock'
import { openProjectHome } from './open-project-home'
import { emitShellPrompt } from './shell-prompt'
import { mockTerminalInstances, resetMockTerminals } from './xterm-mock'

vi.mock('@xterm/xterm', () => import('./xterm-mock'))
vi.mock('@xterm/addon-fit', () => import('./fit-addon-mock'))
vi.mock('../components/files/MonacoPreview', () => ({
  MonacoPreview: ({ content, language }: { content: string; language: string | null }) => (
    <pre data-testid="file-preview-monaco" data-language={language ?? 'plaintext'}>
      {content}
    </pre>
  ),
}))

const projectA: ProjectInfo = {
  id: 'p1',
  name: 'Demo',
  path: 'D:/code/demo',
  runtimeLabel: 'Node 24',
}
const projectB: ProjectInfo = {
  id: 'p2',
  name: 'Plain',
  path: 'D:/code/plain',
  runtimeLabel: null,
}
const chatOne: ChatInfo = { id: 't1', projectId: 'p1', name: 'First chat' }

function createAppApiStub(): AppApi {
  // Divergence from the shared factory: chats.create stays unresolved here.
  const stub = appApiStub()
  return {
    ...stub,
    chats: { ...stub.chats, create: vi.fn() },
  }
}
function pressChord(init: KeyboardEventInit = {}): void {
  fireEvent.keyDown(window, {
    code: 'Backquote',
    ctrlKey: true,
    bubbles: true,
    cancelable: true,
    ...init,
  })
}

/** jsdom default: 1024 x 768. */
function setWindowSize(width: number, height: number): void {
  Object.assign(window, { innerWidth: width, innerHeight: height })
  act(() => {
    window.dispatchEvent(new Event('resize'))
  })
}

function bottomRegion(): HTMLElement {
  return screen.getByTestId(TEST_ID.bottomRegion)
}

describe('bottom auxiliary terminal panel', () => {
  let app: AppApi

  beforeEach(() => {
    app = createAppApiStub()
    resetMockTerminals()
    resetMockFitAddons()
  })

  afterEach(() => {
    vi.useRealTimers()
    cleanup()
    setWindowSize(1024, 768)
  })

  async function renderSelectedProject(): Promise<void> {
    vi.mocked(app.projects.list).mockResolvedValue([projectA, projectB])
    vi.mocked(app.chats.list).mockImplementation(async (projectId) =>
      projectId === 'p1' ? [chatOne] : [],
    )
    vi.mocked(app.state.get).mockImplementation(async (key) => {
      if (key === APP_STATE_KEY.selectedProjectId) return 'p1'
      if (key === APP_STATE_KEY.selectedChatId) return 't1'
      return null
    })
    render(<App app={app} />)
    await waitFor(() => expect(app.terminals.create).toHaveBeenCalledWith('t1', projectA.path))
  }

  it('toggles on Ctrl+Backquote without writing the chord, and ignores Shift and an open modal', async () => {
    await renderSelectedProject()
    expect(bottomRegion().style.display).toBe('none')

    pressChord()
    await waitFor(() => expect(bottomRegion().style.display).not.toBe('none'))
    expect(app.terminals.write).not.toHaveBeenCalled()
    expect(app.chats.create).not.toHaveBeenCalled()

    const terminal = mockTerminalInstances[0]
    expect(terminal).toBeDefined()
    const swallowed = terminal?.keyHandler?.(
      new KeyboardEvent('keydown', {
        code: 'Backquote',
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      }),
    )
    expect(swallowed).toBe(false)
    expect(app.terminals.write).not.toHaveBeenCalled()

    pressChord()
    expect(bottomRegion().style.display).toBe('none')

    pressChord({ shiftKey: true })
    expect(bottomRegion().style.display).toBe('none')
    pressChord({ altKey: true })
    expect(bottomRegion().style.display).toBe('none')

    fireEvent.click(screen.getByRole('button', { name: 'Project Settings' }))
    expect(screen.getByRole('dialog')).toBeTruthy()
    pressChord()
    expect(bottomRegion().style.display).toBe('none')
  })

  it('starts hidden, restores only an open flag of 1, and clamps the height', async () => {
    setWindowSize(1024, 1080)
    const store = new Map<string, string>([
      [APP_STATE_KEY.bottomRegionOpen, 'yes'],
      [APP_STATE_KEY.bottomRegionHeight, '9999'],
    ])
    vi.mocked(app.state.get).mockImplementation(async (key) => store.get(key) ?? null)
    const view = render(<App app={app} />)
    await waitFor(() => expect(app.state.get).toHaveBeenCalledWith(APP_STATE_KEY.bottomRegionOpen))
    expect(bottomRegion().style.display).toBe('none')
    expect(bottomRegion().style.height).toBe('560px')

    store.set(APP_STATE_KEY.bottomRegionOpen, '0')
    store.set(APP_STATE_KEY.bottomRegionHeight, '10')
    view.unmount()
    render(<App app={app} />)
    await waitFor(() => expect(bottomRegion().style.height).toBe('160px'))
    expect(bottomRegion().style.display).toBe('none')

    store.set(APP_STATE_KEY.bottomRegionOpen, '1')
    store.set(APP_STATE_KEY.bottomRegionHeight, '300')
    cleanup()
    render(<App app={app} />)
    await waitFor(() => expect(bottomRegion().style.display).not.toBe('none'))
    expect(bottomRegion().style.height).toBe('300px')
    expect(screen.getByTestId(TEST_ID.bottomEmpty)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'PowerShell' })).toBeNull()
  })

  // jsdom proves structural placement only: the panel host sits in the shell
  // DOM before the status bar. The visual claims of the original title (the
  // panel painted above the status bar, full width of the shell) have no
  // automated verification: no E2E harness exists.
  it('keeps the panel host in the shell DOM before the status bar', async () => {
    render(<App app={app} />)
    await waitFor(() => expect(app.projects.list).toHaveBeenCalled())
    const shell = screen.getByTestId(TEST_ID.appShell)
    const bottom = bottomRegion()
    const status = screen.getByTestId(TEST_ID.statusBar)
    expect(bottom.parentElement).toBe(status.parentElement)
    expect(bottom.parentElement?.parentElement).toBe(shell)
    expect(bottom.compareDocumentPosition(status) & Node.DOCUMENT_POSITION_FOLLOWING).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    )
  })

  it('focuses the bottom terminal on open and restores the previous focus on hide', async () => {
    await renderSelectedProject()
    const addProject = screen.getByTestId(TEST_ID.addProjectButton)
    addProject.focus()
    pressChord()
    await waitFor(() => {
      expect(document.activeElement?.getAttribute('data-testid') ?? '').toMatch(
        /^terminal-canvas-bottom:/,
      )
    })
    const disposed = mockTerminalInstances.filter((terminal) => terminal.disposed)
    expect(disposed).toEqual([])
    pressChord()
    await waitFor(() => expect(document.activeElement).toBe(addProject))
    expect(bottomRegion().style.display).toBe('none')
    expect(mockTerminalInstances.every((terminal) => !terminal.disposed)).toBe(true)
    expect(app.terminals.create).toHaveBeenCalledTimes(2)
    pressChord()
    await waitFor(() => expect(bottomRegion().style.display).not.toBe('none'))
    expect(app.terminals.create).toHaveBeenCalledTimes(2)
  })

  it('focuses the center surface when the previous focus element is gone', async () => {
    await renderSelectedProject()
    const orphan = document.createElement('button')
    document.body.appendChild(orphan)
    orphan.focus()
    pressChord()
    await waitFor(() => {
      expect(document.activeElement?.getAttribute('data-testid') ?? '').toMatch(
        /^terminal-canvas-bottom:/,
      )
    })
    orphan.remove()
    pressChord()
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByTestId(TEST_ID.centerSurface)),
    )
  })

  it('focuses the center surface when the saved focus is a chat terminal hidden by a file tab', async () => {
    await renderSelectedProject()
    const canvas = screen.getByTestId('terminal-canvas-t1')
    canvas.focus()
    expect(document.activeElement).toBe(canvas)

    pressChord()
    await waitFor(() => {
      expect(document.activeElement?.getAttribute('data-testid') ?? '').toMatch(
        /^terminal-canvas-bottom:/,
      )
    })

    vi.mocked(app.files.list).mockResolvedValue([
      { name: 'README.md', relativePath: 'README.md', kind: 'file' },
    ])
    vi.mocked(app.files.read).mockResolvedValue({
      kind: 'text',
      content: '# Demo',
      language: 'markdown',
    })
    fireEvent.click(screen.getByTestId(testIdFor.projectFiles('p1')))
    fireEvent.click(await screen.findByTestId(testIdFor.fileEntry('README.md')))
    await waitFor(() =>
      expect(screen.getByTestId(TEST_ID.chatSurfaceHost).style.display).toBe('none'),
    )
    // The selected chat terminal stays mounted and display:block; the host
    // above it is display:none. isConnected stays true.
    expect(canvas.isConnected).toBe(true)
    expect(canvas.style.display).not.toBe('none')

    const creates = vi.mocked(app.terminals.create).mock.calls.length
    pressChord()
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByTestId(TEST_ID.centerSurface)),
    )
    expect(bottomRegion().style.display).toBe('none')
    expect(app.terminals.terminate).not.toHaveBeenCalled()
    expect(vi.mocked(app.terminals.create).mock.calls.length).toBe(creates)
    expect(mockTerminalInstances.every((terminal) => !terminal.disposed)).toBe(true)
  })

  it('creates, switches, and closes tabs without listing them as chats', async () => {
    await renderSelectedProject()
    pressChord()
    const first = await screen.findByRole('button', { name: 'PowerShell' })
    expect(first.getAttribute('data-selected')).toBe('true')
    expect(app.chats.create).not.toHaveBeenCalled()
    expect(screen.queryByTestId(/^chat-row-bottom:/)).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'New terminal' }))
    fireEvent.click(screen.getByRole('button', { name: 'New terminal' }))
    await waitFor(() =>
      expect(screen.getAllByRole('button', { name: 'PowerShell' })).toHaveLength(3),
    )
    const ids = bottomTabIds()
    expect(ids).toHaveLength(3)
    expect(new Set(ids).size).toBe(3)
    for (const id of ids) {
      expect(id.startsWith('bottom:p1:')).toBe(true)
      expect(screen.queryByTestId(testIdFor.chatRow(id))).toBeNull()
    }

    fireEvent.click(labelButton(ids[1] ?? ''))
    expect(
      screen.getByTestId(testIdFor.bottomTab(ids[1] ?? '')).getAttribute('data-selected'),
    ).toBe('true')
    fireEvent.click(screen.getByTestId(testIdFor.bottomTabClose(ids[1] ?? '')))
    await waitFor(() => expect(screen.queryByTestId(testIdFor.bottomTab(ids[1] ?? ''))).toBeNull())
    expect(
      screen.getByTestId(testIdFor.bottomTab(ids[2] ?? '')).getAttribute('data-selected'),
    ).toBe('true')
    expect(screen.getByTestId(testIdFor.chatRow('t1')).getAttribute('data-selected')).toBe('true')
    expect(app.chats.remove).not.toHaveBeenCalled()

    fireEvent.click(screen.getByTestId(testIdFor.bottomTabClose(ids[2] ?? '')))
    await waitFor(() =>
      expect(
        screen.getByTestId(testIdFor.bottomTab(ids[0] ?? '')).getAttribute('data-selected'),
      ).toBe('true'),
    )
    fireEvent.click(screen.getByTestId(testIdFor.bottomTabClose(ids[0] ?? '')))
    expect(await screen.findByTestId(TEST_ID.bottomEmpty)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'New terminal' })).toBeTruthy()
    expect(bottomRegion().style.display).not.toBe('none')
    expect(screen.getByTestId(testIdFor.chatRow('t1')).getAttribute('data-selected')).toBe('true')
  })

  it('keeps each project tabs inside one run and drops them after a restarted state fixture', async () => {
    const store = new Map<string, string>([
      [APP_STATE_KEY.selectedProjectId, 'p1'],
      [APP_STATE_KEY.selectedChatId, 't1'],
    ])
    vi.mocked(app.projects.list).mockResolvedValue([projectA, projectB])
    vi.mocked(app.chats.list).mockImplementation(async (projectId) =>
      projectId === 'p1' ? [chatOne] : [],
    )
    vi.mocked(app.state.get).mockImplementation(async (key) => store.get(key) ?? null)
    vi.mocked(app.state.set).mockImplementation(async (key, value) => {
      store.set(key, value)
    })
    const view = render(<App app={app} />)
    await waitFor(() => expect(app.terminals.create).toHaveBeenCalledWith('t1', projectA.path))
    pressChord()
    await screen.findByRole('button', { name: 'PowerShell' })
    fireEvent.click(screen.getByRole('button', { name: 'New terminal' }))
    await waitFor(() =>
      expect(screen.getAllByRole('button', { name: 'PowerShell' })).toHaveLength(2),
    )
    const projectOneIds = bottomTabIds()
    openProjectHome(screen.getByTestId(testIdFor.projectSelect('p2')))
    await waitFor(() => expect(screen.queryByRole('button', { name: 'PowerShell' })).toBeNull())
    expect(screen.getByTestId(TEST_ID.bottomEmpty)).toBeTruthy()
    for (const id of projectOneIds) {
      expect(screen.getByTestId(testIdFor.bottomTerminal(id)).style.display).toBe('none')
    }
    expect(mockTerminalInstances.every((terminal) => !terminal.disposed)).toBe(true)

    fireEvent.click(screen.getByRole('button', { name: 'New terminal' }))
    await screen.findByRole('button', { name: 'PowerShell' })
    // The tab's create lands in its own effect after the tab renders, so
    // wait for it instead of reading the call list behind the DOM condition.
    await waitFor(() =>
      expect(bottomCreateIds(app).some((id) => id.startsWith('bottom:p2:'))).toBe(true),
    )
    const createsAfterSwitch = vi.mocked(app.terminals.create).mock.calls.length
    openProjectHome(screen.getByTestId(testIdFor.projectSelect('p1')))
    await waitFor(() =>
      expect(screen.getAllByRole('button', { name: 'PowerShell' })).toHaveLength(2),
    )
    expect(vi.mocked(app.terminals.create).mock.calls.length).toBe(createsAfterSwitch)
    expect(mockTerminalInstances.every((terminal) => !terminal.disposed)).toBe(true)

    view.unmount()
    render(<App app={app} />)
    await waitFor(() => expect(bottomRegion().style.display).not.toBe('none'))
    expect(screen.queryByRole('button', { name: 'PowerShell' })).toBeNull()
    expect(screen.getByTestId(TEST_ID.bottomEmpty)).toBeTruthy()
    expect(app.chats.remove).not.toHaveBeenCalled()
    expect(await screen.findByTestId(testIdFor.chatRow('t1'))).toBeTruthy()
  })

  it('removes only the exited bottom tab and leaves the chat', async () => {
    const exits = new Map<string, (code: number) => void>()
    vi.mocked(app.terminals.onExit).mockImplementation((id, listener) => {
      exits.set(id, listener)
      return () => {
        exits.delete(id)
      }
    })
    await renderSelectedProject()
    pressChord()
    await screen.findByRole('button', { name: 'PowerShell' })
    fireEvent.click(screen.getByRole('button', { name: 'New terminal' }))
    await waitFor(() =>
      expect(screen.getAllByRole('button', { name: 'PowerShell' })).toHaveLength(2),
    )
    const [first, second] = bottomTabIds()
    const exit = exits.get(first ?? '')
    expect(exit).toBeTypeOf('function')
    exit?.(0)
    await waitFor(() => expect(screen.queryByTestId(testIdFor.bottomTab(first ?? ''))).toBeNull())
    expect(screen.getByTestId(testIdFor.bottomTab(second ?? ''))).toBeTruthy()
    expect(screen.getByTestId(testIdFor.chatRow('t1'))).toBeTruthy()
    expect(app.chats.remove).not.toHaveBeenCalled()
  })

  function pressBottomKey(
    terminal: (typeof mockTerminalInstances)[number],
    init: KeyboardEventInit,
  ): boolean {
    const handler = terminal.keyHandler
    expect(handler).not.toBeNull()
    return (handler as (event: KeyboardEvent) => boolean)(
      new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }),
    )
  }

  function lastBottomTerminal(): (typeof mockTerminalInstances)[number] {
    // Creation order: the chat terminal mounts first, bottom tabs follow.
    return mockTerminalInstances[mockTerminalInstances.length - 1]
  }

  it('Ctrl+D on the last tab hides the panel (Behaviour 9, NEKODE-19)', async () => {
    await renderSelectedProject()
    pressChord()
    await screen.findByRole('button', { name: 'PowerShell' })
    // The panel's terminal is created by an effect that follows the toggle,
    // so the recorded call is awaited: reading the mock synchronously raced
    // that effect and failed only under full-suite load.
    let tabId: string | undefined
    await waitFor(() => {
      tabId = vi
        .mocked(app.terminals.create)
        .mock.calls.map(([id]) => id)
        .find((id) => id.startsWith('bottom:'))
      expect(tabId).toBeTypeOf('string')
    })
    // The xterm instance is constructed after create resolves, so wait for
    // it: lastBottomTerminal() otherwise returns the chat terminal.
    await waitFor(() => expect(mockTerminalInstances).toHaveLength(2))
    const terminal = lastBottomTerminal()
    await waitFor(() => expect(terminal.keyHandler).not.toBeNull())
    expect(bottomRegion().style.display).not.toBe('none')

    expect(pressBottomKey(terminal, { key: 'd', ctrlKey: true })).toBe(false)
    await waitFor(() => expect(bottomRegion().style.display).toBe('none'))
    expect(app.terminals.terminate).toHaveBeenCalledWith(tabId)
    expect(screen.queryByTestId(testIdFor.bottomTab(tabId ?? ''))).toBeNull()
    // The hide went through the toggle's persistence path (Behaviour 2).
    expect(app.state.set).toHaveBeenCalledWith(APP_STATE_KEY.bottomRegionOpen, '0')
    expect(screen.getByTestId(testIdFor.chatRow('t1'))).toBeTruthy()
  })

  it('Ctrl+D with a sibling tab left removes only that tab and keeps the panel open', async () => {
    await renderSelectedProject()
    pressChord()
    await screen.findByRole('button', { name: 'PowerShell' })
    fireEvent.click(screen.getByRole('button', { name: 'New terminal' }))
    await waitFor(() =>
      expect(screen.getAllByRole('button', { name: 'PowerShell' })).toHaveLength(2),
    )
    const [, second] = bottomTabIds()
    await waitFor(() => expect(mockTerminalInstances).toHaveLength(3))
    const terminal = lastBottomTerminal()
    await waitFor(() => expect(terminal.keyHandler).not.toBeNull())
    expect(pressBottomKey(terminal, { key: 'd', ctrlKey: true })).toBe(false)
    await waitFor(() => expect(screen.queryByTestId(testIdFor.bottomTab(second ?? ''))).toBeNull())
    expect(bottomRegion().style.display).not.toBe('none')
    expect(screen.getByTestId(testIdFor.bottomTab(bottomTabIds()[0] ?? ''))).toBeTruthy()
    expect(app.state.set).not.toHaveBeenCalledWith(APP_STATE_KEY.bottomRegionOpen, '0')
  })

  it('shows the empty-project notice and does not create a tab without a project', async () => {
    render(<App app={app} />)
    await waitFor(() => expect(app.projects.list).toHaveBeenCalled())
    pressChord()
    expect(bottomRegion().style.display).not.toBe('none')
    expect(app.terminals.shellName).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'New terminal' }))
    expect((await screen.findByTestId(TEST_ID.actionNotice)).textContent).toBe(
      'Select or add a project before starting a terminal.',
    )
    expect(screen.queryByRole('button', { name: 'PowerShell' })).toBeNull()
    expect(app.chats.create).not.toHaveBeenCalled()
    pressChord()
    expect(bottomRegion().style.display).toBe('none')
  })

  it('an executed bottom-terminal action opening the hidden panel restores the pre-open focus on hide', async () => {
    const action = {
      id: 'a1',
      source: 'database' as const,
      scope: 'project' as const,
      projectId: 'p1',
      title: 'Build',
      icon: null,
      group: null,
      command: 'pnpm test',
      cwd: 'D:/code/demo/app',
      runMode: 'bottom-terminal' as const,
      confirm: false,
      sortOrder: 0,
    }
    vi.mocked(app.actions.list).mockResolvedValue({ actions: [action], files: [] })
    vi.mocked(app.actions.execute).mockResolvedValue({
      status: 'success',
      exitCode: null,
      completedAt: '2026-09-27T15:00:00Z',
      error: null,
      bottomTabId: 'bottom:p1:tab-1',
      terminalCommand: 'pnpm test',
      terminalCwd: 'D:/code/demo/app',
    })
    await renderSelectedProject()
    // Focus an element that will survive the whole flow, run the action.
    const addProject = screen.getByTestId(TEST_ID.addProjectButton)
    addProject.focus()
    expect(document.activeElement).toBe(addProject)
    fireEvent.click(screen.getByRole('button', { name: 'Build' }))
    await waitFor(() =>
      expect(screen.getByTestId(testIdFor.bottomTab('bottom:p1:tab-1'))).toBeTruthy(),
    )
    expect(bottomRegion().style.display).not.toBe('none')

    // Hiding the panel must restore the element focused before the action
    // opened the hidden panel (Behaviour 4 on this path), not the center
    // surface fallback.
    pressChord()
    await waitFor(() => expect(bottomRegion().style.display).toBe('none'))
    await waitFor(() => expect(document.activeElement).toBe(addProject))
  })

  it('shows a spawn error and retries only that tab', async () => {
    vi.mocked(app.terminals.create).mockImplementation(async (id: string) => {
      if (id.startsWith('bottom:')) {
        throw {
          nekodeAppError: true,
          code: 'not_found',
          message:
            'The project directory does not exist. Terminal sessions need an existing project directory.',
        }
      }
      return id
    })
    await renderSelectedProject()
    pressChord()
    expect((await screen.findByTestId(TEST_ID.bottomTerminalError)).textContent).toContain(
      'The project directory does not exist.',
    )
    expect(
      vi.mocked(app.terminals.create).mock.calls.filter(([id]) => id.startsWith('bottom:')),
    ).toHaveLength(1)
    fireEvent.click(screen.getByTestId(TEST_ID.bottomTerminalRetry))
    await waitFor(() =>
      expect(
        vi.mocked(app.terminals.create).mock.calls.filter(([id]) => id.startsWith('bottom:')),
      ).toHaveLength(2),
    )
    expect(screen.getByTestId(testIdFor.chatRow('t1'))).toBeTruthy()
  })

  it('offers Project Settings on a terminal that did not start (bottom-terminal.error)', async () => {
    vi.mocked(app.terminals.create).mockImplementation(async (id: string) => {
      if (id.startsWith('bottom:')) throw new Error('no shell')
      return id
    })
    await renderSelectedProject()
    pressChord()
    fireEvent.click(await screen.findByTestId(TEST_ID.bottomTerminalSettings))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByRole('tab', { name: 'Shell' }).getAttribute('aria-selected')).toBe(
      'true',
    )
  })

  it('leaves focus on the status bar button after a mouse click only (bottom-terminal.focus-back)', async () => {
    await renderSelectedProject()
    const toggle = screen.getByTestId(TEST_ID.statusTerminalToggle)
    const addProject = screen.getByTestId(TEST_ID.addProjectButton)
    // `detail` is the click count of a mouse; Enter and Space give 0.
    const hideWith = async (detail: number): Promise<void> => {
      addProject.focus()
      pressChord()
      await waitFor(() => expect(bottomRegion().style.display).not.toBe('none'))
      toggle.focus()
      fireEvent.click(toggle, { detail })
      expect(bottomRegion().style.display).toBe('none')
      await act(async () => undefined)
    }
    await hideWith(1)
    expect(document.activeElement).toBe(toggle)
    await hideWith(0)
    expect(document.activeElement).toBe(addProject)
  })

  describe('height', () => {
    const handle = (): HTMLElement => screen.getByTestId(TEST_ID.bottomResizeHandle)
    const savedHeights = (): string[] =>
      vi
        .mocked(app.state.set)
        .mock.calls.filter(([key]) => key === APP_STATE_KEY.bottomRegionHeight)
        .map(([, value]) => value)

    it('starts at 220 px, or 160 px in a window up to 640 px wide (bottom-terminal.height)', async () => {
      await renderSelectedProject()
      expect(bottomRegion().style.height).toBe('220px')
      setWindowSize(640, 768)
      expect(bottomRegion().style.height).toBe('160px')
      setWindowSize(641, 768)
      expect(bottomRegion().style.height).toBe('220px')
      expect(savedHeights()).toEqual([])
    })

    it('returns to the initial height on a double click (bottom-terminal.resize)', async () => {
      await renderSelectedProject()
      fireEvent.keyDown(handle(), { key: 'ArrowUp' })
      expect(bottomRegion().style.height).toBe('236px')
      setWindowSize(640, 768)
      expect(bottomRegion().style.height).toBe('236px')
      fireEvent.doubleClick(handle())
      expect(bottomRegion().style.height).toBe('160px')
      expect(savedHeights()).toEqual(['236', ''])
    })

    it('is lower in a low window and keeps the set height (bottom-terminal.low-window)', async () => {
      setWindowSize(1024, 1080)
      vi.mocked(app.state.get).mockImplementation(async (key) =>
        key === APP_STATE_KEY.bottomRegionHeight ? '500' : null,
      )
      render(<App app={app} />)
      await waitFor(() => expect(bottomRegion().style.height).toBe('500px'))
      setWindowSize(1024, 700)
      expect(bottomRegion().style.height).toBe('300px')
      expect(handle().getAttribute('aria-valuemax')).toBe('300')
      setWindowSize(1024, 400)
      expect(bottomRegion().style.height).toBe('160px')
      setWindowSize(1024, 1080)
      expect(bottomRegion().style.height).toBe('500px')
      expect(savedHeights()).toEqual([])
    })
  })

  it('scrolls the tab list to the whole selected tab (bottom-terminal.current)', async () => {
    await renderSelectedProject()
    pressChord()
    await screen.findByRole('button', { name: 'PowerShell' })
    // jsdom has no layout: a 200 px list whose selected tab ends at 260 px.
    const rect = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: Element,
    ) {
      const list = this.getAttribute('data-testid') === TEST_ID.bottomTabList
      return (list ? { left: 0, right: 200 } : { left: 140, right: 260 }) as DOMRect
    })
    try {
      fireEvent.click(screen.getByRole('button', { name: 'New terminal' }))
      await waitFor(() => expect(screen.getByTestId(TEST_ID.bottomTabList).scrollLeft).toBe(60))
    } finally {
      rect.mockRestore()
    }
    expect(
      screen
        .getByTestId(TEST_ID.bottomTabList)
        .contains(screen.getByRole('button', { name: 'New terminal' })),
    ).toBe(false)
  })

  describe('a typed command (bottom-terminal.name, bottom-terminal.close-running)', () => {
    const stopped = (name: string) => ({
      kind: 'info',
      title: 'Bottom terminal',
      message: `${name} stopped: its terminal was closed.`,
    })

    async function openShell(baseline: 'idle' | 'running' = 'idle'): Promise<string> {
      vi.useFakeTimers({ shouldAdvanceTime: true })
      vi.mocked(app.terminals.commandState).mockResolvedValue(baseline)
      await renderSelectedProject()
      pressChord()
      await screen.findByRole('button', { name: 'PowerShell' })
      const tabId = bottomTabIds()[0] ?? ''
      drawRow('$ ')
      await emitShellPrompt(app, tabId)
      await waitFor(() => expect(app.terminals.commandState).toHaveBeenCalledWith(tabId))
      return tabId
    }

    function drawRow(row: string): void {
      const buffer = lastBottomTerminal().buffer.active
      buffer.rows = [row]
      buffer.cursorX = row.length
    }

    function submit(prompt: string, text: string): void {
      const terminal = lastBottomTerminal()
      drawRow(prompt)
      act(() => terminal.write(''))
      terminal.emitInput(text)
      drawRow(prompt + text)
      act(() => {
        pressBottomKey(terminal, { key: 'Enter' })
        terminal.emitInput('\r')
      })
    }

    const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))
    const name = (tabId: string) => screen.getByTestId(testIdFor.bottomTab(tabId)).textContent
    const answer = (state: 'idle' | 'running' | 'unknown') =>
      vi.mocked(app.terminals.commandState).mockResolvedValue(state)

    /** Idle as the line is typed, then still running when the check after Enter reads it. */
    function commandWillRun(): void {
      answer('running')
      vi.mocked(app.terminals.commandState).mockResolvedValueOnce('idle')
    }

    /** Leaves an alternate-buffer program with one key, then redraws the shell prompt. */
    function leaveAlternateProgram(terminal: ReturnType<typeof lastBottomTerminal>): void {
      terminal.buffer.active.type = 'alternate'
      terminal.buffer.active.rows = ['LESS']
      terminal.buffer.active.cursorX = 4
      act(() => terminal.write(''))
      act(() => terminal.emitInput('q'))
      terminal.buffer.active.type = 'normal'
      drawRow('$ ')
      act(() => terminal.write(''))
    }

    it('names the tab while the command runs, then after the shell again', async () => {
      const tabId = await openShell()
      commandWillRun()
      submit('$ ', 'npm run dev')
      expect(name(tabId)).toBe('PowerShell')
      await pass(1200)
      expect(name(tabId)).toBe('npm run dev')
      // Input for the running program is not a command.
      submit('> ', 'rs')
      await pass(1200)
      expect(name(tabId)).toBe('npm run dev')
      answer('idle')
      await pass(5000)
      expect(name(tabId)).toBe('PowerShell')
      const checks = vi.mocked(app.terminals.commandState).mock.calls.length
      await pass(20_000)
      expect(app.terminals.commandState).toHaveBeenCalledTimes(checks)
    })

    it('takes the next command when the shell was idle as its typing began', async () => {
      const tabId = await openShell()
      commandWillRun()
      submit('$ ', 'npm test')
      await pass(1200)
      vi.mocked(app.terminals.commandState).mockResolvedValueOnce('idle')
      submit('other $ ', 'npm run dev')
      await pass(1200)
      expect(name(tabId)).toBe('npm run dev')
    })

    it.each([
      ['a program in its first second', '>>> ', 500],
      ['a nested shell with the same prompt', '$ ', 3000],
    ])('keeps the name when a line goes to %s', async (_case, prompt, delay) => {
      const tabId = await openShell()
      commandWillRun()
      submit('$ ', 'python')
      await pass(delay)
      submit(prompt, 'dir')
      await pass(6500)
      expect(name(tabId)).toBe('python')
    })

    it('names the first command although the shell was busy when it started', async () => {
      const tabId = await openShell('running')
      vi.mocked(app.terminals.commandState).mockResolvedValueOnce('idle')
      submit('$ ', 'npm run dev')
      await pass(1200)
      expect(name(tabId)).toBe('npm run dev')
    })

    it.each([
      ['a short command', 'idle', 'idle'],
      ['a process out of sight', 'idle', 'unknown'],
      ['a shell that never looks idle', 'running', 'running'],
    ] as const)('keeps the shell name for %s', async (_case, baseline, state) => {
      const tabId = await openShell(baseline)
      answer(state)
      submit('$ ', 'ls')
      await pass(1200)
      expect(name(tabId)).toBe('PowerShell')
      fireEvent.click(screen.getByTestId(testIdFor.bottomTabClose(tabId)))
      await waitFor(() => expect(screen.queryByTestId(testIdFor.bottomTab(tabId))).toBeNull())
      expect(app.notifications.show).not.toHaveBeenCalled()
    })

    it('says that closing the tab stopped the command, once', async () => {
      const tabId = await openShell()
      commandWillRun()
      submit('$ ', 'npm run dev')
      await pass(1200)
      const close = screen.getByTestId(testIdFor.bottomTabClose(tabId))
      fireEvent.click(close)
      fireEvent.click(close)
      await waitFor(() =>
        expect(app.notifications.show).toHaveBeenCalledWith(stopped('npm run dev')),
      )
      expect(app.terminals.terminate).toHaveBeenCalledTimes(1)
      expect(app.notifications.show).toHaveBeenCalledTimes(1)
    })

    it('closes without a message when the command has just finished', async () => {
      const tabId = await openShell()
      commandWillRun()
      submit('$ ', 'npm test')
      await pass(1200)
      answer('idle')
      fireEvent.click(screen.getByTestId(testIdFor.bottomTabClose(tabId)))
      await waitFor(() => expect(app.terminals.terminate).toHaveBeenCalledWith(tabId))
      expect(app.notifications.show).not.toHaveBeenCalled()
    })

    it('waits at most 1 s for the check and cuts a long name to the message limit', async () => {
      const tabId = await openShell()
      commandWillRun()
      submit('$ ', 'x'.repeat(400))
      await pass(1200)
      vi.mocked(app.terminals.commandState).mockReturnValue(new Promise(() => undefined))
      fireEvent.click(screen.getByTestId(testIdFor.bottomTabClose(tabId)))
      await pass(1100)
      const message = vi.mocked(app.notifications.show).mock.calls[0]?.[0].message ?? ''
      expect(message).toHaveLength(300)
      expect(message).toMatch(/^x+… stopped: its terminal was closed\.$/)
    })

    it('keeps the tab and shows no message when closing fails', async () => {
      const tabId = await openShell()
      commandWillRun()
      submit('$ ', 'npm run dev')
      await pass(1200)
      vi.mocked(app.terminals.terminate).mockRejectedValue(new Error('denied'))
      fireEvent.click(screen.getByTestId(testIdFor.bottomTabClose(tabId)))
      await waitFor(() => expect(app.terminals.terminate).toHaveBeenCalled())
      expect(name(tabId)).toBe('npm run dev')
      expect(app.notifications.show).not.toHaveBeenCalled()
    })

    it('does not keep a short command name when Enter follows the next key at once', async () => {
      const tabId = await openShell()
      const pending: Array<(state: 'idle' | 'running' | 'unknown') => void> = []
      vi.mocked(app.terminals.commandState).mockImplementation(
        () =>
          new Promise((resolve) => {
            pending.push(resolve)
          }),
      )
      submit('$ ', 'echo hi')
      // The shell was idle as that short line began, so its name check is waiting.
      pending.shift()?.('idle')
      await pass(0)
      submit('$ ', 'Get-Date')
      // The read started by the first key of the new line answers only after
      // Enter, and it already sees that command.
      pending.shift()?.('running')
      await pass(0)
      await pass(1200)
      pending.shift()?.('running')
      await pass(0)
      expect(name(tabId)).toBe('PowerShell')
    })

    it('does not name the tab from text typed into a program the 1 s check missed', async () => {
      const tabId = await openShell()
      answer('idle')
      submit('$ ', 'Start-Sleep 3; python')
      await pass(1200)
      expect(name(tabId)).toBe('PowerShell')
      answer('running')
      submit('>>> ', 'print(1)')
      await pass(1200)
      expect(name(tabId)).toBe('PowerShell')
    })

    it('names the command typed after leaving an alternate-buffer program with one key', async () => {
      const tabId = await openShell()
      leaveAlternateProgram(lastBottomTerminal())
      commandWillRun()
      submit('$ ', 'npm run dev')
      await pass(1200)
      expect(name(tabId)).toBe('npm run dev')
      fireEvent.click(screen.getByTestId(testIdFor.bottomTabClose(tabId)))
      await waitFor(() =>
        expect(app.notifications.show).toHaveBeenCalledWith(stopped('npm run dev')),
      )
    })

    it('Ctrl+D still closes an empty line after leaving an alternate-buffer program', async () => {
      const tabId = await openShell()
      const terminal = lastBottomTerminal()
      await waitFor(() => expect(terminal.keyHandler).not.toBeNull())
      leaveAlternateProgram(terminal)
      expect(pressBottomKey(terminal, { key: 'd', ctrlKey: true })).toBe(false)
      await waitFor(() => expect(screen.queryByTestId(testIdFor.bottomTab(tabId))).toBeNull())
      expect(app.terminals.terminate).toHaveBeenCalledWith(tabId)
    })
  })

  it('fixed chat buttons still write only to the active chat', async () => {
    await renderSelectedProject()
    await waitFor(() =>
      expect((screen.getByRole('button', { name: 'Handoff' }) as HTMLButtonElement).disabled).toBe(
        false,
      ),
    )
    pressChord()
    await screen.findByRole('button', { name: 'PowerShell' })
    const bottom = within(bottomRegion())
    expect(bottom.queryByTestId(TEST_ID.terminalPromptSend)).toBeNull()
    expect(bottom.queryByTestId(TEST_ID.terminalPromptDictation)).toBeNull()
    for (const label of ['Handoff', 'Resume', 'Stop', 'Continue']) {
      fireEvent.click(screen.getByRole('button', { name: label }))
    }
    await waitFor(() => expect(app.terminals.write).toHaveBeenCalledTimes(4))
    expect(vi.mocked(app.terminals.write).mock.calls.every(([id]) => id === 't1')).toBe(true)
    expect(app.terminals.write).toHaveBeenCalledWith('t1', '\x03')
    expect(app.terminals.write).toHaveBeenCalledWith('t1', 'Continue')
    expect(app.terminals.write).toHaveBeenCalledWith('t1', '\r')
    expect(app.terminals.write).toHaveBeenCalledWith('t1', 'Write a handoff')
    await screen.findByTestId(TEST_ID.handoffPicker)
  })

  it('surfaces a rejected open-flag write and keeps the panel open', async () => {
    await renderSelectedProject()
    vi.mocked(app.state.set).mockImplementation(async (key: string) => {
      if (key === APP_STATE_KEY.bottomRegionOpen) {
        throw { nekodeAppError: true, code: 'sqlite', message: 'Database is locked.' }
      }
    })
    pressChord()
    expect(bottomRegion().style.display).not.toBe('none')
    expect((await screen.findByTestId(TEST_ID.actionNotice)).textContent).toContain(
      'Database is locked.',
    )
  })

  it('drops a removed project bottom tabs and does not remove chats', async () => {
    vi.mocked(app.projects.list).mockResolvedValue([projectA, projectB])
    vi.mocked(app.chats.list).mockImplementation(async (projectId) =>
      projectId === 'p1' ? [chatOne] : [],
    )
    vi.mocked(app.state.get).mockImplementation(async (key) => {
      if (key === APP_STATE_KEY.selectedProjectId) return 'p1'
      if (key === APP_STATE_KEY.selectedChatId) return 't1'
      return null
    })
    render(<App app={app} />)
    await waitFor(() => expect(app.terminals.create).toHaveBeenCalledWith('t1', projectA.path))
    pressChord()
    await screen.findByRole('button', { name: 'PowerShell' })
    const [tabId] = bottomTabIds()
    fireEvent.contextMenu(screen.getByTestId(testIdFor.projectRow('p1')))
    fireEvent.click(await screen.findByTestId(testIdFor.removeProject('p1')))
    await waitFor(() => expect(app.projects.remove).toHaveBeenCalledWith('p1'))
    await waitFor(() =>
      expect(screen.queryByTestId(testIdFor.bottomTerminal(tabId ?? ''))).toBeNull(),
    )
    expect(app.chats.remove).not.toHaveBeenCalled()
  })

  it('does not spawn a bottom terminal for a project removed while its shell name is loading', async () => {
    await renderSelectedProject()
    pressChord()
    await screen.findByRole('button', { name: 'PowerShell' })
    const [existingId] = bottomTabIds()
    expect(existingId).toBeTruthy()
    // The tab's create lands in its own effect after the tab renders.
    await waitFor(() => expect(bottomCreateIds(app)).toHaveLength(1))
    const createsBefore = bottomCreateIds(app)

    let resolveShell: (name: string) => void = () => undefined
    vi.mocked(app.terminals.shellName).mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveShell = resolve
        }),
    )
    let resolveRemove: () => void = () => undefined
    vi.mocked(app.projects.remove).mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveRemove = () => {
            resolve()
          }
        }),
    )

    const shellCalls = vi.mocked(app.terminals.shellName).mock.calls.length
    fireEvent.click(screen.getByRole('button', { name: 'New terminal' }))
    await waitFor(() =>
      expect(vi.mocked(app.terminals.shellName).mock.calls.length).toBe(shellCalls + 1),
    )
    fireEvent.contextMenu(screen.getByTestId(testIdFor.projectRow('p1')))
    fireEvent.click(await screen.findByTestId(testIdFor.removeProject('p1')))
    await waitFor(() => expect(app.projects.remove).toHaveBeenCalledWith('p1'))

    await act(async () => {
      resolveShell('PowerShell')
    })
    expect(screen.getAllByRole('button', { name: 'PowerShell' })).toHaveLength(1)
    expect(bottomCreateIds(app)).toEqual(createsBefore)

    await act(async () => {
      resolveRemove()
    })
    await waitFor(() =>
      expect(screen.queryByTestId(testIdFor.bottomTerminal(existingId ?? ''))).toBeNull(),
    )
    expect(screen.queryByRole('button', { name: 'PowerShell' })).toBeNull()
    expect(bottomCreateIds(app)).toEqual(createsBefore)
    expect(vi.mocked(app.terminals.terminate).mock.calls.map(([id]) => id)).toContain(existingId)
    const terminated = new Set(vi.mocked(app.terminals.terminate).mock.calls.map(([id]) => id))
    for (const id of bottomCreateIds(app)) {
      expect(terminated.has(id)).toBe(true)
    }
  })

  it('still opens a bottom terminal after project removal fails', async () => {
    await renderSelectedProject()
    vi.mocked(app.projects.remove).mockRejectedValue({
      nekodeAppError: true,
      code: 'sqlite',
      message: 'Database is locked.',
    })
    fireEvent.contextMenu(screen.getByTestId(testIdFor.projectRow('p1')))
    fireEvent.click(await screen.findByTestId(testIdFor.removeProject('p1')))
    expect((await screen.findByTestId(TEST_ID.actionNotice)).textContent).toContain(
      'Database is locked.',
    )
    pressChord()
    expect(await screen.findByRole('button', { name: 'PowerShell' })).toBeTruthy()
    // The tab's create lands in its own effect after the tab renders.
    await waitFor(() => expect(bottomCreateIds(app)).toHaveLength(1))
  })

  it('does not spawn a bottom terminal when an earlier removal fails and a later one succeeds', async () => {
    await renderSelectedProject()
    const removeCalls: Array<{ resolve: () => void; reject: (error: unknown) => void }> = []
    vi.mocked(app.projects.remove).mockImplementation(
      () =>
        new Promise((resolve, reject) => {
          removeCalls.push({ resolve, reject })
        }),
    )
    let resolveShell: (name: string) => void = () => undefined
    vi.mocked(app.terminals.shellName).mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveShell = resolve
        }),
    )

    fireEvent.contextMenu(screen.getByTestId(testIdFor.projectRow('p1')))
    fireEvent.click(await screen.findByTestId(testIdFor.removeProject('p1')))
    await waitFor(() => expect(removeCalls).toHaveLength(1))
    fireEvent.contextMenu(screen.getByTestId(testIdFor.projectRow('p1')))
    fireEvent.click(await screen.findByTestId(testIdFor.removeProject('p1')))
    await waitFor(() => expect(removeCalls).toHaveLength(2))

    const shellCalls = vi.mocked(app.terminals.shellName).mock.calls.length
    await act(async () => {
      removeCalls[0]?.reject({
        nekodeAppError: true,
        code: 'sqlite',
        message: 'Database is locked.',
      })
    })
    pressChord()
    await act(async () => {
      resolveShell('PowerShell')
    })
    expect(vi.mocked(app.terminals.shellName).mock.calls.length).toBe(shellCalls)
    expect(bottomCreateIds(app)).toEqual([])

    await act(async () => {
      removeCalls[1]?.resolve()
    })
    expect(bottomCreateIds(app)).toEqual([])
    expect(screen.queryByRole('button', { name: 'PowerShell' })).toBeNull()
  })
})

function bottomTabIds(): string[] {
  return screen.getAllByTestId(/^bottom-tab-bottom:/).map((element) => {
    const testId = element.getAttribute('data-testid') ?? ''
    return testId.slice('bottom-tab-'.length)
  })
}

function bottomCreateIds(app: AppApi): string[] {
  return vi
    .mocked(app.terminals.create)
    .mock.calls.map(([id]) => id)
    .filter((id) => id.startsWith('bottom:'))
}

function labelButton(tabId: string): HTMLElement {
  const tab = screen.getByTestId(testIdFor.bottomTab(tabId))
  const button = tab.querySelector('button')
  expect(button).toBeTruthy()
  return button as HTMLElement
}
