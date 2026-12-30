import { createBottomTabId } from '@shared/bottom-tab-id'
import { emptyGitWorktree, IPC_CHANNEL } from '@shared/ipc-contract'
import { APP_ERROR_MARKER, AppError, parseAppErrorPayload } from '@shared/ipc-error'
import type { IpcMain, IpcMainInvokeEvent } from 'electron'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  type PtyFactory,
  type PtyProcessLike,
  type PtySpawnOptions,
  TerminalService,
} from '../services/terminal/terminal-service'
import { hostPath } from '../test-support/host-path'
import { registerAppIpcHandlers } from './ipc-handlers'
import { notificationsTestStub } from './notifications-test-stub'
import { pluginsTestStub } from './plugins-test-stub'
import { resumeSourcesTestStub } from './resume-sources-test-stub'
import type { AppServices } from './service-registry'
import { usageTestStub } from './usage-test-stub'

// Tests omit or trace entries at registration. The handlers close over that map.
const validationTestControl = vi.hoisted(() => ({
  omitChannel: null as string | null,
  traceParse: null as Set<string> | null,
  parseOrder: null as string[] | null,
}))

// ipc-handlers.ts imports dialog at runtime. Mocking electron keeps the suite
// independent of the lazily downloaded Electron binary (electron/index.js runs
// install.js on import when dist is absent, which fails on CI runners).
vi.mock('electron', () => ({
  dialog: { showOpenDialog: vi.fn() },
}))

vi.mock('./ipc-validation', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./ipc-validation')>()
  return {
    ...actual,
    buildValidatedChannels(services: Parameters<typeof actual.buildValidatedChannels>[0]) {
      let entries = actual.buildValidatedChannels(services)
      const trace = validationTestControl.traceParse
      const order = validationTestControl.parseOrder
      if (trace !== null && order !== null) {
        entries = entries.map((entry) => {
          if (!trace.has(entry.channel)) return entry
          return {
            ...entry,
            parse(payload: unknown[]) {
              order.push(entry.channel)
              return entry.parse(payload)
            },
          }
        })
      }
      const omit = validationTestControl.omitChannel
      if (omit === null) return entries
      return entries.filter((entry) => entry.channel !== omit)
    },
  }
})

afterEach(() => {
  validationTestControl.omitChannel = null
  validationTestControl.traceParse = null
  validationTestControl.parseOrder = null
})

/** Session state as callers observe it: a live write, or its rejection code. */
function writeCode(terminals: TerminalService, chatId: string): string {
  try {
    terminals.write(chatId, '')
    return 'running'
  } catch (error) {
    return error instanceof AppError ? (error.code ?? 'unknown') : 'unknown'
  }
}

function fakeAgentProfiles(): AppServices['agentProfiles'] {
  return {
    get: vi.fn(() => ({ defaultId: null, profiles: [] })),
    libraryGet: vi.fn(() => ({ version: 1 as const, profiles: [] })),
    templatesGet: vi.fn(() => []),
    put: vi.fn(() => ({ version: 1 as const, profiles: [] })),
    delete: vi.fn(() => ({ version: 1 as const, profiles: [] })),
    selectionGet: vi.fn(() => ({ version: 1 as const, selectedIds: [], defaultId: null })),
    selectionSet: vi.fn(() => ({ version: 1 as const, selectedIds: [], defaultId: null })),
    assertRemovable: vi.fn(),
    testHeadless: vi.fn(async () => ({ text: 'OK' })),
    shutdownHeadless: vi.fn(),
    cleanupProject: vi.fn(),
  }
}

function fakeAi(): AppServices['ai'] {
  const empty = () => ({ version: 1 as const, defaultProfileId: null, consumers: {} })
  return {
    selectionGet: vi.fn(empty),
    selectionSet: vi.fn(empty),
    projectSelectionGet: vi.fn(empty),
    projectSelectionSet: vi.fn(empty),
    consumersList: vi.fn(() => []),
    run: vi.fn(async () => ({ text: 'answer' })),
    cancel: vi.fn(),
    cleanupProject: vi.fn(),
  }
}

function fakeChats(rows: Array<{ id: string; projectId: string; name: string }> = []) {
  return {
    list: vi.fn((projectId: string) => rows.filter((chat) => chat.projectId === projectId)),
    create: vi.fn(() => rows[0]),
    createWithAgent: vi.fn(() => rows[0]),
    remove: vi.fn(),
    rename: vi.fn((chatId: string, name: string | null) => ({
      id: chatId,
      projectId: 'p1',
      name: 'n',
      ...(name ? { customName: name } : {}),
    })),
    setHidden: vi.fn((chatId: string) => ({ id: chatId, projectId: 'p1', name: 'n' })),
    contextUsage: vi.fn(() => ({})),
  }
}

/**
 * A real TerminalService over a fake PTY factory, with the shell-selection
 * surface the registry reads. One factory for every PTY declaration.
 */
function realTerminals(createPty: PtyFactory) {
  return Object.assign(new TerminalService({ createPty, isDirectory: () => true }), {
    shellName: vi.fn(() => 'PowerShell'),
    commandState: vi.fn(async () => 'idle' as const),
    shellList: vi.fn(() => [{ id: 'default' as const, label: 'PowerShell' }]),
    shellDetect: vi.fn(() => [{ id: 'default' as const, label: 'PowerShell' }]),
    shellAddCustom: vi.fn(() => ({ id: 'custom:D:\\sh.exe' as const, label: 'sh.exe' })),
    pasteImage: vi.fn(async () => '/home/u/.cache/nekode/paste/clip.png'),
  })
}

function fakeActions(): AppServices['actions'] {
  return {
    list: vi.fn(async () => ({ actions: [], files: [] })),
    create: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
    execute: vi.fn(),
    status: vi.fn(),
    trust: vi.fn(),
    moveToFile: vi.fn(),
    createFile: vi.fn(),
    stopForProject: vi.fn(),
    stopAll: vi.fn(),
    watchFiles: vi.fn(),
    onChanged: vi.fn(() => () => undefined),
  }
}

function fakeDictation(): AppServices['dictation'] {
  return {
    desktopSetup: vi.fn(),
    desktopConfigure: vi.fn(),
    desktopActivate: vi.fn(async () => {}),
    status: vi.fn(),
    testConnection: vi.fn(),
    refreshModels: vi.fn(),
    dictionaryList: vi.fn(),
    getSettings: vi.fn(),
    setSettings: vi.fn(),
    start: vi.fn(),
    audio: vi.fn(),
    cancel: vi.fn(),
    onResult: vi.fn(() => () => undefined),
    shutdown: vi.fn(),
    providersList: vi.fn(),
    providersTestConnection: vi.fn(),
    providersDiscoverModels: vi.fn(),
    providersGetConfig: vi.fn(),
    providersSetConfig: vi.fn(),
    getActiveProvider: vi.fn(),
    setActiveProvider: vi.fn(),
    dictionaryAdd: vi.fn(),
    dictionaryUpdate: vi.fn(),
    dictionaryDelete: vi.fn(),
    dictionaryToggle: vi.fn(),
    postProcessingGetSettings: vi.fn(),
    postProcessingSetSettings: vi.fn(),
  }
}

// Registered-handler tests (plan carry-over: the previous stub tests never
// invoked the handlers, leaving sender guarding, payload slicing and the
// dialog flow uncovered). A fake IpcMain captures the registered callbacks.

/** Minimal fake PTY (no real processes): records kill() for teardown asserts. */
class FakePty implements PtyProcessLike {
  readonly pid: number
  readonly options: PtySpawnOptions
  killCount = 0

  constructor(pid: number, options: PtySpawnOptions) {
    this.pid = pid
    this.options = options
  }

  write(): void {}
  resize(): void {}
  kill(): void {
    this.killCount += 1
  }
  onData(): { dispose(): void } {
    return { dispose: () => undefined }
  }
  onExit(): { dispose(): void } {
    return { dispose: () => undefined }
  }
}

type Handler = (event: IpcMainInvokeEvent, ...payload: unknown[]) => unknown

function createFakeIpcMain(): {
  ipcMain: IpcMain
  invoke: (
    channel: string,
    payload: unknown[],
    url?: string,
    mainFrame?: boolean,
    senderId?: number,
  ) => unknown
} {
  const handlers = new Map<string, Handler>()
  const ipcMain = {
    handle: (channel: string, handler: Handler) => {
      handlers.set(channel, handler)
    },
  } as unknown as IpcMain
  function invoke(
    channel: string,
    payload: unknown[],
    url = 'file:///renderer/index.html',
    mainFrame = true,
    senderId = 1,
  ) {
    const handler = handlers.get(channel)
    if (handler === undefined) {
      throw new Error(`no handler registered for ${channel}`)
    }
    // The handler asserts senderFrame === sender.mainFrame (main-frame only).
    const frame = { url }
    const event = {
      senderFrame: frame,
      sender: { id: senderId, mainFrame: mainFrame ? frame : {} },
    } as unknown as IpcMainInvokeEvent
    return handler(event, ...payload)
  }
  return { ipcMain, invoke }
}

interface Harness {
  services: AppServices
  broadcasts: Array<{ channel: string; chatId: string; payload: string | number }>
  invoke: ReturnType<typeof createFakeIpcMain>['invoke']
  showOpenDialog: ReturnType<typeof vi.fn>
  openPreviewWindow: ReturnType<typeof vi.fn>
  copyWindowScreenshot: ReturnType<typeof vi.fn>
}

interface HarnessOverrides {
  terminals?: AppServices['terminals']
  chats?: AppServices['chats']
}

/** The desktop-window identity every harness declaration starts from. */
const HARNESS_DESKTOP_HANDLE = '123'

