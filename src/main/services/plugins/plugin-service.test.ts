import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { QUICK_NOTES_DIRECTORY_ENV } from '@shared/contracts/plugins-contract'
import { QUICK_NOTES_RPC_METHOD } from '@shared/contracts/quick-notes-contract'
import { AppError } from '@shared/ipc-error'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NotificationService } from '../notifications/notification-service'
import { PLUGIN_MAX_LINE_BYTES } from './plugin-connection'
import { PluginService, USAGE_TEST_BASE_URL_ENV } from './plugin-service'
import { buildStoredConfig, PLUGINS_STATE_KEY, projectPluginsKey } from './plugin-settings'
import {
  type FakeChild,
  type FakeSpawner,
  fakeSafeStorage,
  fakeSpawner,
  MemoryState,
  manifest,
  writeManifest,
} from './plugin-test-support'

const SCHEMA = [
  { key: 'every', label: 'Every', type: 'number', min: 2, max: 300, default: 5 },
  { key: 'token', label: 'Token', type: 'secret' },
  { key: 'source', label: 'Source', type: 'environment', default: 'local' },
]

const VIEW = {
  summary: { text: 'Sample 1', tone: 'ok' },
  sections: [
    {
      id: 'group',
      title: 'Group',
      actions: [{ id: 'all', label: 'All' }],
      items: [
        {
          id: 'one',
          title: 'One',
          actions: [{ id: 'go', label: 'Go' }],
          badges: [{ label: '80', href: 'http://localhost:80' }],
        },
      ],
    },
  ],
}

/** Lets stream and promise callbacks run; stream events use process.nextTick. */
async function settle(): Promise<void> {
  for (let i = 0; i < 10; i++) await new Promise<void>((resolve) => process.nextTick(resolve))
}

let root: string
let spawner: FakeSpawner
let state: MemoryState
let service: PluginService
let notifications: NotificationService
let openExternal: ReturnType<typeof vi.fn<(url: string) => Promise<void>>>

function create(
  options: {
    platform?: NodeJS.Platform
    distributions?: string[]
    quickNotes?: boolean
    packaged?: boolean
    activeProjectId?: string
    log?: (message: string) => void
  } = {},
): PluginService {
  service = new PluginService({
    state,
    userPluginsDir: join(root, 'user'),
    bundledDirectories: [join(root, 'bundled', options.quickNotes ? 'quick-notes' : 'sample')],
    quickNotesDirectory: options.quickNotes ? join(root, 'notes-profile') : undefined,
    safeStorage: fakeSafeStorage,
    host: { name: 'NeKode', version: '9.9.9' },
    notifications,
    openExternal,
    listWslDistributions: async () => options.distributions ?? [],
    platform: options.platform ?? 'linux',
    packaged: options.packaged,
    spawn: spawner.spawn,
    killTree: spawner.killTree,
    activeProjectId: options.activeProjectId,
    log: options.log ?? (() => undefined),
  })
  return service
}

function plugin(): FakeChild {
  const child = spawner.children.filter((c) => c.options.stdio?.[0] === 'pipe').at(-1)
  if (!child) throw new Error('no plugin process')
  return child
}

function info() {
  const found = service.list().find((p) => p.id === 'sample')
  if (!found) throw new Error('sample not listed')
  return found
}

async function startRunning(): Promise<FakeChild> {
  create().startAll()
  await settle()
  const child = plugin()
  child.answer('initialize', { apiVersion: 1 })
  await settle()
  return child
}

beforeEach(() => {
  vi.useFakeTimers()
  root = mkdtempSync(join(tmpdir(), 'nekode-plugin-service-'))
  writeManifest(join(root, 'bundled', 'sample'), manifest({ configSchema: SCHEMA }))
  spawner = fakeSpawner()
  state = new MemoryState()
  notifications = new NotificationService()
  state.set(PLUGINS_STATE_KEY, JSON.stringify({ sample: { enabled: true } }))
  openExternal = vi.fn(async (_url: string) => undefined)
})

afterEach(() => {
  vi.useRealTimers()
  rmSync(root, { recursive: true, force: true })
})

