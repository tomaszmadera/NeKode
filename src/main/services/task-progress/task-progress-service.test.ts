import {
  projectTaskProgressAdapterKey,
  projectTaskProgressConfigKey,
  type TaskProgressChangedEvent,
} from '@shared/ipc-contract'
import { AppError } from '@shared/ipc-error'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TaskProgressCancelledError } from './plugin-client'
import { TaskProgressService } from './task-progress-service'
import {
  type FakePluginSpec,
  type TaskProgressPluginHarness,
  taskProgressPluginHarness,
} from './task-progress-test-support'

// TaskProgressService (spec task-progress-adapters Behaviour 1-21): bindings,
// Test and observed snapshot reads over a real PluginService whose plugin
// processes are scripted; real in-memory state store; fake directory watcher.

const LOCAL_ONLY: FakePluginSpec = {
  id: 'local-only',
  name: 'Local only',
  taskProgress: {
    configSchema: [
      { key: 'path', label: 'Snapshot file', type: 'string', required: true },
      { key: 'mode', label: 'Mode', type: 'select', options: ['a', 'b'] },
      { key: 'verbose', label: 'Verbose', type: 'boolean' },
    ],
  },
}

const BOTH: FakePluginSpec = {
  id: 'both',
  name: 'Both',
  taskProgress: { environments: ['local', 'wsl'] },
}

const SNAPSHOT = {
  schemaVersion: 1,
  generatedAt: '2026-10-23T09:00:00Z',
  watch: [{ path: 'records', recursive: true }],
  tasks: [
    {
      id: 'demo-1',
      state: 'active',
      location: 'live',
      recordState: 'valid',
      phases: [{ name: 'A', steps: [{ id: '1', label: 'one', done: false }] }],
    },
  ],
}

type Answer = { result: unknown } | { error: Record<string, unknown> } | null

let harness: TaskProgressPluginHarness | null = null
let service: TaskProgressService | null = null

afterEach(async () => {
  service?.shutdown()
  service = null
  vi.useRealTimers()
  await harness?.dispose()
  harness = null
})

async function createService(
  options: { paths?: Record<string, string>; enabled?: string[]; fakeTimers?: boolean } = {},
) {
  const paths = options.paths ?? { p1: 'D:/code/demo' }
  const h = taskProgressPluginHarness([LOCAL_ONLY, BOTH])
  harness = h
  for (const id of options.enabled ?? ['local-only', 'both']) {
    await h.plugins.setEnabled(id, true)
    await vi.waitFor(() =>
      expect(h.plugins.listByCapability('task-progress').find((p) => p.id === id)?.running).toBe(
        true,
      ),
    )
  }
  if (options.fakeTimers) {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-10-23T10:00:00Z'))
  }
  // Answers per method; null leaves the request open.
  const answers: Record<string, Answer> = {
    'taskProgress/test': { result: { summary: '3 records' } },
    'taskProgress/snapshot': { result: SNAPSHOT },
  }
  h.onRequest = (message, child) => {
    const answer = answers[message.method as string]
    if (answer) child.send({ id: message.id, ...answer })
  }
  const store = new Map<string, string>()
  const state = {
    get: (key: string) => store.get(key) ?? null,
    set: (key: string, value: string) => {
      store.set(key, value)
    },
    delete: (key: string) => {
      store.delete(key)
    },
  }
  const log = vi.fn()
  const watchers: { path: string; closed: boolean; change: () => void }[] = []
  const watch = vi.fn((path: string, _recursive: boolean, onChange: () => void) => {
    const watcher = { path, closed: false, change: onChange }
    watchers.push(watcher)
    return {
      close: () => {
        watcher.closed = true
      },
    }
  })
  const created = new TaskProgressService({
    projects: { get: (id) => (paths[id] === undefined ? null : { path: paths[id] }) },
    state,
    plugins: h.plugins,
    userDataPath: h.userDataPath,
    watch,
    log,
  })
  service = created
  const events: TaskProgressChangedEvent[] = []
  created.onChanged((event) => events.push(event))
  created.setVisible(true)
  /** Every task-progress request any plugin received, oldest first. */
  const requests = () =>
    h.spawner.children
      .flatMap((child) => child.received)
      .filter((m) => typeof m.method === 'string' && m.method.startsWith('taskProgress/'))
  return { service: created, h, store, answers, requests, log, watch, watchers, events }
}

