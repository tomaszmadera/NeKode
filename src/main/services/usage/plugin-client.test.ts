import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { UsageMetric, UsageReportDocument } from '@shared/contracts/usage-contract'
import { AppError, type AppErrorCode } from '@shared/ipc-error'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  type FakePluginSpec,
  type TaskProgressPluginHarness,
  taskProgressPluginHarness,
} from '../task-progress/task-progress-test-support'
import {
  assertLiveRefresh,
  USAGE_TIMEOUT_MS,
  UsagePluginClient,
  UsagePluginUnavailableError,
} from './plugin-client'

// Usage domain client (usage-quota spec, "Usage adapters as plugins (NEKODE-211)", Required
// verification): a real PluginService over scripted plugin processes. Expected messages come from
// P5-P9 and the former per-code next actions.

const SECTION = {
  sourceKind: 'api',
  capabilities: ['window'],
  minimumRefreshSeconds: 60,
  configSchema: [{ key: 'token', label: 'Token', type: 'secret', required: true }],
}

/** A `usage` plugin manifest for the shared fake plugin harness. */
function usagePlugin(
  id: string,
  name: string,
  options: {
    source?: 'bundled' | 'user'
    usage?: unknown
    manifest?: Record<string, unknown>
  } = {},
): FakePluginSpec {
  return {
    id,
    name,
    source: options.source,
    manifest: {
      capabilities: ['usage'],
      usage: options.usage ?? SECTION,
      ...options.manifest,
    },
  }
}

const DEMO = usagePlugin('demo', 'Demo', {
  usage: {
    ...SECTION,
    refreshOptions: ['subscriptions'],
    errorActions: { config: 'Check the demo token.' },
    errorReasons: { 'catalog-empty': { code: 'config', message: 'Assign sources in the Hub.' } },
  },
  manifest: { description: 'Reads the demo quota.' },
})

let harness: TaskProgressPluginHarness | null = null

afterEach(async () => {
  vi.useRealTimers()
  await harness?.dispose()
  harness = null
})

function setup(specs: FakePluginSpec[] = [DEMO], timeoutMs?: number) {
  harness = taskProgressPluginHarness(specs)
  const client = new UsagePluginClient({
    plugins: harness.plugins,
    userDataPath: harness.userDataPath,
    timeoutMs,
  })
  const adapter = (id = 'demo') => {
    const found = client.list().find((entry) => entry.id === id)
    if (found === undefined) throw new Error(`no usage plugin ${id}`)
    return found
  }
  return { h: harness, client, adapter }
}

async function enabled(specs?: FakePluginSpec[], timeoutMs?: number) {
  const result = setup(specs, timeoutMs)
  await result.h.plugins.setEnabled('demo', true)
  await vi.waitFor(() => expect(result.adapter()).toMatchObject({ enabled: true, running: true }))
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

const signal = () => new AbortController().signal

/** One schema 2 report for connection `account`; every metric label names its subscription. */
function document(metrics: Partial<UsageMetric>[] = [{}]): UsageReportDocument {
  return {
    schemaVersion: 2,
    reports: [
      {
        id: 'account',
        serviceId: 'demo',
        label: 'Demo',
        sourceKind: 'api',
        status: 'available',
        subscriptions: [{ id: 'plan', label: 'Plan' }],
        metrics: metrics.map((metric, i) => ({
          id: `m${i}`,
          label: `Plan M${i}`,
          subscriptionId: 'plan',
          kind: 'window',
          state: 'available',
          observedAt: '2026-01-01T00:00:00Z',
          usedPercent: 10,
          ...metric,
        })),
      },
    ],
  }
}

function writeLegacyUsageAdapter(userDataPath: string, id: string): string {
  const dir = join(userDataPath, 'usage-adapters', id)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'usage-adapter.json'), JSON.stringify({ id, name: `${id} legacy` }))
  return dir
}

