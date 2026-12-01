import type { ChildProcess } from 'node:child_process'
import { isEnvironmentValue } from './manifest'
import {
  type KillTreeFn,
  PLUGIN_EXIT_GRACE_MS,
  RpcRequestError,
  type SpawnFn,
} from './plugin-connection'

/** Spec rule 16. */
export const EXEC_STDOUT_MAX_BYTES = 1024 * 1024
export const EXEC_STDERR_MAX_BYTES = 64 * 1024
export const EXEC_MAX_CONCURRENT = 4
export const EXEC_MIN_TIMEOUT_MS = 1000
export const EXEC_MAX_TIMEOUT_MS = 60_000

/** JSON-RPC error codes for `host/exec` (`data.code` names the spec error). */
export const RPC_INVALID_PARAMS = -32602
export const RPC_METHOD_NOT_FOUND = -32601
export const RPC_EXEC_FAILED = -32000
export const RPC_TIMEOUT = -32001

export interface HostExecParams {
  environment: string
  command: string
  args: string[]
  timeoutMs: number
}

export interface HostExecResult {
  exitCode: number
  stdout: string
  stderr: string
}

export interface HostExecDeps {
  spawn: SpawnFn
  killTree: KillTreeFn
  platform: NodeJS.Platform
  /** Installed WSL distributions (Windows only). */
  listDistributions(): Promise<string[]>
}

export function execFailed(message: string, reason?: 'not_found'): RpcRequestError {
  return new RpcRequestError(RPC_EXEC_FAILED, message, {
    code: 'exec_failed',
    ...(reason ? { reason } : {}),
  })
}

/** Validates `host/exec` params or throws an invalid-params error. */
export function parseExecParams(raw: unknown): HostExecParams {
  const invalid = (rule: string) => new RpcRequestError(RPC_INVALID_PARAMS, `host/exec ${rule}`)
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw))
    throw invalid('params must be an object')
  const p = raw as Record<string, unknown>
  for (const key of Object.keys(p))
    if (!['environment', 'command', 'args', 'timeoutMs'].includes(key))
      throw invalid(`has unknown param "${key}"`)
  if (typeof p.environment !== 'string' || !isEnvironmentValue(p.environment))
    throw invalid('environment must be "local" or "wsl:<distribution>"')
  if (
    typeof p.command !== 'string' ||
    p.command.length === 0 ||
    p.command.length > 4096 ||
    p.command.includes('\0')
  )
    throw invalid('command must be a non-empty string')
  if (
    !Array.isArray(p.args) ||
    p.args.length > 1000 ||
    p.args.some((a) => typeof a !== 'string' || a.length > 32_768 || a.includes('\0'))
  )
    throw invalid('args must be an array of strings')
  if (
    typeof p.timeoutMs !== 'number' ||
    !Number.isInteger(p.timeoutMs) ||
    p.timeoutMs < EXEC_MIN_TIMEOUT_MS ||
    p.timeoutMs > EXEC_MAX_TIMEOUT_MS
  )
    throw invalid('timeoutMs must be an integer from 1000 to 60000')
  return {
    environment: p.environment,
    command: p.command,
    args: p.args as string[],
    timeoutMs: p.timeoutMs,
  }
}

/**
 * Argv for one `host/exec` call (spec rule 16): `local` runs the command
 * directly, `wsl:<d>` runs it through `wsl.exe --distribution <d> --exec`.
 */
export function execArgv(params: HostExecParams): { command: string; args: string[] } {
  if (params.environment === 'local') return { command: params.command, args: params.args }
  const distribution = params.environment.slice('wsl:'.length)
  return {
    command: 'wsl.exe',
    args: ['--distribution', distribution, '--exec', params.command, ...params.args],
  }
}

/**
 * Runs `host/exec` calls of one plugin: at most 4 at a time, the rest wait in
 * order. `dispose` kills running trees and fails queued calls (plugin exit).
 */
export class HostExecRunner {
  private running = 0
  private readonly queue: Array<{ start(): void; fail(error: Error): void }> = []
  private readonly children = new Set<ChildProcess>()
  private disposed = false

  constructor(private readonly deps: HostExecDeps) {}

  async run(params: HostExecParams): Promise<HostExecResult> {
    await this.slot()
    try {
      return await this.execute(params)
    } finally {
      this.running--
      this.queue.shift()?.start()
    }
  }

