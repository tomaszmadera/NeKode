import { spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseSshTarget } from '@shared/ssh-target'
import { afterEach, describe, expect, it } from 'vitest'
import { SshClient } from './ssh-client'
import {
  BASH_INIT_LINES,
  FISH_INIT_COMMAND,
  LOGIN_SHELL_SCRIPT,
  WSL_DEFAULT_SHELL_SCRIPT,
  WSL_EXPLICIT_SHELL_SCRIPT,
  ZSH_INIT_FILES,
} from './ssh-shell-integration'

// Spec ssh-session-cwd Invariants 1-3 and AC2-AC3: the login-shell launch
// sources the user's own startup files in login order, reports the working
// directory with OSC 7 before every prompt, and leaves no file behind. Real
// shells run under `script` (a pseudo-terminal, as ssh -tt gives one) with a
// temporary HOME and TMPDIR; a shell that is not installed is skipped.

function which(file: string): string | null {
  const result = spawnSync('sh', ['-c', 'command -v "$1"', 'which', file], { encoding: 'utf8' })
  if (result.status !== 0) return null
  const path = result.stdout.trim()
  return path.length > 0 ? path : null
}

const scriptTool = process.platform === 'linux' ? which('script') : null
const bash = scriptTool === null ? null : which('bash')
const zsh = scriptTool === null ? null : which('zsh')
const fish = scriptTool === null ? null : which('fish')

const tempDirs: string[] = []

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true })
  }
})

interface Fixture {
  home: string
  temp: string
  project: string
}

function fixture(): Fixture {
  const base = mkdtempSync(join(tmpdir(), 'nekode-shell-integration-'))
  tempDirs.push(base)
  const home = join(base, 'home')
  const temp = join(base, 'tmp')
  const project = join(base, 'proj')
  for (const dir of [home, temp, join(project, 'sub dir%x')]) mkdirSync(dir, { recursive: true })
  return { home, temp, project }
}

/**
 * Runs the remote command line as sshd would: the login shell itself parses
 * the joined line (`$SHELL -c '<line>'`), in a pty, fed with `input`.
 */
function runLogin(shell: string, fx: Fixture, input: string): string {
  const ssh = new SshClient({ platform: 'linux' })
  const target = parseSshTarget(`ssh://host${fx.project}`)
  if (target === null) throw new Error('bad fixture path')
  const line = ssh.terminalCommandLine(target)
  const result = spawnSync(
    scriptTool as string,
    [
      '-qec',
      'SHELL="$NEKODE_TEST_SHELL" exec "$NEKODE_TEST_SHELL" -c "$NEKODE_TEST_LINE"',
      '/dev/null',
    ],
    {
      input,
      encoding: 'utf8',
      timeout: 10_000,
      env: {
        HOME: fx.home,
        TMPDIR: fx.temp,
        TERM: 'xterm',
        PATH: process.env.PATH ?? '/usr/bin:/bin',
        SHELL: '/bin/sh',
        NEKODE_TEST_SHELL: shell,
        NEKODE_TEST_LINE: line,
      },
    },
  )
  return result.stdout ?? ''
}

const OSC7 = '\u001b]7;file://'
const BEL = '\u0007'

/** Paths of the OSC 7 reports in `output`, host removed. */
function osc7Paths(output: string): string[] {
  return output
    .split(OSC7)
    .slice(1)
    .map((chunk) => chunk.slice(0, chunk.indexOf(BEL)))
    .map((uri) => uri.slice(uri.indexOf('/')))
}

function logLines(fx: Fixture): string[] {
  const log = join(fx.home, 'log')
  return existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : []
}

const INPUT = 'cd "sub dir%x"\nexit\n'

describe('login shell script', () => {
  it('is one line and keeps the cd-failure exit first', () => {
    expect(LOGIN_SHELL_SCRIPT).not.toMatch(/[\r\n]/u)
    expect(LOGIN_SHELL_SCRIPT.startsWith('cd "$1" || exit 111;')).toBe(true)
    expect(LOGIN_SHELL_SCRIPT.endsWith('esac; exec "$SHELL" -l')).toBe(true)
  })

  it('never puts a single quote into an init line', () => {
    for (const line of [...BASH_INIT_LINES, ...Object.values(ZSH_INIT_FILES).flat()]) {
      expect(line).not.toContain("'")
    }
    expect(FISH_INIT_COMMAND).not.toContain("'")
  })

  it('passes the POSIX syntax check', () => {
    for (const script of [
      LOGIN_SHELL_SCRIPT,
      WSL_DEFAULT_SHELL_SCRIPT,
      WSL_EXPLICIT_SHELL_SCRIPT,
    ]) {
      expect(script).not.toMatch(/[\r\n]/u)
      const result = spawnSync('sh', ['-n', '-c', script])
      expect(result.status).toBe(0)
    }
  })
})

