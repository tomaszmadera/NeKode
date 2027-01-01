// Run only in a fixture plugin process. All provider boundaries use synthetic data.
'use strict'
const child = require('node:child_process')
const assert = require('node:assert/strict')
const { promisify } = require('node:util')
const { join } = require('node:path')
const { writeFileSync } = require('node:fs')

const end = new Date(Date.now() + 3600000).toISOString()
const cli = process.execPath
const agyGroupCases = process.argv[2] === 'agy-groups'
const gemini = {
  name: 'Gemini Models',
  buckets: [
    {
      id: 'gemini-weekly',
      window: 'weekly',
      remaining_fraction: 0.125,
      reset_time: '2030-01-08T11:00:00+01:00',
    },
    { id: 'gemini-5h', window: '5h', remaining_fraction: 1, reset_time: '2030-01-01T10:00:00Z' },
  ],
}
const images = {
  id: 'models-images',
  name: 'Image Models',
  buckets: [
    { id: 'image-weekly', window: 'weekly', remaining_fraction: 0.995 },
    { id: 'image-5h', window: '5h', remaining_fraction: 0 },
    { id: 'image-daily', window: 'daily', remaining_fraction: 0.75 },
  ],
}
const samePeriod = {
  name: 'Other Models',
  buckets: [
    { id: 'weekly', window: 'weekly', remaining_fraction: 0.9 },
    { window: 'weekly', remaining_fraction: 0.8 },
    { name: 'Standard weekly', window: 'weekly', remaining_fraction: 0.7 },
    { name: 'Priority weekly', window: 'weekly', remaining_fraction: 0.6 },
    { name: 'Ambiguous weekly', window: 'weekly', remaining_fraction: 0.5 },
    { name: 'Ambiguous weekly', window: 'weekly', remaining_fraction: 0.4 },
  ],
}
const repeatedGroups = [
  {
    name: 'Gemini',
    buckets: [
      { window: 'weekly', remaining_fraction: 0.9 },
      { id: 'gemini-monthly', window: 'monthly', remaining_fraction: 0.6 },
    ],
  },
  {
    name: 'Gemini',
    buckets: [
      gemini.buckets[0],
      { ...gemini.buckets[0], remaining_fraction: 0.25 },
      { id: 'gemini-monthly', window: 'monthly', remaining_fraction: 0.8 },
      { id: 'gemini-daily', window: 'daily', remaining_fraction: 0.75 },
    ],
  },
  { ...images, buckets: images.buckets.slice(0, 2) },
  { ...images, name: 'Renamed Image Models', buckets: images.buckets.slice(2) },
]
const imagesWithIdlessWeekly = {
  ...images,
  buckets: [{ window: 'weekly', remaining_fraction: 0.4 }],
}
const conflictingGroups = [
  {
    id: 'models-shared',
    name: 'Gemini Models',
    buckets: [{ window: 'weekly', remaining_fraction: 0.125 }],
  },
  {
    id: 'models-shared',
    name: 'Image Models',
    buckets: [
      { ...gemini.buckets[0], remaining_fraction: 0.4 },
      { ...gemini.buckets[0], remaining_fraction: 0.25 },
    ],
  },
  { name: 'Gemini', buckets: [{ window: 'weekly', remaining_fraction: 0.9 }] },
  { ...images, buckets: [{ ...images.buckets[1], remaining_fraction: 0.6 }] },
]
const crossPeriodGroups = [
  {
    id: 'models-shared',
    name: 'Gemini Models',
    buckets: [{ window: 'daily', remaining_fraction: 0.75 }],
  },
  {
    id: 'models-shared',
    name: 'Image Models',
    buckets: [{ ...gemini.buckets[1], remaining_fraction: 0.6 }],
  },
  { name: 'Gemini', buckets: [gemini.buckets[0]] },
]
const mirroredCrossPeriodGroups = [
  crossPeriodGroups[0],
  { ...crossPeriodGroups[1], buckets: [{ ...gemini.buckets[0], remaining_fraction: 0.6 }] },
  { name: 'Gemini', buckets: [{ ...gemini.buckets[1], remaining_fraction: 0.375 }] },
]
const splitCanonicalGroups = [
  crossPeriodGroups[2],
  { id: 'gemini-short', name: 'Gemini Models', buckets: mirroredCrossPeriodGroups[2].buckets },
]
const idlessShort = { name: 'Gemini Models', buckets: [{ window: '5h', remaining_fraction: 0.6 }] }
const weeklyWithIdlessShort = {
  ...crossPeriodGroups[2],
  buckets: [...crossPeriodGroups[2].buckets, { window: '5h', remaining_fraction: 0.8 }],
}
const historicalDuplicates = {
  id: 'historical',
  name: 'Gemini',
  buckets: [gemini.buckets[0], { ...gemini.buckets[0], remaining_fraction: 0.25 }],
}
const historicalWithShort = {
  ...historicalDuplicates,
  buckets: [...historicalDuplicates.buckets, { window: '5h', remaining_fraction: 0.8 }],
}
const alternateShort = { ...idlessShort, id: 'alternate' }
const historicalShort = { ...historicalWithShort, buckets: historicalWithShort.buckets.slice(-1) }
const alternateImageWeekly = {
  ...historicalDuplicates,
  id: alternateShort.id,
  name: 'Image Models',
}
const mixedProvenance = [
  historicalShort,
  alternateShort,
  { ...alternateImageWeekly, buckets: alternateImageWeekly.buckets.slice(0, 1) },
]
const mixedDuplicateProvenance = [historicalShort, alternateShort, alternateImageWeekly]
const historicalWithoutPeriod = {
  ...historicalDuplicates,
  buckets: [{ id: 'gemini-weekly', remaining_fraction: 0.125 }],
}
const historicalWrongPeriod = {
  ...historicalWithoutPeriod,
  buckets: [{ ...historicalWithoutPeriod.buckets[0], window: 'monthly' }],
}
const missingPeriodWithShort = {
  ...historicalWithoutPeriod,
  buckets: [...historicalWithoutPeriod.buckets, ...historicalShort.buckets],
}
const wrongPeriodWithShort = {
  ...historicalWrongPeriod,
  buckets: [...historicalWrongPeriod.buckets, ...historicalShort.buckets],
}
const agyResponses = [
  { command: { data: { groups: [gemini, images] } }, conversation_id: 'private-conversation' },
  {
    groups: [
      { ...images, buckets: [...images.buckets].reverse() },
      { name: 'Gemini', buckets: [] },
      { ...gemini, buckets: [...gemini.buckets].reverse() },
    ],
  },
  { command: { data: { groups: [{ ...images, name: 'Image Generation Models' }] } } },
  { groups: [{ ...images, buckets: [{ id: 'image-5h', window: '5h' }] }] },
  { groups: [] },
  { groups: [gemini, samePeriod] },
  { groups: [{ ...samePeriod, buckets: [...samePeriod.buckets].reverse() }, gemini] },
  {
    groups: [{ name: 'Gemini', buckets: [{ window: 'weekly', remaining_fraction: 0.9 }] }, gemini],
  },
  {
    groups: [
      { name: 'Gemini', buckets: [{ window: 'weekly', remaining_fraction: 0.9 }] },
      {
        ...gemini,
        buckets: [gemini.buckets[0], { ...gemini.buckets[0], remaining_fraction: 0.25 }],
      },
    ],
  },
  { groups: repeatedGroups },
  { groups: [...repeatedGroups].reverse() },
  { groups: [imagesWithIdlessWeekly] },
  { groups: [{ id: images.id, name: 'Gemini', buckets: [] }, imagesWithIdlessWeekly] },
  {
    groups: [imagesWithIdlessWeekly, { ...gemini, id: images.id, buckets: [gemini.buckets[1]] }],
  },
  { groups: conflictingGroups },
  { groups: [...conflictingGroups].reverse() },
  { groups: crossPeriodGroups },
  { groups: [...crossPeriodGroups].reverse() },
  { groups: mirroredCrossPeriodGroups },
  { groups: [...mirroredCrossPeriodGroups].reverse() },
  { groups: splitCanonicalGroups },
  { groups: [...splitCanonicalGroups].reverse() },
  { groups: [weeklyWithIdlessShort, idlessShort] },
  { groups: [idlessShort, crossPeriodGroups[2]] },
  { groups: [historicalDuplicates, alternateShort] },
  { groups: [alternateShort, historicalDuplicates] },
  { groups: [historicalWithShort, alternateShort] },
  { groups: [alternateShort, historicalWithShort] },
  { groups: mixedProvenance },
  { groups: [...mixedProvenance].reverse() },
  { groups: mixedDuplicateProvenance },
  { groups: [...mixedDuplicateProvenance].reverse() },
  { groups: [historicalWithoutPeriod, alternateShort] },
  { groups: [alternateShort, historicalWithoutPeriod] },
  { groups: [historicalWrongPeriod, alternateShort] },
  { groups: [alternateShort, historicalWrongPeriod] },
  { groups: [missingPeriodWithShort, alternateShort] },
  { groups: [alternateShort, missingPeriodWithShort] },
  { groups: [wrongPeriodWithShort, alternateShort] },
  { groups: [alternateShort, wrongPeriodWithShort] },
]
const spawn = child.spawn
child.spawn = (cmd, args, options) => {
  if (cmd === 'taskkill') return spawn(cmd, args, options)
  assert.equal(cmd, 'codex')
  assert.equal(options.env.OPENCODE_GO_API_KEY, undefined)
  return spawn(cli, [__filename, 'codex', ...args], {
    ...options,
    env: { ...options.env, ELECTRON_RUN_AS_NODE: '1' },
  })
}
if (process.argv[2] === 'codex') {
  if (process.argv[3] === '--version') console.log('codex-cli 0.170.0')
  else
    require('node:readline')
      .createInterface({ input: process.stdin })
      .on('line', (line) => {
        const { id, method } = JSON.parse(line)
        if (id === undefined) return
        const result = {
          initialize: {},
          'account/read': { account: { type: 'chatgpt' } },
          'account/rateLimits/read': {
            rateLimits: {
              primary: {
                usedPercent: 11,
                windowDurationMins: 300,
                resetsAt: Math.floor(Date.parse(end) / 1000),
              },
            },
          },
        }[method]
        console.log(JSON.stringify({ id, result }))
      })
} else {
  const dir = require('node:fs').mkdtempSync(join(require('node:os').tmpdir(), 'quota-test-'))
  process.env.GROK_HOME = dir
  process.env.CLAUDE_CONFIG_DIR = dir
  process.env.OPENCODE_GO_API_KEY = 'fixture-env-key'
  delete process.env.NEKODE_USAGE_TEST_BASE_URL
  writeFileSync(join(dir, 'auth.json'), JSON.stringify({ 'grok-build': { key: 'fixture-grok' } }))
  writeFileSync(
    join(dir, '.credentials.json'),
    JSON.stringify({
      claudeAiOauth: { accessToken: 'fixture-claude', expiresAt: Date.now() + 60000 },
    }),
  )
  process.on('exit', () => require('node:fs').rmSync(dir, { recursive: true, force: true }))
  process.env.PATH =
    process.platform === 'win32' ? join(process.env.SystemRoot, 'System32') : '/nonexistent'
  child.execFile = () => assert.fail('Unexpected external command')
  child.execFile[promisify.custom] = async (cmd, args, options) => {
    assert.equal(cmd, 'agy')
    assert.deepEqual(args, ['--print', '/usage', '--output-format', 'json'])
    assert.equal(options.env.OPENCODE_GO_API_KEY, undefined)
    if (agyGroupCases) {
      const body = agyResponses.shift()
      if (!body) throw Object.assign(new Error('private-error'), { stderr: 'Sign in again' })
      return { stdout: JSON.stringify(body) }
    }
    const groups = [
      { name: 'Other', buckets: [] },
      { name: 'Gemini', buckets: [{ window: '5h', remaining_fraction: 0.67, reset_time: end }] },
    ]
    return { stdout: JSON.stringify({ command: { data: { groups } } }) }
  }
  const billing = [
    { creditUsagePercent: 44, currentPeriod: { type: 'WEEKLY', end } },
    { creditUsagePercent: null, currentPeriod: { type: 'WEEKLY', end } },
    { creditUsagePercent: 12, currentPeriod: { type: 'BIWEEKLY', end } },
    { currentPeriod: { type: 'USAGE_PERIOD_TYPE_WEEKLY', end } },
  ]
  globalThis.fetch = async (url, { headers, redirect, signal }) => {
    assert.equal(redirect, 'error')
    switch (url) {
      case 'https://api.anthropic.com/api/oauth/usage':
        assert.equal(headers.Authorization, 'Bearer fixture-claude')
        return Response.json({ five_hour: { utilization: 22, resets_at: end } })
      case 'https://cli-chat-proxy.grok.com/v1/billing?format=credits':
        assert.equal(headers.Authorization, 'Bearer fixture-grok')
        assert.equal(headers['X-XAI-Token-Auth'], 'xai-grok-cli')
        return Response.json({ config: billing.shift() })
      case 'https://opencode.ai/inference/go/v1/usage':
        if (headers.Authorization === 'Bearer blocked')
          return new Response('private', { status: 429, headers: { 'retry-after': '90' } })
        if (headers.Authorization === 'Bearer expired')
          return new Response('private', { status: 401 })
        if (headers.Authorization === 'Bearer invalid')
          return Response.json({ usage: { weekly: { status: 'ok', percent: -1, resetsAt: end } } })
        if (headers.Authorization === 'Bearer slow')
          return new Promise((_, reject) =>
            signal.addEventListener('abort', () => {
              if (signal.reason.name === 'AbortError') process.stderr.write('cancelled\n')
              reject(signal.reason)
            }),
          )
        assert.equal(headers.Authorization, 'Bearer fixture-go')
        return Response.json({
          usage: {
            rolling: { status: 'ok', percent: 55, resetsAt: end },
            weekly: { status: 'rate-limited', percent: 92, resetsAt: end },
            monthly: { status: 'ok', percent: 2, resetsAt: end },
          },
        })
      default:
        throw new Error('Unexpected provider')
    }
  }
  require('../../plugins/usage-quota/index.cjs')
}
