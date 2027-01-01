import type { AppApi } from '@shared/ipc-contract'
import { emptyGitWorktree } from '@shared/ipc-contract'
import type { ClassifiedLine } from '@shared/terminal-file-link'
import { PASTE_IMAGE_MAX_BYTES } from '@shared/terminal-image-paste'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { Unicode11Addon } from '@xterm/addon-unicode11'
import type { ILink, ITerminalOptions } from '@xterm/xterm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { terminalClipboardFor } from '../../lib/terminal-clipboard-registry'
import { TEST_ID } from '../../lib/test-ids'
import { createAppApiStub } from '../../test/app-api-stub'
import { createDictationApiStub } from '../../test/dictation-api-stub'
import { mockFitAddonInstances, resetMockFitAddons } from '../../test/fit-addon-mock'
import {
  MockBuffer,
  mockTerminalInstances,
  resetMockTerminals,
  setMockScreenHeight,
} from '../../test/xterm-mock'
import { ChatTerminal, PASTE_ERROR_NOTICE_MS } from './ChatTerminal'
import { registerTerminalFileLinks } from './terminal-file-links'

// xterm.js is mocked at the module boundary (no real canvas in jsdom); these
// tests assert NeKode's own wiring: mount → attach → lazy spawn, data/write/exit
// routing, fit on open and resize, and dispose-on-detach — plus the Ctrl+D
// gate, which judges emptiness VISUALLY from the mocked xterm buffer (the
// tests narrate what the shell echo draws).

vi.mock('@xterm/xterm', () => import('../../test/xterm-mock'))
vi.mock('@xterm/addon-fit', () => import('../../test/fit-addon-mock'))

interface AppMockBundle {
  app: AppApi
  emitData: (data: string) => void
  emitExit: (exitCode: number) => void
  dataUnsubscribes: Array<() => void>
  exitUnsubscribes: Array<() => void>
}

function createAppMock(options: { createError?: unknown } = {}): AppMockBundle {
  const dataListeners = new Set<(data: string) => void>()
  const exitListeners = new Set<(exitCode: number) => void>()
  const dataUnsubscribes: Array<() => void> = []
  const exitUnsubscribes: Array<() => void> = []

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
      list: vi.fn().mockResolvedValue([]),
      add: vi.fn().mockResolvedValue(null),
      remove: vi.fn().mockResolvedValue(undefined),
    },
    chats: {
      list: vi.fn().mockResolvedValue([]),
      create: vi.fn().mockResolvedValue({ id: 't1', projectId: 'p1', name: 'n' }),
      createWithAgent: vi.fn().mockResolvedValue({ id: 't1', projectId: 'p1', name: 'n' }),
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
      create: options.createError
        ? vi.fn().mockRejectedValue(options.createError)
        : vi.fn().mockResolvedValue('t1'),
      write: vi.fn().mockResolvedValue(undefined),
      resize: vi.fn().mockResolvedValue(undefined),
      shellName: vi.fn().mockResolvedValue('PowerShell'),
      commandState: vi.fn().mockResolvedValue('running'),
      shellList: vi.fn().mockResolvedValue([]),
      shellDetect: vi.fn().mockResolvedValue([{ id: 'default', label: 'PowerShell' }]),
      shellAddCustom: vi.fn().mockResolvedValue({ id: 'default', label: 'PowerShell' }),
      terminate: vi.fn().mockResolvedValue(undefined),
      pasteImage: vi.fn().mockResolvedValue('/home/u/.cache/nekode/paste/clip.png'),
      onData: vi.fn((_chatId: string, cb: (data: string) => void) => {
        dataListeners.add(cb)
        const unsubscribe = () => {
          dataListeners.delete(cb)
          dataUnsubscribes.push(unsubscribe)
        }
        return unsubscribe
      }),
      onExit: vi.fn((_chatId: string, cb: (exitCode: number) => void) => {
        exitListeners.add(cb)
        const unsubscribe = () => {
          exitListeners.delete(cb)
          exitUnsubscribes.push(unsubscribe)
        }
        return unsubscribe
      }),
    },
    git: {
      getStatus: vi
        .fn()
        .mockResolvedValue({ branch: null, dirty: false, worktree: emptyGitWorktree() }),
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
      put: vi.fn().mockResolvedValue({ defaultId: null, profiles: [] }),
      delete: vi.fn().mockResolvedValue({ defaultId: null, profiles: [] }),
    } as unknown as AppApi['agentProfiles'],
    dialogs: {
      pickDirectory: vi.fn().mockResolvedValue(null),
    },
  }

  return {
    app,
    emitData: (data) => {
      for (const listener of [...dataListeners]) {
        listener(data)
      }
    },
    emitExit: (exitCode) => {
      for (const listener of [...exitListeners]) {
        listener(exitCode)
      }
    },
    dataUnsubscribes,
    exitUnsubscribes,
  }
}

