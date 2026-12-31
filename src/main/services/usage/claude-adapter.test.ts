import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { parseUsageDocument, usageSlices } from '@shared/contracts/usage-contract'
import { afterEach, describe, expect, it } from 'vitest'

// Claude reader (usage-quota spec L10-L14, acceptance LA5, NEKODE-211 P11-P13). Every
// credential here is a sanitized fixture in a temporary config directory; no test reads a real
// ~/.claude directory or calls api.anthropic.com.
const directory = resolve(__dirname, '../../../../plugins/usage-quota')
const claude = createRequire(__filename)(join(directory, 'claude.cjs')) as {
  TOTAL_DEADLINE_MS: number
  collect(options: Record<string, unknown>): Promise<unknown>
}

const TOKEN = 'fixture-access-token-0123456789'
const REFRESH = 'fixture-refresh-token-9876543210'
const NOW = new Date('2026-10-23T12:00:00.000Z')
// Valid for the fixed NOW and for process tests that run on the real clock.
const FUTURE = Math.max(NOW.getTime(), Date.now()) + 86_400_000
const BODY = {
  five_hour: { utilization: 37, resets_at: '2026-10-23T14:59:59.943648+00:00' },
  seven_day: { utilization: 12.5, resets_at: '2026-10-27T09:00:00.123456+00:00' },
  seven_day_opus: { utilization: 99, resets_at: null },
  extra_usage: { is_enabled: false },
}

const roots: string[] = []
afterEach(() => {
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true })
})
function configDir(
  oauth: unknown = { accessToken: TOKEN, refreshToken: REFRESH, expiresAt: FUTURE },
) {
  const dir = mkdtempSync(join(tmpdir(), 'nekode-claude-config-'))
  roots.push(dir)
  if (oauth !== null)
    writeFileSync(join(dir, '.credentials.json'), JSON.stringify({ claudeAiOauth: oauth }))
  return dir
}

interface Call {
  url: string
  init: { method?: string; headers?: Record<string, string>; redirect?: string }
}
function fakeFetch(
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
  calls: Call[] = [],
) {
  return async (url: string, init: Call['init']) => {
    calls.push({ url, init })
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json', ...headers },
    })
  }
}
const failure = (promise: Promise<unknown>) =>
  promise.then(
    () => null,
    (e: unknown) => e as { code: string; message: string; retryAfterSeconds?: number },
  )
const run = (options: Record<string, unknown>) =>
  claude.collect({
    connectionId: 'claude-account',
    env: { CLAUDE_CONFIG_DIR: configDir() },
    now: () => NOW,
    homedir: () => join(tmpdir(), 'nekode-no-claude-home'),
    ...options,
  })

