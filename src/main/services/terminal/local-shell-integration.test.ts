import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { branchOfFolder } from '@shared/git-branches'
import { afterEach, describe, expect, it } from 'vitest'
import { WSL_DEFAULT_SHELL_SCRIPT, WSL_EXPLICIT_SHELL_SCRIPT } from '../ssh/ssh-shell-integration'
import { POWERSHELL_INIT_COMMAND, prepareLocalShell } from './local-shell-integration'

// Spec ssh-session-cwd Invariants 2, 4, 5 and AC1, AC3, AC4, AC5.

const tempDirs: string[] = []

function makeTempDir(prefix = 'nekode-local-shell-'): string {
  // Shells may expand a Windows temporary directory's junction or short name.
  const dir = mkdtempSync(join(realpathSync.native(tmpdir()), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true })
  }
})

describe('prepareLocalShell', () => {
  it('appends -NoExit -Command for PowerShell 5 and 7 without temp files', () => {
    const baseEnv = { PATH: 'C:\\Windows' }
    for (const file of [
      'powershell.exe',
      'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
      'C:\\Program Files\\PowerShell\\7\\pwsh.exe',
    ]) {
      const prepared = prepareLocalShell({ file, args: ['-NoLogo'] }, baseEnv, {
        platform: 'win32',
      })
      expect(prepared.file).toBe(file)
      expect(prepared.args).toEqual(['-NoLogo', '-NoExit', '-Command', POWERSHELL_INIT_COMMAND])
      expect(prepared.env).toBe(baseEnv)
    }
  })

  it('leaves PowerShell unchanged when non-startup arguments are present', () => {
    const spec = { file: 'pwsh.exe', args: ['-NoLogo', '-Command', 'echo hi'] }
    const env = { PATH: 'C:\\Windows' }
    expect(prepareLocalShell(spec, env, { platform: 'win32' })).toEqual({
      file: spec.file,
      args: spec.args,
      env,
    })
  })

  it('prepends OSC 7 with ST to PROMPT for cmd.exe and preserves existing PROMPT', () => {
    const defaultPrep = prepareLocalShell(
      { file: 'C:\\Windows\\System32\\cmd.exe', args: [] },
      { PATH: 'C:\\Windows' },
      { platform: 'win32', hostname: 'DESKTOPV3' },
    )
    expect(defaultPrep.args).toEqual([])
    expect(defaultPrep.env.PROMPT).toBe('$E]7;file://DESKTOPV3/$P$E\\$P$G')

    const customPrep = prepareLocalShell(
      { file: 'cmd.exe', args: [] },
      { Prompt: 'MY$G' },
      { platform: 'win32', hostname: 'DESKTOPV3' },
    )
    expect(customPrep.env.PROMPT).toBe('$E]7;file://DESKTOPV3/$P$E\\MY$G')
    expect(customPrep.env.Prompt).toBeUndefined()

    const withArgs = prepareLocalShell(
      { file: 'cmd.exe', args: ['/c', 'echo', 'hi'] },
      { PATH: 'C:\\Windows' },
      { platform: 'win32', hostname: 'DESKTOPV3' },
    )
    expect(withArgs.env.PROMPT).toBeUndefined()
  })

  it('prepares bash login and non-login init files and falls back on temp-root error', () => {
    const temp = makeTempDir()
    const windowsBash = { file: 'C:\\tools\\bash.exe', args: ['-i', '-l'] }
    expect(prepareLocalShell(windowsBash, {}, { platform: 'win32', tempRoot: temp })).toEqual({
      ...windowsBash,
      env: {},
    })

    const posixLogin = prepareLocalShell(
      { file: '/bin/bash', args: ['-i', '-l'] },
      {},
      { platform: 'linux', tempRoot: temp },
    )
    expect(posixLogin.args).toEqual(['--posix', '-i'])
    expect(posixLogin.env.ENV).toBe(`\${NEKODE_BASH_INIT}`)
    const loginScript = readFileSync(posixLogin.env.NEKODE_BASH_INIT, 'utf8')
    expect(loginScript).toContain('/etc/profile')
    expect(loginScript).toContain(`rm -rf -- "\${BASH_SOURCE[0]%/*}"`)

    const posixNonLogin = prepareLocalShell(
      { file: '/bin/bash', args: [] },
      {},
      { platform: 'linux', tempRoot: temp },
    )
    const posixScript = readFileSync(posixNonLogin.args[1], 'utf8')
    expect(posixScript).not.toContain('/etc/bash.bashrc')
    expect(posixScript).toContain('~/.bashrc')
    posixNonLogin.cleanup?.()
    expect(existsSync(posixNonLogin.args[1])).toBe(false)

    const missingTemp = join(temp, 'does-not-exist', 'nested')
    const fallback = prepareLocalShell(
      { file: '/bin/bash', args: ['-l'] },
      {},
      { platform: 'linux', tempRoot: missingTemp },
    )
    expect(fallback).toEqual({ file: '/bin/bash', args: ['-l'], env: {} })
  })

  it('prepares zsh temporary ZDOTDIR with login vs non-login cleanup', () => {
    const temp = makeTempDir()
    const nonLogin = prepareLocalShell(
      { file: '/usr/bin/zsh', args: [] },
      { ZDOTDIR: '/home/u/.config/zsh' },
      { platform: 'linux', tempRoot: temp },
    )
    expect(nonLogin.env.NEKODE_USER_ZDOTDIR).toBe('/home/u/.config/zsh')
    expect(nonLogin.env.ZDOTDIR).toBe(nonLogin.env.NEKODE_ZDOTDIR)
    const zshrcNonLogin = readFileSync(join(nonLogin.env.ZDOTDIR, '.zshrc'), 'utf8')
    const zloginNonLogin = readFileSync(join(nonLogin.env.ZDOTDIR, '.zlogin'), 'utf8')
    expect(zshrcNonLogin).toContain('rm -rf -- "$NEKODE_ZDOTDIR"')
    expect(zloginNonLogin).not.toContain('rm -rf -- "$NEKODE_ZDOTDIR"')

    const login = prepareLocalShell(
      { file: '/usr/bin/zsh', args: ['-l'] },
      {},
      { platform: 'linux', tempRoot: temp },
    )
    expect(login.env.NEKODE_USER_ZDOTDIR).toBeUndefined()
    const zshrcLogin = readFileSync(join(login.env.ZDOTDIR, '.zshrc'), 'utf8')
    const zloginLogin = readFileSync(join(login.env.ZDOTDIR, '.zlogin'), 'utf8')
    expect(zshrcLogin).not.toContain('rm -rf -- "$NEKODE_ZDOTDIR"')
    expect(zloginLogin).toContain('rm -rf -- "$NEKODE_ZDOTDIR"')
  })

  it('prepares fish with -C and leaves unsupported shells unchanged', () => {
    const fishPosix = prepareLocalShell(
      { file: '/usr/bin/fish', args: [] },
      {},
      { platform: 'linux' },
    )
    expect(fishPosix.args[0]).toBe('-C')
    expect(fishPosix.args[1]).toContain('--on-event fish_prompt')

    const wslShell = prepareLocalShell(
      { file: 'wsl.exe', args: ['-d', 'Ubuntu'] },
      {},
      { platform: 'win32' },
    )
    expect(wslShell).toEqual({ file: 'wsl.exe', args: ['-d', 'Ubuntu'], env: {} })

    const agent = prepareLocalShell({ file: 'claude.exe', args: [] }, {}, { platform: 'win32' })
    expect(agent).toEqual({ file: 'claude.exe', args: [], env: {} })
  })
})

