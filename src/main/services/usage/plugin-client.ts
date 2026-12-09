import {
  type LegacyUserAdapterNotice,
  PLUGIN_STATUS_LABEL,
  type PluginCapability,
} from '@shared/contracts/plugins-contract'
import {
  parseUsageDocument,
  parseUsageRefreshableSubscriptions,
  parseUsageRefreshResult,
  USAGE_ERROR_CODES,
  USAGE_ID_PATTERN,
  USAGE_MAX_BYTES,
  USAGE_REMOVED_ADAPTER_IDS,
  type UsageAdapter,
  type UsageAdapterAction,
  type UsageErrorCode,
  type UsageRefreshResult,
  type UsageReportDocument,
} from '@shared/contracts/usage-contract'
import { AppError, isAppErrorCode } from '@shared/ipc-error'
import { scanLegacyUserAdapters } from '../plugins/legacy-adapters'
import { PluginRpcError } from '../plugins/plugin-connection'
import type {
  DomainInvokeOptions,
  DomainPluginDescriptor,
  UnavailableDomainPlugin,
} from '../plugins/plugin-service'

// Usage domain client (usage-quota spec, section "Usage adapters as plugins
// (NEKODE-211)"). Usage sources are plugins with the `usage` capability. The
// client lists them through the plugin system and sends `usage/read` or
// `usage/refresh` to the running plugin process; it never starts a plugin.
// Plugin text (JSON-RPC messages, stderr) never reaches an error message.

export const USAGE_CAPABILITY: PluginCapability = 'usage'
/** P6: the request deadline. */
export const USAGE_TIMEOUT_MS = 30_000
/** invokeDomain's own deadline; the client's 30 s timer always fires first. */
const INVOKE_BACKSTOP_MS = 1_000
const RPC_METHOD_NOT_FOUND = -32601
/** Manual-refresh capability exchanged in `params.capabilities` (PDH-13 partial contract). */
export const USAGE_PARTIAL_CAPABILITY = 'partial-refresh-v1'
const CANCELLED = 'Usage request was cancelled.'
const TIMED_OUT = 'Usage adapter timed out. Retry the account.'

export type UsageAdapterResult = UsageReportDocument & {
  /** Non-enumerable so the parsed document keeps its strict schema shape. */
  readonly refresh: UsageRefreshResult | null
  /**
   * Known subscriptions with a real refresh source (spec R1, U2); null when the plugin omitted
   * the field.
   */
  readonly refreshableSubscriptions: string[] | null
}

/** Selection options of a manual refresh (PDH-13, A7, U6). */
export interface UsageReadOptions {
  refreshSources?: string[]
  refreshSubscriptions?: string[]
}

/**
 * P5: the plugin is disabled or not running. No request was sent, so the usage service keeps the
 * account on its normal schedule: no backoff, no suspension, no retry deadline.
 */
export class UsagePluginUnavailableError extends AppError {
  constructor(message: string) {
    super('config', message)
    this.name = 'UsagePluginUnavailableError'
  }
}

/**
 * Spec L3: every available metric of a `refresh` result must be observed no earlier than the
 * start of the request, compared at whole-second precision. `unavailable` metrics are exempt.
 */
export function assertLiveRefresh(document: UsageReportDocument, startedAt: number): void {
  const start = Math.floor(startedAt / 1000)
  for (const report of document.reports)
    for (const metric of report.metrics) {
      if (metric.state !== 'available') continue
      if (!metric.observedAt || Math.floor(Date.parse(metric.observedAt) / 1000) < start)
        throw new AppError('protocol', 'Usage adapter did not return a live refresh.')
    }
}

/** The part of PluginService the domain uses (plugin-system spec, host API 3 rule 4). */
export interface UsagePluginHost {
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

/** The surface UsageService uses; tests replace it with a fake. */
export interface UsageSources {
  /** P2: valid usage plugins (bundled, then user, each by name), then invalid ones. */
  list(): UsageAdapter[]
  /** P9: `config` for an id no valid usage plugin provides, with a legacy notice when present. */
  missingError(adapterId: string): AppError
  /** P4-P7: one `usage/read` or `usage/refresh` request to the running plugin. */
  read(
    adapter: UsageAdapter,
    config: Record<string, string | boolean>,
    connectionId: string,
    signal: AbortSignal,
    action?: UsageAdapterAction,
    options?: UsageReadOptions,
  ): Promise<UsageAdapterResult>
}

export interface UsagePluginClientDeps {
  plugins: UsagePluginHost
  /** `<userData>`; its `usage-adapters` folder yields migration notices (P9). */
  userDataPath: string | null
  timeoutMs?: number
}

export class UsagePluginClient implements UsageSources {
  readonly #plugins: UsagePluginHost
  readonly #userDataPath: string | null
  readonly #timeoutMs: number

