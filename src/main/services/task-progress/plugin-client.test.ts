import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  TASK_PROGRESS_TIMEOUT_MS,
  TaskProgressAdapterError,
  TaskProgressCancelledError,
  type TaskProgressParams,
  TaskProgressPluginClient,
} from './plugin-client'
import {
  type FakePluginSpec,
  type TaskProgressPluginHarness,
  taskProgressPluginHarness,
} from './task-progress-test-support'

// Task-progress domain client (spec task-progress-adapters Behaviour 1-6b,
// Required tests "Klient domeny"): a real PluginService over scripted plugin
// processes.

const PARAMS: TaskProgressParams = {
  config: { path: 'tasks.json' },
  project: { root: '/code/demo', environment: 'local' },
}

const DEMO: FakePluginSpec = {
  id: 'demo',
  name: 'Demo',
  taskProgress: {
    environments: ['local', 'wsl'],
    configSchema: [{ key: 'path', label: 'File', type: 'string', required: true }],
  },
}

let harness: TaskProgressPluginHarness | null = null

afterEach(async () => {
  vi.useRealTimers()
  await harness?.dispose()
  harness = null
})

function setup(specs: FakePluginSpec[] = [DEMO], timeoutMs?: number) {
  harness = taskProgressPluginHarness(specs)
  const client = new TaskProgressPluginClient({
    plugins: harness.plugins,
    userDataPath: harness.userDataPath,
    timeoutMs,
  })
  return { h: harness, client }
}

async function enabled(specs?: FakePluginSpec[], timeoutMs?: number) {
  const setupResult = setup(specs, timeoutMs)
  await setupResult.h.plugins.setEnabled('demo', true)
  await vi.waitFor(() =>
    expect(setupResult.client.find('demo')).toMatchObject({ enabled: true, running: true }),
  )
  return setupResult
}

/** Answers the newest pending request of `method` with a result or a JSON-RPC error. */
function reply(h: TaskProgressPluginHarness, method: string, answer: Record<string, unknown>) {
  const request = h.requests('demo', method).at(-1)
  if (request === undefined) throw new Error(`no ${method} request`)
  h.child('demo').send({ id: request.id, ...answer })
}

async function pending(h: TaskProgressPluginHarness, method: string): Promise<void> {
  await vi.waitFor(() => expect(h.requests('demo', method)).not.toHaveLength(0))
}

describe('TaskProgressPluginClient.list', () => {
  it('lists bundled plugins first, then user plugins, by name, with plugin state', async () => {
    const { h, client } = setup([
      { id: 'zeta', name: 'Zeta bundled' },
      { id: 'alpha', name: 'Alpha bundled', taskProgress: { environments: ['wsl'] } },
      { id: 'user-b', name: 'B user', source: 'user' },
      { id: 'user-a', name: 'A user', source: 'user' },
    ])
    await h.plugins.setEnabled('user-b', true)
    await vi.waitFor(() => expect(client.find('user-b')?.running).toBe(true))
    expect(client.list().adapters).toEqual([
      {
        id: 'alpha',
        name: 'Alpha bundled',
        bundled: true,
        environments: ['wsl'],
        configSchema: [],
        enabled: false,
        running: false,
      },
      {
        id: 'zeta',
        name: 'Zeta bundled',
        bundled: true,
        environments: ['local'],
        configSchema: [],
        enabled: false,
        running: false,
      },
      {
        id: 'user-a',
        name: 'A user',
        environments: ['local'],
        configSchema: [],
        enabled: false,
        running: false,
      },
      {
        id: 'user-b',
        name: 'B user',
        environments: ['local'],
        configSchema: [],
        enabled: true,
        running: true,
      },
    ])
  })

  it('a valid user override replaces the bundled plugin without the bundled mark; an invalid one does not', () => {
    const { h, client } = setup([DEMO])
    const userDir = join(h.userDataPath, 'plugins')
    const write = (dir: string, manifest: Record<string, unknown>) => {
      mkdirSync(join(userDir, dir), { recursive: true })
      writeFileSync(join(userDir, dir, 'plugin.json'), JSON.stringify(manifest))
    }
    write('broken', { id: 'demo', apiVersion: 3, capabilities: ['task-progress'] })
    return h.plugins.reload().then(async () => {
      expect(client.list().adapters).toMatchObject([{ id: 'demo', name: 'Demo', bundled: true }])
      write('broken', {
        id: 'demo',
        name: 'Demo override',
        version: '2.0.0',
        apiVersion: 3,
        invocation: { command: 'node', args: ['index.cjs'] },
        capabilities: ['task-progress'],
        configSchema: [],
      })
      await h.plugins.reload()
      const [adapter] = client.list().adapters
      expect(adapter).toMatchObject({ id: 'demo', name: 'Demo override' })
      expect(adapter.bundled).toBeUndefined()
    })
  })

  it('warns about legacy one-shot adapters and invalid or incompatible task-progress plugins', () => {
    const { h, client } = setup([
      DEMO,
      { id: 'bad', name: 'Bad section', source: 'user', taskProgress: { extra: true } },
      {
        id: 'future',
        name: 'Future',
        source: 'user',
        manifest: { apiVersion: 9 },
      },
      { id: 'ui', name: 'UI only', source: 'user', manifest: { capabilities: ['usage'], x: 1 } },
    ])
    h.writeLegacyAdapter('old-adapter', { id: 'old-progress', name: 'Old progress' })
    const { warnings } = client.list()
    expect(warnings).toHaveLength(3)
    expect(warnings[0]).toContain('Legacy task progress adapter "Old progress"')
    expect(warnings[0]).toContain(join('task-progress-adapters', 'old-adapter'))
    expect(warnings[0]).toContain('"adapter.json"')
    expect(warnings[0]).toContain('docs/features/plugin-system/authoring.md')
    expect(warnings[1]).toContain('Task progress plugin "Bad section"')
    expect(warnings[1]).toContain('Invalid')
    expect(warnings[1]).toContain('taskProgress has unknown field "extra"')
    expect(warnings[2]).toContain('"Future"')
    expect(warnings[2]).toContain('Incompatible: Requires plugin API 9')
  })
})

