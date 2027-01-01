import {
  type LegacyUserAdapterNotice,
  PLUGIN_STATUS_LABEL,
  type PluginCapability,
} from '@shared/contracts/plugins-contract'
import { type KanbanAdapterInfo, LOCAL_FILE_ADAPTER_ID } from '@shared/ipc-contract'
import { AppError } from '@shared/ipc-error'
import { scanLegacyUserAdapters } from '../plugins/legacy-adapters'
import { PluginRpcError } from '../plugins/plugin-connection'
import type {
  DomainInvokeOptions,
  DomainPluginDescriptor,
  UnavailableDomainPlugin,
} from '../plugins/plugin-service'
import { KanbanProtocolError } from './adapter-protocol'

// Kanban domain client (spec kanban-adapter-interface, section "Kanban
// adapters as plugins (NEKODE-210)"). Kanban sources are plugins with the
// `kanban` capability. The client lists them through the plugin system and
// sends `kanban/<action>` to the running plugin process; it never starts a
// plugin. Every failure is an AppError on the `kanban:<action>` channel.

export const KANBAN_CAPABILITY: PluginCapability = 'kanban'
export const KANBAN_TIMEOUT_MS = 30_000
/** invokeDomain's own deadline; the client's 30 s timer always fires first. */
const INVOKE_BACKSTOP_MS = 1_000
const RPC_METHOD_NOT_FOUND = -32601

/** Codes a plugin may report in `error.data.code` (Behaviour 7). */
const PLUGIN_CODES = ['auth', 'network', 'notFound', 'config', 'internal', 'rate_limited'] as const
type PluginCode = (typeof PLUGIN_CODES)[number]

export type KanbanAction =
  | 'test'
  | 'listStates'
  | 'listItems'
  | 'getItem'
  | 'getLaunchItem'
  | 'createItem'
  | 'updateItem'
  | 'listComments'

/** Params of every `kanban/<action>` request (Behaviour 4). */
export interface KanbanPluginRequest {
  config: Record<string, string>
  project: { root: string }
  params: Record<string, unknown>
}

/** One discovered Kanban plugin with the parts the Kanban service needs. */
export interface KanbanPluginSource {
  info: KanbanAdapterInfo
  /** Plugin directory; `agentSkill` resolves against it. */
  directory: string
  agentSkill?: string
  requiresProjectDirectory?: true
  launchItem?: true
}

/** The part of PluginService the domain uses (plugin-system spec, host API 3 rule 4). */
export interface KanbanPluginHost {
  listByCapability(capability: PluginCapability): DomainPluginDescriptor[]
  unavailableByCapability(capability: PluginCapability): UnavailableDomainPlugin[]
  invokeDomain<T = unknown>(
    pluginId: string,
    capability: PluginCapability,
    method: string,
    params: unknown,
    options?: DomainInvokeOptions,
  ): Promise<T>
}

/** The surface KanbanService uses; tests replace it with a fake. */
export interface KanbanSources {
  list(): KanbanPluginSource[]
  find(adapterId: string): KanbanPluginSource | null
  /** `not_found` for an id no `kanban` plugin provides (Behaviour 8). */
  missingError(adapterId: string, channel: string): AppError
  /** Resolves the raw result; the caller normalizes it. */
  invoke(adapterId: string, action: KanbanAction, request: KanbanPluginRequest): Promise<unknown>
}

export interface KanbanPluginClientDeps {
  plugins: KanbanPluginHost
  /** `<userData>`; its `kanban-adapters` folder yields migration notices (Behaviour 8). */
  userDataPath: string | null
  timeoutMs?: number
  log?: (message: string) => void
}

export class KanbanPluginClient implements KanbanSources {
  readonly #plugins: KanbanPluginHost
  readonly #userDataPath: string | null
  readonly #timeoutMs: number
  readonly #log: (message: string) => void
  /** Notices of the previous `list()`; a notice is logged when it first appears. */
  #shownNotices = new Set<string>()

  constructor(deps: KanbanPluginClientDeps) {
    this.#plugins = deps.plugins
    this.#userDataPath = deps.userDataPath
    this.#timeoutMs = deps.timeoutMs ?? KANBAN_TIMEOUT_MS
    this.#log = deps.log ?? ((message) => console.warn(`[kanban] ${message}`))
  }