  constructor(deps: UsagePluginClientDeps) {
    this.#plugins = deps.plugins
    this.#userDataPath = deps.userDataPath
    this.#timeoutMs = deps.timeoutMs ?? USAGE_TIMEOUT_MS
  }

  list(): UsageAdapter[] {
    const valid = this.#plugins
      .listByCapability(USAGE_CAPABILITY)
      .flatMap((plugin) => (plugin.manifest.usage ? [usageAdapter(plugin)] : []))
      .sort((a, b) => Number(b.bundled === true) - Number(a.bundled === true) || byName(a, b))
    const unavailable = this.#plugins
      .unavailableByCapability(USAGE_CAPABILITY)
      .map(unavailableAdapter)
      .sort(byName)
    return [...valid, ...unavailable]
  }

  missingError(adapterId: string): AppError {
    const legacy = this.#legacyNotices().find((notice) => notice.id === adapterId)
    const notice = legacy === undefined ? '' : ` ${legacyMessage(legacy)}`
    return new AppError('config', `Usage plugin "${adapterId}" is not installed.${notice}`)
  }

  async read(
    adapter: UsageAdapter,
    config: Record<string, string | boolean>,
    connectionId: string,
    signal: AbortSignal,
    action: UsageAdapterAction = 'read',
    options: UsageReadOptions = {},
  ): Promise<UsageAdapterResult> {
    if (signal.aborted) throw new AppError('config', CANCELLED)
    const sources = options.refreshSources
    if (
      sources !== undefined &&
      (!Array.isArray(sources) ||
        sources.length === 0 ||
        sources.length > 20 ||
        sources.some(
          (id) => typeof id !== 'string' || !id.trim() || id.length > 256 || id.includes('\0'),
        ))
    )
      throw new AppError('validation_error', 'Invalid usage refresh source selection.')
    // Spec A7 and U6: subscription selection goes only to a plugin that declares it, and only
    // on refresh.
    const selection = options.refreshSubscriptions
    if (
      selection !== undefined &&
      (action !== 'refresh' ||
        !adapter.refreshOptions?.includes('subscriptions') ||
        !Array.isArray(selection) ||
        selection.length === 0 ||
        selection.length > 20 ||
        new Set(selection).size !== selection.length ||
        selection.some((id) => typeof id !== 'string' || !USAGE_ID_PATTERN.test(id)))
    )
      throw new AppError('validation_error', 'Invalid usage refresh subscription selection.')
    const plugin = this.#descriptor(adapter.id)
    if (plugin === null) throw this.missingError(adapter.id)
    // P5: a domain service never starts a plugin; disabled means no request at all.
    if (!plugin.enabled)
      throw new UsagePluginUnavailableError(
        `Usage plugin "${plugin.name}" is disabled. Enable it in Settings > Plugins.`,
      )
    // `starting` waits for initialize inside the request deadline.
    if (!plugin.running && plugin.status !== 'starting') throw notRunning(plugin)
    const method = action === 'refresh' ? 'usage/refresh' : 'usage/read'
    // P4: the former stdin request without `protocolVersion` and `action`. The PDH plugin
    // requires the partial capability before creating a quota operation.
    const params = {
      config,
      connectionId,
      ...(action === 'refresh' ? { capabilities: [USAGE_PARTIAL_CAPABILITY] } : {}),
      ...(action === 'refresh' && sources ? { refreshSources: sources } : {}),
      ...(action === 'refresh' && selection ? { refreshSubscriptions: selection } : {}),
    }
    const controller = new AbortController()
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      controller.abort()
    }, this.#timeoutMs)
    const cancel = () => controller.abort()
    signal.addEventListener('abort', cancel, { once: true })
    let result: unknown
    try {
      result = await this.#plugins.invokeDomain(adapter.id, USAGE_CAPABILITY, method, params, {
        signal: controller.signal,
        timeoutMs: this.#timeoutMs + INVOKE_BACKSTOP_MS,
      })
    } catch (error) {
      // P6: an aborted invokeDomain sent `$/cancelRequest` to the plugin, which keeps running.
      if (timedOut) throw new AppError('timeout', TIMED_OUT)
      if (signal.aborted) throw new AppError('config', CANCELLED)
      // A failed or stopped start never sent the request (P5).
      if (error instanceof AppError && error.code === 'conflict')
        throw notRunning(this.#descriptor(adapter.id) ?? plugin)
      throw failure(adapter, method, error)
    } finally {
      clearTimeout(timer)
      signal.removeEventListener('abort', cancel)
    }
    return usageResult(result)
  }

  #descriptor(adapterId: string): DomainPluginDescriptor | null {
    return (
      this.#plugins
        .listByCapability(USAGE_CAPABILITY)
        .find((plugin) => plugin.id === adapterId && plugin.manifest.usage !== undefined) ?? null
    )
  }

  #legacyNotices(): LegacyUserAdapterNotice[] {
    if (this.#userDataPath === null) return []
    return scanLegacyUserAdapters(this.#userDataPath).filter(
      (notice) => notice.domain === USAGE_CAPABILITY,
    )
  }
}

