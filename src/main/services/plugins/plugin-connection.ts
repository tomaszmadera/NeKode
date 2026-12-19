import type { ChildProcess, SpawnOptions } from 'node:child_process'
import { AppError } from '@shared/ipc-error'
import { killTree as sharedKillTree } from '../process-tree'

/** Spec rule 12: one JSON-RPC message per line, at most 1 MiB for UI plugins. */
export const PLUGIN_MAX_LINE_BYTES = 1024 * 1024
/** Host API 3: domain plugins (usage, kanban, task-progress) allow up to 10 MiB per line. */
export const PLUGIN_DOMAIN_MAX_LINE_BYTES = 10 * 1024 * 1024
/** Spec rule 12: the stderr tail kept for status details. */
export const PLUGIN_STDERR_TAIL_BYTES = 8 * 1024
/** Spec rules 8 and 13. */
export const PLUGIN_SHUTDOWN_DEADLINE_MS = 2000
export const PLUGIN_EXIT_GRACE_MS = 2000

export type SpawnFn = (command: string, args: string[], options: SpawnOptions) => ChildProcess
export type KillTreeFn = (child: ChildProcess) => void

export function createAbortError(message = 'The plugin request was aborted.'): Error {
  return new DOMException(message, 'AbortError')
}

/**
 * Kills a plugin or `host/exec` process tree via the shared process-tree helper.
 */
export function killPluginTree(
  child: ChildProcess,
  platform: NodeJS.Platform = process.platform,
  kill: (pid: number, signal: NodeJS.Signals) => void = (pid, signal) => process.kill(pid, signal),
  windowsKillTree: KillTreeFn = (target) => sharedKillTree(target, undefined, 'win32'),
): void {
  if (platform === 'win32') {
    windowsKillTree(child)
    return
  }
  sharedKillTree(child, undefined, platform, kill)
}

export interface RpcError {
  code: number
  message: string
  data?: unknown
}

/** A JSON-RPC error a request handler returns to the plugin. */
export class RpcRequestError extends Error {
  constructor(
    readonly code: number,
    message: string,
    readonly data?: unknown,
  ) {
    super(message)
  }
}

/** A JSON-RPC error answer from the plugin to a host request. */
export class PluginRpcError extends Error {
  constructor(readonly rpc: RpcError) {
    super(rpc.message)
  }
}

export interface ConnectionHandlers {
  /**
   * Plugin request; resolve the result or throw RpcRequestError. `id` is the
   * plugin's request id, which its `$/cancelRequest` names (host API 5).
   */
  onRequest(method: string, params: unknown, id: string | number): Promise<unknown>
  /** Plugin notification; throw to report a protocol error. */
  onNotification(method: string, params: unknown): void
  /** Invalid line, JSON or JSON-RPC message (spec rule 12). Called once. */
  onProtocolError(message: string): void
  /** The process closed or could not start. Called once. */
  onExit(description: string): void
  onStderr(tail: string): void
}

interface Pending {
  /** Runs synchronously with the answer, before later lines of the same chunk. */
  answered?: (result: unknown) => void
  resolve(value: unknown): void
  reject(error: Error): void
  timer: ReturnType<typeof setTimeout>
  cleanup?: () => void
}

const JSON_RPC = '2.0'

function isId(value: unknown): value is string | number {
  return typeof value === 'string' || (typeof value === 'number' && Number.isInteger(value))
}

/**
 * One plugin process and its JSON-RPC 2.0 line transport over stdin/stdout
 * (spec rules 7-8, 12-13). The connection never restarts; the plugin service
 * owns lifecycle policy.
 */
export class PluginConnection {
  readonly child: ChildProcess
  private readonly pending = new Map<number, Pending>()
  private nextId = 1
  private buffer = Buffer.alloc(0)
  private stderr = ''
  private closed = false
  private failed = false
  private readonly closedPromise: Promise<void>
  private markClosed: () => void = () => undefined
  private readonly maxLineBytes: number
  private readonly maxLineLabel: string