  /**
   * Plugins with status `ok` declaring `kanban`, bundled first, then user
   * plugins, each by name (Behaviour 2). The reserved `local-file` id, invalid
   * or incompatible `kanban` plugins and legacy adapters go to the main log,
   * each once while it persists: repeated lists (every binding refresh reads
   * the capabilities) do not log it again.
   */
  list(): KanbanPluginSource[] {
    const sources: KanbanPluginSource[] = []
    const notices: string[] = []
    for (const plugin of this.#descriptors()) {
      if (plugin.id === LOCAL_FILE_ADAPTER_ID) {
        notices.push(
          `Plugin in "${plugin.directory}" uses the reserved id "${LOCAL_FILE_ADAPTER_ID}"; skipped.`,
        )
        continue
      }
      sources.push(pluginSource(plugin))
    }
    for (const plugin of this.#plugins.unavailableByCapability(KANBAN_CAPABILITY)) {
      notices.push(
        `Kanban plugin "${plugin.name}" (${plugin.directory}) is ${PLUGIN_STATUS_LABEL[plugin.status]}: ${plugin.error}`,
      )
    }
    for (const notice of this.#legacyNotices()) notices.push(legacyMessage(notice))
    for (const notice of notices) {
      if (!this.#shownNotices.has(notice)) this.#log(notice)
    }
    this.#shownNotices = new Set(notices)
    return sources.sort(
      (a, b) =>
        Number(b.info.bundled === true) - Number(a.info.bundled === true) ||
        a.info.name.localeCompare(b.info.name),
    )
  }

  find(adapterId: string): KanbanPluginSource | null {
    if (adapterId === LOCAL_FILE_ADAPTER_ID) return null
    const plugin = this.#descriptor(adapterId)
    return plugin === null ? null : pluginSource(plugin)
  }

  missingError(adapterId: string, channel: string): AppError {
    const legacy = this.#legacyNotices().find((notice) => notice.id === adapterId)
    const notice = legacy === undefined ? '' : ` ${legacyMessage(legacy)}`
    return new AppError(
      'not_found',
      `Kanban plugin "${adapterId}" is not installed.${notice}`,
      channel,
    )
  }

  /**
   * Sends one `kanban/<action>` request to the running plugin (Behaviour 4-8).
   * Rejects with an AppError whose message names the plugin and the action.
   */
  async invoke(
    adapterId: string,
    action: KanbanAction,
    request: KanbanPluginRequest,
  ): Promise<unknown> {
    const channel = `kanban:${action}`
    const label = `Kanban plugin "${adapterId}" (${action})`
    const plugin = adapterId === LOCAL_FILE_ADAPTER_ID ? null : this.#descriptor(adapterId)
    if (plugin === null) throw this.missingError(adapterId, channel)
    // A domain service never starts a plugin: disabled means no request at all.
    if (!plugin.enabled) {
      throw new AppError(
        'validation',
        `Kanban plugin "${plugin.name}" is disabled. Enable it in Settings > Plugins.`,
        channel,
      )
    }
    // `starting` waits for initialize inside the request deadline.
    if (!plugin.running && plugin.status !== 'starting') throw notRunning(plugin, label, channel)

    const controller = new AbortController()
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      controller.abort()
    }, this.#timeoutMs)
    try {
      return await this.#plugins.invokeDomain(
        adapterId,
        KANBAN_CAPABILITY,
        `kanban/${action}`,
        request,
        {
          signal: controller.signal,
          timeoutMs: this.#timeoutMs + INVOKE_BACKSTOP_MS,
        },
      )
    } catch (error) {
      if (timedOut) {
        throw new AppError('timeout', `${label}: timed out after ${this.#timeoutMs} ms`, channel)
      }
      // A failed or stopped start names the plugin and its current status.
      if (error instanceof AppError && error.code === 'conflict') {
        throw notRunning(this.#descriptor(adapterId) ?? plugin, label, channel)
      }
      throw mapInvokeError(adapterId, action, error)
    } finally {
      clearTimeout(timer)
    }
  }

  #descriptors(): DomainPluginDescriptor[] {
    return this.#plugins.listByCapability(KANBAN_CAPABILITY)
  }

