import {
  type LegacyUserAdapterNotice,
  PLUGIN_STATUS_LABEL,
  type PluginCapability,
  type PluginsChangedEvent,
} from '@shared/contracts/plugins-contract'
import type {
  TaskProgressAdapterInfo,
  TaskProgressAdapterList,
  TaskProgressEnvironment,
  TaskProgressErrorCode,
} from '@shared/ipc-contract'
import { AppError } from '@shared/ipc-error'
import { scanLegacyUserAdapters } from '../plugins/legacy-adapters'
import { PluginRpcError } from '../plugins/plugin-connection'
import type {
  DomainInvokeOptions,
  DomainPluginDescriptor,
  UnavailableDomainPlugin,
} from '../plugins/plugin-service'

// Task-progress domain client (spec task-progress-adapters Behaviour 1-6b).
// Adapters are plugins with the `task-progress` capability. The client lists
// them through the plugin system and sends `taskProgress/test` and
// `taskProgress/snapshot` to the running plugin process; it never starts a
// plugin (decision 2026-12-08). Every failure becomes a typed error whose
// message names the adapter id and the action.

export const TASK_PROGRESS_CAPABILITY: PluginCapability = 'task-progress'
export const TASK_PROGRESS_TIMEOUT_MS = 15_000
/** invokeDomain's own deadline; the client's 15 s timer always fires first. */
const INVOKE_BACKSTOP_MS = 1_000
const RPC_METHOD_NOT_FOUND = -32601

const METHOD = {
  test: 'taskProgress/test',
  snapshot: 'taskProgress/snapshot',
} as const

/** Codes a plugin may report in `error.data.code` (spec Behaviour 6). */
const PLUGIN_CODES: readonly TaskProgressErrorCode[] = [
  'config',
  'runtime',
  'unsupported_source',
  'transient',
  'internal',
  'protocol',
]

export type TaskProgressAction = 'test' | 'snapshot'

export interface TaskProgressProjectContext {
  /** Host path of the project (a UNC path for WSL projects). */
  root: string
  environment: TaskProgressEnvironment
  distribution?: string
  linuxRoot?: string
}

/** Parameters of both methods (spec Behaviour 4). */
export interface TaskProgressParams {
  config: Record<string, string>
  project: TaskProgressProjectContext
}

/** Typed failure of one request; the message names the adapter and action. */
export class TaskProgressAdapterError extends Error {
  readonly code: TaskProgressErrorCode

  constructor(code: TaskProgressErrorCode, message: string) {
    super(message)
    this.name = 'TaskProgressAdapterError'
    this.code = code
  }
}

/**
 * The caller aborted the request (binding change, unobserve, project removal,
 * app quit, plugin disabled). `$/cancelRequest` went to the plugin; the result
 * is discarded, so this never becomes a visible state.
 */
export class TaskProgressCancelledError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'TaskProgressCancelledError'
  }
}

/** The part of PluginService the domain uses (plugin-system spec, host API 3 rule 4). */
export interface TaskProgressPluginHost {
  listByCapability(capability: PluginCapability): DomainPluginDescriptor[]
  unavailableByCapability(capability: PluginCapability): UnavailableDomainPlugin[]
  invokeDomain<T = unknown>(
    pluginId: string,
    capability: PluginCapability,
    method: string,
    params: unknown,
    options?: DomainInvokeOptions,
  ): Promise<T>
  onChanged(callback: (event: PluginsChangedEvent) => void): () => void
}

export interface TaskProgressPluginClientDeps {
  plugins: TaskProgressPluginHost
  /** `<userData>`; its `task-progress-adapters` folder yields migration notices (Behaviour 6a). */
  userDataPath: string | null
  timeoutMs?: number
}

/** A task-progress plugin changed state; `available` is false when it is gone or disabled. */
export interface TaskProgressPluginChange {
  pluginId: string
  available: boolean
}

export class TaskProgressPluginClient {
  readonly #plugins: TaskProgressPluginHost
  readonly #userDataPath: string | null
  readonly #timeoutMs: number

  constructor(deps: TaskProgressPluginClientDeps) {
    this.#plugins = deps.plugins
    this.#userDataPath = deps.userDataPath
    this.#timeoutMs = deps.timeoutMs ?? TASK_PROGRESS_TIMEOUT_MS
  }

