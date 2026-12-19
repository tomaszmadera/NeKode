import { type ChildProcess, spawn as nodeSpawn, type spawn } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import type { AgentProfile } from '@shared/ipc-contract'
import { AI_HEADLESS_ERROR } from '@shared/ipc-contract'
import { AppError } from '@shared/ipc-error'
import { parseSshTarget } from '@shared/ssh-target'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SshClient } from '../ssh/ssh-client'
import {
  HEADLESS_TIMEOUT_MS,
  HeadlessRunner,
  type HeadlessRunnerDeps,
  npmShimScript,
  REMOTE_HEADLESS_SUPERVISOR,
  supervisedCommand,
  windowsCommandLineLength,
} from './headless-runner'

// Spec ai-profiles rules 6-11 and "Failure and edge behavior". Local runs
// start a real Node fixture; Windows, WSL and SSH argv are checked through a
// recording spawn because those transports cannot run on this host.

const CHANNEL = 'agentProfiles:testHeadless'
const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function scratch(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'nekode-headless-')))
  roots.push(root)
  return root
}

const FIXTURE = String.raw`
const { spawn } = require('node:child_process')
const { writeFileSync } = require('node:fs')
const [mode, extra, prompt] = process.argv.slice(2)
if (mode === 'echo') {
  let input = ''
  process.stdin.setEncoding('utf8')
  process.stdin.on('data', (chunk) => { input += chunk })
  process.stdin.on('end', () => {
    process.stdout.write(JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd(), input }))
  })
} else if (mode === 'utf8') {
  process.stdout.write('progress line\nza\u017C\u00F3\u0142\u0107 \u{1F600}\r\n')
} else if (mode === 'empty') {
  process.exit(0)
} else if (mode === 'fail') {
  process.stdout.write('partial answer')
  process.stderr.write('x'.repeat(5000) + 'last words of the CLI')
  process.exit(3)
} else if (mode === 'flood') {
  process.stdout.write('y'.repeat(4096))
  setInterval(() => {}, 1000)
} else if (mode === 'hang') {
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
  writeFileSync(extra, String(child.pid))
  process.stdout.write('partial answer')
  setInterval(() => {}, 1000)
}
`

function fixture(): string {
  const path = join(scratch(), 'fixture.cjs')
  writeFileSync(path, FIXTURE)
  return path
}

function profile(args: string[], executable = process.execPath): AgentProfile {
  return { id: 'p', name: 'Fixture', executable, args: ['{prompt}'], headlessArgs: args }
}

function runner(deps: Partial<HeadlessRunnerDeps> = {}): HeadlessRunner {
  return new HeadlessRunner({ localCwd: scratch(), ...deps })
}

async function failure(promise: Promise<unknown>): Promise<AppError> {
  try {
    await promise
  } catch (error) {
    expect(error).toBeInstanceOf(AppError)
    return error as AppError
  }
  throw new Error('Expected the run to fail.')
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

async function waitForExit(pid: number): Promise<boolean> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (!alive(pid)) return true
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  return false
}

const posix = process.platform === 'win32' ? describe.skip : describe

