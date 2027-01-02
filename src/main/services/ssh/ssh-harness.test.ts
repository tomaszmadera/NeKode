import { spawnSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseSshTarget, type SshTarget } from '@shared/ssh-target'
import { afterEach, describe, expect, it } from 'vitest'
import { AGENT_SCRIPT, quotePosix, SshClient, type SshRunResult } from './ssh-client'

// End-to-end assembly through the fake ssh harness (spec ssh-projects Required
// tests: "Fake SSH harness: an executable that joins its arguments and runs
// them through `sh -c` like `sshd`, used to assert the joined remote command
// line for hostile argv, a login script that prints to stdout"). The harness
// joins the words after `--` exactly as ssh does and runs that string through
// a real POSIX shell, so a quoting defect in any of the three layers fails
// here.

const HARNESS = fileURLToPath(new URL('../../test-support/fake-ssh.cjs', import.meta.url))

function findPosixShell(): string | null {
  for (const candidate of [
    process.env.FAKE_SSH_SH,
    'sh',
    'C:/Program Files/Git/bin/sh.exe',
    'C:/Program Files/Git/usr/bin/sh.exe',
    '/bin/sh',
    'bash',
  ]) {
    if (!candidate) continue
    try {
      const result = spawnSync(candidate, ['-c', 'true'])
      if (result.error === undefined || result.error === null) {
        if (result.status === 0) return candidate
      }
    } catch {}
  }
  return null
}

const resolvedShell = findPosixShell()
const shellAvailable = resolvedShell !== null

const tempDirs: string[] = []

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true })
  }
})

function captureFile(): string {
  const dir = mkdtempSync(join(tmpdir(), 'nekode-ssh-capture-'))
  tempDirs.push(dir)
  return join(dir, 'command-line.txt')
}

function runHarness(args: string[], env: Record<string, string> = {}): SshRunResult {
  const result = spawnSync(process.execPath, [HARNESS, ...args], {
    encoding: 'utf8',
    env: { ...process.env, ...env },
  })
  return {
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
    exitCode: result.status ?? 1,
  }
}

function target(value: string): SshTarget {
  const parsed = parseSshTarget(value)
  if (parsed === null) throw new Error(`bad fixture: ${value}`)
  return parsed
}

/** A client whose runner is the harness, so the executable name is irrelevant. */
function harnessClient(): SshClient {
  return new SshClient({
    platform: 'linux',
    marker: () => 'nekode-harness',
    run: async (_file, args) => runHarness(args),
  })
}