describe('lifecycle', () => {
  it('authorizes collection actions only for the current visible bundled Quick notes instance', async () => {
    writeManifest(
      join(root, 'bundled', 'quick-notes'),
      manifest({ id: 'quick-notes', apiVersion: 2 }),
    )
    state.set(PLUGINS_STATE_KEY, JSON.stringify({ 'quick-notes': { enabled: true } }))
    create({ quickNotes: true }).startAll()
    await settle()
    const child = plugin()
    const action = { kind: 'list', offset: 0 } as const

    await expect(service.quickNotes('', action)).rejects.toMatchObject({ code: 'conflict' })
    child.answer('initialize', { apiVersion: 2 })
    await settle()
    const instanceId = service.list()[0].quickNotesInstanceId
    expect(instanceId).toBeTruthy()

    await expect(service.quickNotes('old-instance', action)).rejects.toMatchObject({
      code: 'conflict',
    })
    await expect(
      service.quickNotes(instanceId ?? '', { ...action, offset: -1 }),
    ).rejects.toMatchObject({
      code: 'validation',
    })
    expect(child.methods()).not.toContain(QUICK_NOTES_RPC_METHOD)

    const badResult = service.quickNotes(instanceId ?? '', action)
    expect(child.received.at(-1)).toMatchObject({ method: QUICK_NOTES_RPC_METHOD, params: action })
    child.answer(QUICK_NOTES_RPC_METHOD, { kind: 'list', notes: [], hasMore: true })
    await expect(badResult).rejects.toMatchObject({ code: 'protocol' })

    const result = { kind: 'list', notes: [], hasMore: false }
    const allowed = service.quickNotes(instanceId ?? '', action)
    child.answer(QUICK_NOTES_RPC_METHOD, result)
    await expect(allowed).resolves.toEqual(result)

    service.saveSlots('quick-notes', [])
    await expect(service.quickNotes(instanceId ?? '', action)).rejects.toMatchObject({
      code: 'conflict',
    })
    expect(child.methods().filter((method) => method === QUICK_NOTES_RPC_METHOD)).toHaveLength(2)
  })

  it('keeps the collection capability and storage directory away from a user override', async () => {
    const quickNotes = manifest({ id: 'quick-notes', apiVersion: 2 })
    writeManifest(join(root, 'bundled', 'quick-notes'), quickNotes)
    writeManifest(join(root, 'user', 'override'), quickNotes)
    create({ quickNotes: true }).startAll()
    await service.setEnabled('quick-notes', true)
    await settle()
    const child = plugin()
    child.answer('initialize', { apiVersion: 2 })
    await settle()

    const [override] = service.list()
    expect(override).toMatchObject({ source: 'overridesBundled', status: 'running' })
    expect(override.quickNotesInstanceId).toBeUndefined()
    expect(child.options.env?.[QUICK_NOTES_DIRECTORY_ENV]).toBeUndefined()
    await expect(service.quickNotes('', { kind: 'list', offset: 0 })).rejects.toMatchObject({
      code: 'conflict',
    })
    expect(child.methods()).not.toContain(QUICK_NOTES_RPC_METHOD)
  })

  it('negotiates API 2, validates editor actions and binds them to the live instance', async () => {
    writeManifest(join(root, 'bundled', 'sample'), manifest({ apiVersion: 2 }))
    create().startAll()
    await settle()
    const child = plugin()
    expect(child.received[0]).toMatchObject({ method: 'initialize', params: { apiVersion: 2 } })
    child.answer('initialize', { apiVersion: 2 })
    const value = { text: '', revision: 0 }
    const editor = { id: 'note', label: 'Note', saveActionId: 'save', ...value }
    child.send({ method: 'view/update', params: { view: { sections: [], editor } } })
    await settle()
    const instanceId = info().editorInstanceId
    expect(info().view?.editor).toEqual(editor)
    expect(instanceId).toBeTruthy()
    const save = {
      kind: 'save',
      instanceId: instanceId ?? '',
      text: 'a note',
      revision: 0,
    } as const
    await expect(service.invokeAction('sample', 'save', 'note')).rejects.toMatchObject({
      code: 'validation',
    })
    await expect(service.invokeAction('sample', 'forged', 'note', save)).rejects.toMatchObject({
      code: 'conflict',
    })
    await expect(
      service.invokeAction('sample', 'save', 'note', { ...save, instanceId: 'old-instance' }),
    ).rejects.toMatchObject({ code: 'conflict' })
    await expect(
      service.invokeAction('sample', 'save', 'note', { ...save, revision: -1 }),
    ).rejects.toMatchObject({ code: 'validation' })
    expect(child.methods()).not.toContain('action/invoke')
    const call = service.invokeAction('sample', 'save', 'note', save)
    expect(child.received.at(-1)?.params).toEqual({
      actionId: 'save',
      targetId: 'note',
      editor: { kind: 'save', text: 'a note', revision: 0 },
    })
    child.answer('action/invoke', { text: 'a note', revision: 1 })
    await expect(call).resolves.toEqual({ text: 'a note', revision: 1 })
  })

  it.each([
    { settings: 'no saved settings', saved: null },
    { settings: 'saved display settings', saved: { sample: { slots: ['tab'] } } },
  ])('keeps bundled and user plugins disabled with $settings', async ({ saved }) => {
    if (saved === null) state.delete(PLUGINS_STATE_KEY)
    else state.set(PLUGINS_STATE_KEY, JSON.stringify(saved))
    writeManifest(join(root, 'user', 'other'), manifest({ id: 'other', name: 'Other' }))

    create().startAll()
    await settle()

    expect(info()).toMatchObject({ source: 'bundled', status: 'disabled', enabled: false })
    expect(service.list().find((p) => p.id === 'other')).toMatchObject({
      source: 'user',
      status: 'disabled',
      enabled: false,
    })
    expect(spawner.children).toHaveLength(0)
  })

  it('starts an enabled bundled plugin with the initialize handshake', async () => {
    const child = await startRunning()
    expect(child.command).toBe(process.execPath)
    expect(child.options.env?.ELECTRON_RUN_AS_NODE).toBe('1')
    expect(child.options.shell).toBe(false)
    expect(child.received[0]).toMatchObject({
      method: 'initialize',
      params: {
        apiVersion: 1,
        host: { name: 'NeKode', version: '9.9.9', platform: 'linux' },
        config: { every: 5, source: 'local' },
        visible: false,
      },
    })
    expect(child.methods()).toEqual(['initialize', 'initialized'])
    expect(info()).toMatchObject({
      status: 'running',
      enabled: true,
      source: 'bundled',
      displaySlots: ['titleBar'],
    })
  })

  // usage-quota spec NEKODE-211 P10, plugin-system rule 9. Each case sets one name, because a
  // Windows test host treats both spellings as one variable.
  it.each([
    ['an unpackaged build passes it unchanged', 'linux', false, USAGE_TEST_BASE_URL_ENV, true],
    ['a packaged build removes it', 'linux', true, USAGE_TEST_BASE_URL_ENV, false],
    [
      'a packaged Windows build removes a case variant',
      'win32',
      true,
      'Nekode_Usage_Test_Base_Url',
      false,
    ],
  ] as const)('the usage test seam: %s', async (_name, platform, packaged, name, kept) => {
    const previous = process.env[name]
    process.env[name] = 'http://127.0.0.1:9'
    try {
      create({ platform, packaged }).startAll()
      await settle()
      const env = plugin().options.env ?? {}
      const seam = Object.entries(env).filter(
        ([key]) => key.toUpperCase() === USAGE_TEST_BASE_URL_ENV,
      )
      expect(seam).toEqual(kept ? [[name, 'http://127.0.0.1:9']] : [])
      expect(env.PATH ?? env.Path).toBeDefined()
    } finally {
      if (previous === undefined) delete process.env[name]
      else process.env[name] = previous
    }
  })

  it('treats a different apiVersion in the answer as a protocol error', async () => {
    create().startAll()
    await settle()
    plugin().answer('initialize', { apiVersion: 2 })
    await settle()
    expect(info().status).toBe('error')
    expect(info().error).toContain('initialize answered apiVersion 2')
    expect(plugin().killed).toBe(true)
  })

  it('restarts after a missed initialize deadline', async () => {
    create().startAll()
    await settle()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(info().status).toBe('error')
    expect(info().error).toContain('did not answer initialize within 10 s')
    expect(spawner.children).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1000)
    expect(spawner.children).toHaveLength(2)
  })

  it('backs off 1, 2, 4, 8 s and stops as Crashed after 5 crashes until Restart', async () => {
    spawner.onSpawn = (child) => process.nextTick(() => child.exit(1))
    create().startAll()
    await settle()
    for (const delay of [1000, 2000, 4000, 8000]) {
      const before = spawner.children.length
      await vi.advanceTimersByTimeAsync(delay - 1)
      expect(spawner.children).toHaveLength(before)
      await vi.advanceTimersByTimeAsync(1)
      await settle()
      expect(spawner.children).toHaveLength(before + 1)
    }
    expect(info().status).toBe('crashed')
    expect(info().error).toContain('Stopped after 5 crashes')
    await vi.advanceTimersByTimeAsync(120_000)
    expect(spawner.children).toHaveLength(5)
    spawner.onSpawn = undefined
    await service.restart('sample')
    await settle()
    expect(spawner.children).toHaveLength(6)
    expect(info().status).toBe('starting')
  })

  it('resets the crash counter after 5 minutes of running', async () => {
    const first = await startRunning()
    first.exit(1)
    await settle()
    await vi.advanceTimersByTimeAsync(1000)
    await settle()
    // Second crash without a reset: the next delay is 2 s.
    plugin().exit(1)
    await settle()
    await vi.advanceTimersByTimeAsync(1000)
    expect(spawner.children).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(1000)
    await settle()
    expect(spawner.children).toHaveLength(3)
    // A healthy 5-minute run resets the counter: the next delay is 1 s again.
    plugin().answer('initialize', { apiVersion: 1 })
    await settle()
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    plugin().exit(1)
    await settle()
    await vi.advanceTimersByTimeAsync(1000)
    await settle()
    expect(spawner.children).toHaveLength(4)
  })

  it.each([
    ['invalid JSON', (child: FakeChild) => child.raw('not json\n'), 'invalid JSON'],
    [
      'an overlong line',
      (child: FakeChild) => child.raw('x'.repeat(PLUGIN_MAX_LINE_BYTES + 1)),
      '1 MiB',
    ],
    [
      'a non JSON-RPC message',
      (child: FakeChild) => child.raw('{"id":1,"result":{}}\n'),
      'not JSON-RPC 2.0',
    ],
    [
      'view/update before initialize completes',
      (child: FakeChild) => child.send({ method: 'view/update', params: { view: VIEW } }),
      'before initialize',
    ],
  ])('crashes on %s', async (_name, act, message) => {
    create().startAll()
    await settle()
    act(plugin())
    await settle()
    expect(info().status).toBe('error')
    expect(info().error).toContain(message)
    expect(plugin().killed).toBe(true)
  })

  it('stops on disable: shutdown, exit, then kill after the grace period', async () => {
    const child = await startRunning()
    const stopped = service.setEnabled('sample', false)
    await settle()
    expect(child.methods().slice(-1)).toEqual(['shutdown'])
    child.answer('shutdown')
    await settle()
    expect(child.methods().slice(-1)).toEqual(['exit'])
    await vi.advanceTimersByTimeAsync(2000)
    await stopped
    expect(child.killed).toBe(true)
    expect(info()).toMatchObject({ status: 'disabled', enabled: false, view: null })
    expect(JSON.parse(state.get(PLUGINS_STATE_KEY) as string)).toEqual({
      sample: { enabled: false },
    })
  })

  it('settles app quit for a plugin that never answers shutdown', async () => {
    const child = await startRunning()
    let done = false
    void service.shutdown().then(() => {
      done = true
    })
    await vi.advanceTimersByTimeAsync(3999)
    expect(done).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    await settle()
    expect(done).toBe(true)
    expect(child.killed).toBe(true)
    expect(spawner.children).toHaveLength(1)
  })

  it('notifies visibility changes without restarting', async () => {
    const child = await startRunning()
    service.setVisible(true)
    service.setVisible(true)
    await settle()
    expect(child.received.filter((m) => m.method === 'visibility/changed')).toEqual([
      { jsonrpc: '2.0', method: 'visibility/changed', params: { visible: true } },
    ])
  })

  it('sends a visibility change that happened while initialize was in flight', async () => {
    create().startAll()
    await settle()
    const child = plugin()
    service.setVisible(true)
    await settle()
    expect(child.methods()).toEqual(['initialize'])
    child.answer('initialize', { apiVersion: 1 })
    await settle()
    expect(child.received.slice(1)).toEqual([
      { jsonrpc: '2.0', method: 'initialized' },
      { jsonrpc: '2.0', method: 'visibility/changed', params: { visible: true } },
    ])
  })

  it('shows corrupt stored settings as a plugin error instead of failing app start', async () => {
    state.set(PLUGINS_STATE_KEY, '{not json')
    expect(() => create().startAll()).not.toThrow()
    await settle()
    expect(spawner.children).toHaveLength(0)
    expect(info()).toMatchObject({
      status: 'error',
      error: expect.stringContaining('Stored plugin settings are corrupt'),
      view: null,
    })
  })
})

