import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  EXEC_STDERR_MAX_BYTES,
  EXEC_STDOUT_MAX_BYTES,
  execArgv,
  HostExecRunner,
  parseExecParams,
  RPC_EXEC_FAILED,
  RPC_TIMEOUT,
} from './host-exec'
import { PLUGIN_EXIT_GRACE_MS } from './plugin-connection'
import { type FakeChild, fakeSpawner } from './plugin-test-support'

const params = (overrides: Record<string, unknown> = {}) =>
  parseExecParams({
    environment: 'local',
    command: 'docker',
    args: ['ps'],
    timeoutMs: 5000,
    ...overrides,
  })

async function settle(): Promise<void> {
  for (let i = 0; i < 10; i++) await new Promise<void>((resolve) => process.nextTick(resolve))
}

describe('host/exec params and argv', () => {
  it('runs local commands directly and WSL commands through wsl.exe --exec', () => {
    expect(execArgv(params())).toEqual({ command: 'docker', args: ['ps'] })
    expect(execArgv(params({ environment: 'wsl:Ubuntu' }))).toEqual({
      command: 'wsl.exe',
      args: ['--distribution', 'Ubuntu', '--exec', 'docker', 'ps'],
    })
  })

  it('rejects invalid params', () => {
    expect(() => params({ timeoutMs: 999 })).toThrow('timeoutMs')
    expect(() => params({ timeoutMs: 60_001 })).toThrow('timeoutMs')
    expect(() => params({ environment: 'ssh:x' })).toThrow('environment')
    expect(() => params({ args: 'ps' })).toThrow('args')
    expect(() => params({ shell: true })).toThrow('unknown param')
  })
})

describe('HostExecRunner', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  const runner = (platform: NodeJS.Platform = 'linux', distributions: string[] = []) => {
    const spawner = fakeSpawner()
    const exec = new HostExecRunner({
      spawn: spawner.spawn,
      killTree: spawner.killTree,
      platform,
      listDistributions: async () => distributions,
    })
    return { spawner, exec }
  }

  it('fails WSL environments on a non-Windows host and unknown distributions', async () => {
    await expect(
      runner('linux').exec.run(params({ environment: 'wsl:Ubuntu' })),
    ).rejects.toMatchObject({
      code: RPC_EXEC_FAILED,
      data: { code: 'exec_failed' },
    })
    const windows = runner('win32', ['Debian'])
    await expect(windows.exec.run(params({ environment: 'wsl:Ubuntu' }))).rejects.toMatchObject({
      code: RPC_EXEC_FAILED,
      message: 'WSL distribution "Ubuntu" is not installed.',
    })
    const ok = windows.exec.run(params({ environment: 'wsl:Debian' }))
    await settle()
    const child = windows.spawner.children[0]
    expect([child.command, child.args]).toEqual([
      'wsl.exe',
      ['--distribution', 'Debian', '--exec', 'docker', 'ps'],
    ])
    child.exit(0)
    await expect(ok).resolves.toEqual({ exitCode: 0, stdout: '', stderr: '' })
  })

  it('kills the tree and fails when stdout exceeds 1 MiB or stderr exceeds 64 KiB', async () => {
    const { spawner, exec } = runner()
    const out = exec.run(params()).catch((e: unknown) => e)
    await settle()
    spawner.children[0].stdout.write(Buffer.alloc(EXEC_STDOUT_MAX_BYTES + 1))
    expect(await out).toMatchObject({
      code: RPC_EXEC_FAILED,
      message: 'Command output exceeds 1 MiB.',
    })
    expect(spawner.children[0].killed).toBe(true)

    const err = exec.run(params()).catch((e: unknown) => e)
    await settle()
    spawner.children[1].stderr.write(Buffer.alloc(EXEC_STDERR_MAX_BYTES + 1))
    expect(await err).toMatchObject({
      code: RPC_EXEC_FAILED,
      message: 'Command error output exceeds 64 KiB.',
    })
  })

  it('kills the tree on timeout', async () => {
    const { spawner, exec } = runner()
    const call = exec.run(params({ timeoutMs: 1000 })).catch((e: unknown) => e)
    await settle()
    await vi.advanceTimersByTimeAsync(1000)
    expect(await call).toMatchObject({ code: RPC_TIMEOUT, data: { code: 'timeout' } })
    expect(spawner.children[0].killed).toBe(true)
  })

  it('settles after the exit grace period when the streams never close', async () => {
    const { spawner, exec } = runner()
    const call = exec.run(params())
    await settle()
    const child = spawner.children[0]
    child.stdout.write('partial')
    await settle()
    // The command exits but a grandchild keeps stdout open: no `close` event.
    child.exitCode = 0
    child.emit('exit', 0, null)
    await vi.advanceTimersByTimeAsync(PLUGIN_EXIT_GRACE_MS - 1)
    let done = false
    void call.then(() => {
      done = true
    })
    await settle()
    expect(done).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    await expect(call).resolves.toEqual({ exitCode: 0, stdout: 'partial', stderr: '' })
    expect(child.killed).toBe(true)
  })

  it('settles a timed-out call even when the killed process never closes', async () => {
    const spawner = fakeSpawner()
    const exec = new HostExecRunner({
      spawn: spawner.spawn,
      killTree: (c) => {
        ;(c as unknown as FakeChild).killed = true
      },
      platform: 'linux',
      listDistributions: async () => [],
    })
    const call = exec.run(params({ timeoutMs: 1000 })).catch((e: unknown) => e)
    await settle()
    await vi.advanceTimersByTimeAsync(1000 + PLUGIN_EXIT_GRACE_MS)
    expect(await call).toMatchObject({ code: RPC_TIMEOUT })
    expect(spawner.children[0].killed).toBe(true)
  })

  it('reports a missing command as exec_failed with reason not_found', async () => {
    const { spawner, exec } = runner()
    const call = exec.run(params()).catch((e: unknown) => e)
    await settle()
    spawner.children[0].emit(
      'error',
      Object.assign(new Error('spawn docker ENOENT'), { code: 'ENOENT' }),
    )
    expect(await call).toMatchObject({ data: { code: 'exec_failed', reason: 'not_found' } })
  })

  it('runs at most 4 calls at once; the rest wait in order', async () => {
    const { spawner, exec } = runner()
    const calls = Array.from({ length: 6 }, (_, i) => exec.run(params({ args: [String(i)] })))
    await settle()
    expect(spawner.children.map((c) => c.args[0])).toEqual(['0', '1', '2', '3'])
    spawner.children[1].exit(0)
    await settle()
    expect(spawner.children.map((c) => c.args[0])).toEqual(['0', '1', '2', '3', '4'])
    exec.dispose()
    await expect(calls[5]).rejects.toMatchObject({ code: RPC_EXEC_FAILED })
    expect(spawner.children.filter((c: FakeChild) => c.killed).map((c) => c.args[0])).toEqual([
      '0',
      '2',
      '3',
      '4',
    ])
  })
})
