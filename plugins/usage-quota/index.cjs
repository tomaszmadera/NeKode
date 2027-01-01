const { execFile } = require('node:child_process')
const { createHash } = require('node:crypto')
const { readFile } = require('node:fs/promises')
const { homedir } = require('node:os')
const { join, isAbsolute } = require('node:path')
const { promisify } = require('node:util')
const { runUsagePlugin } = require('../shared/usage-plugin.cjs')
const codex = require('./codex.cjs')
const claude = require('./claude.cjs')

const run = promisify(execFile)
const timeout = 10000
const maxBytes = 1024 * 1024
const serviceId = 'usage-quota'

function fail(code, retryAfterSeconds) {
  throw Object.assign(new Error('Cannot read subscription limits.'), { code, retryAfterSeconds })
}

function json(text, code = 'protocol') {
  try {
    return JSON.parse(text)
  } catch {
    fail(code)
  }
}

function cliEnv(homeKey) {
  const allowed = new Set([
    'PATH',
    'PATHEXT',
    'HOME',
    'USERPROFILE',
    'SYSTEMROOT',
    'WINDIR',
    'APPDATA',
    'LOCALAPPDATA',
    'TEMP',
    'TMP',
    'TMPDIR',
    'LANG',
    'XDG_CONFIG_HOME',
    'XDG_DATA_HOME',
    'XDG_RUNTIME_DIR',
    'DBUS_SESSION_BUS_ADDRESS',
    homeKey,
  ])
  return Object.fromEntries(
    Object.entries(process.env).filter(([name]) => allowed.has(name.toUpperCase())),
  )
}

async function get(url, headers, signal) {
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(timeout)])
  try {
    const response = await fetch(url, {
      headers: { Accept: 'application/json', ...headers },
      signal: deadline,
      redirect: 'error',
    })
    if (!response.ok) {
      await response.body?.cancel()
      if (response.status === 429)
        fail('rate_limited', claude.retryAfter(response.headers.get('retry-after'), new Date()))
      if ([401, 403].includes(response.status)) fail('auth')
      fail('network')
    }
    const chunks = []
    let size = 0
    for await (const chunk of response.body) {
      size += chunk.length
      if (size > maxBytes) fail('protocol')
      chunks.push(chunk)
    }
    return json(Buffer.concat(chunks).toString('utf8'))
  } catch (error) {
    if (deadline.aborted) fail('timeout')
    if (['rate_limited', 'auth', 'network', 'protocol'].includes(error.code)) throw error
    fail('network')
  }
}

function instant(raw) {
  if (typeof raw !== 'string' || !/^\d{4}-\d\d-\d\dT.*(?:Z|[+-]\d\d:\d\d)$/.test(raw)) return null
  return Number.isFinite(Date.parse(raw)) ? new Date(raw).toISOString() : null
}

function percent(value) {
  return Number.isFinite(value) && value >= 0 && value <= 100
}

function agyFailure(text) {
  if (/sign in|login required|not logged in/i.test(text)) fail('auth')
  if (/rate limit|too many requests/i.test(text)) fail('rate_limited', 300)
  fail('protocol')
}

function agyId(identity) {
  return `agy-${createHash('sha256').update(JSON.stringify(identity)).digest('hex').slice(0, 32)}`
}

function agyText(value) {
  return typeof value === 'string' && !value.includes('\0') ? value.trim() : ''
}

function agyQuotaGroups(rawGroups) {
  const groups = new Map()
  for (const raw of rawGroups) {
    const name = agyText(raw?.name)
    if (!name || !Array.isArray(raw.buckets)) continue
    const fromGemini = ['gemini', 'gemini models'].includes(name.toLowerCase())
    const buckets = []
    for (const reading of raw.buckets) {
      const id = agyText(reading?.id)
      const period = agyText(reading?.window)
      if (id || period) buckets.push({ reading, id, period, fromGemini })
    }
    if (!buckets.length) continue

    const providerId = agyText(raw.id)
    const identity = providerId ? ['id', providerId] : ['name', name]
    const id = agyId(identity)
    let group = groups.get(id)
    if (!group) {
      group = { id, identity, name, buckets: [] }
      groups.set(id, group)
    }
    // Choose the same label when repeated entries with one provider ID arrive in a new order.
    if (name < group.name) group.name = name
    for (const bucket of buckets) group.buckets.push(bucket)
  }
  return [...groups.values()]
}

