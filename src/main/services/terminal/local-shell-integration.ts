// biome-ignore-all lint/suspicious/noTemplateCurlyInString: these strings are shell script text, where ${...} is shell parameter expansion

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { hostname as osHostname, tmpdir } from 'node:os'
import { join, posix, win32 } from 'node:path'
import { BASH_LOGIN_ENV_LINES, BASH_LOGIN_STARTUP_LINES } from '../ssh/ssh-shell-integration'
import type { ShellSpec } from './shell-service'

// Local interactive chat-shell working-directory reporting (spec
// ssh-session-cwd Invariants 2, 4, 5). Prepares PowerShell (5/7), cmd, bash,
// zsh and fish so they emit OSC 7 before every prompt without modifying user
// startup files. Unsupported shells, unexpected arguments, and temp-file
// failures fall back to the original launch spec unchanged.

export interface LocalShellPrepared {
  file: string
  args: string[]
  env: Record<string, string>
  /** Removes any temporary init files if the PTY spawn fails before the shell starts. */
  cleanup?: () => void
}

export interface LocalShellOptions {
  platform?: NodeJS.Platform
  tempRoot?: string
  hostname?: string
}

/**
 * PowerShell init command passed via `-NoExit -Command` (runs after `$PROFILE`,
 * works under `Restricted` ExecutionPolicy, writes no temp file). Wraps the
 * existing `$function:prompt`, invokes it first so it sees the untouched `$?`
 * and `$global:LASTEXITCODE`, emits OSC 7 via `[Console]::Write` for FileSystem
 * locations, and restores `$global:LASTEXITCODE`. StrictMode-safe.
 */
export const POWERSHELL_INIT_COMMAND = [
  '$__nekode_orig = if (Test-Path Function:\\prompt) { $function:prompt } else { { "PS $($executionContext.SessionState.Path.CurrentLocation)> " } }',
  'function global:prompt {',
  '$__nekode_out = & $__nekode_orig;',
  '$__nekode_has_ec = Test-Path Variable:\\global:LASTEXITCODE;',
  'if ($__nekode_has_ec) { $__nekode_ec = $global:LASTEXITCODE };',
  '$__nekode_loc = $executionContext.SessionState.Path.CurrentLocation;',
  "if ($__nekode_loc.Provider.Name -eq 'FileSystem') {",
  "$__nekode_p = ($__nekode_loc.ProviderPath -replace '\\\\', '/') -replace '%', '%25';",
  "if (-not $__nekode_p.StartsWith('/')) { $__nekode_p = '/' + $__nekode_p };",
  '[Console]::Write("$([char]27)]7;file://$([Environment]::MachineName)$__nekode_p$([char]7)")',
  '};',
  'if ($__nekode_has_ec) { $global:LASTEXITCODE = $__nekode_ec };',
  'return $__nekode_out',
  '}',
].join(' ')

const POWERSHELL_ALLOWED_ARGS = new Set(['-nologo', '-nol'])
const POSIX_ALLOWED_ARGS = new Set(['-i', '-l', '--login', '-il', '-li'])

const FISH_POSIX_INIT_COMMAND =
  'function __nekode_osc7 --on-event fish_prompt; printf "\\e]7;file://%s%s\\a" $hostname (string replace -a % %25 -- $PWD); end'

const FISH_WINDOWS_INIT_COMMAND =
  'function __nekode_osc7 --on-event fish_prompt; set -l __nekode_p $PWD; if type -q cygpath; set __nekode_p /(cygpath -m -- $PWD); end; printf "\\e]7;file://%s%s\\a" $hostname (string replace -a % %25 -- $__nekode_p); end'

function shellBaseName(file: string, platform: NodeJS.Platform): string {
  const name = platform === 'win32' ? win32.basename(file) : posix.basename(file)
  return name.replace(/\.(exe|com|cmd|bat)$/i, '').toLowerCase()
}

function isLoginArgs(args: readonly string[]): boolean {
  return args.some((arg) => arg === '-l' || arg === '--login' || arg === '-il' || arg === '-li')
}

function hasOnlyArgs(
  args: readonly string[],
  allowed: ReadonlySet<string>,
  caseInsensitive = false,
): boolean {
  return args.every((arg) => allowed.has(caseInsensitive ? arg.toLowerCase() : arg))
}

function unchanged(spec: ShellSpec, env: Record<string, string>): LocalShellPrepared {
  return { file: spec.file, args: [...spec.args], env }
}

function preparePowerShell(spec: ShellSpec, env: Record<string, string>): LocalShellPrepared {
  if (!hasOnlyArgs(spec.args, POWERSHELL_ALLOWED_ARGS, true)) return unchanged(spec, env)
  return {
    file: spec.file,
    args: [...spec.args, '-NoExit', '-Command', POWERSHELL_INIT_COMMAND],
    env,
  }
}