posix('local headless run (real process)', () => {
  it('passes the prompt as one argv element with closed stdin in the working directory', async () => {
    const cwd = scratch()
    const prompt = `say "hi" $(whoami) | rm -rf / ; 'quoted'\nsecond line`
    const text = await runner().run({
      profile: profile([fixture(), 'echo', '', '{prompt}']),
      prompt,
      cwd,
      channel: CHANNEL,
    })
    expect(JSON.parse(text)).toEqual({ argv: ['echo', '', prompt], cwd, input: '' })
  })

  it('returns stdout unchanged as UTF-8, including progress lines, and an empty answer as an empty string', async () => {
    const path = fixture()
    await expect(
      runner().run({
        profile: profile([path, 'utf8', '', '{prompt}']),
        prompt: 'p',
        cwd: scratch(),
        channel: CHANNEL,
      }),
    ).resolves.toBe('progress line\nza\u017C\u00F3\u0142\u0107 \u{1F600}\r\n')
    await expect(
      runner().run({
        profile: profile([path, 'empty', '', '{prompt}']),
        prompt: 'p',
        cwd: scratch(),
        channel: CHANNEL,
      }),
    ).resolves.toBe('')
  })

  it('reports a non-zero exit with its code and a bounded stderr tail, never the partial stdout', async () => {
    const error = await failure(
      runner().run({
        profile: profile([fixture(), 'fail', '', '{prompt}']),
        prompt: 'secret prompt',
        cwd: scratch(),
        channel: CHANNEL,
      }),
    )
    expect(error.detail).toBe(AI_HEADLESS_ERROR.exit)
    expect(error.data?.exitCode).toBe('3')
    expect(error.data?.stderrTail?.endsWith('last words of the CLI')).toBe(true)
    expect(error.data?.stderrTail?.length).toBeLessThanOrEqual(2048)
    expect(JSON.stringify(error.toPayload())).not.toMatch(/partial answer|secret prompt/)
  })

  it('reports a missing executable and a missing working directory as typed errors', async () => {
    const missing = await failure(
      runner().run({
        profile: profile(['{prompt}'], join(scratch(), 'no-such-cli')),
        prompt: 'p',
        cwd: scratch(),
        channel: CHANNEL,
      }),
    )
    expect(missing.code).toBe('not_found')
    expect(missing.detail).toBe(AI_HEADLESS_ERROR.executableNotFound)
    const noDirectory = await failure(
      runner().run({
        profile: profile([fixture(), 'echo', '', '{prompt}']),
        prompt: 'p',
        cwd: join(scratch(), 'gone'),
        channel: CHANNEL,
      }),
    )
    expect(noDirectory.code).toBe('not_found')
  })

  it.each(['timeout', 'cancel'] as const)(
    'kills the process tree on %s and returns no partial output',
    async (cause) => {
      const pidFile = join(scratch(), 'grandchild.pid')
      const controller = new AbortController()
      const run = runner({ timeoutMs: cause === 'timeout' ? 500 : HEADLESS_TIMEOUT_MS }).run({
        profile: profile([fixture(), 'hang', pidFile, '{prompt}']),
        prompt: 'p',
        cwd: scratch(),
        channel: CHANNEL,
        signal: controller.signal,
      })
      let grandchild = 0
      for (let attempt = 0; attempt < 100 && grandchild === 0; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 20))
        try {
          grandchild = Number(readFileSync(pidFile, 'utf8'))
        } catch {
          // The fixture has not written its child's pid yet.
        }
      }
      expect(alive(grandchild)).toBe(true)
      if (cause === 'cancel') controller.abort()
      const error = await failure(run)
      expect(error.detail).toBe(
        cause === 'timeout' ? AI_HEADLESS_ERROR.timeout : AI_HEADLESS_ERROR.cancelled,
      )
      expect(error.code).toBe(cause === 'timeout' ? 'timeout' : 'conflict')
      expect(await waitForExit(grandchild)).toBe(true)
    },
  )

  it('fails on output overflow and kills the run', async () => {
    const error = await failure(
      runner({ maxStdoutBytes: 1000 }).run({
        profile: profile([fixture(), 'flood', '', '{prompt}']),
        prompt: 'p',
        cwd: scratch(),
        channel: CHANNEL,
      }),
    )
    expect(error.detail).toBe(AI_HEADLESS_ERROR.outputOverflow)
  })

  it('refuses before spawning when already cancelled or without headless mode', async () => {
    const spawner = vi.fn() as unknown as typeof spawn
    const controller = new AbortController()
    controller.abort()
    const cancelled = await failure(
      runner({ spawn: spawner }).run({
        profile: profile(['{prompt}']),
        prompt: 'p',
        cwd: scratch(),
        channel: CHANNEL,
        signal: controller.signal,
      }),
    )
    expect(cancelled.detail).toBe(AI_HEADLESS_ERROR.cancelled)
    const { headlessArgs: _omit, ...chatOnly } = profile(['{prompt}'])
    const notConfigured = await failure(
      runner({ spawn: spawner }).run({
        profile: chatOnly,
        prompt: 'p',
        cwd: scratch(),
        channel: CHANNEL,
      }),
    )
    expect(notConfigured.detail).toBe(AI_HEADLESS_ERROR.notConfigured)
    expect(spawner).not.toHaveBeenCalled()
  })
})