function createHarness(
  desktopHandle: string | null = HARNESS_DESKTOP_HANDLE,
  overrides: HarnessOverrides = {},
): Harness {
  const terminalListeners: {
    data: Array<(chatId: string, data: string) => void>
    exit: Array<(chatId: string, exitCode: number) => void>
  } = { data: [], exit: [] }

  const chats: AppServices['chats'] = overrides.chats ?? {
    list: vi.fn(() => []),
    create: vi.fn(() => ({ id: 't1', projectId: 'p1', name: 'n' })),
    createWithAgent: vi.fn(() => ({ id: 't1', projectId: 'p1', name: 'n' })),
    remove: vi.fn(),
    rename: vi.fn((chatId: string, name: string | null) => ({
      id: chatId,
      projectId: 'p1',
      name: 'n',
      ...(name ? { customName: name } : {}),
    })),
    setHidden: vi.fn((chatId: string) => ({ id: chatId, projectId: 'p1', name: 'n' })),
    contextUsage: vi.fn(() => ({})),
  }
  const terminals: AppServices['terminals'] = overrides.terminals ?? {
    create: vi.fn(() => 't1'),
    write: vi.fn(),
    resize: vi.fn(),
    shellName: vi.fn(() => 'PowerShell'),
    commandState: vi.fn(async () => 'idle' as const),
    shellList: vi.fn(() => [{ id: 'default' as const, label: 'PowerShell' }]),
    shellDetect: vi.fn(() => [{ id: 'default' as const, label: 'PowerShell' }]),
    shellAddCustom: vi.fn(() => ({ id: 'custom:D:\\sh.exe' as const, label: 'sh.exe' })),
    pasteImage: vi.fn(async () => '/home/u/.cache/nekode/paste/clip.png'),
    terminate: vi.fn(),
    terminateProjectBottom: vi.fn(),
    terminateAll: vi.fn(),
    shutdown: vi.fn(async () => {}),
    runningCount: vi.fn(() => 0),
    onData: (listener) => {
      terminalListeners.data.push(listener)
      return () => undefined
    },
    onExit: (listener) => {
      terminalListeners.exit.push(listener)
      return () => undefined
    },
  }

  const services: AppServices = {
    plugins: pluginsTestStub(),
    notifications: notificationsTestStub(),
    resumeSources: resumeSourcesTestStub(),
    usage: usageTestStub(),
    appUpdate: {
      latest: async () => ({ canInstall: false, version: null, error: null }),
      download: async () => undefined,
      launch: async () => undefined,
    },
    dictation: fakeDictation(),
    actions: fakeActions(),
    projects: {
      wslDirectories: vi.fn(() => []),
      wslDistributions: vi.fn(() => []),
      addWsl: vi.fn(),
      addSsh: vi.fn(),
      list: vi.fn(() => []),
      add: vi.fn((path: string) => ({
        id: 'p1',
        name: 'demo',
        path,
        runtimeLabel: null,
      })),
      remove: vi.fn(),
    },
    chats,
    state: { get: vi.fn(() => null), set: vi.fn(), delete: vi.fn() },
    terminals,
    git: {
      getStatus: vi.fn(() =>
        Promise.resolve({ branch: 'main', dirty: false, worktree: emptyGitWorktree() }),
      ),
      fileStatuses: vi.fn(() => Promise.resolve({})),
      fileChanges: vi.fn(() => Promise.resolve({ kind: 'none' as const })),
      branches: vi.fn(() => Promise.resolve({ folder: null, worktrees: [] })),
      sync: vi.fn(() => Promise.resolve()),
    },
    files: {
      list: vi.fn(() => Promise.resolve([])),
      read: vi.fn(() => Promise.resolve({ kind: 'text' as const, content: '', language: null })),
      openHtml: vi.fn(() => Promise.resolve()),
      openExternal: vi.fn(() => Promise.resolve()),
      openRoot: vi.fn(() => Promise.resolve()),
      showInFolder: vi.fn(() => Promise.resolve()),
      trash: vi.fn(() => Promise.resolve()),
      classifyTerminalLine: vi.fn(() => Promise.resolve({ projectId: null, links: [] })),
      openHostPath: vi.fn(() => Promise.resolve()),
    },
    kanban: {
      adaptersList: vi.fn(() => []),
      getConfig: vi.fn(() => ({ adapterId: null, values: {}, secretKeys: [] })),
      setConfig: vi.fn(),
      test: vi.fn(() => Promise.resolve()),
      listBoard: vi.fn(() =>
        Promise.resolve({
          states: [],
          items: [],
        }),
      ),
      createItem: vi.fn(() => Promise.resolve({} as never)),
      updateItem: vi.fn(() => Promise.resolve({} as never)),
      getItem: vi.fn(() => Promise.resolve({} as never)),
      getComments: vi.fn(() => Promise.resolve([])),
      bindLocalFile: vi.fn(() => Promise.resolve()),
      skillPreview: vi.fn(() => Promise.resolve({} as never)),
      writeSkill: vi.fn(() => Promise.resolve()),
      launchTask: vi.fn(() => Promise.resolve({} as never)),
      cleanupProject: vi.fn(),
      dropLaunchProject: vi.fn(),
      blocksProjectShell: vi.fn(() => false),
    },
    taskProgress: {
      adaptersList: vi.fn(() => ({ adapters: [], warnings: [] })),
      getBinding: vi.fn(() => ({ adapterId: null, config: {} })),
      saveBinding: vi.fn(),
      test: vi.fn(() => Promise.resolve({ ok: true as const, summary: 'ok' })),
      observe: vi.fn(),
      get: vi.fn(() => null),
      refresh: vi.fn(() => true),
      onChanged: vi.fn(() => () => undefined),
      setVisible: vi.fn(),
      shutdown: vi.fn(),
      cleanupProject: vi.fn(),
    },
    agentProfiles: fakeAgentProfiles(),
    ai: fakeAi(),
    dialogs: {
      pickDirectory: vi.fn(() => Promise.resolve(null)),
    },
  }

  const broadcasts: Array<{ channel: string; chatId: string; payload: string | number }> = []
  const { ipcMain, invoke } = createFakeIpcMain()
  const showOpenDialog = vi.fn(() => Promise.resolve({ canceled: true, filePaths: [] as string[] }))
  const openPreviewWindow = vi.fn((_projectId: string, _relativePath: string) => Promise.resolve())
  const copyWindowScreenshot = vi.fn((_contents: unknown) => Promise.resolve())
  registerAppIpcHandlers(ipcMain, services, {
    desktopWindow: () => desktopHandle,
    openPreviewWindow,
    copyWindowScreenshot,
    isPreviewSender: (webContentsId) => webContentsId === 99,
    showOpenDialog: showOpenDialog as never,
    trustedRendererUrls: ['file:///renderer/index.html'],
    broadcast: (channel, chatId, payload) => {
      broadcasts.push({ channel, chatId, payload })
    },
  })

  // Expose the listener arrays for event fan-out tests via the services mock.
  ;(services as unknown as { __listeners: typeof terminalListeners }).__listeners =
    terminalListeners

  return { services, broadcasts, invoke, showOpenDialog, openPreviewWindow, copyWindowScreenshot }
}

describe('usage IPC authorization', () => {
  it.each([
    ['read', IPC_CHANNEL.usageRead, []],
    ['refresh', IPC_CHANNEL.usageRefresh, [{ connectionId: 'account' }]],
    ['getSettings', IPC_CHANNEL.usageGetSettings, []],
    ['listAdapters', IPC_CHANNEL.usageListAdapters, []],
    ['pickFile', IPC_CHANNEL.usagePickFile, [false]],
    ['getEnabled', IPC_CHANNEL.usageGetEnabled, []],
    ['setEnabled', IPC_CHANNEL.usageSetEnabled, [true]],
    [
      'saveSettings',
      IPC_CHANNEL.usageSaveSettings,
      [
        {
          connections: [],
          pin: null,
          export: { enabled: false, path: null },
        },
      ],
    ],
    [
      'test',
      IPC_CHANNEL.usageTest,
      [
        {
          id: 'fixture',
          label: 'Fixture',
          serviceId: 'test',
          adapterId: 'fixture',
          enabled: false,
          config: { path: 'C:/fixture.json' },
        },
      ],
    ],
  ] as const)('routes only trusted usage %s calls', (method, channel, payload) => {
    const { invoke, services } = createHarness()
    expect(() => invoke(channel, [...payload], 'https://untrusted.example/')).toThrow(
      'Rejected untrusted IPC sender.',
    )
    expect(() => invoke(channel, [...payload], 'file:///renderer/index.html', false)).toThrow(
      'Rejected untrusted IPC sender.',
    )
    expect(services.usage[method]).not.toHaveBeenCalled()
    invoke(channel, [...payload])
    expect(services.usage[method]).toHaveBeenCalledExactlyOnceWith(...payload)
  })
})

describe('notifications IPC (notifications spec rule 5)', () => {
  const input = { kind: 'success', title: 'Quick notes', message: 'Note copied' }
  it.each([
    ['show', IPC_CHANNEL.notificationsShow, [input]],
    ['list', IPC_CHANNEL.notificationsList, []],
    ['dismiss', IPC_CHANNEL.notificationsDismiss, ['n1']],
    ['clear', IPC_CHANNEL.notificationsClear, []],
    ['markAllRead', IPC_CHANNEL.notificationsMarkAllRead, []],
  ] as const)('routes only trusted main-window %s calls', (method, channel, payload) => {
    const { invoke, services } = createHarness()
    expect(() => invoke(channel, [...payload], 'https://untrusted.example/')).toThrow(
      'Rejected untrusted IPC sender.',
    )
    expect(() => invoke(channel, [...payload], 'file:///renderer/index.html', false)).toThrow(
      'Rejected untrusted IPC sender.',
    )
    expect(() => invoke(channel, [...payload], 'file:///renderer/index.html', true, 99)).toThrow(
      'Rejected untrusted IPC sender.',
    )
    expect(services.notifications[method]).not.toHaveBeenCalled()
    invoke(channel, [...payload])
    expect(services.notifications[method]).toHaveBeenCalledExactlyOnceWith(...payload)
  })

  it.each([
    ['no input', []],
    ['an unknown kind', [{ ...input, kind: 'warning' }]],
    ['unknown fields', [{ ...input, html: '<b>x</b>' }]],
    ['a message over 300 characters', [{ ...input, message: 'x'.repeat(301) }]],
    ['an extra argument', [input, 'extra']],
  ])('rejects show with %s before the service runs', (_, payload) => {
    const { invoke, services } = createHarness()
    expect(() => invoke(IPC_CHANNEL.notificationsShow, payload)).toThrow(/validation/)
    expect(services.notifications.show).not.toHaveBeenCalled()
  })

  it('rejects a non-string dismiss id', () => {
    const { invoke, services } = createHarness()
    expect(() => invoke(IPC_CHANNEL.notificationsDismiss, [1])).toThrow(/must be a string/)
    expect(services.notifications.dismiss).not.toHaveBeenCalled()
  })

  it('forwards notifications:changed snapshots to the broadcast hook', () => {
    const { services } = createHarness()
    const events: unknown[] = []
    registerAppIpcHandlers(createFakeIpcMain().ipcMain, services, {
      showOpenDialog: vi.fn() as never,
      broadcastNotifications: (snapshot) => events.push(snapshot),
    })
    const listener = vi.mocked(services.notifications.onChanged).mock.calls.at(-1)?.[0]
    listener?.({ notifications: [], unreadCount: 0 })
    expect(events).toEqual([{ notifications: [], unreadCount: 0 }])
  })
})