function legacyAgyWindows(groups) {
  const resolved = new Map()
  const fallbacks = new Map()
  const canonicalGeminiGroups = new Map()
  const geminiGroups = groups.filter((group) => group.buckets.some((bucket) => bucket.fromGemini))
  for (const period of ['5h', 'weekly']) {
    const canonical = []
    const fallback = []
    for (const group of geminiGroups) {
      const known = group.buckets.filter((bucket) => bucket.id === `gemini-${period}`)
      if (known.length) {
        canonical.push({ group, buckets: known })
        for (const bucket of known) {
          if (!bucket.fromGemini) continue
          const supportsOwnership = !bucket.period || bucket.period === period
          canonicalGeminiGroups.set(group, canonicalGeminiGroups.get(group) || supportsOwnership)
        }
      } else {
        const idless = group.buckets.filter((bucket) => !bucket.id && bucket.period === period)
        if (idless.length === 1 && idless[0].fromGemini) fallback.push({ group, bucket: idless[0] })
      }
    }
    // Conflicting provider IDs rule out the name-based fallback for this period.
    if (!canonical.length) fallbacks.set(period, fallback)
    if (canonical.length !== 1) continue
    const { group, buckets } = canonical[0]
    const [bucket] = buckets
    if (buckets.length === 1 && bucket.period === period && bucket.fromGemini) {
      resolved.set(period, { group, bucket })
    }
  }

  // Contradictory Gemini periods restrict fallback ownership without establishing it.
  const fallbackGroups = canonicalGeminiGroups.size
    ? canonicalGeminiGroups
    : new Set([...fallbacks.values()].flat().map(({ group }) => group))
  const [fallbackGroup] = fallbackGroups.keys()
  if (fallbackGroups.size === 1 && canonicalGeminiGroups.get(fallbackGroup) !== false) {
    for (const [period, candidates] of fallbacks) {
      const candidate = candidates.find(({ group }) => group === fallbackGroup)
      if (candidate) resolved.set(period, candidate)
    }
  }

  const windows = new Map()
  for (const [period, { group, bucket }] of resolved) {
    if (!windows.has(group)) windows.set(group, new Map())
    windows.get(group).set(bucket, period)
  }
  return windows
}

async function google(connectionId, label, signal) {
  let stdout
  try {
    ;({ stdout } = await run('agy', ['--print', '/usage', '--output-format', 'json'], {
      env: cliEnv('AGY_HOME'),
      signal,
      timeout,
      maxBuffer: maxBytes,
      windowsHide: true,
    }))
  } catch (error) {
    if (signal.aborted || error.killed) fail('timeout')
    if (error.code === 'ENOENT') fail('config')
    agyFailure([error.stdout, error.stderr].join(' '))
  }
  const body = json(stdout)
  if (body?.status === 'ERROR') agyFailure(body.response)
  const rawGroups = body?.command?.data?.groups ?? body?.groups
  if (!Array.isArray(rawGroups)) fail('protocol')

  const observedAt = new Date().toISOString()
  const subscriptions = []
  const metrics = []
  const groups = agyQuotaGroups(rawGroups)
  const legacyWindows = legacyAgyWindows(groups)
  for (const group of groups) {
    const groupLabel = group.name.slice(0, 128)
    const legacy = legacyWindows.get(group)
    // Keep the legacy group ID when a single group owns the resolved pin targets.
    const subscriptionId = legacy && legacyWindows.size === 1 ? 'google-ai' : group.id
    const windows = new Map()
    for (const bucket of group.buckets) {
      const { period, id: bucketId, reading } = bucket
      const bucketName = agyText(reading.name)
      const identity = bucketId ? ['id', bucketId] : ['window', period, bucketName]
      const id = legacy?.get(bucket) ?? agyId([...group.identity, ...identity])
      if (windows.has(id)) {
        // A repeated identity cannot safely update an existing pin.
        windows.set(id, null)
        continue
      }
      const bucketLabel = bucketName || period || bucketId
      const fraction = reading.remaining_fraction
      const available = Number.isFinite(fraction) && fraction >= 0 && fraction <= 1
      windows.set(id, {
        id,
        subscriptionId,
        label: `${groupLabel} ${bucketLabel}`.slice(0, 256),
        kind: 'window',
        resetsAt: instant(reading.reset_time),
        ...(available
          ? {
              state: 'available',
              observedAt,
              collectedAt: observedAt,
              usedPercent: Math.round((1 - fraction) * 10000) / 100,
            }
          : {
              state: 'unavailable',
              observedAt: null,
              reason: 'Antigravity reported no usage value.',
            }),
      })
    }
    const identified = [...windows.values()].filter(Boolean)
    if (identified.length) {
      subscriptions.push({ id: subscriptionId, label: groupLabel })
      metrics.push(...identified)
    }
  }
  return {
    schemaVersion: 2,
    reports: [
      {
        id: connectionId,
        serviceId,
        label,
        sourceKind: 'cli',
        status: metrics.some((metric) => metric.state === 'available')
          ? 'available'
          : 'unavailable',
        subscriptions,
        metrics,
      },
    ],
  }
}