/** A spawn that records its call and exits 0 with the given stdout. */
function recordingSpawn(
  stdout = 'OK',
  exitCode: number | null = 0,
  stderr = '',
  closeSignal: NodeJS.Signals | null = null,
) {
  const calls: Array<{ file: string; args: string[]; options: Record<string, unknown> }> = []
  const spawner = vi.fn((file: string, args: string[], options: Record<string, unknown>) => {
    calls.push({ file, args, options })
    const child = Object.assign(new EventEmitter(), {
      pid: 4242,
      exitCode: null,
      signalCode: null,
      stdout: new PassThrough(),
      stderr: new PassThrough(),
    }) as unknown as ChildProcess
    queueMicrotask(() => {
      child.stdout?.emit('data', Buffer.from(stdout))
      child.stderr?.emit('data', Buffer.from(stderr))
      child.emit('close', exitCode, closeSignal)
    })
    return child
  }) as unknown as typeof spawn
  return { spawner, calls }
}

const NPM_SHIM = [
  '@ECHO off',
  'GOTO start',
  ':find_dp0',
  'SET dp0=%~dp0',
  'EXIT /b',
  ':start',
  'SETLOCAL',
  'CALL :find_dp0',
  '',
  'IF EXIST "%dp0%\\node.exe" (',
  '  SET "_prog=%dp0%\\node.exe"',
  ') ELSE (',
  '  SET "_prog=node"',
  '  SET PATHEXT=%PATHEXT:;.JS;=;%',
  ')',
  '',
  'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js" %*',
  '',
].join('\r\n')