  /** Bundled first, then user plugins, each by name; notices in `warnings` (Behaviour 1). */
  list(): TaskProgressAdapterList {
    const adapters = this.#plugins
      .listByCapability(TASK_PROGRESS_CAPABILITY)
      .map(adapterInfo)
      .sort(
        (a, b) =>
          Number(b.bundled === true) - Number(a.bundled === true) || a.name.localeCompare(b.name),
      )
    const warnings = [
      ...this.#legacyNotices().map(legacyMessage),
      ...this.#plugins.unavailableByCapability(TASK_PROGRESS_CAPABILITY).map(unavailableMessage),
    ]
    return { adapters, warnings }
  }

  find(adapterId: string): TaskProgressAdapterInfo | null {
    const plugin = this.#descriptor(adapterId)
    return plugin === null ? null : adapterInfo(plugin)
  }

  /** Why an id is missing: the migration notice for a legacy adapter id (Behaviour 6a). */
  missingDetail(adapterId: string): string {
    const legacy = this.#legacyNotices().find((notice) => notice.id === adapterId)
    return legacy === undefined ? 'not installed as a task progress plugin.' : legacyMessage(legacy)
  }

  /**
   * Sends one request to the running plugin (Behaviour 3-6). Resolves the
   * result object; rejects with TaskProgressAdapterError, or
   * TaskProgressCancelledError after `signal` aborts.
   */
  async invoke(
    adapterId: string,
    action: TaskProgressAction,
    params: TaskProgressParams,
    signal: AbortSignal,
  ): Promise<Record<string, unknown>> {
    const label = `Adapter "${adapterId}" (${action})`
    if (signal.aborted) throw new TaskProgressCancelledError(`${label}: cancelled before start`)
    const plugin = this.#descriptor(adapterId)
    if (plugin === null) {
      throw new TaskProgressAdapterError(
        'adapter_missing',
        `${label}: ${this.missingDetail(adapterId)}`,
      )
    }
    // A domain service never starts a plugin: disabled means no request at all.
    if (!plugin.enabled) {
      throw new TaskProgressAdapterError(
        'plugin_disabled',
        `${label}: Enable "${plugin.name}" in Settings > Plugins.`,
      )
    }
    // `starting` waits for initialize inside the request deadline.
    if (!plugin.running && plugin.status !== 'starting') {
      throw new TaskProgressAdapterError(
        'plugin_unavailable',
        `${label}: plugin "${plugin.name}" is not running (status: ${PLUGIN_STATUS_LABEL[plugin.status]}). Check it in Settings > Plugins.`,
      )
    }

    const controller = new AbortController()
    let timedOut = false
    const onAbort = () => controller.abort()
    signal.addEventListener('abort', onAbort, { once: true })
    const timer = setTimeout(() => {
      timedOut = true
      controller.abort()
    }, this.#timeoutMs)
    let result: unknown
    try {
      result = await this.#plugins.invokeDomain(
        adapterId,
        TASK_PROGRESS_CAPABILITY,
        METHOD[action],
        params,
        { signal: controller.signal, timeoutMs: this.#timeoutMs + INVOKE_BACKSTOP_MS },
      )
    } catch (error) {
      if (timedOut) {
        throw new TaskProgressAdapterError(
          'timeout',
          `${label}: timed out after ${this.#timeoutMs} ms`,
        )
      }
      if (signal.aborted) throw new TaskProgressCancelledError(`${label}: cancelled`)
      // A failed or stopped start (`conflict`) names the plugin and its current status.
      if (error instanceof AppError && error.code === 'conflict') {
        const current = this.#descriptor(adapterId) ?? plugin
        const prefix = `Plugin "${adapterId}" `
        const reason = (
          error.message.startsWith(prefix) ? error.message.slice(prefix.length) : error.message
        ).replace(/\.$/, '')
        throw new TaskProgressAdapterError(
          'plugin_unavailable',
          `${label}: plugin "${current.name}" ${reason} (status: ${PLUGIN_STATUS_LABEL[current.status]}). Check it in Settings > Plugins.`,
        )
      }
      throw mapInvokeError(label, METHOD[action], error)
    } finally {
      clearTimeout(timer)
      signal.removeEventListener('abort', onAbort)
    }
    if (typeof result !== 'object' || result === null || Array.isArray(result)) {
      throw new TaskProgressAdapterError('protocol', `${label}: result must be a JSON object`)
    }
    return result as Record<string, unknown>
  }

  /**
   * Plugin state changes (Behaviour 6b): enablement, running state, status,
   * install, removal, reload. Reports only plugins whose state differs from
   * the last event, so view or stderr updates of an unchanged plugin never
   * trigger reads (no loop on a `Crashed` plugin).
   */
  onStateChanged(listener: (change: TaskProgressPluginChange) => void): () => void {
    let previous = this.#stateKeys()
    return this.#plugins.onChanged(() => {
      const next = this.#stateKeys()
      const changed = new Set<string>()
      for (const [id, key] of next) if (previous.get(id)?.key !== key.key) changed.add(id)
      for (const id of previous.keys()) if (!next.has(id)) changed.add(id)
      previous = next
      for (const pluginId of changed) {
        listener({ pluginId, available: next.get(pluginId)?.enabled === true })
      }
    })
  }

  #stateKeys(): Map<string, { key: string; enabled: boolean }> {
    const keys = new Map<string, { key: string; enabled: boolean }>()
    for (const plugin of this.#plugins.listByCapability(TASK_PROGRESS_CAPABILITY)) {
      keys.set(plugin.id, {
        enabled: plugin.enabled,
        key: JSON.stringify([
          plugin.status,
          plugin.enabled,
          plugin.running,
          plugin.source,
          plugin.directory,
          plugin.version,
          plugin.manifest.taskProgress ?? null,
        ]),
      })
    }
    return keys
  }

  #descriptor(adapterId: string): DomainPluginDescriptor | null {
    return (
      this.#plugins
        .listByCapability(TASK_PROGRESS_CAPABILITY)
        .find((plugin) => plugin.id === adapterId) ?? null
    )
  }

  #legacyNotices(): LegacyUserAdapterNotice[] {
    if (this.#userDataPath === null) return []
    return scanLegacyUserAdapters(this.#userDataPath).filter(
      (notice) => notice.domain === TASK_PROGRESS_CAPABILITY,
    )
  }
}