/** Lets scripted plugin I/O and the scheduler settle under fake timers. */
async function flush(): Promise<void> {
  for (let i = 0; i < 10; i++) await vi.advanceTimersByTimeAsync(0)
}

describe('TaskProgressService.adaptersList', () => {
  it('lists task-progress plugins with their sections and logs the notices', async () => {
    const { service, h, log } = await createService({ enabled: ['both'] })
    h.writeLegacyAdapter('old', { id: 'old-progress', name: 'Old' })
    const list = service.adaptersList()
    expect(list.adapters).toEqual([
      {
        id: 'both',
        name: 'Both',
        bundled: true,
        environments: ['local', 'wsl'],
        configSchema: [],
        enabled: true,
        running: true,
      },
      {
        id: 'local-only',
        name: 'Local only',
        bundled: true,
        environments: ['local'],
        configSchema: [
          { key: 'path', label: 'Snapshot file', type: 'string', required: true },
          { key: 'mode', label: 'Mode', type: 'select', required: false, options: ['a', 'b'] },
          { key: 'verbose', label: 'Verbose', type: 'boolean', required: false },
        ],
        enabled: false,
        running: false,
      },
    ])
    expect(list.warnings).toEqual([expect.stringContaining('Legacy task progress adapter "Old"')])
    expect(log).toHaveBeenCalledWith(expect.stringContaining('Legacy task progress adapter'))
  })
})

describe('TaskProgressService bindings', () => {
  it('returns no binding and empty config by default', async () => {
    const { service } = await createService({ enabled: [] })
    expect(service.getBinding('p1')).toEqual({ adapterId: null, config: {} })
  })

  it('saves the adapter id and values under the spec keys, also for a disabled plugin', async () => {
    const { service, store } = await createService({ enabled: [] })
    service.saveBinding('p1', 'local-only', { path: 'tasks.json', mode: 'b', verbose: 'true' })
    expect(store.get(projectTaskProgressAdapterKey('p1'))).toBe('local-only')
    expect(JSON.parse(store.get(projectTaskProgressConfigKey('p1')) ?? '')).toEqual({
      path: 'tasks.json',
      mode: 'b',
      verbose: 'true',
    })
    expect(service.getBinding('p1')).toEqual({
      adapterId: 'local-only',
      config: { path: 'tasks.json', mode: 'b', verbose: 'true' },
    })
  })

  it('None removes the binding and keeps the stored values', async () => {
    const { service, store } = await createService({ enabled: [] })
    service.saveBinding('p1', 'local-only', { path: 'tasks.json' })
    service.saveBinding('p1', null, { path: 'ignored.json' })
    expect(store.has(projectTaskProgressAdapterKey('p1'))).toBe(false)
    expect(service.getBinding('p1')).toEqual({ adapterId: null, config: { path: 'tasks.json' } })
  })

  it('rejects a save for an adapter that is not installed', async () => {
    const { service, store } = await createService({ enabled: [] })
    expect(() => service.saveBinding('p1', 'ghost', {})).toThrow(/"ghost" is not installed/)
    expect(store.size).toBe(0)
  })

  it.each([
    [{}, /"Snapshot file" is required/],
    [{ path: '  ' }, /"Snapshot file" is required/],
    [{ path: 'x', mode: 'c' }, /"Mode" must be one of a\|b/],
    [{ path: 'x', verbose: 'yes' }, /"Verbose" must be "true" or "false"/],
    [{ path: 'x', other: 'y' }, /Unknown field "other"/],
  ])('rejects invalid values %j without writing', async (config, message) => {
    const { service, store } = await createService({ enabled: [] })
    let error: unknown = null
    try {
      service.saveBinding('p1', 'local-only', config as Record<string, string>)
    } catch (caught) {
      error = caught
    }
    expect(error).toBeInstanceOf(AppError)
    expect((error as AppError).code).toBe('validation')
    expect((error as AppError).message).toMatch(message)
    expect(store.size).toBe(0)
  })

  it('rejects unknown projects with not_found', async () => {
    const { service } = await createService({ enabled: [] })
    expect(() => service.getBinding('nope')).toThrow(/not found/)
    expect(() => service.saveBinding('nope', null, {})).toThrow(/not found/)
  })

  it('cleanupProject deletes both keys', async () => {
    const { service, store } = await createService({ enabled: [] })
    service.saveBinding('p1', 'local-only', { path: 'tasks.json' })
    service.cleanupProject('p1')
    expect(store.size).toBe(0)
  })

  it('reports a corrupt stored config instead of hiding it', async () => {
    const { service, store } = await createService({ enabled: [] })
    store.set(projectTaskProgressConfigKey('p1'), '{broken')
    expect(() => service.getBinding('p1')).toThrow(/corrupt/)
  })
})

