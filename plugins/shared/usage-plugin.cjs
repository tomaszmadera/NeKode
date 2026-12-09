// Shared JSON-RPC 2.0 runtime of the bundled NeKode usage plugins (usage-quota spec, section
// "Usage adapters as plugins (NEKODE-211)", P13). Plain Node.js, no dependencies, no build step.
// Packaging copies this file to `<resources>/plugins/shared/usage-plugin.cjs` beside the plugin
// folders, so `require('../shared/usage-plugin.cjs')` resolves in both layouts.
//
// One long-lived process: it answers `initialize` with apiVersion 3, handles `initialized`,
// `config/changed`, `visibility/changed`, `shutdown` and `exit`, runs `usage/read` and
// `usage/refresh` concurrently, and honours `$/cancelRequest` without exiting. Every message is
// one whole line on stdout. A typed failure travels in `error.data`; NeKode never shows the
// JSON-RPC `message`.
'use strict'

const API_VERSION = 3
const USAGE_METHODS = new Set(['usage/read', 'usage/refresh'])
const USAGE_CODES = new Set([
  'validation_error',
  'auth',
  'network',
  'timeout',
  'rate_limited',
  'unsupported',
  'config',
  'io',
  'not_found',
  'protocol',
])

/** JSON-RPC `error.data` of a failure: a usage code, else `protocol`. */
function failureData(error) {
  const code = USAGE_CODES.has(error?.code) ? error.code : 'protocol'
  return {
    code,
    ...(typeof error?.reason === 'string' ? { reason: error.reason } : {}),
    ...(code !== 'protocol' && Number.isFinite(error?.retryAfterSeconds)
      ? { retryAfterSeconds: error.retryAfterSeconds }
      : {}),
  }
}

/**
 * Runs the plugin loop. `read({ action, config, connectionId, refreshSources,
 * refreshSubscriptions, signal })` resolves the result `{ data, refresh?,
 * refreshableSubscriptions? }` or rejects with an error whose `code` is a usage error code.
 * `action` is `read` or `refresh`; `signal` aborts when NeKode cancels the request.
 */
function runUsagePlugin({
  read,
  input = process.stdin,
  output = process.stdout,
  exit = process.exit,
}) {
  /** Requests in progress, by id, so `$/cancelRequest` can abort one of them. */
  const running = new Map()
  const write = (message) => output.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`)

  async function onRequest(id, method, params) {
    if (method === 'initialize') {
      if (params.apiVersion !== API_VERSION) {
        write({ id, error: { code: -32602, message: 'Unsupported API version.' } })
        return
      }
      write({ id, result: { apiVersion: API_VERSION } })
      return
    }
    if (method === 'shutdown') {
      for (const controller of running.values()) controller.abort()
      write({ id, result: {} })
      return
    }
    if (!USAGE_METHODS.has(method)) {
      write({ id, error: { code: -32601, message: `Unknown method ${method}` } })
      return
    }
    const controller = new AbortController()
    running.set(id, controller)
    try {
      const result = await read({
        action: method === 'usage/refresh' ? 'refresh' : 'read',
        config: params.config ?? {},
        connectionId: params.connectionId,
        refreshSources: params.refreshSources,
        refreshSubscriptions: params.refreshSubscriptions,
        signal: controller.signal,
      })
      if (!controller.signal.aborted) write({ id, result })
    } catch (error) {
      // A cancelled request needs no answer: NeKode already dropped it.
      if (controller.signal.aborted) return
      write({
        id,
        error: {
          code: -32000,
          // An unexpected error's text may hold anything; only a typed failure keeps its own.
          message: USAGE_CODES.has(error?.code) ? String(error.message) : 'Usage plugin failed.',
          data: failureData(error),
        },
      })
    } finally {
      running.delete(id)
    }
  }

  function onNotification(method, params) {
    if (method === '$/cancelRequest') running.get(params?.id)?.abort()
    if (method === 'exit') exit(0)
    // `initialized`, `config/changed` and `visibility/changed` need no answer.
  }

  let buffer = ''
  input.setEncoding('utf8')
  input.on('data', (chunk) => {
    buffer += chunk
    for (let newline = buffer.indexOf('\n'); newline >= 0; newline = buffer.indexOf('\n')) {
      const line = buffer.slice(0, newline).trim()
      buffer = buffer.slice(newline + 1)
      if (!line) continue
      let message
      try {
        message = JSON.parse(line)
      } catch {
        continue
      }
      if (!message || typeof message.method !== 'string') continue
      const params = message.params && typeof message.params === 'object' ? message.params : {}
      if (message.id === undefined) onNotification(message.method, params)
      else void onRequest(message.id, message.method, params)
    }
  })
  input.on('end', () => exit(0))
}

/** Raised by a plugin's `read` when the request was cancelled; never answered. */
class CancelledError extends Error {
  constructor() {
    super('Usage request was cancelled.')
    this.name = 'AbortError'
  }
}

module.exports = { API_VERSION, CancelledError, failureData, runUsagePlugin }
