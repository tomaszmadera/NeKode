// Minimal JSON-RPC 2.0 over newline-delimited stdin/stdout for a NeKode plugin.
import type { Readable, Writable } from 'node:stream'

/** A JSON-RPC error returned by the host. */
export class HostError extends Error {
  constructor(
    message: string,
    readonly code: number,
    readonly data?: { code?: string; reason?: string },
  ) {
    super(message)
  }
}

export interface RpcHandlers {
  onRequest(method: string, params: Record<string, unknown>): Promise<unknown>
  onNotification(method: string, params: Record<string, unknown>): void
}

/** An error answer to a host request. */
export class RequestError extends Error {
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message)
  }
}

export class StdioRpc {
  private nextId = 1
  private readonly pending = new Map<
    number,
    { resolve(value: unknown): void; reject(error: Error): void }
  >()
  private buffer = ''

  constructor(
    input: Readable,
    private readonly output: Writable,
    private readonly handlers: RpcHandlers,
  ) {
    input.setEncoding('utf8')
    input.on('data', (chunk: string) => {
      this.buffer += chunk
      for (
        let newline = this.buffer.indexOf('\n');
        newline >= 0;
        newline = this.buffer.indexOf('\n')
      ) {
        const line = this.buffer.slice(0, newline).trim()
        this.buffer = this.buffer.slice(newline + 1)
        if (line) this.handle(line)
      }
    })
  }

  request(method: string, params: unknown): Promise<unknown> {
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      this.write({ jsonrpc: '2.0', id, method, params })
    })
  }

  notify(method: string, params: unknown): void {
    this.write({ jsonrpc: '2.0', method, params })
  }

  private write(message: unknown): void {
    this.output.write(`${JSON.stringify(message)}\n`)
  }

  private handle(line: string): void {
    const message = JSON.parse(line) as Record<string, unknown>
    const params = (message.params ?? {}) as Record<string, unknown>
    if (typeof message.method === 'string') {
      if (message.id === undefined) {
        this.handlers.onNotification(message.method, params)
        return
      }
      const id = message.id
      this.handlers.onRequest(message.method, params).then(
        (result) => this.write({ jsonrpc: '2.0', id, result: result ?? {} }),
        (error: unknown) =>
          this.write({
            jsonrpc: '2.0',
            id,
            error: {
              code: error instanceof RequestError ? error.code : -32000,
              message: error instanceof Error ? error.message : String(error),
            },
          }),
      )
      return
    }
    const entry = this.pending.get(message.id as number)
    if (!entry) return
    this.pending.delete(message.id as number)
    if (message.error) {
      const e = message.error as {
        code: number
        message: string
        data?: { code?: string; reason?: string }
      }
      entry.reject(new HostError(e.message, e.code, e.data))
    } else entry.resolve(message.result)
  }
}