function grokAccount(auth) {
  const issuer = 'https://auth.x.ai'
  const entries = Object.entries(auth ?? {}).filter(([name, item]) => {
    const origin = item?.oidc_issuer?.replace?.(/\/+$/, '')
    if (origin ? origin !== issuer : name !== 'grok-build' && !name.startsWith(`${issuer}::`))
      return false
    if (typeof item?.key !== 'string' || !/^[!-~]{1,8192}$/.test(item.key)) return false
    const raw = item.expires_at
    if (raw == null) return true
    const expiry = /^\d+$/.test(raw)
      ? Number(raw) * (Number(raw) > 1e11 ? 1 : 1000)
      : Date.parse(instant(raw))
    return expiry > Date.now() + 60000
  })
  return entries.find(([name]) => name.startsWith(`${issuer}::`))?.[1] ?? entries[0]?.[1]
}

async function grok(signal) {
  const directory = process.env.GROK_HOME || join(homedir(), '.grok')
  if (!isAbsolute(directory)) fail('config')
  let text
  try {
    text = await readFile(join(directory, 'auth.json'), { encoding: 'utf8', signal })
  } catch (error) {
    if (signal.aborted) fail('timeout')
    fail(error.code === 'ENOENT' ? 'auth' : 'io')
  }
  const account = grokAccount(json(text, 'auth'))
  if (!account) fail('auth')
  const { config } = await get(
    'https://cli-chat-proxy.grok.com/v1/billing?format=credits',
    {
      Authorization: `Bearer ${account.key}`,
      'X-XAI-Token-Auth': 'xai-grok-cli',
      ...(typeof account.user_id === 'string' && account.user_id
        ? { 'x-userid': account.user_id }
        : {}),
    },
    signal,
  )
  const period = config?.currentPeriod ?? config?.current_period
  const type = period?.type ?? period?.period_type
  if (type !== undefined && type !== 'WEEKLY' && type !== 'USAGE_PERIOD_TYPE_WEEKLY')
    fail('protocol')
  const resetsAt = instant(period?.end ?? config?.billingPeriodEnd ?? config?.billing_period_end)
  // Protobuf omits zero after reset. Require an explicit weekly period and its end.
  let usedPercent = config?.creditUsagePercent
  if (usedPercent === undefined) usedPercent = config?.credit_usage_percent
  if (usedPercent === undefined && type && resetsAt) usedPercent = 0
  if (!percent(usedPercent)) fail('protocol')
  return [{ id: 'weekly', usedPercent, resetsAt }]
}

async function openCode(key, signal) {
  if (typeof key !== 'string' || !/^[!-~]{1,8192}$/.test(key)) fail('config')
  const body = await get(
    'https://opencode.ai/inference/go/v1/usage',
    { Authorization: `Bearer ${key}` },
    signal,
  )
  const windows = []
  for (const [field, id] of [
    ['rolling', '5h'],
    ['weekly', 'weekly'],
    ['monthly', 'monthly'],
  ]) {
    const meter = body?.usage?.[field]
    const resetsAt = instant(meter?.resetsAt)
    if (!resetsAt || !percent(meter.percent) || !['ok', 'rate-limited'].includes(meter.status))
      continue
    windows.push({
      id,
      usedPercent: meter.status === 'rate-limited' ? 100 : meter.percent,
      resetsAt,
    })
  }
  return windows
}

function report(connectionId, subscriptionId, label, windows) {
  if (!windows.length) fail('protocol')
  const observedAt = new Date().toISOString()
  const metrics = windows.map((window) => ({
    ...window,
    subscriptionId,
    label: `${label} ${window.id}`,
    kind: 'window',
    state: 'available',
    observedAt,
    collectedAt: observedAt,
  }))
  return {
    schemaVersion: 2,
    reports: [
      {
        id: connectionId,
        serviceId,
        label,
        sourceKind: 'api',
        status: 'available',
        subscriptions: [{ id: subscriptionId, label }],
        metrics,
      },
    ],
  }
}

async function read({ config, connectionId, signal }) {
  const label = config.subscription
  let data
  switch (label) {
    case 'ChatGPT':
      data = (await codex.collect({ connectionId, signal, env: cliEnv('CODEX_HOME') })).document
      break
    case 'Claude':
      data = await claude.collect({ connectionId, signal })
      break
    case 'Google AI':
      data = await google(connectionId, label, signal)
      break
    case 'Grok':
      data = report(connectionId, 'grok', label, await grok(signal))
      break
    case 'OpenCode Go':
      data = report(connectionId, 'opencode-go', label, await openCode(config.goKey, signal))
      break
    default:
      fail('config')
  }
  return { data }
}

runUsagePlugin({ read })