describe('views and status', () => {
  it('accepts a view update in the same stdout chunk as the initialize answer', async () => {
    create().startAll()
    await settle()
    const child = plugin()
    const request = child.received.find((m) => m.method === 'initialize')
    child.raw(
      `${JSON.stringify({ jsonrpc: '2.0', id: request?.id, result: { apiVersion: 1 } })}\n` +
        `${JSON.stringify({ jsonrpc: '2.0', method: 'view/update', params: { view: VIEW } })}\n`,
    )
    await settle()
    expect(info()).toMatchObject({ status: 'running', error: null })
    expect(info().view?.summary?.text).toBe('Sample 1')
    expect(child.killed).toBe(false)
  })

  it('keeps the last valid view when an update is invalid', async () => {
    const child = await startRunning()
    child.send({ method: 'view/update', params: { view: VIEW } })
    await settle()
    expect(info().view?.summary?.text).toBe('Sample 1')
    child.send({
      method: 'view/update',
      params: { view: { ...VIEW, summary: { text: 'x', tone: 'blue' } } },
    })
    await settle()
    expect(info().view?.summary?.text).toBe('Sample 1')
    expect(info()).toMatchObject({
      status: 'error',
      error: expect.stringContaining('Invalid view: summary.tone'),
    })
    child.send({ method: 'view/update', params: { view: VIEW } })
    await settle()
    expect(info()).toMatchObject({ status: 'running', error: null })
  })

  it('shows and clears a plugin-reported error', async () => {
    const child = await startRunning()
    child.send({ method: 'status/error', params: { message: 'Set either context or host' } })
    await settle()
    expect(info()).toMatchObject({ status: 'error', error: 'Set either context or host' })
    child.send({ method: 'status/error', params: { message: null } })
    await settle()
    expect(info()).toMatchObject({ status: 'running', error: null })
  })

  it('publishes changes to subscribers', async () => {
    create()
    const events: string[] = []
    service.onChanged((event) => events.push(event.plugins[0]?.status ?? 'none'))
    service.startAll()
    await settle()
    plugin().answer('initialize', { apiVersion: 1 })
    await settle()
    expect(events).toContain('starting')
    expect(events.at(-1)).toBe('running')
  })
})