describe('TaskProgressService.test', () => {
  it('sends taskProgress/test with unsaved values and saves nothing', async () => {
    const { service, store, requests } = await createService()
    const result = await service.test('p1', 'local-only', { path: 'draft.json' })
    expect(result).toEqual({ ok: true, summary: '3 records' })
    expect(store.size).toBe(0)
    expect(requests()).toMatchObject([
      {
        method: 'taskProgress/test',
        params: {
          config: { path: 'draft.json' },
          project: { root: 'D:/code/demo', environment: 'local' },
        },
      },
    ])
  })

  it('passes the WSL distribution and Linux root for a WSL project', async () => {
    const { service, requests } = await createService({
      paths: { w1: '\\\\wsl.localhost\\Ubuntu\\home\\me\\demo' },
    })
    await service.test('w1', 'both', {})
    expect(requests()[0].params).toEqual({
      config: {},
      project: {
        root: '\\\\wsl.localhost\\Ubuntu\\home\\me\\demo',
        environment: 'wsl',
        distribution: 'Ubuntu',
        linuxRoot: '/home/me/demo',
      },
    })
  })

  it('returns environment_unsupported for a WSL project without a request', async () => {
    const { service, requests } = await createService({
      paths: { w1: '\\\\wsl.localhost\\Ubuntu\\home\\me\\demo' },
    })
    const result = await service.test('w1', 'local-only', { path: 'x' })
    expect(result).toMatchObject({ ok: false, error: { code: 'environment_unsupported' } })
    expect(result.ok === false && result.error.message).toContain('local-only')
    expect(requests()).toEqual([])
  })

  it('returns adapter_missing naming the id without a request', async () => {
    const { service, requests } = await createService()
    const result = await service.test('p1', 'ghost', {})
    expect(result).toEqual({
      ok: false,
      error: {
        code: 'adapter_missing',
        message: 'Adapter "ghost" (test): not installed as a task progress plugin.',
      },
    })
    expect(requests()).toEqual([])
  })

  it('returns a config error for invalid values without a request', async () => {
    const { service, requests } = await createService()
    const result = await service.test('p1', 'local-only', {})
    expect(result).toMatchObject({ ok: false, error: { code: 'config' } })
    expect(requests()).toEqual([])
  })

  it('returns plugin_disabled for a disabled plugin without starting it', async () => {
    const { service, h } = await createService({ enabled: [] })
    expect(await service.test('p1', 'both', {})).toEqual({
      ok: false,
      error: {
        code: 'plugin_disabled',
        message: 'Adapter "both" (test): Enable "Both" in Settings > Plugins.',
      },
    })
    expect(h.spawner.children).toEqual([])
  })

  it('returns the typed plugin error', async () => {
    const { service, answers } = await createService()
    answers['taskProgress/test'] = {
      error: { code: -32000, message: 'python missing', data: { code: 'runtime' } },
    }
    expect(await service.test('p1', 'local-only', { path: 'x' })).toEqual({
      ok: false,
      error: { code: 'runtime', message: 'Adapter "local-only" (test): python missing' },
    })
  })

  it.each([[{}], [{ summary: '' }], [{ summary: 42 }], [{ summary: 'x'.repeat(501) }]])(
    'returns a protocol error for a bad test result %j',
    async (data) => {
      const { service, answers } = await createService()
      answers['taskProgress/test'] = { result: data }
      const result = await service.test('p1', 'local-only', { path: 'x' })
      expect(result).toMatchObject({ ok: false, error: { code: 'protocol' } })
      expect(result.ok === false && result.error.message).toContain('Adapter "local-only" (test)')
    },
  )

  it('rejects an unknown project with not_found', async () => {
    const { service } = await createService()
    await expect(service.test('nope', 'local-only', {})).rejects.toThrow(/not found/)
  })
})