  constructor(
    command: string,
    args: string[],
    options: { cwd: string; env: NodeJS.ProcessEnv; maxLineBytes?: number },
    private readonly handlers: ConnectionHandlers,
    spawn: SpawnFn,
    private readonly killTree: KillTreeFn,
  ) {
    this.maxLineBytes = options.maxLineBytes ?? PLUGIN_MAX_LINE_BYTES
    this.maxLineLabel =
      this.maxLineBytes % (1024 * 1024) === 0
        ? `${this.maxLineBytes / (1024 * 1024)} MiB`
        : `${this.maxLineBytes} bytes`
    this.closedPromise = new Promise((resolve) => {
      this.markClosed = resolve
    })
    this.child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env,
      shell: false,
      windowsHide: true,
      // POSIX: the plugin leads its own process group so killTree takes the tree.
      detached: process.platform !== 'win32',
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    this.child.stdout?.on('data', (chunk: Buffer) => this.read(chunk))
    this.child.stderr?.on('data', (chunk: Buffer) => {
      this.stderr = (this.stderr + chunk.toString('utf8')).slice(-PLUGIN_STDERR_TAIL_BYTES)
      this.handlers.onStderr(this.stderr)
    })
    // A write after the plugin closed stdin surfaces as an exit, not an unhandled error.
    this.child.stdin?.on('error', () => undefined)
    this.child.once('error', (error: NodeJS.ErrnoException) => {
      this.close(
        error.code === 'ENOENT'
          ? `Cannot start the plugin: command not found (${command})`
          : `Cannot start the plugin: ${error.code ?? error.message}`,
      )
    })
    // A grandchild holding stdout open must not hide an exit: close after the grace period.
    this.child.once('exit', () => {
      const timer = setTimeout(() => {
        this.killTree(this.child)
        this.close('Plugin process exited')
      }, PLUGIN_EXIT_GRACE_MS)
      timer.unref?.()
      void this.closedPromise.then(() => clearTimeout(timer))
    })
    this.child.once('close', (code, signal) => {
      this.close(
        signal
          ? `Plugin process ended by signal ${signal}`
          : `Plugin process exited with code ${code}`,
      )
    })
  }

  get isClosed(): boolean {
    return this.closed
  }

