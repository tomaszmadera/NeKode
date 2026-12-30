import { emptyGitWorktree, IPC_CHANNEL } from '@shared/ipc-contract'
import { AppError } from '@shared/ipc-error'
import { PASTE_IMAGE_MAX_BYTES } from '@shared/terminal-image-paste'
import { describe, expect, it, vi } from 'vitest'
import { hostPath } from '../test-support/host-path'
import { buildValidatedChannels, ValidationError } from './ipc-validation'

describe('terminal file IPC payloads', () => {
  const channels = new Map(
    buildValidatedChannels(fakeServices()).map((entry) => [entry.channel, entry]),
  )

  it('accepts a source position only when line and column are positive integers', () => {
    const parse = channels.get(IPC_CHANNEL.filesOpenInWindow)?.parse
    expect(parse?.(['p', 'a', { line: 2 }])).toEqual(['p', 'a', { line: 2, column: 1 }])
    for (const position of [
      null,
      [],
      {},
      { line: 0 },
      { line: 1.5 },
      { line: 1, column: 0 },
      { line: 1, column: '2' },
      { line: 1, extra: true },
    ]) {
      expect(() => parse?.(['p', 'a', position])).toThrow(ValidationError)
    }
    expect(() => parse?.(['p', 'a', { line: 2 }, {}])).toThrow(ValidationError)
  })

  it('rejects malformed classifier arguments and unsafe absolute paths', () => {
    const classify = channels.get(IPC_CHANNEL.filesClassifyTerminalLine)?.parse
    for (const args of [
      ['p'],
      [7, 'text'],
      ['p', 7],
      ['p', 'text', 7],
      ['p', 'text', 'label', 'extra'],
    ]) {
      expect(() => classify?.(args)).toThrow(ValidationError)
    }
    const open = channels.get(IPC_CHANNEL.filesOpenHostPath)?.parse
    for (const args of [
      ['p'],
      [7, '/a'],
      ['p', '/a', 'extra'],
      ['p', 'relative'],
      ['p', '/a/../b'],
      ['p', '/a\u0000b'],
    ]) {
      expect(() => open?.(args)).toThrow(ValidationError)
    }
  })
})

import { notificationsTestStub } from './notifications-test-stub'
import { pluginsTestStub } from './plugins-test-stub'
import { resumeSourcesTestStub } from './resume-sources-test-stub'
import type { AppServices } from './service-registry'
import { usageTestStub } from './usage-test-stub'

