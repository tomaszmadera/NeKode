import {
  actionCommand,
  type Container,
  configError,
  containersView,
  type DockerConfig,
  parseConfig,
  parsePs,
  psArgs,
  REASON_CLI_MISSING,
  shortReason,
  unavailableReason,
  unavailableView,
  type View,
} from './docker'

export interface ExecResult {
  exitCode: number
  stdout: string
  stderr: string
}

/** A JSON-RPC error answer from NeKode to `host/exec`. */
export class HostError extends Error {
  constructor(
    message: string,
    readonly code: number,
    readonly data?: { code?: string; reason?: string },
  ) {
    super(message)
  }
}

export interface PluginHost {
  exec(params: {
    environment: string
    command: string
    args: string[]
    timeoutMs: number
  }): Promise<ExecResult>
  publish(view: View): void
  statusError(message: string | null): void
}

export interface Timers {
  setTimeout(callback: () => void, ms: number): unknown
  clearTimeout(handle: unknown): void
}

const READ_TIMEOUT_MS = 30_000
const ACTION_TIMEOUT_MS = 50_000

/**
 * Docker plugin state (spec rules 29-33): reads `docker ps` every
 * `refreshSeconds` while visible, one read at a time, and runs container
 * actions through `host/exec`.
 */
export class DockerPlugin {
  private config: DockerConfig = parseConfig({})
  private visible = false
  private started = false
  private reading = false
  private rerun = false
  private timer: unknown = null
  private containers: Container[] | null = null
  private stopped = false

  constructor(
    private readonly host: PluginHost,
    private readonly timers: Timers = {
      setTimeout: (callback, ms) => setTimeout(callback, ms),
      clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
    },
  ) {}

  initialize(config: unknown, visible: boolean): void {
    this.config = parseConfig(config)
    this.visible = visible
  }

  /** After the host's `initialized` notification. */
  start(): void {
    this.started = true
    this.applyConfig()
  }

  setConfig(config: unknown): void {
    this.config = parseConfig(config)
    if (this.started) this.applyConfig()
  }

  setVisible(visible: boolean): void {
    if (visible === this.visible) return
    this.visible = visible
    if (!this.started) return
    if (visible) this.read()
    else this.cancelTimer()
  }

  shutdown(): void {
    this.stopped = true
    this.cancelTimer()
  }

  async invoke(actionId: string, targetId: string): Promise<void> {
    const problem = configError(this.config)
    if (problem) throw new Error(problem)
    const args = actionCommand(actionId, targetId, this.containers ?? [], this.config)
    let result: ExecResult
    try {
      result = await this.host.exec({
        environment: this.config.source,
        command: 'docker',
        args,
        timeoutMs: ACTION_TIMEOUT_MS,
      })
    } catch (error) {
      throw new Error(
        shortReason(error instanceof Error ? error.message : String(error), 'Docker failed.'),
      )
    }
    if (result.exitCode !== 0)
      throw new Error(shortReason(result.stderr, `docker ${args.join(' ')} failed.`))
    // Spec rule 32: a successful action triggers an immediate read.
    this.read()
  }

  private applyConfig(): void {
    this.cancelTimer()
    const problem = configError(this.config)
    this.host.statusError(problem)
    if (problem) {
      // Spec rule 29: no containers are read until the configuration is fixed.
      this.containers = null
      this.host.publish({
        summary: { text: 'Docker', tone: 'error' },
        notice: { text: problem, tone: 'error' },
        sections: [],
      })
      return
    }
    if (this.containers) this.host.publish(containersView(this.containers, this.config))
    if (this.visible) this.read()
  }

  private cancelTimer(): void {
    if (this.timer !== null) this.timers.clearTimeout(this.timer)
    this.timer = null
  }

  private schedule(): void {
    this.cancelTimer()
    if (!this.visible || this.stopped || configError(this.config)) return
    this.timer = this.timers.setTimeout(() => {
      this.timer = null
      this.read()
    }, this.config.refreshSeconds * 1000)
  }

  /** One read at a time; a request during a read runs once it ends (spec rule 30). */
  private read(): void {
    if (this.stopped || configError(this.config)) return
    if (this.reading) {
      this.rerun = true
      return
    }
    this.cancelTimer()
    this.reading = true
    const config = this.config
    void this.readOnce(config).finally(() => {
      this.reading = false
      if (this.stopped) return
      if (this.rerun) {
        this.rerun = false
        this.read()
      } else this.schedule()
    })
  }

  private async readOnce(config: DockerConfig): Promise<void> {
    let result: ExecResult
    try {
      result = await this.host.exec({
        environment: config.source,
        command: 'docker',
        args: psArgs(config),
        timeoutMs: READ_TIMEOUT_MS,
      })
    } catch (error) {
      if (error instanceof HostError && error.data?.reason === 'not_found')
        return this.unavailable(REASON_CLI_MISSING)
      const reason =
        error instanceof HostError && error.data?.code === 'timeout'
          ? 'timeout'
          : error instanceof Error
            ? error.message
            : String(error)
      return this.failed(reason)
    }
    if (config !== this.config) return
    if (result.exitCode !== 0) {
      const reason = unavailableReason(result.stderr)
      if (reason) return this.unavailable(reason)
      return this.failed(
        shortReason(result.stderr, `docker exited with code ${result.exitCode}`, 150),
      )
    }
    try {
      this.containers = parsePs(result.stdout)
    } catch (error) {
      return this.failed(`unreadable docker ps output (${(error as Error).message})`)
    }
    this.host.publish(containersView(this.containers, config))
  }

  private unavailable(reason: string): void {
    this.containers = null
    this.host.publish(unavailableView(reason))
  }

  /** Spec rule 33: any other failure keeps the last list with a warning notice. */
  private failed(reason: string): void {
    const notice = {
      text: shortReason(`Last refresh failed: ${reason}`, 'Last refresh failed.'),
      tone: 'warning' as const,
    }
    if (this.containers) this.host.publish(containersView(this.containers, this.config, notice))
    else this.host.publish({ summary: { text: 'Docker', tone: 'neutral' }, notice, sections: [] })
  }
}
