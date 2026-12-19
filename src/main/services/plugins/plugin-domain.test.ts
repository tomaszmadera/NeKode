import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { NotificationService } from '../notifications/notification-service'
import { PluginRpcError } from './plugin-connection'
import { PluginService } from './plugin-service'
import { fakeSpawner, MemoryState, manifest, writeManifest } from './plugin-test-support'

describe('PluginService domain plugins (Host API 3)', () => {
  let root: string | null = null
  let service: PluginService | null = null

  afterEach(async () => {
    await service?.shutdown()
    service = null
    if (root) rmSync(root, { recursive: true, force: true })
    root = null
  })

  function setup(options?: {
    pickFolder?: () => Promise<string | null>
    pickFile?: () => Promise<string | null>
    userDataPath?: string
  }) {
    root = mkdtempSync(join(tmpdir(), 'nekode-domain-plugins-'))
    const userDir = join(root, 'plugins')
    const bundledDir = join(root, 'bundled', 'tp')
    writeManifest(bundledDir, {
      id: 'tp-domain',
      name: 'Task Progress Domain',
      version: '1.0.0',
      apiVersion: 3,
      invocation: { command: 'node', args: ['index.cjs'] },
      capabilities: ['task-progress'],
      configSchema: [{ key: 'filePath', label: 'File', type: 'file' }],
    })
    const spawner = fakeSpawner()
    const state = new MemoryState()
    service = new PluginService({
      state,
      userPluginsDir: userDir,
      userDataPath: options?.userDataPath ?? root,
      bundledDirectories: [bundledDir],
      host: { name: 'NeKode', version: '1.0.0' },
      notifications: new NotificationService(),
      openExternal: vi.fn().mockResolvedValue(undefined),
      listWslDistributions: vi.fn().mockResolvedValue([]),
      pickFolder: options?.pickFolder,
      pickFile: options?.pickFile,
      spawn: spawner.spawn,
      killTree: spawner.killTree,
      log: vi.fn(),
    })
    return { root, userDir, bundledDir, spawner, state, service }
  }

  it('lists domain plugins by capability, awaits startup, handles > 1 MiB payloads, and preserves PluginRpcError', async () => {
    const { spawner, service } = setup()
    service.startAll()
    expect(service.listByCapability('task-progress')).toMatchObject([
      { id: 'tp-domain', enabled: false, running: false, status: 'disabled' },
    ])
    expect(service.listByCapability('usage')).toEqual([])

    await expect(
      service.invokeDomain('tp-domain', 'task-progress', 'taskProgress/snapshot', {}),
    ).rejects.toMatchObject({ code: 'conflict' })
    await expect(
      service.invokeDomain('tp-domain', 'kanban', 'kanban/listItems', {}),
    ).rejects.toMatchObject({ code: 'unsupported' })

    await service.setEnabled('tp-domain', true)
    const child = spawner.children[0]
    // Invoke while still initializing (`phase === 'starting'`): awaits initialize.
    const call = service.invokeDomain<{ payload: string }>(
      'tp-domain',
      'task-progress',
      'taskProgress/snapshot',
      { project: '/repo' },
    )
    child.answer('initialize', { apiVersion: 3 })
    await vi.waitFor(() =>
      expect(child.received.some((m) => m.method === 'taskProgress/snapshot')).toBe(true),
    )
    const bigPayload = 'b'.repeat(2 * 1024 * 1024)
    child.answer('taskProgress/snapshot', { payload: bigPayload })
    await expect(call).resolves.toEqual({ payload: bigPayload })
    expect(service.listByCapability('task-progress')[0].running).toBe(true)

    // PluginRpcError preserves code, message, and data for domain error mapping.
    const failing = service.invokeDomain('tp-domain', 'task-progress', 'taskProgress/snapshot', {})
    const req = [...child.received].reverse().find((m) => m.method === 'taskProgress/snapshot')
    child.send({
      id: req?.id,
      error: {
        code: -32010,
        message: 'Missing source',
        data: { domainCode: 'unsupported_source' },
      },
    })
    await expect(failing).rejects.toBeInstanceOf(PluginRpcError)
    await expect(failing).rejects.toMatchObject({
      rpc: { code: -32010, message: 'Missing source', data: { domainCode: 'unsupported_source' } },
    })
  })

  it('aborts an in-flight domain request via AbortSignal and sends $/cancelRequest', async () => {
    const { spawner, service } = setup()
    service.startAll()
    await service.setEnabled('tp-domain', true)
    const child = spawner.children[0]
    child.answer('initialize', { apiVersion: 3 })

    const controller = new AbortController()
    const call = service.invokeDomain(
      'tp-domain',
      'task-progress',
      'taskProgress/snapshot',
      {},
      { signal: controller.signal },
    )
    const req = [...child.received].reverse().find((m) => m.method === 'taskProgress/snapshot')
    controller.abort()
    await expect(call).rejects.toMatchObject({ name: 'AbortError' })
    expect(child.received).toContainEqual({
      jsonrpc: '2.0',
      method: '$/cancelRequest',
      params: { id: req?.id },
    })
  })

  it('rejects view/update from a headless plugin as a protocol error', async () => {
    const { spawner, service } = setup()
    service.startAll()
    await service.setEnabled('tp-domain', true)
    const child = spawner.children[0]
    child.answer('initialize', { apiVersion: 3 })
    child.send({ method: 'view/update', params: { view: { sections: [] } } })
    expect(spawner.killed).toContain(child)
    expect(service.list()[0].error).toContain('view/update is not allowed')
  })

  it('surfaces legacy user-adapter migration notices on install and scan, and wires pickFile', async () => {
    const pickFile = vi.fn().mockResolvedValue('/tmp/creds.json')
    const legacySource = mkdtempSync(join(tmpdir(), 'nekode-legacy-install-'))
    writeFileSync(join(legacySource, 'adapter.json'), JSON.stringify({ id: 'legacy-kanban' }))
    try {
      const { root, service } = setup({
        pickFolder: vi.fn().mockResolvedValue(legacySource),
        pickFile,
      })
      const usageLegacyDir = join(root, 'usage-adapters', 'custom')
      mkdirSync(usageLegacyDir, { recursive: true })
      writeFileSync(
        join(usageLegacyDir, 'usage-adapter.json'),
        JSON.stringify({ id: 'custom-u', name: 'Custom Usage' }),
      )
      service.startAll()
      await expect(service.install()).rejects.toMatchObject({
        code: 'validation',
        message: expect.stringContaining('adapter.json'),
      })
      expect(service.legacyAdapters()).toMatchObject([
        {
          domain: 'usage',
          id: 'custom-u',
          name: 'Custom Usage',
          manifestFile: 'usage-adapter.json',
        },
      ])
      await expect(service.pickFile()).resolves.toBe('/tmp/creds.json')
      expect(pickFile).toHaveBeenCalledTimes(1)
    } finally {
      rmSync(legacySource, { recursive: true, force: true })
    }
  })

  it('keeps API 1 UI plugins working without capabilities', async () => {
    root = mkdtempSync(join(tmpdir(), 'nekode-ui-compat-'))
    const bundledDir = writeManifest(join(root, 'bundled', 'ui'), manifest({ id: 'ui-one' }))
    const spawner = fakeSpawner()
    service = new PluginService({
      state: new MemoryState(),
      userPluginsDir: join(root, 'plugins'),
      bundledDirectories: [bundledDir],
      host: { name: 'NeKode', version: '1.0.0' },
      notifications: new NotificationService(),
      openExternal: vi.fn().mockResolvedValue(undefined),
      listWslDistributions: vi.fn().mockResolvedValue([]),
      spawn: spawner.spawn,
      killTree: spawner.killTree,
      log: vi.fn(),
    })
    service.startAll()
    expect(service.list()[0].capabilities).toEqual([])
    expect(service.list()[0].slots).toEqual(['titleBar', 'tab'])
  })

  it('reflects project On overrides and corrupt plugins.state in listByCapability', async () => {
    root = mkdtempSync(join(tmpdir(), 'nekode-domain-proj-'))
    const bundledDir = writeManifest(join(root, 'bundled', 'tp'), {
      id: 'tp-scoped',
      name: 'Scoped TP',
      version: '1.0.0',
      apiVersion: 3,
      projectScoped: true,
      invocation: { command: 'node', args: ['index.cjs'] },
      capabilities: ['task-progress'],
      configSchema: [],
    })
    const spawner = fakeSpawner()
    const state = new MemoryState()
    service = new PluginService({
      state,
      userPluginsDir: join(root, 'plugins'),
      bundledDirectories: [bundledDir],
      host: { name: 'NeKode', version: '1.0.0' },
      notifications: new NotificationService(),
      openExternal: vi.fn().mockResolvedValue(undefined),
      listWslDistributions: vi.fn().mockResolvedValue([]),
      activeProjectId: 'p1',
      spawn: spawner.spawn,
      killTree: spawner.killTree,
      log: vi.fn(),
    })
    service.startAll()
    service.saveProjectOverrides('p1', 'tp-scoped', { enabled: 'on', config: {} })
    await vi.waitFor(() => expect(spawner.children).toHaveLength(1))
    spawner.children[0].answer('initialize', { apiVersion: 3 })
    expect(service.listByCapability('task-progress')).toMatchObject([
      { id: 'tp-scoped', enabled: true, running: true, status: 'running' },
    ])

    state.set('plugins.state', '{corrupt')
    expect(service.listByCapability('task-progress')).toMatchObject([
      { id: 'tp-scoped', enabled: false, running: false, status: 'error' },
    ])
  })
})