describe('Claude Code usage adapter', () => {
  it('maps both windows with one GET carrying only the two headers (L12, L13)', async () => {
    const calls: Call[] = []
    const document = await run({ fetch: fakeFetch(200, BODY, {}, calls) })
    expect(calls).toHaveLength(1)
    expect(calls[0].url).toBe('https://api.anthropic.com/api/oauth/usage')
    expect(calls[0].init).toMatchObject({ method: 'GET', redirect: 'error' })
    expect(calls[0].init.headers).toEqual({
      Accept: 'application/json',
      Authorization: `Bearer ${TOKEN}`,
      'anthropic-beta': 'oauth-2025-04-20',
    })
    const parsed = parseUsageDocument(document, NOW.getTime())
    expect(parsed.reports).toHaveLength(1)
    // U12: the service is Claude Code; the subscription is Claude.
    expect(parsed.reports[0]).toMatchObject({
      id: 'claude-account',
      serviceId: 'usage-quota',
      sourceKind: 'api',
      status: 'available',
      subscriptions: [{ id: 'claude', label: 'Claude' }],
    })
    const [five, seven] = parsed.reports[0].metrics
    expect(parsed.reports[0].metrics).toHaveLength(2)
    expect(five).toMatchObject({
      id: 'five_hour',
      label: 'Claude 5-hour window',
      subscriptionId: 'claude',
      kind: 'window',
      state: 'available',
      usedPercent: 37,
      windowDurationSeconds: 18_000,
      resetsAt: '2026-10-23T14:59:59.943Z',
      periodStart: '2026-10-23T09:59:59.943Z',
      observedAt: NOW.toISOString(),
    })
    expect(seven).toMatchObject({
      id: 'seven_day',
      label: 'Claude 7-day window',
      subscriptionId: 'claude',
      usedPercent: 12.5,
      windowDurationSeconds: 604_800,
      resetsAt: '2026-10-27T09:00:00.123Z',
      periodStart: '2026-10-20T09:00:00.123Z',
    })
    expect(usageSlices(seven, NOW.getTime())?.shares).toHaveLength(7)
    expect(usageSlices(five, NOW.getTime())).toBeNull()
    const text = JSON.stringify(document)
    for (const leaked of [TOKEN, REFRESH, 'opus', 'extra_usage']) expect(text).not.toContain(leaked)
  })

  it('reports missing windows as not reported and keeps a percentage without a reset', async () => {
    const document = await run({
      fetch: fakeFetch(200, { five_hour: null, seven_day: { utilization: 40, resets_at: null } }),
    })
    const parsed = parseUsageDocument(document, NOW.getTime())
    const [five, seven] = parsed.reports[0].metrics
    expect(five).toMatchObject({ id: 'five_hour', state: 'unavailable', reason: 'not_reported' })
    expect(seven).toMatchObject({ id: 'seven_day', state: 'available', usedPercent: 40 })
    expect(seven.resetsAt ?? null).toBeNull()
    expect(seven.periodStart ?? null).toBeNull()
    const nullUse = await run({
      fetch: fakeFetch(200, { seven_day: { utilization: null, resets_at: null } }),
    })
    const metrics = parseUsageDocument(nullUse, NOW.getTime()).reports[0].metrics
    expect(metrics.map((m) => [m.id, m.state, m.reason])).toEqual([
      ['five_hour', 'unavailable', 'not_reported'],
      ['seven_day', 'unavailable', 'not_reported'],
    ])
    expect(parseUsageDocument(nullUse, NOW.getTime()).reports[0].status).toBe('unavailable')
  })

  it('resolves the config directory from CLAUDE_CONFIG_DIR, then the home directory (L11)', async () => {
    const fromEnv = configDir()
    const home = mkdtempSync(join(tmpdir(), 'nekode-claude-home-'))
    roots.push(home)
    mkdirSync(join(home, '.claude'))
    writeFileSync(
      join(home, '.claude', '.credentials.json'),
      JSON.stringify({ claudeAiOauth: { accessToken: 'fixture-home-token', expiresAt: FUTURE } }),
    )
    const header = async (options: Record<string, unknown>) => {
      const calls: Call[] = []
      await run({ fetch: fakeFetch(200, BODY, {}, calls), ...options })
      return calls[0].init.headers?.Authorization
    }
    expect(await header({ env: { CLAUDE_CONFIG_DIR: fromEnv }, homedir: () => home })).toBe(
      `Bearer ${TOKEN}`,
    )
    expect(await header({ env: {}, homedir: () => home })).toBe('Bearer fixture-home-token')
    const calls: Call[] = []
    expect(
      await failure(
        run({
          env: { CLAUDE_CONFIG_DIR: 'relative/.claude' },
          fetch: fakeFetch(200, BODY, {}, calls),
        }),
      ),
    ).toMatchObject({
      code: 'config',
      message: 'CLAUDE_CONFIG_DIR must be an absolute path.',
    })
    expect(calls).toHaveLength(0)
  })

  it.each([
    ['a missing credentials file', null],
    ['a missing token', { expiresAt: FUTURE }],
    ['an expired token', { accessToken: TOKEN, expiresAt: NOW.getTime() - 1 }],
    ['a missing expiry', { accessToken: TOKEN }],
  ])('fails %s as auth without a request (L12)', async (_name, oauth) => {
    const calls: Call[] = []
    const error = await failure(
      run({
        env: { CLAUDE_CONFIG_DIR: configDir(oauth) },
        fetch: fakeFetch(200, BODY, {}, calls),
      }),
    )
    expect(error).toMatchObject({ code: 'auth' })
    expect(calls).toHaveLength(0)
    expect(JSON.stringify(error)).not.toContain(TOKEN)
  })

  it('refuses a credentials file over 64 KiB without a request', async () => {
    const dir = configDir(null)
    writeFileSync(
      join(dir, '.credentials.json'),
      JSON.stringify({
        claudeAiOauth: { accessToken: TOKEN, expiresAt: FUTURE },
        padding: 'x'.repeat(64 * 1024),
      }),
    )
    const calls: Call[] = []
    const error = await failure(
      run({ env: { CLAUDE_CONFIG_DIR: dir }, fetch: fakeFetch(200, BODY, {}, calls) }),
    )
    expect(error).toMatchObject({ code: 'auth' })
    expect(calls).toHaveLength(0)
  })

  it('never writes the credentials file and never sends the refresh token', async () => {
    const dir = configDir()
    const file = join(dir, '.credentials.json')
    const before = { text: readFileSync(file, 'utf8'), mtime: statSync(file).mtimeMs }
    const calls: Call[] = []
    await run({ env: { CLAUDE_CONFIG_DIR: dir }, fetch: fakeFetch(200, BODY, {}, calls) })
    await failure(run({ env: { CLAUDE_CONFIG_DIR: dir }, fetch: fakeFetch(401, {}) }))
    expect(readFileSync(file, 'utf8')).toBe(before.text)
    expect(statSync(file).mtimeMs).toBe(before.mtime)
    expect(JSON.stringify(calls)).not.toContain(REFRESH)
  })

  it.each([
    [401, {}, 'auth', undefined],
    [403, {}, 'auth', undefined],
    [429, { 'retry-after': '120' }, 'rate_limited', 120],
    [429, {}, 'rate_limited', 300],
    [429, { 'retry-after': '999999' }, 'rate_limited', 86_400],
    [500, {}, 'protocol', undefined],
    [404, {}, 'protocol', undefined],
  ])('maps HTTP %i as L14', async (status, headers, code, retryAfterSeconds) => {
    const error = await failure(
      run({ fetch: fakeFetch(status, { error: { message: `body ${TOKEN}` } }, headers) }),
    )
    expect(error).toMatchObject({ code })
    expect(error?.retryAfterSeconds).toBe(retryAfterSeconds)
    expect(error?.message).not.toContain('body')
    expect(JSON.stringify(error)).not.toContain(TOKEN)
  })

  it.each([
    ['invalid JSON', '{not json'],
    ['an array', '[]'],
    ['a non-numeric utilization', { five_hour: { utilization: '37', resets_at: null } }],
    ['a negative utilization', { five_hour: { utilization: -1, resets_at: null } }],
    ['an invalid reset time', { seven_day: { utilization: 1, resets_at: 'tomorrow' } }],
    ['a window that is not an object', { seven_day: 5 }],
  ])('fails %s as protocol', async (_name, body) => {
    expect(await failure(run({ fetch: fakeFetch(200, body) }))).toMatchObject({
      code: 'protocol',
    })
  })

  it('maps a connection failure to network and a silent server to timeout', async () => {
    const network = await failure(
      run({
        fetch: async () => {
          throw new TypeError(`fetch failed ${TOKEN}`)
        },
      }),
    )
    expect(network).toMatchObject({ code: 'network' })
    expect(JSON.stringify(network)).not.toContain(TOKEN)
    const timeout = await failure(
      run({
        timeoutMs: 20,
        fetch: (_url: string, init: { signal: AbortSignal }) =>
          new Promise((_resolve, reject) =>
            init.signal.addEventListener('abort', () => reject(new Error('aborted'))),
          ),
      }),
    )
    expect(timeout).toMatchObject({ code: 'timeout' })
  })

  it('keeps a 10-second deadline and ignores a non-loopback base URL override', async () => {
    expect(claude.TOTAL_DEADLINE_MS).toBe(10_000)
    const calls: Call[] = []
    await run({
      env: {
        CLAUDE_CONFIG_DIR: configDir(),
        NEKODE_USAGE_TEST_BASE_URL: 'https://attacker.example',
      },
      fetch: fakeFetch(200, BODY, {}, calls),
    })
    expect(calls[0].url).toBe('https://api.anthropic.com/api/oauth/usage')
  })
})
