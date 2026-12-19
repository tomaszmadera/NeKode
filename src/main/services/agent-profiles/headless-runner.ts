import { type ChildProcess, spawn as nodeSpawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { win32 } from 'node:path'
import type { AgentProfile } from '@shared/ipc-contract'
import { AGENT_PROMPT_PLACEHOLDER, AI_HEADLESS_ERROR } from '@shared/ipc-contract'
import { AppError } from '@shared/ipc-error'
import { projectEnvironment } from '@shared/project-environment'
import type { WslLocation } from '@shared/wsl-path'
import { killTree as sharedKillTree } from '../process-tree'
import {
  SSH_CD_FAILED_EXIT,
  SSH_CLIENT_MISSING_MESSAGE,
  type SshClient,
  sshFailure,
} from '../ssh/ssh-client'
import type { ShellSpec } from '../terminal/shell-service'
import { pathDirectories, resolveWindowsExecutable } from '../terminal/windows-executable'
import {
  prepareWslTerminal,
  requireWslSupport,
  selectedWslShellLocation,
  validateWslExecutableAsync,
} from '../terminal/wsl'

// Headless runner (spec ai-profiles rules 6-11): one prompt in, the whole
// stdout out, no terminal. The profile executable starts from argv with
// `shell: false`; the prompt replaces the one `{prompt}` element. Prompts,
// arguments and outputs are never logged, and no error message carries them.

/** Upper bound of one headless run (spec ai-profiles rule 9). */
export const HEADLESS_TIMEOUT_MS = 60_000

/** Largest stdout a run may produce; one byte more fails the run. */
export const HEADLESS_MAX_STDOUT_BYTES = 1024 * 1024

/** The stderr bytes kept as the diagnostic tail of a failed run. */
export const HEADLESS_STDERR_TAIL_BYTES = 2048

/** Windows `CreateProcess` command-line limit in UTF-16 code units, terminator excluded. */
export const WINDOWS_COMMAND_LINE_LIMIT = 32_766

/**
 * How long a stopped run waits for its pipes to close after the process tree
 * was killed. A descendant outside the killed tree can hold stdout open; the
 * run still fails with its own typed error instead of hanging.
 */
const STOP_GRACE_MS = 5_000

/**
 * How long a stopped WSL or SSH run waits after closing the supervisor's
 * control pipe (the supervisor then kills the remote process group) before
 * the local wsl.exe or ssh process is killed as well.
 */
const REMOTE_STOP_GRACE_MS = 2_000

/** Exit status of `sh` for a command it cannot find. */
const COMMAND_NOT_FOUND_EXIT = 127

/**
 * Remote supervisor of a WSL or SSH run (spec ai-profiles rules 8-10). The
 * local process only relays wsl.exe or ssh, so killing it alone would leave
 * the CLI running inside the distribution or on the host. The supervisor:
 *
 * - exits with 127 before the marker when the CLI is not on the remote PATH,
 *   so a 127 after the marker is the CLI's own exit status;
 * - keeps its stdin (NeKode's pipe) as a control channel on fd 3 and gives
 *   the CLI a closed stdin (`/dev/null`);
 * - starts a watchdog that waits for end of input on the control channel,
 *   which happens when NeKode closes the pipe or wsl.exe/ssh dies, and then
 *   kills the whole process group (`kill -KILL 0`): the supervisor, the CLI
 *   and its descendants. sshd starts every session in its own process group;
 *   in WSL the supervisor runs under `setsid`;
 * - prints the per-run marker and a NUL before the CLI starts, so stdout
 *   printed by login scripts is never part of the answer;
 * - stops the watchdog when the CLI exits and returns its exit status.
 *
 * Its argv: `<marker> <executable> <args...>`, never interpolated into text.
 */
export const REMOTE_HEADLESS_SUPERVISOR = [
  'marker=$1',
  'shift',
  `command -v "$1" >/dev/null 2>&1 || exit ${COMMAND_NOT_FOUND_EXIT}`,
  'exec 3<&0 </dev/null',
  '(while IFS= read -r _; do :; done <&3; kill -KILL 0) &',
  'watchdog=$!',
  'exec 3<&-',
  'printf \'%s\\000\' "$marker"',
  '"$@"',
  'status=$?',
  'kill -KILL "$watchdog" 2>/dev/null',
  'exit "$status"',
].join('\n')

/** The supervised remote command: `sh -c <supervisor> nekode-headless <marker> <cli argv>`. */
export function supervisedCommand(command: ShellSpec, marker: string): ShellSpec {
  return {
    file: 'sh',
    args: [
      '-c',
      REMOTE_HEADLESS_SUPERVISOR,
      'nekode-headless',
      marker,
      command.file,
      ...command.args,
    ],
  }
}

export interface HeadlessRunRequest {
  profile: AgentProfile
  prompt: string
  /** Project path (Local, WSL UNC or `ssh://`), or the user's home directory for a run without a project. */
  cwd: string
  signal?: AbortSignal
  /** IPC channel the typed errors name. */
  channel: string
  /**
   * Effective terminal shell choice of the project. A Local project whose
   * shell is `wsl:<distro>` runs inside that distribution like Kanban Start
   * (spec ai-profiles rule 8). Null or absent for a run without a project.
   */
  shellChoice?: string | null
}

/** A resolved local spawn: never a shell, never a `.cmd` or `.bat` file. */
export interface HeadlessInvocation {
  file: string
  args: string[]
  cwd: string
  transport: 'local' | 'wsl' | 'ssh'
  /** Per-run stdout marker of a supervised WSL or SSH run (REMOTE_HEADLESS_SUPERVISOR). */
  marker?: string
}

export interface HeadlessRunnerDeps {
  /** Local directory of an SSH run (the user's home directory). */
  localCwd: string
  ssh?: Pick<SshClient, 'executable' | 'commandArgs'>
  platform?: NodeJS.Platform
  env?: NodeJS.ProcessEnv
  spawn?: typeof nodeSpawn
  /** File existence probe for Windows resolution. */
  exists?: (path: string) => boolean
  /** Reads a `.cmd` file to recognize an npm shim. */
  readText?: (path: string) => string
  validateWsl?: (path: string | WslLocation, shell: ShellSpec) => Promise<void>
  /** Location of a Local project whose shell is `wsl:<distro>`; null runs on the host. */
  wslShellLocation?: (path: string, shellChoice: string | null) => Promise<WslLocation | null>
  /** Per-run stdout marker generator; injectable for deterministic tests. */
  marker?: () => string
  killTree?: (child: ChildProcess) => void
  timeoutMs?: number
  maxStdoutBytes?: number
}

function headlessError(
  code: ConstructorParameters<typeof AppError>[0],
  message: string,
  channel: string,
  detail: string,
  data?: Record<string, string>,
): AppError {
  return new AppError(code, message, channel, undefined, detail, data)
}

/** The headless argv with the prompt as one whole element. */
export function headlessArgv(profile: AgentProfile, prompt: string, channel: string): string[] {
  if (profile.headlessArgs === undefined) {
    throw headlessError(
      'validation',
      `AI profile "${profile.name}" has no headless mode.`,
      channel,
      AI_HEADLESS_ERROR.notConfigured,
    )
  }
  let count = 0
  const args = profile.headlessArgs.map((arg) => {
    if (arg !== AGENT_PROMPT_PLACEHOLDER) return arg
    count += 1
    return prompt
  })
  if (count !== 1) {
    throw new AppError('validation', `AI profile "${profile.name}" is invalid.`, channel)
  }
  return args
}

/**
 * The `"%_prog%" "%dp0%\<script>" %*` line npm's cmd-shim writes, with the
 * `node.exe`-next-to-the-shim preference. Any other batch file is refused.
 */
const NPM_SHIM_RUN = /"%_prog%"[ \t]+"%dp0%\\([^"%\r\n]+\.(?:c|m)?js)"[ \t]+%\*/i
const NPM_SHIM_NODE = /"%dp0%\\node\.exe"/i