describe('UsagePluginClient.list (P2)', () => {
  it('lists bundled plugins, then user plugins, each by name, then invalid ones', async () => {
    const { h, client } = setup([
      usagePlugin('zeta', 'Zeta bundled'),
      DEMO,
      usagePlugin('user-b', 'B user', { source: 'user' }),
      usagePlugin('user-a', 'A user', { source: 'user' }),
      usagePlugin('broken', 'Broken', { usage: { ...SECTION, providerId: 'x' } }),
    ])
    await h.plugins.setEnabled('user-b', true)
    await vi.waitFor(() =>
      expect(client.list().find((entry) => entry.id === 'user-b')?.running).toBe(true),
    )
    const list = client.list()
    expect(list.map((entry) => [entry.id, entry.enabled, entry.running])).toEqual([
      ['demo', false, false],
      ['zeta', false, false],
      ['user-a', false, false],
      ['user-b', true, true],
      ['bundled:broken', false, false],
    ])
    expect(list[0]).toMatchObject({
      name: 'Demo',
      description: 'Reads the demo quota.',
      bundled: true,
      sourceKind: 'api',
      capabilities: ['window'],
      minimumRefreshSeconds: 60,
      configSchema: SECTION.configSchema,
      refreshOptions: ['subscriptions'],
      // A bundled `node` plugin runs on the NeKode executable (P12).
      invocation: { command: process.execPath, args: ['index.cjs'] },
    })
    expect(list[0]?.directory).toMatch(/demo$/)
    expect(list[0]?.error).toBeUndefined()
    expect(list[2]).toMatchObject({ invocation: { command: 'node', args: ['index.cjs'] } })
    expect(list[2]?.bundled).toBeUndefined()
    expect(list[4]?.error).toBe('Invalid plugin.json: usage has unknown field "providerId"')
  })

  it('keeps the ids of removed passive sources unusable (L7)', () => {
    const { client } = setup([usagePlugin('usage-file', 'Impostor')])
    expect(client.list()[0]?.error).toBe(
      'This adapter id belongs to a removed NeKode service. Give it another id.',
    )
  })

  it('never lists a legacy adapter in <userData>/usage-adapters', () => {
    const { h, client } = setup([])
    writeLegacyUsageAdapter(h.userDataPath, 'personal-data-hub')
    expect(client.list()).toEqual([])
  })
})