  #descriptor(adapterId: string): DomainPluginDescriptor | null {
    return this.#descriptors().find((plugin) => plugin.id === adapterId) ?? null
  }

  #legacyNotices(): LegacyUserAdapterNotice[] {
    if (this.#userDataPath === null) return []
    return scanLegacyUserAdapters(this.#userDataPath).filter(
      (notice) => notice.domain === KANBAN_CAPABILITY,
    )
  }
}

function pluginSource(plugin: DomainPluginDescriptor): KanbanPluginSource {
  const section = plugin.manifest.kanban
  return {
    info: {
      id: plugin.id,
      name: plugin.name,
      configSchema: section?.configSchema ?? [],
      enabled: plugin.enabled,
      running: plugin.running,
      ...(plugin.source === 'bundled' ? { bundled: true as const } : {}),
      ...(section?.subtasks === true ? { subtasks: true as const } : {}),
    },
    directory: plugin.directory,
    ...(section?.agentSkill === undefined ? {} : { agentSkill: section.agentSkill }),
    ...(section?.requiresProjectDirectory === true
      ? { requiresProjectDirectory: true as const }
      : {}),
    ...(section?.launchItem === true ? { launchItem: true as const } : {}),
  }
}

function notRunning(plugin: DomainPluginDescriptor, label: string, channel: string): AppError {
  return new AppError(
    'conflict',
    `${label}: plugin "${plugin.name}" is not running (status: ${PLUGIN_STATUS_LABEL[plugin.status]}). Check it in Settings > Plugins.`,
    channel,
  )
}

function legacyMessage(notice: LegacyUserAdapterNotice): string {
  return `Legacy Kanban adapter "${notice.name}" (${notice.directory}) no longer runs. ${notice.message}`
}

/** Maps a failed invokeDomain call to a contract code (Behaviour 5-7). */
function mapInvokeError(adapterId: string, action: KanbanAction, error: unknown): Error {
  const channel = `kanban:${action}`
  const label = `Kanban plugin "${adapterId}" (${action})`
  if (error instanceof PluginRpcError) {
    const { rpc } = error
    if (rpc.code === RPC_METHOD_NOT_FOUND) {
      return new AppError(
        'protocol',
        `${label}: the plugin does not implement kanban/${action}`,
        channel,
      )
    }
    const data =
      typeof rpc.data === 'object' && rpc.data !== null
        ? (rpc.data as { code?: unknown; retryAt?: unknown })
        : undefined
    const code = data?.code
    const mapped: PluginCode = PLUGIN_CODES.includes(code as PluginCode)
      ? (code as PluginCode)
      : 'internal'
    const retryAt = data?.retryAt
    if (
      mapped === 'rate_limited' &&
      typeof retryAt === 'number' &&
      Number.isSafeInteger(retryAt) &&
      retryAt * 1000 > Date.now() &&
      retryAt <= 253_402_300_799
    ) {
      return new AppError(mapped, `${label}: ${rpc.message}`, channel, undefined, undefined, {
        retryAt: String(retryAt),
      })
    }
    return new AppError(mapped, `${label}: ${rpc.message}`, channel)
  }
  if (error instanceof AppError) {
    switch (error.code) {
      case 'timeout':
        return new AppError('timeout', `${label}: ${error.message}`, channel)
      case 'not_found':
        return new AppError('not_found', `Kanban plugin "${adapterId}" is not installed.`, channel)
      case 'protocol':
        // The process closed or broke the protocol while the request was open.
        return new AppError('protocol', `${label}: ${error.message}`, channel)
      default:
        return new AppError(error.code, `${label}: ${error.message}`, channel)
    }
  }
  return error instanceof Error ? error : new Error(String(error))
}

/** Normalization failure of a plugin result (Behaviour 7): `protocol` naming plugin and action. */
export function normalizationError(
  adapterId: string,
  action: KanbanAction,
  error: unknown,
): unknown {
  if (!(error instanceof KanbanProtocolError)) return error
  return new AppError(
    'protocol',
    `Kanban plugin "${adapterId}" (${action}): ${error.message}`,
    `kanban:${action}`,
  )
}