describe('Windows local resolution (spec ai-profiles rule 7)', () => {
  const env = { PATH: 'C:\\npm;C:\\Program Files\\nodejs' }
  function windows(files: Record<string, string>, stdout = 'OK') {
    const recorded = recordingSpawn(stdout)
    const instance = runner({
      platform: 'win32',
      env,
      exists: (path) => path in files || path === 'C:\\work',
      readText: (path) => {
        if (!(path in files)) throw new Error('ENOENT')
        return files[path]
      },
      spawn: recorded.spawner,
      killTree: vi.fn(),
    })
    return { instance, calls: recorded.calls }
  }
  const request = (executable: string) => ({
    profile: profile(['exec', '{prompt}'], executable),
    prompt: 'say "hi" & del *',
    cwd: 'C:\\work',
    channel: CHANNEL,
  })

  it('prefers a native executable over a shim in the same directory and never uses a shell', async () => {
    const { instance, calls } = windows({
      'C:\\npm\\codex.exe': '',
      'C:\\npm\\codex.cmd': NPM_SHIM,
    })
    await expect(instance.run(request('codex'))).resolves.toBe('OK')
    expect(calls[0].file).toBe('C:\\npm\\codex.exe')
    expect(calls[0].args).toEqual(['exec', 'say "hi" & del *'])
    expect(calls[0].options).toMatchObject({
      shell: false,
      cwd: 'C:\\work',
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: false,
    })
  })

  it('unwraps an npm .cmd shim into node.exe plus its script, preferring node.exe next to the shim', async () => {
    const script = 'C:\\npm\\node_modules\\@openai\\codex\\bin\\codex.js'
    const pathNode = windows({
      'C:\\npm\\codex.cmd': NPM_SHIM,
      [script]: '',
      'C:\\Program Files\\nodejs\\node.exe': '',
    })
    await pathNode.instance.run(request('codex'))
    expect(pathNode.calls[0].file).toBe('C:\\Program Files\\nodejs\\node.exe')
    expect(pathNode.calls[0].args).toEqual([script, 'exec', 'say "hi" & del *'])
    const localNode = windows({
      'C:\\npm\\codex.cmd': NPM_SHIM,
      [script]: '',
      'C:\\npm\\node.exe': '',
      'C:\\Program Files\\nodejs\\node.exe': '',
    })
    await localNode.instance.run(request('C:\\npm\\codex.cmd'))
    expect(localNode.calls[0].file).toBe('C:\\npm\\node.exe')
  })

  it.each([
    [
      'a hand-written .cmd',
      { 'C:\\npm\\codex.cmd': '@echo off\r\ncodex-real.exe %*\r\n' },
      'codex',
    ],
    ['a .bat file', { 'C:\\tools\\agent.bat': '@echo off\r\n' }, 'C:\\tools\\agent.bat'],
  ])('refuses %s with a typed error and spawns nothing', async (_label, files, executable) => {
    const { instance, calls } = windows(files)
    const error = await failure(instance.run(request(executable)))
    expect(error.code).toBe('unsupported')
    expect(error.detail).toBe(AI_HEADLESS_ERROR.batchUnsupported)
    expect(calls).toEqual([])
  })

  it('looks up a bare .cmd or .bat name along PATH like an interactive launch', async () => {
    const script = 'C:\\Program Files\\nodejs\\node_modules\\opencode\\bin\\opencode.js'
    const shim = NPM_SHIM.replace(
      'node_modules\\@openai\\codex\\bin\\codex.js',
      'node_modules\\opencode\\bin\\opencode.js',
    )
    const found = windows({
      'C:\\Program Files\\nodejs\\opencode.cmd': shim,
      [script]: '',
      'C:\\Program Files\\nodejs\\node.exe': '',
    })
    await expect(found.instance.run(request('opencode.cmd'))).resolves.toBe('OK')
    expect(found.calls[0].file).toBe('C:\\Program Files\\nodejs\\node.exe')
    expect(found.calls[0].args).toEqual([script, 'exec', 'say "hi" & del *'])
    const batch = windows({ 'C:\\npm\\agent.bat': '@echo off\r\n' })
    const refused = await failure(batch.instance.run(request('agent.bat')))
    expect(refused.detail).toBe(AI_HEADLESS_ERROR.batchUnsupported)
    const missing = windows({})
    expect((await failure(missing.instance.run(request('opencode.cmd')))).detail).toBe(
      AI_HEADLESS_ERROR.executableNotFound,
    )
    expect([...batch.calls, ...missing.calls]).toEqual([])
  })

  it('reports a shim whose script or node.exe is missing as not found', async () => {
    const noScript = windows({ 'C:\\npm\\codex.cmd': NPM_SHIM })
    expect((await failure(noScript.instance.run(request('codex')))).detail).toBe(
      AI_HEADLESS_ERROR.executableNotFound,
    )
    const noNode = windows({
      'C:\\npm\\codex.cmd': NPM_SHIM,
      'C:\\npm\\node_modules\\@openai\\codex\\bin\\codex.js': '',
    })
    expect((await failure(noNode.instance.run(request('codex')))).detail).toBe(
      AI_HEADLESS_ERROR.executableNotFound,
    )
    expect([...noScript.calls, ...noNode.calls]).toEqual([])
  })

  it('fails a prompt beyond the Windows command-line limit without truncating or spawning', async () => {
    const { instance, calls } = windows({ 'C:\\npm\\codex.exe': '' })
    const error = await failure(instance.run({ ...request('codex'), prompt: 'x'.repeat(40_000) }))
    expect(error.detail).toBe(AI_HEADLESS_ERROR.promptTooLong)
    expect(calls).toEqual([])
  })

  it('recognizes only npm-generated shims', () => {
    expect(npmShimScript(NPM_SHIM)).toBe('node_modules\\@openai\\codex\\bin\\codex.js')
    expect(npmShimScript('@echo off\r\n"%_prog%" "%dp0%\\cli.js" %*')).toBeNull()
  })

  it('measures the command line as libuv quotes it', () => {
    expect(windowsCommandLineLength('a.exe', ['', 'b c', 'd"e', 'f\\'])).toBe(
      'a.exe "" "b c" "d\\"e" f\\'.length,
    )
  })
})

