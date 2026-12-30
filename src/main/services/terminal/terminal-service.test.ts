import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { createBottomTabId } from '@shared/bottom-tab-id'
import { AppError } from '@shared/ipc-error'
import { describe, expect, it, vi } from 'vitest'
import type { PtyFactory, PtyProcessLike, PtySpawnOptions } from './terminal-service'
import {
  commandBaseName,
  grokSessionEnded,
  shellDisplayName,
  TerminalService,
} from './terminal-service'

vi.mock('node:child_process', () => ({
  execFileSync: vi.fn(() => 'nekode-executable:/usr/bin/agent'),
}))

// Terminal service unit tests with a fake PTY injected (plan Stage 3): no
// real processes are spawned in vitest. Covers lazy spawn keyed by chatId,
// write/resize/data/exit routing, terminate-all on quit, idempotent cleanup
// and spawn-error handling.

class FakePty implements PtyProcessLike {
  readonly pid: number
  readonly options: PtySpawnOptions
  readonly killEmitsExit: boolean
  readonly writes: string[] = []
  readonly resizes: Array<{ cols: number; rows: number }> = []
  killCount = 0
  private dataListeners = new Set<(data: string) => void>()
  private exitListeners = new Set<(event: { exitCode: number; signal?: number }) => void>()

  constructor(pid: number, options: PtySpawnOptions, killEmitsExit = false) {
    this.pid = pid
    this.options = options
    this.killEmitsExit = killEmitsExit
  }

  write(data: string): void {
    this.writes.push(data)
  }

  resize(cols: number, rows: number): void {
    this.resizes.push({ cols, rows })
  }

  kill(): void {
    this.killCount += 1
    // ConPTY-style teardown: a kill can raise an exit event afterwards. The
    // service must swallow it while quitting (no chat-close flow on quit).
    if (this.killEmitsExit) {
      this.emitExit(0)
    }
  }

  onData(listener: (data: string) => void): { dispose(): void } {
    this.dataListeners.add(listener)
    return {
      dispose: () => {
        this.dataListeners.delete(listener)
      },
    }
  }

  onExit(listener: (event: { exitCode: number; signal?: number }) => void): { dispose(): void } {
    this.exitListeners.add(listener)
    return {
      dispose: () => {
        this.exitListeners.delete(listener)
      },
    }
  }

  emitData(data: string): void {
    for (const listener of [...this.dataListeners]) {
      listener(data)
    }
  }

  emitExit(exitCode: number): void {
    for (const listener of [...this.exitListeners]) {
      listener({ exitCode })
    }
  }
}

interface Harness {
  service: TerminalService
  ptys: FakePty[]
  spawn: ReturnType<typeof vi.fn>
}

/** Session state as callers observe it: a live write, or the rejection code. */
function writeCode(service: TerminalService, chatId: string): string {
  try {
    service.write(chatId, '')
    return 'running'
  } catch (error) {
    return error instanceof AppError ? (error.code ?? 'unknown') : 'unknown'
  }
}

function createHarness(
  options: {
    spawnError?: Error
    isDirectory?: (path: string) => boolean
    killEmitsExit?: boolean
    now?: () => number
  } = {},
): Harness {
  const ptys: FakePty[] = []
  const spawn = vi.fn((spawnOptions: PtySpawnOptions) => {
    if (options.spawnError !== undefined) {
      throw options.spawnError
    }
    const pty = new FakePty(1000 + ptys.length, spawnOptions, options.killEmitsExit ?? false)
    ptys.push(pty)
    return pty
  })
  const service = new TerminalService({
    createPty: spawn as unknown as PtyFactory,
    isDirectory: options.isDirectory ?? (() => true),
    shell: { file: 'powershell.exe', args: ['-NoLogo'] },
    cols: 80,
    rows: 24,
    now: options.now,
  })
  return { service, ptys, spawn }
}