function fakeServices(): AppServices {
  return {
    plugins: pluginsTestStub(),
    notifications: notificationsTestStub(),
    usage: usageTestStub(),
    resumeSources: resumeSourcesTestStub(),
    appUpdate: {
      latest: async () => ({ canInstall: false, version: null, error: null }),
      download: async () => undefined,
      launch: async () => undefined,
    },
    dictation: {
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
    },
    actions: {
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
    },
    projects: {
      wslDirectories: vi.fn(() => []),
      wslDistributions: vi.fn(() => []),
      addWsl: vi.fn(),
      addSsh: vi.fn(),
      list: () => [],
      add: () => ({ id: 'p1', name: 'demo', path: 'D:/code/demo', runtimeLabel: null }),
      remove: () => {},
    },
    chats: {
      list: () => [],
      create: () => ({ id: 't1', projectId: 'p1', name: 'n' }),
      createWithAgent: vi.fn(() => ({ id: 't1', projectId: 'p1', name: 'n' })),
      remove: vi.fn(),
      rename: (chatId: string) => ({ id: chatId, projectId: 'p1', name: 'n' }),
      setHidden: (chatId: string) => ({ id: chatId, projectId: 'p1', name: 'n' }),
      contextUsage: () => ({}),
    },
    state: { get: vi.fn(() => null), set: vi.fn(), delete: vi.fn() },
    terminals: {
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
      onData: () => () => undefined,
      onExit: () => () => undefined,
    },
    git: {
      getStatus: vi.fn(() =>
        Promise.resolve({ branch: null, dirty: false, worktree: emptyGitWorktree() }),
      ),
      fileStatuses: vi.fn(() => Promise.resolve({ 'src/app.ts': 'modified' as const })),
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
      listBoard: vi.fn(() => Promise.resolve({ states: [], items: [] })),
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
    agentProfiles: {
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
    },
    ai: {
      selectionGet: vi.fn(() => ({ version: 1 as const, defaultProfileId: null, consumers: {} })),
      selectionSet: vi.fn(() => ({ version: 1 as const, defaultProfileId: null, consumers: {} })),
      projectSelectionGet: vi.fn(() => ({
        version: 1 as const,
        defaultProfileId: null,
        consumers: {},
      })),
      projectSelectionSet: vi.fn(() => ({
        version: 1 as const,
        defaultProfileId: null,
        consumers: {},
      })),
      consumersList: vi.fn(() => []),
      run: vi.fn(async () => ({ text: 'answer' })),
      cancel: vi.fn(),
      cleanupProject: vi.fn(),
    },
    dialogs: {
      pickDirectory: vi.fn(() => Promise.resolve(null)),
    },
  }
}

function channelMap() {
  const map = new Map<string, ReturnType<typeof buildValidatedChannels>[number]>()
  for (const entry of buildValidatedChannels(fakeServices())) {
    map.set(entry.channel, entry)
  }
  return map
}

describe('ipc payload validation', () => {
  it('accepts chats:rename with a chat id and a string or null name only', () => {
    const rename = channelMap().get(IPC_CHANNEL.chatsRename)
    if (rename === undefined) throw new Error('Missing chats:rename')
    expect(rename.parse(['t1', 'Login bug'])).toEqual(['t1', 'Login bug'])
    expect(rename.parse(['t1', null])).toEqual(['t1', null])
    expect(rename.parse(['t1', ''])).toEqual(['t1', ''])
    for (const bad of [
      [],
      ['t1'],
      ['', 'x'],
      [1, 'x'],
      ['t1', 7],
      ['t1', undefined],
      ['t1', 'x', 'extra'],
    ])
      expect(() => rename.parse(bad)).toThrow()
  })

  it('accepts chats:setHidden with a chat id and a boolean only', () => {
    const setHidden = channelMap().get(IPC_CHANNEL.chatsSetHidden)
    if (setHidden === undefined) throw new Error('Missing chats:setHidden')
    expect(setHidden.parse(['t1', true])).toEqual(['t1', true])
    expect(setHidden.parse(['t1', false])).toEqual(['t1', false])
    for (const bad of [['t1'], ['', true], [1, true], ['t1', 'true'], ['t1', 1], ['t1', true, 1]])
      expect(() => setHidden.parse(bad)).toThrow()
  })

  it('strictly validates saved Resume templates, revisions, Test ids and protected storage', () => {
    const map = channelMap()
    const parse = (name: string, args: unknown[]) => {
      const entry = map.get(name)
      if (entry === undefined) throw new Error(`Missing channel ${name}`)
      return entry.parse(args)
    }
    const input = {
      id: null,
      revision: null,
      name: 'Notes',
      source: {
        kind: 'files',
        directory: '.',
        pattern: '*.txt',
        recursive: false,
        identity: 'stem',
      },
    }
    expect(parse(IPC_CHANNEL.resumeSourcesPut, [input])).toEqual([input])
    for (const patch of [
      { unknown: true },
      { id: 'existing' },
      { revision: 0 },
      // NEKODE-187: a source carries no prompt.
      { prompt: '{taskPath}' },
      { source: { ...input.source, extra: true } },
      { source: { ...input.source, pattern: 'dir/file' } },
      { source: { ...input.source, directory: '../' } },
      { source: { kind: 'command', protocol: 'agent-harness', executable: 'malicious', args: [] } },
      { source: { kind: 'command', protocol: 'generic', executable: 'tool\u0000', args: [] } },
      { source: { kind: 'command', protocol: 'generic', executable: 'tool', args: ['\u0000'] } },
    ])
      expect(() => parse(IPC_CHANNEL.resumeSourcesPut, [{ ...input, ...patch }])).toThrow()
    expect(() => parse(IPC_CHANNEL.resumeSourcesPut, [input, 'extra'])).toThrow()
    expect(parse(IPC_CHANNEL.resumeSourcesTest, ['saved', 'p1', 1, 'request'])).toEqual([
      'saved',
      'p1',
      1,
      'request',
    ])
    for (const bad of [
      [],
      ['saved', 'p1', 1, 'request', 'path'],
      ['saved', '../p1', 1, 'request'],
      ['saved', 'p1', 0, 'request'],
      ['saved', 'p1', 1, 'request\u0000'],
      [' saved ', 'p1', 1, 'request'],
    ])
      expect(() => parse(IPC_CHANNEL.resumeSourcesTest, bad)).toThrow()
    for (const name of [IPC_CHANNEL.resumeSourcesDelete, IPC_CHANNEL.resumeSourcesDuplicate]) {
      expect(parse(name, ['saved', 1])).toEqual(['saved', 1])
      for (const bad of [[], ['', 1], ['saved', -1], ['saved', 1.5], ['saved', 1, 'extra']])
        expect(() => parse(name, bad)).toThrow()
    }
    expect(parse(IPC_CHANNEL.resumeSourcesRestore, ['saved'])).toEqual(['saved'])
    for (const bad of [[], [''], [1], ['saved', 1], ['../saved']])
      expect(() => parse(IPC_CHANNEL.resumeSourcesRestore, bad)).toThrow()
    for (const bad of [[], [''], ['request', 'extra'], ['../request']])
      expect(() => parse(IPC_CHANNEL.resumeSourcesCancel, bad)).toThrow()
    expect(parse(IPC_CHANNEL.resumeSourcesBind, ['p1', 'template-1'])).toEqual(['p1', 'template-1'])
    expect(parse(IPC_CHANNEL.resumeSourcesBind, ['p1', null])).toEqual(['p1', null])
    for (const bad of [
      [],
      ['p1'],
      ['p1', 'template-1', 'extra'],
      ['../p1', 'template-1'],
      ['p1', '../t1'],
    ])
      expect(() => parse(IPC_CHANNEL.resumeSourcesBind, bad)).toThrow()
    expect(parse(IPC_CHANNEL.resumeSourcesBinding, ['p1'])).toEqual(['p1'])
    for (const bad of [[], [''], ['p1', 'extra'], ['../p1']])
      expect(() => parse(IPC_CHANNEL.resumeSourcesBinding, bad)).toThrow()
    expect(parse(IPC_CHANNEL.resumeSourcesUsage, ['template-1'])).toEqual(['template-1'])
    for (const bad of [[], [''], ['../template'], ['template-1', 'extra']])
      expect(() => parse(IPC_CHANNEL.resumeSourcesUsage, bad)).toThrow()
    expect(parse(IPC_CHANNEL.resumeSourcesDiscover, ['p1', 'req1'])).toEqual(['p1', 'req1'])
    expect(parse(IPC_CHANNEL.resumeSourcesAvailability, ['p1', 'req1'])).toEqual(['p1', 'req1'])
    for (const bad of [[], ['p1'], ['p1', 'req1', 'extra'], ['../p1', 'req1'], ['p1', '../req1']]) {
      expect(() => parse(IPC_CHANNEL.resumeSourcesDiscover, bad)).toThrow()
      expect(() => parse(IPC_CHANNEL.resumeSourcesAvailability, bad)).toThrow()
    }
    expect(parse(IPC_CHANNEL.resumeSourcesPrepare, ['p1', 'tok-1', 'req1'])).toEqual([
      'p1',
      'tok-1',
      'req1',
    ])
    for (const bad of [
      [],
      ['p1', 'tok-1'],
      ['p1', 'tok-1', 'req1', 'extra'],
      ['p1', 'tok\u0000', 'req1'],
    ])
      expect(() => parse(IPC_CHANNEL.resumeSourcesPrepare, bad)).toThrow()
    expect(parse(IPC_CHANNEL.resumeSourcesImportLegacy, [])).toEqual([])
    expect(() => parse(IPC_CHANNEL.resumeSourcesImportLegacy, ['extra'])).toThrow()
    expect(parse(IPC_CHANNEL.resumeSourcesSkillPreview, ['p1'])).toEqual(['p1'])
    for (const bad of [[], [''], ['p1', 'extra']])
      expect(() => parse(IPC_CHANNEL.resumeSourcesSkillPreview, bad)).toThrow()
    expect(parse(IPC_CHANNEL.resumeSourcesWriteSkill, ['p1', 'a'.repeat(64)])).toEqual([
      'p1',
      'a'.repeat(64),
    ])
    for (const bad of [
      [],
      ['p1'],
      ['', 'a'.repeat(64)],
      ['p1', 'A'.repeat(64)],
      ['p1', 'a'.repeat(63)],
      ['p1', 'a'.repeat(64), 'extra'],
    ])
      expect(() => parse(IPC_CHANNEL.resumeSourcesWriteSkill, bad)).toThrow()
    for (const key of ['resume.sources', 'project.resumeTemplate:p1']) {
      expect(() => parse(IPC_CHANNEL.stateGet, [key])).toThrow(/protected/)
      expect(() => parse(IPC_CHANNEL.stateSet, [key, '{}'])).toThrow(/protected/)
    }
  })
  it('validates usage shapes and protects the encrypted settings key', () => {
    const entries = buildValidatedChannels(fakeServices()),
      channel = (name: string) => {
        const entry = entries.find((e) => e.channel === name)
        if (!entry) throw new Error(`Missing usage test channel: ${name}`)
        return entry
      }
    const valid = {
      connections: [],
      pin: null,
      export: { enabled: false, path: null },
    }
    expect(channel(IPC_CHANNEL.usageSaveSettings).parse([valid])).toEqual([valid])
    for (const bad of [
      [],
      [null],
      [{ ...valid, connections: 'wrong' }],
      [{ ...valid, export: { enabled: 'yes', path: null } }],
      // The adapters directory override was removed (usage-quota spec rule 20).
      [{ ...valid, adaptersDirectory: null }],
      [valid, 'extra'],
    ])
      expect(() => channel(IPC_CHANNEL.usageSaveSettings).parse(bad)).toThrow()
    for (const bad of [[], ['true'], [true, false]])
      expect(() => channel(IPC_CHANNEL.usagePickFile).parse(bad)).toThrow()
    expect(channel(IPC_CHANNEL.usageSetEnabled).parse([false])).toEqual([false])
    for (const bad of [[], ['true'], [1], [null], [true, false]])
      expect(() => channel(IPC_CHANNEL.usageSetEnabled).parse(bad)).toThrow()
    // Spec A6 and U7: one account, optionally one subscription of it, and no other keys.
    const refresh = channel(IPC_CHANNEL.usageRefresh)
    expect(refresh.parse([{ connectionId: 'account' }])).toEqual([{ connectionId: 'account' }])
    expect(refresh.parse([{ connectionId: 'account', subscriptionId: 'opencode-go' }])).toEqual([
      { connectionId: 'account', subscriptionId: 'opencode-go' },
    ])
    for (const bad of [
      [],
      [null],
      ['account'],
      [{}],
      [{ connectionId: '' }],
      [{ connectionId: 'a'.repeat(257) }],
      [{ connectionId: 'account', subscriptionId: 'Not Valid' }],
      [{ connectionId: 'account', subscriptionId: 7 }],
      // U15: the removed agent field is an unknown key.
      [{ connectionId: 'account', providerId: 'claude' }],
      [{ connectionId: 'account', subscriptions: ['claude'] }],
      [{ connectionId: 'account' }, 'extra'],
    ])
      expect(() => refresh.parse(bad)).toThrow()
    for (const name of [
      IPC_CHANNEL.usageRead,
      IPC_CHANNEL.usageGetSettings,
      IPC_CHANNEL.usageListAdapters,
      IPC_CHANNEL.usageGetEnabled,
      IPC_CHANNEL.appUpdateLatest,
      IPC_CHANNEL.appUpdateDownload,
      IPC_CHANNEL.appUpdateLaunch,
      IPC_CHANNEL.windowCopyScreenshot,
      IPC_CHANNEL.chatsContextUsage,
    ])
      expect(() => channel(name).parse(['extra'])).toThrow()
    expect(() => channel(IPC_CHANNEL.stateSet).parse(['usage.enabled', 'true'])).toThrow(
      'protected',
    )
    expect(() => channel(IPC_CHANNEL.stateGet).parse(['usage.settings'])).toThrow('protected')
    expect(() => channel(IPC_CHANNEL.stateSet).parse(['usage.settings', '{}'])).toThrow('protected')
  })
  it('accepts only argument-free desktop activation and strict boolean desktop settings', () => {
    const services = fakeServices()
    const channels = buildValidatedChannels(services)
    const activate = channels.find(
      (entry) => entry.channel === IPC_CHANNEL.dictationDesktopActivate,
    )
    const configure = channels.find(
      (entry) => entry.channel === IPC_CHANNEL.dictationDesktopConfigure,
    )
    if (!activate || !configure) throw new Error('Missing desktop channels')
    expect(activate.parse([])).toEqual([])
    for (const payload of [['Ctrl'], ['123'], [{ script: 'bad' }], [null]])
      expect(() => activate.parse(payload)).toThrow(ValidationError)
    for (const payload of [
      [],
      [null],
      [[]],
      [{ enabled: true, confirmed: 'true' }],
      [{ enabled: 'true', confirmed: false }],
      [{ enabled: true, confirmed: true, key: 'any' }],
      [{ enabled: false, confirmed: true }],
      [{ enabled: true, confirmed: false }, 'extra'],
    ])
      expect(() => configure.parse(payload)).toThrow(ValidationError)
    expect(services.dictation.desktopConfigure).not.toHaveBeenCalled()
    configure.invoke(configure.parse([{ enabled: true, confirmed: false }]))
    expect(services.dictation.desktopConfigure).toHaveBeenCalledExactlyOnceWith({
      enabled: true,
      confirmed: false,
    })
  })
  it('validates terminals:pasteImage terminal id and PNG size before invoking the service', () => {
    const services = fakeServices()
    const channels = new Map(
      buildValidatedChannels(services).map((entry) => [entry.channel, entry]),
    )
    const paste = channels.get(IPC_CHANNEL.terminalsPasteImage)
    if (!paste) throw new Error('Missing pasteImage channel')
    for (const payload of [
      [],
      ['t1'],
      [1, new ArrayBuffer(8)],
      ['t1', null],
      ['t1', 'C:\\image.png'],
      ['t1', new Uint8Array(8)],
      ['t1', new ArrayBuffer(0)],
      ['t1', new ArrayBuffer(PASTE_IMAGE_MAX_BYTES + 1)],
      ['t1', new ArrayBuffer(8), 'extra'],
    ])
      expect(() => paste.parse(payload)).toThrow(ValidationError)
    expect(services.terminals.pasteImage).not.toHaveBeenCalled()
    const png = new ArrayBuffer(PASTE_IMAGE_MAX_BYTES)
    paste.invoke(paste.parse(['t1', png]))
    expect(services.terminals.pasteImage).toHaveBeenCalledExactlyOnceWith('t1', png)
  })
  it('validates session start, binary WAV, cancel and exact arity before invoking services', () => {
    const services = fakeServices()
    const channels = new Map(
      buildValidatedChannels(services).map((entry) => [entry.channel, entry]),
    )
    const start = channels.get(IPC_CHANNEL.dictationStart)
    if (!start) throw new Error('Missing start channel')
    for (const payload of [
      [],
      ['chat'],
      ['chat', null, 1],
      [null, null],
      ['', null],
      ['chat', 1],
      [{ kind: 'unknown' }, null],
      [{ kind: 'quick-notes', extra: true }, null],
      [{ kind: 'kanban-task', extra: true }, null],
      [{ kind: 'kanban-task', chatId: 'chat' }, null],
      [{ kind: 'kanban-task-ai', extra: true }, null],
      [{ kind: 'chat', chatId: '' }, null],
    ])
      expect(() => start.parse(payload)).toThrow(ValidationError)
    start.invoke(start.parse(['chat', null]))
    expect(services.dictation.start).toHaveBeenCalledExactlyOnceWith('chat', null)
    start.invoke(start.parse([{ kind: 'quick-notes' }, null]))
    expect(services.dictation.start).toHaveBeenLastCalledWith({ kind: 'quick-notes' }, null)
    start.invoke(start.parse([{ kind: 'kanban-task' }, null]))
    expect(services.dictation.start).toHaveBeenLastCalledWith({ kind: 'kanban-task' }, null)
    start.invoke(start.parse([{ kind: 'kanban-task-ai' }, null]))
    expect(services.dictation.start).toHaveBeenLastCalledWith({ kind: 'kanban-task-ai' }, null)
    const audio = channels.get(IPC_CHANNEL.dictationAudio)
    if (!audio) throw new Error('Missing audio channel')
    for (const payload of [
      [],
      ['session'],
      ['session', null],
      ['session', 'C:\\audio.wav'],
      ['session', new Uint8Array(44)],
      ['session', new ArrayBuffer(44)],
      [1, new ArrayBuffer(44)],
    ])
      expect(() => audio.parse(payload)).toThrow(ValidationError)
    expect(services.dictation.audio).not.toHaveBeenCalled()
    const wav = new Uint8Array([
      82, 73, 70, 70, 36, 0, 0, 0, 87, 65, 86, 69, 102, 109, 116, 32, 16, 0, 0, 0, 1, 0, 1, 0, 128,
      62, 0, 0, 0, 125, 0, 0, 2, 0, 16, 0, 100, 97, 116, 97, 0, 0, 0, 0,
    ]).buffer
    audio.invoke(audio.parse(['session', wav]))
    expect(services.dictation.audio).toHaveBeenCalledExactlyOnceWith('session', wav)
    const malformed = wav.slice(0)
    new DataView(malformed).setUint32(24, 44100, true)
    expect(() => audio.parse(['session', malformed])).toThrow(ValidationError)
    const cancel = channels.get(IPC_CHANNEL.dictationCancel)
    if (!cancel) throw new Error('Missing cancel channel')
    expect(() => cancel.parse([])).toThrow(ValidationError)
    expect(() => cancel.parse([1])).toThrow(ValidationError)
    expect(() => cancel.parse(['session', 'extra'])).toThrow(ValidationError)
    cancel.invoke(cancel.parse(['session']))
    expect(services.dictation.cancel).toHaveBeenCalledExactlyOnceWith('session')
  })
  it.each([
    IPC_CHANNEL.dictationStatus,
    IPC_CHANNEL.dictationTestConnection,
    IPC_CHANNEL.dictationRefreshModels,
    IPC_CHANNEL.dictationGetSettings,
  ])('rejects all arguments to %s before service routing', (name) => {
    const services = fakeServices()
    const channel = buildValidatedChannels(services).find((entry) => entry.channel === name)
    if (!channel) throw new Error('Missing dictation channel')
    expect(() => channel.parse(['renderer-url-or-token'])).toThrow(ValidationError)
    channel.invoke(channel.parse([]))
    const method = name.slice('dictation:'.length) as
      | 'status'
      | 'testConnection'
      | 'refreshModels'
      | 'getSettings'
    expect(services.dictation[method]).toHaveBeenCalledExactlyOnceWith()
  })
  it('strictly validates dictation provider, dictionary and post-processing channels', () => {
    const services = fakeServices()
    const channels = new Map(
      buildValidatedChannels(services).map((entry) => [entry.channel, entry]),
    )

    // dictationDictionaryList (0 or 1 arg)
    const dictList = channels.get(IPC_CHANNEL.dictationDictionaryList)
    if (!dictList) throw new Error('Missing dictationDictionaryList')
    expect(() => dictList.parse([123])).toThrow(ValidationError)
    expect(() => dictList.parse(['p1', 'extra'])).toThrow(ValidationError)
    dictList.invoke(dictList.parse([]))
    expect(services.dictation.dictionaryList).toHaveBeenCalledExactlyOnceWith()
    dictList.invoke(dictList.parse(['proj-1']))
    expect(services.dictation.dictionaryList).toHaveBeenCalledWith('proj-1')

    // dictationProvidersList
    const provList = channels.get(IPC_CHANNEL.dictationProvidersList)
    if (!provList) throw new Error('Missing dictationProvidersList')
    expect(() => provList.parse(['extra'])).toThrow(ValidationError)
    provList.invoke(provList.parse([]))
    expect(services.dictation.providersList).toHaveBeenCalledOnce()

    // dictationProvidersTestConnection
    const testConn = channels.get(IPC_CHANNEL.dictationProvidersTestConnection)
    if (!testConn) throw new Error('Missing dictationProvidersTestConnection')
    expect(() => testConn.parse([])).toThrow(ValidationError)
    expect(() => testConn.parse([''])).toThrow(ValidationError)
    expect(() => testConn.parse(['elevenlabs', 'invalid'])).toThrow(ValidationError)
    expect(() => testConn.parse(['elevenlabs', {}, 'extra'])).toThrow(ValidationError)
    testConn.invoke(testConn.parse(['elevenlabs']))
    expect(services.dictation.providersTestConnection).toHaveBeenCalledWith('elevenlabs', undefined)
    testConn.invoke(testConn.parse(['elevenlabs', { apiKey: 'k' }]))
    expect(services.dictation.providersTestConnection).toHaveBeenCalledWith('elevenlabs', {
      apiKey: 'k',
    })

    // dictationProvidersDiscoverModels
    const discModels = channels.get(IPC_CHANNEL.dictationProvidersDiscoverModels)
    if (!discModels) throw new Error('Missing dictationProvidersDiscoverModels')
    expect(() => discModels.parse([])).toThrow(ValidationError)
    expect(() => discModels.parse([''])).toThrow(ValidationError)
    expect(() => discModels.parse(['openrouter', 'invalid'])).toThrow(ValidationError)
    discModels.invoke(discModels.parse(['openrouter']))
    expect(services.dictation.providersDiscoverModels).toHaveBeenCalledWith('openrouter', undefined)

    // dictationProvidersGetConfig
    const getConfig = channels.get(IPC_CHANNEL.dictationProvidersGetConfig)
    if (!getConfig) throw new Error('Missing dictationProvidersGetConfig')
    expect(() => getConfig.parse([])).toThrow(ValidationError)
    expect(() => getConfig.parse([''])).toThrow(ValidationError)
    expect(() => getConfig.parse(['p', 'extra'])).toThrow(ValidationError)
    getConfig.invoke(getConfig.parse(['openrouter']))
    expect(services.dictation.providersGetConfig).toHaveBeenCalledWith('openrouter')

    // dictationProvidersSetConfig
    const setConfig = channels.get(IPC_CHANNEL.dictationProvidersSetConfig)
    if (!setConfig) throw new Error('Missing dictationProvidersSetConfig')
    expect(() => setConfig.parse([])).toThrow(ValidationError)
    expect(() => setConfig.parse(['openrouter'])).toThrow(ValidationError)
    expect(() => setConfig.parse(['', {}])).toThrow(ValidationError)
    expect(() => setConfig.parse(['openrouter', 'bad'])).toThrow(ValidationError)
    setConfig.invoke(setConfig.parse(['openrouter', { model: 'm' }]))
    expect(services.dictation.providersSetConfig).toHaveBeenCalledWith('openrouter', { model: 'm' })

    // dictationGetActiveProvider
    const getActive = channels.get(IPC_CHANNEL.dictationGetActiveProvider)
    if (!getActive) throw new Error('Missing dictationGetActiveProvider')
    expect(() => getActive.parse(['extra'])).toThrow(ValidationError)
    getActive.invoke(getActive.parse([]))
    expect(services.dictation.getActiveProvider).toHaveBeenCalledOnce()

    // dictationSetActiveProvider
    const setActive = channels.get(IPC_CHANNEL.dictationSetActiveProvider)
    if (!setActive) throw new Error('Missing dictationSetActiveProvider')
    expect(() => setActive.parse([])).toThrow(ValidationError)
    expect(() => setActive.parse([''])).toThrow(ValidationError)
    expect(() => setActive.parse(['elevenlabs', 'extra'])).toThrow(ValidationError)
    setActive.invoke(setActive.parse(['elevenlabs']))
    expect(services.dictation.setActiveProvider).toHaveBeenCalledWith('elevenlabs')

    // dictationDictionaryAdd
    const dictAdd = channels.get(IPC_CHANNEL.dictationDictionaryAdd)
    if (!dictAdd) throw new Error('Missing dictationDictionaryAdd')
    expect(() => dictAdd.parse([])).toThrow(ValidationError)
    expect(() => dictAdd.parse([{ term: '' }])).toThrow(ValidationError)
    expect(() => dictAdd.parse([{ term: 'v', scope: 'invalid' }])).toThrow(ValidationError)
    expect(() => dictAdd.parse([{ term: 'v', scope: 'project' }])).toThrow(ValidationError)
    expect(() => dictAdd.parse([{ term: 'v', scope: 'global', projectId: 'p1' }])).toThrow(
      ValidationError,
    )
    expect(() => dictAdd.parse([{ term: 'v', scope: 'global', aliases: 'bad' }])).toThrow(
      ValidationError,
    )
    const validEntry = { term: 'Vitest', scope: 'global' as const }
    dictAdd.invoke(dictAdd.parse([validEntry]))
    expect(services.dictation.dictionaryAdd).toHaveBeenCalledWith(validEntry)

    // dictationDictionaryUpdate
    const dictUpdate = channels.get(IPC_CHANNEL.dictationDictionaryUpdate)
    if (!dictUpdate) throw new Error('Missing dictationDictionaryUpdate')
    expect(() => dictUpdate.parse([])).toThrow(ValidationError)
    expect(() => dictUpdate.parse(['id-1'])).toThrow(ValidationError)
    expect(() => dictUpdate.parse(['', {}])).toThrow(ValidationError)
    expect(() => dictUpdate.parse(['id-1', 'bad'])).toThrow(ValidationError)
    dictUpdate.invoke(dictUpdate.parse(['id-1', { term: 'new-term' }]))
    expect(services.dictation.dictionaryUpdate).toHaveBeenCalledWith('id-1', { term: 'new-term' })

    // dictationDictionaryDelete
    const dictDel = channels.get(IPC_CHANNEL.dictationDictionaryDelete)
    if (!dictDel) throw new Error('Missing dictationDictionaryDelete')
    expect(() => dictDel.parse([])).toThrow(ValidationError)
    expect(() => dictDel.parse([''])).toThrow(ValidationError)
    dictDel.invoke(dictDel.parse(['id-1']))
    expect(services.dictation.dictionaryDelete).toHaveBeenCalledWith('id-1')

    // dictationDictionaryToggle
    const dictToggle = channels.get(IPC_CHANNEL.dictationDictionaryToggle)
    if (!dictToggle) throw new Error('Missing dictationDictionaryToggle')
    expect(() => dictToggle.parse([])).toThrow(ValidationError)
    expect(() => dictToggle.parse(['id-1'])).toThrow(ValidationError)
    expect(() => dictToggle.parse(['id-1', 'not-bool'])).toThrow(ValidationError)
    dictToggle.invoke(dictToggle.parse(['id-1', true]))
    expect(services.dictation.dictionaryToggle).toHaveBeenCalledWith('id-1', true)

    // dictationPostProcessingGetSettings
    const ppGet = channels.get(IPC_CHANNEL.dictationPostProcessingGetSettings)
    if (!ppGet) throw new Error('Missing dictationPostProcessingGetSettings')
    expect(() => ppGet.parse(['extra'])).toThrow(ValidationError)
    ppGet.invoke(ppGet.parse([]))
    expect(services.dictation.postProcessingGetSettings).toHaveBeenCalledOnce()

    // dictationPostProcessingSetSettings
    const ppSet = channels.get(IPC_CHANNEL.dictationPostProcessingSetSettings)
    if (!ppSet) throw new Error('Missing dictationPostProcessingSetSettings')
    expect(() => ppSet.parse([])).toThrow(ValidationError)
    expect(() => ppSet.parse([{ mode: 'bad', level: 'light' }])).toThrow(ValidationError)
    expect(() => ppSet.parse([{ mode: 'disabled', level: 'bad' }])).toThrow(ValidationError)
    const validPp = { mode: 'external_llm', level: 'medium', model: 'gpt-4o', apiKey: 'sk-1' }
    ppSet.invoke(ppSet.parse([validPp]))
    expect(services.dictation.postProcessingSetSettings).toHaveBeenCalledWith(validPp)
  })
  it('strictly validates settings and exact arity before routing', () => {
    const services = fakeServices()
    const channel = buildValidatedChannels(services).find(
      (entry) => entry.channel === IPC_CHANNEL.dictationSetSettings,
    )
    if (!channel) throw new Error('Missing dictation settings channel')
    const settings = { enabled: true, language: 'pl', model: 'default', timeoutSeconds: 30 }
    for (const payload of [
      [],
      [settings, 'extra'],
      [null],
      [[]],
      [{ ...settings, enabled: 'true' }],
      [{ ...settings, language: 'http://cloud' }],
      [{ ...settings, model: { provider: '', model: 'm' } }],
      [{ ...settings, model: { provider: 'p', model: 'm', token: 'secret' } }],
      [{ ...settings, model: { provider: 'p', model: '\u0000' } }],
      [{ ...settings, timeoutSeconds: 4 }],
      [{ ...settings, timeoutSeconds: 301 }],
      [{ ...settings, timeoutSeconds: 5.5 }],
      [{ ...settings, timeoutSeconds: Infinity }],
      [{ ...settings, token: 'secret' }],
    ]) {
      expect(() => channel.parse(payload)).toThrow(ValidationError)
    }
    expect(services.dictation.setSettings).not.toHaveBeenCalled()
    channel.invoke(channel.parse([settings]))
    expect(services.dictation.setSettings).toHaveBeenCalledExactlyOnceWith(settings)
  })
  it('validates both directory query arguments and exact arity before the service', () => {
    const services = fakeServices()
    const channel = buildValidatedChannels(services).find(
      (entry) => entry.channel === 'projects:wslDirectories',
    )
    if (!channel) throw new Error('Missing directory suggestions channel')
    for (const payload of [[], ['Ubuntu'], ['Ubuntu', '/', 'extra'], [null, '/'], ['Ubuntu', 42]]) {
      expect(() => channel.parse(payload)).toThrow(ValidationError)
    }
    expect(services.projects.wslDirectories).not.toHaveBeenCalled()
    for (const query of ['', 'relative', '/', '/home/user/']) {
      const args = channel.parse(['Ubuntu', query])
      channel.invoke(args)
      expect(services.projects.wslDirectories).toHaveBeenLastCalledWith('Ubuntu', query)
    }
  })
  it('validates WSL registration and optional project shell context', () => {
    const channels = channelMap()
    expect(channels.get('projects:addWsl')?.parse(['Ubuntu', '/home/user/My Project'])).toEqual([
      'Ubuntu',
      '/home/user/My Project',
    ])
    for (const payload of [
      ['Ubuntu'],
      ['', '/home/user'],
      ['Ubuntu', '/'],
      ['Ubuntu', '/home/../user'],
      ['Ubuntu', '/home/user\0'],
    ]) {
      expect(() => channels.get('projects:addWsl')?.parse(payload)).toThrow(ValidationError)
    }
    expect(channels.get('terminals:shellDetect')?.parse(['p1'])).toEqual(['p1'])
    expect(channels.get('terminals:shellList')?.parse([null])).toEqual([null])
    expect(channels.get('terminals:shellAddCustom')?.parse(['/bin/fish', 'p1'])).toEqual([
      '/bin/fish',
      'p1',
    ])
    expect(() => channels.get('terminals:shellDetect')?.parse([{}])).toThrow(ValidationError)
    expect(() =>
      channels.get('terminals:shellAddCustom')?.parse(['/bin/fish', 'p1', 'extra']),
    ).toThrow(ValidationError)
  })
  it('validates the SSH registration object payload and rejects hostile fields', () => {
    const channels = channelMap()
    const input = { host: 'Minipc', user: 'tomek', port: 2222, path: '/srv/My $ Project' }
    expect(channels.get('projects:addSsh')?.parse([input])).toEqual([input])
    expect(
      channels
        .get('projects:addSsh')
        ?.parse([{ host: 'host', user: null, port: null, path: '/p' }]),
    ).toEqual([{ host: 'host', user: null, port: null, path: '/p' }])
    for (const payload of [
      [],
      [input, 'extra'],
      ['ssh://host/p'],
      [{}],
      [{ ...input, extra: true }],
      [{ host: 'host', user: null, port: null }],
      [{ ...input, host: 42 }],
      [{ ...input, user: 42 }],
      [{ ...input, port: '2222' }],
      [{ ...input, port: 22.5 }],
      [{ ...input, path: null }],
      [{ ...input, host: '-oProxyCommand=evil' }],
      [{ ...input, user: 'to mek' }],
      [{ ...input, port: 0 }],
      [{ ...input, path: 'relative' }],
      [{ ...input, path: '/' }],
    ]) {
      expect(() => channels.get('projects:addSsh')?.parse(payload)).toThrow(ValidationError)
    }
    const fieldMessage = (() => {
      try {
        channels.get('projects:addSsh')?.parse([{ ...input, host: '-oProxyCommand=evil' }])
      } catch (error) {
        return error instanceof Error ? error.message : ''
      }
      return ''
    })()
    expect(fieldMessage).toBe(
      'The host name is invalid. Use letters, digits, dots, hyphens and underscores, without spaces. An IPv6 address needs square brackets.',
    )
  })
  it('validates action inputs and confirmation before service calls', () => {
    const channels = channelMap()
    const input = {
      scope: 'project',
      projectId: 'p1',
      title: 'Build',
      icon: null,
      group: null,
      command: 'pnpm build',
      cwd: null,
      runMode: 'background',
      confirm: false,
      sortOrder: 0,
    }
    expect(channels.get('actions:create')?.parse([input])).toEqual([input])
    expect(() => channels.get('actions:create')?.parse([{ ...input, title: '' }])).toThrow(
      ValidationError,
    )
    // The bottom-terminal mode is a valid ActionInput (bottom-auxiliary-terminal
    // spec, Data/API): validation accepts it…
    const bottomInput = { ...input, runMode: 'bottom-terminal' }
    expect(channels.get('actions:create')?.parse([bottomInput])).toEqual([bottomInput])
    expect(channels.get('actions:update')?.parse(['a1', bottomInput])).toEqual(['a1', bottomInput])
    // The current-terminal mode is valid too (center-layout-tabs-actions spec
    // Behaviour 22).
    const currentInput = { ...input, runMode: 'current-terminal' }
    expect(channels.get('actions:create')?.parse([currentInput])).toEqual([currentInput])
    expect(channels.get('actions:update')?.parse(['a1', currentInput])).toEqual([
      'a1',
      currentInput,
    ])
    // The modal mode is valid too (center-layout-tabs-actions spec Behaviour 23).
    const modalInput = { ...input, runMode: 'modal' }
    expect(channels.get('actions:create')?.parse([modalInput])).toEqual([modalInput])
    expect(channels.get('actions:update')?.parse(['a1', modalInput])).toEqual(['a1', modalInput])
    // …and still rejects an unknown mode.
    expect(() =>
      channels.get('actions:create')?.parse([{ ...input, runMode: 'detached' }]),
    ).toThrow(ValidationError)
    expect(() => channels.get('actions:create')?.parse([{ ...input, cwd: '../outside' }])).toThrow(
      ValidationError,
    )
    // A relative cwd reaches main, which applies the target's rule
    // (project-actions-file spec Business rules); an optional trailing file
    // revision is a positive integer.
    const relativeInput = { ...input, cwd: 'web' }
    expect(channels.get('actions:create')?.parse([relativeInput, 3])).toEqual([relativeInput, 3])
    expect(channels.get('actions:update')?.parse(['file:p1:dev', input, 3])).toEqual([
      'file:p1:dev',
      input,
      3,
    ])
    expect(channels.get('actions:delete')?.parse(['file:p1:dev', 3])).toEqual(['file:p1:dev', 3])
    expect(channels.get('actions:delete')?.parse(['a1'])).toEqual(['a1'])
    for (const bad of [0, 1.5, '3', null]) {
      expect(() => channels.get('actions:create')?.parse([input, bad])).toThrow(ValidationError)
      expect(() => channels.get('actions:delete')?.parse(['a1', bad])).toThrow(ValidationError)
    }
    expect(() => channels.get('actions:delete')?.parse(['a1', 3, 4])).toThrow(ValidationError)
    expect(channels.get('actions:moveToFile')?.parse(['p1'])).toEqual(['p1'])
    expect(channels.get('actions:createFile')?.parse(['p1'])).toEqual(['p1'])
    expect(() => channels.get('actions:moveToFile')?.parse([])).toThrow(ValidationError)
    expect(() => channels.get('actions:createFile')?.parse([1])).toThrow(ValidationError)
    // The group is optional text: null and a name are valid, a non-string and
    // an over-long name are rejected (action-groups spec Data/API).
    const groupedInput = { ...input, group: 'Build tools' }
    expect(channels.get('actions:create')?.parse([groupedInput])).toEqual([groupedInput])
    expect(() => channels.get('actions:create')?.parse([{ ...input, group: 7 }])).toThrow(
      ValidationError,
    )
    expect(() =>
      channels.get('actions:create')?.parse([{ ...input, group: 'x'.repeat(61) }]),
    ).toThrow(ValidationError)
    // The 60-character bound counts the trimmed name (action-groups spec Behaviour 1).
    const paddedInput = { ...input, group: `  ${'x'.repeat(60)}  ` }
    expect(channels.get('actions:create')?.parse([paddedInput])).toEqual([paddedInput])
    expect(() => channels.get('actions:create')?.parse([{ ...input, group: undefined }])).toThrow(
      ValidationError,
    )
    expect(() => channels.get('actions:execute')?.parse(['a1', 'p1', 'true'])).toThrow(
      ValidationError,
    )
    expect(channels.get('actions:execute')?.parse(['a1', 'p1', true])).toEqual(['a1', 'p1', true])
  })
  it('rejects wrong arity before touching services', () => {
    const entry = channelMap().get('chats:create')
    expect(entry).toBeDefined()
    if (!entry) {
      return
    }
    // chats:create carries no name (spec Behaviour 3): exactly one argument.
    expect(() => entry.parse([])).toThrow(ValidationError)
    expect(() => entry.parse(['p1', 'name', 'extra'])).toThrow(/expected 1 argument/)
    expect(() => entry.parse(['p1', 'name'])).toThrow(/expected 1 argument/)
    expect(entry.parse(['p1'])).toEqual(['p1'])
  })

  it('validates the agent chat launch payload before the service', () => {
    const services = fakeServices()
    const channels = new Map<string, ReturnType<typeof buildValidatedChannels>[number]>()
    for (const entry of buildValidatedChannels(services)) {
      channels.set(entry.channel, entry)
    }
    const launch = channels.get('chats:createWithAgent')
    expect(launch?.parse(['p1', 'prof-1'])).toEqual(['p1', 'prof-1'])
    launch?.invoke(launch.parse(['p1', 'prof-1']))
    expect(services.chats.createWithAgent).toHaveBeenCalledWith('p1', 'prof-1')

    // Malformed payloads never reach the launch: arity, types and the
    // non-empty ids the service looks up (spec Errors).
    const invalid: unknown[][] = [
      [],
      ['p1'],
      ['p1', 'prof-1', 'extra'],
      [1, 'prof-1'],
      ['p1', 1],
      ['', 'prof-1'],
      ['p1', ''],
    ]
    for (const payload of invalid) {
      expect(() => launch?.parse(payload)).toThrow(ValidationError)
    }
    expect(services.chats.createWithAgent).toHaveBeenCalledTimes(1)
  })

  it('rejects non-string and non-finite arguments', () => {
    const channels = channelMap()
    expect(() => channels.get('state:set')?.parse(['k', 42])).toThrow(ValidationError)
    expect(() => channels.get('terminals:resize')?.parse(['t1', Number.NaN, 24])).toThrow(
      ValidationError,
    )
  })

  // The git channels share one rule: exactly one non-empty project id.
  // Channel names stay literal: these rows also pin the wire strings, which a
  // renamed IPC_CHANNEL value would silently carry along.
  it.each([
    ['git:status', null],
    ['git:fileStatuses', null],
    ['git:branches', 'branches'],
    ['git:sync', 'sync'],
  ] as const)('validates the %s projectId argument', (name, method) => {
    const services = fakeServices()
    const entry = buildValidatedChannels(services).find((candidate) => candidate.channel === name)
    expect(entry).toBeDefined()
    if (!entry) {
      return
    }
    expect(entry.parse(['proj-1'])).toEqual(['proj-1'])
    expect(() => entry.parse([123])).toThrow(ValidationError)
    expect(() => entry.parse([])).toThrow(/expected 1 argument/)
    expect(() => entry.parse(['proj-1', 'extra'])).toThrow(/expected 1 argument/)
    if (method === null) {
      return
    }
    entry.invoke(entry.parse(['proj-1']))
    expect(services.git[method]).toHaveBeenCalledWith('proj-1')
  })

  it('validates the terminal cwd as a project path and keeps local-only paths local', () => {
    const entry = channelMap().get('terminals:create')
    expect(() => entry?.parse(['t1', 'relative/cwd'])).toThrow(ValidationError)
    expect(entry?.parse(['t1', hostPath('D:/code/demo')])).toEqual(['t1', hostPath('D:/code/demo')])
    // An SSH project path is the renderer's cwd for a remote terminal.
    expect(entry?.parse(['t1', 'ssh://tomek@minipc/srv/My Project'])).toEqual([
      't1',
      'ssh://tomek@minipc/srv/My Project',
    ])
    expect(() => entry?.parse(['t1', 'ssh://host/srv/../etc'])).toThrow(ValidationError)

    // Every local-only path consumer keeps rejecting an SSH URL.
    const channels = channelMap()
    expect(() => channels.get('dialogs:pickDirectory')?.parse(['ssh://host/p'])).toThrow(
      /absolute path/,
    )
    expect(() => channels.get('terminals:shellAddCustom')?.parse(['ssh://host/p', 'p1'])).toThrow(
      /absolute path/,
    )
    expect(() =>
      channels.get('actions:create')?.parse([
        {
          scope: 'project',
          projectId: 'p1',
          title: 'Build',
          icon: null,
          group: null,
          command: 'make',
          cwd: 'ssh://host/p',
          runMode: 'background',
          confirm: false,
          sortOrder: 0,
        },
      ]),
    ).toThrow(/absolute path/)
  })

  it.each(['files:read', 'files:openHtml', 'git:fileChanges'])(
    'validates the %s relative path by shape only (containment belongs to the service)',
    (name) => {
      const channels = channelMap()
      const read = channels.get(name)
      expect(read).toBeDefined()
      expect(read?.parse(['p1', 'app/Services/Billing.php'])).toEqual([
        'p1',
        'app/Services/Billing.php',
      ])
      // Empty and NUL-carrying strings are shape violations…
      expect(() => read?.parse(['p1', ''])).toThrow(ValidationError)
      expect(() => read?.parse(['p1', 'a\u0000b'])).toThrow(/NUL/)
      expect(() => read?.parse(['p1', null])).toThrow(ValidationError)
      // …but traversal/absolute inputs pass validation untouched: they must be
      // rejected by the file service with the not-found error (spec AC7).
      expect(read?.parse(['p1', '../outside/secret.txt'])).toEqual(['p1', '../outside/secret.txt'])
      expect(read?.parse(['p1', 'D:/outside/secret.txt'])).toEqual(['p1', 'D:/outside/secret.txt'])

      const list = channels.get('files:list')
      expect(list?.parse(['p1', null])).toEqual(['p1', null])
      expect(() => list?.parse(['p1', ''])).toThrow(ValidationError)
    },
  )

  it('validates files:openRoot payloads', () => {
    const services = fakeServices()
    const channels = new Map<string, ReturnType<typeof buildValidatedChannels>[number]>()
    for (const entry of buildValidatedChannels(services)) {
      channels.set(entry.channel, entry)
    }

    const openRoot = channels.get('files:openRoot')
    openRoot?.invoke(openRoot.parse(['p1']))
    expect(services.files.openRoot).toHaveBeenCalledWith('p1')

    expect(() => openRoot?.parse([42])).toThrow(ValidationError)
    expect(() => openRoot?.parse([])).toThrow(/expected 1 argument/)
    expect(() => openRoot?.parse(['p1', 'extra'])).toThrow(/expected 1 argument/)
    expect(services.files.openRoot).toHaveBeenCalledTimes(1)

    const showInFolder = channels.get('files:showInFolder')
    showInFolder?.invoke(showInFolder.parse(['p1', 'src/app.ts']))
    expect(services.files.showInFolder).toHaveBeenCalledWith('p1', 'src/app.ts')
    expect(() => showInFolder?.parse(['p1'])).toThrow(/expected 2 argument/)
    expect(() => showInFolder?.parse(['p1', ''])).toThrow(ValidationError)

    const trash = channels.get('files:trash')
    trash?.invoke(trash.parse(['p1', 'src']))
    expect(services.files.trash).toHaveBeenCalledWith('p1', 'src')
    expect(() => trash?.parse([42, 'src'])).toThrow(ValidationError)
  })

  it('ValidationError transports as a typed validation AppError', () => {
    const error = new ValidationError('bad payload')
    expect(error).toBeInstanceOf(AppError)
    expect(error.code).toBe('validation')
  })

  it('every wire channel has a validated entry (no unvalidated invokes)', () => {
    const services = fakeServices()
    const validatedEntries = buildValidatedChannels(services)
    const channels = channelMap()
    // Main-to-renderer push channels are broadcast (webContents.send), never
    // registered for invoke, so they carry no ValidatedChannel. Every other
    // channel in the wire contract must be validated: a newly added channel
    // fails here until it gets an entry (or is consciously listed as a push
    // channel).
    const pushChannels = new Set<string>([
      IPC_CHANNEL.dictationResult,
      IPC_CHANNEL.terminalsData,
      IPC_CHANNEL.terminalsExit,
      IPC_CHANNEL.taskProgressChanged,
      IPC_CHANNEL.resumeSourcesChanged,
      IPC_CHANNEL.pluginsChanged,
      IPC_CHANNEL.notificationsChanged,
      IPC_CHANNEL.actionsChanged,
    ])
    const expectedInvokeChannels = new Set(
      Object.values(IPC_CHANNEL).filter((channel) => !pushChannels.has(channel)),
    )
    const validatedChannels = new Set(channels.keys())

    // Set equality: the validated set equals the full invoke-channel set,
    // with no unvalidated invoke channels and no unregistered or misspelled channels.
    expect(validatedChannels).toEqual(expectedInvokeChannels)
    expect(validatedEntries.length).toBe(expectedInvokeChannels.size)

    // The push-channel classification must stay honest: every listed push
    // channel is still part of the wire contract, and none of them may gain a
    // validated invoke entry (it would mean an unvalidated invoke slipped in).
    for (const channel of pushChannels) {
      expect(Object.values(IPC_CHANNEL)).toContain(channel)
      expect(channels.has(channel)).toBe(false)
    }
  })

  it('reports a schema failure with the channel label and field path (spec Errors)', () => {
    const channels = channelMap()
    const action = {
      scope: 'global',
      projectId: null,
      title: 'Build',
      icon: null,
      group: null,
      command: 'pnpm build',
      cwd: null,
      runMode: 'background',
      confirm: false,
      sortOrder: 0,
    }
    const cases: Array<[string, unknown[], string]> = [
      [
        'actions:create',
        [{ ...action, cwd: 'web/../..' }],
        'actions:create input.cwd must not contain ".." segments',
      ],
      ['actions:create', [action, 0], 'actions:create fileRevision must be a positive integer'],
      [
        'actions:create',
        [{ ...action, sortOrder: 1.5 }],
        'actions:create input.sortOrder must be an integer',
      ],
      [
        'actions:create',
        [{ ...action, projectId: 'p1' }],
        'actions:create input has inconsistent scope and projectId',
      ],
      [
        'actions:create',
        [{ ...action, extra: 1 }],
        'actions:create input has unexpected or missing fields',
      ],
      ['actions:create', ['x'], 'actions:create input must be an action object'],
      [
        'kanban:setConfig',
        ['p1', { adapterId: 1, values: {} }],
        'kanban:setConfig arg[1].adapterId must be a string or null',
      ],
      [
        'kanban:setConfig',
        ['p1', { adapterId: null, values: { a: 1 } }],
        'kanban:setConfig arg[1].values.a must be a string',
      ],
      [
        'kanban:updateItem',
        ['p1', 'R', { x: 1 }],
        'kanban:updateItem arg[2].x is not a patchable field',
      ],
      [
        'kanban:updateItem',
        ['p1', 'R', {}],
        'kanban:updateItem arg[2] must change at least one field',
      ],
      [
        'kanban:createItem',
        ['p1', { title: 'T', priority: 'top' }],
        'kanban:createItem arg[1].priority must be one of urgent|high|medium|low',
      ],
      [
        'dictation:dictionaryAdd',
        [{ term: 'v', scope: 'global', projectId: 'p1' }],
        'dictation:dictionaryAdd.projectId must not be set for global scope',
      ],
      [
        'dictation:postProcessingSetSettings',
        [{ mode: 'disabled', level: 'max' }],
        "dictation:postProcessingSetSettings.level must be 'light', 'medium', or 'full'",
      ],
      [
        'dictation:providersSetConfig',
        ['p', []],
        'dictation:providersSetConfig config must be an object',
      ],
      [
        'agentProfiles:selectionSet',
        ['p1', { selectedIds: ['a', 'a'], defaultId: null }],
        'selection selected ids must be unique',
      ],
      [
        'agentProfiles:selectionSet',
        ['p1', { selectedIds: ['a'], defaultId: 'b' }],
        'selection default agent must be selected',
      ],
      [
        'taskProgress:saveBinding',
        ['p1', null, { a: 1 }],
        'taskProgress:saveBinding arg[2].a must be a string',
      ],
      // An own `__proto__` key survives structured clone; it must be checked too.
      [
        'kanban:setConfig',
        ['p1', { adapterId: null, values: JSON.parse('{"__proto__":{"x":1}}') }],
        'kanban:setConfig arg[1].values.__proto__ must be a string',
      ],
      [
        'taskProgress:saveBinding',
        ['p1', null, JSON.parse('{"__proto__":{"x":1}}')],
        'taskProgress:saveBinding arg[2].__proto__ must be a string',
      ],
    ]
    for (const [channel, payload, message] of cases) {
      expect(() => channels.get(channel)?.parse(payload), channel).toThrow(
        new ValidationError(message),
      )
    }
  })

  it('validates plugin channel payloads before the service runs', () => {
    const services = fakeServices()
    const channels = new Map(buildValidatedChannels(services).map((c) => [c.channel, c]))
    const cases: Array<[string, unknown[], string]> = [
      ['plugins:setEnabled', ['docker', 'yes'], 'plugins:setEnabled arg[1] must be a boolean'],
      ['plugins:setEnabled', ['Docker', true], 'plugins:setEnabled arg[0] must be a plugin id'],
      ['plugins:restart', ['user:dup'], 'plugins:restart arg[0] must be a plugin id'],
      ['plugins:saveConfig', ['docker', []], 'plugins:saveConfig arg[1] must be an object'],
      [
        'plugins:saveConfig',
        ['docker', { a: { nested: true } }],
        'plugins:saveConfig arg[1].a must be text, a number, a boolean or null',
      ],
      [
        'plugins:saveSlots',
        ['docker', 'tab'],
        'plugins:saveSlots arg[1] must be a list of distinct plugin slots',
      ],
      [
        'plugins:saveSlots',
        ['docker', ['tab', 'tab']],
        'plugins:saveSlots arg[1] must be a list of distinct plugin slots',
      ],
      [
        'plugins:saveSlots',
        ['docker', ['sidebar']],
        'plugins:saveSlots arg[1] must be a list of distinct plugin slots',
      ],
      [
        'plugins:invokeAction',
        ['docker', 'stop now', 'c1'],
        'plugins:invokeAction arg[1] must be a plugin view id',
      ],
      [
        'plugins:openLink',
        ['docker', 'javascript:alert(1)'],
        'plugins:openLink arg[1] must be an http(s) URL',
      ],
      ['plugins:pickFile', ['/tmp/a'], 'plugins:pickFile: expected 0 argument(s), got 1'],
      [
        'plugins:legacyAdapters',
        ['usage'],
        'plugins:legacyAdapters: expected 0 argument(s), got 1',
      ],
    ]
    for (const [channel, payload, message] of cases)
      expect(() => channels.get(channel)?.parse(payload), channel).toThrow(
        new ValidationError(message),
      )
    const invoke = channels.get('plugins:invokeAction')
    invoke?.invoke(invoke.parse(['docker', 'stop', 'c1']))
    expect(services.plugins.invokeAction).toHaveBeenCalledWith('docker', 'stop', 'c1')
    const saveNote = { kind: 'save', instanceId: 'running-instance', text: 'ą 🐈', revision: 0 }
    invoke?.invoke(invoke.parse(['quick-notes', 'save', 'note', saveNote]))
    expect(services.plugins.invokeAction).toHaveBeenLastCalledWith(
      'quick-notes',
      'save',
      'note',
      saveNote,
    )
    for (const invalid of [
      null,
      { ...saveNote, text: 'ą'.repeat(8193) },
      { ...saveNote, revision: -1 },
      { ...saveNote, instanceId: 'invalid id' },
      { ...saveNote, extra: true },
      { ...saveNote, kind: 'read' },
    ])
      expect(() => invoke?.parse(['quick-notes', 'save', 'note', invalid])).toThrow(ValidationError)
    const quitWarning = channels.get('plugins:setQuickNotesQuitWarning')
    quitWarning?.invoke(quitWarning.parse([true]))
    expect(services.plugins.setQuickNotesQuitWarning).toHaveBeenCalledWith(true)
    expect(() => quitWarning?.parse(['yes'])).toThrow(ValidationError)
    const slots = channels.get('plugins:saveSlots')
    slots?.invoke(slots.parse(['docker', ['rightPanel', 'tab']]))
    expect(services.plugins.saveSlots).toHaveBeenCalledWith('docker', ['rightPanel', 'tab'])
    const save = channels.get('plugins:saveConfig')
    save?.invoke(save.parse(['docker', { refreshSeconds: 5, filter: null, on: true }]))
    expect(services.plugins.saveConfig).toHaveBeenCalledWith('docker', {
      refreshSeconds: 5,
      filter: null,
      on: true,
    })
  })

  it('validates plugin install, remove and project override payloads (stage 3)', async () => {
    const services = fakeServices()
    const channels = new Map(buildValidatedChannels(services).map((c) => [c.channel, c]))
    const cases: Array<[string, unknown[], string]> = [
      // Install never takes a path from the renderer (spec rule 25).
      ['plugins:install', ['/tmp/plugin'], 'plugins:install: expected 0 argument(s), got 1'],
      [
        'plugins:confirmInstall',
        ['../x'],
        'plugins:confirmInstall arg[0] must be an install token',
      ],
      ['plugins:checkUpdates', ['x'], 'plugins:checkUpdates: expected 0 argument(s), got 1'],
      ['plugins:prepareUpdate', ['Bad Id'], 'plugins:prepareUpdate arg[0] must be a plugin id'],
      [
        'plugins:prepareUpdate',
        ['example', 'extra'],
        'plugins:prepareUpdate: expected 1 argument(s), got 2',
      ],
      ['plugins:confirmUpdate', ['../x'], 'plugins:confirmUpdate arg[0] must be an update token'],
      ['plugins:remove', [''], 'plugins:remove arg[0] must be a listed plugin id'],
      ['plugins:setActiveProject', [42], 'plugins:setActiveProject arg[0] must be a project id'],
      ['plugins:projectOverrides', [''], 'plugins:projectOverrides arg[0] must be a project id'],
      [
        'plugins:saveProjectOverrides',
        ['p1', 'docker', { enabled: 'maybe', config: {} }],
        'plugins:saveProjectOverrides arg[2].enabled must be inherit, on or off',
      ],
      [
        'plugins:saveProjectOverrides',
        ['p1', 'docker', { enabled: 'on', config: {}, extra: 1 }],
        'plugins:saveProjectOverrides arg[2] has unknown fields',
      ],
      [
        'plugins:saveProjectOverrides',
        ['p1', 'docker', { enabled: 'on', config: { a: [] } }],
        'plugins:saveProjectOverrides arg[2].config.a must be text, a number, a boolean or null',
      ],
    ]
    for (const [channel, payload, message] of cases)
      expect(() => channels.get(channel)?.parse(payload), channel).toThrow(
        new ValidationError(message),
      )
    const checkUpdates = channels.get('plugins:checkUpdates')
    await checkUpdates?.invoke(checkUpdates.parse([]))
    expect(services.plugins.checkUpdates).toHaveBeenCalled()
    const prepareUpdate = channels.get('plugins:prepareUpdate')
    await prepareUpdate?.invoke(prepareUpdate.parse(['example']))
    expect(services.plugins.prepareUpdate).toHaveBeenCalledWith('example')
    const confirmUpdate = channels.get('plugins:confirmUpdate')
    const token = '00000000-0000-4000-8000-000000000000'
    await confirmUpdate?.invoke(confirmUpdate.parse([token]))
    expect(services.plugins.confirmUpdate).toHaveBeenCalledWith(token)
    const remove = channels.get('plugins:remove')
    remove?.invoke(remove.parse(['user:broken dir']))
    expect(services.plugins.remove).toHaveBeenCalledWith('user:broken dir')
    const active = channels.get('plugins:setActiveProject')
    active?.invoke(active.parse([null]))
    expect(services.plugins.setActiveProject).toHaveBeenCalledWith(null)
    const save = channels.get('plugins:saveProjectOverrides')
    const input = { enabled: 'off', config: { greeting: null } }
    save?.invoke(save.parse(['p1', 'example', input]))
    expect(services.plugins.saveProjectOverrides).toHaveBeenCalledWith('p1', 'example', input)
  })

  it('reports shared agent profile rules as their own sentence without a label', () => {
    const put = channelMap().get('agentProfiles:put')
    const input = { id: null, name: 'Claude', command: 'claude {prompt}' }
    expect(() => put?.parse([{ ...input, name: ' ' }])).toThrow(
      new ValidationError('Name is required.'),
    )
    expect(() => put?.parse([{ ...input, command: 'claude "open' }])).toThrow(ValidationError)
    expect(() => put?.parse([{ ...input, interactiveArgs: ['{prompt}'] }])).toThrow(
      new ValidationError('Interactive arguments must not include {prompt}.'),
    )
  })

  it('projects:add parses argument-free payloads and forbids direct invoke without dialog', () => {
    const channels = channelMap()
    const entry = channels.get(IPC_CHANNEL.projectsAdd)
    if (!entry) throw new Error('Missing projects:add channel')

    expect(entry.parse([])).toEqual([])
    expect(() => entry.parse(['unexpected-path'])).toThrow(ValidationError)
    expect(() => entry.invoke([])).toThrow(AppError)
    expect(() => entry.invoke([])).toThrow(/must be routed through the folder dialog handler/)
  })

  it('terminals:terminate accepts a bottom tab id and rejects a chat id', () => {
    const services = fakeServices()
    const channels = new Map<string, ReturnType<typeof buildValidatedChannels>[number]>()
    for (const entry of buildValidatedChannels(services)) {
      channels.set(entry.channel, entry)
    }
    const terminate = channels.get('terminals:terminate')
    const bottomId = 'bottom:p1:tab-a'
    expect(terminate?.parse([bottomId])).toEqual([bottomId])
    terminate?.invoke(terminate.parse([bottomId]))
    expect(services.terminals.terminate).toHaveBeenCalledWith(bottomId)

    expect(() => terminate?.parse(['t1'])).toThrow(ValidationError)
    expect(() => terminate?.parse([])).toThrow(ValidationError)
    expect(services.terminals.terminate).toHaveBeenCalledTimes(1)

    // Shell selection (spec project-shell-selection): shellName now takes the
    // project id; list/detect take none; addCustom takes an absolute path.
    const shellName = channels.get('terminals:shellName')
    expect(shellName?.parse(['p1'])).toEqual(['p1'])
    expect(shellName?.invoke(['p1'])).toBe('PowerShell')
    expect(services.terminals.shellName).toHaveBeenCalledWith('p1')
    expect(() => shellName?.parse([])).toThrow(ValidationError)

    const commandState = channels.get('terminals:commandState')
    expect(() => commandState?.parse([])).toThrow(ValidationError)
    expect(() => commandState?.invoke(['chat-1'])).toThrow(ValidationError)
    expect(services.terminals.commandState).not.toHaveBeenCalled()
    void commandState?.invoke(['bottom:p1:tab'])
    expect(services.terminals.commandState).toHaveBeenCalledWith('bottom:p1:tab')
    const shellList = channels.get('terminals:shellList')
    expect(shellList?.parse([])).toEqual([])
    expect(shellList?.invoke([])).toEqual([{ id: 'default', label: 'PowerShell' }])
    const shellDetect = channels.get('terminals:shellDetect')
    expect(shellDetect?.parse([])).toEqual([])
    expect(shellDetect?.invoke([])).toEqual([{ id: 'default', label: 'PowerShell' }])
    const shellAddCustom = channels.get('terminals:shellAddCustom')
    expect(shellAddCustom?.parse([hostPath('D:\\sh.exe')])).toEqual([hostPath('D:\\sh.exe')])
    expect(shellAddCustom?.invoke([hostPath('D:\\sh.exe')])).toEqual({
      id: 'custom:D:\\sh.exe',
      label: 'sh.exe',
    })
    expect(() => shellAddCustom?.parse(['relative/sh.exe'])).toThrow(ValidationError)
    expect(() => shellName?.parse(['extra', 'extra2'])).toThrow(ValidationError)
  })

  it('validates dialogs:pickDirectory payloads', () => {
    const services = fakeServices()
    const channels = new Map<string, ReturnType<typeof buildValidatedChannels>[number]>()
    for (const entry of buildValidatedChannels(services)) {
      channels.set(entry.channel, entry)
    }

    const pick = channels.get('dialogs:pickDirectory')
    // Null (no default) and absolute defaults pass; relative/NUL shapes fail.
    expect(pick?.parse([null])).toEqual([null])
    expect(pick?.parse([hostPath('D:/code')])).toEqual([hostPath('D:/code')])
    expect(() => pick?.parse(['relative/dir'])).toThrow(/absolute path/)
    expect(() => pick?.parse([hostPath('D:/code\u0000x')])).toThrow(/NUL/)
    pick?.invoke(pick.parse([hostPath('D:/code')]))
    expect(services.dialogs.pickDirectory).toHaveBeenCalledWith(hostPath('D:/code'))
  })

  it('validates agentProfiles payloads before the service', () => {
    const services = fakeServices()
    const channels = new Map<string, ReturnType<typeof buildValidatedChannels>[number]>()
    for (const entry of buildValidatedChannels(services)) {
      channels.set(entry.channel, entry)
    }
    const input = {
      id: null,
      name: 'Claude',
      command: 'claude "{prompt}" "a b"',
    }
    const get = channels.get('agentProfiles:get')
    get?.invoke(get.parse(['p1']))
    expect(services.agentProfiles.get).toHaveBeenCalledWith('p1')

    const put = channels.get('agentProfiles:put')
    expect(put?.parse([input])).toEqual([input])
    put?.invoke(put.parse([input]))
    expect(services.agentProfiles.put).toHaveBeenCalledWith(input)

    for (const interactiveArgs of [[], ['--model', 'my model', '']]) {
      const interactive = { ...input, interactiveArgs }
      expect(put?.parse([interactive])).toEqual([interactive])
    }
    const headless = { ...input, headlessArgs: ['-p', '', '{prompt}'] }
    expect(put?.parse([headless])).toEqual([headless])

    const remove = channels.get('agentProfiles:delete')
    remove?.invoke(remove.parse(['id-1']))
    expect(services.agentProfiles.delete).toHaveBeenCalledWith('id-1')

    const removable = channels.get('agentProfiles:assertRemovable')
    for (const removal of ['delete', 'headless']) {
      removable?.invoke(removable.parse(['id-1', removal]))
      expect(services.agentProfiles.assertRemovable).toHaveBeenLastCalledWith('id-1', removal)
    }
    for (const payload of [[], ['id-1'], ['', 'delete'], ['id-1', 'chat'], ['id-1', 'delete', 1]])
      expect(() => removable?.parse(payload)).toThrow()

    const invalid: unknown[][] = [
      [],
      [input, 'extra'],
      [1],
      [null],
      [{ ...input, name: '   ' }],
      [{ ...input, name: 1 }],
      [{ ...input, command: '' }],
      [{ ...input, command: 1 }],
      [{ ...input, command: 'claude' }],
      [{ ...input, command: 'claude {prompt} {prompt}' }],
      [{ ...input, command: 'claude pre{prompt}' }],
      [{ ...input, command: 'claude " {prompt}"' }],
      [{ ...input, command: 'claude | echo' }],
      [{ ...input, command: 'claude\n{prompt}' }],
      [{ ...input, command: 'claude "open' }],
      [{ ...input, command: 'claude\u0000 {prompt}' }],
      [{ ...input, id: 1 }],
      [{ ...input, id: '' }],
      [{ ...input, id: 'a\u0000' }],
      [{ ...input, extra: true }],
      ...[
        null,
        'args',
        {},
        [42],
        new Array<string>(1),
        ['\u0000'],
        ['{prompt}'],
        ['pre{prompt}'],
      ].map((interactiveArgs) => [{ ...input, interactiveArgs }]),
      ...[
        null,
        'args',
        {},
        [42],
        new Array<string>(1),
        ['\u0000', '{prompt}'],
        [],
        ['--flag'],
        ['{prompt}', '{prompt}'],
        ['pre{prompt}'],
      ].map((headlessArgs) => [{ ...input, headlessArgs }]),
      [{ name: 'Claude' }],
    ]
    for (const payload of invalid) {
      expect(() => put?.parse(payload)).toThrow(ValidationError)
    }
    expect(() => put?.parse([{ ...input, command: 'claude {prompt} {prompt}' }])).toThrow(
      /exactly once/,
    )
    expect(() => get?.parse([])).toThrow(ValidationError)
    expect(() => get?.parse([1])).toThrow(ValidationError)
    expect(() => get?.parse(['p1', 'extra'])).toThrow(ValidationError)
    expect(() => remove?.parse([])).toThrow(ValidationError)
    expect(() => remove?.parse([''])).toThrow(ValidationError)
    expect(() => remove?.parse([1])).toThrow(ValidationError)
    expect(services.agentProfiles.get).toHaveBeenCalledTimes(1)
    expect(services.agentProfiles.put).toHaveBeenCalledTimes(1)
    expect(services.agentProfiles.delete).toHaveBeenCalledTimes(1)

    const test = channels.get('agentProfiles:testHeadless')
    void test?.invoke(test.parse(['id-1', 'r1']), { senderId: 3 })
    expect(services.agentProfiles.testHeadless).toHaveBeenCalledWith('id-1', {
      senderId: 3,
      requestId: 'r1',
    })
    for (const args of [
      [],
      ['id-1'],
      ['', 'r1'],
      [1, 'r1'],
      ['a\u0000', 'r1'],
      ['id-1', ''],
      ['id-1', 'r'.repeat(129)],
      ['id-1', 'r1', 'extra'],
      [{ executable: 'x' }, 'r1'],
    ])
      expect(() => test?.parse(args)).toThrow(ValidationError)
    expect(() => test?.invoke(['id-1', 'r1'])).toThrow(/without a sender/)
    expect(services.agentProfiles.testHeadless).toHaveBeenCalledTimes(1)
  })

  it('validates AI selection documents, consumer runs and cancels before service calls', () => {
    const services = fakeServices()
    const channels = new Map(
      buildValidatedChannels(services).map((entry) => [entry.channel, entry]),
    )
    const set = channels.get('ai:selectionSet')
    const valid = { defaultProfileId: 'h', consumers: { dictation: 'h' } }
    set?.invoke(set.parse([valid]))
    expect(services.ai.selectionSet).toHaveBeenCalledWith(valid)
    for (const payload of [
      [],
      [null],
      [{ defaultProfileId: 'h' }],
      [{ defaultProfileId: '', consumers: {} }],
      [{ defaultProfileId: null, consumers: [] }],
      [{ defaultProfileId: null, consumers: { c: '' } }],
      [{ defaultProfileId: null, consumers: { c: 1 } }],
      [{ defaultProfileId: null, consumers: { '': 'h' } }],
      [{ defaultProfileId: null, consumers: {}, version: 1 }],
      [valid, 'extra'],
    ])
      expect(() => set?.parse(payload)).toThrow(ValidationError)
    expect(services.ai.selectionSet).toHaveBeenCalledTimes(1)

    const projectSet = channels.get('ai:projectSelectionSet')
    projectSet?.invoke(projectSet.parse(['p1', valid]))
    expect(services.ai.projectSelectionSet).toHaveBeenCalledWith('p1', valid)
    expect(() => projectSet?.parse(['', valid])).toThrow(ValidationError)
    expect(() => projectSet?.parse(['p1'])).toThrow(ValidationError)

    const list = channels.get('ai:consumersList')
    list?.invoke(list.parse([null]))
    list?.invoke(list.parse(['p1']))
    expect(() => list?.parse([])).toThrow(ValidationError)
    expect(() => list?.parse([''])).toThrow(ValidationError)

    const run = channels.get('ai:run')
    void run?.invoke(run.parse(['dictation', null, 'say "hi"\n', 'r1']), { senderId: 2 })
    expect(services.ai.run).toHaveBeenCalledWith('dictation', null, 'say "hi"\n', {
      senderId: 2,
      requestId: 'r1',
    })
    // A renderer-supplied profile definition or argv is never accepted.
    const definition = { id: 'h', name: 'X', executable: 'sh', args: ['{prompt}'] }
    for (const payload of [
      [definition, null, 'p', 'r1'],
      ['dictation', null, 'p', 'r1', definition],
      ['dictation', null, { executable: 'sh' }, 'r1'],
      ['dictation', null, '', 'r1'],
      ['dictation', null, 'a\u0000b', 'r1'],
      ['dictation', '', 'p', 'r1'],
      ['dictation', null, 'p'],
    ])
      expect(() => run?.parse(payload)).toThrow(ValidationError)
    expect(() => run?.invoke(['dictation', null, 'p', 'r1'])).toThrow(/without a sender/)
    expect(services.ai.run).toHaveBeenCalledTimes(1)

    const cancel = channels.get('ai:cancel')
    cancel?.invoke(cancel.parse(['r1']), { senderId: 2 })
    expect(services.ai.cancel).toHaveBeenCalledWith({ senderId: 2, requestId: 'r1' })
    expect(() => cancel?.parse([])).toThrow(ValidationError)
  })

  it('validates library/template arity and project selection fields before service calls', () => {
    const services = fakeServices()
    const channels = new Map(
      buildValidatedChannels(services).map((entry) => [entry.channel, entry]),
    )
    for (const [channel, method] of [
      ['agentProfiles:libraryGet', 'libraryGet'],
      ['agentProfiles:templatesGet', 'templatesGet'],
    ] as const) {
      const entry = channels.get(channel)
      if (entry === undefined) throw new Error(`Missing channel: ${channel}`)
      entry.invoke(entry.parse([]))
      expect(services.agentProfiles[method]).toHaveBeenCalledOnce()
      expect(() => entry.parse(['extra'])).toThrow(ValidationError)
    }
    const read = channels.get('agentProfiles:selectionGet')
    if (read === undefined) throw new Error('Missing agentProfiles:selectionGet')
    read.invoke(read.parse(['p1']))
    expect(services.agentProfiles.selectionGet).toHaveBeenCalledWith('p1')
    for (const args of [[], [1], ['p1', 'extra'], ['p1\u0000']])
      expect(() => read.parse(args)).toThrow(ValidationError)
    const write = channels.get('agentProfiles:selectionSet')
    if (write === undefined) throw new Error('Missing agentProfiles:selectionSet')
    const selection = { selectedIds: ['a', 'b'], defaultId: 'a' }
    write.invoke(write.parse(['p1', selection]))
    expect(services.agentProfiles.selectionSet).toHaveBeenCalledWith('p1', selection)
    write.parse(['p1', { selectedIds: [], defaultId: null }])
    for (const args of [
      [],
      ['p1'],
      [1, selection],
      ['p1', null],
      ['p1', []],
      ['p1', { ...selection, extra: true }],
      ['p1', { selectedIds: 'a', defaultId: null }],
      ['p1', { selectedIds: [1], defaultId: null }],
      ['p1', { selectedIds: [''], defaultId: null }],
      ['p1', { selectedIds: ['a\u0000'], defaultId: null }],
      ['p1', { selectedIds: ['a', 'a'], defaultId: null }],
      ['p1', { selectedIds: ['a'], defaultId: 1 }],
      ['p1', { selectedIds: [], defaultId: 'a' }],
      ['p1', { selectedIds: [] }],
      ['p1', selection, 'extra'],
    ])
      expect(() => write.parse(args)).toThrow(ValidationError)
    expect(services.agentProfiles.selectionSet).toHaveBeenCalledOnce()
  })

  it('accepts a null priority on kanban:updateItem and rejects one on create', () => {
    const services = fakeServices()
    const channels = new Map<string, ReturnType<typeof buildValidatedChannels>[number]>()
    for (const entry of buildValidatedChannels(services)) {
      channels.set(entry.channel, entry)
    }
    const updateItem = channels.get('kanban:updateItem')
    updateItem?.invoke(updateItem.parse(['p1', 'DEMO-1', { priority: null }]))
    updateItem?.invoke(updateItem.parse(['p1', 'DEMO-1', { priority: 'low' }]))
    expect(services.kanban.updateItem).toHaveBeenNthCalledWith(1, 'p1', 'DEMO-1', {
      priority: null,
    })
    expect(services.kanban.updateItem).toHaveBeenNthCalledWith(2, 'p1', 'DEMO-1', {
      priority: 'low',
    })
    expect(() => updateItem?.parse(['p1', 'DEMO-1', { priority: 'highest' }])).toThrow(
      ValidationError,
    )
    expect(() => updateItem?.parse(['p1', 'DEMO-1', {}])).toThrow(ValidationError)
    const createItem = channels.get('kanban:createItem')
    expect(() => createItem?.parse(['p1', { title: 'Task', priority: null }])).toThrow(
      ValidationError,
    )
    expect(services.kanban.updateItem).toHaveBeenCalledTimes(2)
    expect(services.kanban.createItem).not.toHaveBeenCalled()
  })

  // NEKODE-212 rule 6: create takes a parent id; update sets it or clears it with null.
  it('accepts parentId on kanban:createItem and kanban:updateItem by their rules', () => {
    const services = fakeServices()
    const channels = new Map<string, ReturnType<typeof buildValidatedChannels>[number]>()
    for (const entry of buildValidatedChannels(services)) {
      channels.set(entry.channel, entry)
    }
    const createItem = channels.get('kanban:createItem')
    const updateItem = channels.get('kanban:updateItem')
    createItem?.invoke(createItem.parse(['p1', { title: 'Child', parentId: 'parent-1' }]))
    expect(services.kanban.createItem).toHaveBeenCalledWith('p1', {
      title: 'Child',
      parentId: 'parent-1',
    })
    for (const parentId of [null, '', '  ', 5])
      expect(() => createItem?.parse(['p1', { title: 'Child', parentId }])).toThrow(ValidationError)
    // A parentId alone is a change.
    updateItem?.invoke(updateItem.parse(['p1', 'DEMO-2', { parentId: 'parent-1' }]))
    updateItem?.invoke(updateItem.parse(['p1', 'DEMO-2', { parentId: null }]))
    expect(services.kanban.updateItem).toHaveBeenNthCalledWith(1, 'p1', 'DEMO-2', {
      parentId: 'parent-1',
    })
    expect(services.kanban.updateItem).toHaveBeenNthCalledWith(2, 'p1', 'DEMO-2', {
      parentId: null,
    })
    for (const parentId of ['', 5, {}])
      expect(() => updateItem?.parse(['p1', 'DEMO-2', { parentId }])).toThrow(ValidationError)
    expect(services.kanban.createItem).toHaveBeenCalledTimes(1)
    expect(services.kanban.updateItem).toHaveBeenCalledTimes(2)
  })

  it('validates kanban:getItem and kanban:launchTask before the service', () => {
    const services = fakeServices()
    const channels = new Map<string, ReturnType<typeof buildValidatedChannels>[number]>()
    for (const entry of buildValidatedChannels(services)) {
      channels.set(entry.channel, entry)
    }
    const getItem = channels.get('kanban:getItem')
    getItem?.invoke(getItem.parse(['p1', 'DEMO-1']))
    expect(services.kanban.getItem).toHaveBeenCalledWith('p1', 'DEMO-1')
    expect(() => getItem?.parse(['p1'])).toThrow(ValidationError)
    expect(() => getItem?.parse(['', 'DEMO-1'])).toThrow(ValidationError)
    expect(() => getItem?.parse(['p1', ''])).toThrow(ValidationError)

    const getComments = channels.get('kanban:getComments')
    getComments?.invoke(getComments.parse(['p1', 'DEMO-1']))
    expect(services.kanban.getComments).toHaveBeenCalledWith('p1', 'DEMO-1')
    expect(() => getComments?.parse(['p1'])).toThrow(ValidationError)
    expect(() => getComments?.parse(['', 'DEMO-1'])).toThrow(ValidationError)
    expect(() => getComments?.parse(['p1', ''])).toThrow(ValidationError)

    const launchInput = {
      projectId: 'p1',
      itemId: 'native-1',
      ref: 'DEMO-1',
      profileId: 'prof-1',
      attemptId: 'attempt-1',
      mode: 'start' as const,
    }
    const launch = channels.get('kanban:launchTask')
    launch?.invoke(launch.parse([launchInput]))
    expect(services.kanban.launchTask).toHaveBeenCalledWith(launchInput)
    const resumeInput = {
      ...launchInput,
      mode: 'resume' as const,
      prompt: 'Resume from notes.md',
    }
    launch?.invoke(launch.parse([resumeInput]))
    expect(services.kanban.launchTask).toHaveBeenCalledWith(resumeInput)
    // Resume without prompt is not a valid confirmation.
    expect(() => launch?.parse([{ ...launchInput, mode: 'resume' }])).toThrow(
      /unexpected or missing/,
    )
    expect(() => launch?.parse([{ ...resumeInput, prompt: '' }])).toThrow(
      /prompt must be non-empty/,
    )
    expect(() => launch?.parse([{ ...resumeInput, fileName: 'a/b.md' }])).toThrow(
      /unexpected or missing/,
    )
    expect(() => launch?.parse([{ ...launchInput, name: 'Codex' }])).toThrow(
      /unexpected or missing/,
    )
    expect(() => launch?.parse([{ ...launchInput, description: 'secret' }])).toThrow(
      /unexpected or missing/,
    )
    // Start without sending (NEKODE-99) carries exactly the Start fields.
    const draftInput = { ...launchInput, mode: 'draft' as const }
    launch?.invoke(launch.parse([draftInput]))
    expect(services.kanban.launchTask).toHaveBeenCalledWith(draftInput)
    expect(() => launch?.parse([{ ...draftInput, fileName: 'x.md' }])).toThrow(
      /unexpected or missing/,
    )
    expect(() => launch?.parse([{ ...draftInput, prompt: 'secret' }])).toThrow(
      /unexpected or missing/,
    )
    // Resume without sending (2026-11-12) carries exactly the Resume fields.
    const resumeDraftInput = { ...resumeInput, mode: 'resume-draft' as const }
    launch?.invoke(launch.parse([resumeDraftInput]))
    expect(services.kanban.launchTask).toHaveBeenCalledWith(resumeDraftInput)
    expect(() => launch?.parse([{ ...launchInput, mode: 'resume-draft' }])).toThrow(
      /unexpected or missing/,
    )
    expect(() => launch?.parse([{ ...resumeDraftInput, fileName: 'x.md' }])).toThrow(
      /unexpected or missing/,
    )
    expect(() => launch?.parse([{ ...resumeDraftInput, prompt: '   ' }])).toThrow(
      /prompt must be non-empty/,
    )
    expect(() => launch?.parse([{ ...launchInput, mode: 'other' }])).toThrow(ValidationError)
    expect(services.kanban.getItem).toHaveBeenCalledTimes(1)
    expect(services.kanban.launchTask).toHaveBeenCalledTimes(4)
  })

  // Channels whose rejection rule only the handler table used to prove. The
  // rule belongs here, next to every other parser rule, so the handler table
  // can keep one representative payload per channel family.
  it('rejects malformed kanban and taskProgress payloads the handler table no longer owns', () => {
    const channels = channelMap()
    const cases: Array<[string, unknown[], string]> = [
      [IPC_CHANNEL.kanbanGetConfig, [], 'kanban:getConfig: expected 1 argument(s), got 0'],
      [IPC_CHANNEL.kanbanGetConfig, [42], 'kanban:getConfig arg[0] must be a string'],
      [IPC_CHANNEL.kanbanListBoard, [], 'kanban:listBoard: expected 1 argument(s), got 0'],
      [
        IPC_CHANNEL.kanbanListBoard,
        ['p1', 'extra'],
        'kanban:listBoard: expected 1 argument(s), got 2',
      ],
      [IPC_CHANNEL.kanbanSetConfig, ['p1'], 'kanban:setConfig: expected 2 argument(s), got 1'],
      [
        IPC_CHANNEL.kanbanSetConfig,
        [7, { adapterId: null, values: {} }],
        'kanban:setConfig arg[0] must be a string',
      ],
      [IPC_CHANNEL.kanbanSetConfig, ['p1', []], 'kanban:setConfig arg[1] must be an object'],
      [IPC_CHANNEL.kanbanTest, ['p1'], 'kanban:test: expected 2 argument(s), got 1'],
      [IPC_CHANNEL.kanbanTest, ['p1', { k: 1 }], 'kanban:test arg[1].k must be a string'],
      [
        IPC_CHANNEL.kanbanCreateItem,
        ['p1', { title: '' }],
        'kanban:createItem arg[1].title must be non-empty',
      ],
      [
        IPC_CHANNEL.kanbanCreateItem,
        ['p1', { title: 'x' }, 0],
        'kanban:createItem arg[2] must be a positive integer',
      ],
      [
        IPC_CHANNEL.kanbanCreateItem,
        ['p1', { title: 'x' }, 2, 'extra'],
        'kanban:createItem: expected 2 or 3 argument(s), got 4',
      ],
      [IPC_CHANNEL.kanbanBindLocalFile, [], 'kanban:bindLocalFile: expected 1 argument(s), got 0'],
      [
        IPC_CHANNEL.kanbanBindLocalFile,
        [''],
        'kanban:bindLocalFile requires a non-empty projectId',
      ],
      [IPC_CHANNEL.kanbanSkillPreview, [''], 'kanban:skillPreview requires a non-empty projectId'],
      [
        IPC_CHANNEL.kanbanSkillPreview,
        ['p1', 'extra'],
        'kanban:skillPreview: expected 1 argument(s), got 2',
      ],
      [IPC_CHANNEL.kanbanWriteSkill, ['p1'], 'kanban:writeSkill: expected 2 argument(s), got 1'],
      [
        IPC_CHANNEL.kanbanWriteSkill,
        ['', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'],
        'kanban:writeSkill requires a non-empty projectId',
      ],
      // The renderer never sends skill text: only the preview token (project-home 11-13).
      [
        IPC_CHANNEL.kanbanWriteSkill,
        ['p1', '# injected skill text'],
        'kanban:writeSkill requires a 64-character lowercase hex token',
      ],
      [
        IPC_CHANNEL.kanbanWriteSkill,
        ['p1', 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'],
        'kanban:writeSkill requires a 64-character lowercase hex token',
      ],
      [
        IPC_CHANNEL.kanbanWriteSkill,
        ['p1', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa0'],
        'kanban:writeSkill requires a 64-character lowercase hex token',
      ],
      [
        IPC_CHANNEL.kanbanWriteSkill,
        ['p1', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'extra'],
        'kanban:writeSkill: expected 2 argument(s), got 3',
      ],
      // updateItem keeps the item arity and the shared revision rule here; its
      // patch rules stay in the message table and the priority test.
      [
        IPC_CHANNEL.kanbanUpdateItem,
        ['p1', 'DEMO-1'],
        'kanban:updateItem: expected 3 or 4 argument(s), got 2',
      ],
      [
        IPC_CHANNEL.kanbanUpdateItem,
        ['p1', 'DEMO-1', 'stateRef'],
        'kanban:updateItem arg[2] must be an object',
      ],
      [
        IPC_CHANNEL.kanbanUpdateItem,
        ['p1', 'DEMO-1', { title: 'x' }, -1],
        'kanban:updateItem arg[3] must be a positive integer',
      ],
      [
        IPC_CHANNEL.kanbanUpdateItem,
        ['p1', 'DEMO-1', { title: 'x' }, 2, 'extra'],
        'kanban:updateItem: expected 3 or 4 argument(s), got 5',
      ],
      [
        IPC_CHANNEL.taskProgressGetBinding,
        [],
        'taskProgress:getBinding: expected 1 argument(s), got 0',
      ],
      [IPC_CHANNEL.taskProgressGetBinding, [42], 'taskProgress:getBinding arg[0] must be a string'],
      [
        IPC_CHANNEL.taskProgressTest,
        ['p1', 'demo'],
        'taskProgress:test: expected 3 argument(s), got 2',
      ],
      [IPC_CHANNEL.taskProgressTest, ['p1', null, {}], 'taskProgress:test arg[1] must be a string'],
      [
        IPC_CHANNEL.taskProgressTest,
        ['p1', 'C:/adapters/x', {}],
        'taskProgress:test arg[1] must be a kebab-case adapter id',
      ],
      [
        IPC_CHANNEL.taskProgressTest,
        ['p1', 'demo', { k: true }],
        'taskProgress:test arg[2].k must be a string',
      ],
      // saveBinding keeps its arity and adapter rule here; the values map has
      // message rows in the schema-label test above.
      [
        IPC_CHANNEL.taskProgressSaveBinding,
        ['p1', 'demo'],
        'taskProgress:saveBinding: expected 3 argument(s), got 2',
      ],
      [
        IPC_CHANNEL.taskProgressSaveBinding,
        ['p1', 7, {}],
        'taskProgress:saveBinding arg[1] must be a string',
      ],
      [
        IPC_CHANNEL.taskProgressSaveBinding,
        ['p1', '../evil', {}],
        'taskProgress:saveBinding arg[1] must be a kebab-case adapter id',
      ],
      [
        IPC_CHANNEL.taskProgressSaveBinding,
        ['p1', 'demo', []],
        'taskProgress:saveBinding arg[2] must be an object',
      ],
      [IPC_CHANNEL.taskProgressObserve, [], 'taskProgress:observe: expected 1 argument(s), got 0'],
      [
        IPC_CHANNEL.taskProgressObserve,
        ['p1'],
        'taskProgress:observe arg[0] must be an array of at most 1000 ids',
      ],
      [IPC_CHANNEL.taskProgressObserve, [[1]], 'taskProgress:observe arg[0][0] must be a string'],
      [
        IPC_CHANNEL.taskProgressObserve,
        [Array.from({ length: 1001 }, (_, index) => `p${index}`)],
        'taskProgress:observe arg[0] must be an array of at most 1000 ids',
      ],
      [IPC_CHANNEL.taskProgressGet, [], 'taskProgress:get: expected 1 argument(s), got 0'],
      [IPC_CHANNEL.taskProgressGet, [7], 'taskProgress:get arg[0] must be a string'],
      [IPC_CHANNEL.taskProgressRefresh, [], 'taskProgress:refresh: expected 1 argument(s), got 0'],
      [IPC_CHANNEL.taskProgressRefresh, [7], 'taskProgress:refresh arg[0] must be a string'],
    ]
    for (const [channel, payload, message] of cases) {
      expect(() => channels.get(channel)?.parse(payload), channel).toThrow(
        new ValidationError(message),
      )
    }
  })

  it('terminals:create does not start the project shell for an undelivered launch', () => {
    const services = fakeServices()
    vi.mocked(services.kanban.blocksProjectShell).mockReturnValue(true)
    const channels = new Map<string, ReturnType<typeof buildValidatedChannels>[number]>()
    for (const entry of buildValidatedChannels(services)) {
      channels.set(entry.channel, entry)
    }
    const create = channels.get('terminals:create')
    expect(() => create?.invoke(create.parse(['t1', hostPath('D:/code/demo')]))).toThrow(
      /Failed to start the terminal process/,
    )
    expect(services.terminals.create).not.toHaveBeenCalled()
  })

  it('state:get and state:set block access to secret-bearing keys', () => {
    const services = fakeServices()
    const channels = new Map(buildValidatedChannels(services).map((c) => [c.channel, c]))
    const stateGet = channels.get('state:get')
    const stateSet = channels.get('state:set')
    if (!stateGet || !stateSet) throw new Error('Missing state channels')

    // Protected secret keys throw ValidationError
    for (const key of [
      'project.kanbanConfig',
      'project.kanbanConfig:p1',
      'project.kanbanConfig:',
      // Written only through the validated taskProgress:* channels.
      'project.taskProgressAdapter:p1',
      'project.taskProgressConfig:p1',
      // Plugin settings carry encrypted secrets (plugin-system Data/API).
      'plugins.state',
      'project.plugins:p1',
    ]) {
      expect(() => stateGet.parse([key])).toThrow(/is a protected key/)
      expect(() => stateSet.parse([key, 'val'])).toThrow(/is a protected key/)
    }

    // Normal keys are accepted
    expect(stateGet.parse(['selection.projectId'])).toEqual(['selection.projectId'])
    expect(stateSet.parse(['selection.projectId', 'p1'])).toEqual(['selection.projectId', 'p1'])

    // Service is invoked for valid keys
    stateGet.invoke(stateGet.parse(['region.left.width']))
    expect(services.state.get).toHaveBeenCalledWith('region.left.width')

    stateSet.invoke(stateSet.parse(['region.left.width', '300']))
    expect(services.state.set).toHaveBeenCalledWith('region.left.width', '300')
  })
})