function prepareCmd(
  spec: ShellSpec,
  env: Record<string, string>,
  host: string,
): LocalShellPrepared {
  if (spec.args.length > 0) return unchanged(spec, env)
  const existingKey = Object.keys(env).find((key) => key.toLowerCase() === 'prompt')
  const existingValue = existingKey !== undefined && env[existingKey] ? env[existingKey] : '$P$G'
  const osc7Prefix = `$E]7;file://${host}/$P$E\\`
  if (existingValue.startsWith('$E]7;file://')) return unchanged(spec, env)
  const nextEnv = { ...env }
  if (existingKey !== undefined && existingKey !== 'PROMPT') {
    delete nextEnv[existingKey]
  }
  nextEnv.PROMPT = `${osc7Prefix}${existingValue}`
  return { file: spec.file, args: [], env: nextEnv }
}

function bashInitContent(isLogin: boolean, isWindows: boolean): string {
  const lines: string[] = ['rm -rf -- "${BASH_SOURCE[0]%/*}"']
  if (isLogin) {
    lines.push(...BASH_LOGIN_ENV_LINES, ...BASH_LOGIN_STARTUP_LINES)
  } else {
    // Distributions with a system bashrc run it before Bash reads --rcfile.
    lines.push('if [ -r ~/.bashrc ]; then . ~/.bashrc; fi')
  }
  if (isWindows) {
    lines.push(
      '__nekode_osc7() { local __nekode_s=$?; local __nekode_p; __nekode_p=$(pwd -W 2>/dev/null || cygpath -m -- "$PWD" 2>/dev/null); if [ -n "$__nekode_p" ]; then __nekode_p="/${__nekode_p}"; else __nekode_p="$PWD"; fi; printf "\\033]7;file://%s%s\\007" "$HOSTNAME" "${__nekode_p//\\%/%25}"; return "$__nekode_s"; }',
    )
  } else {
    lines.push(
      '__nekode_osc7() { local __nekode_s=$?; printf "\\033]7;file://%s%s\\007" "$HOSTNAME" "${PWD//\\%/%25}"; return "$__nekode_s"; }',
    )
  }
  lines.push('PROMPT_COMMAND="__nekode_osc7${PROMPT_COMMAND:+;$PROMPT_COMMAND}"')
  return `${lines.join('\n')}\n`
}

function prepareBash(
  spec: ShellSpec,
  env: Record<string, string>,
  platform: NodeJS.Platform,
  tempRoot: string,
): LocalShellPrepared {
  if (!hasOnlyArgs(spec.args, POSIX_ALLOWED_ARGS)) return unchanged(spec, env)
  let dir: string | null = null
  try {
    const isLogin = isLoginArgs(spec.args)
    dir = mkdtempSync(join(tempRoot, 'nekode-bash-'))
    const rcPath = join(dir, 'init.sh')
    writeFileSync(rcPath, bashInitContent(isLogin, platform === 'win32'), {
      encoding: 'utf8',
      mode: 0o600,
    })
    const cliPath = platform === 'win32' ? rcPath.replaceAll('\\', '/') : rcPath
    const nextEnv: Record<string, string> = isLogin
      ? { ...env, ENV: '${NEKODE_BASH_INIT}', NEKODE_BASH_INIT: cliPath }
      : env
    if (isLogin) {
      if (env.ENV === undefined) delete nextEnv.NEKODE_BASH_USER_ENV
      else nextEnv.NEKODE_BASH_USER_ENV = env.ENV
    }
    const createdDir = dir
    return {
      file: spec.file,
      args: isLogin ? ['--posix', '-i'] : ['--rcfile', cliPath, '-i'],
      env: nextEnv,
      cleanup: () => {
        try {
          rmSync(createdDir, { recursive: true, force: true })
        } catch {
          // Best-effort cleanup on failed PTY spawn.
        }
      },
    }
  } catch {
    if (dir !== null) {
      try {
        rmSync(dir, { recursive: true, force: true })
      } catch {
        // Best-effort cleanup on failed init preparation.
      }
    }
    return unchanged(spec, env)
  }
}

function zshSourceUser(name: string): string[] {
  return [
    'ZDOTDIR="${NEKODE_USER_ZDOTDIR:-$HOME}"',
    `if [[ -r "$ZDOTDIR/${name}" ]]; then source "$ZDOTDIR/${name}"; fi`,
    'NEKODE_USER_ZDOTDIR="$ZDOTDIR"',
    'ZDOTDIR="$NEKODE_ZDOTDIR"',
  ]
}