describe('terminal service (fake PTY)', () => {
  it('shutdown waits for every native PTY exit and shares reentrant teardown', async () => {
    const { service, ptys } = createHarness()
    const exits = vi.fn()
    service.onExit(exits)
    service.create('t1', 'D:/a')
    service.create('t2', 'D:/a')
    const done = vi.fn()
    const pending = service.shutdown().then(done)
    expect(service.shutdown()).toBe(service.shutdown())
    expect(ptys.map((pty) => pty.killCount)).toEqual([1, 1])
    expect(() => service.create('t3', 'D:/a')).toThrow('application is closing')
    ptys[0].emitExit(0)
    await Promise.resolve()
    expect(done).not.toHaveBeenCalled()
    ptys[1].emitExit(0)
    await pending
    expect(done).toHaveBeenCalledOnce()
    expect(exits).not.toHaveBeenCalled()
  })

  it('shutdown reports a missing PTY exit and resolves on timeout so quit completes', async () => {
    vi.useFakeTimers()
    try {
      const { service } = createHarness()
      service.create('t1', 'D:/a')
      const reporter = vi.fn()
      const outcome = { state: 'pending' as 'pending' | 'resolved' | 'rejected' }
      const pending = service.shutdown(reporter).then(
        () => {
          outcome.state = 'resolved'
        },
        () => {
          outcome.state = 'rejected'
        },
      )
      expect(outcome.state).toBe('pending')
      await vi.advanceTimersByTimeAsync(6999)
      expect(outcome.state).toBe('pending')
      expect(reporter).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1)
      expect(reporter).toHaveBeenCalledOnce()
      const reported = reporter.mock.calls[0]?.[0]
      expect(reported).toBeInstanceOf(Error)
      expect((reported as Error).message).toBe('Terminal shutdown timed out.')
      await pending
      expect(outcome.state).toBe('resolved')
    } finally {
      vi.useRealTimers()
    }
  })

  it('shutdown does not kill or wait for an already exited PTY', async () => {
    const { service, ptys } = createHarness()
    service.create('t1', 'D:/a')
    ptys[0].emitExit(0)
    await service.shutdown()
    expect(ptys[0].killCount).toBe(0)
  })

  it('counts running terminals and ignores an exited session', () => {
    const { service, ptys } = createHarness()
    expect(service.runningCount()).toBe(0)
    service.create('t1', 'D:/a')
    service.create('t2', 'D:/b')
    expect(service.runningCount()).toBe(2)
    ptys[0].emitExit(0)
    expect(service.runningCount()).toBe(1)
  })

  it('spawns lazily and keeps exactly one PTY per chat', () => {
    const { service, ptys, spawn } = createHarness()
    expect(spawn).not.toHaveBeenCalled()

    const id = service.create('t1', 'D:/code/demo')
    expect(id).toBe('t1')
    expect(spawn).toHaveBeenCalledTimes(1)
    expect(ptys[0].options.cwd).toBe('D:/code/demo')
    expect(ptys[0].options.file).toBe('powershell.exe')

    // Idempotent while the session is alive (one PTY per chat, spec rules).
    service.create('t1', 'D:/code/demo')
    service.create('t1', 'D:/code/other')
    expect(spawn).toHaveBeenCalledTimes(1)

    // A second chat gets its own process.
    service.create('t2', 'D:/code/demo')
    expect(spawn).toHaveBeenCalledTimes(2)
    expect(ptys).toHaveLength(2)
  })

  it("routes write and resize to the chat's own PTY", () => {
    const { service, ptys } = createHarness()
    service.create('t1', 'D:/a')
    service.create('t2', 'D:/b')

    service.write('t1', 'dir\r')
    service.write('t2', 'git status\r')
    service.resize('t2', 120, 40)

    expect(ptys[0].writes).toEqual(['dir\r'])
    expect(ptys[1].writes).toEqual(['git status\r'])
    expect(ptys[0].resizes).toEqual([])
    expect(ptys[1].resizes).toEqual([{ cols: 120, rows: 40 }])
  })

  it('routes PTY data and exit events by chatId (no cross-chat bleed)', () => {
    const { service, ptys } = createHarness()
    const dataEvents: Array<[string, string]> = []
    const exitEvents: Array<[string, number]> = []
    service.onData((chatId, data) => dataEvents.push([chatId, data]))
    service.onExit((chatId, exitCode) => exitEvents.push([chatId, exitCode]))

    service.create('t1', 'D:/a')
    service.create('t2', 'D:/b')

    ptys[0].emitData('hello from t1')
    ptys[1].emitData('hello from t2')
    ptys[1].emitExit(3)

    expect(dataEvents).toEqual([
      ['t1', 'hello from t1'],
      ['t2', 'hello from t2'],
    ])
    expect(exitEvents).toEqual([['t2', 3]])
  })

  it('replaces an exited session with a fresh PTY on the next create', () => {
    const { service, ptys, spawn } = createHarness()
    service.create('t1', 'D:/a')
    ptys[0].emitExit(0)
    expect(writeCode(service, 't1')).toBe('conflict')

    service.create('t1', 'D:/a')
    expect(spawn).toHaveBeenCalledTimes(2)
    expect(ptys[1].pid).not.toBe(ptys[0].pid)
    expect(writeCode(service, 't1')).toBe('running')
  })

  it('writes to unknown chats reject as not_found; writes to ended sessions reject as a typed conflict', () => {
    const { service, ptys } = createHarness()
    service.create('t1', 'D:/a')
    ptys[0].emitExit(0)

    expect(() => service.write('ghost', 'x')).toThrow(AppError)
    try {
      service.write('ghost', 'x')
    } catch (error) {
      expect((error as AppError).code).toBe('not_found')
    }
    // An exit/write race must not fail the renderer: the write is rejected as
    // a conflict (typed) and the PTY receives nothing.
    expect(() => service.write('t1', 'x')).toThrow(AppError)
    try {
      service.write('t1', 'x')
    } catch (error) {
      expect((error as AppError).code).toBe('conflict')
    }
    expect(ptys[0].writes).toEqual([])
  })

  it('spawn failure rejects with a typed error and leaves no half session', () => {
    const { service, spawn } = createHarness({ spawnError: new Error('conpty failed') })
    expect(() => service.create('t1', 'D:/a')).toThrow(AppError)
    try {
      service.create('t1', 'D:/a')
    } catch (error) {
      expect((error as AppError).code).toBe('unknown')
    }
    expect(writeCode(service, 't1')).toBe('not_found')

    // A later attempt retries the spawn instead of caching the failure.
    const retry = createHarness()
    retry.service.create('t1', 'D:/a')
    expect(retry.spawn).toHaveBeenCalledTimes(1)
    expect(spawn).toHaveBeenCalledTimes(2)
  })

  it('missing project directory rejects as not_found without spawning', () => {
    const { service, spawn } = createHarness({ isDirectory: () => false })
    expect(() => service.create('t1', 'D:/gone')).toThrow(AppError)
    try {
      service.create('t1', 'D:/gone')
    } catch (error) {
      expect((error as AppError).code).toBe('not_found')
    }
    expect(spawn).not.toHaveBeenCalled()
  })

  it('terminateAll kills every PTY (app-quit teardown) and is idempotent', () => {
    const { service, ptys } = createHarness()
    service.create('t1', 'D:/a')
    service.create('t2', 'D:/b')
    service.create('t3', 'D:/c')

    service.terminateAll()
    service.terminateAll()
    service.terminate('t1')

    expect(ptys.map((pty) => pty.killCount)).toEqual([1, 1, 1])
    expect(writeCode(service, 't1')).toBe('not_found')
    expect(writeCode(service, 't2')).toBe('not_found')
    expect(writeCode(service, 't3')).toBe('not_found')
  })

  it('quit teardown emits no exit events (chat removal is suppressed during quit)', () => {
    // ConPTY-style kill raises an exit event afterwards; the chat-close flow
    // (renderer-driven chat removal, spec Behaviour 11) must never start while
    // the application quits: chats stay in the tree and the database.
    const { service, ptys } = createHarness({ killEmitsExit: true })
    const exitEvents: Array<[string, number]> = []
    service.onExit((chatId, exitCode) => exitEvents.push([chatId, exitCode]))
    service.create('t1', 'D:/a')
    service.create('t2', 'D:/b')

    service.terminateAll()

    expect(ptys.map((pty) => pty.killCount)).toEqual([1, 1])
    expect(exitEvents).toEqual([])
    expect(writeCode(service, 't1')).toBe('not_found')
    expect(writeCode(service, 't2')).toBe('not_found')

    // Late exit events after the teardown are dropped as well.
    ptys[0].emitExit(3)
    ptys[1].emitExit(3)
    expect(exitEvents).toEqual([])
  })

  it('terminate on an unknown chat is a safe no-op', () => {
    const { service } = createHarness()
    expect(() => service.terminate('ghost')).not.toThrow()
  })

  it('a bottom tab id can create, write, resize, and exit without affecting a chat id', () => {
    const { service, ptys } = createHarness()
    const bottomId = createBottomTabId('p1')
    const dataEvents: Array<[string, string]> = []
    const exitEvents: Array<[string, number]> = []
    service.onData((sessionId, data) => dataEvents.push([sessionId, data]))
    service.onExit((sessionId, exitCode) => exitEvents.push([sessionId, exitCode]))

    service.create('chat-1', 'D:/chat')
    service.create(bottomId, 'D:/bottom')
    service.write(bottomId, 'dir\r')
    service.resize(bottomId, 100, 40)
    ptys[0]?.emitData('from-chat')
    ptys[1]?.emitData('from-bottom')
    ptys[1]?.emitExit(0)

    expect(ptys[0]?.writes).toEqual([])
    expect(ptys[1]?.writes).toEqual(['dir\r'])
    expect(ptys[1]?.resizes).toEqual([{ cols: 100, rows: 40 }])
    expect(dataEvents).toEqual([
      ['chat-1', 'from-chat'],
      [bottomId, 'from-bottom'],
    ])
    expect(exitEvents).toEqual([[bottomId, 0]])
    expect(writeCode(service, 'chat-1')).toBe('running')
    expect(writeCode(service, bottomId)).toBe('conflict')
    expect(ptys[0]?.killCount).toBe(0)
  })

  it('project-scoped bottom teardown kills only that project, and quit kills every PTY without exits', () => {
    const { service, ptys } = createHarness({ killEmitsExit: true })
    const bottomP1 = createBottomTabId('p1')
    const bottomP2 = createBottomTabId('p2')
    const exitEvents: Array<[string, number]> = []
    service.onExit((sessionId, exitCode) => exitEvents.push([sessionId, exitCode]))
    service.create('chat-p1', 'D:/a')
    service.create(bottomP1, 'D:/a')
    service.create('chat-p2', 'D:/b')
    service.create(bottomP2, 'D:/b')

    service.terminateProjectBottom('p1')
    expect(ptys.map((pty) => pty.killCount)).toEqual([0, 1, 0, 0])
    expect(writeCode(service, 'chat-p1')).toBe('running')
    expect(writeCode(service, bottomP1)).toBe('not_found')
    expect(writeCode(service, 'chat-p2')).toBe('running')
    expect(writeCode(service, bottomP2)).toBe('running')
    // Project removal is not a chat close: the chat PTY is left for the
    // caller that owns chat ids, and no exit event is raised for the bottom tab.
    expect(exitEvents).toEqual([])

    service.terminateAll()
    expect(ptys.map((pty) => pty.killCount)).toEqual([1, 1, 1, 1])
    expect(exitEvents).toEqual([])
    expect(writeCode(service, 'chat-p1')).toBe('not_found')
    expect(writeCode(service, 'chat-p2')).toBe('not_found')
    expect(writeCode(service, bottomP2)).toBe('not_found')
  })

  it('a bottom tab closed before create within TTL does not spawn', () => {
    let currentTime = 10_000
    const { service, spawn } = createHarness({ now: () => currentTime })
    const bottomId = createBottomTabId('p1')
    service.terminate(bottomId)
    expect(spawn).not.toHaveBeenCalled()
    // Exactly the 30 s TTL is still inside the guard: a shorter bound spawns here.
    currentTime += 30_000
    let refused: string | undefined
    try {
      service.create(bottomId, 'D:/a')
    } catch (error) {
      refused = error instanceof AppError ? error.code : undefined
    }
    expect(refused).toBe('conflict')
    expect(spawn).not.toHaveBeenCalled()
    expect(writeCode(service, bottomId)).toBe('not_found')
  })

  it('a bottom tab closed before create after TTL has expired is allowed to spawn', () => {
    let currentTime = 10_000
    const { service, spawn } = createHarness({ now: () => currentTime })
    const bottomId = createBottomTabId('p1')
    service.terminate(bottomId)
    // One millisecond past the 30 s TTL the refusal token has expired.
    currentTime += 30_001
    service.create(bottomId, 'D:/a')
    expect(spawn).toHaveBeenCalledTimes(1)
    expect(writeCode(service, bottomId)).toBe('running')
  })

  it('keeps at most 100 closed bottom tabs and evicts the oldest', () => {
    let currentTime = 1_000
    const { service, spawn } = createHarness({ now: () => currentTime })
    const ids: string[] = []
    // A lowered capacity would keep the first five and refuse their creates.
    for (let i = 0; i < 105; i++) {
      currentTime += 10
      const id = createBottomTabId(`p${i}`)
      ids.push(id)
      service.terminate(id)
    }
    for (let i = 0; i < 5; i++) {
      service.create(ids[i], 'D:/a')
    }
    expect(spawn).toHaveBeenCalledTimes(5)
    let refused: string | undefined
    try {
      service.create(ids[5], 'D:/a')
    } catch (error) {
      refused = error instanceof AppError ? error.code : undefined
    }
    expect(refused).toBe('conflict')
    expect(spawn).toHaveBeenCalledTimes(5)
  })

  it('unsubscribing stops data/exit delivery', () => {
    const { service, ptys } = createHarness()
    const seen: string[] = []
    const unsubscribe = service.onData((chatId, data) => seen.push(`${chatId}:${data}`))
    service.create('t1', 'D:/a')
    ptys[0].emitData('a')
    unsubscribe()
    ptys[0].emitData('b')
    expect(seen).toEqual(['t1:a'])
  })
})