describe('WSL and SSH environments (spec ai-profiles rule 8)', () => {
  it('runs a WSL project through wsl.exe --exec after the Linux-executable check', async () => {
    const { spawner, calls } = recordingSpawn('MARK\0OK')
    const validateWsl = vi.fn(async () => undefined)
    const cwd = '\\\\wsl.localhost\\Ubuntu\\home\\me\\app'
    await runner({
      platform: 'win32',
      spawn: spawner,
      validateWsl,
      killTree: vi.fn(),
      marker: () => 'MARK',
    }).run({
      profile: profile(['-p', '{prompt}'], 'claude'),
      prompt: 'one "argument"',
      cwd,
      channel: CHANNEL,
    })
    expect(validateWsl).toHaveBeenCalledWith(cwd, {
      file: 'claude',
      args: ['-p', 'one "argument"'],
    })
    expect(calls[0].file).toBe('wsl.exe')
    expect(calls[0].args).toEqual([
      '--distribution',
      'Ubuntu',
      '--cd',
      '/home/me/app',
      '--exec',
      'bash',
      '-lc',
      'exec "$@"',
      'bash',
      'setsid',
      '--fork',
      '--wait',
      'sh',
      '-c',
      REMOTE_HEADLESS_SUPERVISOR,
      'nekode-headless',
      'MARK',
      'claude',
      '-p',
      'one "argument"',
    ])
    expect(calls[0].options.stdio).toEqual(['pipe', 'pipe', 'pipe'])
  })

  it('runs a Local project whose shell is WSL inside that distribution like Kanban Start', async () => {
    const { spawner, calls } = recordingSpawn('MARK\0OK')
    const validateWsl = vi.fn(async () => undefined)
    const location = { distribution: 'Debian', linuxPath: '/mnt/c/work/app' }
    const wslShellLocation = vi.fn(async () => location)
    await runner({
      platform: 'win32',
      spawn: spawner,
      validateWsl,
      wslShellLocation,
      killTree: vi.fn(),
      marker: () => 'MARK',
      exists: () => false,
    }).run({
      profile: profile(['-p', '{prompt}'], 'claude'),
      prompt: 'p',
      cwd: 'C:\\work\\app',
      channel: CHANNEL,
      shellChoice: 'wsl:Debian',
    })
    expect(wslShellLocation).toHaveBeenCalledWith('C:\\work\\app', 'wsl:Debian')
    expect(validateWsl).toHaveBeenCalledWith(location, { file: 'claude', args: ['-p', 'p'] })
    expect(calls[0].file).toBe('wsl.exe')
    expect(calls[0].args.slice(0, 5)).toEqual([
      '--distribution',
      'Debian',
      '--cd',
      '/mnt/c/work/app',
      '--exec',
    ])
    expect(calls[0].args.slice(5, 9)).toEqual(['bash', '-lc', 'exec "$@"', 'bash'])
    expect(calls[0].args.slice(9)).toEqual([
      'setsid',
      '--fork',
      '--wait',
      'sh',
      '-c',
      REMOTE_HEADLESS_SUPERVISOR,
      'nekode-headless',
      'MARK',
      'claude',
      '-p',
      'p',
    ])
  })

  it('rejects a WSL project whose executable is a Windows binary before any run', async () => {
    const { spawner, calls } = recordingSpawn()
    const error = await failure(
      runner({ platform: 'win32', spawn: spawner, killTree: vi.fn() }).run({
        profile: profile(['{prompt}'], 'C:\\tools\\claude.exe'),
        prompt: 'p',
        cwd: '\\\\wsl.localhost\\Ubuntu\\home\\me\\app',
        channel: CHANNEL,
      }),
    )
    expect(error.code).toBe('validation')
    expect(calls).toEqual([])
  })

  it('runs an SSH project through the SSH command path with a supervised positional argv', async () => {
    const { spawner, calls } = recordingSpawn('motd line\nMARK\0the answer\n')
    const localCwd = scratch()
    const ssh = new SshClient({ platform: 'linux' })
    const target = parseSshTarget('ssh://me@host:2222/srv/app')
    if (target === null) throw new Error('Invalid fixture target.')
    const text = await new HeadlessRunner({
      localCwd,
      ssh,
      spawn: spawner,
      platform: 'linux',
      marker: () => 'MARK',
    }).run({
      profile: profile(['-p', '{prompt}'], 'claude'),
      prompt: "it's $(here)",
      cwd: 'ssh://me@host:2222/srv/app',
      channel: CHANNEL,
    })
    expect(text).toBe('the answer\n')
    expect(calls[0].file).toBe('ssh')
    expect(calls[0].options.cwd).toBe(localCwd)
    expect(calls[0].options.stdio).toEqual(['pipe', 'pipe', 'pipe'])
    expect(calls[0].args).toEqual(
      ssh.commandArgs(
        target,
        supervisedCommand({ file: 'claude', args: ['-p', "it's $(here)"] }, 'MARK'),
      ),
    )
    expect(calls[0].args).toContain('BatchMode=yes')
    expect(calls[0].args.at(-1)).toBe(`'it'\\''s $(here)'`)
  })

  it('maps SSH connection failures and a missing remote directory to the existing typed errors', async () => {
    const ssh = new SshClient({ platform: 'linux' })
    const request = {
      profile: profile(['{prompt}'], 'claude'),
      prompt: 'p',
      cwd: 'ssh://me@host/srv/app',
      channel: CHANNEL,
    }
    const dropped = recordingSpawn('partial', 255, 'Connection closed by 10.0.0.2 port 22')
    const network = await failure(
      new HeadlessRunner({ localCwd: scratch(), ssh, spawn: dropped.spawner }).run(request),
    )
    expect(network.code).toBe('network')
    const gone = recordingSpawn('', 111)
    const directory = await failure(
      new HeadlessRunner({ localCwd: scratch(), ssh, spawn: gone.spawner }).run(request),
    )
    expect(directory.code).toBe('not_found')
  })
})