const byName = (a: UsageAdapter, b: UsageAdapter) => a.name.localeCompare(b.name)

/** P2: one valid usage plugin as the usage adapter list shows it. */
function usageAdapter(plugin: DomainPluginDescriptor): UsageAdapter {
  const section = plugin.manifest.usage
  if (section === undefined) throw new Error('A usage plugin has no usage section.')
  const bundled = plugin.source === 'bundled'
  const { command, args } = plugin.manifest.invocation
  const adapter: UsageAdapter = {
    id: plugin.id,
    name: plugin.name,
    protocolVersion: 3,
    // A bundled `node` plugin runs on the NeKode executable in Node mode (P12).
    invocation: { command: bundled && command === 'node' ? process.execPath : command, args },
    ...section,
    ...(plugin.manifest.description === undefined
      ? {}
      : { description: plugin.manifest.description }),
    directory: plugin.directory,
    ...(bundled ? { bundled: true } : {}),
    enabled: plugin.enabled,
    running: plugin.running,
  }
  // Spec L7: accounts of these ids are never collected, so no plugin may claim one.
  return USAGE_REMOVED_ADAPTER_IDS.includes(plugin.id)
    ? {
        ...adapter,
        error: 'This adapter id belongs to a removed NeKode service. Give it another id.',
      }
    : adapter
}

/** P2: an `Invalid` or `Incompatible` usage plugin, listed with its plugin status message. */
function unavailableAdapter(plugin: UnavailableDomainPlugin): UsageAdapter {
  return {
    id: plugin.id,
    name: plugin.name,
    protocolVersion: 3,
    invocation: { command: '', args: [] },
    sourceKind: 'api',
    capabilities: [],
    minimumRefreshSeconds: 60,
    configSchema: [],
    directory: plugin.directory,
    enabled: false,
    running: false,
    error: plugin.error,
  }
}

function notRunning(plugin: DomainPluginDescriptor): UsagePluginUnavailableError {
  return new UsagePluginUnavailableError(
    `Usage plugin "${plugin.name}" is not running (status: ${PLUGIN_STATUS_LABEL[plugin.status]}). Check it in Settings > Plugins.`,
  )
}

function legacyMessage(notice: LegacyUserAdapterNotice): string {
  return `Legacy usage adapter "${notice.name}" (${notice.directory}) no longer runs. ${notice.message}`
}

/**
 * P7: a usage error code in `error.data.code` surfaces with a fixed next action: the manifest
 * reason selected by `data.reason` for the same code, the manifest action for the code, or the
 * built-in one. Any other failure is `protocol`. The plugin's own text is never used.
 */