  dispose(): void {
    this.disposed = true
    for (const child of this.children) this.deps.killTree(child)
    this.children.clear()
    for (const waiter of this.queue.splice(0)) waiter.fail(execFailed('The plugin stopped.'))
  }

  private slot(): Promise<void> {
    if (this.disposed) return Promise.reject(execFailed('The plugin stopped.'))
    if (this.running < EXEC_MAX_CONCURRENT) {
      this.running++
      return Promise.resolve()
    }
    return new Promise((resolve, reject) => {
      this.queue.push({
        start: () => {
          this.running++
          resolve()
        },
        fail: reject,
      })
    })
  }

  private async execute(params: HostExecParams): Promise<HostExecResult> {
    if (params.environment !== 'local') {
      if (this.deps.platform !== 'win32')
        throw execFailed('WSL environments are available only when NeKode runs on Windows.')
      const distribution = params.environment.slice('wsl:'.length)
      let installed: string[]
      try {
        installed = await this.deps.listDistributions()
      } catch {
        throw execFailed('Unable to list WSL distributions. Check that WSL is installed.')
      }
      if (!installed.includes(distribution))
        throw execFailed(`WSL distribution "${distribution}" is not installed.`)
    }
    if (this.disposed) throw execFailed('The plugin stopped.')
    const { command, args } = execArgv(params)
    const env = { ...process.env }
    for (const key of Object.keys(env))
      if (key.toUpperCase() === 'ELECTRON_RUN_AS_NODE') delete env[key]
    return new Promise((resolve, reject) => {
      let child: ChildProcess
      try {
        child = this.deps.spawn(command, args, {
          env,
          shell: false,
          windowsHide: true,
          detached: process.platform !== 'win32',
          stdio: ['ignore', 'pipe', 'pipe'],
        })
      } catch (error) {
        reject(execFailed(`Cannot run ${params.command}: ${(error as Error).message}`))
        return
      }
      this.children.add(child)
      const stdout: Buffer[] = []
      const stderr: Buffer[] = []
      let stdoutBytes = 0
      let stderrBytes = 0
      let failure: Error | null = null
      let exitCode: number | null = null
      // A grandchild holding stdout or stderr open must not hang the call: after
      // the exit or kill, settle within the grace period and kill the tree.
      let grace: ReturnType<typeof setTimeout> | undefined
      const armGrace = () => {
        if (grace || settled) return
        grace = setTimeout(() => {
          settle(exitCode)
          this.deps.killTree(child)
        }, PLUGIN_EXIT_GRACE_MS)
      }
      const stop = (error: Error) => {
        if (failure) return
        failure = error
        this.deps.killTree(child)
        armGrace()
      }
      const timer = setTimeout(
        () =>
          stop(
            new RpcRequestError(
              RPC_TIMEOUT,
              `${params.command} did not finish in ${params.timeoutMs} ms.`,
              {
                code: 'timeout',
              },
            ),
          ),
        params.timeoutMs,
      )
      child.stdout?.on('data', (chunk: Buffer) => {
        stdoutBytes += chunk.length
        if (stdoutBytes > EXEC_STDOUT_MAX_BYTES) stop(execFailed('Command output exceeds 1 MiB.'))
        else stdout.push(chunk)
      })
      child.stderr?.on('data', (chunk: Buffer) => {
        stderrBytes += chunk.length
        if (stderrBytes > EXEC_STDERR_MAX_BYTES)
          stop(execFailed('Command error output exceeds 64 KiB.'))
        else stderr.push(chunk)
      })
      let settled = false
      const settle = (code: number | null, spawnError?: NodeJS.ErrnoException) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        clearTimeout(grace)
        this.children.delete(child)
        if (spawnError)
          return reject(
            spawnError.code === 'ENOENT'
              ? execFailed(`Command not found: ${params.command}`, 'not_found')
              : execFailed(
                  `Cannot run ${params.command}: ${spawnError.code ?? spawnError.message}`,
                ),
          )
        if (failure) return reject(failure)
        resolve({
          exitCode: code ?? -1,
          stdout: Buffer.concat(stdout).toString('utf8'),
          stderr: Buffer.concat(stderr).toString('utf8'),
        })
      }
      child.once('error', (error: NodeJS.ErrnoException) => settle(null, error))
      child.once('exit', (code) => {
        exitCode = code
        armGrace()
      })
      child.once('close', (code) => settle(code))
    })
  }
}
