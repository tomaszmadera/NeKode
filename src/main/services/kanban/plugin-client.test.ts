import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { AppError } from '@shared/ipc-error'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  type FakePluginSpec,
  type TaskProgressPluginHarness,
  taskProgressPluginHarness,
} from '../task-progress/task-progress-test-support'
import { KANBAN_TIMEOUT_MS, KanbanPluginClient, type KanbanPluginRequest } from './plugin-client'

// Kanban domain client (spec kanban-adapter-interface, "Kanban adapters as
// plugins (NEKODE-210)", Required verification): a real PluginService over
// scripted plugin processes.

const REQUEST: KanbanPluginRequest = {
  config: { PLANE_API_KEY: 'key' },
  project: { root: '/code/demo' },
  params: { ref: 'DEMO-1' },
}

/** A `kanban` plugin manifest for the shared fake plugin harness. */
function kanbanPlugin(
  id: string,
  name: string,
  options: {
    source?: 'bundled' | 'user'
    kanban?: unknown
    manifest?: Record<string, unknown>
  } = {},
): FakePluginSpec {
  return {
    id,
    name,
    source: options.source,
    manifest: {
      capabilities: ['kanban'],
      ...(options.kanban === undefined ? {} : { kanban: options.kanban }),
      ...options.manifest,
    },
  }
}

const DEMO = kanbanPlugin('demo', 'Demo', {
  kanban: {
    configSchema: [{ key: 'token', label: 'Token', type: 'secret', required: true }],
    agentSkill: 'SKILL.md',
    requiresProjectDirectory: true,
    subtasks: true,
  },
})

let harness: TaskProgressPluginHarness | null = null

afterEach(async () => {
  vi.useRealTimers()
  await harness?.dispose()
  harness = null
})

function setup(specs: FakePluginSpec[] = [DEMO], timeoutMs?: number) {
  harness = taskProgressPluginHarness(specs)
  const log = vi.fn()
  const client = new KanbanPluginClient({
    plugins: harness.plugins,
    userDataPath: harness.userDataPath,
    timeoutMs,
    log,
  })
  return { h: harness, client, log }
}

async function enabled(specs?: FakePluginSpec[], timeoutMs?: number) {
  const result = setup(specs, timeoutMs)
  await result.h.plugins.setEnabled('demo', true)
  await vi.waitFor(() =>
    expect(result.client.find('demo')?.info).toMatchObject({ enabled: true, running: true }),
  )
  return result
}

function reply(h: TaskProgressPluginHarness, method: string, answer: Record<string, unknown>) {
  const request = h.requests('demo', method).at(-1)
  if (request === undefined) throw new Error(`no ${method} request`)
  h.child('demo').send({ id: request.id, ...answer })
}

async function pending(h: TaskProgressPluginHarness, method: string): Promise<void> {
  await vi.waitFor(() => expect(h.requests('demo', method)).not.toHaveLength(0))
}

function writeLegacyKanbanAdapter(userDataPath: string, id: string): string {
  const dir = join(userDataPath, 'kanban-adapters', id)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'adapter.json'), JSON.stringify({ id, name: `${id} legacy` }))
  return dir
}

describe('KanbanPluginClient.list', () => {
  it('lists bundled plugins first, then user plugins, by name, with the kanban section', async () => {
    const { h, client } = setup([
      kanbanPlugin('zeta', 'Zeta bundled'),
      DEMO,
      kanbanPlugin('user-b', 'B user', { source: 'user' }),
      kanbanPlugin('user-a', 'A user', { source: 'user' }),
    ])
    await h.plugins.setEnabled('user-b', true)
    await vi.waitFor(() => expect(client.find('user-b')?.info.running).toBe(true))
    const list = client.list()
    expect(list.map((source) => source.info)).toEqual([
      {
        id: 'demo',
        name: 'Demo',
        configSchema: [{ key: 'token', label: 'Token', type: 'secret', required: true }],
        enabled: false,
        running: false,
        bundled: true,
        subtasks: true,
      },
      {
        id: 'zeta',
        name: 'Zeta bundled',
        configSchema: [],
        enabled: false,
        running: false,
        bundled: true,
      },
      { id: 'user-a', name: 'A user', configSchema: [], enabled: false, running: false },
      { id: 'user-b', name: 'B user', configSchema: [], enabled: true, running: true },
    ])
    expect(list[0]).toMatchObject({ agentSkill: 'SKILL.md', requiresProjectDirectory: true })
    expect(list[0]?.directory).toMatch(/demo$/)
  })

  it('skips a plugin with the reserved local-file id and logs it', () => {
    const { client, log } = setup([kanbanPlugin('local-file', 'Impostor')])
    expect(client.list()).toEqual([])
    expect(client.find('local-file')).toBeNull()
    expect(log).toHaveBeenCalledWith(expect.stringContaining('reserved id "local-file"'))
  })

  it('logs invalid kanban plugins and legacy adapters, and never lists them', () => {
    const { h, client, log } = setup([
      kanbanPlugin('broken', 'Broken', { kanban: { configSchema: [{ key: 'x', type: 'url' }] } }),
    ])
    const legacy = writeLegacyKanbanAdapter(h.userDataPath, 'plane-custom')
    expect(client.list()).toEqual([])
    expect(log).toHaveBeenCalledWith(expect.stringContaining('Kanban plugin "Broken"'))
    expect(log).toHaveBeenCalledWith(
      expect.stringContaining(
        `Legacy Kanban adapter "plane-custom legacy" (${legacy}) no longer runs.`,
      ),
    )
  })
})