describe('registered ipc handlers', () => {
  it('captures the invoking main window for window:copyScreenshot and rejects other senders', async () => {
    const { invoke, copyWindowScreenshot } = createHarness()
    expect(() => invoke(IPC_CHANNEL.windowCopyScreenshot, [], 'https://untrusted.test')).toThrow(
      'Rejected untrusted',
    )
    expect(() =>
      invoke(IPC_CHANNEL.windowCopyScreenshot, [], 'file:///renderer/index.html', true, 99),
    ).toThrow('Rejected untrusted')
    expect(() => invoke(IPC_CHANNEL.windowCopyScreenshot, ['extra'])).toThrow()
    expect(copyWindowScreenshot).not.toHaveBeenCalled()
    await invoke(IPC_CHANNEL.windowCopyScreenshot, [])
    expect(copyWindowScreenshot).toHaveBeenCalledOnce()
    expect(copyWindowScreenshot.mock.calls[0]?.[0]).toMatchObject({ id: 1 })
  })
  it('routes files:openInWindow to the main preview registry from the trusted main window only', async () => {
    const { invoke, openPreviewWindow } = createHarness()
    expect(() =>
      invoke(IPC_CHANNEL.filesOpenInWindow, ['p1', 'README.md'], 'https://untrusted.test'),
    ).toThrow('Rejected untrusted')
    // A preview window document never passes the main-window sender guard.
    expect(() =>
      invoke(
        IPC_CHANNEL.filesOpenInWindow,
        ['p1', 'README.md'],
        'file:///renderer/index.html?view=file-preview',
      ),
    ).toThrow('Rejected untrusted')
    // A registered preview window is rejected even from a trusted URL.
    expect(() =>
      invoke(
        IPC_CHANNEL.filesOpenInWindow,
        ['p1', 'README.md'],
        'file:///renderer/index.html',
        true,
        99,
      ),
    ).toThrow('Rejected untrusted')
    expect(() => invoke(IPC_CHANNEL.filesOpenInWindow, ['p1'])).toThrow()
    expect(() => invoke(IPC_CHANNEL.filesOpenInWindow, ['p1', 'a\u0000b'])).toThrow()
    expect(openPreviewWindow).not.toHaveBeenCalled()
    await invoke(IPC_CHANNEL.filesOpenInWindow, ['p1', 'docs/spec.md'])
    expect(openPreviewWindow).toHaveBeenCalledExactlyOnceWith('p1', 'docs/spec.md')
    await invoke(IPC_CHANNEL.filesOpenInWindow, ['p1', 'docs/spec.md', { line: 7 }])
    expect(openPreviewWindow).toHaveBeenLastCalledWith('p1', 'docs/spec.md', { line: 7, column: 1 })
  })

  it('rejects terminal filesystem channels from untrusted senders and routes them for the main window', async () => {
    const { invoke, services } = createHarness()
    for (const [channel, args] of [
      [IPC_CHANNEL.filesClassifyTerminalLine, ['p1', 'C:/outside.txt']],
      [IPC_CHANNEL.filesOpenHostPath, ['p1', '/outside.txt']],
      [IPC_CHANNEL.filesOpenHtml, ['p1', 'index.html']],
    ] as const) {
      expect(() => invoke(channel, [...args], 'https://untrusted.test')).toThrow()
      await invoke(channel, [...args])
    }
    expect(services.files.classifyTerminalLine).toHaveBeenCalledExactlyOnceWith(
      'p1',
      'C:/outside.txt',
      undefined,
    )
    expect(services.files.openHostPath).toHaveBeenCalledExactlyOnceWith('p1', '/outside.txt')
    expect(services.files.openHtml).toHaveBeenCalledExactlyOnceWith('p1', 'index.html')
  })
  it('rejects desktop activation when the owning window is unavailable or unfocused', () => {
    const { invoke, services } = createHarness(null)
    expect(() => invoke(IPC_CHANNEL.dictationDesktopActivate, [])).toThrow('owning NeKode window')
    expect(services.dictation.desktopActivate).not.toHaveBeenCalled()
  })

  it('accepts sorted OSC ranges and rejects overlapping or out-of-bounds ranges', async () => {
    const { invoke, services } = createHarness()
    const channel = IPC_CHANNEL.filesClassifyTerminalLine
    const ranges = [{ start: 1, end: 2, url: 'file:///C:/test.md' }]
    await invoke(channel, ['p1', 'abc', ranges])
    expect(services.files.classifyTerminalLine).toHaveBeenCalledExactlyOnceWith('p1', 'abc', ranges)
    for (const invalid of [
      [
        { start: 0, end: 2 },
        { start: 1, end: 3 },
      ],
      [{ start: 1, end: 4 }],
      [{ start: 1.5, end: 3 }],
    ]) {
      expect(() => invoke(channel, ['p1', 'abc', invalid])).toThrow('invalid OSC range')
    }
    expect(services.files.classifyTerminalLine).toHaveBeenCalledTimes(1)
  })
  it('guards desktop dispatch and uses only the main-derived window identity', async () => {
    const { invoke, services } = createHarness()
    expect(() =>
      invoke(IPC_CHANNEL.dictationDesktopActivate, [], 'https://untrusted.test'),
    ).toThrow('Rejected untrusted')
    expect(() => invoke(IPC_CHANNEL.dictationDesktopActivate, ['999'])).toThrow()
    expect(() =>
      invoke(IPC_CHANNEL.dictationDesktopActivate, [], 'file:///renderer/index.html', false),
    ).toThrow('Rejected untrusted')
    expect(services.dictation.desktopActivate).not.toHaveBeenCalled()
    await invoke(IPC_CHANNEL.dictationDesktopActivate, [])
    expect(services.dictation.desktopActivate).toHaveBeenCalledExactlyOnceWith('123')
  })
  it('guards binary audio before service invocation and forwards only validated audio', () => {
    const { invoke, services } = createHarness()
    expect(() =>
      invoke(IPC_CHANNEL.dictationAudio, ['session', 'invalid'], 'https://untrusted.test'),
    ).toThrow('Rejected untrusted IPC sender.')
    expect(services.dictation.audio).not.toHaveBeenCalled()
    const wav = new Uint8Array([
      82, 73, 70, 70, 36, 0, 0, 0, 87, 65, 86, 69, 102, 109, 116, 32, 16, 0, 0, 0, 1, 0, 1, 0, 128,
      62, 0, 0, 0, 125, 0, 0, 2, 0, 16, 0, 100, 97, 116, 97, 0, 0, 0, 0,
    ]).buffer
    invoke(IPC_CHANNEL.dictationAudio, ['session', wav])
    expect(services.dictation.audio).toHaveBeenCalledExactlyOnceWith('session', wav)
  })
  it.each([
    ['status', IPC_CHANNEL.dictationStatus, []],
    ['testConnection', IPC_CHANNEL.dictationTestConnection, []],
    ['refreshModels', IPC_CHANNEL.dictationRefreshModels, []],
    ['dictionaryList', IPC_CHANNEL.dictationDictionaryList, []],
    ['getSettings', IPC_CHANNEL.dictationGetSettings, []],
    ['start', IPC_CHANNEL.dictationStart, ['chat', null]],
    ['cancel', IPC_CHANNEL.dictationCancel, ['session']],
    [
      'setSettings',
      IPC_CHANNEL.dictationSetSettings,
      [{ enabled: true, language: 'pl', model: 'default', timeoutSeconds: 30 }],
    ],
    ['providersList', IPC_CHANNEL.dictationProvidersList, []],
    [
      'providersTestConnection',
      IPC_CHANNEL.dictationProvidersTestConnection,
      ['elevenlabs', { apiKey: 'xi-123' }],
    ],
    [
      'providersDiscoverModels',
      IPC_CHANNEL.dictationProvidersDiscoverModels,
      ['elevenlabs', { apiKey: 'xi-123' }],
    ],
    ['providersGetConfig', IPC_CHANNEL.dictationProvidersGetConfig, ['elevenlabs']],
    [
      'providersSetConfig',
      IPC_CHANNEL.dictationProvidersSetConfig,
      ['elevenlabs', { apiKey: 'xi-123' }],
    ],
    ['getActiveProvider', IPC_CHANNEL.dictationGetActiveProvider, []],
    ['setActiveProvider', IPC_CHANNEL.dictationSetActiveProvider, ['elevenlabs']],
    [
      'dictionaryAdd',
      IPC_CHANNEL.dictationDictionaryAdd,
      [{ term: 'NeKode', scope: 'global' as const }],
    ],
    [
      'dictionaryUpdate',
      IPC_CHANNEL.dictationDictionaryUpdate,
      ['entry-1', { term: 'NeKode-updated' }],
    ],
    ['dictionaryDelete', IPC_CHANNEL.dictationDictionaryDelete, ['entry-1']],
    ['dictionaryToggle', IPC_CHANNEL.dictationDictionaryToggle, ['entry-1', false]],
    ['postProcessingGetSettings', IPC_CHANNEL.dictationPostProcessingGetSettings, []],
    [
      'postProcessingSetSettings',
      IPC_CHANNEL.dictationPostProcessingSetSettings,
      [{ mode: 'disabled' as const, level: 'medium' as const }],
    ],
  ] as const)('routes and sender-guards dictation %s', (method, channel, payload) => {
    const { invoke, services } = createHarness()
    expect(() => invoke(channel, [...payload], 'https://untrusted.example/')).toThrow(
      'Rejected untrusted IPC sender.',
    )
    expect(services.dictation[method]).not.toHaveBeenCalled()
    invoke(channel, [...payload])
    expect(services.dictation[method]).toHaveBeenCalledExactlyOnceWith(...payload)
  })
  it('rejects dictionary subframes and arbitrary arguments before any authenticated read', () => {
    const { invoke, services } = createHarness()
    expect(() =>
      invoke(IPC_CHANNEL.dictationDictionaryList, [], 'file:///renderer/index.html', false),
    ).toThrow('Rejected untrusted IPC sender.')
    expect(() => invoke(IPC_CHANNEL.dictationDictionaryList, [123])).toThrow()
    expect(services.dictation.dictionaryList).not.toHaveBeenCalled()
    invoke(IPC_CHANNEL.dictationDictionaryList, [])
    expect(services.dictation.dictionaryList).toHaveBeenCalledOnce()
  })
  it('routes directory suggestions only for trusted senders and transports listing errors', () => {
    const { invoke, services, showOpenDialog } = createHarness()
    invoke(IPC_CHANNEL.projectsWslDirectories, ['Ubuntu', '/home/'])
    expect(services.projects.wslDirectories).toHaveBeenCalledExactlyOnceWith('Ubuntu', '/home/')
    expect(() =>
      invoke(IPC_CHANNEL.projectsWslDirectories, ['Ubuntu', '/home/'], 'https://untrusted.example'),
    ).toThrow(/untrusted/)
    expect(() => invoke(IPC_CHANNEL.projectsWslDirectories, ['Ubuntu', 42])).toThrow(/validation/)
    expect(services.projects.wslDirectories).toHaveBeenCalledOnce()
    vi.mocked(services.projects.wslDirectories).mockImplementation(() => {
      throw new AppError('unknown', 'Directory listing unavailable.')
    })
    expect(() => invoke(IPC_CHANNEL.projectsWslDirectories, ['Ubuntu', '/missing/'])).toThrow(
      /Directory listing unavailable/,
    )
    expect(services.projects.addWsl).not.toHaveBeenCalled()
    expect(showOpenDialog).not.toHaveBeenCalled()
  })
  it('routes WSL registration and project shell context only for trusted senders', () => {
    const { invoke, services, showOpenDialog } = createHarness()
    invoke(IPC_CHANNEL.projectsWslDistributions, [])
    invoke(IPC_CHANNEL.projectsAddWsl, ['Ubuntu', '/home/user/My Project'])
    invoke(IPC_CHANNEL.terminalsShellDetect, ['p1'])
    expect(services.projects.wslDistributions).toHaveBeenCalledOnce()
    expect(services.projects.addWsl).toHaveBeenCalledWith('Ubuntu', '/home/user/My Project')
    expect(services.terminals.shellDetect).toHaveBeenCalledWith('p1')
    expect(showOpenDialog).not.toHaveBeenCalled()
    expect(() =>
      invoke(IPC_CHANNEL.projectsAddWsl, ['Ubuntu', '/home/user'], 'https://untrusted.example'),
    ).toThrow(/untrusted/)
    expect(() =>
      invoke(IPC_CHANNEL.projectsWslDistributions, [], 'https://untrusted.example'),
    ).toThrow(/untrusted/)
    expect(services.projects.wslDistributions).toHaveBeenCalledOnce()
    expect(services.projects.addWsl).toHaveBeenCalledOnce()
  })
  it('routes SSH registration only for trusted senders with a valid payload', () => {
    const { invoke, services } = createHarness()
    const input = { host: 'Minipc', user: 'tomek', port: 2222, path: '/srv/My Project' }
    invoke(IPC_CHANNEL.projectsAddSsh, [input])
    expect(services.projects.addSsh).toHaveBeenCalledExactlyOnceWith(input)
    expect(() => invoke(IPC_CHANNEL.projectsAddSsh, [input], 'https://untrusted.example')).toThrow(
      /untrusted/,
    )
    expect(() => invoke(IPC_CHANNEL.projectsAddSsh, [{ ...input, host: '-evil' }])).toThrow(
      /validation/,
    )
    expect(services.projects.addSsh).toHaveBeenCalledOnce()
  })
  it('routes action CRUD and execution, rejecting malformed inputs before services', () => {
    const { services, invoke } = createHarness()
    const input = {
      scope: 'project',
      projectId: 'p1',
      title: 'Build',
      icon: null,
      group: null,
      command: 'pnpm build',
      cwd: null,
      runMode: 'background',
      confirm: true,
      sortOrder: 0,
    }
    invoke(IPC_CHANNEL.actionsCreate, [input])
    invoke(IPC_CHANNEL.actionsUpdate, ['a1', input])
    invoke(IPC_CHANNEL.actionsExecute, ['a1', 'p1', true])
    invoke(IPC_CHANNEL.actionsStatus, ['a1'])
    invoke(IPC_CHANNEL.actionsDelete, ['a1'])
    expect(services.actions.create).toHaveBeenCalledWith(input, undefined)
    expect(services.actions.update).toHaveBeenCalledWith('a1', input, undefined)
    expect(services.actions.execute).toHaveBeenCalledWith('a1', 'p1', true)
    expect(services.actions.status).toHaveBeenCalledWith('a1')
    expect(services.actions.delete).toHaveBeenCalledWith('a1', undefined)
    expect(() => invoke(IPC_CHANNEL.actionsCreate, [{ ...input, command: '' }])).toThrow(
      APP_ERROR_MARKER,
    )
    expect(() => invoke(IPC_CHANNEL.actionsExecute, ['a1', 'p1', 'true'])).toThrow(APP_ERROR_MARKER)
    expect(services.actions.create).toHaveBeenCalledTimes(1)
    expect(services.actions.execute).toHaveBeenCalledTimes(1)
    invoke(IPC_CHANNEL.actionsTrust, ['file:p1:dev', 'abc'])
    expect(services.actions.trust).toHaveBeenCalledExactlyOnceWith('file:p1:dev', 'abc')
    expect(() => invoke(IPC_CHANNEL.actionsTrust, ['file:p1:dev'])).toThrow(APP_ERROR_MARKER)
    expect(() => invoke(IPC_CHANNEL.actionsTrust, ['file:p1:dev', 1])).toThrow(APP_ERROR_MARKER)
    expect(() => invoke(IPC_CHANNEL.actionsTrust, ['file:p1:dev', 'abc', 'x'])).toThrow(
      APP_ERROR_MARKER,
    )
    expect(services.actions.trust).toHaveBeenCalledTimes(1)
    invoke(IPC_CHANNEL.actionsCreate, [input, 2])
    invoke(IPC_CHANNEL.actionsUpdate, ['file:p1:dev', input, 2])
    invoke(IPC_CHANNEL.actionsDelete, ['file:p1:dev', 2])
    invoke(IPC_CHANNEL.actionsMoveToFile, ['p1'])
    invoke(IPC_CHANNEL.actionsCreateFile, ['p1'])
    expect(services.actions.create).toHaveBeenLastCalledWith(input, 2)
    expect(services.actions.update).toHaveBeenLastCalledWith('file:p1:dev', input, 2)
    expect(services.actions.delete).toHaveBeenLastCalledWith('file:p1:dev', 2)
    expect(services.actions.moveToFile).toHaveBeenCalledExactlyOnceWith('p1')
    expect(services.actions.createFile).toHaveBeenCalledExactlyOnceWith('p1')
  })
  it('invokes services through validation and slices payloads', async () => {
    const { services, invoke } = createHarness()
    await invoke(IPC_CHANNEL.terminalsCreate, ['t1', hostPath('D:/code/demo')])
    expect(services.terminals.create).toHaveBeenCalledWith('t1', hostPath('D:/code/demo'))

    await invoke(IPC_CHANNEL.terminalsWrite, ['t1', 'ls\r'])
    expect(services.terminals.write).toHaveBeenCalledWith('t1', 'ls\r')

    await invoke(IPC_CHANNEL.terminalsResize, ['t1', 120, 40])
    expect(services.terminals.resize).toHaveBeenCalledWith('t1', 120, 40)

    await invoke(IPC_CHANNEL.stateSet, ['k', 'v'])
    expect(services.state.set).toHaveBeenCalledWith('k', 'v')

    await invoke(IPC_CHANNEL.gitStatus, ['proj-1'])
    expect(services.git.getStatus).toHaveBeenCalledWith('proj-1')

    await invoke(IPC_CHANNEL.gitFileStatuses, ['proj-1'])
    expect(services.git.fileStatuses).toHaveBeenCalledWith('proj-1')

    await invoke(IPC_CHANNEL.gitFileChanges, ['proj-1', 'src/app.ts'])
    expect(services.git.fileChanges).toHaveBeenCalledWith('proj-1', 'src/app.ts')

    await invoke(IPC_CHANNEL.gitBranches, ['proj-1'])
    expect(services.git.branches).toHaveBeenCalledWith('proj-1')
  })

  it('rejects invalid payloads with a typed serialized error', () => {
    const { invoke } = createHarness()
    try {
      invoke(IPC_CHANNEL.terminalsResize, ['t1', Number.NaN, 40])
      expect.unreachable('validation must reject')
    } catch (error) {
      expect((error as Error).message).toContain(APP_ERROR_MARKER)
      expect((error as Error).message).toContain('validation')
    }
  })

  it('routes Resume template operations, broadcasts revisions and rejects untrusted senders', async () => {
    const { services, invoke } = createHarness()
    await invoke(IPC_CHANNEL.resumeSourcesList, [])
    expect(services.resumeSources.list).toHaveBeenCalledOnce()
    await invoke(IPC_CHANNEL.resumeSourcesTest, ['saved', 'p1', 1, 'request'])
    expect(services.resumeSources.test).toHaveBeenCalledWith('saved', 'p1', 1, 'request')
    await invoke(IPC_CHANNEL.resumeSourcesCancel, ['request'])
    expect(services.resumeSources.cancel).toHaveBeenCalledWith('request')
    await invoke(IPC_CHANNEL.resumeSourcesRestore, ['saved'])
    expect(services.resumeSources.restore).toHaveBeenCalledExactlyOnceWith('saved')
    for (const name of [
      IPC_CHANNEL.resumeSourcesList,
      IPC_CHANNEL.resumeSourcesPut,
      IPC_CHANNEL.resumeSourcesDuplicate,
      IPC_CHANNEL.resumeSourcesDelete,
      IPC_CHANNEL.resumeSourcesRestore,
      IPC_CHANNEL.resumeSourcesTest,
      IPC_CHANNEL.resumeSourcesCancel,
    ])
      expect(() => invoke(name, [], 'file:///untrusted/index.html')).toThrow(/untrusted/)
    expect(services.resumeSources.put).not.toHaveBeenCalled()
    expect(services.resumeSources.delete).not.toHaveBeenCalled()
    expect(services.resumeSources.restore).toHaveBeenCalledOnce()
    expect(services.resumeSources.duplicate).not.toHaveBeenCalled()
  })

  it('broadcasts Resume template invalidation and cancels discovery on project removal', async () => {
    const { services } = createHarness()
    const events: unknown[] = []
    const ipc = { handle: vi.fn() } as unknown as import('electron').IpcMain
    registerAppIpcHandlers(ipc, services, {
      showOpenDialog: vi.fn(),
      broadcastResumeSources: (event) => events.push(event),
    })
    vi.mocked(services.resumeSources.onChanged).mock.calls.at(-1)?.[0]({
      revision: 2,
      templateId: 'saved',
    })
    expect(events).toEqual([{ revision: 2, templateId: 'saved' }])
    const harness = createHarness()
    await harness.invoke(IPC_CHANNEL.projectsRemove, ['p1'])
    expect(harness.services.resumeSources.dropProject).toHaveBeenCalledWith('p1')
  })

  it('rejects untrusted senders before touching services', () => {
    const { services, invoke } = createHarness()
    expect(() => invoke(IPC_CHANNEL.chatsList, ['p1'], 'file:///untrusted/index.html')).toThrow(
      /untrusted/,
    )
    expect(services.chats.list).not.toHaveBeenCalled()
  })

  it('requires a trusted sender and a bounded note action before calling Quick notes', async () => {
    const { invoke, services } = createHarness()
    const channel = IPC_CHANNEL.pluginsQuickNotes
    const instanceId = 'c457fb6e-0993-449c-b74d-351b604f6514'
    const id = 'a4d8c493-d7c2-42fa-96ad-fad79eb9d72d'
    const action = { kind: 'update', id, revision: 1, text: 'ą 🐈' }
    const payload = [instanceId, action]
    expect(() => invoke(channel, payload, 'https://untrusted.example/')).toThrow(
      'Rejected untrusted IPC sender.',
    )
    expect(() => invoke(channel, payload, 'file:///renderer/index.html', false)).toThrow(
      'Rejected untrusted IPC sender.',
    )
    expect(() => invoke(channel, ['old-instance', action])).toThrow('valid instance ID')
    for (const invalid of [
      { ...action, id: '../note.json' },
      { ...action, revision: 0 },
      { ...action, text: 'ą'.repeat(8193) },
      { ...action, extra: true },
    ])
      expect(() => invoke(channel, [instanceId, invalid])).toThrow('valid note action')
    expect(services.plugins.quickNotes).not.toHaveBeenCalled()

    const result = {
      kind: 'update',
      note: { id, createdAt: 1, revision: 2, text: action.text },
    } as const
    vi.mocked(services.plugins.quickNotes).mockResolvedValueOnce(result)
    expect(await invoke(channel, payload)).toEqual(result)
    expect(services.plugins.quickNotes).toHaveBeenCalledExactlyOnceWith(instanceId, action)
  })

  it('rejects untrusted senders on dialog channels before services', () => {
    const { services, invoke } = createHarness()
    expect(() =>
      invoke(IPC_CHANNEL.dialogsPickDirectory, [null], 'file:///untrusted/index.html'),
    ).toThrow(/untrusted/)
    expect(services.dialogs.pickDirectory).not.toHaveBeenCalled()
  })

  it('projects:add routes the dialog result and cancels to null', async () => {
    const harness = createHarness()
    harness.showOpenDialog.mockResolvedValueOnce({ canceled: true, filePaths: [] })
    await expect(harness.invoke(IPC_CHANNEL.projectsAdd, [])).resolves.toBeNull()
    expect(harness.services.projects.add).not.toHaveBeenCalled()

    harness.showOpenDialog.mockResolvedValueOnce({
      canceled: false,
      filePaths: ['D:/code/demo'],
    })
    await expect(harness.invoke(IPC_CHANNEL.projectsAdd, [])).resolves.toEqual({
      id: 'p1',
      name: 'demo',
      path: 'D:/code/demo',
      runtimeLabel: null,
    })
    expect(harness.services.projects.add).toHaveBeenCalledWith('D:/code/demo')
  })

  it('projects:add resumes the dialog from the last confirmed directory and persists the choice', async () => {
    const harness = createHarness()
    vi.mocked(harness.services.state.get).mockReturnValue('D:/code/previous')
    harness.showOpenDialog.mockResolvedValueOnce({ canceled: true, filePaths: [] })
    await expect(harness.invoke(IPC_CHANNEL.projectsAdd, [])).resolves.toBeNull()
    expect(harness.showOpenDialog).toHaveBeenCalledWith(
      expect.objectContaining({ defaultPath: 'D:/code/previous' }),
    )
    // A cancel chooses nothing: the stored path must survive untouched.
    expect(harness.services.state.set).not.toHaveBeenCalled()

    harness.showOpenDialog.mockResolvedValueOnce({
      canceled: false,
      filePaths: ['D:/code/demo'],
    })
    await harness.invoke(IPC_CHANNEL.projectsAdd, [])
    // The confirmed directory persists before the add attempt (spec
    // handoff-resume-flow Behaviour 1): a failed add still remembers it.
    expect(harness.services.state.set).toHaveBeenCalledWith(
      'projects.lastDirectory',
      'D:/code/demo',
    )
    expect(harness.services.projects.add).toHaveBeenCalledWith('D:/code/demo')
  })

  it('projects:add remembers the confirmed directory even when the add fails', async () => {
    const harness = createHarness()
    vi.mocked(harness.services.projects.add).mockImplementation(() => {
      throw new AppError('unknown', 'boom', 'projects:add')
    })
    harness.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: ['D:/x'] })
    await expect(harness.invoke(IPC_CHANNEL.projectsAdd, [])).rejects.toThrow(/boom/)
    expect(harness.services.state.set).toHaveBeenCalledWith('projects.lastDirectory', 'D:/x')
  })

  it('projects:remove deletes the removed project handoff-directory and main-branches settings', () => {
    const harness = createHarness()
    harness.invoke(IPC_CHANNEL.projectsRemove, ['p1'])
    expect(harness.services.state.delete).toHaveBeenCalledWith('project.handoffDir:p1')
    expect(harness.services.state.delete).toHaveBeenCalledWith('project.mainBranches:p1')
  })

  it('projects:remove deletes the AI overrides before a later cleanup can fail', () => {
    const harness = createHarness()
    vi.mocked(harness.services.kanban.cleanupProject).mockImplementation(() => {
      throw new AppError('sqlite', 'boom', 'projects:remove')
    })
    expect(() => harness.invoke(IPC_CHANNEL.projectsRemove, ['p1'])).toThrow(/boom/)
    expect(harness.services.ai.cleanupProject).toHaveBeenCalledWith('p1')
    expect(harness.services.state.delete).toHaveBeenCalledWith('project.plugins:p1')
  })

  it('projects:remove keeps the setting when the removal fails', () => {
    const harness = createHarness()
    vi.mocked(harness.services.projects.remove).mockImplementation(() => {
      throw new AppError('not_found', 'Project not found.', 'projects:remove')
    })
    expect(() => harness.invoke(IPC_CHANNEL.projectsRemove, ['missing'])).toThrow(
      /Project not found/,
    )
    expect(harness.services.state.delete).not.toHaveBeenCalled()
  })

  it('dialogs:pickDirectory routes through the injected picker; cancel resolves null', async () => {
    const harness = createHarness()
    vi.mocked(harness.services.dialogs.pickDirectory).mockResolvedValue(hostPath('D:/picked'))
    await expect(
      harness.invoke(IPC_CHANNEL.dialogsPickDirectory, [hostPath('D:/start')]),
    ).resolves.toBe(hostPath('D:/picked'))
    expect(harness.services.dialogs.pickDirectory).toHaveBeenCalledWith(hostPath('D:/start'))
    vi.mocked(harness.services.dialogs.pickDirectory).mockResolvedValue(null)
    await expect(harness.invoke(IPC_CHANNEL.dialogsPickDirectory, [null])).resolves.toBeNull()
  })

  it('projects:remove terminates the removed project’s orphaned PTYs (fake PTY)', () => {
    const ptys: FakePty[] = []
    const terminals = realTerminals((options) => {
      const pty = new FakePty(1000 + ptys.length, options)
      ptys.push(pty)
      return pty
    })
    const { services, invoke } = createHarness(HARNESS_DESKTOP_HANDLE, {
      terminals,
      chats: fakeChats([
        { id: 't1', projectId: 'p1', name: 'a' },
        { id: 't2', projectId: 'p1', name: 'b' },
        { id: 't3', projectId: 'p2', name: 'c' },
      ]),
    })

    // Live sessions: two chats of p1 and one chat of another project.
    terminals.create('t1', 'D:/a')
    terminals.create('t2', 'D:/a')
    terminals.create('t3', 'D:/b')
    expect(ptys.map((pty) => pty.killCount)).toEqual([0, 0, 0])

    invoke(IPC_CHANNEL.projectsRemove, ['p1'])

    expect(services.projects.remove).toHaveBeenCalledWith('p1')
    expect(services.actions.stopForProject).toHaveBeenCalledWith('p1')
    expect(vi.mocked(services.projects.remove).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(services.actions.stopForProject).mock.invocationCallOrder[0],
    )
    // Only the removed project's orphaned PTYs are terminated; the other
    // project's session survives (terminateAll stays reserved for app quit).
    expect(ptys.map((pty) => pty.killCount)).toEqual([1, 1, 0])
    expect(writeCode(terminals, 't1')).toBe('not_found')
    expect(writeCode(terminals, 't2')).toBe('not_found')
    expect(writeCode(terminals, 't3')).toBe('running')
    expect(writeCode(terminals, 'ghost')).toBe('not_found')
  })

  it('projects:remove terminates that project bottom PTYs only, and does not remove chats', () => {
    const ptys: FakePty[] = []
    const terminals = realTerminals((options) => {
      const pty = new FakePty(1000 + ptys.length, options)
      ptys.push(pty)
      return pty
    })
    const bottomP1 = createBottomTabId('p1')
    const bottomP2 = createBottomTabId('p2')
    const { services, invoke } = createHarness(HARNESS_DESKTOP_HANDLE, {
      terminals,
      chats: fakeChats([
        { id: 't1', projectId: 'p1', name: 'a' },
        { id: 't3', projectId: 'p2', name: 'c' },
      ]),
    })

    terminals.create('t1', 'D:/a')
    terminals.create(bottomP1, 'D:/a')
    terminals.create('t3', 'D:/b')
    terminals.create(bottomP2, 'D:/b')

    invoke(IPC_CHANNEL.projectsRemove, ['p1'])

    expect(services.chats.remove).not.toHaveBeenCalled()
    expect(ptys.map((pty) => pty.killCount)).toEqual([1, 1, 0, 0])
    expect(writeCode(terminals, 't1')).toBe('not_found')
    expect(writeCode(terminals, bottomP1)).toBe('not_found')
    expect(writeCode(terminals, 't3')).toBe('running')
    expect(writeCode(terminals, bottomP2)).toBe('running')

    // Quit is terminateAll in main, not a chat-close. Exit events stay suppressed
    // so the renderer cannot delete chats. Bottom PTYs die with the rest.
    const exits: Array<[string, number]> = []
    terminals.onExit((sessionId, code) => exits.push([sessionId, code]))
    terminals.terminateAll()
    expect(exits).toEqual([])
    expect(services.chats.remove).not.toHaveBeenCalled()
    expect(writeCode(terminals, 't3')).toBe('not_found')
    expect(writeCode(terminals, bottomP2)).toBe('not_found')
  })

  it('does not stop action children when project removal fails', () => {
    const harness = createHarness()
    vi.mocked(harness.services.projects.remove).mockImplementation(() => {
      throw new AppError('not_found', 'Project not found.', 'projects:remove')
    })
    expect(() => harness.invoke(IPC_CHANNEL.projectsRemove, ['missing'])).toThrow(
      /Project not found/,
    )
    expect(harness.services.actions.stopForProject).not.toHaveBeenCalled()
  })

  it('chats:remove deletes the chat row and terminates exactly its session (fake PTY)', () => {
    const ptys: FakePty[] = []
    const terminals = realTerminals((options) => {
      const pty = new FakePty(1000 + ptys.length, options)
      ptys.push(pty)
      return pty
    })
    const { services, invoke } = createHarness(HARNESS_DESKTOP_HANDLE, {
      terminals,
      chats: fakeChats([{ id: 't1', projectId: 'p1', name: 'a' }]),
    })

    terminals.create('t1', 'D:/a')
    terminals.create('t2', 'D:/b')
    expect(ptys.map((pty) => pty.killCount)).toEqual([0, 0])

    // The terminal-exit close flow (spec Behaviour 11): only the closed chat
    // is removed; other sessions keep running (session preservation).
    invoke(IPC_CHANNEL.chatsRemove, ['t1'])

    expect(services.chats.remove).toHaveBeenCalledWith('t1')
    expect(ptys.map((pty) => pty.killCount)).toEqual([1, 0])
    expect(writeCode(terminals, 't1')).toBe('not_found')
    expect(writeCode(terminals, 't2')).toBe('running')
  })

  it('rejects a non-string chat id on chats:remove before touching services', () => {
    const harness = createHarness()
    try {
      harness.invoke(IPC_CHANNEL.chatsRemove, [42])
      expect.unreachable('validation must reject')
    } catch (error) {
      expect((error as Error).message).toContain(APP_ERROR_MARKER)
      expect((error as Error).message).toContain('validation')
    }
    expect(harness.services.chats.remove).not.toHaveBeenCalled()
  })

  it('forwards terminal data/exit events to the renderer broadcast by chatId', () => {
    const harness = createHarness()
    const listeners = (
      harness.services as unknown as {
        __listeners: {
          data: Array<(chatId: string, data: string) => void>
          exit: Array<(chatId: string, exitCode: number) => void>
        }
      }
    ).__listeners

    for (const listener of listeners.data) {
      listener('t1', 'hello')
    }
    for (const listener of listeners.exit) {
      listener('t1', 7)
    }

    expect(harness.broadcasts).toEqual([
      { channel: IPC_CHANNEL.terminalsData, chatId: 't1', payload: 'hello' },
      { channel: IPC_CHANNEL.terminalsExit, chatId: 't1', payload: 7 },
    ])
  })

  it('transports service failures as typed errors', () => {
    const harness = createHarness()
    vi.mocked(harness.services.chats.list).mockImplementation(() => {
      throw new Error('db exploded')
    })
    try {
      harness.invoke(IPC_CHANNEL.chatsList, ['p1'])
      expect.unreachable('service failure must reject')
    } catch (error) {
      // Raw error details are sanitized to the generic typed payload.
      expect((error as Error).message).toContain(APP_ERROR_MARKER)
      expect((error as Error).message).not.toContain('db exploded')
    }
  })
})

