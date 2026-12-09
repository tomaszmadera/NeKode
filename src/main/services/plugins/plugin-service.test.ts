import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { QUICK_NOTES_DIRECTORY_ENV } from '@shared/contracts/plugins-contract'
import { QUICK_NOTES_RPC_METHOD } from '@shared/contracts/quick-notes-contract'
import { AppError } from '@shared/ipc-error'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PLUGIN_MAX_LINE_BYTES } from './plugin-connection'
import { PluginService, USAGE_TEST_BASE_URL_ENV } from './plugin-service'
import { PLUGINS_STATE_KEY } from './plugin-settings'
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
let openExternal: ReturnType<typeof vi.fn<(url: string) => Promise<void>>>

function create(
  options: {
    platform?: NodeJS.Platform
    distributions?: string[]
    quickNotes?: boolean
    packaged?: boolean
  } = {},
): PluginService {
  service = new PluginService({
    state,
    userPluginsDir: join(root, 'user'),
    bundledDirectories: [join(root, 'bundled', options.quickNotes ? 'quick-notes' : 'sample')],
    quickNotesDirectory: options.quickNotes ? join(root, 'notes-profile') : undefined,
    safeStorage: fakeSafeStorage,
    host: { name: 'NeKode', version: '9.9.9' },
    openExternal,
    listWslDistributions: async () => options.distributions ?? [],
    platform: options.platform ?? 'linux',
    packaged: options.packaged,
    spawn: spawner.spawn,
    killTree: spawner.killTree,
    log: () => undefined,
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
