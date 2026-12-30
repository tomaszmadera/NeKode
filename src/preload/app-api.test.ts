import { IPC_CHANNEL, LOCAL_TASK_FILE_MISSING } from '@shared/ipc-contract'
import { AppError, serializeAppError } from '@shared/ipc-error'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createAppApi } from './app-api'

function createIpcMock() {
  const invocations: Array<{ channel: string; args: unknown[] }> = []
  const listeners = new Map<string, Set<(...args: unknown[]) => void>>()
  return {
    invocations,
    listeners,
    invoke: (channel: string, ...args: unknown[]) => {
      invocations.push({ channel, args })
      return Promise.resolve(null)
    },
    on: (channel: string, listener: (...args: unknown[]) => void) => {
      const set = listeners.get(channel) ?? new Set()
      set.add(listener)
      listeners.set(channel, set)
    },
    off: (channel: string, listener: (...args: unknown[]) => void) => {
      listeners.get(channel)?.delete(listener)
    },
  }
}

describe('preload app api', () => {
  it('routes saved Resume source operations and unsubscribes revision events', async () => {
    const ipc = createIpcMock()
    const api = createAppApi(ipc).resumeSources
    const template = {
      id: null,
      revision: null,
      name: 'Files',
      prompt: '{taskPath}',
      source: {
        kind: 'files' as const,
        directory: '.',
        pattern: '*.md',
        recursive: false,
        identity: 'stem' as const,
      },
    }
    await api.list()
    await api.put(template)
    await api.duplicate('saved', 1)
    await api.delete('saved', 1)
    await api.restore('saved')
    await api.test('saved', 'project', 1, 'request')
    await api.cancel('request')
    await api.bind('project', 'saved')
    await api.binding('project')
    await api.usage('saved')
    await api.discover('project', 'req-disc')
    await api.availability('project', 'req-board')
    await api.prepare('project', 'tok-1', 'req-prep')
    await api.importLegacy()
    await api.skillPreview('project')
    await api.writeSkill('project', 'a'.repeat(64))
    expect(ipc.invocations).toEqual([
      { channel: IPC_CHANNEL.resumeSourcesList, args: [] },
      { channel: IPC_CHANNEL.resumeSourcesPut, args: [template] },
      { channel: IPC_CHANNEL.resumeSourcesDuplicate, args: ['saved', 1] },
      { channel: IPC_CHANNEL.resumeSourcesDelete, args: ['saved', 1] },
      { channel: IPC_CHANNEL.resumeSourcesRestore, args: ['saved'] },
      { channel: IPC_CHANNEL.resumeSourcesTest, args: ['saved', 'project', 1, 'request'] },
      { channel: IPC_CHANNEL.resumeSourcesCancel, args: ['request'] },
      { channel: IPC_CHANNEL.resumeSourcesBind, args: ['project', 'saved'] },
      { channel: IPC_CHANNEL.resumeSourcesBinding, args: ['project'] },
      { channel: IPC_CHANNEL.resumeSourcesUsage, args: ['saved'] },
      { channel: IPC_CHANNEL.resumeSourcesDiscover, args: ['project', 'req-disc'] },
      { channel: IPC_CHANNEL.resumeSourcesAvailability, args: ['project', 'req-board'] },
      { channel: IPC_CHANNEL.resumeSourcesPrepare, args: ['project', 'tok-1', 'req-prep'] },
      { channel: IPC_CHANNEL.resumeSourcesImportLegacy, args: [] },
      { channel: IPC_CHANNEL.resumeSourcesSkillPreview, args: ['project'] },
      { channel: IPC_CHANNEL.resumeSourcesWriteSkill, args: ['project', 'a'.repeat(64)] },
    ])
    const callback = vi.fn()
    const unsubscribe = api.onChanged(callback)
    const listener = [...(ipc.listeners.get(IPC_CHANNEL.resumeSourcesChanged) ?? [])][0]
    listener({}, null)
    listener({}, { revision: -1, templateId: 'saved' })
    listener({}, { revision: 2, templateId: '../path' })
    expect(callback).not.toHaveBeenCalled()
    listener({}, { revision: 2, templateId: 'saved' })
    expect(callback).toHaveBeenCalledWith({ revision: 2, templateId: 'saved' })
    unsubscribe()
    expect(ipc.listeners.get(IPC_CHANNEL.resumeSourcesChanged)?.size).toBe(0)
  })
  it('exposes the host platform the preload passes in (no IPC round trip)', () => {
    const ipc = createIpcMock()
    expect(createAppApi(ipc, 'linux').platform).toBe('linux')
    expect(createAppApi(ipc, 'win32').platform).toBe('win32')
    expect(ipc.invocations).toEqual([])
  })

  it('exposes the home directory the preload passes in (display-only ~ paths)', () => {
    const ipc = createIpcMock()
    expect(createAppApi(ipc, 'linux', '/home/demo').homeDir).toBe('/home/demo')
    expect(createAppApi(ipc, 'win32').homeDir).toBeUndefined()
    expect(ipc.invocations).toEqual([])
  })

  it('routes the app update calls with no arguments', async () => {
    const ipc = createIpcMock()
    const api = createAppApi(ipc).appUpdate
    await api.latest()
    await api.download()
    await api.launch()
    expect(ipc.invocations).toEqual([
      { channel: IPC_CHANNEL.appUpdateLatest, args: [] },
      { channel: IPC_CHANNEL.appUpdateDownload, args: [] },
      { channel: IPC_CHANNEL.appUpdateLaunch, args: [] },
    ])
  })

  it('routes the window screenshot call with no arguments', async () => {
    const ipc = createIpcMock()
    await createAppApi(ipc).window.copyScreenshot()
    expect(ipc.invocations).toEqual([{ channel: IPC_CHANNEL.windowCopyScreenshot, args: [] }])
  })

  it('routes the typed global usage API with no project scope', async () => {
    const ipc = createIpcMock(),
      api = createAppApi(ipc).usage
    const settings = {
      connections: [],
      pin: null,
      export: { enabled: false, path: null },
    }
    const connection = {
      id: 'fixture',
      label: 'Fixture',
      serviceId: 'test',
      adapterId: 'fixture',
      enabled: false,
      config: {},
    }
    await api.listAdapters()
    await api.getSettings()
    await api.saveSettings(settings)
    await api.read()
    await api.refresh({ connectionId: 'account' })
    await api.test(connection)
    await api.pickFile(false)
    await api.getEnabled()
    await api.setEnabled(true)
    expect(ipc.invocations).toEqual([
      { channel: IPC_CHANNEL.usageListAdapters, args: [] },
      { channel: IPC_CHANNEL.usageGetSettings, args: [] },
      { channel: IPC_CHANNEL.usageSaveSettings, args: [settings] },
      { channel: IPC_CHANNEL.usageRead, args: [] },
      { channel: IPC_CHANNEL.usageRefresh, args: [{ connectionId: 'account' }] },
      { channel: IPC_CHANNEL.usageTest, args: [connection] },
      { channel: IPC_CHANNEL.usagePickFile, args: [false] },
      { channel: IPC_CHANNEL.usageGetEnabled, args: [] },
      { channel: IPC_CHANNEL.usageSetEnabled, args: [true] },
    ])
  })

  it('requests a read-only dictionary without transport or paging arguments', async () => {
    const ipc = createIpcMock()
    await createAppApi(ipc).dictation.dictionaryList()
    expect(ipc.invocations).toEqual([{ channel: IPC_CHANNEL.dictationDictionaryList, args: [] }])
  })
  it('decodes a rejected invoke in the wire error shape into the typed payload', async () => {
    // Regression: main transports typed errors as a serialized payload inside
    // the rejection message; the bridge must decode that wire shape to the
    // structured AppErrorPayload the renderer contract promises (a silent
    // mis-decode would surface as a generic failure).
    const ipc = createIpcMock()
    ipc.invoke = () =>
      Promise.reject(
        new Error(
          serializeAppError(new AppError('not_found', 'No such project.', 'projects:remove')),
        ),
      )
    await expect(createAppApi(ipc).projects.remove('p1')).rejects.toEqual({
      nekodeAppError: true,
      code: 'not_found',
      kind: 'not_found',
      message: 'No such project.',
      channel: 'projects:remove',
    })
  })
  it('keeps the error detail the renderer uses to offer Use a local task list', async () => {
    const ipc = createIpcMock()
    ipc.invoke = () =>
      Promise.reject(
        new Error(
          serializeAppError(
            new AppError(
              'not_found',
              'The task file .nekode/tasks.json was not found.',
              'kanban:listBoard',
              undefined,
              LOCAL_TASK_FILE_MISSING,
            ),
          ),
        ),
      )
    await expect(createAppApi(ipc).kanban.listBoard('p1')).rejects.toMatchObject({
      code: 'not_found',
      detail: LOCAL_TASK_FILE_MISSING,
    })
  })
  it('routes desktop activation with no keys, window or command arguments', async () => {
    const ipc = createIpcMock()
    const api = createAppApi(ipc)
    await api.dictation.desktopSetup()
    await api.dictation.desktopConfigure({ enabled: true, confirmed: false })
    await api.dictation.desktopActivate()
    expect(ipc.invocations).toEqual([
      { channel: IPC_CHANNEL.dictationDesktopSetup, args: [] },
      {
        channel: IPC_CHANNEL.dictationDesktopConfigure,
        args: [{ enabled: true, confirmed: false }],
      },
      { channel: IPC_CHANNEL.dictationDesktopActivate, args: [] },
    ])
  })
  it('routes session audio and cancel, validates result events and removes subscriptions', async () => {
    const ipc = createIpcMock()
    const api = createAppApi(ipc)
    const wav = new ArrayBuffer(44)
    await api.dictation.start('chat', null)
    await api.dictation.audio('session', wav)
    await api.dictation.cancel('session')
    expect(ipc.invocations).toEqual([
      { channel: IPC_CHANNEL.dictationStart, args: ['chat', null] },
      { channel: IPC_CHANNEL.dictationAudio, args: ['session', wav] },
      { channel: IPC_CHANNEL.dictationCancel, args: ['session'] },
    ])
    const callback = vi.fn()
    const unsubscribe = api.dictation.onResult(callback)
    const listener = [...(ipc.listeners.get(IPC_CHANNEL.dictationResult) ?? [])][0]
    listener({}, { text: 'malformed' })
    expect(callback).not.toHaveBeenCalled()
    const result = {
      sessionId: 'session',
      chatId: 'chat',
      outcome: 'success',
      text: 'hello',
      warning: 'hint',
      error: null,
      retryable: false,
    }
    listener({}, result)
    expect(callback).toHaveBeenCalledExactlyOnceWith(result)
    const quickNotesResult = {
      sessionId: 'qn-session',
      chatId: '',
      destination: { kind: 'quick-notes' as const },
      outcome: 'success' as const,
      text: 'quick note text',
      warning: null,
      error: null,
      retryable: false,
    }
    listener({}, quickNotesResult)
    expect(callback).toHaveBeenLastCalledWith(quickNotesResult)
    // Reject mismatched destination / chatId combinations
    listener({}, { ...quickNotesResult, chatId: 'chat-1' })
    expect(callback).toHaveBeenCalledTimes(2)
    unsubscribe()
    expect(ipc.listeners.get(IPC_CHANNEL.dictationResult)?.size).toBe(0)
  })
  it('routes taskProgress observe/get/refresh and filters malformed changed events', async () => {
    const ipc = createIpcMock()
    const api = createAppApi(ipc)
    await api.taskProgress.observe(['p1', 'p2'])
    await api.taskProgress.get('p1')
    await api.taskProgress.refresh('p1')
    expect(ipc.invocations).toEqual([
      { channel: IPC_CHANNEL.taskProgressObserve, args: [['p1', 'p2']] },
      { channel: IPC_CHANNEL.taskProgressGet, args: ['p1'] },
      { channel: IPC_CHANNEL.taskProgressRefresh, args: ['p1'] },
    ])
    const callback = vi.fn()
    const unsubscribe = api.taskProgress.onChanged(callback)
    const listener = [...(ipc.listeners.get(IPC_CHANNEL.taskProgressChanged) ?? [])][0]
    listener({}, { projectId: 'p1' })
    listener({}, { projectId: 7, cleared: true })
    expect(callback).not.toHaveBeenCalled()
    const snapshot = {
      projectId: 'p1',
      adapterId: 'demo',
      status: 'ok',
      tasks: [],
      receivedAt: '2026-10-23T10:00:00.000Z',
    }
    listener({}, snapshot)
    listener({}, { projectId: 'p1', cleared: true })
    expect(callback.mock.calls).toEqual([[snapshot], [{ projectId: 'p1', cleared: true }]])
    unsubscribe()
    expect(ipc.listeners.get(IPC_CHANNEL.taskProgressChanged)?.size).toBe(0)
  })
  it('subscribes to actions:changed and filters malformed events', () => {
    const ipc = createIpcMock()
    const api = createAppApi(ipc)
    const callback = vi.fn()
    const unsubscribe = api.actions.onChanged(callback)
    const listener = [...(ipc.listeners.get(IPC_CHANNEL.actionsChanged) ?? [])][0]
    listener({}, { projectId: 7 })
    listener({}, null)
    expect(callback).not.toHaveBeenCalled()
    listener({}, { projectId: 'p1' })
    expect(callback.mock.calls).toEqual([[{ projectId: 'p1' }]])
    unsubscribe()
    expect(ipc.listeners.get(IPC_CHANNEL.actionsChanged)?.size).toBe(0)
  })
  it('routes plugin calls and filters malformed plugins:changed events', async () => {
    const ipc = createIpcMock()
    const api = createAppApi(ipc)
    await api.plugins.setEnabled('docker', false)
    await api.plugins.invokeAction('docker', 'stop', 'c1')
    await api.plugins.openLink('docker', 'http://localhost:80')
    await api.plugins.pickFile()
    await api.plugins.legacyAdapters()
    await api.plugins.saveSlots('docker', ['tab'])
    expect(ipc.invocations).toEqual([
      { channel: IPC_CHANNEL.pluginsSetEnabled, args: ['docker', false] },
      { channel: IPC_CHANNEL.pluginsInvokeAction, args: ['docker', 'stop', 'c1'] },
      { channel: IPC_CHANNEL.pluginsOpenLink, args: ['docker', 'http://localhost:80'] },
      { channel: IPC_CHANNEL.pluginsPickFile, args: [] },
      { channel: IPC_CHANNEL.pluginsLegacyAdapters, args: [] },
      { channel: IPC_CHANNEL.pluginsSaveSlots, args: ['docker', ['tab']] },
    ])
    ipc.invocations.length = 0
    await api.plugins.install()
    await api.plugins.confirmInstall('token')
    await api.plugins.checkUpdates()
    await api.plugins.prepareUpdate('example')
    await api.plugins.confirmUpdate('00000000-0000-0000-0000-000000000000')
    await api.plugins.remove('example')
    await api.plugins.reload()
    await api.plugins.setActiveProject('p1')
    await api.plugins.saveProjectOverrides('p1', 'example', { enabled: 'off', config: {} })
    expect(ipc.invocations).toEqual([
      { channel: IPC_CHANNEL.pluginsInstall, args: [] },
      { channel: IPC_CHANNEL.pluginsConfirmInstall, args: ['token'] },
      { channel: IPC_CHANNEL.pluginsCheckUpdates, args: [] },
      { channel: IPC_CHANNEL.pluginsPrepareUpdate, args: ['example'] },
      {
        channel: IPC_CHANNEL.pluginsConfirmUpdate,
        args: ['00000000-0000-0000-0000-000000000000'],
      },
      { channel: IPC_CHANNEL.pluginsRemove, args: ['example'] },
      { channel: IPC_CHANNEL.pluginsReload, args: [] },
      { channel: IPC_CHANNEL.pluginsSetActiveProject, args: ['p1'] },
      {
        channel: IPC_CHANNEL.pluginsSaveProjectOverrides,
        args: ['p1', 'example', { enabled: 'off', config: {} }],
      },
    ])
    const callback = vi.fn()
    const unsubscribe = api.plugins.onChanged(callback)
    const listener = [...(ipc.listeners.get(IPC_CHANNEL.pluginsChanged) ?? [])][0]
    listener({}, { plugins: 'x' })
    listener({}, { plugins: [{ id: 1 }] })
    expect(callback).not.toHaveBeenCalled()
    listener({}, { plugins: [{ id: 'docker', status: 'running' }] })
    expect(callback).toHaveBeenCalledTimes(1)
    unsubscribe()
    expect(ipc.listeners.get(IPC_CHANNEL.pluginsChanged)?.size).toBe(0)
  })

  it('routes notification calls and filters malformed notifications:changed payloads', async () => {
    const ipc = createIpcMock()
    const api = createAppApi(ipc)
    const input = { kind: 'success', title: 'Quick notes', message: 'Note copied' } as const
    await api.notifications.show(input)
    await api.notifications.list()
    await api.notifications.dismiss('n1')
    await api.notifications.clear()
    await api.notifications.markAllRead()
    expect(ipc.invocations).toEqual([
      { channel: IPC_CHANNEL.notificationsShow, args: [input] },
      { channel: IPC_CHANNEL.notificationsList, args: [] },
      { channel: IPC_CHANNEL.notificationsDismiss, args: ['n1'] },
      { channel: IPC_CHANNEL.notificationsClear, args: [] },
      { channel: IPC_CHANNEL.notificationsMarkAllRead, args: [] },
    ])
    const callback = vi.fn()
    const unsubscribe = api.notifications.onChanged(callback)
    const listener = [...(ipc.listeners.get(IPC_CHANNEL.notificationsChanged) ?? [])][0]
    const valid = {
      id: 'n1',
      kind: 'success',
      title: 'Quick notes',
      message: 'Note copied',
      createdAt: '2026-12-19T10:00:00.000Z',
      source: { type: 'app' },
      read: false,
    }
    listener({}, null)
    listener({}, { notifications: 'x', unreadCount: 0 })
    listener({}, { notifications: [valid], unreadCount: -1 })
    listener({}, { notifications: [{ ...valid, kind: 'warning' }], unreadCount: 1 })
    listener({}, { notifications: [{ ...valid, source: { type: 'plugin' } }], unreadCount: 1 })
    listener({}, { notifications: [{ ...valid, message: 5 }], unreadCount: 1 })
    expect(callback).not.toHaveBeenCalled()
    listener({}, { notifications: [valid], unreadCount: 1 })
    expect(callback).toHaveBeenCalledExactlyOnceWith({ notifications: [valid], unreadCount: 1 })
    unsubscribe()
    expect(ipc.listeners.get(IPC_CHANNEL.notificationsChanged)?.size).toBe(0)
  })

  it('passes the editor payload and quit warning through the typed plugin bridge', async () => {
    const ipc = createIpcMock()
    const api = createAppApi(ipc)
    const save = {
      kind: 'save',
      instanceId: 'running-instance',
      text: 'note',
      revision: 1,
    } as const
    const notes = { kind: 'list', offset: 50 } as const
    await api.plugins.invokeAction('quick-notes', 'save', 'note', save)
    await api.plugins.quickNotes(save.instanceId, notes)
    await api.plugins.setQuickNotesQuitWarning(true)
    expect(ipc.invocations).toEqual([
      { channel: IPC_CHANNEL.pluginsInvokeAction, args: ['quick-notes', 'save', 'note', save] },
      { channel: IPC_CHANNEL.pluginsQuickNotes, args: [save.instanceId, notes] },
      { channel: IPC_CHANNEL.pluginsSetQuickNotesQuitWarning, args: [true] },
    ])
  })
  it('routes the five dictation methods without exposing transport controls', async () => {
    const ipc = createIpcMock()
    const api = createAppApi(ipc)
    const settings = {
      enabled: true,
      language: 'pl',
      model: 'default' as const,
      timeoutSeconds: 30,
    }
    await api.dictation.status()
    await api.dictation.testConnection()
    await api.dictation.refreshModels()
    await api.dictation.getSettings()
    await api.dictation.setSettings(settings)
    expect(ipc.invocations).toEqual([
      { channel: IPC_CHANNEL.dictationStatus, args: [] },
      { channel: IPC_CHANNEL.dictationTestConnection, args: [] },
      { channel: IPC_CHANNEL.dictationRefreshModels, args: [] },
      { channel: IPC_CHANNEL.dictationGetSettings, args: [] },
      { channel: IPC_CHANNEL.dictationSetSettings, args: [settings] },
    ])
  })
  it('routes the provider, dictionary and post-processing dictation methods', async () => {
    const ipc = createIpcMock()
    const api = createAppApi(ipc)
    await api.dictation.providersList()
    await api.dictation.providersTestConnection('elevenlabs', { apiKey: 'xi-123' })
    await api.dictation.providersDiscoverModels('openrouter')
    await api.dictation.providersGetConfig('openrouter')
    await api.dictation.providersSetConfig('openrouter', { model: 'm1' })
    await api.dictation.getActiveProvider()
    await api.dictation.setActiveProvider('elevenlabs')
    await api.dictation.dictionaryList('p1')
    await api.dictation.dictionaryAdd({ term: 'Vitest', scope: 'global' })
    await api.dictation.dictionaryUpdate('d1', { term: 'Vitest 2' })
    await api.dictation.dictionaryDelete('d1')
    await api.dictation.dictionaryToggle('d1', false)
    await api.dictation.postProcessingGetSettings()
    await api.dictation.postProcessingSetSettings({ mode: 'disabled', level: 'light' })

    expect(ipc.invocations).toEqual([
      { channel: IPC_CHANNEL.dictationProvidersList, args: [] },
      {
        channel: IPC_CHANNEL.dictationProvidersTestConnection,
        args: ['elevenlabs', { apiKey: 'xi-123' }],
      },
      { channel: IPC_CHANNEL.dictationProvidersDiscoverModels, args: ['openrouter'] },
      { channel: IPC_CHANNEL.dictationProvidersGetConfig, args: ['openrouter'] },
      {
        channel: IPC_CHANNEL.dictationProvidersSetConfig,
        args: ['openrouter', { model: 'm1' }],
      },
      { channel: IPC_CHANNEL.dictationGetActiveProvider, args: [] },
      { channel: IPC_CHANNEL.dictationSetActiveProvider, args: ['elevenlabs'] },
      { channel: IPC_CHANNEL.dictationDictionaryList, args: ['p1'] },
      {
        channel: IPC_CHANNEL.dictationDictionaryAdd,
        args: [{ term: 'Vitest', scope: 'global' }],
      },
      {
        channel: IPC_CHANNEL.dictationDictionaryUpdate,
        args: ['d1', { term: 'Vitest 2' }],
      },
      { channel: IPC_CHANNEL.dictationDictionaryDelete, args: ['d1'] },
      { channel: IPC_CHANNEL.dictationDictionaryToggle, args: ['d1', false] },
      { channel: IPC_CHANNEL.dictationPostProcessingGetSettings, args: [] },
      {
        channel: IPC_CHANNEL.dictationPostProcessingSetSettings,
        args: [{ mode: 'disabled', level: 'light' }],
      },
    ])
  })
  it('forwards WSL registration data and project shell context unchanged', async () => {
    const ipc = createIpcMock()
    const api = createAppApi(ipc)
    await api.projects.wslDistributions()
    await api.projects.wslDirectories('Ubuntu-24.04', '/home/user/My $ Project/')
    await api.projects.addWsl('Ubuntu-24.04', '/home/user/My Project')
    await api.terminals.shellList('p1')
    await api.terminals.shellDetect('p1')
    await api.terminals.shellAddCustom('/bin/fish', 'p1')
    expect(ipc.invocations).toEqual([
      { channel: IPC_CHANNEL.projectsWslDistributions, args: [] },
      {
        channel: IPC_CHANNEL.projectsWslDirectories,
        args: ['Ubuntu-24.04', '/home/user/My $ Project/'],
      },
      { channel: IPC_CHANNEL.projectsAddWsl, args: ['Ubuntu-24.04', '/home/user/My Project'] },
      { channel: IPC_CHANNEL.terminalsShellList, args: ['p1'] },
      { channel: IPC_CHANNEL.terminalsShellDetect, args: ['p1'] },
      { channel: IPC_CHANNEL.terminalsShellAddCustom, args: ['/bin/fish', 'p1'] },
    ])
  })
  it('forwards the SSH registration object unchanged', async () => {
    const ipc = createIpcMock()
    const api = createAppApi(ipc)
    const input = { host: 'Minipc', user: null, port: null, path: '/srv/My Project' }
    await api.projects.addSsh(input)
    expect(ipc.invocations).toEqual([{ channel: IPC_CHANNEL.projectsAddSsh, args: [input] }])
  })
  it('routes action CRUD, execution, and state queries through typed channels', async () => {
    const ipc = createIpcMock()
    const api = createAppApi(ipc)
    const input = {
      scope: 'project' as const,
      projectId: 'p1',
      title: 'Build',
      icon: null,
      group: null,
      command: 'pnpm build',
      cwd: null,
      runMode: 'background' as const,
      confirm: true,
      sortOrder: 0,
    }
    await api.actions.list()
    await api.actions.create(input)
    await api.actions.update('a1', input)
    await api.actions.delete('a1')
    await api.actions.execute('a1', 'p1', true)
    await api.actions.status('a1')
    await api.actions.trust('file:p1:dev', 'abc')
    await api.actions.create(input, 2)
    await api.actions.update('file:p1:dev', input, 2)
    await api.actions.delete('file:p1:dev', 2)
    await api.actions.moveToFile('p1')
    await api.actions.createFile('p1')
    expect(ipc.invocations).toEqual([
      { channel: IPC_CHANNEL.actionsList, args: [] },
      { channel: IPC_CHANNEL.actionsCreate, args: [input] },
      { channel: IPC_CHANNEL.actionsUpdate, args: ['a1', input] },
      { channel: IPC_CHANNEL.actionsDelete, args: ['a1'] },
      { channel: IPC_CHANNEL.actionsExecute, args: ['a1', 'p1', true] },
      { channel: IPC_CHANNEL.actionsStatus, args: ['a1'] },
      { channel: IPC_CHANNEL.actionsTrust, args: ['file:p1:dev', 'abc'] },
      { channel: IPC_CHANNEL.actionsCreate, args: [input, 2] },
      { channel: IPC_CHANNEL.actionsUpdate, args: ['file:p1:dev', input, 2] },
      { channel: IPC_CHANNEL.actionsDelete, args: ['file:p1:dev', 2] },
      { channel: IPC_CHANNEL.actionsMoveToFile, args: ['p1'] },
      { channel: IPC_CHANNEL.actionsCreateFile, args: ['p1'] },
    ])
  })
  beforeEach(() => {
    vi.unstubAllGlobals()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('routes project and chat calls to explicit channels', async () => {
    const ipc = createIpcMock()
    const api = createAppApi(ipc)
    await api.projects.list()
    await api.projects.add()
    await api.projects.remove('p1')
    await api.chats.list('p1')
    await api.chats.create('p1')
    await api.chats.createWithAgent('p1', 'prof-1')
    await api.chats.remove('t1')
    await api.chats.contextUsage()
    await api.chats.rename('t1', 'Login bug')
    await api.chats.rename('t1', null)
    await api.chats.setHidden('t1', true)
    expect(ipc.invocations.map((i) => i.channel)).toEqual([
      IPC_CHANNEL.projectsList,
      IPC_CHANNEL.projectsAdd,
      IPC_CHANNEL.projectsRemove,
      IPC_CHANNEL.chatsList,
      IPC_CHANNEL.chatsCreate,
      IPC_CHANNEL.chatsCreateWithAgent,
      IPC_CHANNEL.chatsRemove,
      IPC_CHANNEL.chatsContextUsage,
      IPC_CHANNEL.chatsRename,
      IPC_CHANNEL.chatsRename,
      IPC_CHANNEL.chatsSetHidden,
    ])
    expect(ipc.invocations[8].args).toEqual(['t1', 'Login bug'])
    expect(ipc.invocations[9].args).toEqual(['t1', null])
    expect(ipc.invocations[10].args).toEqual(['t1', true])
    // The create payload is the project id only — no name travels over IPC.
    expect(ipc.invocations[4].args).toEqual(['p1'])
    // The agent launch carries the project and the profile choice only.
    expect(ipc.invocations[5].args).toEqual(['p1', 'prof-1'])
  })

  it('routes state, terminal and git calls to explicit channels', async () => {
    const ipc = createIpcMock()
    const api = createAppApi(ipc)
    await api.state.get('k')
    await api.state.set('k', 'v')
    await api.terminals.create('t1', 'D:/code/demo')
    await api.terminals.write('t1', 'ls')
    await api.terminals.resize('t1', 80, 24)
    await api.terminals.shellName('p1')
    await api.terminals.commandState('bottom:p1:tab')
    await api.terminals.shellList()
    await api.terminals.shellDetect()
    await api.terminals.shellAddCustom('D:/tools/nu.exe')
    await api.terminals.terminate('bottom:p1:tab-a')
    const png = new ArrayBuffer(8)
    await api.terminals.pasteImage('t1', png)
    await api.git.getStatus('proj-1')
    await api.git.fileStatuses('proj-1')
    await api.git.branches('proj-1')
    await api.git.fileChanges('proj-1', 'src/app.ts')
    expect(ipc.invocations.map((i) => i.channel)).toEqual([
      IPC_CHANNEL.stateGet,
      IPC_CHANNEL.stateSet,
      IPC_CHANNEL.terminalsCreate,
      IPC_CHANNEL.terminalsWrite,
      IPC_CHANNEL.terminalsResize,
      IPC_CHANNEL.terminalsShellName,
      IPC_CHANNEL.terminalsCommandState,
      IPC_CHANNEL.terminalsShellList,
      IPC_CHANNEL.terminalsShellDetect,
      IPC_CHANNEL.terminalsShellAddCustom,
      IPC_CHANNEL.terminalsTerminate,
      IPC_CHANNEL.terminalsPasteImage,
      IPC_CHANNEL.gitStatus,
      IPC_CHANNEL.gitFileStatuses,
      IPC_CHANNEL.gitBranches,
      'git:fileChanges',
    ])
    expect(ipc.invocations[5]?.args).toEqual(['p1'])
    expect(ipc.invocations[6]?.args).toEqual(['bottom:p1:tab'])
    expect(ipc.invocations[9]?.args).toEqual(['D:/tools/nu.exe'])
    expect(ipc.invocations[10]?.args).toEqual(['bottom:p1:tab-a'])
    expect(ipc.invocations[11]?.args).toEqual(['t1', png])
    expect(ipc.invocations[12]?.args).toEqual(['proj-1'])
    expect(ipc.invocations[13]?.args).toEqual(['proj-1'])
    expect(ipc.invocations[14]?.args).toEqual(['proj-1'])
    expect(ipc.invocations[15]?.args).toEqual(['proj-1', 'src/app.ts'])
  })

  it('delivers terminal data events only for the matching chat', () => {
    const ipc = createIpcMock()
    const api = createAppApi(ipc)
    const seen: string[] = []
    api.terminals.onData('t1', (data) => seen.push(data))

    const dataListeners = ipc.listeners.get(IPC_CHANNEL.terminalsData)
    expect(dataListeners).toBeDefined()
    if (!dataListeners) {
      return
    }
    const listener = [...dataListeners][0]
    listener({}, 't1', 'hello')
    listener({}, 'other', 'nope')
    listener({}, 't1', 42)
    expect(seen).toEqual(['hello'])
  })

  it('unsubscribes terminal listeners', () => {
    const ipc = createIpcMock()
    const api = createAppApi(ipc)
    const seen: number[] = []
    function emit(channel: string, ...args: unknown[]): void {
      for (const listener of ipc.listeners.get(channel) ?? []) {
        listener({}, ...args)
      }
    }
    const unsubscribe = api.terminals.onExit('t1', (code) => seen.push(code))
    emit(IPC_CHANNEL.terminalsExit, 't1', 0)
    emit(IPC_CHANNEL.terminalsExit, 'other', 7)
    expect(seen).toEqual([0])
    unsubscribe()
    emit(IPC_CHANNEL.terminalsExit, 't1', 3)
    expect(seen).toEqual([0])
    const exitListeners = ipc.listeners.get(IPC_CHANNEL.terminalsExit)
    expect(exitListeners?.size ?? 0).toBe(0)
  })

  it('routes directory picker through typed channel', async () => {
    const ipc = createIpcMock()
    const api = createAppApi(ipc)
    await api.dialogs.pickDirectory('D:/code')
    await api.dialogs.pickDirectory(null)
    expect(ipc.invocations).toEqual([
      { channel: IPC_CHANNEL.dialogsPickDirectory, args: ['D:/code'] },
      { channel: IPC_CHANNEL.dialogsPickDirectory, args: [null] },
    ])
  })

  it('routes agent profile calls through typed channels', async () => {
    const ipc = createIpcMock()
    const api = createAppApi(ipc)
    const input = {
      id: null,
      name: 'Claude',
      command: 'claude "{prompt}"',
      interactiveArgs: ['--model', 'my model', ''],
    }
    await api.agentProfiles.get('p1')
    await api.agentProfiles.libraryGet()
    await api.agentProfiles.templatesGet()
    await api.agentProfiles.put(input)
    await api.agentProfiles.delete('id-1')
    await api.agentProfiles.assertRemovable('id-1', 'headless')
    await api.agentProfiles.selectionGet('p1')
    const selection = { selectedIds: ['id-1'], defaultId: null }
    await api.agentProfiles.selectionSet('p1', selection)
    await api.agentProfiles.testHeadless('id-1', 'r1')
    expect(ipc.invocations).toEqual([
      { channel: IPC_CHANNEL.agentProfilesGet, args: ['p1'] },
      { channel: IPC_CHANNEL.agentProfilesLibraryGet, args: [] },
      { channel: IPC_CHANNEL.agentProfilesTemplatesGet, args: [] },
      { channel: IPC_CHANNEL.agentProfilesPut, args: [input] },
      { channel: IPC_CHANNEL.agentProfilesDelete, args: ['id-1'] },
      { channel: IPC_CHANNEL.agentProfilesAssertRemovable, args: ['id-1', 'headless'] },
      { channel: IPC_CHANNEL.agentProfilesSelectionGet, args: ['p1'] },
      { channel: IPC_CHANNEL.agentProfilesSelectionSet, args: ['p1', selection] },
      { channel: IPC_CHANNEL.agentProfilesTestHeadless, args: ['id-1', 'r1'] },
    ])
  })

  it('passes AI selection, consumer runs and cancels through to their channels', async () => {
    const ipc = createIpcMock()
    const api = createAppApi(ipc)
    const selection = { defaultProfileId: 'h', consumers: { dictation: 'h' } }
    await api.ai.selectionGet()
    await api.ai.selectionSet(selection)
    await api.ai.projectSelectionGet('p1')
    await api.ai.projectSelectionSet('p1', selection)
    await api.ai.consumersList(null)
    await api.ai.run('dictation', 'p1', 'prompt', 'r1')
    await api.ai.cancel('r1')
    expect(ipc.invocations).toEqual([
      { channel: IPC_CHANNEL.aiSelectionGet, args: [] },
      { channel: IPC_CHANNEL.aiSelectionSet, args: [selection] },
      { channel: IPC_CHANNEL.aiProjectSelectionGet, args: ['p1'] },
      { channel: IPC_CHANNEL.aiProjectSelectionSet, args: ['p1', selection] },
      { channel: IPC_CHANNEL.aiConsumersList, args: [null] },
      { channel: IPC_CHANNEL.aiRun, args: ['dictation', 'p1', 'prompt', 'r1'] },
      { channel: IPC_CHANNEL.aiCancel, args: ['r1'] },
    ])
  })

  it('routes kanban getItem, getComments, and launchTask through typed channels', async () => {
    const ipc = createIpcMock()
    const api = createAppApi(ipc)
    const launchInput = {
      projectId: 'p1',
      itemId: 'native-1',
      ref: 'DEMO-1',
      profileId: 'prof-1',
      attemptId: 'attempt-1',
      mode: 'start' as const,
    }
    await api.kanban.getItem('p1', 'DEMO-1')
    await api.kanban.getComments('p1', 'DEMO-1')
    await api.kanban.launchTask(launchInput)
    expect(ipc.invocations).toEqual([
      { channel: IPC_CHANNEL.kanbanGetItem, args: ['p1', 'DEMO-1'] },
      { channel: IPC_CHANNEL.kanbanGetComments, args: ['p1', 'DEMO-1'] },
      { channel: IPC_CHANNEL.kanbanLaunchTask, args: [launchInput] },
    ])
  })

  it('routes kanban writes with the local-file revision only when one is given, and bindLocalFile', async () => {
    const ipc = createIpcMock()
    const api = createAppApi(ipc)
    await api.kanban.createItem('p1', { title: 'Plane' })
    await api.kanban.createItem('p1', { title: 'Local' }, 2)
    await api.kanban.updateItem('p1', 'DEMO-1', { stateRef: 'done' })
    await api.kanban.updateItem('p1', 'T-1', { stateRef: 'Done' }, 3)
    await api.kanban.bindLocalFile('p1')
    expect(ipc.invocations).toEqual([
      { channel: IPC_CHANNEL.kanbanCreateItem, args: ['p1', { title: 'Plane' }] },
      { channel: IPC_CHANNEL.kanbanCreateItem, args: ['p1', { title: 'Local' }, 2] },
      { channel: IPC_CHANNEL.kanbanUpdateItem, args: ['p1', 'DEMO-1', { stateRef: 'done' }] },
      { channel: IPC_CHANNEL.kanbanUpdateItem, args: ['p1', 'T-1', { stateRef: 'Done' }, 3] },
      { channel: IPC_CHANNEL.kanbanBindLocalFile, args: ['p1'] },
    ])
  })

  it('routes Teach agents with the project id only', async () => {
    const ipc = createIpcMock()
    const api = createAppApi(ipc)
    await api.kanban.skillPreview('p1')
    await api.kanban.writeSkill(
      'p1',
      'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
    )
    expect(ipc.invocations).toEqual([
      { channel: IPC_CHANNEL.kanbanSkillPreview, args: ['p1'] },
      {
        channel: IPC_CHANNEL.kanbanWriteSkill,
        args: ['p1', 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'],
      },
    ])
  })

  it('routes the files open, reveal and trash operations through their typed channels', async () => {
    const ipc = createIpcMock()
    const api = createAppApi(ipc)
    await api.files.showInFolder('p1', 'src/app.ts')
    await api.files.trash('p1', 'src')
    await api.files.openInWindow('p1', 'docs/spec.md')
    await api.files.openInWindow('p1', 'docs/spec.md', { line: 4 })
    await api.files.classifyTerminalLine('p1', 'D:/repo/a.md')
    await api.files.classifyTerminalLine('p1', 'file:///D:/repo/a.md', 'a:4')
    await api.files.openHostPath('p1', 'D:/outside.txt')
    await api.files.openRoot('p1')
    await api.files.openHtml('p1', 'docs/index.html')
    expect(ipc.invocations).toEqual([
      { channel: IPC_CHANNEL.filesShowInFolder, args: ['p1', 'src/app.ts'] },
      { channel: IPC_CHANNEL.filesTrash, args: ['p1', 'src'] },
      { channel: IPC_CHANNEL.filesOpenInWindow, args: ['p1', 'docs/spec.md'] },
      { channel: IPC_CHANNEL.filesOpenInWindow, args: ['p1', 'docs/spec.md', { line: 4 }] },
      { channel: IPC_CHANNEL.filesClassifyTerminalLine, args: ['p1', 'D:/repo/a.md'] },
      {
        channel: IPC_CHANNEL.filesClassifyTerminalLine,
        args: ['p1', 'file:///D:/repo/a.md', 'a:4'],
      },
      { channel: IPC_CHANNEL.filesOpenHostPath, args: ['p1', 'D:/outside.txt'] },
      { channel: IPC_CHANNEL.filesOpenRoot, args: ['p1'] },
      { channel: IPC_CHANNEL.filesOpenHtml, args: ['p1', 'docs/index.html'] },
    ])
  })
})