describe('files:* channels (project files view)', () => {
  it('routes validated payloads to the file service (root and nested)', async () => {
    const { services, invoke } = createHarness()
    await invoke(IPC_CHANNEL.filesList, ['p1', null])
    expect(services.files.list).toHaveBeenCalledWith('p1', null)

    await invoke(IPC_CHANNEL.filesList, ['p1', 'src/app'])
    expect(services.files.list).toHaveBeenCalledWith('p1', 'src/app')

    await invoke(IPC_CHANNEL.filesRead, ['p1', 'app/Services/Billing.php'])
    expect(services.files.read).toHaveBeenCalledWith('p1', 'app/Services/Billing.php')

    await invoke(IPC_CHANNEL.filesOpenExternal, ['p1', 'docs/readme.md'])
    expect(services.files.openExternal).toHaveBeenCalledWith('p1', 'docs/readme.md')
  })

  it('rejects invalid payloads with typed validation errors before the service', () => {
    const { services, invoke } = createHarness()
    const cases: Array<[string, unknown[]]> = [
      // Wrong arity (files:list takes exactly two arguments).
      [IPC_CHANNEL.filesList, ['p1']],
      [IPC_CHANNEL.filesList, ['p1', 'src', 'extra']],
      // Non-string project id.
      [IPC_CHANNEL.filesRead, [42, 'a.txt']],
      // files:list is the only channel accepting null (the project root).
      [IPC_CHANNEL.filesRead, ['p1', null]],
      // Relative path shape: non-empty string without NUL bytes.
      [IPC_CHANNEL.filesRead, ['p1', '']],
      [IPC_CHANNEL.filesOpenExternal, ['p1', 'a\u0000b.txt']],
      [IPC_CHANNEL.filesList, ['p1', 7]],
    ]
    for (const [channel, payload] of cases) {
      try {
        invoke(channel, payload)
        expect.unreachable(`validation must reject ${channel} ${JSON.stringify(payload)}`)
      } catch (error) {
        expect((error as Error).message).toContain(APP_ERROR_MARKER)
        expect((error as Error).message).toContain('validation')
      }
    }
    expect(services.files.list).not.toHaveBeenCalled()
    expect(services.files.read).not.toHaveBeenCalled()
    expect(services.files.openExternal).not.toHaveBeenCalled()
  })

  it('lets containment violations through validation and transports them as typed not_found', async () => {
    const harness = createHarness()
    // Shape validation must not swallow traversal: the service decides
    // containment and answers with the not-found error (spec AC7).
    vi.mocked(harness.services.files.read).mockRejectedValue(
      new AppError('not_found', 'File not found.', 'files:read'),
    )
    try {
      await harness.invoke(IPC_CHANNEL.filesRead, ['p1', '../outside/secret.txt'])
      expect.unreachable('containment rejection must reject')
    } catch (error) {
      const message = (error as Error).message
      expect(message).toContain(APP_ERROR_MARKER)
      expect(message).toContain('not_found')
      expect(message).toContain('File not found.')
    }
  })
})