describe('fake ssh harness', { timeout: 15_000 }, () => {
  it('records the joined remote command line of a hostile agent launch', () => {
    const capture = captureFile()
    const ssh = new SshClient({ platform: 'linux' })
    const launch = target('ssh://tomek@minipc:2222/srv/My $ Project')
    const command = {
      file: 'codex',
      args: ['--flag', 'a b', "it's", '$(rm -rf /)', '`id`', 'ünïcode', ''],
    }
    const spawn = ssh.terminalCommand(launch, command)
    const result = runHarness(spawn.args, { FAKE_SSH_CAPTURE: capture, FAKE_SSH_EXIT: '0' })

    expect(result.exitCode).toBe(0)
    expect(readFileSync(capture, 'utf8').trimEnd()).toBe(ssh.terminalCommandLine(launch, command))
    const line = readFileSync(capture, 'utf8')
    // Nothing is interpolated into the script text: the argv lives only after
    // the positional boundary and every word is single-quoted.
    expect(line.startsWith(`sh -c ${quotePosix(AGENT_SCRIPT)} nekode `)).toBe(true)
    expect(line).toContain("'codex' '--flag' 'a b' 'it'\\''s' '$(rm -rf /)' '`id`' 'ünïcode' ''")
  })

  it.skipIf(!shellAvailable)(
    'round-trips hostile argv through a real sh and keeps the remote error visible',
    () => {
      const base = mkdtempSync(join(tmpdir(), 'nekode-ssh-run-'))
      tempDirs.push(base)
      const projectDir = join(base, 'My $ Project')
      mkdirSync(projectDir)
      // A POSIX form of the temp directory: MSYS maps the Windows temp dir to
      // /tmp, so the same fixture path works on both host platforms.
      const posixPath = `/tmp/${base.slice(tmpdir().length + 1).replace(/\\/g, '/')}/My $ Project`
      const ssh = new SshClient({ platform: 'linux' })
      const launch = target(`ssh://host${posixPath}`)
      const command = {
        file: 'printf',
        args: ['%s\\n', 'a b', "it's", '$(rm -rf /)', '`id`', 'ünïcode'],
      }
      const spawn = ssh.terminalCommand(launch, command)
      const result = runHarness(spawn.args)
      expect(result.exitCode).toBe(0)
      expect(result.stdout.split('\n').slice(0, -1)).toEqual([
        'a b',
        "it's",
        '$(rm -rf /)',
        '`id`',
        'ünïcode',
      ])
    },
  )

  it.skipIf(!shellAvailable)('reports the dedicated cd-failure exit status', () => {
    const ssh = new SshClient({ platform: 'linux' })
    const result = runHarness(
      ssh.terminalCommand(target('ssh://host/srv/missing'), {
        file: 'printf',
        args: ['%s\\n', 'never'],
      }).args,
    )
    // 111 is the failed-cd state the pane maps to the not_found message.
    expect(result.exitCode).toBe(111)
    expect(result.stdout).toBe('')
    expect(result.stderr).toMatch(/No such file or directory|can't cd/i)
  })

  it.skipIf(!shellAvailable)(
    'resolves an agent installed in a login-shell PATH and preserves hostile argv',
    () => {
      const base = mkdtempSync(join(tmpdir(), 'nekode-ssh-login-agent-'))
      tempDirs.push(base)
      const projectDir = join(base, 'proj')
      const homeDir = join(base, 'home')
      const binDir = join(homeDir, 'custom-bin')
      mkdirSync(projectDir)
      mkdirSync(binDir, { recursive: true })
      const agentPath = join(binDir, 'nekode-test-agent')
      writeFileSync(agentPath, '#!/bin/sh\nprintf \'%s\\n\' "$@"\n', 'utf8')
      chmodSync(agentPath, 0o755)
      const posixBase = `/tmp/${base.slice(tmpdir().length + 1).replace(/\\/g, '/')}`
      const posixHome = `${posixBase}/home`
      const profileLine = `export PATH="$HOME/custom-bin:$PATH"\n`
      writeFileSync(join(homeDir, '.profile'), profileLine, 'utf8')
      writeFileSync(join(homeDir, '.bash_profile'), profileLine, 'utf8')

      const ssh = new SshClient({ platform: 'linux' })
      const launch = target(`ssh://host${posixBase}/proj`)
      const command = {
        file: 'nekode-test-agent',
        args: ['a b', "it's", '$(rm -rf /)', '`id`', 'ünïcode'],
      }
      const spawn = ssh.terminalCommand(launch, command)
      const result = runHarness(spawn.args, {
        HOME: posixHome,
        SHELL: '/bin/bash',
        CHERE_INVOKING: '1',
      })
      expect(result.exitCode).toBe(0)
      expect(result.stdout.split('\n').slice(0, -1)).toEqual([
        'a b',
        "it's",
        '$(rm -rf /)',
        '`id`',
        'ünïcode',
      ])
    },
  )
})

describe('script run through the fake ssh harness', { timeout: 15_000 }, () => {
  it.skipIf(!shellAvailable)(
    'ignores login chatter and returns the marked payload from a real shell',
    async () => {
      const ssh = harnessClient()
      const result = await ssh.runScript(target('ssh://host/srv/app'), 'printf "%s\\n" "$1"', [
        'a b',
      ])
      expect(result.exitCode).toBe(0)
      expect(result.fields).toEqual(['a b\n'])
    },
  )

  it.skipIf(!shellAvailable)(
    'keeps the marker filter when the login script prints to stdout',
    async () => {
      const capture = captureFile()
      const ssh = new SshClient({
        platform: 'linux',
        marker: () => 'nekode-chatter',
        run: async (_file, args) =>
          runHarness(args, { FAKE_SSH_CHATTER: '1', FAKE_SSH_CAPTURE: capture }),
      })
      const result = await ssh.runScript(target('ssh://host/srv/app'), 'printf "%s" "$1"', [
        '/srv/real',
      ])
      expect(result.fields).toEqual(['/srv/real'])
      const line = readFileSync(capture, 'utf8')
      expect(line).toContain("'nekode-chatter'")
      expect(line).toContain('printf')
    },
  )
})