describe('TaskProgressPluginClient.invoke', () => {
  it.each([
    ['test', 'taskProgress/test', { summary: '2 records' }],
    ['snapshot', 'taskProgress/snapshot', { schemaVersion: 1, tasks: [] }],
  ] as const)(
    'sends %s as %s with {config, project} and resolves the result',
    async (action, method, result) => {
      const { h, client } = await enabled()
      const call = client.invoke('demo', action, PARAMS, new AbortController().signal)
      await pending(h, method)
      expect(h.requests('demo', method).at(-1)?.params).toEqual(PARAMS)
      reply(h, method, { result })
      await expect(call).resolves.toEqual(result)
    },
  )

  it.each([
    'config',
    'runtime',
    'unsupported_source',
    'transient',
    'internal',
    'protocol',
  ] as const)('maps a JSON-RPC error with data.code %s to that code', async (code) => {
    const { h, client } = await enabled()
    const call = client.invoke('demo', 'test', PARAMS, new AbortController().signal)
    await pending(h, 'taskProgress/test')
    reply(h, 'taskProgress/test', {
      error: { code: -32000, message: 'detail', data: { code } },
    })
    await expect(call).rejects.toEqual(
      new TaskProgressAdapterError(code, 'Adapter "demo" (test): detail'),
    )
  })

  it.each([
    ['no data', { code: -32000, message: 'detail' }],
    ['an unknown data.code', { code: -32000, message: 'detail', data: { code: 'auth' } }],
    ['data without code', { code: -32000, message: 'detail', data: 'config' }],
  ])('maps an error with %s to protocol', async (_name, error) => {
    const { h, client } = await enabled()
    const call = client.invoke('demo', 'snapshot', PARAMS, new AbortController().signal)
    await pending(h, 'taskProgress/snapshot')
    reply(h, 'taskProgress/snapshot', { error })
    await expect(call).rejects.toMatchObject({
      code: 'protocol',
      message: expect.stringContaining(
        'Adapter "demo" (snapshot): error without a valid data.code',
      ),
    })
  })

  it('maps an unknown method (-32601) to protocol', async () => {
    const { h, client } = await enabled()
    const call = client.invoke('demo', 'test', PARAMS, new AbortController().signal)
    await pending(h, 'taskProgress/test')
    reply(h, 'taskProgress/test', { error: { code: -32601, message: 'Unknown method' } })
    await expect(call).rejects.toEqual(
      new TaskProgressAdapterError(
        'protocol',
        'Adapter "demo" (test): the plugin does not implement taskProgress/test',
      ),
    )
  })

  it.each([[null], [[1]], ['text'], [5]])(
    'maps a non-object result %j to protocol',
    async (result) => {
      const { h, client } = await enabled()
      const call = client.invoke('demo', 'snapshot', PARAMS, new AbortController().signal)
      await pending(h, 'taskProgress/snapshot')
      reply(h, 'taskProgress/snapshot', { result })
      await expect(call).rejects.toEqual(
        new TaskProgressAdapterError(
          'protocol',
          'Adapter "demo" (snapshot): result must be a JSON object',
        ),
      )
    },
  )

  it('maps a process that exits during the request to protocol', async () => {
    const { h, client } = await enabled()
    const call = client.invoke('demo', 'snapshot', PARAMS, new AbortController().signal)
    await pending(h, 'taskProgress/snapshot')
    h.child('demo').exit(1)
    await expect(call).rejects.toMatchObject({
      code: 'protocol',
      message: 'Adapter "demo" (snapshot): The plugin stopped before it answered.',
    })
  })

  it('times out after 15 s, sends $/cancelRequest, and ignores the late answer', async () => {
    const { h, client } = await enabled()
    vi.useFakeTimers()
    const call = client.invoke('demo', 'snapshot', PARAMS, new AbortController().signal)
    const settled = call.catch((error: unknown) => error)
    await vi.advanceTimersByTimeAsync(0)
    const request = h.requests('demo', 'taskProgress/snapshot').at(-1)
    expect(request).toBeDefined()
    await vi.advanceTimersByTimeAsync(TASK_PROGRESS_TIMEOUT_MS - 1)
    expect(h.child('demo').received.some((m) => m.method === '$/cancelRequest')).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(await settled).toEqual(
      new TaskProgressAdapterError(
        'timeout',
        'Adapter "demo" (snapshot): timed out after 15000 ms',
      ),
    )
    expect(TASK_PROGRESS_TIMEOUT_MS).toBe(15_000)
    expect(h.child('demo').received).toContainEqual({
      jsonrpc: '2.0',
      method: '$/cancelRequest',
      params: { id: request?.id },
    })
    reply(h, 'taskProgress/snapshot', { result: { late: true } })
    await vi.advanceTimersByTimeAsync(0)
    expect(h.spawner.killed).toEqual([])
    expect(client.find('demo')).toMatchObject({ running: true })
  })

  it('cancellation sends $/cancelRequest without restarting the plugin and ignores the late answer', async () => {
    const { h, client } = await enabled()
    const controller = new AbortController()
    const call = client.invoke('demo', 'snapshot', PARAMS, controller.signal)
    await pending(h, 'taskProgress/snapshot')
    const request = h.requests('demo', 'taskProgress/snapshot').at(-1)
    controller.abort()
    await expect(call).rejects.toBeInstanceOf(TaskProgressCancelledError)
    expect(h.child('demo').received).toContainEqual({
      jsonrpc: '2.0',
      method: '$/cancelRequest',
      params: { id: request?.id },
    })
    reply(h, 'taskProgress/snapshot', { result: { late: true } })
    // The process keeps running and still answers the next request.
    const next = client.invoke('demo', 'test', PARAMS, new AbortController().signal)
    await pending(h, 'taskProgress/test')
    reply(h, 'taskProgress/test', { result: { summary: 'ok' } })
    await expect(next).resolves.toEqual({ summary: 'ok' })
    expect(h.spawner.children).toHaveLength(1)
    expect(h.spawner.killed).toEqual([])
  })

  it('an already aborted signal sends nothing', async () => {
    const { h, client } = await enabled()
    const controller = new AbortController()
    controller.abort()
    await expect(client.invoke('demo', 'test', PARAMS, controller.signal)).rejects.toBeInstanceOf(
      TaskProgressCancelledError,
    )
    expect(h.requests('demo')).toEqual([])
  })

  it('a disabled plugin is plugin_disabled without starting it or sending a request', async () => {
    const { h, client } = setup()
    await expect(
      client.invoke('demo', 'snapshot', PARAMS, new AbortController().signal),
    ).rejects.toEqual(
      new TaskProgressAdapterError(
        'plugin_disabled',
        'Adapter "demo" (snapshot): Enable "Demo" in Settings > Plugins.',
      ),
    )
    expect(h.spawner.children).toEqual([])
  })

  it('an enabled plugin that crashed is plugin_unavailable with its status and no request', async () => {
    const { h, client } = setup()
    h.autoInitialize = false
    vi.useFakeTimers()
    await h.plugins.setEnabled('demo', true)
    // Five failed starts in a row: the plugin system stops it as Crashed.
    for (let attempt = 0; attempt < 5; attempt++) {
      await vi.advanceTimersByTimeAsync(0)
      h.child('demo').exit(1)
      await vi.advanceTimersByTimeAsync(30_000)
    }
    expect(h.plugins.listByCapability('task-progress')[0].status).toBe('crashed')
    await expect(
      client.invoke('demo', 'test', PARAMS, new AbortController().signal),
    ).rejects.toEqual(
      new TaskProgressAdapterError(
        'plugin_unavailable',
        'Adapter "demo" (test): plugin "Demo" is not running (status: Crashed). Check it in Settings > Plugins.',
      ),
    )
    expect(h.requests('demo')).toEqual([])
  })

  it('a plugin whose start fails while the request waits is plugin_unavailable', async () => {
    const { h, client } = setup()
    h.autoInitialize = false
    await h.plugins.setEnabled('demo', true)
    const call = client.invoke('demo', 'test', PARAMS, new AbortController().signal)
    await vi.waitFor(() => expect(h.child('demo').received[0]?.method).toBe('initialize'))
    h.child('demo').exit(1)
    await expect(call).rejects.toEqual(
      new TaskProgressAdapterError(
        'plugin_unavailable',
        'Adapter "demo" (test): plugin "Demo" did not start: Plugin process exited with code 1 (status: Error). Check it in Settings > Plugins.',
      ),
    )
    expect(h.requests('demo')).toEqual([])
  })

  it('waits for a starting plugin to initialize inside the deadline', async () => {
    const { h, client } = setup()
    h.autoInitialize = false
    await h.plugins.setEnabled('demo', true)
    expect(client.find('demo')).toMatchObject({ enabled: true, running: false })
    const call = client.invoke('demo', 'test', PARAMS, new AbortController().signal)
    await vi.waitFor(() => expect(h.child('demo').received[0]?.method).toBe('initialize'))
    expect(h.requests('demo')).toEqual([])
    h.child('demo').answer('initialize', { apiVersion: 3 })
    await pending(h, 'taskProgress/test')
    reply(h, 'taskProgress/test', { result: { summary: 'ready' } })
    await expect(call).resolves.toEqual({ summary: 'ready' })
  })

  it('an unknown id is adapter_missing; a legacy adapter id gets the migration message', async () => {
    const { h, client } = setup()
    h.writeLegacyAdapter('old', { id: 'old-progress', name: 'Old progress' })
    await expect(
      client.invoke('ghost', 'test', PARAMS, new AbortController().signal),
    ).rejects.toEqual(
      new TaskProgressAdapterError(
        'adapter_missing',
        'Adapter "ghost" (test): not installed as a task progress plugin.',
      ),
    )
    const legacy = client.invoke('old-progress', 'snapshot', PARAMS, new AbortController().signal)
    await expect(legacy).rejects.toMatchObject({
      code: 'adapter_missing',
      message: expect.stringMatching(
        /^Adapter "old-progress" \(snapshot\): Legacy task progress adapter "Old progress" .* no longer runs\. Legacy adapter manifest "adapter\.json"/,
      ),
    })
  })
})