describe('TaskProgressService snapshots', () => {
  async function bound(options: { paths?: Record<string, string>; enabled?: string[] } = {}) {
    const harnessResult = await createService({ ...options, fakeTimers: true })
    harnessResult.store.set(projectTaskProgressAdapterKey('p1'), 'local-only')
    harnessResult.store.set(
      projectTaskProgressConfigKey('p1'),
      JSON.stringify({ path: 'tasks.json' }),
    )
    return harnessResult
  }

  it('observes a bound project: snapshot request with the stored config, event, get', async () => {
    const h = await bound()
    h.service.observe(['p1'])
    await flush()
    expect(h.requests()).toMatchObject([
      {
        method: 'taskProgress/snapshot',
        params: {
          config: { path: 'tasks.json' },
          project: { root: 'D:/code/demo', environment: 'local' },
        },
      },
    ])
    const snapshot = h.service.get('p1')
    expect(snapshot).toMatchObject({
      projectId: 'p1',
      adapterId: 'local-only',
      status: 'ok',
      receivedAt: '2026-10-23T10:00:00.000Z',
      tasks: [{ id: 'demo-1', ref: null, corrections: 0 }],
    })
    expect(h.events).toEqual([snapshot])
    expect(h.watch).toHaveBeenCalledWith(
      expect.stringMatching(/demo[\\/]records$/),
      true,
      expect.any(Function),
      expect.any(Function),
    )
  })

  it('never sends a request or watches for an unbound project', async () => {
    const h = await bound()
    h.store.delete(projectTaskProgressAdapterKey('p1'))
    h.service.observe(['p1'])
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(h.requests()).toEqual([])
    expect(h.watch).not.toHaveBeenCalled()
    expect(h.service.get('p1')).toBeNull()
  })

  it('get rejects an unknown project with not_found', async () => {
    const h = await bound()
    expect(() => h.service.get('nope')).toThrow(/not found/)
  })

  it('refresh reads an observed project and refuses an unobserved or unknown one', async () => {
    const h = await bound()
    expect(h.service.refresh('p1')).toBe(false)
    h.service.observe(['p1'])
    await flush()
    expect(h.requests()).toHaveLength(1)
    expect(h.service.refresh('p1')).toBe(true)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(h.requests()).toHaveLength(2)
    expect(() => h.service.refresh('nope')).toThrow(expect.objectContaining({ code: 'not_found' }))
  })

  it('an invalid snapshot is a protocol error and is retried', async () => {
    const h = await bound()
    h.answers['taskProgress/snapshot'] = { result: { ...SNAPSHOT, tasks: [{ id: 'x' }] } }
    h.service.observe(['p1'])
    await flush()
    expect(h.service.get('p1')).toMatchObject({ status: 'ok', error: { code: 'protocol' } })
    await vi.advanceTimersByTimeAsync(2000)
    await flush()
    expect(h.requests()).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(2000)
    await flush()
    await vi.advanceTimersByTimeAsync(4000)
    await flush()
    expect(h.service.get('p1')).toMatchObject({
      status: 'stale',
      error: {
        code: 'protocol',
        message: expect.stringContaining('Adapter "local-only" (snapshot)'),
      },
    })
  })

  it('a WSL project with a local-only adapter fails environment_unsupported without a request', async () => {
    const h = await bound({ paths: { p1: '\\\\wsl.localhost\\Ubuntu\\home\\me\\demo' } })
    h.service.observe(['p1'])
    await flush()
    expect(h.requests()).toEqual([])
    expect(h.service.get('p1')).toMatchObject({
      status: 'stale',
      error: { code: 'environment_unsupported' },
    })
  })

  it('a bound adapter missing from the plugins is adapter_missing naming its id', async () => {
    const h = await bound()
    h.store.set(projectTaskProgressAdapterKey('p1'), 'ghost')
    h.service.observe(['p1'])
    await flush()
    expect(h.requests()).toEqual([])
    expect(h.service.get('p1')).toMatchObject({
      status: 'stale',
      adapterId: 'ghost',
      error: { code: 'adapter_missing', message: expect.stringContaining('"ghost"') },
    })
  })

  it('a binding to a legacy one-shot adapter id shows the migration message', async () => {
    const h = await bound()
    h.h.writeLegacyAdapter('old', { id: 'old-progress', name: 'Old progress' })
    h.store.set(projectTaskProgressAdapterKey('p1'), 'old-progress')
    h.service.observe(['p1'])
    await flush()
    expect(h.service.get('p1')).toMatchObject({
      status: 'stale',
      error: {
        code: 'adapter_missing',
        message: expect.stringContaining('Legacy task progress adapter "Old progress"'),
      },
    })
    expect(h.store.get(projectTaskProgressAdapterKey('p1'))).toBe('old-progress')
  })

  it('a corrupt stored config is a visible config error', async () => {
    const h = await bound()
    h.store.set(projectTaskProgressConfigKey('p1'), '{broken')
    h.service.observe(['p1'])
    await flush()
    expect(h.requests()).toEqual([])
    expect(h.service.get('p1')).toMatchObject({
      status: 'stale',
      error: { code: 'config', message: expect.stringContaining('corrupt') },
    })
  })

  it('saving the binding drops the snapshot and reads again with the new config', async () => {
    const h = await bound()
    h.service.observe(['p1'])
    await flush()
    h.service.saveBinding('p1', 'local-only', { path: 'other.json' })
    expect(h.events.at(-1)).toEqual({ projectId: 'p1', cleared: true })
    expect(h.watchers.every((watcher) => watcher.closed)).toBe(true)
    await vi.advanceTimersByTimeAsync(2000)
    await flush()
    expect(h.requests().at(-1)).toMatchObject({
      method: 'taskProgress/snapshot',
      params: { config: { path: 'other.json' } },
    })
    expect(h.service.get('p1')?.status).toBe('ok')
  })

  it('None stops observation and clears the snapshot', async () => {
    const h = await bound()
    h.service.observe(['p1'])
    await flush()
    h.service.saveBinding('p1', null, {})
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(h.requests()).toHaveLength(1)
    expect(h.service.get('p1')).toBeNull()
    expect(h.events.at(-1)).toEqual({ projectId: 'p1', cleared: true })
  })

  it('a failed save keeps the current observation', async () => {
    const h = await bound()
    h.service.observe(['p1'])
    await flush()
    expect(() => h.service.saveBinding('p1', 'ghost', {})).toThrow()
    expect(h.service.get('p1')?.status).toBe('ok')
  })

  it('cleanupProject cancels the running request and emits nothing for the project', async () => {
    const h = await bound()
    h.answers['taskProgress/snapshot'] = null
    h.service.observe(['p1'])
    await flush()
    const [request] = h.requests()
    h.service.cleanupProject('p1')
    await flush()
    expect(h.h.child('local-only').received).toContainEqual({
      jsonrpc: '2.0',
      method: '$/cancelRequest',
      params: { id: request.id },
    })
    expect(h.h.spawner.killed).toEqual([])
    expect(h.events).toEqual([])
    expect(h.store.size).toBe(0)
  })

  it('a manual Test resumes reads paused by a config error', async () => {
    const h = await bound()
    h.answers['taskProgress/snapshot'] = {
      error: { code: -32000, message: 'bad path', data: { code: 'config' } },
    }
    h.service.observe(['p1'])
    await flush()
    expect(h.service.get('p1')).toMatchObject({ status: 'stale', error: { code: 'config' } })
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(h.requests()).toHaveLength(1)
    h.answers['taskProgress/snapshot'] = { result: SNAPSHOT }
    const test = h.service.test('p1', 'local-only', { path: 'tasks.json' })
    await flush()
    await test
    await flush()
    expect(h.requests().map((m) => m.method)).toEqual([
      'taskProgress/snapshot',
      'taskProgress/test',
      'taskProgress/snapshot',
    ])
    expect(h.service.get('p1')?.status).toBe('ok')
  })

  it('shutdown cancels a running Test and stops observations', async () => {
    const h = await bound()
    h.answers['taskProgress/test'] = null
    const pending = h.service.test('p1', 'local-only', { path: 'x' })
    const settled = pending.catch((error: unknown) => error)
    await flush()
    const [request] = h.requests()
    h.service.shutdown()
    expect(await settled).toBeInstanceOf(TaskProgressCancelledError)
    expect(h.h.child('local-only').received).toContainEqual({
      jsonrpc: '2.0',
      method: '$/cancelRequest',
      params: { id: request.id },
    })
    h.service.observe(['p1'])
    await vi.advanceTimersByTimeAsync(60_000)
    expect(h.requests()).toHaveLength(1)
  })
})

