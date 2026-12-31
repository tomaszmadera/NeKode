const { execFile } = require('node:child_process')
const { readFile } = require('node:fs/promises')
const { homedir } = require('node:os')
const { join, isAbsolute } = require('node:path')
const { promisify } = require('node:util')
const { runUsagePlugin } = require('../shared/usage-plugin.cjs')
const codex = require('../usage-codex/index.cjs')
const claude = require('../usage-claude/index.cjs')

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

async function google(signal) {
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
  const groups = body?.command?.data?.groups ?? body?.groups
  if (!Array.isArray(groups)) fail('protocol')
  const buckets = groups.find((group) => /gemini/i.test(group?.name))?.buckets
  if (!Array.isArray(buckets)) fail('protocol')
  const windows = []
  for (const id of ['5h', 'weekly']) {
    const bucket = buckets.find((b) => b?.window === id)
    const fraction = bucket?.remaining_fraction
    if (!Number.isFinite(fraction) || fraction < 0 || fraction > 1) continue
    windows.push({
      id,
      usedPercent: Math.round((1 - fraction) * 10000) / 100,
      resetsAt: instant(bucket.reset_time),
    })
  }
  return windows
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
        sourceKind: subscriptionId === 'google-ai' ? 'cli' : 'api',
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
      data = report(connectionId, 'google-ai', label, await google(signal))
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
  data.reports[0].serviceId = serviceId
  return { data }
}

runUsagePlugin({ read })
