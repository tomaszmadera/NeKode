// Example NeKode task-progress plugin (README.md in this folder). Plain
// Node.js, no dependencies, no build step. It is not shipped with NeKode:
// install it with App settings > Plugins > Install plugin… and enable it.
// It speaks JSON-RPC 2.0, one message per line, on stdin and stdout, and
// answers `taskProgress/test` and `taskProgress/snapshot` by reading one JSON
// file in the snapshot format from the project. Diagnostics go to stderr.
'use strict'

const { readFile } = require('node:fs/promises')
const path = require('node:path')

const API_VERSION = 3

/** A typed failure: NeKode reads `code` from the JSON-RPC `error.data`. */
class PluginFailure extends Error {
  constructor(code, message) {
    super(message)
    this.code = code
  }
}

/** Requests in progress, by id, so `$/cancelRequest` can abort one of them. */
const running = new Map()

function write(message) {
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`)
}

/** Resolves config.path inside project.root; anything escaping it is a config error. */
function snapshotPath(params) {
  const relative = params.config?.path
  if (typeof relative !== 'string' || relative.trim() === '') {
    throw new PluginFailure('config', 'Field "path" is required.')
  }
  if (path.isAbsolute(relative) || relative.split(/[\\/]/).includes('..')) {
    throw new PluginFailure('config', `Field "path" must stay inside the project: ${relative}`)
  }
  const root = params.project?.root
  if (typeof root !== 'string' || root === '') {
    throw new PluginFailure('internal', 'Request has no project.root.')
  }
  return { relative, absolute: path.resolve(root, relative) }
}

async function readSnapshot(file, signal) {
  let text
  try {
    text = await readFile(file.absolute, { encoding: 'utf8', signal })
  } catch (error) {
    if (error.name === 'AbortError') throw error
    if (error.code === 'ENOENT') {
      throw new PluginFailure('config', `Snapshot file not found: ${file.relative}`)
    }
    // A file moved or rewritten mid-read can fail briefly; NeKode retries.
    throw new PluginFailure('transient', `Cannot read ${file.relative}: ${error.message}`)
  }
  let snapshot
  try {
    snapshot = JSON.parse(text)
  } catch {
    throw new PluginFailure('unsupported_source', `${file.relative} is not valid JSON.`)
  }
  if (
    typeof snapshot !== 'object' ||
    snapshot === null ||
    snapshot.schemaVersion !== 1 ||
    !Array.isArray(snapshot.tasks)
  ) {
    throw new PluginFailure(
      'unsupported_source',
      `${file.relative} is not a schemaVersion 1 snapshot with a tasks array.`,
    )
  }
  return snapshot
}

async function taskProgress(method, params, signal) {
  const file = snapshotPath(params)
  const snapshot = await readSnapshot(file, signal)
  if (method === 'taskProgress/test') {
    const count = snapshot.tasks.length
    return { summary: `Found ${count} task${count === 1 ? '' : 's'} in ${file.relative}.` }
  }
  // Without an explicit watch list, watch the directory holding the file.
  const directory = path.dirname(file.relative).split(path.sep).join('/')
  return {
    ...snapshot,
    watch: Array.isArray(snapshot.watch) ? snapshot.watch : [{ path: directory, recursive: false }],
  }
}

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
    write({ id, result: {} })
    return
  }
  if (method !== 'taskProgress/test' && method !== 'taskProgress/snapshot') {
    write({ id, error: { code: -32601, message: `Unknown method ${method}` } })
    return
  }
  const controller = new AbortController()
  running.set(id, controller)
  try {
    write({ id, result: await taskProgress(method, params, controller.signal) })
  } catch (error) {
    // A cancelled request needs no answer: NeKode already dropped it.
    if (controller.signal.aborted) return
    if (!(error instanceof PluginFailure)) console.error(error?.stack ?? String(error))
    const code = error instanceof PluginFailure ? error.code : 'internal'
    write({ id, error: { code: -32000, message: String(error?.message ?? error), data: { code } } })
  } finally {
    running.delete(id)
  }
}

function onNotification(method, params) {
  if (method === '$/cancelRequest') running.get(params?.id)?.abort()
  if (method === 'exit') process.exit(0)
  // `initialized`, `config/changed` and `visibility/changed` need no answer.
}

let buffer = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk) => {
  buffer += chunk
  for (let newline = buffer.indexOf('\n'); newline >= 0; newline = buffer.indexOf('\n')) {
    const line = buffer.slice(0, newline).trim()
    buffer = buffer.slice(newline + 1)
    if (!line) continue
    const message = JSON.parse(line)
    if (typeof message.method !== 'string') continue
    if (message.id === undefined) onNotification(message.method, message.params)
    else void onRequest(message.id, message.method, message.params ?? {})
  }
})
process.stdin.on('end', () => process.exit(0))