describe('TaskProgressPluginClient.onStateChanged', () => {
  it('reports enablement, running and removal changes once, never view or stderr updates', async () => {
    const { h, client } = setup([DEMO, { id: 'other', name: 'Other' }])
    const changes: Array<{ pluginId: string; available: boolean }> = []
    const stop = client.onStateChanged((change) => changes.push(change))
    await h.plugins.setEnabled('demo', true)
    await vi.waitFor(() => expect(client.find('demo')?.running).toBe(true))
    expect(changes).toContainEqual({ pluginId: 'demo', available: true })
    expect(changes.every((change) => change.pluginId === 'demo')).toBe(true)
    const count = changes.length
    // stderr output re-emits plugins:changed with no state change.
    h.child('demo').stderr.write('noise\n')
    await vi.waitFor(() =>
      expect(h.plugins.list().find((p) => p.id === 'demo')?.stderrTail).toContain('noise'),
    )
    expect(changes).toHaveLength(count)
    await h.plugins.setEnabled('demo', false)
    expect(changes.at(-1)).toEqual({ pluginId: 'demo', available: false })
    stop()
    await h.plugins.setEnabled('demo', true)
    expect(changes.at(-1)).toEqual({ pluginId: 'demo', available: false })
  })

  it('reports a removed plugin as unavailable', async () => {
    const { h, client } = setup([{ id: 'demo', name: 'Demo', source: 'user' }])
    const changes: Array<{ pluginId: string; available: boolean }> = []
    client.onStateChanged((change) => changes.push(change))
    await h.plugins.remove('demo')
    expect(changes).toEqual([{ pluginId: 'demo', available: false }])
  })
})