describe('UsagePluginClient.read', () => {
  it('sends usage/read with {config, connectionId} and returns the validated document', async () => {
    const { h, client, adapter } = await enabled()
    const call = client.read(adapter(), { token: 'secret' }, 'account', signal())
    await pending(h, 'usage/read')
    expect(h.requests('demo', 'usage/read').at(-1)?.params).toEqual({
      config: { token: 'secret' },
      connectionId: 'account',
    })
    reply(h, 'usage/read', { result: { data: document(), refreshableSubscriptions: ['plan'] } })
    const result = await call
    expect(result.reports[0]?.metrics[0]?.id).toBe('m0')
    expect(result.refresh).toBeNull()
    expect(result.refreshableSubscriptions).toEqual(['plan'])
    expect(JSON.stringify(result)).not.toContain('refreshableSubscriptions')
  })

  it('sends usage/refresh with the partial capability and the selection (P4, A7, U6)', async () => {
    const { h, client, adapter } = await enabled()
    const call = client.read(adapter(), {}, 'account', signal(), 'refresh', {
      refreshSources: ['hub-claude'],
      refreshSubscriptions: ['plan'],
    })
    await pending(h, 'usage/refresh')
    expect(h.requests('demo', 'usage/refresh').at(-1)?.params).toEqual({
      config: {},
      connectionId: 'account',
      capabilities: ['partial-refresh-v1'],
      refreshSources: ['hub-claude'],
      refreshSubscriptions: ['plan'],
    })
    const refresh = {
      status: 'success',
      requestId: 'request-1',
      measurementId: 'measurement-1',
      reportId: 'report-1',
      sources: [
        {
          sourceId: 'hub',
          status: 'succeeded',
          windows: [{ metricId: 'm0', status: 'succeeded' }],
        },
      ],
    }
    reply(h, 'usage/refresh', { result: { data: document(), refresh } })
    expect((await call).refresh).toMatchObject({ status: 'success', requestId: 'request-1' })
  })

  it('rejects a selection the plugin does not declare or outside a refresh, without a request', async () => {
    const { h, client, adapter } = await enabled([DEMO, usagePlugin('plain', 'Plain')])
    for (const [target, action, subscriptions] of [
      [adapter('plain'), 'refresh', ['plan']],
      [adapter(), 'read', ['plan']],
      [adapter(), 'refresh', []],
      [adapter(), 'refresh', ['plan', 'plan']],
      [adapter(), 'refresh', ['Not Valid']],
      [adapter(), 'refresh', Array.from({ length: 21 }, (_, i) => `s-${i}`)],
    ] as const)
      await expect(
        client.read(target, {}, 'account', signal(), action, {
          refreshSubscriptions: [...subscriptions],
        }),
      ).rejects.toEqual(
        new AppError('validation_error', 'Invalid usage refresh subscription selection.'),
      )
    await expect(
      client.read(adapter(), {}, 'account', signal(), 'refresh', { refreshSources: [] }),
    ).rejects.toEqual(new AppError('validation_error', 'Invalid usage refresh source selection.'))
    expect(h.requests('demo', 'usage/refresh')).toHaveLength(0)
  })

  it('keeps two concurrent requests apart by id', async () => {
    const { h, client, adapter } = await enabled()
    const first = client.read(adapter(), {}, 'account', signal())
    const second = client.read(adapter(), {}, 'account', signal(), 'refresh')
    await pending(h, 'usage/read')
    await pending(h, 'usage/refresh')
    reply(h, 'usage/refresh', { result: { data: document([{ usedPercent: 2 }]) } })
    reply(h, 'usage/read', { result: { data: document([{ usedPercent: 1 }]) } })
    const results = await Promise.all([first, second])
    expect(results.map((result) => result.reports[0]?.metrics[0]?.usedPercent)).toEqual([1, 2])
  })

  it.each([
    [{ code: 'config', reason: 'catalog-empty' }, 'config', 'Assign sources in the Hub.'],
    [{ code: 'config', reason: 'unknown-reason' }, 'config', 'Check the demo token.'],
    [{ code: 'config', reason: 'constructor' }, 'config', 'Check the demo token.'],
    [
      { code: 'auth', reason: 'catalog-empty' },
      'auth',
      'Sign in with the CLI or account this adapter uses, then retry.',
    ],
    [
      { code: 'unsupported' },
      'unsupported',
      'Update the CLI or adapter to a supported version, then retry.',
    ],
    [{ code: 'network' }, 'network', 'Check the account and retry.'],
  ])('maps error data %j to %s with a fixed next action (P7)', async (data, code, action) => {
    const { h, client, adapter } = await enabled()
    const call = client.read(adapter(), {}, 'account', signal())
    await pending(h, 'usage/read')
    reply(h, 'usage/read', { error: { code: -32000, message: 'fixture-secret', data } })
    const error = await call.catch((e: unknown) => e)
    expect(error).toEqual(new AppError(code as AppErrorCode, `Usage source ${code}. ${action}`))
    expect(JSON.stringify(error)).not.toContain('fixture-secret')
  })

  it('keeps a valid retryAfterSeconds of a rate-limited failure', async () => {
    const { h, client, adapter } = await enabled()
    const call = client.read(adapter(), {}, 'account', signal())
    await pending(h, 'usage/read')
    reply(h, 'usage/read', {
      error: { code: -32000, message: 'x', data: { code: 'rate_limited', retryAfterSeconds: 120 } },
    })
    await expect(call).rejects.toMatchObject({ code: 'rate_limited', retryAfterSeconds: 120 })
  })

  it.each([
    ['no data', { code: -32000, message: 'fixture-secret' }],
    ['an unknown data.code', { code: -32000, message: 'fixture-secret', data: { code: 'teapot' } }],
    ['data that is not an object', { code: -32000, message: 'fixture-secret', data: 'auth' }],
    [
      'a retry deadline out of range',
      { code: -32000, message: 'x', data: { code: 'rate_limited', retryAfterSeconds: 86_401 } },
    ],
  ])('maps an error with %s to protocol without its text', async (_name, error) => {
    const { h, client, adapter } = await enabled()
    const call = client.read(adapter(), {}, 'account', signal())
    await pending(h, 'usage/read')
    reply(h, 'usage/read', { error })
    await expect(call).rejects.toEqual(
      new AppError('protocol', 'Invalid usage plugin failure response.'),
    )
  })

  it('maps method not found (-32601) to protocol', async () => {
    const { h, client, adapter } = await enabled()
    const call = client.read(adapter(), {}, 'account', signal(), 'refresh')
    await pending(h, 'usage/refresh')
    reply(h, 'usage/refresh', { error: { code: -32601, message: 'Unknown method' } })
    await expect(call).rejects.toEqual(
      new AppError('protocol', 'Usage plugin does not implement usage/refresh.'),
    )
  })

  it('maps a process that exits during the request to protocol', async () => {
    const { h, client, adapter } = await enabled()
    const call = client.read(adapter(), {}, 'account', signal())
    await pending(h, 'usage/read')
    h.child('demo').exit(1)
    await expect(call).rejects.toEqual(
      new AppError('protocol', 'Usage plugin stopped or broke the protocol during the request.'),
    )
  })

  it.each([
    ['a result without data', {}],
    ['an array', []],
    [
      'a document whose metric has providerId (U5)',
      { data: { ...document(), reports: [{ ...document().reports[0], providerId: 'x' }] } },
    ],
    [
      'an undeclared metric subscription (U3)',
      { data: document([{ subscriptionId: 'other', label: 'Other weekly' }]) },
    ],
    [
      'an invalid refresh result',
      { data: document(), refresh: { status: 'running', requestId: 'r', sources: [] } },
    ],
    [
      'an undeclared refreshable subscription (U3)',
      { data: document(), refreshableSubscriptions: ['other'] },
    ],
    [
      'a malformed refreshable subscription list',
      { data: document(), refreshableSubscriptions: 'plan' },
    ],
    ['a result over 1 MiB', { data: document(), padding: 'x'.repeat(1024 * 1024) }],
  ])('fails %s as protocol (P4, P7)', async (_name, result) => {
    const { h, client, adapter } = await enabled()
    const call = client.read(adapter(), {}, 'account', signal())
    await pending(h, 'usage/read')
    reply(h, 'usage/read', { result })
    await expect(call).rejects.toMatchObject({ code: 'protocol' })
  })

  it('times out after 30 s, sends $/cancelRequest and keeps the plugin running (P6)', async () => {
    const { h, client, adapter } = await enabled()
    vi.useFakeTimers()
    const call = client.read(adapter(), {}, 'account', signal())
    const settled = expect(call).rejects.toEqual(
      new AppError('timeout', 'Usage adapter timed out. Retry the account.'),
    )
    await vi.advanceTimersByTimeAsync(USAGE_TIMEOUT_MS)
    await settled
    const request = h.requests('demo', 'usage/read').at(-1)
    expect(h.requests('demo', '$/cancelRequest').at(-1)?.params).toEqual({ id: request?.id })
    expect(adapter().running).toBe(true)
  })

  it('cancels an aborted read with $/cancelRequest and keeps the plugin running (P6)', async () => {
    const { h, client, adapter } = await enabled()
    const controller = new AbortController()
    const call = client.read(adapter(), {}, 'account', controller.signal, 'refresh')
    await pending(h, 'usage/refresh')
    controller.abort()
    await expect(call).rejects.toEqual(new AppError('config', 'Usage request was cancelled.'))
    const request = h.requests('demo', 'usage/refresh').at(-1)
    expect(h.requests('demo', '$/cancelRequest').at(-1)?.params).toEqual({ id: request?.id })
    expect(adapter().running).toBe(true)
  })

  it('a disabled plugin fails with config and the P5 message without starting it', async () => {
    const { h, client, adapter } = setup()
    const error = await client.read(adapter(), {}, 'account', signal()).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(UsagePluginUnavailableError)
    expect(error).toMatchObject({
      code: 'config',
      message: 'Usage plugin "Demo" is disabled. Enable it in Settings > Plugins.',
    })
    expect(h.spawner.children).toHaveLength(0)
  })

  it('an enabled plugin that crashed fails with its status and sends no request (P5)', async () => {
    const { h, client, adapter } = await enabled()
    h.child('demo').exit(1)
    await vi.waitFor(() => expect(adapter().running).toBe(false))
    const error = await client.read(adapter(), {}, 'account', signal()).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(UsagePluginUnavailableError)
    expect(error).toMatchObject({
      code: 'config',
      message: expect.stringMatching(
        /^Usage plugin "Demo" is not running \(status: \w+\)\. Check it in Settings > Plugins\.$/,
      ),
    })
    expect(h.requests('demo', 'usage/read')).toHaveLength(0)
  })

  it('waits for a starting plugin to initialize inside the deadline', async () => {
    const { h, client, adapter } = setup()
    h.autoInitialize = false
    await h.plugins.setEnabled('demo', true)
    const call = client.read(adapter(), {}, 'account', signal())
    await vi.waitFor(() => expect(h.requests('demo', 'initialize')).toHaveLength(1))
    const init = h.requests('demo', 'initialize')[0]
    h.child('demo').send({ id: init?.id, result: { apiVersion: 3 } })
    await pending(h, 'usage/read')
    reply(h, 'usage/read', { result: { data: document() } })
    await expect(call).resolves.toMatchObject({ schemaVersion: 2 })
  })

  it('a plugin whose start fails while the request waits is not running (P5)', async () => {
    const { h, client, adapter } = setup()
    h.autoInitialize = false
    await h.plugins.setEnabled('demo', true)
    const call = client.read(adapter(), {}, 'account', signal())
    await vi.waitFor(() => expect(h.requests('demo', 'initialize')).toHaveLength(1))
    h.child('demo').exit(1)
    const error = await call.catch((e: unknown) => e)
    expect(error).toBeInstanceOf(UsagePluginUnavailableError)
    expect(error).toMatchObject({
      message: expect.stringContaining('Usage plugin "Demo" is not running (status: '),
    })
  })

  it('a missing plugin is config; a legacy adapter id adds the migration notice (P9)', async () => {
    const { h, client, adapter } = setup()
    const gone = { ...adapter(), id: 'personal-data-hub' }
    await expect(client.read(gone, {}, 'account', signal())).rejects.toEqual(
      new AppError('config', 'Usage plugin "personal-data-hub" is not installed.'),
    )
    const legacy = writeLegacyUsageAdapter(h.userDataPath, 'personal-data-hub')
    expect(client.missingError('personal-data-hub')).toMatchObject({
      code: 'config',
      message: expect.stringContaining(
        `Usage plugin "personal-data-hub" is not installed. Legacy usage adapter "personal-data-hub legacy" (${legacy}) no longer runs. Legacy adapter manifest "usage-adapter.json" (usage)`,
      ),
    })
    expect(h.spawner.children).toHaveLength(0)
  })
})

describe('live refresh validation (spec L3)', () => {
  const start = Date.parse('2026-10-23T12:00:00.500Z')
  it('accepts available metrics observed in the request second or later', () => {
    expect(() =>
      assertLiveRefresh(
        document([
          { observedAt: '2026-10-23T12:00:00Z' },
          { observedAt: '2026-10-23T12:00:07.250Z' },
          { state: 'unavailable', observedAt: null, usedPercent: null, reason: 'not_reported' },
        ]),
        start,
      ),
    ).not.toThrow()
  })
  it.each([
    ['an earlier second', '2026-10-23T11:59:59.999Z'],
    ['no observation time', null],
  ])('rejects an available metric with %s as a protocol failure', (_name, observedAt) => {
    expect(() =>
      assertLiveRefresh(document([{ observedAt: '2026-10-23T12:00:01Z' }, { observedAt }]), start),
    ).toThrow(
      expect.objectContaining({
        code: 'protocol',
        message: 'Usage adapter did not return a live refresh.',
      }),
    )
  })
})
