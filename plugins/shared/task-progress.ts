// Shared JSON-RPC server of the bundled task-progress plugins
// (docs/features/task-progress-adapters/spec.md Behaviour 3-6): host API 3,
// methods `taskProgress/test` and `taskProgress/snapshot`, typed failures in
// `error.data.code`, and `$/cancelRequest` aborting that request only.
import { RequestError, StdioRpc } from './rpc'

const API_VERSION = 3
/** Codes a task-progress plugin reports in `error.data.code` (spec Behaviour 6). */
const FAILURE_CODES = new Set([
  'config',
  'runtime',
  'unsupported_source',
  'transient',
  'internal',
  'protocol',
])
/** JSON-RPC server error code for a typed domain failure. */
const DOMAIN_FAILURE = -32000
/** JSON-RPC answer to a request cancelled through `$/cancelRequest`. */
const REQUEST_CANCELLED = -32800

export type TaskProgressAction = 'test' | 'snapshot'

export type TaskProgressHandler = (
  action: TaskProgressAction,
  params: Record<string, unknown>,
  signal: AbortSignal,
) => unknown

const METHODS: Record<string, TaskProgressAction> = {
  'taskProgress/test': 'test',
  'taskProgress/snapshot': 'snapshot',
}

/** A failure with a known `code` keeps it; anything else is `internal`, with the stack on stderr. */
function failure(error: unknown): RequestError {
  const code = (error as { code?: unknown } | null)?.code
  const message = error instanceof Error ? error.message : String(error)
  if (typeof code === 'string' && FAILURE_CODES.has(code)) {
    return new RequestError(DOMAIN_FAILURE, message, { code })
  }
  process.stderr.write(`${error instanceof Error ? (error.stack ?? message) : message}\n`)
  return new RequestError(DOMAIN_FAILURE, message, { code: 'internal' })
}

export function serveTaskProgress(handle: TaskProgressHandler): void {
  const running = new Map<string | number, AbortController>()
  // Stop, restart and exit end every request, so their child processes end too
  // (the Agent Harness task-status process leads its own process group).
  const abortRunning = () => {
    for (const controller of running.values()) controller.abort()
  }
  const exit = () => {
    abortRunning()
    process.exit(0)
  }
  new StdioRpc(process.stdin, process.stdout, {
    async onRequest(method, params, id) {
      if (method === 'initialize') {
        if (params.apiVersion !== API_VERSION)
          throw new RequestError(-32602, 'Unsupported API version.')
        return { apiVersion: API_VERSION }
      }
      if (method === 'shutdown') {
        abortRunning()
        return {}
      }
      const action = METHODS[method]
      if (action === undefined) throw new RequestError(-32601, `Unknown method ${method}`)
      const controller = new AbortController()
      running.set(id, controller)
      try {
        return await handle(action, params, controller.signal)
      } catch (error) {
        // NeKode already dropped a cancelled request: no internal failure, no stderr.
        if (controller.signal.aborted)
          throw new RequestError(REQUEST_CANCELLED, 'Request cancelled.')
        throw failure(error)
      } finally {
        running.delete(id)
      }
    },
    onNotification(method, params) {
      if (method === 'exit') exit()
      if (method === '$/cancelRequest') {
        const id = params.id
        if (typeof id === 'string' || typeof id === 'number') running.get(id)?.abort()
      }
    },
  })
  process.stdin.on('end', exit)
}