  /**
   * `answered` sees a successful result synchronously, so state it sets holds
   * for the next message even when it arrives in the same stdout chunk.
   */
  request(
    method: string,
    params: unknown,
    timeoutMs: number,
    answered?: (result: unknown) => void,
    signal?: AbortSignal,
  ): Promise<unknown> {
    if (signal?.aborted) return Promise.reject(createAbortError())
    if (this.closed) return Promise.reject(new AppError('protocol', 'The plugin is not running.'))
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      const cleanup = () => {
        signal?.removeEventListener('abort', onAbort)
      }
      const onAbort = () => {
        if (!this.pending.delete(id)) return
        clearTimeout(timer)
        cleanup()
        this.notify('$/cancelRequest', { id })
        reject(createAbortError())
      }
      const timer = setTimeout(() => {
        this.pending.delete(id)
        cleanup()
        reject(new AppError('timeout', `The plugin did not answer ${method} in time.`))
      }, timeoutMs)
      signal?.addEventListener('abort', onAbort, { once: true })
      this.pending.set(id, { answered, resolve, reject, timer, cleanup })
      this.send({ jsonrpc: JSON_RPC, id, method, ...(params === undefined ? {} : { params }) })
    })
  }

  notify(method: string, params?: unknown): void {
    if (this.closed) return
    this.send({ jsonrpc: JSON_RPC, method, ...(params === undefined ? {} : { params }) })
  }

  /** Kills the process tree now. Pending requests fail when the process closes. */
  kill(): void {
    this.killTree(this.child)
  }

  /**
   * Stop sequence (spec rule 8): `shutdown` with a 2 s deadline, `exit`, then
   * a 2 s grace before the tree is killed. Settles even if the process never
   * closes. An uninitialized plugin is killed at once.
   */
  async stop(graceful: boolean): Promise<void> {
    if (this.closed) return
    if (graceful) {
      try {
        await this.request('shutdown', undefined, PLUGIN_SHUTDOWN_DEADLINE_MS)
      } catch {
        // A failed or late shutdown answer still continues with exit and the grace period.
      }
      this.notify('exit')
      this.child.stdin?.end()
      let timer: ReturnType<typeof setTimeout> | undefined
      await Promise.race([
        this.closedPromise,
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, PLUGIN_EXIT_GRACE_MS)
        }),
      ])
      clearTimeout(timer)
    }
    if (!this.closed) {
      this.killTree(this.child)
      this.close('Plugin process was stopped')
    }
  }

  private send(message: Record<string, unknown>): void {
    try {
      this.child.stdin?.write(`${JSON.stringify(message)}\n`)
    } catch {
      // The close handler reports a dead process.
    }
  }

  private close(description: string): void {
    if (this.closed) return
    this.closed = true
    for (const [id, entry] of this.pending) {
      clearTimeout(entry.timer)
      entry.cleanup?.()
      entry.reject(new AppError('protocol', 'The plugin stopped before it answered.'))
      this.pending.delete(id)
    }
    this.markClosed()
    this.handlers.onExit(description)
  }

  private protocolError(message: string): undefined {
    if (this.failed || this.closed) return
    this.failed = true
    this.handlers.onProtocolError(message)
  }

  private read(chunk: Buffer): undefined {
    if (this.failed || this.closed) return
    this.buffer = Buffer.concat([this.buffer, chunk])
    for (;;) {
      const newline = this.buffer.indexOf(0x0a)
      if (newline < 0) break
      const line = this.buffer.subarray(0, newline)
      this.buffer = this.buffer.subarray(newline + 1)
      if (line.length > this.maxLineBytes)
        return this.protocolError(`a line exceeds ${this.maxLineLabel}`)
      this.handleLine(line)
      if (this.failed || this.closed) return
    }
    if (this.buffer.length > this.maxLineBytes)
      this.protocolError(`a line exceeds ${this.maxLineLabel}`)
  }

  private handleLine(raw: Buffer): undefined {
    let text: string
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(raw).replace(/\r$/, '')
    } catch {
      return this.protocolError('stdout is not UTF-8')
    }
    if (text.trim() === '') return
    let message: Record<string, unknown>
    try {
      const parsed: unknown = JSON.parse(text)
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed))
        return this.protocolError('a message is not a JSON-RPC object')
      message = parsed as Record<string, unknown>
    } catch {
      return this.protocolError('stdout contains invalid JSON')
    }
    if (message.jsonrpc !== JSON_RPC) return this.protocolError('a message is not JSON-RPC 2.0')
    if (typeof message.method === 'string') {
      if (
        message.params !== undefined &&
        (typeof message.params !== 'object' || message.params === null)
      )
        return this.protocolError(`${message.method} params must be an object or array`)
      if (message.id === undefined) {
        try {
          this.handlers.onNotification(message.method, message.params)
        } catch (error) {
          this.protocolError(error instanceof Error ? error.message : String(error))
        }
        return
      }
      if (!isId(message.id)) return this.protocolError('a request id must be a string or integer')
      const id = message.id
      this.handlers.onRequest(message.method, message.params, id).then(
        (result) => this.send({ jsonrpc: JSON_RPC, id, result: result ?? {} }),
        (error: unknown) => {
          const rpc =
            error instanceof RpcRequestError
              ? {
                  code: error.code,
                  message: error.message,
                  ...(error.data === undefined ? {} : { data: error.data }),
                }
              : { code: -32603, message: 'Internal host error' }
          this.send({ jsonrpc: JSON_RPC, id, error: rpc })
        },
      )
      return
    }
    // Response to a host request.
    if (typeof message.id !== 'number' || !Number.isInteger(message.id))
      return this.protocolError('a response has no valid id')
    const hasResult = Object.hasOwn(message, 'result')
    const hasError = Object.hasOwn(message, 'error')
    if (hasResult === hasError)
      return this.protocolError('a response needs exactly one of result or error')
    let rpcError: RpcError | null = null
    if (hasError) {
      const e = message.error as Record<string, unknown> | null
      if (
        typeof e !== 'object' ||
        e === null ||
        typeof e.code !== 'number' ||
        !Number.isInteger(e.code) ||
        typeof e.message !== 'string'
      )
        return this.protocolError('a response error must have an integer code and a message')
      rpcError = {
        code: e.code,
        message: e.message,
        ...(e.data === undefined ? {} : { data: e.data }),
      }
    }
    const entry = this.pending.get(message.id)
    if (!entry) {
      // A late answer to a request that already timed out is ignored (spec rule 13);
      // an id the host never sent is a protocol error.
      if (message.id >= 1 && message.id < this.nextId) return
      return this.protocolError('a response has an unknown id')
    }
    this.pending.delete(message.id)
    clearTimeout(entry.timer)
    entry.cleanup?.()
    if (rpcError) {
      entry.reject(new PluginRpcError(rpcError))
      return
    }
    entry.answered?.(message.result)
    entry.resolve(message.result)
  }
}