const hasPowershell5 =
  process.platform === 'win32' &&
  existsSync('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe')
const pwshCheck =
  process.platform === 'win32'
    ? spawnSync('where.exe', ['pwsh.exe'], { encoding: 'utf8', timeout: 5_000 })
    : null
const pwshPath =
  pwshCheck !== null && pwshCheck.status === 0
    ? (pwshCheck.stdout.trim().split(/\r?\n/)[0] ?? null)
    : null

function extractOsc7Paths(output: string): string[] {
  const paths: string[] = []
  const marker = '\u001b]7;'
  let pos = 0
  while (true) {
    const start = output.indexOf(marker, pos)
    if (start === -1) break
    const payloadStart = start + marker.length
    const bel = output.indexOf('\u0007', payloadStart)
    const st = output.indexOf('\u001b\\', payloadStart)
    let end = -1
    if (bel !== -1 && (st === -1 || bel < st)) end = bel
    else if (st !== -1) end = st
    if (end === -1) break
    const uri = output.slice(payloadStart, end)
    if (uri.startsWith('file://')) {
      const rest = uri.slice('file://'.length)
      const slash = rest.indexOf('/')
      if (slash !== -1) {
        paths.push(decodeURIComponent(rest.slice(slash)))
      }
    }
    pos = end + 1
  }
  return paths
}