describe('kanban:* channels (adapter integration)', () => {
  it('routes validated payloads to the kanban service', async () => {
    const { services, invoke } = createHarness()
    await invoke(IPC_CHANNEL.kanbanAdaptersList, [])
    expect(services.kanban.adaptersList).toHaveBeenCalled()

    await invoke(IPC_CHANNEL.kanbanGetConfig, ['p1'])
    expect(services.kanban.getConfig).toHaveBeenCalledWith('p1')

    const config = { adapterId: 'demo', values: { base_url: 'https://x', api_key: 'tok' } }
    await invoke(IPC_CHANNEL.kanbanSetConfig, ['p1', config])
    expect(services.kanban.setConfig).toHaveBeenCalledWith('p1', config)

    await invoke(IPC_CHANNEL.kanbanTest, ['p1', { base_url: 'edited' }])
    expect(services.kanban.test).toHaveBeenCalledWith('p1', { base_url: 'edited' })

    await invoke(IPC_CHANNEL.kanbanListBoard, ['p1'])
    expect(services.kanban.listBoard).toHaveBeenCalledWith('p1')

    await invoke(IPC_CHANNEL.kanbanCreateItem, ['p1', { title: 'New item' }])
    expect(services.kanban.createItem).toHaveBeenCalledWith('p1', { title: 'New item' })

    await invoke(IPC_CHANNEL.kanbanUpdateItem, ['p1', 'DEMO-1', { stateRef: 'done' }])
    expect(services.kanban.updateItem).toHaveBeenCalledWith('p1', 'DEMO-1', { stateRef: 'done' })

    // The local-file revision travels as one optional trailing argument.
    await invoke(IPC_CHANNEL.kanbanCreateItem, ['p1', { title: 'Local' }, 3])
    expect(services.kanban.createItem).toHaveBeenLastCalledWith('p1', { title: 'Local' }, 3)
    await invoke(IPC_CHANNEL.kanbanUpdateItem, ['p1', 'T-1', { stateRef: 'Done' }, 4])
    expect(services.kanban.updateItem).toHaveBeenLastCalledWith(
      'p1',
      'T-1',
      { stateRef: 'Done' },
      4,
    )

    await invoke(IPC_CHANNEL.kanbanBindLocalFile, ['p1'])
    expect(services.kanban.bindLocalFile).toHaveBeenCalledWith('p1')

    // Teach agents: only the project id crosses; main builds the skill text.
    await invoke(IPC_CHANNEL.kanbanSkillPreview, ['p1'])
    expect(services.kanban.skillPreview).toHaveBeenCalledWith('p1')
    await invoke(IPC_CHANNEL.kanbanWriteSkill, [
      'p1',
      'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    ])
    expect(services.kanban.writeSkill).toHaveBeenCalledWith(
      'p1',
      'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    )

    // Work record Teach agents: same one-project-id and token boundary.
    await invoke(IPC_CHANNEL.resumeSourcesSkillPreview, ['p1'])
    expect(services.resumeSources.skillPreview).toHaveBeenCalledWith('p1')
    await invoke(IPC_CHANNEL.resumeSourcesWriteSkill, [
      'p1',
      'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
    ])
    expect(services.resumeSources.writeSkill).toHaveBeenCalledWith(
      'p1',
      'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
    )

    await invoke(IPC_CHANNEL.kanbanGetItem, ['p1', 'DEMO-1'])
    expect(services.kanban.getItem).toHaveBeenCalledWith('p1', 'DEMO-1')
    const launchInput = {
      projectId: 'p1',
      itemId: 'native-1',
      ref: 'DEMO-1',
      profileId: 'prof-1',
      attemptId: 'attempt-1',
      mode: 'start' as const,
    }
    await invoke(IPC_CHANNEL.kanbanLaunchTask, [launchInput])
    expect(services.kanban.launchTask).toHaveBeenCalledWith(launchInput)
  })

  it('projects:remove cleans the per-project kanban keys', () => {
    const { services, invoke } = createHarness()
    invoke(IPC_CHANNEL.projectsRemove, ['p1'])
    expect(services.kanban.cleanupProject).toHaveBeenCalledWith('p1')
    expect(services.kanban.dropLaunchProject).toHaveBeenCalledWith('p1')
    expect(vi.mocked(services.projects.remove).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(services.kanban.dropLaunchProject).mock.invocationCallOrder[0],
    )
  })

  it('does not drop task launches when project removal fails', () => {
    const { services, invoke } = createHarness()
    vi.mocked(services.projects.remove).mockImplementation(() => {
      throw new AppError('not_found', 'Project not found.', 'projects:remove')
    })
    expect(() => invoke(IPC_CHANNEL.projectsRemove, ['missing'])).toThrow(/Project not found/)
    expect(services.kanban.dropLaunchProject).not.toHaveBeenCalled()
  })

  it('rejects invalid payloads before the service', () => {
    const { services, invoke } = createHarness()
    // One representative per payload family; the rules themselves belong to
    // ipc-validation.test.ts. Every row exercises its channel, so each
    // not-called assertion below proves the parse-before-service order.
    const cases: Array<[string, unknown[]]> = [
      // Exact arity and string type: getConfig, listBoard.
      [IPC_CHANNEL.kanbanGetConfig, []],
      // Config object schema: setConfig.
      [IPC_CHANNEL.kanbanSetConfig, ['p1', []]],
      // String-map payload: test.
      [IPC_CHANNEL.kanbanTest, ['p1', { k: 1 }]],
      // Item schema with the optional local-file revision: createItem, updateItem.
      [IPC_CHANNEL.kanbanCreateItem, ['p1', { title: '' }]],
      // One non-empty project id and nothing else: bindLocalFile, skillPreview;
      // writeSkill adds only the preview token.
      [IPC_CHANNEL.kanbanBindLocalFile, ['']],
      [IPC_CHANNEL.kanbanWriteSkill, ['p1', 'not-a-token']],
      // The whole payload is one launch object: launchTask.
      [IPC_CHANNEL.kanbanLaunchTask, [{ projectId: 'p1', mode: 'resume' }]],
    ]
    for (const [channel, payload] of cases) {
      try {
        invoke(channel, payload)
        expect.unreachable(`validation must reject ${channel} ${JSON.stringify(payload)}`)
      } catch (error) {
        expect((error as Error).message).toContain(APP_ERROR_MARKER)
        expect((error as Error).message).toContain('validation')
      }
    }
    expect(services.kanban.getConfig).not.toHaveBeenCalled()
    expect(services.kanban.setConfig).not.toHaveBeenCalled()
    expect(services.kanban.test).not.toHaveBeenCalled()
    expect(services.kanban.createItem).not.toHaveBeenCalled()
    expect(services.kanban.bindLocalFile).not.toHaveBeenCalled()
    expect(services.kanban.writeSkill).not.toHaveBeenCalled()
    expect(services.kanban.launchTask).not.toHaveBeenCalled()
  })

  it('transports adapter failures with their typed codes and messages', async () => {
    const harness = createHarness()
    vi.mocked(harness.services.kanban.listBoard).mockRejectedValue(
      // Real adapter failures carry the adapter's own code (spec Errors).
      new AppError('auth', 'Plane rejected the token.', 'kanban:listItems'),
    )
    try {
      await harness.invoke(IPC_CHANNEL.kanbanListBoard, ['p1'])
      expect.unreachable('adapter failure must reject')
    } catch (error) {
      const message = (error as Error).message
      expect(message).toContain(APP_ERROR_MARKER)
      expect(message).toContain('auth')
      expect(message).toContain('Plane rejected the token.')
    }
  })
})

describe('taskProgress:* channels (task progress adapters)', () => {
  it('routes validated payloads to the task progress service', async () => {
    const { services, invoke } = createHarness()
    await invoke(IPC_CHANNEL.taskProgressAdaptersList, [])
    expect(services.taskProgress.adaptersList).toHaveBeenCalled()

    await invoke(IPC_CHANNEL.taskProgressGetBinding, ['p1'])
    expect(services.taskProgress.getBinding).toHaveBeenCalledWith('p1')

    await invoke(IPC_CHANNEL.taskProgressSaveBinding, ['p1', 'demo-adapter', { path: 'a.json' }])
    expect(services.taskProgress.saveBinding).toHaveBeenCalledWith('p1', 'demo-adapter', {
      path: 'a.json',
    })
    await invoke(IPC_CHANNEL.taskProgressSaveBinding, ['p1', null, {}])
    expect(services.taskProgress.saveBinding).toHaveBeenCalledWith('p1', null, {})

    await expect(
      invoke(IPC_CHANNEL.taskProgressTest, ['p1', 'demo-adapter', { path: 'draft.json' }]),
    ).resolves.toEqual({ ok: true, summary: 'ok' })
    expect(services.taskProgress.test).toHaveBeenCalledWith('p1', 'demo-adapter', {
      path: 'draft.json',
    })
  })

  it('rejects invalid payloads before the service', () => {
    const { services, invoke } = createHarness()
    // One representative per payload family; the rules themselves belong to
    // ipc-validation.test.ts. Every row exercises its channel, so each
    // not-called assertion below proves the parse-before-service order.
    const cases: Array<[string, unknown[]]> = [
      // Exact arity and string type: getBinding, get.
      [IPC_CHANNEL.taskProgressGetBinding, []],
      // Adapter id plus string values: test, saveBinding.
      [IPC_CHANNEL.taskProgressTest, ['p1', null, {}]],
      // The whole payload is the observed project-id array: observe.
      [IPC_CHANNEL.taskProgressObserve, ['p1']],
    ]
    for (const [channel, payload] of cases) {
      try {
        invoke(channel, payload)
        expect.unreachable(`validation must reject ${channel} ${JSON.stringify(payload)}`)
      } catch (error) {
        expect((error as Error).message).toContain(APP_ERROR_MARKER)
        expect((error as Error).message).toContain('validation')
      }
    }
    expect(services.taskProgress.getBinding).not.toHaveBeenCalled()
    expect(services.taskProgress.test).not.toHaveBeenCalled()
    expect(services.taskProgress.observe).not.toHaveBeenCalled()
  })

  it('routes observe, get and refresh to the service', async () => {
    const { services, invoke } = createHarness()
    await invoke(IPC_CHANNEL.taskProgressObserve, [['p1', 'p2']])
    expect(services.taskProgress.observe).toHaveBeenCalledWith(['p1', 'p2'])
    await invoke(IPC_CHANNEL.taskProgressObserve, [[]])
    expect(services.taskProgress.observe).toHaveBeenLastCalledWith([])
    expect(await invoke(IPC_CHANNEL.taskProgressGet, ['p1'])).toBeNull()
    expect(services.taskProgress.get).toHaveBeenCalledWith('p1')
    expect(await invoke(IPC_CHANNEL.taskProgressRefresh, ['p1'])).toBe(true)
    expect(services.taskProgress.refresh).toHaveBeenCalledWith('p1')
  })

  it('forwards taskProgress:changed events to the broadcast hook', () => {
    const { services } = createHarness()
    const events: unknown[] = []
    registerAppIpcHandlers(createFakeIpcMain().ipcMain, services, {
      showOpenDialog: vi.fn() as never,
      broadcastTaskProgress: (event) => events.push(event),
    })
    const listener = vi.mocked(services.taskProgress.onChanged).mock.calls.at(-1)?.[0]
    listener?.({ projectId: 'p1', cleared: true })
    expect(events).toEqual([{ projectId: 'p1', cleared: true }])
  })

  it('forwards actions:changed events to the broadcast hook', () => {
    const { services } = createHarness()
    const events: unknown[] = []
    registerAppIpcHandlers(createFakeIpcMain().ipcMain, services, {
      showOpenDialog: vi.fn() as never,
      broadcastActions: (event) => events.push(event),
    })
    const listener = vi.mocked(services.actions.onChanged).mock.calls.at(-1)?.[0]
    listener?.({ projectId: 'p1' })
    expect(events).toEqual([{ projectId: 'p1' }])
  })

  it('projects:remove cleans the per-project task progress keys after the removal', () => {
    const { services, invoke } = createHarness()
    invoke(IPC_CHANNEL.projectsRemove, ['p1'])
    expect(services.taskProgress.cleanupProject).toHaveBeenCalledWith('p1')
    expect(vi.mocked(services.projects.remove).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(services.taskProgress.cleanupProject).mock.invocationCallOrder[0],
    )
  })

  it('keeps the task progress keys when the project removal fails', () => {
    const { services, invoke } = createHarness()
    vi.mocked(services.projects.remove).mockImplementation(() => {
      throw new AppError('not_found', 'Project not found.', 'projects:remove')
    })
    expect(() => invoke(IPC_CHANNEL.projectsRemove, ['missing'])).toThrow(/Project not found/)
    expect(services.taskProgress.cleanupProject).not.toHaveBeenCalled()
  })
})

describe('ai:* channels (spec ai-profiles rule 23)', () => {
  it.each([
    [IPC_CHANNEL.aiSelectionGet, 'selectionGet', []],
    [IPC_CHANNEL.aiSelectionSet, 'selectionSet', [{ defaultProfileId: 'h', consumers: {} }]],
    [IPC_CHANNEL.aiProjectSelectionGet, 'projectSelectionGet', ['p1']],
    [
      IPC_CHANNEL.aiProjectSelectionSet,
      'projectSelectionSet',
      ['p1', { defaultProfileId: null, consumers: { c: 'h' } }],
    ],
    [IPC_CHANNEL.aiConsumersList, 'consumersList', [null]],
    [IPC_CHANNEL.aiRun, 'run', ['c', null, 'prompt', 'r1']],
    [IPC_CHANNEL.aiCancel, 'cancel', ['r1']],
  ] as const)('routes and sender-guards %s', (channel, method, args) => {
    const { services, invoke } = createHarness()
    expect(() => invoke(channel, [...args], 'https://untrusted.example')).toThrow(/untrusted/)
    expect(services.ai[method]).not.toHaveBeenCalled()
    invoke(channel, [...args])
    expect(services.ai[method]).toHaveBeenCalled()
  })
})

describe('agentProfiles:* channels', () => {
  it.each([
    [IPC_CHANNEL.agentProfilesLibraryGet, 'libraryGet', []],
    [IPC_CHANNEL.agentProfilesTemplatesGet, 'templatesGet', []],
    [IPC_CHANNEL.agentProfilesSelectionGet, 'selectionGet', ['p1']],
    [
      IPC_CHANNEL.agentProfilesSelectionSet,
      'selectionSet',
      ['p1', { selectedIds: [], defaultId: null }],
    ],
    [
      IPC_CHANNEL.agentProfilesPut,
      'put',
      [{ id: null, name: 'Agent', command: 'agent "{prompt}"' }],
    ],
    [IPC_CHANNEL.agentProfilesDelete, 'delete', ['a']],
    [IPC_CHANNEL.agentProfilesAssertRemovable, 'assertRemovable', ['a', 'headless']],
  ] as const)('routes and sender-guards %s', (channel, method, args) => {
    const { services, invoke } = createHarness()
    expect(() => invoke(channel, [...args], 'https://untrusted.example')).toThrow(/untrusted/)
    expect(services.agentProfiles[method]).not.toHaveBeenCalled()
    invoke(channel, [...args])
    expect(services.agentProfiles[method]).toHaveBeenCalledWith(...args)
  })
  const input = {
    id: null,
    name: 'Claude',
    command: 'claude "{prompt}"',
  }

  it('routes get, put, and delete to the service', () => {
    const { services, invoke } = createHarness()
    invoke(IPC_CHANNEL.agentProfilesGet, ['p1'])
    expect(services.agentProfiles.get).toHaveBeenCalledWith('p1')
    invoke(IPC_CHANNEL.agentProfilesPut, [input])
    expect(services.agentProfiles.put).toHaveBeenCalledWith(input)
    invoke(IPC_CHANNEL.agentProfilesDelete, ['id-1'])
    expect(services.agentProfiles.delete).toHaveBeenCalledWith('id-1')
  })

  it('projects:remove deletes that project’s agent profiles and AI overrides after the project row is removed', () => {
    const { services, invoke } = createHarness()
    invoke(IPC_CHANNEL.projectsRemove, ['p1'])
    expect(services.projects.remove).toHaveBeenCalledWith('p1')
    expect(services.agentProfiles.cleanupProject).toHaveBeenCalledWith('p1')
    expect(services.ai.cleanupProject).toHaveBeenCalledWith('p1')
    expect(vi.mocked(services.projects.remove).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(services.ai.cleanupProject).mock.invocationCallOrder[0],
    )
  })

  it('scopes headless requests to the sending window: test, run and cancel carry its id', () => {
    const { services, invoke } = createHarness()
    invoke(IPC_CHANNEL.agentProfilesTestHeadless, ['a', 'req-1'], undefined, true, 7)
    expect(services.agentProfiles.testHeadless).toHaveBeenCalledWith('a', {
      senderId: 7,
      requestId: 'req-1',
    })
    invoke(IPC_CHANNEL.aiRun, ['consumer', 'p1', 'prompt', 'req-2'], undefined, true, 7)
    expect(services.ai.run).toHaveBeenCalledWith('consumer', 'p1', 'prompt', {
      senderId: 7,
      requestId: 'req-2',
    })
    invoke(IPC_CHANNEL.aiCancel, ['req-2'], undefined, true, 9)
    expect(services.ai.cancel).toHaveBeenCalledWith({ senderId: 9, requestId: 'req-2' })
  })

  it('projects:remove preserves project rows and running sessions when profile migration fails', () => {
    const { services, invoke } = createHarness()
    vi.mocked(services.agentProfiles.libraryGet).mockImplementation(() => {
      throw new AppError('validation', 'Cannot migrate agent profiles: original data preserved.')
    })
    expect(() => invoke(IPC_CHANNEL.projectsRemove, ['p1'])).toThrow(/Cannot migrate/)
    expect(services.projects.remove).not.toHaveBeenCalled()
    expect(services.chats.remove).not.toHaveBeenCalled()
    expect(services.state.delete).not.toHaveBeenCalled()
    expect(services.agentProfiles.cleanupProject).not.toHaveBeenCalled()
    expect(services.kanban.dropLaunchProject).not.toHaveBeenCalled()
    expect(services.actions.stopForProject).not.toHaveBeenCalled()
    expect(services.terminals.terminate).not.toHaveBeenCalled()
    expect(services.terminals.terminateProjectBottom).not.toHaveBeenCalled()
  })

  it('does not delete agent profiles when project removal fails', () => {
    const { services, invoke } = createHarness()
    vi.mocked(services.projects.remove).mockImplementation(() => {
      throw new AppError('not_found', 'Project not found.', 'projects:remove')
    })
    expect(() => invoke(IPC_CHANNEL.projectsRemove, ['missing'])).toThrow(/Project not found/)
    expect(services.agentProfiles.cleanupProject).not.toHaveBeenCalled()
  })

  it('rejects an invalid profile before the service', () => {
    const { services, invoke } = createHarness()
    expect(() => invoke(IPC_CHANNEL.agentProfilesPut, [{ ...input, name: '  ' }])).toThrow(
      APP_ERROR_MARKER,
    )
    expect(() => invoke(IPC_CHANNEL.agentProfilesPut, [{ ...input, command: 'claude' }])).toThrow(
      /exactly once/,
    )
    expect(services.agentProfiles.put).not.toHaveBeenCalled()
  })
})

function callCount(spy: unknown): number {
  return vi.mocked(spy as (...args: unknown[]) => unknown).mock.calls.length
}

function effectCounts(harness: Harness): Record<string, number> {
  const { services } = harness
  return {
    dialog: callCount(harness.showOpenDialog),
    picker: callCount(services.dialogs.pickDirectory),
    stateGet: callCount(services.state.get),
    stateSet: callCount(services.state.set),
    stateDelete: callCount(services.state.delete),
    projectAdd: callCount(services.projects.add),
    projectRemove: callCount(services.projects.remove),
    chatList: callCount(services.chats.list),
    chatRemove: callCount(services.chats.remove),
    libraryGet: callCount(services.agentProfiles.libraryGet),
    profileCleanup: callCount(services.agentProfiles.cleanupProject),
    kanbanDrop: callCount(services.kanban.dropLaunchProject),
    kanbanCleanup: callCount(services.kanban.cleanupProject),
    taskCleanup: callCount(services.taskProgress.cleanupProject),
    actionStop: callCount(services.actions.stopForProject),
    terminalTerminate: callCount(services.terminals.terminate),
    terminalBottom: callCount(services.terminals.terminateProjectBottom),
  }
}

async function settle(run: () => unknown): Promise<unknown> {
  try {
    await run()
    return null
  } catch (error) {
    return error
  }
}

const NO_SIDE_EFFECTS = {
  dialog: 0,
  picker: 0,
  stateGet: 0,
  stateSet: 0,
  stateDelete: 0,
  projectAdd: 0,
  projectRemove: 0,
  chatList: 0,
  chatRemove: 0,
  libraryGet: 0,
  profileCleanup: 0,
  kanbanDrop: 0,
  kanbanCleanup: 0,
  taskCleanup: 0,
  actionStop: 0,
  terminalTerminate: 0,
  terminalBottom: 0,
}

describe('special handlers require a validation entry', () => {
  async function expectMissingEntry(
    channel: string,
    payload: unknown[],
    message: string,
  ): Promise<void> {
    validationTestControl.omitChannel = channel
    const harness = createHarness()
    const error = await settle(() => harness.invoke(channel, payload))
    const parsed = parseAppErrorPayload(error)
    expect({
      code: parsed?.code ?? null,
      message: parsed?.message ?? null,
      channel: parsed?.channel ?? null,
      ...effectCounts(harness),
    }).toEqual({
      code: 'validation',
      message,
      channel,
      ...NO_SIDE_EFFECTS,
    })
  }

  it('rejects projects:add before the dialog when its validation entry is missing', async () => {
    await expectMissingEntry(IPC_CHANNEL.projectsAdd, [], 'Project add validation is unavailable.')
  })

  it('rejects projects:remove before cleanup when its validation entry is missing', async () => {
    await expectMissingEntry(
      IPC_CHANNEL.projectsRemove,
      ['p1'],
      'Project removal validation is unavailable.',
    )
  })

  it('rejects chats:remove before termination when its validation entry is missing', async () => {
    await expectMissingEntry(
      IPC_CHANNEL.chatsRemove,
      ['t1'],
      'Chat removal validation is unavailable.',
    )
  })

  it('runs projects:add, projects:remove, and chats:remove only after parse', async () => {
    const order: string[] = []
    validationTestControl.traceParse = new Set([
      IPC_CHANNEL.projectsAdd,
      IPC_CHANNEL.projectsRemove,
      IPC_CHANNEL.chatsRemove,
    ])
    validationTestControl.parseOrder = order
    const harness = createHarness()
    harness.showOpenDialog.mockImplementation(() => {
      order.push('dialog')
      return Promise.resolve({ canceled: false, filePaths: ['D:/code/demo'] })
    })
    vi.mocked(harness.services.projects.remove).mockImplementation(() => {
      order.push('projects.remove')
    })
    vi.mocked(harness.services.chats.remove).mockImplementation(() => {
      order.push('chats.remove')
    })
    vi.mocked(harness.services.terminals.terminate).mockImplementation(() => {
      order.push('terminals.terminate')
    })

    const addRejected = await settle(() => harness.invoke(IPC_CHANNEL.projectsAdd, ['raw']))
    expect(parseAppErrorPayload(addRejected)?.code).toBe('validation')
    expect(parseAppErrorPayload(addRejected)?.message).toContain('expected 0 argument')
    expect(order).toEqual([IPC_CHANNEL.projectsAdd])
    expect(harness.showOpenDialog).not.toHaveBeenCalled()
    expect(harness.services.state.get).not.toHaveBeenCalled()
    expect(harness.services.projects.add).not.toHaveBeenCalled()

    await harness.invoke(IPC_CHANNEL.projectsAdd, [])
    expect(order).toEqual([IPC_CHANNEL.projectsAdd, IPC_CHANNEL.projectsAdd, 'dialog'])
    expect(vi.mocked(harness.services.state.get).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(harness.showOpenDialog).mock.invocationCallOrder[0],
    )
    expect(vi.mocked(harness.showOpenDialog).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(harness.services.state.set).mock.invocationCallOrder[0],
    )
    expect(vi.mocked(harness.services.state.set).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(harness.services.projects.add).mock.invocationCallOrder[0],
    )
    expect(harness.services.state.set).toHaveBeenCalledWith(
      'projects.lastDirectory',
      'D:/code/demo',
    )
    expect(harness.services.projects.add).toHaveBeenCalledWith('D:/code/demo')

    const removeRejected = await settle(() =>
      harness.invoke(IPC_CHANNEL.projectsRemove, ['p1', 'raw']),
    )
    expect(parseAppErrorPayload(removeRejected)?.code).toBe('validation')
    expect(parseAppErrorPayload(removeRejected)?.message).toContain('expected 1 argument')
    expect(harness.services.chats.list).not.toHaveBeenCalled()
    expect(harness.services.projects.remove).not.toHaveBeenCalled()
    expect(harness.services.agentProfiles.libraryGet).not.toHaveBeenCalled()
    expect(harness.services.terminals.terminateProjectBottom).not.toHaveBeenCalled()
    expect(order).toEqual([
      IPC_CHANNEL.projectsAdd,
      IPC_CHANNEL.projectsAdd,
      'dialog',
      IPC_CHANNEL.projectsRemove,
    ])

    harness.invoke(IPC_CHANNEL.projectsRemove, ['p1'])
    expect(order).toEqual([
      IPC_CHANNEL.projectsAdd,
      IPC_CHANNEL.projectsAdd,
      'dialog',
      IPC_CHANNEL.projectsRemove,
      IPC_CHANNEL.projectsRemove,
      'projects.remove',
    ])
    expect(harness.services.projects.remove).toHaveBeenCalledExactlyOnceWith('p1')
    expect(harness.services.agentProfiles.libraryGet).toHaveBeenCalledOnce()
    expect(harness.services.kanban.cleanupProject).toHaveBeenCalledExactlyOnceWith('p1')
    expect(harness.services.taskProgress.cleanupProject).toHaveBeenCalledExactlyOnceWith('p1')
    expect(harness.services.actions.stopForProject).toHaveBeenCalledExactlyOnceWith('p1')
    expect(harness.services.terminals.terminateProjectBottom).toHaveBeenCalledExactlyOnceWith('p1')
    expect(harness.services.chats.remove).not.toHaveBeenCalled()

    const chatRejected = await settle(() => harness.invoke(IPC_CHANNEL.chatsRemove, ['t1', 'raw']))
    expect(parseAppErrorPayload(chatRejected)?.code).toBe('validation')
    expect(parseAppErrorPayload(chatRejected)?.message).toContain('expected 1 argument')
    expect(harness.services.chats.remove).not.toHaveBeenCalled()
    expect(harness.services.terminals.terminate).not.toHaveBeenCalled()

    harness.invoke(IPC_CHANNEL.chatsRemove, ['t1'])
    expect(order.at(-4)).toBe(IPC_CHANNEL.chatsRemove)
    expect(order.at(-3)).toBe(IPC_CHANNEL.chatsRemove)
    expect(order.at(-2)).toBe('chats.remove')
    expect(order.at(-1)).toBe('terminals.terminate')
    expect(harness.services.chats.remove).toHaveBeenCalledExactlyOnceWith('t1')
    expect(harness.services.terminals.terminate).toHaveBeenCalledExactlyOnceWith('t1')
  })
})
