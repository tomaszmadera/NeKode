import { PassThrough } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { serveTaskProgress } from './task-progress'

// `serveTaskProgress` reads process.stdin and writes process.stdout; each test
// swaps both for in-memory streams and stubs process.exit.
const realStdin = Object.getOwnPropertyDescriptor(process, 'stdin')
const realStdout = Object.getOwnPropertyDescriptor(process, 'stdout')

afterEach(() => {
  if (realStdin) Object.defineProperty(process, 'stdin', realStdin)
  if (realStdout) Object.defineProperty(process, 'stdout', realStdout)
  vi.restoreAllMocks()
})

function startServer() {
  const stdin = new PassThrough()
  const stdout = new PassThrough()
  Object.defineProperty(process, 'stdin', { value: stdin, configurable: true })
  Object.defineProperty(process, 'stdout', { value: stdout, configurable: true })
  const exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never)
  let signal: AbortSignal | undefined
  const started = new Promise<void>((resolve) => {
    serveTaskProgress((_action, _params, requestSignal) => {
      signal = requestSignal
      resolve()
      return new Promise((_resolve, reject) => {
        requestSignal.addEventListener('abort', () => reject(new Error('aborted')))
      })
    })
  })
  const send = (message: Record<string, unknown>) =>
    stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`)
  send({ id: 1, method: 'taskProgress/snapshot', params: {} })
  return { stdin, send, exit, started, signal: () => signal }
}

describe('serveTaskProgress', () => {
  it('the exit notification aborts a running request without a prior shutdown', async () => {
    const server = startServer()
    await server.started
    expect(server.signal()?.aborted).toBe(false)
    server.send({ method: 'exit' })
    await vi.waitFor(() => expect(server.exit).toHaveBeenCalledWith(0))
    expect(server.signal()?.aborted).toBe(true)
  })

  it('the end of stdin aborts a running request without a prior shutdown', async () => {
    const server = startServer()
    await server.started
    expect(server.signal()?.aborted).toBe(false)
    server.stdin.end()
    await vi.waitFor(() => expect(server.exit).toHaveBeenCalledWith(0))
    expect(server.signal()?.aborted).toBe(true)
  })
})
