// Run only in a fixture plugin process. All provider boundaries use synthetic data.
'use strict'
const child = require('node:child_process')
const assert = require('node:assert/strict')
const { promisify } = require('node:util')
const { join } = require('node:path')
const { writeFileSync } = require('node:fs')

const end = new Date(Date.now() + 3600000).toISOString()
const cli = process.execPath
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