describe('local shell integration with real Windows shells', { timeout: 20_000 }, () => {
  it.skipIf(!hasPowershell5)(
    'PowerShell: wraps custom prompt, preserves $?/$LASTEXITCODE, StrictMode-safe, emits parseable OSC 7',
    () => {
      const root = makeTempDir('nekode-ps-test-')
      const worktree = join(root, 'wt-feat%x')
      mkdirSync(worktree, { recursive: true })
      const script = [
        'Set-StrictMode -Version Latest',
        'function global:prompt { $ok = $?; "CUSTOM($ok)> " }',
        POWERSHELL_INIT_COMMAND,
        '$p1 = prompt',
        'Write-Output "P1=$p1"',
        `Set-Location -LiteralPath '${worktree}'`,
        'cmd /c exit 7',
        '$p2 = prompt',
        'Write-Output "P2=$p2 EC=$global:LASTEXITCODE"',
      ].join('; ')
      const result = spawnSync(
        'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
        ['-NoProfile', '-NoLogo', '-NonInteractive', '-Command', script],
        { cwd: root, encoding: 'utf8', timeout: 15_000 },
      )
      expect(result.status).toBe(0)
      expect(result.stderr).toBe('')
      expect(result.stdout).toContain('P1=CUSTOM(True)> ')
      expect(result.stdout).toContain('P2=CUSTOM(False)>  EC=7')

      const paths = extractOsc7Paths(result.stdout)
      expect(paths).toHaveLength(2)

      const git = {
        folder: root,
        worktrees: [
          { path: root, branch: 'main' },
          { path: worktree, branch: 'feat/local-cwd' },
        ],
      }
      expect(branchOfFolder(git, root, paths[0] as string)).toBe('main')
      expect(branchOfFolder(git, root, paths[1] as string)).toBe('feat/local-cwd')
    },
  )

  it.skipIf(pwshPath === null)(
    'PowerShell 7 (pwsh): wraps custom prompt, StrictMode-safe, emits parseable OSC 7',
    () => {
      const root = makeTempDir('nekode-pwsh-test-')
      const worktree = join(root, 'wt-pwsh%x')
      mkdirSync(worktree, { recursive: true })
      const script = [
        'Set-StrictMode -Version Latest',
        'function global:prompt { $ok = $?; "PWSH($ok)> " }',
        POWERSHELL_INIT_COMMAND,
        '$p1 = prompt',
        'Write-Output "P1=$p1"',
        `Set-Location -LiteralPath '${worktree}'`,
        '$p2 = prompt',
        'Write-Output "P2=$p2"',
      ].join('; ')
      const result = spawnSync(
        pwshPath as string,
        ['-NoProfile', '-NoLogo', '-NonInteractive', '-Command', script],
        { cwd: root, encoding: 'utf8', timeout: 15_000 },
      )
      expect(result.status).toBe(0)
      expect(result.stderr).toBe('')
      expect(result.stdout).toContain('P1=PWSH(True)> ')
      expect(result.stdout).toContain('P2=PWSH(True)> ')

      const paths = extractOsc7Paths(result.stdout)
      expect(paths).toHaveLength(2)
      const git = {
        folder: root,
        worktrees: [
          { path: root, branch: 'main' },
          { path: worktree, branch: 'feat/pwsh' },
        ],
      }
      expect(branchOfFolder(git, root, paths[0] as string)).toBe('main')
      expect(branchOfFolder(git, root, paths[1] as string)).toBe('feat/pwsh')
    },
  )

  it.skipIf(process.platform !== 'win32')(
    'cmd.exe: emits OSC 7 with ST terminator matching Windows worktree',
    () => {
      const root = makeTempDir('nekode-cmd-test-')
      const worktree = join(root, 'wt-cmd')
      mkdirSync(worktree, { recursive: true })
      const prepared = prepareLocalShell(
        { file: 'C:\\Windows\\System32\\cmd.exe', args: [] },
        { ...process.env } as Record<string, string>,
        { platform: 'win32', hostname: 'TESTHOST' },
      )
      const result = spawnSync(prepared.file, prepared.args, {
        cwd: root,
        env: prepared.env,
        input: `cd /d "${worktree}"\r\nexit\r\n`,
        encoding: 'utf8',
        timeout: 15_000,
      })
      expect(result.status).toBe(0)
      const paths = extractOsc7Paths(result.stdout)
      const git = {
        folder: root,
        worktrees: [
          { path: root, branch: 'main' },
          { path: worktree, branch: 'feat/cmd' },
        ],
      }
      expect(paths.some((p) => branchOfFolder(git, root, p) === 'main')).toBe(true)
      expect(paths.some((p) => branchOfFolder(git, root, p) === 'feat/cmd')).toBe(true)
    },
  )
})