const ZSH_CLEANUP_LINES = [
  'rm -rf -- "$NEKODE_ZDOTDIR"',
  'if [[ "$NEKODE_USER_ZDOTDIR" == "$HOME" ]]; then unset ZDOTDIR; else ZDOTDIR="$NEKODE_USER_ZDOTDIR"; fi',
  'unset NEKODE_ZDOTDIR NEKODE_USER_ZDOTDIR',
] as const

function prepareZsh(
  spec: ShellSpec,
  env: Record<string, string>,
  platform: NodeJS.Platform,
  tempRoot: string,
): LocalShellPrepared {
  if (!hasOnlyArgs(spec.args, POSIX_ALLOWED_ARGS)) return unchanged(spec, env)
  const isLogin = isLoginArgs(spec.args)
  let dir: string | null = null
  try {
    dir = mkdtempSync(join(tempRoot, 'nekode-zsh-'))
    const hookLine =
      platform === 'win32'
        ? '__nekode_osc7() { local __nekode_p="$PWD"; if command -v cygpath >/dev/null 2>&1; then __nekode_p="/$(cygpath -m -- "$PWD")"; fi; printf "\\033]7;file://%s%s\\007" "$HOST" "${__nekode_p//\\%/%25}"; }'
        : '__nekode_osc7() { printf "\\033]7;file://%s%s\\007" "$HOST" "${PWD//\\%/%25}"; }'
    const files: Record<string, string[]> = {
      '.zshenv': zshSourceUser('.zshenv'),
      '.zprofile': zshSourceUser('.zprofile'),
      '.zshrc': [
        ...zshSourceUser('.zshrc'),
        hookLine,
        'autoload -Uz add-zsh-hook && add-zsh-hook precmd __nekode_osc7',
        ...(isLogin ? [] : [...ZSH_CLEANUP_LINES]),
      ],
      '.zlogin': [...zshSourceUser('.zlogin'), ...(isLogin ? [...ZSH_CLEANUP_LINES] : [])],
    }
    for (const [name, lines] of Object.entries(files)) {
      writeFileSync(join(dir, name), `${lines.join('\n')}\n`, { encoding: 'utf8', mode: 0o600 })
    }
    const zdotdir = platform === 'win32' ? dir.replaceAll('\\', '/') : dir
    const nextEnv: Record<string, string> = {
      ...env,
      NEKODE_ZDOTDIR: zdotdir,
      ZDOTDIR: zdotdir,
    }
    if (env.ZDOTDIR) {
      nextEnv.NEKODE_USER_ZDOTDIR = env.ZDOTDIR
    } else {
      delete nextEnv.NEKODE_USER_ZDOTDIR
    }
    const createdDir = dir
    return {
      file: spec.file,
      args: [...spec.args],
      env: nextEnv,
      cleanup: () => {
        try {
          rmSync(createdDir, { recursive: true, force: true })
        } catch {
          // Best-effort cleanup on failed PTY spawn.
        }
      },
    }
  } catch {
    if (dir !== null) {
      try {
        rmSync(dir, { recursive: true, force: true })
      } catch {
        // Best-effort cleanup on failed init preparation.
      }
    }
    return unchanged(spec, env)
  }
}

function prepareFish(
  spec: ShellSpec,
  env: Record<string, string>,
  platform: NodeJS.Platform,
): LocalShellPrepared {
  if (!hasOnlyArgs(spec.args, POSIX_ALLOWED_ARGS)) return unchanged(spec, env)
  const initCmd = platform === 'win32' ? FISH_WINDOWS_INIT_COMMAND : FISH_POSIX_INIT_COMMAND
  return {
    file: spec.file,
    args: [...spec.args, '-C', initCmd],
    env,
  }
}

/**
 * Prepares a local interactive chat shell for OSC 7 working-directory
 * reporting. Unsupported shells, unexpected arguments, and temp-file errors
 * return the original spec and environment unchanged.
 */
export function prepareLocalShell(
  spec: ShellSpec,
  env: Record<string, string>,
  options: LocalShellOptions = {},
): LocalShellPrepared {
  const platform = options.platform ?? process.platform
  const tempRoot = options.tempRoot ?? tmpdir()
  const host = options.hostname ?? osHostname()
  const name = shellBaseName(spec.file, platform)

  if (name === 'powershell' || name === 'pwsh') {
    return preparePowerShell(spec, env)
  }
  if (name === 'cmd' && platform === 'win32') {
    return prepareCmd(spec, env, host)
  }
  if (name === 'bash') {
    return prepareBash(spec, env, platform, tempRoot)
  }
  if (name === 'zsh') {
    return prepareZsh(spec, env, platform, tempRoot)
  }
  if (name === 'fish') {
    return prepareFish(spec, env, platform)
  }
  return unchanged(spec, env)
}