describe('ChatTerminal lifecycle', () => {
  it('passes the complete OSC 8 link to Electron only after confirmation', () => {
    const { app } = createAppMock()
    const url = 'https://example.com/authorize?scope=one%20two&state=fixture'
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true)
    const open = vi.spyOn(window, 'open').mockReturnValue(null)

    render(
      <ChatTerminal
        app={app}
        chatId="t1"
        cwd="D:/code/demo"
        visible
        onExit={() => undefined}
        onSpawnError={() => undefined}
      />,
    )

    try {
      const { linkHandler } = mockTerminalInstances[0].options as ITerminalOptions
      expect(linkHandler).toBeDefined()
      const click = new MouseEvent('click')
      const range = { start: { x: 1, y: 1 }, end: { x: 12, y: 1 } }
      linkHandler?.activate(click, url, range)
      expect(confirm).toHaveBeenCalledWith(expect.stringContaining(url))
      expect(open).not.toHaveBeenCalled()

      linkHandler?.activate(click, url, range)
      expect(open).toHaveBeenCalledExactlyOnceWith(url, '_blank', 'noopener,noreferrer')
    } finally {
      confirm.mockRestore()
      open.mockRestore()
    }
  })

  it('links one file across a soft wrap only after main confirms it', async () => {
    const { app } = createAppMock()
    const confirm = vi.spyOn(window, 'confirm')
    let finish!: (value: ClassifiedLine) => void
    vi.mocked(app.files.classifyTerminalLine).mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve
      }),
    )
    render(
      <ChatTerminal
        app={app}
        chatId="t1"
        cwd="D:/repo"
        projectId="p1"
        visible
        onExit={() => undefined}
        onSpawnError={() => undefined}
      />,
    )
    const terminal = mockTerminalInstances[0]
    terminal.cols = 8
    terminal.buffer.active.rows = ['D:/repo/', 'a.md:7:2']
    const starts = vi.fn<(links: ILink[] | undefined) => void>()
    terminal.linkProvider?.provideLinks(2, starts)
    expect(starts).toHaveBeenCalledExactlyOnceWith(undefined)
    expect(app.files.classifyTerminalLine).not.toHaveBeenCalled()

    terminal.buffer.active.wrappedRows.add(1)
    const links = vi.fn<(links: ILink[] | undefined) => void>()
    terminal.linkProvider?.provideLinks(2, links)
    expect(links).not.toHaveBeenCalled()
    expect(app.files.classifyTerminalLine).toHaveBeenCalledExactlyOnceWith(
      'p1',
      'D:/repo/a.md:7:2',
      undefined,
    )
    finish({
      projectId: 'p1',
      links: [
        {
          start: 0,
          end: 16,
          text: 'D:/repo/a.md:7:2',
          disposition: 'inside',
          relativePath: 'a.md',
          canonicalPath: 'D:/repo/a.md',
          position: { line: 7, column: 2 },
        },
      ],
    })
    await waitFor(() => expect(links).toHaveBeenCalledTimes(1))
    const link = links.mock.calls[0][0]?.[0]
    expect(link?.range).toEqual({ start: { x: 1, y: 1 }, end: { x: 8, y: 2 } })
    link?.activate(new MouseEvent('click'), link.text)
    expect(app.files.openInWindow).toHaveBeenCalledExactlyOnceWith('p1', 'a.md', {
      line: 7,
      column: 2,
    })
    expect(confirm).not.toHaveBeenCalled()
    terminal.linkProvider?.provideLinks(1, vi.fn())
    expect(app.files.classifyTerminalLine).toHaveBeenCalledTimes(1)
    confirm.mockRestore()
  })

  it('confirms an outside terminal file and reports a failed open', async () => {
    const { app } = createAppMock()
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true)
    const notice = vi.fn()
    const path = 'D:/outside.txt'
    vi.mocked(app.files.classifyTerminalLine).mockResolvedValueOnce({
      projectId: 'p1',
      links: [
        {
          start: 0,
          end: path.length,
          text: path,
          disposition: 'outside',
          relativePath: null,
          canonicalPath: path,
          position: null,
        },
      ],
    })
    vi.mocked(app.files.openHostPath).mockRejectedValueOnce(new Error('OS open failed'))
    render(
      <ChatTerminal
        app={app}
        chatId="t1"
        cwd="D:/repo"
        projectId="p1"
        visible
        onFileLinkError={notice}
        onExit={() => undefined}
        onSpawnError={() => undefined}
      />,
    )
    const terminal = mockTerminalInstances[0]
    terminal.buffer.active.rows = [path]
    const links = vi.fn<(links: ILink[] | undefined) => void>()
    terminal.linkProvider?.provideLinks(1, links)
    await waitFor(() => expect(links).toHaveBeenCalledTimes(1))
    const link = links.mock.calls[0][0]?.[0]
    const click = new MouseEvent('click')
    link?.activate(click, link.text)
    expect(app.files.openHostPath).not.toHaveBeenCalled()
    link?.activate(click, link.text)
    expect(confirm).toHaveBeenLastCalledWith(expect.stringContaining(path))
    expect(app.files.openHostPath).toHaveBeenCalledExactlyOnceWith('p1', path)
    await waitFor(() =>
      expect(notice).toHaveBeenCalledWith('Failed to open the file in a new window.'),
    )
    confirm.mockRestore()
  })

  it('opens a project HTML link directly through the OS by default', async () => {
    const { app } = createAppMock()
    const path = 'D:/repo/index.html'
    vi.mocked(app.files.classifyTerminalLine).mockResolvedValueOnce({
      projectId: 'p1',
      links: [
        {
          start: 0,
          end: path.length,
          text: path,
          disposition: 'inside',
          relativePath: 'index.html',
          canonicalPath: path,
          position: null,
        },
      ],
    })
    render(
      <ChatTerminal
        app={app}
        chatId="t1"
        cwd="D:/repo"
        projectId="p1"
        visible
        onExit={() => undefined}
        onSpawnError={() => undefined}
      />,
    )
    const terminal = mockTerminalInstances[0]
    terminal.buffer.active.rows = [path]
    const links = vi.fn<(links: ILink[] | undefined) => void>()
    terminal.linkProvider?.provideLinks(1, links)
    await waitFor(() => expect(links).toHaveBeenCalledTimes(1))
    links.mock.calls[0][0]?.[0]?.activate(new MouseEvent('click'), path)
    expect(app.files.openHtml).toHaveBeenCalledExactlyOnceWith('p1', 'index.html')
    expect(app.files.openInWindow).not.toHaveBeenCalled()
  })

  it('links a confirmed OSC 8 file across a soft wrap and uses the full label position', async () => {
    const { app } = createAppMock()
    const confirm = vi.spyOn(window, 'confirm')
    const open = vi.spyOn(window, 'open')
    const url = 'file:///D:/repo/a.md'
    const label = 'a.md:4:2'
    vi.mocked(app.files.classifyTerminalLine).mockResolvedValueOnce({
      projectId: 'p1',
      links: [
        {
          start: 0,
          end: label.length,
          text: label,
          disposition: 'inside',
          relativePath: 'a.md',
          canonicalPath: 'D:/repo/a.md',
          position: { line: 4, column: 2 },
        },
      ],
    })
    render(
      <ChatTerminal
        app={app}
        chatId="t1"
        cwd="D:/repo"
        projectId="p1"
        visible
        onExit={() => undefined}
        onSpawnError={() => undefined}
      />,
    )
    const terminal = mockTerminalInstances[0]
    terminal.cols = 5
    terminal.buffer.active.rows = ['a.md:', '4:2']
    terminal.buffer.active.wrappedRows.add(1)
    terminal.buffer.active.oscIdsByRow.set(0, [1, 1, 1, 1, 1])
    terminal.buffer.active.oscIdsByRow.set(1, [1, 1, 1])
    terminal.oscUrls.set(1, { uri: url })
    const { linkHandler } = terminal.options as ITerminalOptions
    expect(linkHandler?.allowNonHttpProtocols).toBeFalsy()
    const links = vi.fn<(links: ILink[] | undefined) => void>()
    terminal.linkProvider?.provideLinks(1, links)
    expect(links).not.toHaveBeenCalled()
    await waitFor(() => expect(links).toHaveBeenCalledTimes(1))
    const link = links.mock.calls[0][0]?.[0]
    expect(link?.range).toEqual({
      start: { x: 1, y: 1 },
      end: { x: 3, y: 2 },
    })
    link?.activate(new MouseEvent('click'), label)
    await waitFor(() =>
      expect(app.files.openInWindow).toHaveBeenCalledExactlyOnceWith('p1', 'a.md', {
        line: 4,
        column: 2,
      }),
    )
    expect(app.files.classifyTerminalLine).toHaveBeenCalledExactlyOnceWith('p1', label, [
      { start: 0, end: label.length, url },
    ])
    expect(confirm).not.toHaveBeenCalled()
    expect(open).not.toHaveBeenCalled()
    confirm.mockRestore()
    open.mockRestore()
  })

  it('keeps an existing plain file adjacent to an unconfirmed OSC 8 file', async () => {
    const { app } = createAppMock()
    const plain = 'D:/repo/report'
    const label = '.txt'
    const other = 'D:/repo/other.md'
    const text = plain + label + other
    const url = 'file:///D:/repo/missing.md'
    vi.mocked(app.files.classifyTerminalLine).mockImplementation(async (_projectId, source) => ({
      projectId: 'p1',
      links:
        source === url
          ? []
          : [plain, other].map((path) => {
              const start = source.indexOf(path)
              return {
                start,
                end: start + path.length,
                text: path,
                disposition: 'inside',
                relativePath: path.slice('D:/repo/'.length),
                canonicalPath: path,
                position: null,
              }
            }),
    }))
    render(
      <ChatTerminal
        app={app}
        chatId="t1"
        cwd="D:/repo"
        projectId="p1"
        visible
        onExit={() => undefined}
        onSpawnError={() => undefined}
      />,
    )
    const terminal = mockTerminalInstances[0]
    terminal.buffer.active.rows = [text]
    terminal.buffer.active.oscIdsByRow.set(
      0,
      Array.from(text, (_char, index) =>
        index >= plain.length && index < plain.length + label.length ? 1 : 0,
      ),
    )
    terminal.oscUrls.set(1, { uri: url })
    const links = vi.fn<(links: ILink[] | undefined) => void>()
    terminal.linkProvider?.provideLinks(1, links)
    await waitFor(() =>
      expect(links).toHaveBeenCalledExactlyOnceWith([
        expect.objectContaining({ text: plain }),
        expect.objectContaining({ text: other }),
      ]),
    )
    expect(app.files.classifyTerminalLine).toHaveBeenCalledExactlyOnceWith('p1', text, [
      { start: plain.length, end: plain.length + label.length, url },
    ])
  })

  it('prevents real xterm from automatically underlining OSC 8 file cells', async () => {
    const { Terminal } = await vi.importActual<typeof import('@xterm/xterm')>('@xterm/xterm')
    const { app } = createAppMock()
    const terminal = new Terminal({ allowProposedApi: true })
    const links = registerTerminalFileLinks(terminal, 'p1', () => app.files, vi.fn())
    const osc = (url: string) => `\x1b]8;;${url}\x07`
    try {
      await new Promise<void>((done) =>
        terminal.write(
          `${osc('file:///D:/repo/missing.md')}A\x1b[31mB${osc('')}` +
            `${osc('https://example.com')}C${osc('')}D`,
          done,
        ),
      )
      const line = terminal.buffer.active.getLine(0)
      expect(line?.translateToString(true)).toBe('ABCD')
      expect([0, 1, 2, 3].map((index) => Boolean(line?.getCell(index)?.isUnderline()))).toEqual([
        false,
        false,
        true,
        false,
      ])
    } finally {
      links.dispose()
      terminal.dispose()
    }
  })

  it('does not register plain terminal file links for an SSH project', () => {
    const { app } = createAppMock()
    render(
      <ChatTerminal
        app={app}
        chatId="t1"
        cwd="ssh://host/home/me/repo"
        projectId="p1"
        visible
        onExit={() => undefined}
        onSpawnError={() => undefined}
      />,
    )
    expect(mockTerminalInstances[0].linkProvider).toBeNull()
    expect(app.files.classifyTerminalLine).not.toHaveBeenCalled()
  })

  it('changes font size without replacing the xterm view, stream or PTY', () => {
    const { app, emitData } = createAppMock()
    const props = {
      app,
      chatId: 't1',
      cwd: 'D:/code/demo',
      visible: true,
      onExit: () => undefined,
      onClose: () => undefined,
      onSpawnError: () => undefined,
    }
    const view = render(<ChatTerminal {...props} terminalFontSize={15} />)
    const original = mockTerminalInstances[0]
    emitData('before change')
    view.rerender(
      <ChatTerminal
        {...props}
        terminalFontSize={19}
        terminalFontFamilies={{ text: 'Cascadia Mono', icons: 'Custom Symbols' }}
      />,
    )
    emitData('after change')
    expect(mockTerminalInstances).toHaveLength(1)
    expect(original.disposed).toBe(false)
    expect(original.written).toEqual(['before change', 'after change'])
    expect(original.options).toMatchObject({
      fontSize: 19,
      fontFamily:
        '"Cascadia Mono", "Custom Symbols", "Symbols Nerd Font Mono", Consolas, "Courier New", monospace',
    })
    expect(app.terminals.create).toHaveBeenCalledTimes(1)
    expect(app.terminals.terminate).not.toHaveBeenCalled()
  })

  it('waits for fonts before drawing output, applies only the latest selection and ignores disposed loads', async () => {
    let finishFirst!: (faces: FontFace[]) => void
    let finishDisposed!: (faces: FontFace[]) => void
    const first = new Promise<FontFace[]>((resolve) => {
      finishFirst = resolve
    })
    const disposed = new Promise<FontFace[]>((resolve) => {
      finishDisposed = resolve
    })
    const load = vi.fn().mockResolvedValue([{}]).mockReturnValueOnce(first)
    Object.defineProperty(document, 'fonts', { configurable: true, value: { load } })
    try {
      const { app, emitData } = createAppMock()
      const activity = { output: vi.fn(), dispose: vi.fn() }
      const registerActivity = vi.fn(() => activity)
      const props = {
        app,
        registerActivity,
        chatId: 't1',
        cwd: 'D:/code/demo',
        visible: true,
        onExit: () => undefined,
        onClose: () => undefined,
        onSpawnError: () => undefined,
      }
      const view = render(<ChatTerminal {...props} />)
      const terminal = mockTerminalInstances[0]
      emitData('buffered prompt')
      expect(terminal.written).toEqual([])
      expect(activity.output).toHaveBeenCalledWith('buffered prompt')
      view.rerender(
        <ChatTerminal
          {...props}
          terminalFontFamilies={{ text: 'Cascadia Mono', icons: 'Symbols Nerd Font Mono' }}
        />,
      )
      await waitFor(() => expect(terminal.written).toEqual(['buffered prompt']))
      await act(async () => {
        finishFirst([{} as FontFace])
      })
      expect(terminal.options).toMatchObject({
        fontFamily: '"Cascadia Mono", "Symbols Nerd Font Mono", Consolas, "Courier New", monospace',
      })
      load.mockReturnValueOnce(disposed)
      view.rerender(<ChatTerminal {...props} terminalFontSize={23} />)
      view.unmount()
      expect(registerActivity).toHaveBeenCalledTimes(1)
      expect(activity.dispose).toHaveBeenCalledTimes(1)
      await act(async () => {
        finishDisposed([{} as FontFace])
      })
      expect(terminal.options).toMatchObject({ fontSize: 15 })
      expect(terminal.disposed).toBe(true)
      expect(mockTerminalInstances).toHaveLength(1)
    } finally {
      Reflect.deleteProperty(document, 'fonts')
    }
  })

  it('reports a bundled font failure while continuing to deliver terminal output', async () => {
    Object.defineProperty(document, 'fonts', {
      configurable: true,
      value: { load: vi.fn().mockRejectedValue(new Error('font failed')) },
    })
    try {
      const { app, emitData } = createAppMock()
      render(
        <ChatTerminal
          app={app}
          chatId="t1"
          cwd="D:/code/demo"
          visible
          onExit={() => undefined}
          onClose={() => undefined}
          onSpawnError={() => undefined}
        />,
      )
      emitData('usable text')
      await waitFor(() =>
        expect(screen.getByRole('alert').textContent).toContain('Failed to load terminal fonts'),
      )
      expect(mockTerminalInstances[0].written).toEqual(['usable text'])
      expect(app.terminals.create).toHaveBeenCalledTimes(1)
    } finally {
      Reflect.deleteProperty(document, 'fonts')
    }
  })
  beforeEach(() => {
    resetMockTerminals()
    resetMockFitAddons()
    // jsdom performs no layout (clientWidth/clientHeight stay 0); stub real
    // container dimensions so the zero-size fit guard behaves like a laid-out
    // view instead of skipping fit/resize everywhere.
    for (const property of ['clientWidth', 'clientHeight'] as const) {
      Object.defineProperty(HTMLElement.prototype, property, {
        configurable: true,
        get: () => 640,
      })
    }
  })

  afterEach(() => {
    cleanup()
  })

  it('mounts xterm, attaches it and lazily spawns the session with the project cwd', async () => {
    const { app } = createAppMock()
    render(
      <ChatTerminal
        app={app}
        chatId="t1"
        cwd="D:/code/demo"
        visible
        onExit={() => undefined}
        onClose={() => undefined}
        onSpawnError={() => undefined}
      />,
    )

    expect(mockTerminalInstances).toHaveLength(1)
    const terminal = mockTerminalInstances[0]
    expect(terminal.open).toHaveBeenCalledTimes(1)
    expect(terminal.openedElement).not.toBeNull()
    expect(terminal.loadedAddons).toContain(mockFitAddonInstances[0])

    await waitFor(() => expect(app.terminals.create).toHaveBeenCalledWith('t1', 'D:/code/demo'))
    await waitFor(() => expect(app.terminals.resize).toHaveBeenCalledWith('t1', 80, 24))
  })

  it.each([
    {
      name: 'preserves the PTY column on LF when Grok clears successive screen rows',
      // Clear a row, LF at the same column, then erase the next row's borders.
      frame: '\x1b[6;4H|\x1b[6;97H|\x1b[5;4H\x1b[94X\n \x1b[92C ',
      cols: 100,
      row: 5,
      expected: '',
    },
    {
      name: 'keeps Codex rows aligned after wide check marks',
      // ConPTY wraps at 40 cells without CRLF. Each check mark occupies two cells.
      frame: `${`  abc✅${' '.repeat(33)}`.repeat(4)}  Raport`,
      cols: 40,
      row: 4,
      expected: '  Raport',
    },
  ])('$name', async ({ frame, cols, row, expected }) => {
    const { app, emitData } = createAppMock()
    render(
      <ChatTerminal
        app={app}
        chatId="t1"
        cwd="D:/code/demo"
        visible
        onExit={() => undefined}
        onClose={() => undefined}
        onSpawnError={() => undefined}
      />,
    )
    const view = mockTerminalInstances[0]
    act(() => emitData(frame))
    expect(view.write).toHaveBeenCalledWith(frame)

    // Use the real parser without opening a DOM view; the wiring mock does
    // not implement cursor positioning or LF column semantics.
    // xterm probes canvas at module load, but this test only uses its parser.
    const canvasContext = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
    const { Terminal } = await vi.importActual<typeof import('@xterm/xterm')>('@xterm/xterm')
    canvasContext.mockRestore()
    const terminal = new Terminal({ ...(view.options as ITerminalOptions), cols, rows: 30 })
    try {
      for (const addon of view.loadedAddons) {
        if (addon instanceof Unicode11Addon) terminal.loadAddon(addon)
      }
      if (terminal.options.allowProposedApi) {
        terminal.unicode.activeVersion = view.unicode.activeVersion
      }
      await new Promise<void>((resolve) => terminal.write(frame, resolve))
      expect(terminal.buffer.active.getLine(row)?.translateToString(true).trimEnd()).toBe(expected)
    } finally {
      terminal.dispose()
    }
  })

  it('ignores create completion after the view has been disposed', async () => {
    let resolveCreate: ((sessionId: string) => void) | undefined
    const onReady = vi.fn()
    const readyBundle = createAppMock()
    vi.mocked(readyBundle.app.terminals.create).mockImplementation(
      () =>
        new Promise<string>((resolve) => {
          resolveCreate = resolve
        }),
    )
    const readyView = render(
      <ChatTerminal
        app={readyBundle.app}
        chatId="t1"
        cwd="D:/code/demo"
        visible
        onExit={() => undefined}
        onClose={() => undefined}
        onSpawnError={() => undefined}
        onReady={onReady}
      />,
    )
    await waitFor(() =>
      expect(readyBundle.app.terminals.create).toHaveBeenCalledWith('t1', 'D:/code/demo'),
    )
    readyView.unmount()
    await act(async () => {
      resolveCreate?.('t1')
    })
    expect(onReady).not.toHaveBeenCalled()

    let rejectCreate: ((error: unknown) => void) | undefined
    const onSpawnError = vi.fn()
    const errorBundle = createAppMock()
    vi.mocked(errorBundle.app.terminals.create).mockImplementation(
      () =>
        new Promise<string>((_resolve, reject) => {
          rejectCreate = reject
        }),
    )
    const errorView = render(
      <ChatTerminal
        app={errorBundle.app}
        chatId="t2"
        cwd="D:/code/demo"
        visible
        onExit={() => undefined}
        onClose={() => undefined}
        onSpawnError={onSpawnError}
      />,
    )
    await waitFor(() =>
      expect(errorBundle.app.terminals.create).toHaveBeenCalledWith('t2', 'D:/code/demo'),
    )
    errorView.unmount()
    await act(async () => {
      rejectCreate?.(new Error('spawn failed'))
    })
    expect(onSpawnError).not.toHaveBeenCalled()
  })

  // NEKODE-220: a command written as soon as the session exists is echoed by
  // the TTY before the prompt and drawn again by the line editor after it.
  it('reports shell readiness only after the session exists and the shell enabled bracketed paste', async () => {
    const onReady = vi.fn()
    const onShellReady = vi.fn()
    const bundle = createAppMock()
    render(
      <ChatTerminal
        app={bundle.app}
        chatId="t1"
        cwd="D:/code/demo"
        visible
        onExit={() => undefined}
        onClose={() => undefined}
        onSpawnError={() => undefined}
        onReady={onReady}
        onShellReady={onShellReady}
      />,
    )
    await waitFor(() => expect(onReady).toHaveBeenCalledTimes(1))
    expect(onShellReady).not.toHaveBeenCalled()

    act(() => {
      bundle.emitData('\x1b]0;user@host: ~\x07')
    })
    expect(onShellReady).not.toHaveBeenCalled()

    act(() => {
      bundle.emitData('\x1b[?2004huser@host:~$ ')
    })
    expect(onShellReady).toHaveBeenCalledTimes(1)

    act(() => {
      bundle.emitData('\x1b[?2004l\r\n\x1b[?2004huser@host:~$ ')
    })
    expect(onShellReady).toHaveBeenCalledTimes(1)
  })

  it('reports shell readiness after visible output settles for a shell without bracketed paste', async () => {
    const onShellReady = vi.fn()
    const bundle = createAppMock()
    render(
      <ChatTerminal
        app={bundle.app}
        chatId="t1"
        cwd="D:/code/demo"
        visible
        onExit={() => undefined}
        onClose={() => undefined}
        onSpawnError={() => undefined}
        onShellReady={onShellReady}
      />,
    )
    await waitFor(() => expect(bundle.app.terminals.create).toHaveBeenCalled())
    act(() => {
      bundle.emitData('PS D:\\code\\demo> ')
    })
    expect(onShellReady).not.toHaveBeenCalled()
    await waitFor(() => expect(onShellReady).toHaveBeenCalledTimes(1))
  })

  it('writes session data into xterm and sends user input to the PTY', async () => {
    const bundle = createAppMock()
    render(
      <ChatTerminal
        app={bundle.app}
        chatId="t1"
        cwd="D:/code/demo"
        visible
        onExit={() => undefined}
        onClose={() => undefined}
        onSpawnError={() => undefined}
      />,
    )
    const terminal = mockTerminalInstances[0]

    act(() => {
      bundle.emitData('PS D:\\code\\demo> ')
    })
    expect(terminal.written).toEqual(['PS D:\\code\\demo> '])

    act(() => {
      terminal.emitInput('dir\r')
    })
    await waitFor(() => expect(bundle.app.terminals.write).toHaveBeenCalledWith('t1', 'dir\r'))
  })

  it('reports PTY exit and spawn errors to the host callbacks', async () => {
    const onExit = vi.fn()
    const onSpawnError = vi.fn()
    const bundle = createAppMock({
      createError: {
        nekodeAppError: true,
        code: 'not_found',
        message: 'The project directory does not exist.',
      },
    })
    render(
      <ChatTerminal
        app={bundle.app}
        chatId="t1"
        cwd="D:/gone"
        visible
        onExit={onExit}
        onClose={() => undefined}
        onSpawnError={onSpawnError}
      />,
    )
    await waitFor(() =>
      expect(onSpawnError).toHaveBeenCalledWith('The project directory does not exist.'),
    )
    expect(onExit).not.toHaveBeenCalled()

    const exited = createAppMock()
    render(
      <ChatTerminal
        app={exited.app}
        chatId="t2"
        cwd="D:/code/demo"
        visible
        onExit={onExit}
        onClose={() => undefined}
        onSpawnError={onSpawnError}
      />,
    )
    act(() => {
      exited.emitExit(3)
    })
    expect(onExit).toHaveBeenCalledWith(3)
  })

  it('fits on open and on window resize (ResizeObserver-free environments)', async () => {
    const { app } = createAppMock()
    render(
      <ChatTerminal
        app={app}
        chatId="t1"
        cwd="D:/code/demo"
        visible
        onExit={() => undefined}
        onClose={() => undefined}
        onSpawnError={() => undefined}
      />,
    )
    await waitFor(() => expect(mockFitAddonInstances[0].fit).toHaveBeenCalled())
    const fitCalls = mockFitAddonInstances[0].fit.mock.calls.length

    act(() => {
      window.dispatchEvent(new Event('resize'))
    })
    expect(mockFitAddonInstances[0].fit.mock.calls.length).toBeGreaterThan(fitCalls)
  })

  /**
   * jsdom computes no Tailwind styles, so the wheel-scroll blowout guard (a
   * tall xterm scroll area must not grow the terminal slot) is visible only
   * through the class strings of the fit host and its slot
   * (ChatTerminal.tsx:709-713): the host is taken out of flow and clipped, the
   * slot can shrink. One named constant centralizes the tokens; a
   * computed-style or E2E check would observe the real box instead.
   */
  const FIT_HOST_LAYOUT = {
    host: ['terminal-fit-host', 'absolute', 'overflow-hidden'],
    slot: ['relative', 'min-h-0', 'min-w-0'],
  } as const

  it('pins the fit host so scrollback cannot change the terminal slot', async () => {
    const { app } = createAppMock()
    render(
      <ChatTerminal
        app={app}
        chatId="t1"
        cwd="D:/code/demo"
        visible
        onExit={() => undefined}
        onClose={() => undefined}
        onSpawnError={() => undefined}
      />,
    )
    await waitFor(() => expect(mockTerminalInstances[0].openedElement).not.toBeNull())
    const host = mockTerminalInstances[0].openedElement as HTMLElement
    for (const token of FIT_HOST_LAYOUT.host) {
      expect(host.classList.contains(token)).toBe(true)
    }
    for (const token of FIT_HOST_LAYOUT.slot) {
      expect(host.parentElement?.classList.contains(token)).toBe(true)
    }
  })

  /**
   * Wheel ownership (task 2026-11-08-terminal-wheel-scroll-bottom). xterm's
   * own wheel path writes `.xterm-viewport.scrollTop` and turns the resulting
   * scroll event into lines; while a CLI streams output xterm writes
   * scrollTop itself on every refresh and marks the next scroll event
   * ignorable, so a wheel notch that lands in that window is dropped (measured
   * on this host at 25 lines/s: 5 notches moved 14 of the nominal 29 lines).
   * The view therefore applies the wheel through the public scrollLines() API
   * for the case the program leaves to the terminal, and leaves xterm's path
   * alone for alternate buffers and mouse-tracking programs.
   */
  describe('mouse wheel', () => {
    function wheelEvent(options: WheelEventInit): WheelEvent {
      return new WheelEvent('wheel', { bubbles: true, cancelable: true, ...options })
    }

    it('applies a wheel notch through scrollLines and suppresses the native viewport scroll', async () => {
      const { app } = createAppMock()
      render(
        <ChatTerminal
          app={app}
          chatId="t1"
          cwd="D:/code/demo"
          visible
          onExit={() => undefined}
          onClose={() => undefined}
          onSpawnError={() => undefined}
        />,
      )
      await waitFor(() => expect(mockTerminalInstances[0].openedElement).not.toBeNull())
      const terminal = mockTerminalInstances[0]
      // 24 rows over 480 px: one row is 20 px, so a 100 px notch is 5 rows.
      setMockScreenHeight(terminal, 480)
      const event = wheelEvent({ deltaY: 100, deltaMode: WheelEvent.DOM_DELTA_PIXEL })

      const handled = terminal.wheelHandler?.(event)

      expect(handled).toBe(false)
      expect(event.defaultPrevented).toBe(true)
      expect(terminal.scrollLines).toHaveBeenCalledWith(5)
    })

    it('scrolls up for a negative notch and keeps sub-row remainders', async () => {
      const { app } = createAppMock()
      render(
        <ChatTerminal
          app={app}
          chatId="t1"
          cwd="D:/code/demo"
          visible
          onExit={() => undefined}
          onClose={() => undefined}
          onSpawnError={() => undefined}
        />,
      )
      await waitFor(() => expect(mockTerminalInstances[0].openedElement).not.toBeNull())
      const terminal = mockTerminalInstances[0]
      setMockScreenHeight(terminal, 480)

      terminal.wheelHandler?.(wheelEvent({ deltaY: -100, deltaMode: WheelEvent.DOM_DELTA_PIXEL }))
      terminal.wheelHandler?.(wheelEvent({ deltaY: 20, deltaMode: WheelEvent.DOM_DELTA_PIXEL }))

      expect(terminal.scrollLines.mock.calls.map((call) => call[0])).toEqual([-5, 1])
    })

    it.each([
      [
        'an alternate-screen program owns the wheel',
        { bufferType: 'alternate' as const, mouse: 'none' },
      ],
      [
        'a mouse-tracking program receives wheel reports',
        { bufferType: 'normal' as const, mouse: 'vt200' },
      ],
    ])('leaves the wheel to xterm when %s', async (_name, scenario) => {
      const { app } = createAppMock()
      render(
        <ChatTerminal
          app={app}
          chatId="t1"
          cwd="D:/code/demo"
          visible
          onExit={() => undefined}
          onClose={() => undefined}
          onSpawnError={() => undefined}
        />,
      )
      await waitFor(() => expect(mockTerminalInstances[0].openedElement).not.toBeNull())
      const terminal = mockTerminalInstances[0]
      setMockScreenHeight(terminal, 480)
      terminal.buffer.active.type = scenario.bufferType
      terminal.modes.mouseTrackingMode = scenario.mouse as 'none' | 'vt200'
      const event = wheelEvent({ deltaY: 100, deltaMode: WheelEvent.DOM_DELTA_PIXEL })

      const handled = terminal.wheelHandler?.(event)

      expect(handled).toBe(true)
      expect(event.defaultPrevented).toBe(false)
      expect(terminal.scrollLines).not.toHaveBeenCalled()
    })
  })

  it('detaches on unmount: unsubscribes, disposes xterm, never kills the session here', async () => {
    const bundle = createAppMock()
    const { unmount } = render(
      <ChatTerminal
        app={bundle.app}
        chatId="t1"
        cwd="D:/code/demo"
        visible
        onExit={() => undefined}
        onClose={() => undefined}
        onSpawnError={() => undefined}
      />,
    )
    await waitFor(() => expect(bundle.app.terminals.create).toHaveBeenCalledTimes(1))
    const terminal = mockTerminalInstances[0]

    unmount()
    expect(terminal.dispose).toHaveBeenCalledTimes(1)
    // The view detaches its listeners; the PTY itself is main-owned and stays
    // alive for session preservation (killed only by terminateAll on quit).
    expect(bundle.app.terminals.create).toHaveBeenCalledTimes(1)

    act(() => {
      bundle.emitData('after unmount')
    })
    expect(terminal.written).toEqual([])
  })

  it('hides the view without touching the session (display driven by visibility)', async () => {
    const { app } = createAppMock()
    const { rerender, getByTestId } = render(
      <ChatTerminal
        app={app}
        chatId="t1"
        cwd="D:/code/demo"
        visible
        onExit={() => undefined}
        onClose={() => undefined}
        onSpawnError={() => undefined}
      />,
    )
    // The view element (test id carrier) drives visibility; the xterm host is
    // its flex child that shares the action row below.
    const view = getByTestId('terminal-canvas-t1')
    expect(view.style.display).toBe('block')

    rerender(
      <ChatTerminal
        app={app}
        chatId="t1"
        cwd="D:/code/demo"
        visible={false}
        onExit={() => undefined}
        onClose={() => undefined}
        onSpawnError={() => undefined}
      />,
    )
    expect(view.style.display).toBe('none')
    // Re-render must not re-spawn or re-attach the session.
    await waitFor(() => expect(app.terminals.create).toHaveBeenCalledTimes(1))
    expect(mockTerminalInstances).toHaveLength(1)
    expect(mockTerminalInstances[0].dispose).not.toHaveBeenCalled()
  })

  it('Send writes Enter to the console without a separate text field', async () => {
    const { app } = createAppMock()
    const { getByTestId } = render(
      <ChatTerminal
        app={app}
        chatId="t1"
        cwd="D:/code/demo"
        visible
        onExit={() => undefined}
        onClose={() => undefined}
        onSpawnError={() => undefined}
      />,
    )
    await waitFor(() => expect(app.terminals.create).toHaveBeenCalled())
    const dictation = getByTestId(TEST_ID.terminalPromptDictation)
    const send = getByTestId(TEST_ID.terminalPromptSend)
    expect(dictation.compareDocumentPosition(send) & Node.DOCUMENT_POSITION_FOLLOWING).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    )
    fireEvent.click(send)
    await waitFor(() => expect(app.terminals.write).toHaveBeenCalledWith('t1', '\r'))
    expect(app.terminals.write).toHaveBeenCalledTimes(1)

    expect(screen.queryByRole('textbox', { name: 'Terminal input' })).toBeNull()
  })

  it('focuses the console before desktop dictation in buttons-only mode and refuses failed focus', async () => {
    const { app } = createAppMock()
    const activate = vi.fn(async () => {
      expect(document.activeElement).toBe(mockTerminalInstances[0].textarea)
    })
    render(
      <ChatTerminal
        app={app}
        chatId="t1"
        cwd="D:/code/demo"
        visible
        dictation={{ selected: true, disabledReason: null, busy: false, error: null, activate }}
        onExit={() => undefined}
        onClose={() => undefined}
        onSpawnError={() => undefined}
      />,
    )
    const button = screen.getByTestId(TEST_ID.terminalPromptDictation)
    await act(async () => fireEvent.click(button))
    expect(activate).toHaveBeenCalledOnce()
    expect(app.terminals.write).not.toHaveBeenCalled()

    button.focus()
    mockTerminalInstances[0].focus.mockImplementation(() => {})
    await act(async () => fireEvent.click(button))
    expect(activate).toHaveBeenCalledOnce()
    expect(screen.getByRole('alert').textContent).toContain('focus')
  })

  it.each([true, false])(
    'pastes adapter dictation once without submitting with actions visible: %s',
    async (terminalActionsVisible) => {
      const { app } = createAppMock()
      const markInserted = vi.fn()
      const result = {
        sessionId: 'take-1',
        chatId: 't1',
        outcome: 'success' as const,
        text: 'edited take',
        rawText: 'raw take',
        warning: null,
        error: null,
        retryable: false,
      }
      const control = {
        state: 'idle' as const,
        isRecording: false,
        isTranscribing: false,
        isBusy: false,
        error: null,
        warning: null,
        result,
        start: vi.fn(),
        stop: vi.fn(),
        cancel: vi.fn(),
        markInserted,
      }
      const props = {
        app,
        chatId: 't1',
        cwd: 'D:/code/demo',
        visible: true,
        dictationControl: control,
        terminalActionsVisible,
        onExit: vi.fn(),
        onClose: vi.fn(),
        onSpawnError: vi.fn(),
      }
      const view = render(<ChatTerminal {...props} />)
      expect(mockTerminalInstances[0].paste).toHaveBeenCalledExactlyOnceWith('edited take')
      expect(app.terminals.write).toHaveBeenCalledExactlyOnceWith('t1', 'edited take')
      expect(screen.queryByRole('textbox', { name: 'Terminal input' })).toBeNull()
      expect(markInserted).toHaveBeenCalledWith('take-1')
      view.rerender(
        <ChatTerminal {...props} dictationControl={{ ...control, result: { ...result } }} />,
      )
      expect(mockTerminalInstances[0].paste).toHaveBeenCalledTimes(1)
      view.rerender(<ChatTerminal {...props} terminalActionsVisible />)
      expect(mockTerminalInstances[0].paste).toHaveBeenCalledTimes(1)
      fireEvent.click(screen.getByTestId(TEST_ID.terminalPromptSend))
      await waitFor(() => expect(app.terminals.write).toHaveBeenLastCalledWith('t1', '\r'))
    },
  )

  it('omits the prompt field, Send, and Dictation when the host turns the prompt off', async () => {
    const { app } = createAppMock()
    const { queryByTestId } = render(
      <ChatTerminal
        app={app}
        chatId="t1"
        cwd="D:/code/demo"
        visible
        showPrompt={false}
        onExit={() => undefined}
        onClose={() => undefined}
        onSpawnError={() => undefined}
      />,
    )
    await waitFor(() => expect(app.terminals.create).toHaveBeenCalled())
    expect(queryByTestId(TEST_ID.terminalPromptSend)).toBeNull()
    expect(queryByTestId(TEST_ID.terminalPromptDictation)).toBeNull()
    expect(queryByTestId(TEST_ID.terminalPromptKeypad)).toBeNull()
  })

  it('sends ANSI and application-cursor arrow sequences and Backspace from the keyboard panel', async () => {
    const { app } = createAppMock()
    const onInputDelivered = vi.fn()
    render(
      <ChatTerminal
        app={app}
        chatId="t1"
        cwd="D:/code/demo"
        visible
        terminalKeypadVisible
        onInputDelivered={onInputDelivered}
        onExit={() => undefined}
        onClose={() => undefined}
        onSpawnError={() => undefined}
      />,
    )
    await waitFor(() => expect(app.terminals.create).toHaveBeenCalled())

    fireEvent.click(screen.getByTestId(TEST_ID.terminalPromptKeyLeft))
    fireEvent.click(screen.getByTestId(TEST_ID.terminalPromptKeyRight))
    fireEvent.click(screen.getByTestId(TEST_ID.terminalPromptKeyUp))
    fireEvent.click(screen.getByTestId(TEST_ID.terminalPromptKeyDown))
    fireEvent.click(screen.getByTestId(TEST_ID.terminalPromptKeyBackspace))

    expect(vi.mocked(app.terminals.write).mock.calls).toEqual([
      ['t1', '\x1b[D'],
      ['t1', '\x1b[C'],
      ['t1', '\x1b[A'],
      ['t1', '\x1b[B'],
      ['t1', '\x7f'],
    ])
    expect(onInputDelivered).toHaveBeenCalledTimes(5)

    vi.mocked(app.terminals.write).mockClear()
    ;(
      mockTerminalInstances[0] as unknown as {
        modes: { applicationCursorKeysMode: boolean }
      }
    ).modes = { applicationCursorKeysMode: true }

    fireEvent.click(screen.getByTestId(TEST_ID.terminalPromptKeyLeft))
    fireEvent.click(screen.getByTestId(TEST_ID.terminalPromptKeyRight))
    fireEvent.click(screen.getByTestId(TEST_ID.terminalPromptKeyUp))
    fireEvent.click(screen.getByTestId(TEST_ID.terminalPromptKeyDown))
    fireEvent.click(screen.getByTestId(TEST_ID.terminalPromptKeyBackspace))

    expect(vi.mocked(app.terminals.write).mock.calls).toEqual([
      ['t1', '\x1bOD'],
      ['t1', '\x1bOC'],
      ['t1', '\x1bOA'],
      ['t1', '\x1bOB'],
      ['t1', '\x7f'],
    ])
  })

  // Ctrl+D/Ctrl+U shortcuts (spec Behaviour 11 / AC9): the app closes
  // the chat when the input line is visibly empty outside full-screen
  // programs — including while a normal-buffer program (python REPL) runs
  // (contract decision). On a non-empty line both shortcuts are emulated
  // shell line edits (delete-char / whole-line deletion) and raw control
  // bytes are never forwarded: the user's shell self-inserts them as visible
  // ^D/^U glyphs (PSReadLine, Windows edit mode — retest 2026-09-26).
  // Emptiness is read from the xterm buffer: the row prefix before the
  // cursor must equal the stored prompt base, so any visible return to the
  // prompt closes again — whatever the input stream did before.
  const PROMPT = 'PS D:\\code\\demo> '

  function pressKey(
    terminal: (typeof mockTerminalInstances)[number],
    init: KeyboardEventInit,
  ): boolean {
    const handler = terminal.keyHandler
    expect(handler).not.toBeNull()
    return (handler as (event: KeyboardEvent) => boolean)(
      new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }),
    )
  }

  // pressKey that also hands back the event, so tests can assert the handler
  // cancelled the browser default action (defaultPrevented).
  function pressKeyEvent(
    terminal: (typeof mockTerminalInstances)[number],
    init: KeyboardEventInit,
  ): { allowed: boolean; event: KeyboardEvent } {
    const handler = terminal.keyHandler
    expect(handler).not.toBeNull()
    const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })
    return { allowed: (handler as (event: KeyboardEvent) => boolean)(event), event }
  }

  function renderTerminal(
    onClose: () => void,
    terminalCtrlVPaste?: boolean,
    platform?: string,
    terminalCopyAllNormalBuffer?: boolean,
  ): {
    terminal: (typeof mockTerminalInstances)[number]
    bundle: AppMockBundle
  } {
    const bundle = createAppMock()
    if (platform !== undefined) bundle.app.platform = platform
    render(
      <ChatTerminal
        app={bundle.app}
        chatId="t1"
        cwd="D:/code/demo"
        visible
        onExit={() => undefined}
        onClose={onClose}
        onSpawnError={() => undefined}
        terminalCtrlVPaste={terminalCtrlVPaste}
        terminalCopyAllNormalBuffer={terminalCopyAllNormalBuffer}
      />,
    )
    return { terminal: mockTerminalInstances[mockTerminalInstances.length - 1], bundle }
  }

  // The shell draws the prompt; the echo arrives as terminal output — that
  // write is where the component collects the prompt base.
  function showPrompt(
    terminal: (typeof mockTerminalInstances)[number],
    bundle: AppMockBundle,
    prompt: string = PROMPT,
  ): void {
    act(() => {
      terminal.echo(prompt)
      bundle.emitData(prompt)
    })
  }

  // The user types: keystrokes reach the PTY and the shell echo draws them.
  function typeText(terminal: (typeof mockTerminalInstances)[number], text: string): void {
    act(() => {
      terminal.emitInput(text)
      terminal.echo(text)
    })
  }

  // Backspace: the key reaches the PTY and the echo erases the characters.
  function backspace(terminal: (typeof mockTerminalInstances)[number], count = 1): void {
    act(() => {
      terminal.emitInput('\x7f'.repeat(count))
      terminal.eraseBefore(count)
    })
  }

  it('Ctrl+D with nothing drawn yet closes; typed input without a drawn base stays shut', async () => {
    const onClose = vi.fn()
    const { terminal } = renderTerminal(onClose)

    // Fresh terminal, no output yet: no write has rendered anything, so
    // nothing but a prompt could be on the line — the shortcut closes.
    expect(pressKey(terminal, { key: 'd', ctrlKey: true })).toBe(false)
    expect(onClose).toHaveBeenCalledTimes(1)

    // But input with no drawn base to compare against is unverifiable: the
    // gate stays shut and Ctrl+D emulates delete-char instead of closing.
    const onClose2 = vi.fn()
    const { terminal: terminal2, bundle: bundle2 } = renderTerminal(onClose2)
    typeText(terminal2, 'abc')
    expect(pressKey(terminal2, { key: 'd', ctrlKey: true })).toBe(false)
    expect(onClose2).not.toHaveBeenCalled()
    await waitFor(() => expect(bundle2.app.terminals.write).toHaveBeenCalledWith('t1', '\x1b[3~'))
    expect(bundle2.app.terminals.write).not.toHaveBeenCalledWith('t1', '\x04')
  })

  it('Ctrl+D at a visibly empty input line closes the chat (same flow as terminal exit)', async () => {
    const onClose = vi.fn()
    const { terminal, bundle } = renderTerminal(onClose)
    showPrompt(terminal, bundle)

    const writesBefore = vi.mocked(bundle.app.terminals.write).mock.calls.length
    const allowed = pressKey(terminal, { key: 'd', ctrlKey: true })
    // Swallowed: no EOF reaches the PTY — the chat closes instead.
    expect(allowed).toBe(false)
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(vi.mocked(bundle.app.terminals.write).mock.calls.length).toBe(writesBefore)
  })

  it('a shortcut close reports viaShortcut so the host can tell it from an exit', async () => {
    const onClose = vi.fn()
    const { terminal, bundle } = renderTerminal(onClose)
    showPrompt(terminal, bundle)

    // The bottom-panel host hides the panel when the shortcut closed its last
    // tab (bottom-auxiliary-terminal spec Behaviour 9, NEKODE-19); exit and
    // X-button closes carry no flag and keep the panel open.
    expect(pressKey(terminal, { key: 'd', ctrlKey: true })).toBe(false)
    expect(onClose).toHaveBeenCalledWith({ viaShortcut: true })
  })

  it('focus reports before the first prompt do not block Ctrl+D on an empty line', async () => {
    const onClose = vi.fn()
    const { terminal, bundle } = renderTerminal(onClose)

    // PowerShell enables DEC focus reporting at startup. xterm replies with
    // blur/focus bytes onData before the prompt is parsed; neither is input.
    act(() => {
      terminal.emitInput('\x1b[O')
      terminal.emitInput('\x1b[I')
    })
    showPrompt(terminal, bundle)

    expect(pressKey(terminal, { key: 'd', ctrlKey: true })).toBe(false)
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(bundle.app.terminals.write).toHaveBeenCalledWith('t1', '\x1b[O')
    expect(bundle.app.terminals.write).toHaveBeenCalledWith('t1', '\x1b[I')
  })

  it.each([
    {
      name: "typed 'abc' erased with Backspace x3 is visibly the prompt again: Ctrl+D closes",
      populate: (terminal: (typeof mockTerminalInstances)[number]) => {
        typeText(terminal, 'abc')
      },
      eraseCount: 3,
    },
    {
      name: 'earlier Ctrl+D at a non-empty line never wedges the gate: a visibly erased line closes',
      populate: (terminal: (typeof mockTerminalInstances)[number]) => {
        typeText(terminal, 'abc')
      },
      eraseCount: 3,
      testEarlierCtrlD: true,
    },
    {
      name: 'history recall fills the line: Ctrl+D never closes until the recall is visibly erased',
      populate: (terminal: (typeof mockTerminalInstances)[number]) => {
        expect(pressKey(terminal, { key: 'ArrowUp' })).toBe(true)
        act(() => {
          terminal.emitInput('\x1b[A')
          terminal.echo('git status')
        })
      },
      eraseCount: 10,
      partialErase: { count: 3, expectedRow: `${PROMPT}git sta` },
    },
    {
      name: 'pasted text fills the line: Ctrl+D never closes until it is visibly erased',
      populate: (terminal: (typeof mockTerminalInstances)[number]) => {
        act(() => {
          terminal.emitInput('\x1b[200~git status\x1b[201~')
          terminal.echo('git status')
        })
      },
      eraseCount: 10,
    },
  ])('$name', async ({ populate, eraseCount, testEarlierCtrlD, partialErase }) => {
    const onClose = vi.fn()
    const { terminal, bundle } = renderTerminal(onClose)
    showPrompt(terminal, bundle)

    populate(terminal)

    expect(pressKey(terminal, { key: 'd', ctrlKey: true })).toBe(false)
    await waitFor(() => expect(bundle.app.terminals.write).toHaveBeenCalledWith('t1', '\x1b[3~'))
    expect(bundle.app.terminals.write).not.toHaveBeenCalledWith('t1', '\x04')
    expect(onClose).not.toHaveBeenCalled()

    if (testEarlierCtrlD) {
      expect(pressKey(terminal, { key: 'd', ctrlKey: true })).toBe(false)
      expect(onClose).not.toHaveBeenCalled()
    }

    if (partialErase) {
      backspace(terminal, partialErase.count)
      expect(terminal.buffer.active.rows[0]).toBe(partialErase.expectedRow)
      expect(pressKey(terminal, { key: 'd', ctrlKey: true })).toBe(false)
      expect(onClose).not.toHaveBeenCalled()
      backspace(terminal, eraseCount - partialErase.count)
    } else {
      backspace(terminal, eraseCount)
    }

    expect(terminal.buffer.active.rows[0]).toBe(PROMPT)
    expect(pressKey(terminal, { key: 'd', ctrlKey: true })).toBe(false)
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('on Linux Ctrl+U reaches the shell raw: no PSReadLine emulation bytes are written', async () => {
    const onClose = vi.fn()
    const { terminal, bundle } = renderTerminal(onClose, undefined, 'linux')
    showPrompt(terminal, bundle)
    typeText(terminal, 'abc')
    // true = xterm sends its own \x15 (readline unix-line-discard).
    expect(pressKey(terminal, { key: 'u', ctrlKey: true })).toBe(true)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(bundle.app.terminals.write).not.toHaveBeenCalledWith('t1', '\x01\x7f')
    expect(onClose).not.toHaveBeenCalled()
  })

  it('on Linux Ctrl+D reaches the shell raw: an empty line does not close the chat in the app', async () => {
    const onClose = vi.fn()
    const { terminal, bundle } = renderTerminal(onClose, undefined, 'linux')
    showPrompt(terminal, bundle)
    // Empty line: Windows closes the chat here; on Linux the shell gets EOF
    // (\x04 from xterm) and its exit closes the chat through onExit.
    expect(pressKey(terminal, { key: 'd', ctrlKey: true })).toBe(true)
    typeText(terminal, 'abc')
    expect(pressKey(terminal, { key: 'd', ctrlKey: true })).toBe(true)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(onClose).not.toHaveBeenCalled()
    expect(bundle.app.terminals.write).not.toHaveBeenCalledWith('t1', '\x1b[3~')
  })

  it('an explicit win32 platform keeps the Ctrl+U emulation', async () => {
    const { terminal, bundle } = renderTerminal(vi.fn(), undefined, 'win32')
    showPrompt(terminal, bundle)
    typeText(terminal, 'abc')
    expect(pressKey(terminal, { key: 'u', ctrlKey: true })).toBe(false)
    await waitFor(() => expect(bundle.app.terminals.write).toHaveBeenCalledWith('t1', '\x01\x7f'))
  })

  it('Ctrl+U clears the input: the erased line reads as the prompt and Ctrl+D closes', async () => {
    const onClose = vi.fn()
    const { terminal, bundle } = renderTerminal(onClose)
    showPrompt(terminal, bundle)

    typeText(terminal, 'abc')
    // PSReadLine selects the entire input with Ctrl+A, then Backspace clears
    // it. Raw \x15 would be self-inserted as a ^U glyph.
    expect(pressKey(terminal, { key: 'u', ctrlKey: true })).toBe(false)
    await waitFor(() => expect(bundle.app.terminals.write).toHaveBeenCalledWith('t1', '\x01\x7f'))
    expect(bundle.app.terminals.write).not.toHaveBeenCalledWith('t1', '\x15')
    // The shell echoes the deletion — the row reads as the base.
    act(() => {
      terminal.eraseBefore(3)
    })
    expect(terminal.buffer.active.rows[0]).toBe(PROMPT)

    expect(pressKey(terminal, { key: 'd', ctrlKey: true })).toBe(false)
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it.each([
    [
      'Ctrl+U removes the whole input when the cursor is in the middle of the line',
      (terminal: (typeof mockTerminalInstances)[number]) => {
        // ArrowLeft: the cursor sits between 'b' and 'c' ('ab|c').
        expect(pressKey(terminal, { key: 'ArrowLeft' })).toBe(true)
        act(() => {
          terminal.emitInput('\x1b[D')
          terminal.buffer.active.cursorX -= 1
        })
      },
    ],
    [
      'Ctrl+U removes text after the cursor when it is at the start of the input',
      (terminal: (typeof mockTerminalInstances)[number]) => {
        expect(pressKey(terminal, { key: 'Home' })).toBe(true)
        act(() => {
          terminal.emitInput('\x1b[H')
          terminal.buffer.active.cursorX = PROMPT.length
        })
      },
    ],
  ] as Array<[string, (terminal: (typeof mockTerminalInstances)[number]) => void]>)(
    '%s',
    async (_name, moveCursor) => {
      const onClose = vi.fn()
      const { terminal, bundle } = renderTerminal(onClose)
      showPrompt(terminal, bundle)

      typeText(terminal, 'abc')
      moveCursor(terminal)
      // SelectAll + Backspace deletes both sides of the cursor, leaving the
      // prompt intact.
      expect(pressKey(terminal, { key: 'u', ctrlKey: true })).toBe(false)
      await waitFor(() => expect(bundle.app.terminals.write).toHaveBeenCalledWith('t1', '\x01\x7f'))
      act(() => {
        terminal.setCursorRow(PROMPT)
      })
      expect(terminal.buffer.active.rows[0]).toBe(PROMPT)
      expect(terminal.buffer.active.cursorX).toBe(PROMPT.length)

      // Nothing remains behind the cursor, so Ctrl+D closes the chat.
      expect(pressKey(terminal, { key: 'd', ctrlKey: true })).toBe(false)
      expect(onClose).toHaveBeenCalledTimes(1)
    },
  )

  it('Ctrl+U clears input whose cursor is on a wrapped continuation row', async () => {
    const { terminal, bundle } = renderTerminal(vi.fn())
    showPrompt(terminal, bundle)
    typeText(terminal, 'abc')
    act(() => {
      terminal.buffer.active.rows = [`${PROMPT}ab`, 'c']
      terminal.buffer.active.wrappedRows.add(1)
      terminal.buffer.active.cursorY = 1
      terminal.buffer.active.cursorX = 1
    })

    expect(pressKey(terminal, { key: 'u', ctrlKey: true })).toBe(false)
    await waitFor(() => expect(bundle.app.terminals.write).toHaveBeenCalledWith('t1', '\x01\x7f'))
  })

  it('Ctrl+U does not edit a row that is not attributable to the prompt base', async () => {
    const onClose = vi.fn()
    const { terminal, bundle } = renderTerminal(onClose)
    showPrompt(terminal, bundle)

    typeText(terminal, 'abc')
    // Program output repaints the cursor row: it no longer reads as
    // prompt+input — and is longer than the base, so an unguarded character
    // count would happily send backspaces into unknown territory.
    act(() => {
      terminal.setCursorRow('program output repaints this row!!')
      bundle.emitData('program output repaints this row!!')
    })
    const writesBefore = vi.mocked(bundle.app.terminals.write).mock.calls.length
    expect(pressKey(terminal, { key: 'u', ctrlKey: true })).toBe(false)
    expect(vi.mocked(bundle.app.terminals.write).mock.calls.length).toBe(writesBefore)
    expect(onClose).not.toHaveBeenCalled()
  })

  it('Ctrl+D inside a full-screen program (alternate buffer) never closes', async () => {
    const onClose = vi.fn()
    const { terminal, bundle } = renderTerminal(onClose)
    showPrompt(terminal, bundle)
    terminal.buffer.active.type = 'alternate'

    // Even at an empty line: vim/htop use Ctrl+D for scrolling (spec AC9).
    expect(pressKey(terminal, { key: 'd', ctrlKey: true })).toBe(true)
    expect(onClose).not.toHaveBeenCalled()

    typeText(terminal, 'abc')
    backspace(terminal, 3)
    expect(pressKey(terminal, { key: 'd', ctrlKey: true })).toBe(true)
    expect(onClose).not.toHaveBeenCalled()
  })

  it('Ctrl+U inside a full-screen program (alternate buffer) passes through untouched', async () => {
    const onClose = vi.fn()
    const { terminal, bundle } = renderTerminal(onClose)
    showPrompt(terminal, bundle)
    terminal.buffer.active.type = 'alternate'

    typeText(terminal, 'abc')
    // vim/htop use Ctrl+U for scrolling: the key is left to xterm and no
    // synthetic line-edit bytes are ever sent.
    expect(pressKey(terminal, { key: 'u', ctrlKey: true })).toBe(true)
    expect(onClose).not.toHaveBeenCalled()
    expect(bundle.app.terminals.write).not.toHaveBeenCalledWith('t1', '\x15')
    expect(bundle.app.terminals.write).not.toHaveBeenCalledWith('t1', '\x7f')
  })

  it('Ctrl+D is matched on the physical key (non-Latin layouts)', async () => {
    const onClose = vi.fn()
    const { terminal, bundle } = renderTerminal(onClose)
    showPrompt(terminal, bundle)

    // Cyrillic layout: Ctrl+physical-D reports event.key 'в' — the shortcut
    // must still fire through event.code === 'KeyD'.
    expect(pressKey(terminal, { code: 'KeyD', key: 'в', ctrlKey: true })).toBe(false)
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('Backspace at an empty line deletes nothing: Ctrl+D still closes', async () => {
    const onClose = vi.fn()
    const { terminal, bundle } = renderTerminal(onClose)
    showPrompt(terminal, bundle)

    // Backspace at an empty line deletes nothing: the row stays at the base.
    expect(pressKey(terminal, { key: 'Backspace' })).toBe(true)
    act(() => {
      terminal.emitInput('\x7f')
    })
    expect(terminal.buffer.active.rows[0]).toBe(PROMPT)
    expect(pressKey(terminal, { key: 'd', ctrlKey: true })).toBe(false)
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('AltGr characters (ctrlKey+altKey) fill the line: Ctrl+D passes through', async () => {
    const onClose = vi.fn()
    const { terminal, bundle } = renderTerminal(onClose)
    showPrompt(terminal, bundle)

    // Polish-layout AltGr+a → 'ą': both ctrlKey and altKey are true, and the
    // character reaches the PTY as data — a keydown-flag gate missed it.
    expect(pressKey(terminal, { key: 'ą', ctrlKey: true, altKey: true })).toBe(true)
    typeText(terminal, 'ą')
    expect(pressKey(terminal, { key: 'd', ctrlKey: true })).toBe(false)
    expect(onClose).not.toHaveBeenCalled()
    // AltGr+d itself is never the Ctrl+D shortcut (altKey is held).
    expect(pressKey(terminal, { key: 'd', ctrlKey: true, altKey: true })).toBe(true)
    expect(onClose).not.toHaveBeenCalled()
  })

  // Copy/paste (terminal-context feature): Ctrl+C with a selection copies
  // instead of aborting; Ctrl+Shift+C/V are always copy/paste; Ctrl+V/Ctrl+
  // Shift+V paste the clipboard into the PTY through xterm.paste (the same
  // onData path as typing), including full-screen programs by default.
  describe('copy/paste chords', () => {
    function stubClipboard(): {
      writeText: ReturnType<typeof vi.fn>
      readText: ReturnType<typeof vi.fn>
    } {
      const writeText = vi.fn(() => Promise.resolve())
      const readText = vi.fn(() => Promise.resolve('pasted text'))
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { writeText, readText },
      })
      return { writeText, readText }
    }

    it('Ctrl+C with a selection copies to the clipboard instead of aborting the line', async () => {
      const clipboard = stubClipboard()
      const onClose = vi.fn()
      const { terminal, bundle } = renderTerminal(onClose)
      showPrompt(terminal, bundle)

      typeText(terminal, 'abc')
      terminal.setSelection('abc')
      expect(pressKey(terminal, { key: 'c', ctrlKey: true })).toBe(false)
      await waitFor(() => expect(clipboard.writeText).toHaveBeenCalledWith('abc'))
      // Nothing was written to the PTY: no \x03 abort byte left the view.
      expect(bundle.app.terminals.write).not.toHaveBeenCalledWith('t1', '\x03')
      expect(onClose).not.toHaveBeenCalled()
    })

    it('Ctrl+C without a selection keeps aborting the line (no copy call)', async () => {
      const clipboard = stubClipboard()
      const onClose = vi.fn()
      const { terminal, bundle } = renderTerminal(onClose)
      showPrompt(terminal, bundle)

      typeText(terminal, 'abc')
      expect(pressKey(terminal, { key: 'c', ctrlKey: true })).toBe(true)
      expect(clipboard.writeText).not.toHaveBeenCalled()
      act(() => {
        terminal.emitInput('\x03')
        terminal.setCursorRow(PROMPT)
        bundle.emitData(`^C\r\n${PROMPT}`)
      })
      expect(
        vi.mocked(bundle.app.terminals.write).mock.calls.some(([, data]) => data === '\x03'),
      ).toBe(true)
    })

    it('Ctrl+Shift+C copies the selection; Ctrl+Shift+V pastes the clipboard', async () => {
      const clipboard = stubClipboard()
      const onClose = vi.fn()
      const { terminal, bundle } = renderTerminal(onClose)
      showPrompt(terminal, bundle)

      terminal.setSelection('selected output')
      expect(pressKey(terminal, { key: 'c', ctrlKey: true, shiftKey: true })).toBe(false)
      await waitFor(() => expect(clipboard.writeText).toHaveBeenCalledWith('selected output'))
      expect(bundle.app.terminals.write).not.toHaveBeenCalledWith('t1', '\x03')

      expect(pressKey(terminal, { key: 'v', ctrlKey: true, shiftKey: true })).toBe(false)
      await waitFor(() =>
        expect(
          vi
            .mocked(bundle.app.terminals.write)
            .mock.calls.some(([, data]) => data === 'pasted text'),
        ).toBe(true),
      )
      // The paste went through xterm.paste (bracketed paste on the real
      // terminal), not as a raw chord byte.
      expect(terminal.paste).toHaveBeenCalledWith('pasted text')
    })

    it('keeps a terminal without the prompt (bottom or modal) out of the Copy and Paste registry', () => {
      const bundle = createAppMock()
      render(
        <ChatTerminal
          app={bundle.app}
          chatId="bottom-1"
          cwd="D:/code/demo"
          visible
          showPrompt={false}
          onExit={() => undefined}
          onSpawnError={() => undefined}
        />,
      )
      expect(terminalClipboardFor('bottom-1')).toBeNull()
    })

    it('registers action-row Copy and Paste for this chat and removes them on unmount', async () => {
      const clipboard = stubClipboard()
      const { terminal, bundle } = renderTerminal(vi.fn())
      showPrompt(terminal, bundle)
      const entry = terminalClipboardFor('t1')
      expect(entry).not.toBeNull()

      // No selection: nothing copied, the clipboard is untouched.
      await expect(entry?.copy()).resolves.toBe(false)
      expect(clipboard.writeText).not.toHaveBeenCalled()

      terminal.setSelection('selected output')
      await expect(entry?.copy()).resolves.toBe(true)
      expect(clipboard.writeText).toHaveBeenCalledWith('selected output')

      await entry?.paste()
      // Same paste path as Ctrl+Shift+V with exactly the clipboard text: no CR, no submit.
      expect(vi.mocked(terminal.paste).mock.calls).toEqual([['pasted text']])

      clipboard.readText.mockRejectedValueOnce(new Error('denied'))
      await expect(entry?.paste()).rejects.toThrow('denied')

      cleanup()
      expect(terminalClipboardFor('t1')).toBeNull()
    })

    it('Ctrl+V pastes through xterm.paste and the raw \\x16 never reaches the shell', async () => {
      stubClipboard()
      const { terminal, bundle } = renderTerminal(vi.fn())
      showPrompt(terminal, bundle)

      expect(pressKey(terminal, { key: 'v', ctrlKey: true })).toBe(false)
      await waitFor(() => expect(terminal.paste).toHaveBeenCalledWith('pasted text'))
      await waitFor(() =>
        expect(
          vi
            .mocked(bundle.app.terminals.write)
            .mock.calls.some(([, data]) => data === 'pasted text'),
        ).toBe(true),
      )
      expect(
        vi.mocked(bundle.app.terminals.write).mock.calls.some(([, data]) => data === '\x16'),
      ).toBe(false)
    })

    it('empty clipboard pastes nothing (no PTY write, no paste call)', async () => {
      const clipboard = stubClipboard()
      clipboard.readText.mockReturnValue(Promise.resolve(''))
      const { terminal, bundle } = renderTerminal(vi.fn())
      showPrompt(terminal, bundle)

      expect(pressKey(terminal, { key: 'v', ctrlKey: true })).toBe(false)
      await waitFor(() => expect(clipboard.readText).toHaveBeenCalled())
      expect(terminal.paste).not.toHaveBeenCalled()
      expect(bundle.app.terminals.write).not.toHaveBeenCalledWith('t1', 'pasted text')
    })

    // SSH image paste (spec ssh-terminal-image-paste): text wins; an
    // image-only clipboard in an SSH project uploads through main and pastes
    // the returned remote path; other projects keep today's behavior.
    describe('SSH image paste', () => {
      const SSH_CWD = 'ssh://tomek@minipc/srv/app'
      const REMOTE = '/home/tomek/.cache/nekode/paste/clip-20261219-040506-deadbeef.png'

      function stubImageClipboard(png: Blob, text = '') {
        const clipboard = stubClipboard()
        clipboard.readText.mockReturnValue(Promise.resolve(text))
        const read = vi.fn(() =>
          Promise.resolve([
            { types: ['text/plain'], getType: vi.fn() },
            { types: ['image/png'], getType: vi.fn(() => Promise.resolve(png)) },
          ]),
        )
        Object.defineProperty(navigator, 'clipboard', {
          configurable: true,
          value: { ...clipboard, read },
        })
        return { ...clipboard, read }
      }

      function renderAt(cwd: string) {
        const bundle = createAppMock()
        render(
          <ChatTerminal
            app={bundle.app}
            chatId="t1"
            cwd={cwd}
            visible
            onExit={() => undefined}
            onSpawnError={() => undefined}
          />,
        )
        const terminal = mockTerminalInstances[mockTerminalInstances.length - 1]
        showPrompt(terminal, bundle)
        return { terminal, bundle }
      }

      function deferred<T>() {
        let resolve: (value: T) => void = () => undefined
        let reject: (error: unknown) => void = () => undefined
        const promise = new Promise<T>((res, rej) => {
          resolve = res
          reject = rej
        })
        return { promise, resolve, reject }
      }

      // The notice must outlive the 2-second copy notice and be gone after
      // 8 seconds. Fake time only moves forward, so a stalled runner cannot
      // make the gone check flaky; the visible check keeps 5.5 s of margin.
      async function expectPasteErrorNotice(text: string): Promise<void> {
        await waitFor(() =>
          expect(screen.getByTestId(TEST_ID.terminalCopyNotice).textContent).toBe(text),
        )
        // The update landed outside act, so flush its effect (the notice
        // timer) before measuring time from here.
        await act(async () => undefined)
        expect(PASTE_ERROR_NOTICE_MS).toBe(8000)
        act(() => {
          vi.advanceTimersByTime(2500)
        })
        expect(screen.getByTestId(TEST_ID.terminalCopyNotice).textContent).toBe(text)
        act(() => {
          vi.advanceTimersByTime(PASTE_ERROR_NOTICE_MS - 2500)
        })
        expect(screen.queryByTestId(TEST_ID.terminalCopyNotice)).toBeNull()
      }

      it('uploads an image-only clipboard and pastes the remote path without Enter', async () => {
        const bytes = new Uint8Array([137, 80, 78, 71, 0, 255])
        stubImageClipboard(new Blob([bytes], { type: 'image/png' }))
        const { terminal, bundle } = renderAt(SSH_CWD)
        const upload = deferred<string>()
        vi.mocked(bundle.app.terminals.pasteImage).mockReturnValue(upload.promise)

        expect(pressKey(terminal, { key: 'v', ctrlKey: true })).toBe(false)
        await waitFor(() => expect(bundle.app.terminals.pasteImage).toHaveBeenCalledOnce())
        const [terminalId, png] = vi.mocked(bundle.app.terminals.pasteImage).mock.calls[0]
        expect(terminalId).toBe('t1')
        expect(new Uint8Array(png)).toEqual(bytes)
        expect(screen.getByTestId(TEST_ID.terminalCopyNotice).textContent).toBe(
          'Uploading image...',
        )
        expect(terminal.paste).not.toHaveBeenCalled()

        await act(async () => upload.resolve(REMOTE))
        expect(vi.mocked(terminal.paste).mock.calls).toEqual([[REMOTE]])
        expect(screen.queryByTestId(TEST_ID.terminalCopyNotice)).toBeNull()
      })

      it('pastes text when the clipboard holds text and never reads the image', async () => {
        const clipboard = stubImageClipboard(new Blob([new Uint8Array([1])]), 'hello')
        const { terminal, bundle } = renderAt(SSH_CWD)

        expect(pressKey(terminal, { key: 'v', ctrlKey: true, shiftKey: true })).toBe(false)
        await waitFor(() => expect(terminal.paste).toHaveBeenCalledWith('hello'))
        expect(clipboard.read).not.toHaveBeenCalled()
        expect(bundle.app.terminals.pasteImage).not.toHaveBeenCalled()
      })

      it('pastes nothing for an image-only clipboard in a local project', async () => {
        const clipboard = stubImageClipboard(new Blob([new Uint8Array([1])]))
        const { terminal, bundle } = renderAt('D:/code/demo')

        expect(pressKey(terminal, { key: 'v', ctrlKey: true })).toBe(false)
        await waitFor(() => expect(clipboard.readText).toHaveBeenCalled())
        await act(async () => undefined)
        expect(clipboard.read).not.toHaveBeenCalled()
        expect(bundle.app.terminals.pasteImage).not.toHaveBeenCalled()
        expect(terminal.paste).not.toHaveBeenCalled()
      })

      it('ignores a second image paste while an upload is in flight', async () => {
        const clipboard = stubImageClipboard(new Blob([new Uint8Array([1])]))
        const { terminal, bundle } = renderAt(SSH_CWD)
        const upload = deferred<string>()
        vi.mocked(bundle.app.terminals.pasteImage).mockReturnValue(upload.promise)

        // The second chord lands while the first is still reading the clipboard.
        pressKey(terminal, { key: 'v', ctrlKey: true })
        pressKey(terminal, { key: 'v', ctrlKey: true })
        await waitFor(() => expect(bundle.app.terminals.pasteImage).toHaveBeenCalledOnce())
        pressKey(terminal, { key: 'v', ctrlKey: true })
        await act(async () => undefined)
        expect(clipboard.read).toHaveBeenCalledOnce()
        expect(bundle.app.terminals.pasteImage).toHaveBeenCalledOnce()

        await act(async () => upload.resolve(REMOTE))
        expect(vi.mocked(terminal.paste).mock.calls).toEqual([[REMOTE]])
      })

      it('shows the typed error for 8 seconds and pastes nothing when the upload fails', async () => {
        // Timers advance in real time too, so the clipboard promises settle.
        vi.useFakeTimers({ shouldAdvanceTime: true })
        try {
          stubImageClipboard(new Blob([new Uint8Array([1])]))
          const { terminal, bundle } = renderAt(SSH_CWD)
          const message =
            'The SSH host requires interactive authentication. Open a terminal for this project or configure a key or agent.'
          vi.mocked(bundle.app.terminals.pasteImage).mockRejectedValue({
            nekodeAppError: true,
            code: 'auth',
            message,
          })

          pressKey(terminal, { key: 'v', ctrlKey: true })
          await expectPasteErrorNotice(message)
          expect(terminal.paste).not.toHaveBeenCalled()
        } finally {
          vi.useRealTimers()
        }
      })

      it('rejects an image over 20 MiB before calling main and shows the notice for 8 seconds', async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true })
        try {
          stubImageClipboard(new Blob([new Uint8Array(PASTE_IMAGE_MAX_BYTES + 1)]))
          const { terminal, bundle } = renderAt(SSH_CWD)

          pressKey(terminal, { key: 'v', ctrlKey: true })
          await expectPasteErrorNotice('The image is too large to paste (limit 20 MiB).')
          expect(bundle.app.terminals.pasteImage).not.toHaveBeenCalled()
        } finally {
          vi.useRealTimers()
        }
      })

      it('drops the result when the terminal closes during the upload', async () => {
        stubImageClipboard(new Blob([new Uint8Array([1])]))
        const { terminal, bundle } = renderAt(SSH_CWD)
        const upload = deferred<string>()
        vi.mocked(bundle.app.terminals.pasteImage).mockReturnValue(upload.promise)

        pressKey(terminal, { key: 'v', ctrlKey: true })
        await waitFor(() => expect(bundle.app.terminals.pasteImage).toHaveBeenCalledOnce())
        cleanup()
        await act(async () => upload.resolve(REMOTE))
        expect(terminal.paste).not.toHaveBeenCalled()
      })
    })

    // Regression (user report 2026-10-01: Ctrl+V pasted twice): the custom
    // handler's `false` only stops xterm's own key handling — Chromium's
    // default Ctrl+V action still fires a native `paste` event on the hidden
    // xterm-helper-textarea, whose xterm listener pastes a second time. The
    // handler must cancel the default action (preventDefault) exactly like
    // xterm does internally for the raw chord byte it never lets us see.
    it('Ctrl+V cancels the browser default so no second native paste fires', async () => {
      stubClipboard()
      const { terminal, bundle } = renderTerminal(vi.fn())
      showPrompt(terminal, bundle)

      const { allowed, event } = pressKeyEvent(terminal, { key: 'v', ctrlKey: true })
      expect(allowed).toBe(false)
      expect(event.defaultPrevented).toBe(true)
      await waitFor(() => expect(terminal.paste).toHaveBeenCalledWith('pasted text'))
      // Exactly one paste path ran: one xterm.paste and one PTY write.
      expect(terminal.paste).toHaveBeenCalledTimes(1)
      expect(
        vi
          .mocked(bundle.app.terminals.write)
          .mock.calls.filter(([, data]) => data === 'pasted text'),
      ).toHaveLength(1)
    })

    it.each([
      ['full-screen text paste with Shift=false happens once', false, true],
      ['full-screen text paste with Shift=true happens once', true, true],
      ['Ctrl+Shift+V also cancels the browser default', true, false],
    ] as Array<[string, boolean, boolean]>)('%s', async (_name, shiftKey, fullScreen) => {
      stubClipboard()
      const { terminal, bundle } = renderTerminal(vi.fn())
      showPrompt(terminal, bundle)
      if (fullScreen) {
        terminal.buffer.active.type = 'alternate'
      }

      // Consumed and the browser default cancelled in both modes.
      const { allowed, event } = pressKeyEvent(terminal, { key: 'v', ctrlKey: true, shiftKey })
      expect(allowed).toBe(false)
      expect(event.defaultPrevented).toBe(true)
      if (fullScreen) {
        await waitFor(() => expect(terminal.paste).toHaveBeenCalledWith('pasted text'))
        expect(terminal.paste).toHaveBeenCalledTimes(1)
        expect(vi.mocked(bundle.app.terminals.write).mock.calls.map(([, data]) => data)).toEqual([
          'pasted text',
        ])
      }
    })

    it.each([false, true])(
      'with Ctrl+V interception disabled, full-screen Shift=%s uses the expected path',
      async (shiftKey) => {
        const clipboard = stubClipboard()
        const { terminal } = renderTerminal(vi.fn(), false)
        terminal.buffer.active.type = 'alternate'

        const { allowed, event } = pressKeyEvent(terminal, { key: 'v', ctrlKey: true, shiftKey })
        expect(allowed).toBe(!shiftKey)
        expect(event.defaultPrevented).toBe(shiftKey)
        if (shiftKey) {
          await waitFor(() => expect(terminal.paste).toHaveBeenCalledWith('pasted text'))
        } else {
          expect(clipboard.readText).not.toHaveBeenCalled()
          expect(terminal.paste).not.toHaveBeenCalled()
        }
      },
    )

    it.each([true, false])(
      'program paste bypasses Ctrl+V text interception when the setting is %s',
      async (terminalCtrlVPaste) => {
        const clipboard = stubClipboard()
        const { terminal, bundle } = renderTerminal(vi.fn(), terminalCtrlVPaste)
        terminal.buffer.active.type = 'alternate'

        fireEvent.contextMenu(screen.getByTestId('terminal-canvas-t1'))
        const programPaste = screen.getByRole('menuitem', {
          name: 'Paste through program (Ctrl+V)',
        }) as HTMLButtonElement
        expect(programPaste.disabled).toBe(false)
        fireEvent.click(programPaste)

        expect(vi.mocked(bundle.app.terminals.write).mock.calls).toEqual([['t1', '\x16']])
        expect(clipboard.readText).not.toHaveBeenCalled()
        expect(terminal.paste).not.toHaveBeenCalled()
        expect(screen.queryByTestId(TEST_ID.terminalContextMenu)).toBeNull()
        expect(document.activeElement).toBe(screen.getByTestId('terminal-canvas-t1'))

        // Explicit program paste does not change the configured keyboard path.
        expect(pressKey(terminal, { key: 'v', ctrlKey: true })).toBe(!terminalCtrlVPaste)
        if (terminalCtrlVPaste) {
          await waitFor(() => expect(terminal.paste).toHaveBeenCalledWith('pasted text'))
        } else {
          expect(clipboard.readText).not.toHaveBeenCalled()
        }
      },
    )

    it.each([true, false])(
      'menu text paste inserts once in a full-screen program when the setting is %s',
      async (terminalCtrlVPaste) => {
        const clipboard = stubClipboard()
        const { terminal, bundle } = renderTerminal(vi.fn(), terminalCtrlVPaste)
        terminal.buffer.active.type = 'alternate'

        fireEvent.contextMenu(screen.getByTestId('terminal-canvas-t1'))
        fireEvent.click(screen.getByRole('menuitem', { name: 'Paste text (Ctrl+Shift+V)' }))

        await waitFor(() =>
          expect(bundle.app.terminals.write).toHaveBeenCalledWith('t1', 'pasted text'),
        )
        expect(clipboard.readText).toHaveBeenCalledTimes(1)
        expect(terminal.paste).toHaveBeenCalledTimes(1)
        expect(vi.mocked(bundle.app.terminals.write).mock.calls).toEqual([['t1', 'pasted text']])
        expect(screen.queryByTestId(TEST_ID.terminalContextMenu)).toBeNull()
      },
    )

    it('disables program paste at a shell prompt', () => {
      const clipboard = stubClipboard()
      const { terminal, bundle } = renderTerminal(vi.fn())
      showPrompt(terminal, bundle)

      fireEvent.contextMenu(screen.getByTestId('terminal-canvas-t1'))
      const programPaste = screen.getByRole('menuitem', {
        name: 'Paste through program (Ctrl+V)',
      }) as HTMLButtonElement
      expect(programPaste.disabled).toBe(true)
      fireEvent.click(programPaste)
      expect(bundle.app.terminals.write).not.toHaveBeenCalled()
      expect(clipboard.readText).not.toHaveBeenCalled()
    })

    it('rechecks the buffer when a full-screen program exits with the menu open', () => {
      const clipboard = stubClipboard()
      const { terminal, bundle } = renderTerminal(vi.fn())
      terminal.buffer.active.type = 'alternate'

      fireEvent.contextMenu(screen.getByTestId('terminal-canvas-t1'))
      const programPaste = screen.getByTestId(TEST_ID.terminalContextPasteThroughProgram)
      expect((programPaste as HTMLButtonElement).disabled).toBe(false)
      terminal.buffer.active.type = 'normal'
      fireEvent.click(programPaste)

      expect(screen.queryByTestId(TEST_ID.terminalContextMenu)).toBeNull()
      expect(bundle.app.terminals.write).not.toHaveBeenCalled()
      expect(clipboard.readText).not.toHaveBeenCalled()
    })

    it('right-click opens the copy/paste menu and its items act', async () => {
      const clipboard = stubClipboard()
      const { terminal, bundle } = renderTerminal(vi.fn())
      showPrompt(terminal, bundle)
      terminal.setSelection('menu selection')

      // Right-click on the terminal view opens the menu.
      fireEvent.contextMenu(screen.getByTestId('terminal-canvas-t1'))
      expect(screen.getByTestId(TEST_ID.terminalContextMenu)).toBeTruthy()

      // Copy item: copies the selection, closes the menu, no abort byte.
      fireEvent.click(screen.getByTestId(TEST_ID.terminalContextCopy))
      await waitFor(() => expect(clipboard.writeText).toHaveBeenCalledWith('menu selection'))
      expect(bundle.app.terminals.write).not.toHaveBeenCalledWith('t1', '\x03')
      expect(screen.queryByTestId(TEST_ID.terminalContextMenu)).toBeNull()

      // Paste item: clipboard content reaches the PTY through xterm.paste.
      fireEvent.contextMenu(screen.getByTestId('terminal-canvas-t1'))
      fireEvent.click(screen.getByTestId(TEST_ID.terminalContextPaste))
      await waitFor(() => expect(terminal.paste).toHaveBeenCalledWith('pasted text'))
      expect(screen.queryByTestId(TEST_ID.terminalContextMenu)).toBeNull()

      // Select All item: selects the buffer, closes the menu.
      fireEvent.contextMenu(screen.getByTestId('terminal-canvas-t1'))
      fireEvent.click(screen.getByTestId(TEST_ID.terminalContextSelectAll))
      expect(terminal.selectAll).toHaveBeenCalled()
      expect(screen.queryByTestId(TEST_ID.terminalContextMenu)).toBeNull()

      // Escape dismisses the context menu without delivering keys to the PTY
      fireEvent.contextMenu(screen.getByTestId('terminal-canvas-t1'))
      expect(screen.getByTestId(TEST_ID.terminalContextMenu)).toBeTruthy()
      expect(pressKey(terminal, { key: 'a' })).toBe(false)
      const aEvent = new KeyboardEvent('keydown', { key: 'a', bubbles: true, cancelable: true })
      window.dispatchEvent(aEvent)
      expect(aEvent.defaultPrevented).toBe(true)

      fireEvent.keyDown(window, { key: 'Escape' })
      expect(screen.queryByTestId(TEST_ID.terminalContextMenu)).toBeNull()
    })

    // NEKODE-230: Copy all output copies the whole buffer, not the selection.
    function copyAll(): void {
      fireEvent.contextMenu(screen.getByTestId('terminal-canvas-t1'))
      fireEvent.click(screen.getByTestId(TEST_ID.terminalContextCopyAll))
    }

    function fullScreenProgram(terminal: (typeof mockTerminalInstances)[number]): void {
      const alternate = new MockBuffer()
      alternate.type = 'alternate'
      alternate.rows = ['vim screen', '~']
      terminal.buffer.active = alternate
    }

    it('Copy all output copies scrollback and screen and shows a notice', async () => {
      const clipboard = stubClipboard()
      const { terminal } = renderTerminal(vi.fn())
      terminal.buffer.normal.rows = ['$ ls   ', 'a.txt  b.txt', '$ ', '', '']
      terminal.setSelection('a.txt')

      copyAll()

      await waitFor(() => expect(clipboard.writeText).toHaveBeenCalledWith('$ ls\na.txt  b.txt\n$'))
      expect(screen.queryByTestId(TEST_ID.terminalContextMenu)).toBeNull()
      expect(screen.getByTestId(TEST_ID.terminalCopyNotice).textContent).toBe('Copied 3 lines')
    })

    it('Copy all output copies the full-screen program screen by default', async () => {
      const clipboard = stubClipboard()
      const { terminal } = renderTerminal(vi.fn())
      terminal.buffer.normal.rows = ['$ vim notes.md']
      fullScreenProgram(terminal)

      copyAll()

      await waitFor(() => expect(clipboard.writeText).toHaveBeenCalledWith('vim screen\n~'))
    })

    it('Copy all output copies the shell history in full-screen programs when the setting is on', async () => {
      const clipboard = stubClipboard()
      const { terminal } = renderTerminal(vi.fn(), undefined, undefined, true)
      terminal.buffer.normal.rows = ['$ vim notes.md']
      fullScreenProgram(terminal)

      copyAll()

      await waitFor(() => expect(clipboard.writeText).toHaveBeenCalledWith('$ vim notes.md'))
      expect(screen.getByTestId(TEST_ID.terminalCopyNotice).textContent).toBe('Copied 1 line')
    })

    it('Copy all output of an empty terminal writes nothing and says so', () => {
      const clipboard = stubClipboard()
      renderTerminal(vi.fn())

      copyAll()

      expect(clipboard.writeText).not.toHaveBeenCalled()
      expect(screen.getByTestId(TEST_ID.terminalCopyNotice).textContent).toBe('Nothing to copy')
    })

    it('Copy all output reports a clipboard failure', async () => {
      const clipboard = stubClipboard()
      clipboard.writeText.mockReturnValue(Promise.reject(new Error('denied')))
      const { terminal } = renderTerminal(vi.fn())
      terminal.buffer.normal.rows = ['output']

      copyAll()

      await waitFor(() =>
        expect(screen.getByTestId(TEST_ID.terminalCopyNotice).textContent).toBe('Copy failed'),
      )
    })

    it('the Copy all output notice disappears after two seconds', async () => {
      vi.useFakeTimers()
      try {
        stubClipboard()
        const { terminal } = renderTerminal(vi.fn())
        terminal.buffer.normal.rows = ['output']
        copyAll()
        // Let the clipboard promise settle without advancing timers.
        await act(async () => {
          await Promise.resolve()
          await Promise.resolve()
        })
        expect(screen.getByTestId(TEST_ID.terminalCopyNotice).textContent).toBe('Copied 1 line')

        // A second copy with the same text restarts the two seconds.
        act(() => {
          vi.advanceTimersByTime(1500)
        })
        copyAll()
        await act(async () => {
          await Promise.resolve()
          await Promise.resolve()
        })
        act(() => {
          vi.advanceTimersByTime(1999)
        })
        expect(screen.getByTestId(TEST_ID.terminalCopyNotice)).toBeTruthy()
        act(() => {
          vi.advanceTimersByTime(1)
        })
        expect(screen.queryByTestId(TEST_ID.terminalCopyNotice)).toBeNull()
      } finally {
        vi.useRealTimers()
      }
    })
  })

  it('double Ctrl+D at a non-empty line never closes (emulated delete-char keeps the line non-empty)', async () => {
    const onClose = vi.fn()
    const { terminal, bundle } = renderTerminal(onClose)
    showPrompt(terminal, bundle)

    typeText(terminal, 'a')
    // First Ctrl+D emulates delete-char: at the end of a non-empty line it
    // deletes nothing — 'a' stays (the raw \\x04 would have become a ^D
    // glyph in the user's shell instead).
    expect(pressKey(terminal, { key: 'd', ctrlKey: true })).toBe(false)
    await waitFor(() => expect(bundle.app.terminals.write).toHaveBeenCalledWith('t1', '\x1b[3~'))
    expect(bundle.app.terminals.write).not.toHaveBeenCalledWith('t1', '\x04')
    expect(terminal.buffer.active.rows[0]).toBe(`${PROMPT}a`)
    // The line still holds 'a': a second Ctrl+D must not close either.
    expect(pressKey(terminal, { key: 'd', ctrlKey: true })).toBe(false)
    expect(onClose).not.toHaveBeenCalled()

    // Control: visibly erasing 'a' opens the gate again.
    backspace(terminal, 1)
    expect(pressKey(terminal, { key: 'd', ctrlKey: true })).toBe(false)
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('Enter resets the gate and the next prompt becomes the new base (prompt change)', async () => {
    const onClose = vi.fn()
    const { terminal, bundle } = renderTerminal(onClose)
    showPrompt(terminal, bundle)

    typeText(terminal, 'cd ..')
    expect(pressKey(terminal, { key: 'Enter' })).toBe(true)
    act(() => {
      terminal.emitInput('\r')
    })
    // The command output ends with a NEW prompt on a fresh row (cd changed
    // the prompt); the reset thaws the base, so this prompt is collected.
    act(() => {
      const buffer = terminal.buffer.active
      buffer.cursorY = 1
      buffer.cursorX = 0
      terminal.echo('PS D:\\other> ')
      bundle.emitData('\r\nPS D:\\other> ')
    })

    typeText(terminal, 'abc')
    backspace(terminal, 3)
    expect(terminal.buffer.active.rows[1]).toBe('PS D:\\other> ')
    expect(pressKey(terminal, { key: 'd', ctrlKey: true })).toBe(false)
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('Ctrl+C aborts the line and the redrawn prompt becomes the new base', async () => {
    const onClose = vi.fn()
    const { terminal, bundle } = renderTerminal(onClose)
    showPrompt(terminal, bundle)

    typeText(terminal, 'abc')
    expect(pressKey(terminal, { key: 'c', ctrlKey: true })).toBe(true)
    // The shell aborts the line and redraws its prompt.
    act(() => {
      terminal.emitInput('\x03')
      terminal.setCursorRow(PROMPT)
      bundle.emitData(`^C\r\n${PROMPT}`)
    })
    expect(terminal.buffer.active.rows[0]).toBe(PROMPT)

    expect(pressKey(terminal, { key: 'd', ctrlKey: true })).toBe(false)
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  // --- Attention detection wiring (chat attention badge spec) --------------
  // ChatTerminal owns only the parser subscriptions and the delivered-input
  // report; the state lives in the workspace (integration there and in
  // App.test). Here the raw stream forms reach the terminal view directly.
  describe('attention detection', () => {
    function renderTerminalWithAttention(onClose = vi.fn()): {
      terminal: (typeof mockTerminalInstances)[number]
      bundle: AppMockBundle
      onAttention: ReturnType<typeof vi.fn>
      onInputDelivered: ReturnType<typeof vi.fn>
    } {
      const onAttention = vi.fn()
      const onInputDelivered = vi.fn()
      const bundle = createAppMock()
      render(
        <ChatTerminal
          app={bundle.app}
          chatId="t1"
          cwd="D:/code/demo"
          visible
          onExit={() => undefined}
          onClose={onClose}
          onSpawnError={() => undefined}
          onAttention={onAttention}
          onInputDelivered={onInputDelivered}
        />,
      )
      return {
        terminal: mockTerminalInstances[mockTerminalInstances.length - 1],
        bundle,
        onAttention,
        onInputDelivered,
      }
    }

    it('AC1: a standalone BEL reports attention', () => {
      const { bundle, onAttention } = renderTerminalWithAttention()
      act(() => {
        bundle.emitData('agent done\x07')
      })
      expect(onAttention).toHaveBeenCalledTimes(1)
      expect(onAttention).toHaveBeenCalledWith({ message: null })
    })

    it('AC2: the discriminator fails when detection counts raw BEL bytes', () => {
      const { terminal, bundle, onAttention } = renderTerminalWithAttention()
      // Pinned so the mock cannot silently drift toward byte scanning: if the
      // parser ever reports this title-set BEL as a bell, a raw-byte detector
      // would pass this suite while the production behavior breaks (spec
      // Business rules). The consumer assertion keeps this test discriminating
      // even though ChatTerminal itself forwards both callback shapes.
      const bellSpy = vi.fn()
      terminal.onBell(bellSpy)
      act(() => {
        bundle.emitData('\x1b]2;title\x07after')
      })
      expect(bellSpy).not.toHaveBeenCalled()
      expect(onAttention).not.toHaveBeenCalled()
    })

    it('AC3: OSC 9 with a message reports the text; empty message reports null; unterminated reports nothing', () => {
      const { bundle, onAttention } = renderTerminalWithAttention()
      act(() => {
        bundle.emitData('\x1b]9;Claude needs your permission\x07')
      })
      expect(onAttention).toHaveBeenCalledTimes(1)
      expect(onAttention).toHaveBeenCalledWith({ message: 'Claude needs your permission' })

      act(() => {
        bundle.emitData('\x1b]9;\x07')
      })
      expect(onAttention).toHaveBeenCalledTimes(2)
      expect(onAttention).toHaveBeenCalledWith({ message: null })

      act(() => {
        bundle.emitData('\x1b]9;never terminated')
      })
      expect(onAttention).toHaveBeenCalledTimes(2)
    })

    it('AC3: ST-terminated OSC 9 (ESC \\) reports attention and leaves no residue', () => {
      const { bundle, onAttention } = renderTerminalWithAttention()
      act(() => {
        bundle.emitData('\x1b]9;done\x1b\\next prompt stays text')
      })
      expect(onAttention).toHaveBeenCalledTimes(1)
      expect(onAttention).toHaveBeenCalledWith({ message: 'done' })
    })

    it('session-titles: reports cleaned OSC 0/2 titles once per change and ignores OSC 1', () => {
      const onTitleChange = vi.fn()
      const bundle = createAppMock()
      render(
        <ChatTerminal
          app={bundle.app}
          chatId="t1"
          cwd="D:/code/demo"
          visible
          onExit={() => undefined}
          onSpawnError={() => undefined}
          onTitleChange={onTitleChange}
        />,
      )
      const terminal = mockTerminalInstances[mockTerminalInstances.length - 1]
      const stream = '\x1b]2;\u2802 Fix login bug\x07\x1b]0;\u2810 Fix login bug\x07'
      act(() => {
        bundle.emitData(stream)
      })
      expect(onTitleChange).toHaveBeenCalledTimes(1)
      expect(onTitleChange).toHaveBeenLastCalledWith('Fix login bug')

      act(() => {
        bundle.emitData('\x1b]1;icon name\x07')
      })
      expect(onTitleChange).toHaveBeenCalledTimes(1)

      act(() => {
        bundle.emitData('\x1b]2;C:\\Windows\\System32\\cmd.exe\x07')
      })
      expect(onTitleChange).toHaveBeenCalledTimes(2)
      expect(onTitleChange).toHaveBeenLastCalledWith('')
      // Passive: the title bytes reach the view unchanged.
      expect(terminal.written).toContain(stream)
    })

    it('session-titles: unmounting a view with a title clears it; one without a title stays silent', () => {
      const onTitleChange = vi.fn()
      const bundle = createAppMock()
      const props = {
        app: bundle.app,
        cwd: 'D:/code/demo',
        visible: true,
        onExit: () => undefined,
        onSpawnError: () => undefined,
        onTitleChange,
      }
      const titled = render(<ChatTerminal {...props} chatId="t1" />)
      act(() => {
        bundle.emitData('\x1b]2;vim notes.md\x07')
      })
      titled.unmount()
      expect(onTitleChange.mock.calls).toEqual([['vim notes.md'], ['']])

      onTitleChange.mockClear()
      render(<ChatTerminal {...props} chatId="t2" />).unmount()
      expect(onTitleChange).not.toHaveBeenCalled()
    })

    it('ssh-session-cwd: reports OSC 7 directories once per change and clears on unmount', () => {
      const onCwdChange = vi.fn()
      const bundle = createAppMock()
      const view = render(
        <ChatTerminal
          app={bundle.app}
          chatId="t1"
          cwd="D:/code/demo"
          visible
          onExit={() => undefined}
          onSpawnError={() => undefined}
          onCwdChange={onCwdChange}
        />,
      )
      act(() => {
        bundle.emitData('\x1b]7;file://laptop/home/tomek\x07\x1b]7;file://laptop/home/tomek\x07')
      })
      expect(onCwdChange.mock.calls).toEqual([['/home/tomek']])
      act(() => {
        bundle.emitData('\x1b]7;file://laptop/bad%zz\x07\x1b]7;file://laptop/home/a%20b\x07')
      })
      expect(onCwdChange.mock.calls).toEqual([['/home/tomek'], ['/home/a b']])
      view.unmount()
      expect(onCwdChange).toHaveBeenLastCalledWith('')
    })

    it('detection is passive: BEL and OSC bytes reach the terminal view unchanged', () => {
      const { terminal, bundle } = renderTerminalWithAttention()
      act(() => {
        bundle.emitData('\x1b]9;notify\x07tail\x07')
      })
      expect(terminal.written).toContain('\x1b]9;notify\x07tail\x07')
    })

    it('AC11: answers the OSC 99 capability query without reporting delivered input', () => {
      const { terminal, bundle, onAttention, onInputDelivered } = renderTerminalWithAttention()
      const query = '\x1b]99;i=opentui-notifications:p=?;\x1b\\'
      act(() => {
        bundle.emitData(query)
      })
      expect(bundle.app.terminals.write).toHaveBeenCalledTimes(1)
      expect(bundle.app.terminals.write).toHaveBeenCalledWith(
        't1',
        '\x1b]99;i=opentui-notifications:p=?;p=title,body\x1b\\',
      )
      expect(onInputDelivered).not.toHaveBeenCalled()
      expect(onAttention).not.toHaveBeenCalled()
      expect(terminal.written).toContain(query)
      // The reply echoed back through the stream is not answered again.
      act(() => {
        bundle.emitData('\x1b]99;i=opentui-notifications:p=?;p=title,body\x1b\\')
      })
      expect(bundle.app.terminals.write).toHaveBeenCalledTimes(1)
    })

    it('AC12: an OSC 99 notice reports attention with its text', () => {
      const { bundle, onAttention } = renderTerminalWithAttention()
      act(() => {
        bundle.emitData('\x1b]99;i=1:d=0;OpenCode\x1b\\\x1b]99;i=1:p=body;Needs input\x1b\\')
      })
      expect(onAttention).toHaveBeenCalledTimes(1)
      expect(onAttention).toHaveBeenCalledWith({ message: 'OpenCode: Needs input' })
      expect(bundle.app.terminals.write).not.toHaveBeenCalled()
    })

    it('AC11: a view without an attention consumer (bottom panel) does not reply', () => {
      const bundle = createAppMock()
      render(
        <ChatTerminal
          app={bundle.app}
          chatId="b1"
          cwd="D:/code/demo"
          visible
          showPrompt={false}
          onExit={() => undefined}
          onClose={() => undefined}
          onSpawnError={() => undefined}
        />,
      )
      act(() => {
        bundle.emitData('\x1b]99;i=opentui-notifications:p=?;\x1b\\')
      })
      expect(bundle.app.terminals.write).not.toHaveBeenCalled()
    })

    it('AC6: typed input reports delivered input; focus reports do not', () => {
      const { terminal, onInputDelivered } = renderTerminalWithAttention()
      act(() => {
        terminal.emitInput('abc')
      })
      expect(onInputDelivered).toHaveBeenCalledTimes(1)
      act(() => {
        terminal.emitInput('\x1b[I')
      })
      expect(onInputDelivered).toHaveBeenCalledTimes(1)
    })

    it('swallows panel chords (Ctrl+B and Ctrl+Alt+B) in custom key event handler', () => {
      const { terminal, bundle } = renderTerminal(vi.fn())
      expect(pressKey(terminal, { code: 'KeyB', ctrlKey: true })).toBe(false)
      expect(pressKey(terminal, { code: 'KeyB', ctrlKey: true, altKey: true })).toBe(false)
      expect(bundle.app.terminals.write).not.toHaveBeenCalled()
    })
  })
})