describe('shellDisplayName', () => {
  it('derives the chat label from the shell the PTY spawns with', () => {
    expect(shellDisplayName({ file: 'powershell.exe', args: ['-NoLogo'] })).toBe('PowerShell')
    expect(
      shellDisplayName({
        file: 'C:/Windows/System32/WindowsPowerShell/v1.0/powershell.exe',
        args: [],
      }),
    ).toBe('PowerShell')
    expect(shellDisplayName({ file: '/bin/zsh', args: [] })).toBe('zsh')
    expect(shellDisplayName({ file: 'pwsh.exe', args: [] })).toBe('pwsh')
    expect(shellDisplayName({ file: '/usr/bin/fish', args: [] })).toBe('fish')
  })

  it('defaults to the platform shell configuration', () => {
    const platform = process.platform
    try {
      vi.stubEnv('SHELL', '/usr/bin/zsh')
      Object.defineProperty(process, 'platform', { value: 'linux', configurable: true })
      expect(shellDisplayName()).toBe('zsh')
      Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
      expect(shellDisplayName()).toBe('PowerShell')
    } finally {
      Object.defineProperty(process, 'platform', { value: platform, configurable: true })
      vi.unstubAllEnvs()
    }
  })
})

describe('WSL terminal routing', () => {
  it('rejects an unavailable Linux CLI before spawning or registering a session', () => {
    const { service, spawn } = createHarness()
    vi.mocked(execFileSync).mockReturnValueOnce('')
    expect(() =>
      service.create('missing', '\\\\wsl$\\Ubuntu\\tmp', {
        file: 'missing-cli',
        args: ['PRIVATE_PROMPT'],
      }),
    ).toThrow(/missing-cli.*Ubuntu/)
    expect(spawn).not.toHaveBeenCalled()
    expect(writeCode(service, 'missing')).toBe('not_found')
  })

  it('keeps WSL sessions on repeated attach and disposes only owned sessions on close and quit', () => {
    const { service, ptys, spawn } = createHarness({ killEmitsExit: true })
    const exits = vi.fn()
    service.onExit(exits)
    const path = '\\\\wsl$\\Ubuntu\\home\\user'
    service.create('chat', path)
    const bottom = createBottomTabId('wsl')
    service.create(bottom, path)
    service.create('chat', path)
    expect(spawn).toHaveBeenCalledTimes(2)
    service.terminate(bottom)
    expect(ptys[1].killCount).toBe(1)
    expect(writeCode(service, 'chat')).toBe('running')
    service.terminateAll()
    expect(ptys[0].killCount).toBe(1)
    expect(exits).not.toHaveBeenCalled()
    expect(() => service.create('late', path)).toThrow(/closing/)
  })
  it('rejects an agent executable that only exists as a Windows interop shim', () => {
    // A bare profile name for a WSL UNC project is resolved by the distribution's
    // login PATH; the npm shim there execs a Windows PE through interop, so the
    // launch must fail visibly instead of starting a Windows process (spec
    // project-environments Behaviour 9).
    const { service, spawn } = createHarness()
    vi.mocked(execFileSync).mockReturnValueOnce(
      'nekode-executable:/mnt/c/Users/tomek/AppData/Roaming/npm/opencode',
    )
    expect(() =>
      service.create('agent', '\\\\wsl$\\Ubuntu\\home\\u', { file: 'opencode', args: ['--auto'] }),
    ).toThrow(/on a Windows drive in WSL distribution "Ubuntu"/)
    expect(spawn).not.toHaveBeenCalled()
    expect(writeCode(service, 'agent')).toBe('not_found')
  })

  it('starts the distribution default in Linux cwd with a separate host cwd', () => {
    const { service, spawn } = createHarness()
    service.create('wsl-chat', '\\\\wsl.localhost\\Ubuntu-24.04\\home\\u\\My Project')
    expect(spawn.mock.calls.map(([{ file, args, cwd }]) => ({ file, args, cwd }))).toEqual([
      {
        file: 'wsl.exe',
        args: ['--distribution', 'Ubuntu-24.04', '--cd', '/home/u/My Project'],
        cwd: process.cwd(),
      },
    ])
  })
  it('forwards a Linux executable and argv without shell interpolation', () => {
    const { service, spawn } = createHarness()
    service.create('agent', '\\\\wsl$\\Ubuntu\\home\\u', {
      file: '/usr/bin/agent',
      args: ['a b', '$(touch nope)', '"quote"', 'ą'],
    })
    expect(spawn).toHaveBeenCalledWith(
      expect.objectContaining({
        file: 'wsl.exe',
        args: [
          '--distribution',
          'Ubuntu',
          '--cd',
          '/home/u',
          '--exec',
          'bash',
          '-lc',
          'exec "$@"',
          'bash',
          '/usr/bin/agent',
          'a b',
          '$(touch nope)',
          '"quote"',
          'ą',
        ],
      }),
    )
  })
  it('refuses a Windows agent executable before spawning', () => {
    const { service, spawn } = createHarness()
    expect(() =>
      service.create('agent', '\\\\wsl$\\Ubuntu\\home\\u', {
        file: 'C:\\tools\\agent.exe',
        args: [],
      }),
    ).toThrow(/Linux executable/)
    expect(spawn).not.toHaveBeenCalled()
  })
})