describe('actions and links', () => {
  async function withView(): Promise<FakeChild> {
    const child = await startRunning()
    child.send({ method: 'view/update', params: { view: VIEW } })
    await settle()
    return child
  }

  it('rejects an action that is not in the current view without contacting the plugin', async () => {
    const child = await withView()
    await expect(service.invokeAction('sample', 'go', 'group')).rejects.toMatchObject({
      code: 'validation',
    })
    await expect(service.invokeAction('sample', 'nope', 'one')).rejects.toMatchObject({
      code: 'validation',
    })
    expect(child.methods()).not.toContain('action/invoke')
  })

  it('sends one request for repeated activation and resolves on success', async () => {
    const child = await withView()
    const first = service.invokeAction('sample', 'go', 'one')
    const second = service.invokeAction('sample', 'go', 'one')
    await settle()
    expect(child.received.filter((m) => m.method === 'action/invoke')).toHaveLength(1)
    expect(child.received.at(-1)).toMatchObject({ params: { actionId: 'go', targetId: 'one' } })
    child.answer('action/invoke')
    await expect(first).resolves.toBeUndefined()
    await expect(second).resolves.toBeUndefined()
    // In-flight state is cleared: the next activation sends a new request.
    void service.invokeAction('sample', 'go', 'one')
    await settle()
    expect(child.received.filter((m) => m.method === 'action/invoke')).toHaveLength(2)
  })

  it('returns the plugin error message, shortened to 200 characters', async () => {
    const child = await withView()
    const call = service.invokeAction('sample', 'all', 'group')
    await settle()
    const request = child.received.at(-1) as { id: number }
    child.send({ id: request.id, error: { code: -32000, message: 'x'.repeat(300) } })
    const error = (await call.catch((e: unknown) => e)) as AppError
    expect(error).toBeInstanceOf(AppError)
    expect(error.message).toHaveLength(200)
  })

  it('fails an action after 60 s and ignores the late answer', async () => {
    const child = await withView()
    const call = service.invokeAction('sample', 'go', 'one').catch((e: unknown) => e)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(await call).toMatchObject({ code: 'timeout' })
    child.answer('action/invoke')
    await settle()
    expect(info().status).toBe('running')
  })

  it('fails pending actions when the plugin exits', async () => {
    const child = await withView()
    const call = service.invokeAction('sample', 'go', 'one').catch((e: unknown) => e)
    await settle()
    child.exit(1)
    expect(await call).toMatchObject({ code: 'protocol' })
    expect(info().view).toBeNull()
  })

  it('opens only links of the current view', async () => {
    await withView()
    await service.openLink('sample', 'http://localhost:80')
    expect(openExternal).toHaveBeenCalledWith('http://localhost:80')
    await expect(service.openLink('sample', 'http://evil.example')).rejects.toMatchObject({
      code: 'validation',
    })
  })
})