function adapterInfo(plugin: DomainPluginDescriptor): TaskProgressAdapterInfo {
  const section = plugin.manifest.taskProgress
  return {
    id: plugin.id,
    name: plugin.name,
    ...(plugin.source === 'bundled' ? { bundled: true as const } : {}),
    environments: section?.environments ?? ['local'],
    configSchema: section?.configSchema ?? [],
    enabled: plugin.enabled,
    running: plugin.running,
  }
}

function legacyMessage(notice: LegacyUserAdapterNotice): string {
  return `Legacy task progress adapter "${notice.name}" (${notice.directory}) no longer runs. ${notice.message}`
}

function unavailableMessage(plugin: UnavailableDomainPlugin): string {
  return `Task progress plugin "${plugin.name}" (${plugin.directory}) is ${PLUGIN_STATUS_LABEL[plugin.status]}: ${plugin.error}`
}

/** Maps a failed invokeDomain call to a contract code (spec Behaviour 3, 6, Errors). */
function mapInvokeError(label: string, method: string, error: unknown): Error {
  if (error instanceof PluginRpcError) {
    const { rpc } = error
    if (rpc.code === RPC_METHOD_NOT_FOUND) {
      return new TaskProgressAdapterError(
        'protocol',
        `${label}: the plugin does not implement ${method}`,
      )
    }
    const code = (rpc.data as { code?: unknown } | null | undefined)?.code
    if (
      typeof rpc.data === 'object' &&
      rpc.data !== null &&
      PLUGIN_CODES.includes(code as TaskProgressErrorCode)
    ) {
      return new TaskProgressAdapterError(code as TaskProgressErrorCode, `${label}: ${rpc.message}`)
    }
    return new TaskProgressAdapterError(
      'protocol',
      `${label}: error without a valid data.code (${PLUGIN_CODES.join('|')}): ${rpc.message}`,
    )
  }
  if (error instanceof AppError) {
    switch (error.code) {
      case 'timeout':
        return new TaskProgressAdapterError('timeout', `${label}: ${error.message}`)
      case 'protocol':
        // The process closed or broke the protocol while the request was open.
        return new TaskProgressAdapterError('protocol', `${label}: ${error.message}`)
      case 'not_found':
        return new TaskProgressAdapterError(
          'adapter_missing',
          `${label}: not installed as a task progress plugin.`,
        )
      default:
        // `validation`, `unsupported` (`conflict` is mapped in invoke with the plugin status).
        return new TaskProgressAdapterError('plugin_unavailable', `${label}: ${error.message}`)
    }
  }
  return error instanceof Error ? error : new Error(String(error))
}