describe('grok quit closes the chat', () => {
  it('kills a Grok process that stays up after its quit banner so the chat can close', () => {
    vi.useFakeTimers()
    try {
      const { service, ptys } = createHarness({ killEmitsExit: true })
      const exits = vi.fn()
      service.onExit(exits)
      service.create('t1', 'D:/a', {
        file: 'C:/Users/tomek/.grok/bin/grok.exe',
        args: ['--permission-mode', 'auto'],
      })
      ptys[0].emitData('before\r\nResume this session with:\r\n  ')
      ptys[0].emitData('grok --resume 9f00caa0-5042-4872-8244-9f4e2c3abc49\r\n')
      expect(ptys[0].killCount).toBe(0)
      // The 250 ms grace is the contract: a later or earlier kill reds a row.
      vi.advanceTimersByTime(249)
      expect(ptys[0].killCount).toBe(0)
      vi.advanceTimersByTime(1)
      expect(ptys[0].killCount).toBe(1)
      expect(exits).toHaveBeenCalledExactlyOnceWith('t1', 0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not kill Grok when the process exits on its own after the banner', async () => {
    vi.useFakeTimers()
    try {
      const { service, ptys } = createHarness()
      service.create('t1', 'D:/a', { file: 'grok', args: [] })
      ptys[0].emitData('Resume this session with:\r\n  grok --minimal --resume abc\r\n')
      ptys[0].emitExit(0)
      await vi.runAllTimersAsync()
      expect(ptys[0].killCount).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('leaves a shell session alone when its output contains the Grok quit banner', async () => {
    vi.useFakeTimers()
    try {
      const { service, ptys } = createHarness()
      service.create('t1', 'D:/a')
      ptys[0].emitData('Resume this session with:\r\n  grok --resume abc\r\n')
      await vi.runAllTimersAsync()
      expect(ptys[0].killCount).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('grok quit banner', () => {
  it('matches the quit banner and ignores the welcome-screen resume row', () => {
    expect(commandBaseName('C:/Users/tomek/.grok/bin/grok.exe')).toBe('grok')
    expect(commandBaseName('grok.CMD')).toBe('grok')
    expect(
      grokSessionEnded(
        'Resume this session with:\r\n  grok --resume 9f00caa0-5042-4872-8244-9f4e2c3abc49\r\n',
      ),
    ).toBe(true)
    expect(
      grokSessionEnded('\x1b[?1049lResume this session with:\n  grok --minimal --resume abc\n'),
    ).toBe(true)
    expect(grokSessionEnded('Resume session')).toBe(false)
    expect(grokSessionEnded('press again to quit')).toBe(false)
  })
})

describe('command state (bottom-auxiliary-terminal Behaviour 19)', () => {
  function start(file: string, readCommandState: (pid: number) => Promise<'running' | 'idle'>) {
    const service = new TerminalService({
      createPty: (options) => new FakePty(41, options),
      isDirectory: () => true,
      shell: { file, args: [] },
      readCommandState,
    })
    service.create('bottom:p1:tab', '/code/demo')
    return service
  }

  it('asks about the process of the tab and passes the answer on', async () => {
    const read = vi.fn(async () => 'idle' as const)
    expect(await start('/bin/bash', read).commandState('bottom:p1:tab')).toBe('idle')
    expect(read).toHaveBeenCalledWith(41)
  })

  it('does not guess for a WSL shell or a tab without a session', async () => {
    const read = vi.fn(async () => 'idle' as const)
    const service = start('wsl.exe', read)
    expect(await service.commandState('bottom:p1:tab')).toBe('unknown')
    expect(await service.commandState('bottom:p1:other')).toBe('unknown')
    expect(read).not.toHaveBeenCalled()
  })

  it('answers a failed check with unknown and logs it once', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      const service = start('/bin/bash', () => Promise.reject(new Error('denied')))
      expect(await service.commandState('bottom:p1:tab')).toBe('unknown')
      expect(await service.commandState('bottom:p1:tab')).toBe('unknown')
      expect(log).toHaveBeenCalledOnce()
    } finally {
      log.mockRestore()
    }
  })
})

describe('TerminalService shellIntegration opt-in (spec ssh-session-cwd)', () => {
  it('applies local shell integration only when shellIntegration is true', () => {
    const { service, spawn } = createHarness()
    const pwsh = { file: 'powershell.exe', args: ['-NoLogo'] }
    service.create('chat-1', 'D:/code/demo', pwsh, { shellIntegration: true })
    service.create('bottom:p1:tab', 'D:/code/demo', pwsh)
    service.create('agent-1', 'D:/code/demo', pwsh)

    expect(spawn.mock.calls[0]?.[0].args).toContain('-NoExit')
    expect(spawn.mock.calls[0]?.[0].args).toContain('-Command')
    expect(spawn.mock.calls[1]?.[0].args).toEqual(['-NoLogo'])
    expect(spawn.mock.calls[2]?.[0].args).toEqual(['-NoLogo'])
  })

  it('cleans up temporary shell init files if PTY spawn fails', () => {
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    let createdInitDir: string | undefined
    try {
      const service = new TerminalService({
        createPty: (options) => {
          createdInitDir = options.env.NEKODE_ZDOTDIR
          throw new Error('ENOENT')
        },
        isDirectory: () => true,
      })
      expect(() =>
        service.create(
          'chat-1',
          'D:/code/demo',
          { file: '/bin/zsh', args: [] },
          { shellIntegration: true },
        ),
      ).toThrow('Failed to start the terminal process.')
      expect(createdInitDir).toBeDefined()
      expect(existsSync(createdInitDir ?? '')).toBe(false)
    } finally {
      errorLog.mockRestore()
    }
  })
})