describe('settings', () => {
  it('rejects an invalid value on its field and keeps the previous value', async () => {
    await startRunning()
    service.saveConfig('sample', { every: 10 })
    expect(() => service.saveConfig('sample', { every: 1 })).toThrowError(
      expect.objectContaining({ code: 'validation', detail: 'every' }),
    )
    expect(info().config).toEqual({ every: 10 })
  })

  it('collects validation errors for every invalid field and keeps previous values (settings-plugins.save)', async () => {
    await startRunning()
    service.saveConfig('sample', { every: 10, source: 'local' })
    expect(() =>
      service.saveConfig('sample', { every: 1, source: 'invalid-env', token: 'x'.repeat(10001) }),
    ).toThrowError(
      expect.objectContaining({
        code: 'validation',
        detail: 'every',
        data: {
          every: 'Every must be from 2 to 300.',
          token: 'Token must be at most 10000 characters.',
          source: 'Source must be "local" or "wsl:<distribution>".',
        },
      }),
    )
    expect(info().config).toEqual({ every: 10, source: 'local' })
  })

  it('reports config error instead of required validation error when encryption is unavailable for a required secret', () => {
    expect(() =>
      buildStoredConfig(
        [{ key: 'token', label: 'Token', type: 'secret', required: true }],
        { token: 'secret-value' },
        {},
        { isEncryptionAvailable: () => false, encryptString: vi.fn(), decryptString: vi.fn() },
        'plugins:saveConfig',
      ),
    ).toThrowError(
      expect.objectContaining({
        code: 'config',
        detail: 'token',
        message: 'Secret encryption is unavailable. The setting was not saved.',
      }),
    )
  })

  it('encrypts secrets, masks them for the renderer and sends them decrypted to the plugin', async () => {
    const child = await startRunning()
    service.saveConfig('sample', { token: 's3cret', every: 7 })
    const stored = JSON.parse(state.get(PLUGINS_STATE_KEY) as string).sample.config
    expect(stored.token).toMatch(/^encrypted:/)
    expect(stored.token).not.toContain('s3cret')
    expect(info()).toMatchObject({ config: { every: 7 }, secretsSet: ['token'] })
    expect(JSON.stringify(service.list())).not.toContain('s3cret')
    await settle()
    expect(child.received.at(-1)).toMatchObject({
      method: 'config/changed',
      params: { config: { every: 7, token: 's3cret', source: 'local' } },
    })
    // Omitted secret keeps the stored value; null clears it.
    service.saveConfig('sample', { every: 8 })
    expect(info().secretsSet).toEqual(['token'])
    service.saveConfig('sample', { every: 8, token: null })
    expect(info().secretsSet).toEqual([])
  })

  it('does not send config/changed when the effective configuration is unchanged', async () => {
    const child = await startRunning()
    service.saveConfig('sample', { every: 5 })
    await settle()
    expect(child.methods()).not.toContain('config/changed')
  })

  it('drops fields the manifest no longer declares on the next save', async () => {
    state.set(
      PLUGINS_STATE_KEY,
      JSON.stringify({ sample: { enabled: true, config: { removed: 'x', every: 9 } } }),
    )
    await startRunning()
    service.saveConfig('sample', { every: 9 })
    expect(JSON.parse(state.get(PLUGINS_STATE_KEY) as string).sample.config).toEqual({ every: 9 })
  })

  it('saves Display in without a restart and starts from defaultSlots', async () => {
    const child = await startRunning()
    expect(info().displaySlots).toEqual(['titleBar'])
    const changed = vi.fn()
    service.onChanged(changed)
    service.saveSlots('sample', ['tab', 'titleBar'])
    expect(info().displaySlots).toEqual(['tab', 'titleBar'])
    expect(changed).toHaveBeenCalledTimes(1)
    expect(JSON.parse(state.get(PLUGINS_STATE_KEY) as string).sample.slots).toEqual([
      'tab',
      'titleBar',
    ])
    service.saveSlots('sample', [])
    expect(info().displaySlots).toEqual([])
    await settle()
    expect(spawner.children.filter((c) => c.options.stdio?.[0] === 'pipe')).toHaveLength(1)
    expect(child.methods()).not.toContain('shutdown')
    expect(info().status).toBe('running')
  })

  it('rejects a slot the manifest does not offer and keeps the previous choice', async () => {
    await startRunning()
    expect(() => service.saveSlots('sample', ['rightPanel'])).toThrowError(
      expect.objectContaining({
        code: 'validation',
        message: expect.stringContaining('Right panel'),
      }),
    )
    expect(info().displaySlots).toEqual(['titleBar'])
  })

  it('ignores a stored slot the manifest no longer offers', async () => {
    writeManifest(
      join(root, 'bundled', 'sample'),
      manifest({ configSchema: SCHEMA, slots: ['titleBar', 'rightPanel'] }),
    )
    state.set(
      PLUGINS_STATE_KEY,
      JSON.stringify({ sample: { enabled: true, slots: ['tab', 'rightPanel'] } }),
    )
    await startRunning()
    expect(info().displaySlots).toEqual(['rightPanel'])
    expect(info().status).toBe('running')
  })

  it('rejects unknown setting keys', async () => {
    await startRunning()
    expect(() => service.saveConfig('sample', { nope: 1 })).toThrowError(
      expect.objectContaining({ code: 'validation', detail: 'nope' }),
    )
  })

  it('offers local only on Linux and local plus WSL distributions on Windows', async () => {
    expect(await create().environmentOptions()).toEqual([
      { value: 'local', label: 'This computer' },
    ])
    expect(
      await create({ platform: 'win32', distributions: ['Ubuntu'] }).environmentOptions(),
    ).toEqual([
      { value: 'local', label: 'Windows' },
      { value: 'wsl:Ubuntu', label: 'WSL: Ubuntu' },
    ])
  })
})

