import type { ChildProcess } from 'node:child_process'
import { describe, expect, it, vi } from 'vitest'
import { killPluginTree } from './plugin-connection'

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