function failure(adapter: UsageAdapter, method: string, error: unknown): AppError {
  if (!(error instanceof PluginRpcError))
    return new AppError(
      'protocol',
      'Usage plugin stopped or broke the protocol during the request.',
    )
  const { rpc } = error
  if (rpc.code === RPC_METHOD_NOT_FOUND)
    return new AppError('protocol', `Usage plugin does not implement ${method}.`)
  const data = rpc.data
  const invalid = new AppError('protocol', 'Invalid usage plugin failure response.')
  if (typeof data !== 'object' || data === null || Array.isArray(data)) return invalid
  const { code, reason: reasonId, retryAfterSeconds } = data as Record<string, unknown>
  if (
    !USAGE_ERROR_CODES.includes(code as UsageErrorCode) ||
    !isAppErrorCode(code) ||
    (retryAfterSeconds !== undefined &&
      (typeof retryAfterSeconds !== 'number' ||
        !Number.isFinite(retryAfterSeconds) ||
        retryAfterSeconds < 0 ||
        retryAfterSeconds > 86_400))
  )
    return invalid
  const usageCode = code as UsageErrorCode
  const reason =
    typeof reasonId === 'string' &&
    adapter.errorReasons &&
    Object.hasOwn(adapter.errorReasons, reasonId)
      ? adapter.errorReasons[reasonId]
      : undefined
  const action =
    (reason?.code === usageCode ? reason.message : undefined) ??
    adapter.errorActions?.[usageCode] ??
    (usageCode === 'auth'
      ? 'Sign in with the CLI or account this adapter uses, then retry.'
      : usageCode === 'unsupported'
        ? 'Update the CLI or adapter to a supported version, then retry.'
        : 'Check the account and retry.')
  const typed = new AppError(usageCode, `Usage source ${usageCode}. ${action}`)
  Object.assign(typed, { retryAfterSeconds })
  return typed
}

/**
 * P4: the result `{ data, refresh?, refreshableSubscriptions? }` goes through the validation of
 * the former response; every failure is `protocol`.
 */
function usageResult(result: unknown): UsageAdapterResult {
  let size: number
  try {
    size = Buffer.byteLength(JSON.stringify(result) ?? '')
  } catch {
    throw new AppError('protocol', 'Usage plugin returned an invalid result.')
  }
  if (size > USAGE_MAX_BYTES)
    throw new AppError('protocol', 'Usage adapter response exceeds 1 MiB.')
  if (typeof result !== 'object' || result === null || Array.isArray(result))
    throw new AppError('protocol', 'Usage plugin returned an invalid result.')
  const response = result as Record<string, unknown>
  const document = asProtocol(() => parseUsageDocument(response.data, Date.now()))
  // A missing field is valid: plugins without `partial-refresh-v1` keep the plain result.
  const refresh =
    response.refresh === undefined
      ? null
      : asProtocol(() => parseUsageRefreshResult(response.refresh, document, Date.now()))
  let refreshableSubscriptions: string[] | null = null
  if (response.refreshableSubscriptions !== undefined) {
    try {
      refreshableSubscriptions = parseUsageRefreshableSubscriptions(
        response.refreshableSubscriptions,
      )
    } catch {
      throw new AppError('protocol', 'Invalid usage refreshable subscriptions.')
    }
    // U3: every listed subscription is declared by the report it belongs to.
    const declared = new Set(
      document.reports.flatMap((report) => report.subscriptions.map((s) => s.id)),
    )
    if (refreshableSubscriptions.some((id) => !declared.has(id)))
      throw new AppError(
        'protocol',
        'Usage adapter listed a refreshable subscription its report does not declare.',
      )
  }
  // Non-enumerable: `parseUsageDocument` still accepts the object and JSON export of the
  // document never carries attempt metadata.
  Object.defineProperty(document, 'refresh', {
    value: refresh,
    enumerable: false,
    configurable: true,
  })
  Object.defineProperty(document, 'refreshableSubscriptions', {
    value: refreshableSubscriptions,
    enumerable: false,
    configurable: true,
  })
  return document as UsageAdapterResult
}

/** U3-U5 and P7: an invalid document or refresh result is `protocol`; its message names the rule. */
function asProtocol<T>(parse: () => T): T {
  try {
    return parse()
  } catch (error) {
    throw new AppError(
      'protocol',
      error instanceof AppError ? error.message : 'Usage plugin returned an invalid result.',
    )
  }
}