const wslListCheck =
  process.platform === 'win32'
    ? spawnSync('wsl.exe', ['--list', '--quiet'], { encoding: 'buffer', timeout: 5_000 })
    : null
const firstWslDistro =
  wslListCheck !== null && wslListCheck.status === 0
    ? (wslListCheck.stdout
        .toString('utf16le')
        .replace(/^\uFEFF/, '')
        .split(/\r?\n/)
        .map((line) => line.trim())
        .find(Boolean) ?? null)
    : null

describe('WSL shell integration with real wsl.exe', { timeout: 20_000 }, () => {
  it.skipIf(firstWslDistro === null).each([
    ['default', WSL_DEFAULT_SHELL_SCRIPT],
    ['explicit', WSL_EXPLICIT_SHELL_SCRIPT],
  ])(
    'WSL %s bash: emits OSC 7 for project and worktree and removes temp init file',
    (mode, script) => {
      const setup = spawnSync(
        'wsl.exe',
        [
          '--distribution',
          firstWslDistro as string,
          '--exec',
          '/bin/sh',
          '-c',
          'base=$(mktemp -d /tmp/nekode-wsl-test.XXXXXX) && mkdir -p "$base/proj" "$base/wt-feat%x" "$base/tmp" && printf "%s" "$base"',
        ],
        { encoding: 'utf8', timeout: 10_000 },
      )
      expect(setup.status).toBe(0)
      const base = setup.stdout.trim()
      expect(base.startsWith('/tmp/nekode-wsl-test.')).toBe(true)
      try {
        const proj = `${base}/proj`
        const wt = `${base}/wt-feat%x`
        const tmp = `${base}/tmp`
        const result = spawnSync(
          'wsl.exe',
          [
            '--distribution',
            firstWslDistro as string,
            '--cd',
            proj,
            '--exec',
            '/bin/sh',
            '-c',
            mode === 'default'
              ? `TMPDIR="${tmp}" SHELL=/bin/bash exec /bin/sh -c "$1" nekode`
              : `TMPDIR="${tmp}" exec /bin/bash -lc "$1" bash /bin/bash`,
            'wsl-test',
            script,
          ],
          {
            input: `eval "$PROMPT_COMMAND"\ncd "${wt}"\neval "$PROMPT_COMMAND"\nexit\n`,
            encoding: 'utf8',
            timeout: 15_000,
          },
        )
        expect(result.status).toBe(0)
        const paths = extractOsc7Paths(result.stdout)
        const git = {
          folder: proj,
          worktrees: [
            { path: proj, branch: 'main' },
            { path: wt, branch: 'feat/wsl-cwd' },
          ],
        }
        expect(
          paths.some(
            (p) =>
              branchOfFolder(git, `\\\\wsl$\\${firstWslDistro}${proj.replaceAll('/', '\\')}`, p) ===
              'main',
          ),
        ).toBe(true)
        expect(
          paths.some(
            (p) =>
              branchOfFolder(git, `\\\\wsl$\\${firstWslDistro}${proj.replaceAll('/', '\\')}`, p) ===
              'feat/wsl-cwd',
          ),
        ).toBe(true)

        const leftover = spawnSync(
          'wsl.exe',
          ['--distribution', firstWslDistro as string, '--exec', '/bin/ls', '-A', tmp],
          { encoding: 'utf8', timeout: 5_000 },
        )
        expect(leftover.status).toBe(0)
        expect(leftover.stdout.trim()).toBe('')
      } finally {
        spawnSync(
          'wsl.exe',
          ['--distribution', firstWslDistro as string, '--exec', '/bin/rm', '-rf', '--', base],
          { encoding: 'utf8', timeout: 5_000 },
        )
      }
    },
  )
})
