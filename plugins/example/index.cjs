// Example NeKode plugin (docs/features/plugin-system/authoring.md). Plain
// Node.js, no dependencies, no build step. It is not shipped with NeKode:
// install it with App settings > Plugins > Install plugin… and choose this
// folder. It speaks JSON-RPC 2.0, one message per line, on stdin and stdout.
'use strict'

const API_VERSION = 4

let config = {}
let visible = false
let initialized = false
let platform = process.platform
let count = 0
const host = { text: 'Not run yet', at: null, busy: false }
let timer = null
let nextId = 1
const pending = new Map()
let buffer = ''

function write(message) {
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`)
}

function notify(method, params) {
  write({ method, params })
}

/** A request to NeKode (host/exec); resolves with the result or rejects with the error. */
function request(method, params) {
  const id = nextId++
  write({ id, method, params })
  return new Promise((resolve, reject) => pending.set(id, { resolve, reject }))
}

function view() {
  const compact = config.compact === true
  const subtitle = (text) => (compact ? {} : { subtitle: text })
  return {
    summary: {
      text: `Example ${count}`,
      tone: config.tone ?? 'ok',
      tooltip: String(config.greeting ?? '').slice(0, 200),
    },
    notice: { text: String(config.greeting ?? 'Hello').slice(0, 200), tone: 'neutral' },
    sections: [
      {
        id: 'counter',
        title: 'Counter',
        actions: [{ id: 'reset', label: 'Reset', icon: 'restart' }],
        items: [
          {
            id: 'value',
            title: `Count: ${count}`,
            ...subtitle('Add one changes the count; Fail shows an action error.'),
            status: { label: count % 2 === 0 ? 'even' : 'odd', tone: 'ok' },
            badges: [{ label: 'example.com', href: 'https://example.com' }],
            actions: [
              { id: 'increment', label: 'Add one', icon: 'play' },
              { id: 'fail', label: 'Fail', icon: 'stop' },
            ],
          },
        ],
      },
      {
        id: 'host',
        title: 'Host',
        actions: [{ id: 'refresh', label: 'Refresh', icon: 'restart' }],
        items: [
          {
            id: 'exec',
            title: host.text.slice(0, 120),
            ...subtitle(
              host.at
                ? `Ran in ${config.source ?? 'local'} at ${host.at}`
                : 'Waiting for the first run',
            ),
            busy: host.busy,
          },
          {
            id: 'token',
            title: typeof config.token === 'string' && config.token ? 'Token set' : 'Token not set',
          },
        ],
      },
    ],
    emptyText: 'Nothing to show.',
  }
}

function publish() {
  if (initialized) notify('view/update', { view: view() })
}

/** Runs one command through host/exec in the configured environment. */
async function refresh() {
  if (host.busy) return
  host.busy = true
  publish()
  const environment = config.source ?? 'local'
  const local = environment === 'local'
  try {
    const result = await request('host/exec', {
      environment,
      // Locally the plugin's own Node prints its version; in WSL, uname.
      command: local ? process.execPath : 'uname',
      args: local ? ['--version'] : ['-sr'],
      timeoutMs: 10_000,
    })
    host.text =
      result.exitCode === 0
        ? `${local ? 'Node' : 'Kernel'} ${result.stdout.trim()}`
        : `Exit ${result.exitCode}: ${result.stderr.trim()}`
  } catch (error) {
    host.text = `host/exec failed: ${error.message}`
  }
  host.busy = false
  host.at = new Date().toLocaleTimeString()
  publish()
}

function schedule() {
  if (timer) clearInterval(timer)
  timer = null
  // Plugins should pause polling while NeKode is hidden (spec rule 10).
  if (!visible) return
  const seconds = Number(config.refreshSeconds ?? 30)
  timer = setInterval(() => void refresh(), seconds * 1000)
}

function reportStatus() {
  notify('status/error', {
    message: config.reportError === true ? 'Example error reported by the plugin.' : null,
  })
}

async function onRequest(method, params) {
  switch (method) {
    case 'initialize':
      config = params.config ?? {}
      visible = params.visible === true
      platform = params.host?.platform ?? platform
      return { apiVersion: API_VERSION }
    case 'action/invoke':
      if (params.actionId === 'increment') count++
      else if (params.actionId === 'reset') {
        count = 0
        // Host API 4: an in-app toast titled with the plugin name.
        notify('notification/show', { kind: 'success', message: 'Counter reset to 0.' })
      } else if (params.actionId === 'refresh') await refresh()
      else if (params.actionId === 'fail')
        throw Object.assign(new Error('Example failure: this action always fails.'), {
          code: -32000,
        })
      else throw Object.assign(new Error(`Unknown action ${params.actionId}`), { code: -32602 })
      publish()
      return {}
    case 'shutdown':
      if (timer) clearInterval(timer)
      return {}
    default:
      throw Object.assign(new Error(`Unknown method ${method}`), { code: -32601 })
  }
}

function onNotification(method, params) {
  switch (method) {
    case 'initialized':
      initialized = true
      process.stderr.write(`example plugin started on ${platform}\n`)
      reportStatus()
      publish()
      void refresh()
      schedule()
      return
    case 'config/changed':
      config = params.config ?? {}
      reportStatus()
      publish()
      void refresh()
      schedule()
      return
    case 'visibility/changed':
      visible = params.visible === true
      if (visible) void refresh()
      schedule()
      return
    case 'exit':
      return process.exit(0)
    default:
      process.stderr.write(`ignored notification ${method}\n`)
  }
}

function handle(message) {
  if (typeof message.method === 'string') {
    const params = message.params ?? {}
    if (message.id === undefined) {
      onNotification(message.method, params)
      return
    }
    onRequest(message.method, params).then(
      (result) => write({ id: message.id, result }),
      (error) =>
        write({
          id: message.id,
          error: {
            code: typeof error.code === 'number' ? error.code : -32000,
            message: error.message,
          },
        }),
    )
    return
  }
  const call = pending.get(message.id)
  if (!call) return
  pending.delete(message.id)
  if (message.error) call.reject(new Error(message.error.message))
  else call.resolve(message.result)
}

process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk) => {
  buffer += chunk
  for (let newline = buffer.indexOf('\n'); newline >= 0; newline = buffer.indexOf('\n')) {
    const line = buffer.slice(0, newline).trim()
    buffer = buffer.slice(newline + 1)
    if (line) handle(JSON.parse(line))
  }
})
process.stdin.on('end', () => process.exit(0))