describe('host/exec', () => {
  it('answers invalid params with a JSON-RPC error', async () => {
    const child = await startRunning()
    child.send({
      id: 7,
      method: 'host/exec',
      params: { environment: 'local', command: 'x', args: [], timeoutMs: 5 },
    })
    await settle()
    expect(child.received.at(-1)).toMatchObject({ id: 7, error: { code: -32602 } })
  })

  it('runs a local command and returns its output', async () => {
    const child = await startRunning()
    spawner.onSpawn = (exec) => {
      process.nextTick(() => {
        exec.stdout.write('out')
        exec.stderr.write('err')
        process.nextTick(() => exec.exit(3))
      })
    }
    child.send({
      id: 8,
      method: 'host/exec',
      params: { environment: 'local', command: 'docker', args: ['ps'], timeoutMs: 1000 },
    })
    await settle()
    await settle()
    const exec = spawner.children.at(-1) as FakeChild
    expect([exec.command, exec.args, exec.options.shell]).toEqual(['docker', ['ps'], false])
    expect(child.received.at(-1)).toMatchObject({
      id: 8,
      result: { exitCode: 3, stdout: 'out', stderr: 'err' },
    })
  })
})

// docs/features/notifications/spec.md rules 14-18 and 20-21.
describe('notification/show (host API 4)', () => {
  function writeSample(overrides: Record<string, unknown> = {}): void {
    writeManifest(
      join(root, 'bundled', 'sample'),
      manifest({ apiVersion: 4, configSchema: SCHEMA, ...overrides }),
    )
  }

  async function startApi(
    apiVersion: number,
    options: Parameters<typeof create>[0] = {},
  ): Promise<FakeChild> {
    create(options).startAll()
    await settle()
    const child = plugin()
    child.answer('initialize', { apiVersion })
    await settle()
    return child
  }

  async function show(child: FakeChild, params: unknown): Promise<void> {
    child.send({ method: 'notification/show', params })
    await settle()
  }

  function shown() {
    return notifications.list().notifications.map(({ kind, title, message, source }) => ({
      kind,
      title,
      message,
      source,
    }))
  }

  function encrypted(value: string): string {
    return `encrypted:${fakeSafeStorage.encryptString(value).toString('base64')}`
  }

  it('stores a trimmed, truncated notification titled with the plugin name', async () => {
    writeSample()
    const child = await startApi(4)
    await show(child, { kind: 'success', message: '  Build finished  ' })
    await show(child, { kind: 'error', message: 'x'.repeat(301) })
    expect(shown()).toEqual([
      {
        kind: 'success',
        title: 'Sample',
        message: 'Build finished',
        source: { type: 'plugin', pluginId: 'sample' },
      },
      {
        kind: 'error',
        title: 'Sample',
        message: `${'x'.repeat(299)}…`,
        source: { type: 'plugin', pluginId: 'sample' },
      },
    ])
    expect(info().status).toBe('running')
    expect(child.killed).toBe(false)

    // Rule 18: a disabled plugin's notifications stay with their title.
    const stopped = service.setEnabled('sample', false)
    await vi.advanceTimersByTimeAsync(5000)
    await stopped
    expect(info().status).toBe('disabled')
    expect(shown().map((n) => n.title)).toEqual(['Sample', 'Sample'])
  })

  it.each([1, 2, 3])('is an unknown notification protocol error for API %i', async (api) => {
    writeSample({ apiVersion: api })
    const child = await startApi(api)
    await show(child, { kind: 'info', message: 'Hello' })
    expect(info().status).toBe('error')
    expect(info().error).toContain('unknown notification notification/show')
    expect(child.killed).toBe(true)
    expect(shown()).toEqual([])
  })

  it('is a protocol error before initialize completes', async () => {
    writeSample()
    create().startAll()
    await settle()
    await show(plugin(), { kind: 'info', message: 'Hello' })
    expect(info().error).toContain('notification/show before initialize completed')
    expect(plugin().killed).toBe(true)
    expect(shown()).toEqual([])
  })

  it.each([
    ['missing params', undefined, 'params must be an object'],
    ['array params', [], 'params must be an object'],
    ['an unknown field', { kind: 'info', message: 'Hi', title: 'Spoof' }, 'unknown field "title"'],
    ['a missing kind', { message: 'Hi' }, 'kind must be info, success or error'],
    ['an unknown kind', { kind: 'warning', message: 'Hi' }, 'kind must be info, success or error'],
    ['a non-string message', { kind: 'info', message: 42 }, 'message must be a string'],
    ['a missing message', { kind: 'info' }, 'message must be a string'],
    ['an empty message after trimming', { kind: 'info', message: ' \n\t ' }, 'must not be empty'],
  ])('is a protocol error with %s', async (_name, params, message) => {
    writeSample()
    const child = await startApi(4)
    await show(child, params)
    expect(info().status).toBe('error')
    expect(info().error).toContain(message)
    expect(child.killed).toBe(true)
    expect(shown()).toEqual([])
  })

  it('redacts global and active-project secret values of at least 4 characters', async () => {
    writeSample({
      projectScoped: true,
      configSchema: [
        { key: 'token', label: 'Token', type: 'secret', projectOverridable: true },
        { key: 'pin', label: 'PIN', type: 'secret' },
        { key: 'name', label: 'Name', type: 'text', default: 'visible-name' },
      ],
    })
    state.set(
      PLUGINS_STATE_KEY,
      JSON.stringify({
        sample: {
          enabled: true,
          config: { token: encrypted('global-secret'), pin: encrypted('123') },
        },
      }),
    )
    state.set(
      projectPluginsKey('p1'),
      JSON.stringify({ sample: { config: { token: encrypted('project-secret-long') } } }),
    )
    const child = await startApi(4, { activeProjectId: 'p1' })
    await show(child, {
      kind: 'error',
      message: 'g=global-secret p=project-secret-long again=global-secret pin=123 visible-name',
    })
    expect(shown()[0].message).toBe('g=*** p=*** again=*** pin=123 visible-name')
  })

  it('still redacts a secret sent to the plugin after the user saves a new one', async () => {
    writeSample()
    state.set(
      PLUGINS_STATE_KEY,
      JSON.stringify({ sample: { enabled: true, config: { token: encrypted('old-token-1') } } }),
    )
    const child = await startApi(4)
    service.saveConfig('sample', { token: 'new-token-2' })
    await settle()
    expect(child.received.at(-1)).toMatchObject({
      method: 'config/changed',
      params: { config: { token: 'new-token-2' } },
    })
    await show(child, { kind: 'error', message: 'old=old-token-1 new=new-token-2' })
    expect(shown()[0].message).toBe('old=*** new=***')
  })

  it('still redacts the previous project override secret after a project switch', async () => {
    writeSample({
      projectScoped: true,
      configSchema: [{ key: 'token', label: 'Token', type: 'secret', projectOverridable: true }],
    })
    state.set(
      projectPluginsKey('p1'),
      JSON.stringify({ sample: { config: { token: encrypted('p1-override') } } }),
    )
    state.set(
      projectPluginsKey('p2'),
      JSON.stringify({ sample: { config: { token: encrypted('p2-override') } } }),
    )
    const child = await startApi(4, { activeProjectId: 'p1' })
    service.setActiveProject('p2')
    await settle()
    expect(child.received.at(-1)).toMatchObject({
      method: 'config/changed',
      params: { config: { token: 'p2-override' } },
    })
    await show(child, { kind: 'error', message: 'a=p1-override b=p2-override' })
    expect(shown()[0].message).toBe('a=*** b=***')
  })

  it('replaces a secret that overlaps itself with one mask', async () => {
    writeSample({ configSchema: [{ key: 'token', label: 'Token', type: 'secret' }] })
    state.set(
      PLUGINS_STATE_KEY,
      JSON.stringify({ sample: { enabled: true, config: { token: encrypted('aaaa') } } }),
    )
    const child = await startApi(4)
    await show(child, { kind: 'error', message: 'before aaaaaa after' })
    expect(shown()[0].message).toBe('before *** after')
  })

  it('stops redacting secrets that were not sent to the new process after a crash restart', async () => {
    writeSample()
    state.set(
      PLUGINS_STATE_KEY,
      JSON.stringify({ sample: { enabled: true, config: { token: encrypted('old-token-1') } } }),
    )
    const first = await startApi(4)
    service.saveConfig('sample', { token: 'new-token-2' })
    await settle()
    await show(first, { kind: 'error', message: 'old=old-token-1 new=new-token-2' })
    expect(shown()[0].message).toBe('old=*** new=***')

    first.exit(1)
    await settle()
    await vi.advanceTimersByTimeAsync(1000)
    await settle()
    const second = plugin()
    expect(second).not.toBe(first)
    expect(second.received[0]).toMatchObject({
      method: 'initialize',
      params: { config: { token: 'new-token-2' } },
    })
    second.answer('initialize', { apiVersion: 4 })
    await settle()
    expect(info().status).toBe('running')

    await show(second, { kind: 'error', message: 'old=old-token-1 new=new-token-2' })
    expect(shown().map((notification) => notification.message)).toEqual([
      'old=*** new=***',
      'old=old-token-1 new=***',
    ])
  })

  it.each([
    ['overlapping', 'abcdef', 'cdefgh', 'x abcdefgh y', 'x *** y'],
    ['nested', 'abcd', 'abcdef', 'x abcdef y abcd', 'x *** y ***'],
    ['adjacent', 'abcd', 'efgh', 'abcdefgh!', '***!'],
  ])('replaces %s secrets with one mask', async (_name, first, second, message, expected) => {
    writeSample({
      configSchema: [
        { key: 'a', label: 'A', type: 'secret' },
        { key: 'b', label: 'B', type: 'secret' },
      ],
    })
    state.set(
      PLUGINS_STATE_KEY,
      JSON.stringify({
        sample: { enabled: true, config: { a: encrypted(first), b: encrypted(second) } },
      }),
    )
    const child = await startApi(4)
    await show(child, { kind: 'error', message })
    expect(shown()[0].message).toBe(expected)
  })

  it('ignores a project override of a secret field that is not projectOverridable', async () => {
    writeSample({
      projectScoped: true,
      configSchema: [{ key: 'pin', label: 'PIN', type: 'secret' }],
    })
    state.set(
      PLUGINS_STATE_KEY,
      JSON.stringify({ sample: { enabled: true, config: { pin: encrypted('global-pin') } } }),
    )
    state.set(
      projectPluginsKey('p1'),
      JSON.stringify({ sample: { config: { pin: encrypted('override-pin') } } }),
    )
    const child = await startApi(4, { activeProjectId: 'p1' })
    await show(child, { kind: 'error', message: 'g=global-pin o=override-pin' })
    expect(shown()[0].message).toBe('g=*** o=override-pin')
  })

  it('drops and logs a notification whose secrets cannot be read, without a protocol error', async () => {
    writeSample()
    const log = vi.fn<(message: string) => void>()
    const child = await startApi(4, { log })
    state.set(PLUGINS_STATE_KEY, 'not json')
    await show(child, { kind: 'error', message: 'maybe a secret' })
    expect(shown()).toEqual([])
    expect(child.killed).toBe(false)
    const line = log.mock.calls.map(([text]) => text).find((text) => text.includes('dropped'))
    expect(line).toContain('sample: error notification dropped: cannot read its secret settings')
    expect(line).not.toContain('maybe a secret')
  })

  it('delivers from a plugin turned Off for the active project', async () => {
    writeSample({ projectScoped: true })
    state.set(projectPluginsKey('p1'), JSON.stringify({ sample: { enabled: 'off' } }))
    const child = await startApi(4, { activeProjectId: 'p1' })
    expect(info()).toMatchObject({ status: 'running', shown: false })
    await show(child, { kind: 'info', message: 'Still here' })
    expect(shown()).toMatchObject([{ title: 'Sample', message: 'Still here' }])
  })

  it('delivers from a headless domain plugin', async () => {
    writeSample({ capabilities: ['task-progress'], slots: [], defaultSlots: [] })
    const child = await startApi(4)
    await show(child, { kind: 'info', message: 'Synced' })
    expect(shown()).toMatchObject([{ kind: 'info', title: 'Sample', message: 'Synced' }])
  })

  it('keeps 5 notifications per 10 s, adds one notice per window and logs no text', async () => {
    writeSample()
    const log = vi.fn<(message: string) => void>()
    const child = await startApi(4, { log })
    for (let i = 1; i <= 8; i++) await show(child, { kind: 'info', message: `secret text ${i}` })
    const notice = {
      kind: 'info',
      title: 'Sample',
      message: 'Some notifications from this plugin were hidden because it sent too many.',
      source: { type: 'plugin', pluginId: 'sample' },
    }
    expect(shown().map((n) => n.message)).toEqual([
      'secret text 1',
      'secret text 2',
      'secret text 3',
      'secret text 4',
      'secret text 5',
      notice.message,
    ])
    expect(shown()[5]).toEqual(notice)
    expect(info().status).toBe('running')
    const drops = log.mock.calls.map(([line]) => line).filter((line) => line.includes('rate limit'))
    expect(drops).toHaveLength(3)
    expect(drops.at(-1)).toContain('sample')
    expect(drops.at(-1)).toContain('3 dropped')
    expect(log.mock.calls.some(([line]) => line.includes('secret text'))).toBe(false)

    // Still inside the window: dropped without a second notice.
    await vi.advanceTimersByTimeAsync(9999)
    await show(child, { kind: 'info', message: 'late' })
    expect(shown()).toHaveLength(6)

    // The window slid past the first 5: 5 more pass, the 6th starts a new notice window.
    await vi.advanceTimersByTimeAsync(1)
    for (let i = 1; i <= 6; i++) await show(child, { kind: 'success', message: `again ${i}` })
    expect(
      shown()
        .slice(6)
        .map((n) => n.message),
    ).toEqual(['again 1', 'again 2', 'again 3', 'again 4', 'again 5', notice.message])
  })

  it('keeps the rate limit window across a crash restart', async () => {
    writeSample()
    const first = await startApi(4)
    for (let i = 1; i <= 5; i++) await show(first, { kind: 'info', message: `before ${i}` })
    first.exit(1)
    await settle()
    await vi.advanceTimersByTimeAsync(1000)
    await settle()
    const second = plugin()
    expect(second).not.toBe(first)
    second.answer('initialize', { apiVersion: 4 })
    await settle()
    expect(info().status).toBe('running')
    await show(second, { kind: 'info', message: 'after restart' })
    expect(shown().map((n) => n.message)).toEqual([
      'before 1',
      'before 2',
      'before 3',
      'before 4',
      'before 5',
      'Some notifications from this plugin were hidden because it sent too many.',
    ])
  })
})