describe('remote supervisor of WSL and SSH runs (spec ai-profiles rules 8-10)', () => {
  it('returns only the CLI stdout after the per-run marker and refuses output without it', async () => {
    const ssh = new SshClient({ platform: 'linux' })
    const request = {
      profile: profile(['{prompt}'], 'claude'),
      prompt: 'p',
      cwd: 'ssh://me@host/srv/app',
      channel: CHANNEL,
    }
    const framed = recordingSpawn('Welcome!\nMARK-not-ours\nMARK\0line 1\nMARK\0 stays\n')
    await expect(
      new HeadlessRunner({
        localCwd: scratch(),
        ssh,
        spawn: framed.spawner,
        marker: () => 'MARK',
      }).run(request),
    ).resolves.toBe('line 1\nMARK\0 stays\n')
    const unframed = recordingSpawn('Welcome!\nanswer')
    const error = await failure(
      new HeadlessRunner({
        localCwd: scratch(),
        ssh,
        spawn: unframed.spawner,
        marker: () => 'MARK',
      }).run(request),
    )
    expect(error.detail).toBe(AI_HEADLESS_ERROR.spawnFailed)
    expect(JSON.stringify(error.toPayload())).not.toContain('answer')
    const missing = recordingSpawn('', 127)
    expect(
      (
        await failure(
          new HeadlessRunner({
            localCwd: scratch(),
            ssh,
            spawn: missing.spawner,
            marker: () => 'MARK',
          }).run(request),
        )
      ).detail,
    ).toBe(AI_HEADLESS_ERROR.executableNotFound)
  })

  it('reports exit 127 and 111 of a CLI that already started as its own non-zero exit', async () => {
    const ssh = new SshClient({ platform: 'linux' })
    const request = {
      profile: profile(['{prompt}'], 'claude'),
      prompt: 'p',
      cwd: 'ssh://me@host/srv/app',
      channel: CHANNEL,
    }
    for (const code of [127, 111]) {
      const started = recordingSpawn('MARK\0partial', code, 'the CLI failed')
      const error = await failure(
        new HeadlessRunner({
          localCwd: scratch(),
          ssh,
          spawn: started.spawner,
          marker: () => 'MARK',
        }).run(request),
      )
      expect(error.detail).toBe(AI_HEADLESS_ERROR.exit)
      expect(error.data).toEqual({ exitCode: String(code), stderrTail: 'the CLI failed' })
    }
    // A CLI stopped by a signal has no exit code; the message names the signal.
    const killed = recordingSpawn('MARK\0partial', null, 'the CLI failed', 'SIGKILL')
    const error = await failure(
      new HeadlessRunner({
        localCwd: scratch(),
        ssh,
        spawn: killed.spawner,
        marker: () => 'MARK',
      }).run(request),
    )
    expect(error.detail).toBe(AI_HEADLESS_ERROR.exit)
    expect(error.message).toContain('SIGKILL')
    expect(error.data).toEqual({ stderrTail: 'the CLI failed' })
  })

  it('names a WSL setsid without --fork (BusyBox) instead of a generic exit', async () => {
    const busybox = recordingSpawn(
      '',
      1,
      "setsid: unrecognized option '--fork'\nBusyBox v1.37.0 multi-call binary.\n\nUsage: setsid [-c] PROG ARGS\n",
    )
    const error = await failure(
      runner({
        platform: 'win32',
        spawn: busybox.spawner,
        validateWsl: async () => undefined,
        killTree: vi.fn(),
        marker: () => 'MARK',
      }).run({
        profile: profile(['{prompt}'], 'claude'),
        prompt: 'p',
        cwd: '\\\\wsl.localhost\\Alpine\\home\\me',
        channel: CHANNEL,
      }),
    )
    expect(error.code).toBe('unsupported')
    expect(error.detail).toBe(AI_HEADLESS_ERROR.spawnFailed)
    expect(error.message).toContain('util-linux')
  })

  // The WSL form runs for real on this host: wsl.exe is replaced by a login
  // shell that prints chatter on stdout and then runs the same argv, so the
  // supervisor, setsid and the control pipe are the shipped ones.
  const hasSetsid = (() => {
    try {
      return existsSync('/usr/bin/setsid') || existsSync('/bin/setsid')
    } catch {
      return false
    }
  })()
  const real = process.platform === 'win32' || !hasSetsid ? it.skip : it
  function fakeWsl(): { spawner: typeof spawn; killTree: ReturnType<typeof vi.fn> } {
    const spawner = ((file: string, args: string[], options: Record<string, unknown>) => {
      expect(file).toBe('wsl.exe')
      const at = args.indexOf('exec "$@"')
      expect(args.slice(at - 3, at + 2)).toEqual(['--exec', 'bash', '-lc', 'exec "$@"', 'bash'])
      return nodeSpawn(
        'sh',
        ['-c', 'echo "login chatter"; exec "$@"', 'login', ...args.slice(at + 2)],
        { ...options, cwd: scratch() },
      )
    }) as unknown as typeof spawn
    return { spawner, killTree: vi.fn() }
  }
  function wslRunner(deps: { spawner: typeof spawn; killTree: ReturnType<typeof vi.fn> }) {
    return runner({
      platform: 'win32',
      spawn: deps.spawner,
      killTree: deps.killTree as unknown as HeadlessRunnerDeps['killTree'],
      validateWsl: async () => undefined,
      env: process.env,
    })
  }
  const wslCwd = '\\\\wsl.localhost\\Ubuntu\\home\\me\\app'

  real('returns the CLI stdout unchanged without login-script output', async () => {
    const text = await wslRunner(fakeWsl()).run({
      profile: profile([fixture(), 'utf8', '', '{prompt}']),
      prompt: 'p',
      cwd: wslCwd,
      channel: CHANNEL,
    })
    expect(text).toBe('progress line\nza\u017C\u00F3\u0142\u0107 \u{1F600}\r\n')
  })

  real('reports a CLI missing from the remote PATH before the marker', async () => {
    const error = await failure(
      wslRunner(fakeWsl()).run({
        profile: profile(['{prompt}'], 'nekode-no-such-cli'),
        prompt: 'p',
        cwd: wslCwd,
        channel: CHANNEL,
      }),
    )
    expect(error.detail).toBe(AI_HEADLESS_ERROR.executableNotFound)
  })

  real('gives the CLI a closed stdin', async () => {
    const text = await wslRunner(fakeWsl()).run({
      profile: profile([fixture(), 'echo', '', '{prompt}']),
      prompt: 'p',
      cwd: wslCwd,
      channel: CHANNEL,
    })
    expect(JSON.parse(text)).toMatchObject({ argv: ['echo', '', 'p'], input: '' })
  })

  real('kills the remote process tree on cancel through the control pipe alone', async () => {
    const pidFile = join(scratch(), 'grandchild.pid')
    const controller = new AbortController()
    const deps = fakeWsl()
    const run = wslRunner(deps).run({
      profile: profile([fixture(), 'hang', pidFile, '{prompt}']),
      prompt: 'p',
      cwd: wslCwd,
      channel: CHANNEL,
      signal: controller.signal,
    })
    let grandchild = 0
    for (let attempt = 0; attempt < 100 && grandchild === 0; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 20))
      try {
        grandchild = Number(readFileSync(pidFile, 'utf8'))
      } catch {
        // The fixture has not written its child's pid yet.
      }
    }
    expect(alive(grandchild)).toBe(true)
    controller.abort()
    const error = await failure(run)
    expect(error.detail).toBe(AI_HEADLESS_ERROR.cancelled)
    expect(await waitForExit(grandchild)).toBe(true)
    // The supervisor stopped everything before the local relay kill was due.
    expect(deps.killTree).not.toHaveBeenCalled()
  })
})