// Spec Behaviour 3, 6b, 19 and acceptance criterion 14.
describe('TaskProgressService plugin state', () => {
  it('a disabled plugin shows plugin_disabled; enabling it reads again without Test', async () => {
    const h = await createService({ enabled: [] })
    h.store.set(projectTaskProgressAdapterKey('p1'), 'both')
    h.service.observe(['p1'])
    await vi.waitFor(() =>
      expect(h.service.get('p1')).toMatchObject({
        status: 'stale',
        error: {
          code: 'plugin_disabled',
          message: 'Adapter "both" (snapshot): Enable "Both" in Settings > Plugins.',
        },
      }),
    )
    expect(h.h.spawner.children).toEqual([])
    await h.h.plugins.setEnabled('both', true)
    await vi.waitFor(() => expect(h.service.get('p1')).toMatchObject({ status: 'ok' }), {
      timeout: 5000,
    })
    expect(h.service.get('p1')).not.toHaveProperty('error')
    expect(h.requests().map((m) => m.method)).toEqual(['taskProgress/snapshot'])
  })

  it('disabling the plugin during a read cancels it without a visible state; the next read is plugin_disabled', async () => {
    const h = await createService({ enabled: ['both'] })
    h.answers['taskProgress/snapshot'] = null
    h.store.set(projectTaskProgressAdapterKey('p1'), 'both')
    h.service.observe(['p1'])
    await vi.waitFor(() => expect(h.requests()).toHaveLength(1))
    const [request] = h.requests()
    const child = h.h.child('both')
    await h.h.plugins.setEnabled('both', false)
    expect(child.received).toContainEqual({
      jsonrpc: '2.0',
      method: '$/cancelRequest',
      params: { id: request.id },
    })
    await vi.waitFor(
      () => expect(h.service.get('p1')).toMatchObject({ error: { code: 'plugin_disabled' } }),
      { timeout: 5000 },
    )
    expect(h.events.map((event) => ('error' in event ? event.error?.code : 'ok'))).toEqual([
      'plugin_disabled',
    ])
  })

  it('a crashed plugin is plugin_unavailable and does not loop reads', async () => {
    const h = await createService({ enabled: ['both'] })
    h.store.set(projectTaskProgressAdapterKey('p1'), 'both')
    h.answers['taskProgress/snapshot'] = null
    h.service.observe(['p1'])
    await vi.waitFor(() => expect(h.requests()).toHaveLength(1))
    vi.useFakeTimers()
    h.h.autoInitialize = false
    // The process dies during the request, then every restart fails.
    for (let attempt = 0; attempt < 5; attempt++) {
      h.h.child('both').exit(1)
      await vi.advanceTimersByTimeAsync(30_000)
      await flush()
    }
    expect(h.h.plugins.listByCapability('task-progress').find((p) => p.id === 'both')?.status).toBe(
      'crashed',
    )
    await vi.advanceTimersByTimeAsync(10_000)
    await flush()
    expect(h.service.get('p1')).toMatchObject({
      status: 'stale',
      error: {
        code: 'plugin_unavailable',
        message: expect.stringMatching(
          /^Adapter "both" \(snapshot\): plugin "Both" .*\(status: Crashed\)/,
        ),
      },
    })
    const reads = h.events.length
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    await flush()
    expect(h.events).toHaveLength(reads)
    expect(h.requests()).toHaveLength(1)
  })
})