describe('login shell integration with real shells', { timeout: 20_000 }, () => {
  it.skipIf(bash === null)('bash: login profiles, OSC 7 per prompt, no file left', () => {
    const fx = fixture()
    const bashProfile = 'echo bash_profile >> "$HOME/log"\n'
    const profile = 'echo profile >> "$HOME/log"\n'
    writeFileSync(join(fx.home, '.bash_profile'), bashProfile)
    writeFileSync(join(fx.home, '.profile'), profile)
    const output = runLogin(bash as string, fx, INPUT)

    expect(logLines(fx)).toEqual(['bash_profile'])
    expect(readFileSync(join(fx.home, '.bash_profile'), 'utf8')).toBe(bashProfile)
    expect(readFileSync(join(fx.home, '.profile'), 'utf8')).toBe(profile)
    const paths = osc7Paths(output)
    expect(paths[0]).toBe(fx.project)
    expect(paths).toContain(`${fx.project}/sub dir%25x`)
    expect(readdirSync(fx.temp)).toEqual([])
    // Only the shell's own history may appear; NeKode writes nothing in HOME.
    expect(
      readdirSync(fx.home)
        .filter((name) => name !== '.bash_history')
        .sort(),
    ).toEqual(['.bash_profile', '.profile', 'log'])
  })

  it.skipIf(bash === null)('bash: the user PROMPT_COMMAND still sees the last status', () => {
    const fx = fixture()
    writeFileSync(join(fx.home, '.profile'), 'PROMPT_COMMAND=\'echo "USER_SAW=$?"\'\n')
    const output = runLogin(bash as string, fx, 'false\nexit\n')
    expect(output).toContain('USER_SAW=1')
  })

  it.skipIf(bash === null)('bash: keeps a PROMPT_COMMAND the profile set', () => {
    const fx = fixture()
    writeFileSync(join(fx.home, '.profile'), 'PROMPT_COMMAND="echo USER_HOOK"\n')
    const output = runLogin(bash as string, fx, INPUT)
    expect(output).toContain('USER_HOOK')
    expect(osc7Paths(output)[0]).toBe(fx.project)
  })

  it.skipIf(zsh === null)('zsh: startup files in login order, OSC 7, ZDOTDIR restored', () => {
    const fx = fixture()
    const startup: Record<string, string> = {
      '.zshenv': 'echo .zshenv >> "$HOME/log"\n',
      '.zprofile': 'echo .zprofile >> "$HOME/log"\n',
      '.zshrc': 'echo .zshrc >> "$HOME/log"\n',
      '.zlogin': 'echo .zlogin >> "$HOME/log"\n',
    }
    for (const [name, content] of Object.entries(startup)) {
      writeFileSync(join(fx.home, name), content)
    }
    const output = runLogin(zsh as string, fx, `echo "ZD=\${ZDOTDIR-unset}"\n${INPUT}`)

    // The first .zshenv is the `zsh -c` that parses the ssh command line, as
    // sshd runs it; the login shell then reads all four in login order.
    expect(logLines(fx)).toEqual(['.zshenv', '.zshenv', '.zprofile', '.zshrc', '.zlogin'])
    for (const [name, content] of Object.entries(startup)) {
      expect(readFileSync(join(fx.home, name), 'utf8')).toBe(content)
    }
    expect(output).toContain('ZD=unset')
    const paths = osc7Paths(output)
    expect(paths[0]).toBe(fx.project)
    expect(paths).toContain(`${fx.project}/sub dir%25x`)
    expect(readdirSync(fx.temp)).toEqual([])
    expect(
      readdirSync(fx.home)
        .filter((name) => name !== '.zsh_history')
        .sort(),
    ).toEqual(['.zlogin', '.zprofile', '.zshenv', '.zshrc', 'log'])
  })

  it.skipIf(zsh === null)('zsh: follows a ZDOTDIR set by the user .zshenv', () => {
    const fx = fixture()
    const config = join(fx.home, 'cfg')
    mkdirSync(config)
    const zshenv = `ZDOTDIR="${config}"\n`
    const zshrc = 'echo cfg_zshrc >> "$HOME/log"\n'
    writeFileSync(join(fx.home, '.zshenv'), zshenv)
    writeFileSync(join(config, '.zshrc'), zshrc)
    const output = runLogin(zsh as string, fx, `echo "ZD=\${ZDOTDIR-unset}"\n${INPUT}`)

    expect(logLines(fx)).toEqual(['cfg_zshrc'])
    expect(readFileSync(join(fx.home, '.zshenv'), 'utf8')).toBe(zshenv)
    expect(readFileSync(join(config, '.zshrc'), 'utf8')).toBe(zshrc)
    expect(output).toContain(`ZD=${config}`)
    expect(osc7Paths(output)[0]).toBe(fx.project)
  })

  it.skipIf(fish === null)('fish: OSC 7 per prompt without files', () => {
    const fx = fixture()
    const output = runLogin(fish as string, fx, INPUT)
    expect(osc7Paths(output)[0]).toBe(fx.project)
    expect(readdirSync(fx.temp)).toEqual([])
  })

  it.skipIf(scriptTool === null)('other shells start as before and report nothing', () => {
    const fx = fixture()
    const output = runLogin('/bin/sh', fx, 'echo "PWD=$PWD"\nexit\n')
    expect(output).toContain(`PWD=${fx.project}`)
    expect(osc7Paths(output)).toEqual([])
    expect(readdirSync(fx.temp)).toEqual([])
  })
})