/** The script an npm-generated `.cmd` shim runs, relative to the shim's directory, or null. */
export function npmShimScript(text: string): string | null {
  if (!NPM_SHIM_NODE.test(text)) return null
  const match = NPM_SHIM_RUN.exec(text)
  return match === null ? null : match[1]
}

/** Length of one argument after the quoting libuv applies on Windows. */
function windowsArgumentLength(arg: string): number {
  if (arg === '') return 2
  if (!/[ \t"]/.test(arg)) return arg.length
  if (!/["\\]/.test(arg)) return arg.length + 2
  let length = 2
  let backslashes = 0
  for (const char of arg) {
    if (char === '\\') {
      backslashes += 1
    } else {
      // Backslashes before a quote are doubled and the quote gets its own backslash.
      if (char === '"') length += backslashes + 1
      backslashes = 0
    }
    length += char.length
  }
  // Trailing backslashes are doubled before the closing quote.
  return length + backslashes
}

export function windowsCommandLineLength(file: string, args: readonly string[]): number {
  return [file, ...args].reduce(
    (total, arg, index) => total + windowsArgumentLength(arg) + (index === 0 ? 0 : 1),
    0,
  )
}

export class HeadlessRunner {
  readonly #localCwd: string
  readonly #ssh: HeadlessRunnerDeps['ssh']
  readonly #platform: NodeJS.Platform
  readonly #env: NodeJS.ProcessEnv
  readonly #spawn: typeof nodeSpawn
  readonly #exists: (path: string) => boolean
  readonly #readText: (path: string) => string
  readonly #validateWsl: (path: string | WslLocation, shell: ShellSpec) => Promise<void>
  readonly #wslShellLocation: NonNullable<HeadlessRunnerDeps['wslShellLocation']>
  readonly #marker: () => string
  readonly #killTree: (child: ChildProcess) => void
  readonly #timeoutMs: number
  readonly #maxStdoutBytes: number

  constructor(deps: HeadlessRunnerDeps) {
    this.#localCwd = deps.localCwd
    this.#ssh = deps.ssh
    this.#platform = deps.platform ?? process.platform
    this.#env = deps.env ?? process.env
    this.#spawn = deps.spawn ?? nodeSpawn
    this.#exists = deps.exists ?? existsSync
    this.#readText = deps.readText ?? ((path) => readFileSync(path, 'utf8'))
    this.#validateWsl = deps.validateWsl ?? validateWslExecutableAsync
    this.#wslShellLocation = deps.wslShellLocation ?? selectedWslShellLocation
    this.#marker = deps.marker ?? (() => `nekode-headless-${randomUUID()}`)
    this.#killTree = deps.killTree ?? ((child) => sharedKillTree(child))
    this.#timeoutMs = deps.timeoutMs ?? HEADLESS_TIMEOUT_MS
    this.#maxStdoutBytes = deps.maxStdoutBytes ?? HEADLESS_MAX_STDOUT_BYTES
  }

  /** Runs one prompt and resolves the whole stdout, or rejects with a typed error. */
  async run(request: HeadlessRunRequest): Promise<string> {
    if (request.signal?.aborted) throw this.#cancelled(request.channel)
    const invocation = await this.prepare(request)
    if (request.signal?.aborted) throw this.#cancelled(request.channel)
    return this.#execute(invocation, request)
  }

  /** The spawn of one run in its environment: Local, WSL or SSH (spec ai-profiles rules 6-8). */
  async prepare(request: HeadlessRunRequest): Promise<HeadlessInvocation> {
    const { profile, channel } = request
    const command: ShellSpec = {
      file: profile.executable,
      args: headlessArgv(profile, request.prompt, channel),
    }
    const environment = projectEnvironment(request.cwd)
    const marker = this.#marker()
    let invocation: HeadlessInvocation
    if (environment.kind === 'malformed') {
      throw new AppError(
        'validation',
        environment.message ?? 'The project path is invalid.',
        channel,
      )
    } else if (environment.kind === 'ssh') {
      if (this.#ssh === undefined) {
        throw new AppError('unknown', SSH_CLIENT_MISSING_MESSAGE, channel)
      }
      // sshd starts the session in its own process group, which the
      // supervisor kills when NeKode closes the control pipe.
      invocation = {
        file: this.#ssh.executable(),
        args: this.#ssh.commandArgs(environment.target, supervisedCommand(command, marker)),
        cwd: this.#localCwd,
        transport: 'ssh',
        marker,
      }
    } else if (environment.kind === 'wsl') {
      requireWslSupport(this.#platform)
      // The Linux-executable check rejects a Windows binary before the run.
      await this.#validateWsl(request.cwd, command)
      const prepared = prepareWslTerminal(request.cwd, wslSupervised(command, marker))
      if (prepared === null) throw new AppError('validation', 'Invalid WSL project path.', channel)
      invocation = {
        file: prepared.file,
        args: prepared.args,
        cwd: prepared.cwd,
        transport: 'wsl',
        marker,
      }
    } else {
      const shellChoice = request.shellChoice ?? null
      if (shellChoice?.startsWith('wsl:')) requireWslSupport(this.#platform)
      const location = await this.#wslShellLocation(request.cwd, shellChoice)
      if (location !== null) {
        // A Local project whose shell is WSL runs inside that distribution
        // exactly like Kanban Start (prepareWslAgentAsync).
        await this.#validateWsl(location, command)
        const prepared = prepareWslTerminal(location, wslSupervised(command, marker))
        if (prepared === null) throw new AppError('validation', 'Invalid WSL location.', channel)
        invocation = {
          file: prepared.file,
          args: prepared.args,
          cwd: prepared.cwd,
          transport: 'wsl',
          marker,
        }
      } else {
        // A missing directory would surface as the spawn's ENOENT, read as a missing executable.
        if (!this.#exists(request.cwd)) {
          throw new AppError('not_found', 'The working directory does not exist.', channel)
        }
        invocation = {
          ...(this.#platform === 'win32' ? this.#windowsCommand(command, channel) : command),
          cwd: request.cwd,
          transport: 'local',
        }
      }
    }
    if (
      this.#platform === 'win32' &&
      windowsCommandLineLength(invocation.file, invocation.args) > WINDOWS_COMMAND_LINE_LIMIT
    ) {
      throw headlessError(
        'validation',
        'The prompt is too long for the Windows command line (about 32 KB). It was not sent.',
        channel,
        AI_HEADLESS_ERROR.promptTooLong,
      )
    }
    return invocation
  }

  /**
   * Windows resolution as for interactive launches (`.exe`/`.com` before
   * `.cmd`/`.bat` along PATH). An npm `.cmd` shim becomes `node.exe` plus its
   * script; any other batch file is refused, never run through `cmd /c`.
   */
  #windowsCommand(command: ShellSpec, channel: string): ShellSpec {
    const resolved = this.#windowsLookup(command.file)
    if (!/\.(cmd|bat)$/i.test(resolved)) return { file: resolved, args: command.args }
    if (!this.#exists(resolved)) throw this.#notFound(command.file, channel)
    let text: string
    try {
      text = this.#readText(resolved)
    } catch {
      throw this.#notFound(command.file, channel)
    }
    const script = npmShimScript(text)
    if (script === null) {
      throw headlessError(
        'unsupported',
        `"${win32.basename(resolved)}" is a batch file. Headless runs start only native executables or npm-generated .cmd shims, never cmd.exe. Use the CLI's .exe or node.exe with its script.`,
        channel,
        AI_HEADLESS_ERROR.batchUnsupported,
      )
    }
    const directory = win32.dirname(resolved)
    const scriptPath = win32.join(directory, script)
    if (!this.#exists(scriptPath)) throw this.#notFound(command.file, channel)
    const localNode = win32.join(directory, 'node.exe')
    const node = this.#exists(localNode)
      ? localNode
      : resolveWindowsExecutable('node', this.#env, this.#exists)
    if (!/\.(exe|com)$/i.test(node) || !this.#exists(node))
      throw this.#notFound('node.exe', channel)
    return { file: node, args: [scriptPath, ...command.args] }
  }

  /**
   * `resolveWindowsExecutable` returns a name with an extension untouched. A
   * bare `opencode.cmd` is still found along PATH by an interactive launch,
   * so a bare batch name is looked up directory by directory here too; the
   * shim unwrapping or the batch refusal then applies to the found file.
   */
  #windowsLookup(file: string): string {
    if (win32.dirname(file) !== '.' || !/\.(cmd|bat)$/i.test(file)) {
      return resolveWindowsExecutable(file, this.#env, this.#exists)
    }
    for (const directory of pathDirectories(this.#env)) {
      const candidate = win32.join(directory, file)
      if (this.#exists(candidate)) return candidate
    }
    return file
  }

  #execute(invocation: HeadlessInvocation, request: HeadlessRunRequest): Promise<string> {
    const { channel, signal } = request
    return new Promise<string>((resolve, reject) => {
      let child: ChildProcess
      try {
        child = this.#spawn(invocation.file, invocation.args, {
          cwd: invocation.cwd,
          env: this.#env,
          shell: false,
          windowsHide: true,
          // A supervised WSL or SSH run keeps stdin as its control pipe; the
          // CLI itself still gets a closed stdin from the supervisor.
          stdio: [invocation.marker === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
          // POSIX: the run leads its own process group so the tree kill takes it whole.
          detached: this.#platform !== 'win32',
        })
      } catch (error) {
        reject(this.#spawnError(error, invocation, request))
        return
      }
      const stdout: Buffer[] = []
      let stdoutBytes = 0
      let stderr = Buffer.alloc(0)
      let failure: AppError | null = null
      let settled = false
      let graceTimer: ReturnType<typeof setTimeout> | undefined
      let remoteKillTimer: ReturnType<typeof setTimeout> | undefined
      // A relay that dies early closes the pipe; the close event owns the outcome.
      child.stdin?.on('error', () => undefined)

      const finish = (outcome: () => void): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        clearTimeout(graceTimer)
        clearTimeout(remoteKillTimer)
        signal?.removeEventListener('abort', onAbort)
        outcome()
      }
      const stop = (error: AppError): void => {
        if (failure !== null || settled) return
        failure = error
        stdout.length = 0
        if (invocation.marker === undefined) {
          this.#killTree(child)
        } else {
          // End of the control pipe makes the remote supervisor kill the CLI's
          // process group; the local relay is killed after a short grace.
          child.stdin?.end()
          remoteKillTimer = setTimeout(() => this.#killTree(child), REMOTE_STOP_GRACE_MS)
          remoteKillTimer.unref?.()
        }
        graceTimer = setTimeout(() => {
          child.stdout?.destroy()
          child.stderr?.destroy()
          finish(() => reject(error))
        }, STOP_GRACE_MS)
        graceTimer.unref?.()
      }
      const onAbort = (): void => stop(this.#cancelled(channel))
      const timer = setTimeout(
        () =>
          stop(
            headlessError(
              'timeout',
              `The AI profile did not answer within ${Math.round(this.#timeoutMs / 1000)} s.`,
              channel,
              AI_HEADLESS_ERROR.timeout,
            ),
          ),
        this.#timeoutMs,
      )
      signal?.addEventListener('abort', onAbort, { once: true })

      child.stdout?.on('data', (chunk: Buffer) => {
        if (failure !== null) return
        stdoutBytes += chunk.length
        if (stdoutBytes > this.#maxStdoutBytes) {
          stop(
            headlessError(
              'io',
              `The AI profile output exceeded ${this.#maxStdoutBytes} bytes.`,
              channel,
              AI_HEADLESS_ERROR.outputOverflow,
            ),
          )
          return
        }
        stdout.push(chunk)
      })
      child.stderr?.on('data', (chunk: Buffer) => {
        const joined = Buffer.concat([stderr, chunk])
        stderr = joined.subarray(Math.max(0, joined.length - HEADLESS_STDERR_TAIL_BYTES))
      })
      child.once('error', (error) => {
        finish(() => reject(failure ?? this.#spawnError(error, invocation, request)))
      })
      child.once('close', (code: number | null, closeSignal: NodeJS.Signals | null) => {
        finish(() => {
          if (failure !== null) {
            reject(failure)
            return
          }
          const output = Buffer.concat(stdout)
          // Only the bytes after the supervisor's marker are the CLI's stdout.
          const frame =
            invocation.marker === undefined ? null : Buffer.from(`${invocation.marker}\0`, 'utf8')
          const start = frame === null ? 0 : output.indexOf(frame)
          const exitFailure = this.#exitError(
            code,
            closeSignal,
            stderr,
            invocation,
            request,
            frame !== null && start >= 0,
          )
          if (exitFailure !== null) {
            reject(exitFailure)
            return
          }
          if (frame === null) {
            resolve(output.toString('utf8'))
            return
          }
          if (start < 0) {
            reject(
              headlessError(
                'unknown',
                'The remote shell did not start the AI profile command.',
                channel,
                AI_HEADLESS_ERROR.spawnFailed,
              ),
            )
            return
          }
          resolve(output.subarray(start + frame.length).toString('utf8'))
        })
      })
      if (signal?.aborted) onAbort()
    })
  }

  #exitError(
    code: number | null,
    closeSignal: NodeJS.Signals | null,
    stderr: Buffer,
    invocation: HeadlessInvocation,
    request: HeadlessRunRequest,
    started: boolean,
  ): AppError | null {
    const { channel } = request
    if (code === 0) return null
    const tail = stderr.toString('utf8').replace(/^\uFFFD+/u, '')
    if (invocation.transport === 'ssh' && code !== null) {
      // A dropped connection is an SSH error before and after the CLI started.
      const connection = sshFailure(code, tail)
      if (connection !== null) return new AppError(connection.code, connection.message, channel)
      if (!started && code === SSH_CD_FAILED_EXIT) {
        return new AppError(
          'not_found',
          'The remote directory does not exist or is not accessible.',
          channel,
        )
      }
    }
    // Before the marker, 127 is the supervisor's check of the remote PATH; after
    // it, the CLI started and its own exit status is reported as such.
    if (invocation.marker !== undefined && !started && code === COMMAND_NOT_FOUND_EXIT) {
      return this.#notFound(request.profile.executable, channel)
    }
    if (invocation.transport === 'wsl' && !started && isUnsupportedSetsid(tail)) {
      return headlessError(
        'unsupported',
        'The WSL distribution has a setsid without --fork and --wait (such as BusyBox). Install util-linux in the distribution to run headless AI profiles there.',
        channel,
        AI_HEADLESS_ERROR.spawnFailed,
      )
    }
    const message =
      code === null
        ? `The AI profile command was stopped by signal ${closeSignal ?? 'unknown'}.`
        : `The AI profile command exited with code ${code}.`
    return headlessError('unknown', message, channel, AI_HEADLESS_ERROR.exit, {
      // A run stopped by a signal has no exit code; the message names the signal.
      ...(code === null ? {} : { exitCode: String(code) }),
      ...(tail.trim() === '' ? {} : { stderrTail: tail }),
    })
  }

  #spawnError(
    error: unknown,
    invocation: HeadlessInvocation,
    request: HeadlessRunRequest,
  ): AppError {
    const code = (error as NodeJS.ErrnoException | null)?.code
    if (code === 'ENOENT') {
      if (invocation.transport === 'ssh') {
        return new AppError('unknown', SSH_CLIENT_MISSING_MESSAGE, request.channel)
      }
      return this.#notFound(request.profile.executable, request.channel)
    }
    return headlessError(
      'unknown',
      'Failed to start the AI profile command.',
      request.channel,
      AI_HEADLESS_ERROR.spawnFailed,
    )
  }

  #notFound(executable: string, channel: string): AppError {
    return headlessError(
      'not_found',
      `Executable "${executable}" was not found.`,
      channel,
      AI_HEADLESS_ERROR.executableNotFound,
    )
  }

  #cancelled(channel: string): AppError {
    return headlessError(
      'conflict',
      'The AI run was cancelled.',
      channel,
      AI_HEADLESS_ERROR.cancelled,
    )
  }
}

/** BusyBox and other minimal `setsid` builds reject the util-linux options the WSL run needs. */
function isUnsupportedSetsid(stderrTail: string): boolean {
  return /setsid:.*(unrecognized|invalid|illegal|unknown) option/i.test(stderrTail)
}

/** WSL form of the supervisor: its own session, so `kill -KILL 0` takes only this run. */
function wslSupervised(command: ShellSpec, marker: string): ShellSpec {
  const supervised = supervisedCommand(command, marker)
  return { file: 'setsid', args: ['--fork', '--wait', supervised.file, ...supervised.args] }
}
