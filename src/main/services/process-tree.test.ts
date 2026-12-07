import type { ChildProcess, spawn } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import { killTree } from './process-tree'

function fakeChild(fields: Partial<Record<'pid' | 'exitCode' | 'signalCode', unknown>> = {}) {
  return {
    pid: 4242,
    exitCode: null,
    signalCode: null,
    kill: vi.fn(),
    ...fields,
  } as unknown as ChildProcess & { kill: ReturnType<typeof vi.fn> }
}

describe('killTree', () => {
  it('kills live Windows trees via taskkill with error listener and unref', () => {
    const killer = Object.assign(new EventEmitter(), { unref: vi.fn() })
    const spawner = vi.fn(() => killer) as unknown as typeof spawn
    killTree(fakeChild(), spawner, 'win32')
    expect(spawner).toHaveBeenCalledWith('taskkill', ['/PID', '4242', '/T', '/F'], {
      windowsHide: true,
    })
    expect(killer.listenerCount('error')).toBeGreaterThan(0)
    expect(killer.unref).toHaveBeenCalledTimes(1)
    expect(() => killer.emit('error', new Error('ENOENT'))).not.toThrow()
  })

  it('skips Windows taskkill when the child already exited or has no pid', () => {
    const spawner = vi.fn() as unknown as typeof spawn
    killTree(fakeChild({ exitCode: 0 }), spawner, 'win32')
    killTree(fakeChild({ signalCode: 'SIGTERM' }), spawner, 'win32')
    killTree(fakeChild({ pid: undefined }), spawner, 'win32')
    expect(spawner).not.toHaveBeenCalled()
  })

  it('swallows synchronous Windows spawn failures', () => {
    const spawner = vi.fn(() => {
      throw new Error('EACCES')
    }) as unknown as typeof spawn
    expect(() => killTree(fakeChild(), spawner, 'win32')).not.toThrow()
  })

  it('kills the POSIX process group even after the leader exited', () => {
    const kill = vi.fn()
    const exited = fakeChild({ exitCode: 0 })
    killTree(exited, undefined, 'linux', kill)
    expect(kill).toHaveBeenCalledWith(-4242, 'SIGKILL')
    expect(exited.kill).not.toHaveBeenCalled()
  })

  it('treats ESRCH as already gone and falls back to live leader on other errors', () => {
    const esrch = vi.fn(() => {
      throw Object.assign(new Error('kill ESRCH'), { code: 'ESRCH' })
    })
    const live = fakeChild()
    killTree(live, undefined, 'linux', esrch)
    expect(live.kill).not.toHaveBeenCalled()

    const eperm = vi.fn(() => {
      throw Object.assign(new Error('kill EPERM'), { code: 'EPERM' })
    })
    const leader = fakeChild()
    killTree(leader, undefined, 'linux', eperm)
    expect(leader.kill).toHaveBeenCalledWith('SIGKILL')

    const exited = fakeChild({ exitCode: 0 })
    killTree(exited, undefined, 'linux', eperm)
    expect(exited.kill).not.toHaveBeenCalled()
  })
})
