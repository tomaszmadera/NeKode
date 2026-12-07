import type { ChildProcess } from 'node:child_process'
import { describe, expect, it, vi } from 'vitest'
import { killPluginTree, PLUGIN_DOMAIN_MAX_LINE_BYTES, PluginConnection } from './plugin-connection'
import { fakeSpawner } from './plugin-test-support'

function child(fields: Partial<Record<'pid' | 'exitCode' | 'signalCode', unknown>>) {
  return {
    pid: 4242,
    exitCode: null,
    signalCode: null,
    kill: vi.fn(),
    ...fields,
  } as unknown as ChildProcess & { kill: ReturnType<typeof vi.fn> }
}

describe('killPluginTree', () => {
  it('kills the POSIX process group even after the leader exited', () => {
    const kill = vi.fn()
    const exited = child({ exitCode: 0 })
    killPluginTree(exited, 'linux', kill)
    expect(kill).toHaveBeenCalledWith(-4242, 'SIGKILL')
    expect(exited.kill).not.toHaveBeenCalled()
  })

  it('treats a missing group as already gone and falls back to the live leader otherwise', () => {
    const esrch = vi.fn(() => {
      throw Object.assign(new Error('kill ESRCH'), { code: 'ESRCH' })
    })
    const gone = child({ exitCode: 0 })
    killPluginTree(gone, 'linux', esrch)
    expect(gone.kill).not.toHaveBeenCalled()

    const eperm = vi.fn(() => {
      throw Object.assign(new Error('kill EPERM'), { code: 'EPERM' })
    })
    const leader = child({})
    killPluginTree(leader, 'linux', eperm)
    expect(leader.kill).toHaveBeenCalledWith('SIGKILL')
  })

  it('keeps the taskkill tree kill on Windows', () => {
    const kill = vi.fn()
    const windows = vi.fn()
    const target = child({})
    killPluginTree(target, 'win32', kill, windows)
    expect(windows).toHaveBeenCalledWith(target)
    expect(kill).not.toHaveBeenCalled()
  })
})

describe('PluginConnection API 3 transport', () => {
  function connect(maxLineBytes?: number) {
    const spawner = fakeSpawner()
    const onProtocolError = vi.fn()
    const onExit = vi.fn()
    const connection = new PluginConnection(
      'node',
      ['index.cjs'],
      { cwd: '.', env: {}, ...(maxLineBytes === undefined ? {} : { maxLineBytes }) },
      {
        onRequest: async () => ({}),
        onNotification: () => undefined,
        onProtocolError,
        onExit,
        onStderr: () => undefined,
      },
      spawner.spawn,
      spawner.killTree,
    )
    return { connection, child: spawner.children[0], onProtocolError, onExit }
  }

  it('accepts > 1 MiB payloads when maxLineBytes is 10 MiB and rejects above the limit', async () => {
    const { connection, child, onProtocolError } = connect(PLUGIN_DOMAIN_MAX_LINE_BYTES)
    const big = 'x'.repeat(2 * 1024 * 1024)
    const pending = connection.request('domain/read', {}, 5000)
    const id = child.received[0].id
    child.send({ id, result: { data: big } })
    await expect(pending).resolves.toEqual({ data: big })
    expect(onProtocolError).not.toHaveBeenCalled()

    child.raw(`${'a'.repeat(PLUGIN_DOMAIN_MAX_LINE_BYTES + 1)}\n`)
    expect(onProtocolError).toHaveBeenCalledWith('a line exceeds 10 MiB')
  })

  it('cancels an in-flight request on AbortSignal, notifies $/cancelRequest, and ignores late replies', async () => {
    const { connection, child, onProtocolError } = connect()
    const preAborted = new AbortController()
    preAborted.abort()
    await expect(
      connection.request('domain/read', {}, 5000, undefined, preAborted.signal),
    ).rejects.toMatchObject({ name: 'AbortError' })
    expect(child.received).toHaveLength(0)

    const controller = new AbortController()
    const pending = connection.request('domain/read', { n: 1 }, 5000, undefined, controller.signal)
    const reqId = child.received[0].id
    controller.abort()
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
    expect(child.received[1]).toEqual({
      jsonrpc: '2.0',
      method: '$/cancelRequest',
      params: { id: reqId },
    })
    // A late answer for the canceled request id is ignored without protocol error.
    child.send({ id: reqId, result: { late: true } })
    expect(onProtocolError).not.toHaveBeenCalled()
  })
})