describe('KanbanPluginClient.list notices', () => {
  it('logs each notice once while it persists, and again after it reappears', () => {
    const { h, client, log } = setup([
      kanbanPlugin('broken', 'Broken', { kanban: { configSchema: [{ key: 'x', type: 'url' }] } }),
    ])
    const legacy = writeLegacyKanbanAdapter(h.userDataPath, 'plane-custom')
    client.list()
    expect(log).toHaveBeenCalledTimes(2)
    client.list()
    client.list()
    expect(log).toHaveBeenCalledTimes(2)
    rmSync(legacy, { recursive: true })
    client.list()
    expect(log).toHaveBeenCalledTimes(2)
    writeLegacyKanbanAdapter(h.userDataPath, 'plane-custom')
    client.list()
    expect(log).toHaveBeenCalledTimes(3)
    expect(log).toHaveBeenLastCalledWith(
      expect.stringContaining('Legacy Kanban adapter "plane-custom legacy"'),
    )
  })
})

describe('KanbanPluginClient.invoke', () => {
  it('sends kanban/<action> with {config, project, params} and resolves the raw result', async () => {
    const { h, client } = await enabled()
    const call = client.invoke('demo', 'getItem', REQUEST)
    await pending(h, 'kanban/getItem')
    expect(h.requests('demo', 'kanban/getItem').at(-1)?.params).toEqual(REQUEST)
    reply(h, 'kanban/getItem', { result: [1, 2] })
    await expect(call).resolves.toEqual([1, 2])
  })

  it('keeps two concurrent requests apart by id', async () => {
    const { h, client } = await enabled()
    const states = client.invoke('demo', 'listStates', REQUEST)
    const items = client.invoke('demo', 'listItems', REQUEST)
    await pending(h, 'kanban/listStates')
    await pending(h, 'kanban/listItems')
    reply(h, 'kanban/listItems', { result: ['item'] })
    reply(h, 'kanban/listStates', { result: ['state'] })
    await expect(Promise.all([states, items])).resolves.toEqual([['state'], ['item']])
  })

  it.each(['auth', 'network', 'notFound', 'config', 'internal'] as const)(
    'maps a JSON-RPC error with data.code %s to that code with the message',
    async (code) => {
      const { h, client } = await enabled()
      const call = client.invoke('demo', 'listItems', REQUEST)
      await pending(h, 'kanban/listItems')
      reply(h, 'kanban/listItems', {
        error: { code: -32000, message: 'API key rejected', data: { code } },
      })
      await expect(call).rejects.toEqual(
        new AppError(
          code,
          'Kanban plugin "demo" (listItems): API key rejected',
          'kanban:listItems',
        ),
      )
    },
  )

  it.each([
    ['no data', { code: -32000, message: 'detail' }],
    ['an unknown data.code', { code: -32000, message: 'detail', data: { code: 'runtime' } }],
    ['data without an object', { code: -32000, message: 'detail', data: 'auth' }],
  ])('maps an error with %s to internal', async (_name, error) => {
    const { h, client } = await enabled()
    const call = client.invoke('demo', 'test', REQUEST)
    await pending(h, 'kanban/test')
    reply(h, 'kanban/test', { error })
    await expect(call).rejects.toEqual(
      new AppError('internal', 'Kanban plugin "demo" (test): detail', 'kanban:test'),
    )
  })

  it('maps method not found (-32601) to protocol', async () => {
    const { h, client } = await enabled()
    const call = client.invoke('demo', 'listComments', REQUEST)
    await pending(h, 'kanban/listComments')
    reply(h, 'kanban/listComments', { error: { code: -32601, message: 'Unknown method' } })
    await expect(call).rejects.toEqual(
      new AppError(
        'protocol',
        'Kanban plugin "demo" (listComments): the plugin does not implement kanban/listComments',
        'kanban:listComments',
      ),
    )
  })

  it('maps a process that exits during the request to protocol', async () => {
    const { h, client } = await enabled()
    const call = client.invoke('demo', 'listItems', REQUEST)
    await pending(h, 'kanban/listItems')
    h.child('demo').exit(1)
    await expect(call).rejects.toMatchObject({
      code: 'protocol',
      message: expect.stringContaining('Kanban plugin "demo" (listItems)'),
    })
  })

  it('times out after 30 s, sends $/cancelRequest and keeps the plugin running', async () => {
    const { h, client } = await enabled()
    vi.useFakeTimers()
    const call = client.invoke('demo', 'listItems', REQUEST)
    const settled = expect(call).rejects.toEqual(
      new AppError(
        'timeout',
        `Kanban plugin "demo" (listItems): timed out after ${KANBAN_TIMEOUT_MS} ms`,
        'kanban:listItems',
      ),
    )
    await vi.advanceTimersByTimeAsync(KANBAN_TIMEOUT_MS)
    await settled
    const request = h.requests('demo', 'kanban/listItems').at(-1)
    expect(h.requests('demo', '$/cancelRequest').at(-1)?.params).toEqual({ id: request?.id })
    expect(client.find('demo')?.info.running).toBe(true)
  })

  it('a disabled plugin fails with validation without starting it or sending a request', async () => {
    const { h, client } = setup()
    await expect(client.invoke('demo', 'test', REQUEST)).rejects.toEqual(
      new AppError(
        'validation',
        'Kanban plugin "Demo" is disabled. Enable it in Settings > Plugins.',
        'kanban:test',
      ),
    )
    expect(h.spawner.children).toHaveLength(0)
  })

  it('an enabled plugin that crashed is conflict with its status and no request', async () => {
    const { h, client } = await enabled()
    h.child('demo').exit(1)
    await vi.waitFor(() => expect(client.find('demo')?.info.running).toBe(false))
    const sent = h.requests('demo').length
    await expect(client.invoke('demo', 'listItems', REQUEST)).rejects.toMatchObject({
      code: 'conflict',
      message: expect.stringMatching(
        /^Kanban plugin "demo" \(listItems\): plugin "Demo" is not running \(status: /,
      ),
    })
    expect(h.requests('demo')).toHaveLength(sent)
  })

  it('waits for a starting plugin to initialize inside the deadline', async () => {
    const { h, client } = setup()
    h.autoInitialize = false
    await h.plugins.setEnabled('demo', true)
    const call = client.invoke('demo', 'test', REQUEST)
    await vi.waitFor(() => expect(h.requests('demo', 'initialize')).toHaveLength(1))
    const init = h.requests('demo', 'initialize')[0]
    h.child('demo').send({ id: init?.id, result: { apiVersion: 3 } })
    await pending(h, 'kanban/test')
    reply(h, 'kanban/test', { result: {} })
    await expect(call).resolves.toEqual({})
  })

  it('a plugin whose start fails while the request waits is conflict', async () => {
    const { h, client } = setup()
    h.autoInitialize = false
    await h.plugins.setEnabled('demo', true)
    const call = client.invoke('demo', 'test', REQUEST)
    await vi.waitFor(() => expect(h.requests('demo', 'initialize')).toHaveLength(1))
    h.child('demo').exit(1)
    await expect(call).rejects.toMatchObject({
      code: 'conflict',
      message: expect.stringContaining('Kanban plugin "demo" (test): plugin "Demo" is not running'),
    })
  })

  it('an unknown id is not_found; a legacy adapter id adds the migration notice', async () => {
    const { h, client } = setup()
    await expect(client.invoke('plane', 'test', REQUEST)).rejects.toEqual(
      new AppError('not_found', 'Kanban plugin "plane" is not installed.', 'kanban:test'),
    )
    const legacy = writeLegacyKanbanAdapter(h.userDataPath, 'plane')
    await expect(client.invoke('plane', 'test', REQUEST)).rejects.toMatchObject({
      code: 'not_found',
      message: expect.stringContaining(
        `Kanban plugin "plane" is not installed. Legacy Kanban adapter "plane legacy" (${legacy}) no longer runs.`,
      ),
    })
  })
})
