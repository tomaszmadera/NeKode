import { randomUUID } from 'node:crypto'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { dirname, isAbsolute, join, parse, resolve } from 'node:path'
import {
  parseUsageDocument,
  parseUsageRefreshableSubscriptions,
  parseUsageRefreshResult,
  parseUsageSettings,
  USAGE_ENABLED_KEY,
  USAGE_MAX_BYTES,
  USAGE_REMOVED_ADAPTER_IDS,
  USAGE_REMOVED_ADAPTER_MESSAGE,
  USAGE_STATE_KEY,
  type UsageAdapter,
  type UsageAdapterAction,
  type UsageConnection,
  type UsageConnectionSnapshot,
  type UsageFailure,
  type UsageMetric,
  type UsagePin,
  type UsageRefreshRequest,
  type UsageRefreshResult,
  type UsageRefreshSkip,
  type UsageRefreshSourceResult,
  type UsageRefreshWindowResult,
  type UsageReport,
  type UsageReportDocument,
  type UsageReportSubscription,
  type UsageSettings,
  type UsageSnapshot,
  usageObject,
} from '@shared/contracts/usage-contract'
import {
  GO_KEY_FIELD,
  GO_SUBSCRIPTION,
  isBundledUsageQuota,
  SUBSCRIPTION_FIELD,
} from '@shared/contracts/usage-quota-provider'
import { AppError } from '@shared/ipc-error'
import { assertLiveRefresh, UsagePluginUnavailableError, type UsageSources } from './plugin-client'

interface Storage {
  get(key: string): string | null
  set(key: string, value: string): void
  transaction<T>(fn: () => T): T
}
interface Encryption {
  isEncryptionAvailable(): boolean
  encryptString(value: string): Buffer
  decryptString(value: Buffer): string
}
interface Runtime {
  /** Last accepted report of the account. */
  subscription: UsageReport | null
  /** Last failure of an automatic read; it controls backoff and suspension. */
  error: UsageFailure | null
  /**
   * Last failure of a manual refresh. It never changes automatic polling; the next successful
   * manual refresh or a source change clears it.
   */
  refreshError: UsageFailure | null
  refreshing: boolean
  /** Last manual refresh outcome; survives automatic polls and restarts. */
  refreshResult: UsageRefreshResult | null
  /**
   * Subscriptions with a real refresh source reported by the adapter (spec R2, U2); null when the
   * adapter never sent the field, which keeps the earlier metric-derived behavior.
   */
  refreshableSubscriptions: string[] | null
  /** Next scheduled read (rules 12-13). */
  due: number
  /**
   * Start of the last manual refresh; the next manual refresh waits 60 s after it (spec L5).
   * Scheduled reads never set it, so they never block a manual refresh.
   */
  manualStartedAt: number
  /**
   * Start of the last manual refresh per subscription (spec A9, U6). A subscription waits 60 s
   * after the later of its own start and `manualStartedAt`.
   */
  subscriptionManualStartedAt: Map<string, number>
  /** Provider retry deadline of a `rate_limited` failure; a manual refresh honours it (L5). */
  retryUntil: number
  failures: number
  suspended: boolean
  controller?: AbortController
  flight?: Promise<UsageRefreshResult | undefined>
  /** Action of the read in flight; a manual refresh joins only a `refresh`. */
  flightAction?: UsageAdapterAction
  /** Subscriptions of the manual refresh in flight; null when it covers the whole account (A10). */
  flightSubscriptions?: string[] | null
}
/** What one manual refresh reads (spec A9), or why it cannot start yet. */
type ManualPlan =
  | { skip: { until: number; reason: UsageRefreshSkip['reason'] } }
  | { subscriptions: string[] | null; sources: string[] | undefined }
export interface UsageServiceDeps {
  state: Storage
  userDataPath: string
  /** Usage plugins (NEKODE-211): `UsagePluginClient` over the plugin service. */
  sources: UsageSources
  safeStorage?: Encryption
  now?: () => number
  startTimer?: boolean
}
/** Spec L5: a manual refresh starts at most once per 60 seconds per account. */
const MANUAL_REFRESH_MS = 60_000
/** Spec L7: an account of a removed passive source is listed and never collected. */
const removedSource = (c: Pick<UsageConnection, 'adapterId'>) =>
  USAGE_REMOVED_ADAPTER_IDS.includes(c.adapterId)
const REMOVED_SOURCE: UsageFailure = { code: 'config', message: USAGE_REMOVED_ADAPTER_MESSAGE }
const empty = (): UsageSettings => ({
  connections: [],
  pin: null,
  export: { enabled: false, path: null },
})
const CONNECTION_REVISIONS_KEY = 'usage.connection-revisions'
function connectionRevisions(value: unknown): Record<string, string> {
  const revisions = usageObject(value)
  if (
    Object.keys(revisions).length > 100 ||
    Object.entries(revisions).some(
      ([id, revision]) =>
        id.length > 256 ||
        typeof revision !== 'string' ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(revision),
    )
  )
    throw new AppError('validation_error', 'Invalid usage source revisions.')
  return revisions as Record<string, string>
}
/** Equal adapter configurations regardless of key order. */
function sameConfig(a: UsageConnection['config'], b: UsageConnection['config']): boolean {
  const keys = Object.keys(a)
  return keys.length === Object.keys(b).length && keys.every((k) => a[k] === b[k])
}
const safeFailure = (error: unknown): UsageFailure =>
  error instanceof AppError
    ? {
        code: error.code as UsageFailure['code'],
        message: error.message,
        retryAfterSeconds: (error as AppError & { retryAfterSeconds?: number }).retryAfterSeconds,
      }
    : { code: 'io', message: 'Cannot read usage source. Check its file or adapter configuration.' }

const REFRESH_RESULTS_FILE = 'refresh-results.json'
/** Overall status recomputed after retaining sources that were not attempted this time. */
function refreshStatusOf(sources: UsageRefreshSourceResult[]): UsageRefreshResult['status'] {
  if (
    sources.length > 0 &&
    sources.every(
      (source) =>
        source.status === 'succeeded' &&
        source.windows.every((window) => window.status === 'succeeded'),
    )
  )
    return 'success'
  const succeeded = sources.some(
    (source) =>
      source.status === 'succeeded' ||
      source.windows.some((window) => window.status === 'succeeded'),
  )
  return succeeded ? 'partial' : 'failed'
}
/**
 * Merge a new operation result with the previous one. A source skipped because its retry deadline
 * is still pending keeps its last typed failure and deadline, while a refreshed source replaces
 * both its source and window results. A retained source is dropped once the new result covers all
 * its windows, so a subscription whose source changed keeps no obsolete error line; a source
 * without windows stays unless the new result repeats its source id. The overall status is
 * recomputed from the merged set.
 */
function mergeRefreshResult(
  previous: UsageRefreshResult | null,
  next: UsageRefreshResult,
  keepMissing: boolean,
): UsageRefreshResult {
  const sources = new Map<string, UsageRefreshSourceResult>()
  if (keepMissing) {
    const incomingWindows = new Set(
      next.sources.flatMap((source) => source.windows.map((window) => window.metricId)),
    )
    const incomingSources = new Set(next.sources.map((source) => source.sourceId))
    for (const source of previous?.sources ?? []) {
      const replaced =
        source.windows.length > 0
          ? source.windows.every((window) => incomingWindows.has(window.metricId))
          : incomingSources.has(source.sourceId)
      if (!replaced) sources.set(source.sourceId, source)
    }
  }
  for (const source of next.sources) sources.set(source.sourceId, source)
  const merged = [...sources.values()]
  const measurementId = next.measurementId ?? (keepMissing ? previous?.measurementId : undefined)
  const reportId = next.reportId ?? (keepMissing ? previous?.reportId : undefined)
  return {
    status: refreshStatusOf(merged),
    sources: merged,
    requestId: next.requestId,
    ...(measurementId === undefined ? {} : { measurementId }),
    ...(reportId === undefined ? {} : { reportId }),
  }
}
/** The previous-good metric if the new one is older; otherwise the new metric with receipt time. */
function acceptMetric(metric: UsageMetric, previous: UsageMetric | undefined, receivedAt: string) {
  const samePeriod =
    previous?.periodStart === metric.periodStart && previous?.resetsAt === metric.resetsAt
  if (
    previous?.observedAt &&
    ((!metric.observedAt && samePeriod) ||
      (metric.observedAt && Date.parse(metric.observedAt) < Date.parse(previous.observedAt)))
  )
    return previous
  return { ...metric, receivedAt }
}
/**
 * Subscription and row label of a failed window that has no metric yet. A hub metric id
 * `<subscription>-<window>` names its subscription, which must be declared; only an id without
 * that shape falls back to a one-subscription selection or report. The label uses the declared
 * subscription label, never a capitalised id (U4). Without an owner the window gets no row; its
 * typed result still reports the failure.
 */
function failedWindowMetric(
  metricId: string,
  reason: string,
  declarations: UsageReportSubscription[],
  selection: string[] | null,
): UsageMetric | null {
  const match = /^(.+)-(5h|weekly|monthly)$/.exec(metricId)
  // U3, U11: an id naming an undeclared subscription is never attributed to another one.
  const owner = match
    ? declarations.find((declaration) => declaration.id === match[1])
    : (selection?.length === 1
        ? declarations.find((declaration) => declaration.id === selection[0])
        : undefined) || (declarations.length === 1 ? declarations[0] : undefined)
  if (!owner) return null
  return {
    id: metricId,
    label: `${owner.label} ${match ? match[2] : metricId}`,
    subscriptionId: owner.id,
    kind: 'window',
    observedAt: null,
    state: 'unavailable',
    reason,
  }
}
/**
 * Declarations of a merged report (U3). A subscription selection keeps the previous order with new
 * labels, then subscriptions first declared by this response follow in report order. A refresh
 * without a selection takes the response's display order and appends retained-only declarations.
 */
function combineSubscriptions(
  previous: UsageReport | null,
  next: UsageReport,
  selection: string[] | null,
): UsageReportSubscription[] {
  if (selection === null)
    return [
      ...next.subscriptions,
      ...(previous?.subscriptions ?? []).filter(
        (declaration) => !next.subscriptions.some((known) => known.id === declaration.id),
      ),
    ]
  const labels = new Map(next.subscriptions.map((declaration) => [declaration.id, declaration]))
  const combined = (previous?.subscriptions ?? []).map(
    (declaration) => labels.get(declaration.id) ?? declaration,
  )
  for (const declaration of next.subscriptions)
    if (!combined.some((known) => known.id === declaration.id)) combined.push(declaration)
  return combined
}
/** Old cache shapes (U9): schema 1, a `subscriptions` array or any `providerId` field. */
function legacyCache(document: Record<string, unknown>): boolean {
  const has = (value: unknown, key: string) =>
    Boolean(value) && typeof value === 'object' && Object.hasOwn(value as object, key)
  return (
    document.schemaVersion === 1 ||
    Object.hasOwn(document, 'subscriptions') ||
    (Array.isArray(document.reports) &&
      document.reports.some(
        (report) =>
          has(report, 'providerId') ||
          (Array.isArray((report as { metrics?: unknown })?.metrics) &&
            (report as { metrics: unknown[] }).metrics.some((metric) => has(metric, 'providerId'))),
      ))
  )
}
/**
 * Spec partial merge: succeeded windows replace values (after the L3 and newer-observation
 * checks); a failed window or source keeps the previous value with every date untouched. A failed
 * window without history becomes explicit unavailable with no number.
 */
function mergePartialMetrics(
  previous: UsageReport | null,
  next: UsageReport,
  windows: UsageRefreshWindowResult[],
  receivedAt: string,
  keepMissing: (metric: UsageMetric) => boolean,
  declarations: UsageReportSubscription[],
  selection: string[] | null,
): UsageMetric[] {
  const incoming = new Map(next.metrics.map((metric) => [metric.id, metric]))
  const previousById = new Map((previous?.metrics ?? []).map((metric) => [metric.id, metric]))
  const failed = new Map<string, UsageRefreshWindowResult>()
  for (const window of windows)
    if (window.status !== 'succeeded') failed.set(window.metricId, window)
  const metrics: UsageMetric[] = []
  for (const old of previous?.metrics ?? []) {
    const updated = incoming.get(old.id)
    if (updated) {
      metrics.push(acceptMetric(updated, old, receivedAt))
      incoming.delete(old.id)
    } else {
      // A failed window keeps every previous date. A source not attempted this time (subset
      // refresh) or a subscription not selected (A11) also keeps its values; a full refresh drops
      // metrics the operation did not report.
      if (keepMissing(old) || failed.has(old.id)) metrics.push(old)
    }
  }
  for (const [metricId, window] of failed) {
    if (previousById.has(metricId) || incoming.has(metricId)) continue
    const metric = failedWindowMetric(
      metricId,
      window.errorCode ?? window.status,
      declarations,
      selection,
    )
    if (metric) metrics.push(metric)
  }
  for (const metric of incoming.values()) {
    metrics.push(acceptMetric(metric, previousById.get(metric.id), receivedAt))
  }
  return metrics
}

export class UsageService {
  private settings: UsageSettings = empty()
  private connectionRevisions: Record<string, string> = {}
  private readonly runtime = new Map<string, Runtime>()
  private readonly now: () => number
  private readonly sources: UsageSources
  private readonly cacheDirectory: string
  private readonly cachePath: string
  private readonly refreshResultsPath: string
  private timer?: ReturnType<typeof setInterval>
  private visible = false
  private stopped = false
  private readonly tests = new Map<AbortController, UsageConnection>()
  private enabled: boolean
  private revision = 0
  private cacheError: string | null = null
  private exportError: string | null = null
  /**
   * U8: connections migrated from `providerId` while their adapter's declared service id could not
   * be resolved. Their stored id is provisional: the legacy document is not written back, and the
   * next save takes the adapter's declared id instead of keeping the provisional one.
   */
  private pendingServiceIds = new Set<string>()
  constructor(private readonly deps: UsageServiceDeps) {
    this.now = deps.now ?? Date.now
    this.sources = deps.sources
    this.cacheDirectory = join(deps.userDataPath, 'usage')
    this.cachePath = join(this.cacheDirectory, 'observations.json')
    this.refreshResultsPath = join(this.cacheDirectory, REFRESH_RESULTS_FILE)
    this.enabled = deps.state.get(USAGE_ENABLED_KEY) === 'true'
    const saved = deps.state.get(USAGE_STATE_KEY)
    if (saved) {
      let migrated: ReturnType<UsageService['migrateServiceIds']> = null
      try {
        // Settings saved before spec rule 20 may carry the removed adapters directory override.
        const { adaptersDirectory: _legacy, ...stored } = JSON.parse(saved)
        migrated = this.migrateServiceIds(stored)
        this.settings = parseUsageSettings(migrated?.settings ?? stored)
      } catch {
        migrated = null
        this.cacheError = 'Cannot load usage settings. Configure usage again.'
      }
      // U8: the one legacy read is written back at once, so `providerId` is never read again. While
      // an adapter's declared service id is unresolved, the legacy read stays pending instead.
      if (migrated && migrated.pending.size > 0) this.pendingServiceIds = migrated.pending
      else if (migrated) {
        try {
          deps.state.transaction(() =>
            deps.state.set(USAGE_STATE_KEY, JSON.stringify(this.settings)),
          )
        } catch {
          this.cacheError =
            'Cannot save migrated usage settings. They are migrated again at the next start.'
        }
      }
    }
    for (const c of this.settings.connections) this.runtime.set(c.id, this.newRuntime())
    const savedRevisions = deps.state.get(CONNECTION_REVISIONS_KEY)
    if (savedRevisions) {
      try {
        this.connectionRevisions = connectionRevisions(JSON.parse(savedRevisions))
      } catch {
        this.cacheError = 'Cannot load usage cache identity. Refresh the account to restore it.'
      }
    }
    if (existsSync(this.cachePath)) {
      try {
        const { connectionRevisions: rawRevisions, ...rawDocument } = usageObject(
          this.readJson(this.cachePath),
        )
        const revisions = rawRevisions === undefined ? {} : connectionRevisions(rawRevisions)
        // U9: an old cache is discarded, not converted; the next successful read repopulates it.
        if (!legacyCache(rawDocument)) {
          // NeKode's own merged data: structure only, no adapter declaration rules (U4).
          const document = parseUsageDocument(rawDocument, this.now(), { strict: false })
          for (const c of this.settings.connections) {
            if (!revisions[c.id] || revisions[c.id] !== this.connectionRevisions[c.id]) continue
            const report = document.reports.find(
              (s) => s.id === c.id && s.serviceId === c.serviceId,
            )
            if (report) this.runtimeFor(c.id).subscription = { ...report, label: c.label }
          }
        }
      } catch {
        this.cacheError = 'Cannot load usage cache. Refresh the account to restore it.'
      }
    }
    this.loadRefreshResults()
    this.syncTimer()
  }

  private syncTimer(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = undefined
    if (this.enabled && this.deps.startTimer !== false && !this.stopped) {
      this.timer = setInterval(() => this.tick(), 1000)
      this.timer.unref?.()
    }
  }
  /**
   * U8: settings stored by 0.40 or earlier name a connection's service `providerId`. This single
   * legacy read returns the document with `serviceId`, or null when nothing needs migration. A
   * bundled service renamed its id with protocol 3 (`codex` became `codex-cli`), so a valid adapter
   * that declares a service id supplies it; otherwise the stored value is kept. `pending` lists the
   * connections whose adapter could not be resolved (unreadable folder, missing or invalid adapter):
   * their stored value is provisional. Connections, configuration, encrypted secrets and the pin
   * are copied unchanged.
   */
  private migrateServiceIds(
    stored: Record<string, unknown>,
  ): { settings: Record<string, unknown>; pending: Set<string> } | null {
    if (!Array.isArray(stored.connections)) return null
    const legacy = (c: unknown): c is Record<string, unknown> =>
      Boolean(c) &&
      typeof c === 'object' &&
      Object.hasOwn(c as object, 'providerId') &&
      !Object.hasOwn(c as object, 'serviceId')
    if (!stored.connections.some(legacy)) return null
    let adapters: UsageAdapter[] | null = null
    try {
      adapters = this.discover()
    } catch {
      /* Unlisted plugins leave every id pending; collection reports the error. */
    }
    const pending = new Set<string>()
    const settings = {
      ...stored,
      connections: stored.connections.map((c) => {
        if (!legacy(c)) return c
        const { providerId, ...connection } = c
        const matches = (adapters ?? []).filter((a) => a.id === connection.adapterId)
        const valid = matches.length === 1 && !matches[0].error
        // Spec L7: a removed source is never read, so its stored id is final.
        if (!valid && !removedSource(connection as Pick<UsageConnection, 'adapterId'>))
          pending.add(String(connection.id))
        const declared = valid ? matches[0].serviceId : undefined
        return { ...connection, serviceId: declared ?? providerId }
      }),
    }
    return { settings, pending }
  }
  private newRuntime(): Runtime {
    return {
      subscription: null,
      error: null,
      refreshError: null,
      refreshing: false,
      refreshResult: null,
      refreshableSubscriptions: null,
      due: 0,
      manualStartedAt: 0,
      subscriptionManualStartedAt: new Map(),
      retryUntil: 0,
      failures: 0,
      suspended: false,
    }
  }
  private runtimeFor(id: string): Runtime {
    const runtime = this.runtime.get(id)
    if (!runtime) throw new Error('Usage source runtime is missing.')
    return runtime
  }
  getEnabled(): boolean {
    return this.enabled
  }
  /** Turning the switch off cancels in-flight reads and keeps connections, pin and cache. */
  setEnabled(enabled: boolean): boolean {
    if (typeof enabled !== 'boolean')
      throw new AppError('validation_error', 'Invalid usage switch.')
    this.deps.state.transaction(() =>
      this.deps.state.set(USAGE_ENABLED_KEY, enabled ? 'true' : 'false'),
    )
    this.enabled = enabled
    this.syncTimer()
    if (!enabled) this.cancelRequests()
    else {
      this.exportDocument()
      this.tick()
    }
    return this.enabled
  }
  private cancelRequests(adapterId?: string): void {
    for (const [controller, c] of this.tests)
      if (!adapterId || c.adapterId === adapterId) controller.abort()
    for (const c of this.settings.connections) {
      if (adapterId && c.adapterId !== adapterId) continue
      const r = this.runtimeFor(c.id)
      if (!r.controller) continue
      r.controller.abort()
      // Separate queued refreshes from the new runtime across a rapid re-enable.
      this.runtime.set(c.id, {
        ...r,
        controller: undefined,
        refreshing: false,
        flight: undefined,
        flightAction: undefined,
        flightSubscriptions: undefined,
        due: r.retryUntil,
      })
    }
  }

  adapterPaused(id: string): void {
    this.cancelRequests(id)
  }

  private paused(c: UsageConnection, adapters = this.discover()): boolean {
    return adapters.some((a) => a.id === c.adapterId && !a.error && !a.enabled)
  }

  listAdapters(): UsageAdapter[] {
    return this.discover()
  }
  private discover(): UsageAdapter[] {
    return this.sources.list()
  }
  getSettings(): UsageSettings {
    const settings = structuredClone(this.settings)
    for (const c of settings.connections) {
      c.secretKeys = []
      for (const [key, value] of Object.entries(c.config))
        if (typeof value === 'string' && value.startsWith('encrypted:')) {
          c.secretKeys.push(key)
          delete c.config[key]
        }
    }
    return settings
  }
  /**
   * NEKODE-211 P9: an id that names no discovered usage plugin fails with `config`; a discovered
   * plugin with that id that is `Invalid` or `Incompatible` fails with `config` naming it.
   */
  private adapter(c: UsageConnection): UsageAdapter {
    const entry = this.discover().find((a) => a.id === c.adapterId)
    if (!entry) throw this.sources.missingError(c.adapterId)
    if (entry.error)
      throw new AppError(
        'config',
        `Usage plugin "${entry.name}" is invalid. Check it in Settings > Plugins.`,
      )
    return entry
  }
  private resolvable(c: UsageConnection, adapters = this.discover()): boolean {
    return adapters.some((a) => a.id === c.adapterId && !a.error)
  }
  private checkedPath(path: string, mustExist: boolean): string {
    if (!isAbsolute(path) || path.includes('\0') || path.split(/[\\/]/).includes('..'))
      throw new AppError('validation_error', 'Usage paths must be absolute without traversal.')
    const absolute = resolve(path)
    let current = absolute
    while (current !== parse(current).root) {
      // lstat, not exists: a dangling link at a not-yet-existing path is still an alias.
      let link = false
      try {
        link = lstatSync(current).isSymbolicLink()
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
          throw new AppError('config', 'Cannot inspect usage path. Check its permissions.')
      }
      if (link) throw new AppError('config', 'Usage paths cannot use symbolic links or junctions.')
      current = dirname(current)
    }
    if (mustExist && !existsSync(absolute))
      throw new AppError('config', 'Usage path does not exist.')
    let parent: string
    try {
      parent = realpathSync(dirname(absolute))
    } catch {
      throw new AppError('config', 'Usage path folder does not exist. Choose an existing folder.')
    }
    return join(parent, absolute.slice(dirname(absolute).length + 1))
  }
  private pathKey(path: string): string {
    return resolve(path).toLowerCase()
  }
  private validatePaths(settings: UsageSettings): void {
    const inputs: string[] = []
    for (const c of settings.connections) {
      // Spec L7: a removed source reads nothing, so its stored paths are not inputs.
      if (removedSource(c)) continue
      if (!this.resolvable(c)) {
        // Without a schema, protect every stored absolute path from the export.
        for (const value of Object.values(c.config))
          if (typeof value === 'string' && isAbsolute(value)) inputs.push(resolve(value))
        continue
      }
      const a = this.adapter(c)
      for (const f of a.configSchema) {
        if (f.type !== 'file' || typeof c.config[f.key] !== 'string' || !c.config[f.key]) continue
        inputs.push(this.checkedPath(c.config[f.key] as string, false))
      }
    }
    const cache = this.pathKey(this.cacheDirectory)
    if (
      inputs.some(
        (p) =>
          this.pathKey(p) === cache ||
          this.pathKey(p).startsWith(`${cache}\\`) ||
          this.pathKey(p).startsWith(`${cache}/`),
      )
    )
      throw new AppError('config', 'Usage input cannot be inside the usage cache.')
    if (!settings.export.enabled) return
    if (!settings.export.path)
      throw new AppError('config', 'Choose an output file for usage export.')
    const output = this.checkedPath(settings.export.path, false),
      key = this.pathKey(output)
    if (
      key === cache ||
      key.startsWith(`${cache}\\`) ||
      key.startsWith(`${cache}/`) ||
      inputs.some((p) => {
        if (this.pathKey(p) === key) return true
        if (!existsSync(output) || !existsSync(p)) return false
        const a = statSync(p),
          b = statSync(output)
        return a.dev === b.dev && a.ino === b.ino
      })
    )
      throw new AppError('config', 'Usage output must differ from every input and cache path.')
    if (
      existsSync(output) &&
      !(this.settings.export.enabled && this.pathKey(this.settings.export.path ?? '') === key) &&
      !settings.export.replaceExisting
    ) {
      throw new AppError(
        'conflict',
        'Output file already exists. Explicitly choose Replace existing file to overwrite it.',
      )
    }
  }
  private prepare(c: UsageConnection): UsageConnection {
    const previous = this.settings.connections.find((p) => p.id === c.id)
    if (previous && previous.adapterId !== c.adapterId)
      throw new AppError(
        'validation_error',
        'The adapter of a saved source cannot change. Remove the source and add another.',
      )
    if (removedSource(c)) {
      // Spec L7: a stored account of a removed source keeps its configuration and service until
      // the user removes it; no new account of such a service can be added.
      if (!previous) throw new AppError('config', USAGE_REMOVED_ADAPTER_MESSAGE)
      return { ...c, serviceId: previous.serviceId, config: previous.config }
    }
    if (previous && !this.resolvable(c)) {
      // A missing or invalid adapter must not block saving the other sources.
      const visible = Object.fromEntries(
        Object.entries(previous.config).filter(
          ([, value]) => typeof value !== 'string' || !value.startsWith('encrypted:'),
        ),
      )
      if (sameConfig(c.config, visible))
        return { ...c, serviceId: previous.serviceId, config: previous.config }
    }
    const a = this.adapter(c),
      config = { ...c.config }
    // Spec rule 20: a stored field the adapter no longer declares is dropped; a new one is rejected.
    const unknown = Object.keys(config).find(
      (k) => !a.configSchema.some((f) => f.key === k) && previous?.config[k] !== config[k],
    )
    if (unknown !== undefined)
      throw new AppError(
        'validation_error',
        `Unknown usage adapter configuration field "${unknown}".`,
      )
    for (const f of a.configSchema) {
      let value: string | boolean | undefined = config[f.key]
      const goKey = f.key === GO_KEY_FIELD && isBundledUsageQuota(a)
      if (goKey && config[SUBSCRIPTION_FIELD] !== GO_SUBSCRIPTION) {
        // Keep legacy storage on unrelated saves. A deliberate subscription change drops the key.
        const kept =
          previous?.config[SUBSCRIPTION_FIELD] === config[SUBSCRIPTION_FIELD]
            ? previous?.config[f.key]
            : undefined
        if (kept === undefined) delete config[f.key]
        else config[f.key] = kept
        continue
      }
      if (f.type === 'secret') {
        if (goKey && value === '') {
          delete config[f.key]
          continue
        }
        if (
          value === undefined &&
          (!goKey || previous?.config[SUBSCRIPTION_FIELD] === GO_SUBSCRIPTION)
        )
          value = previous?.config[f.key]
        else if (typeof value === 'string' && value !== '') {
          if (value.startsWith('encrypted:'))
            throw new AppError(
              'validation_error',
              'Secret values must be supplied through the write-only field.',
            )
          if (a.id === 'usage-quota' && !a.bundled && f.key === GO_KEY_FIELD)
            throw new AppError(
              'config',
              'A plugin that replaces Usage Quota cannot receive the OpenCode Go key. Use the bundled plugin for this source.',
            )
          if (!this.deps.safeStorage?.isEncryptionAvailable())
            throw new AppError(
              'config',
              'Secret encryption is unavailable. Cannot save this source.',
            )
          value = `encrypted:${this.deps.safeStorage.encryptString(value).toString('base64')}`
        }
        if (value !== undefined) config[f.key] = value
      }
      if (f.required && (value === undefined || value === ''))
        throw new AppError('config', `Set ${f.label} before saving this source.`)
      if (
        value !== undefined &&
        (f.type === 'boolean' ? typeof value !== 'boolean' : typeof value !== 'string')
      )
        throw new AppError('validation_error', 'Invalid usage adapter field type.')
      if (f.type === 'choice' && value !== undefined && !f.choices?.includes(value as string))
        throw new AppError('validation_error', 'Invalid usage adapter choice.')
    }
    return { ...c, config: this.declared(config, a), serviceId: this.serviceFor(c, a, config) }
  }
  /** Spec rule 20: the configuration as the adapter declares it, in schema order, so field order
   * and fields the adapter no longer declares never change account identity. */
  private declared(config: UsageConnection['config'], a: UsageAdapter): UsageConnection['config'] {
    const declared: UsageConnection['config'] = {}
    for (const f of a.configSchema) if (config[f.key] !== undefined) declared[f.key] = config[f.key]
    return declared
  }
  /** Spec rule 23 and U5: the service's declared id, otherwise the adapter id. */
  private serviceFor(
    c: UsageConnection,
    a: UsageAdapter,
    config: UsageConnection['config'],
  ): string {
    const stored = this.settings.connections.find((p) => p.id === c.id && p.adapterId === a.id)
    // U8: a provisional migrated id takes the now-valid adapter's declared id.
    if (this.pendingServiceIds.has(c.id)) return a.serviceId ?? stored?.serviceId ?? a.id
    // Criterion 15: saving one account leaves every other stored account unchanged,
    // including a service id stored before services declared theirs.
    if (
      stored?.serviceId &&
      c.serviceId === stored.serviceId &&
      c.label === stored.label &&
      c.enabled === stored.enabled &&
      sameConfig(config, stored.config)
    )
      return stored.serviceId
    return a.serviceId ?? a.id
  }
  /**
   * Why `pin` cannot target a metric under `next`, or null when it can. A kept pin of an unchanged
   * source without a report yet (U9 discards an old cache) survives; the next read that lacks its
   * metric clears it (rule 9).
   */
  private pinRefusal(
    pin: UsagePin,
    next: UsageSettings,
    invalidated: Set<string>,
    kept: boolean,
  ): string | null {
    const source = next.connections.find((c) => c.id === pin.connectionId)
    if (!source || (!kept && (!source.enabled || this.paused(source))))
      return 'Cannot pin this metric: its source is removed or disabled.'
    if (invalidated.has(pin.connectionId))
      return 'Cannot pin this metric: its source settings changed. Pin it after the next refresh.'
    const report = this.runtime.get(pin.connectionId)?.subscription
    if (kept && (!report || !source.enabled || this.paused(source))) return null
    if (!report?.metrics.some((m) => m.id === pin.metricId && m.state !== 'unavailable'))
      return 'Cannot pin this metric: its source reports no value for it.'
    return null
  }
  /**
   * U8: a service id stays provisional until its adapter resolves. Its connection is stored in the
   * legacy form, so the next start migrates it again.
   */
  private storedForm(settings: UsageSettings, pending: Set<string>): object {
    return {
      ...settings,
      connections: settings.connections.map((c) => {
        if (!pending.has(c.id)) return c
        const { serviceId, ...connection } = c
        return { ...connection, providerId: serviceId }
      }),
    }
  }
  saveSettings(raw: UsageSettings): UsageSettings {
    const next = parseUsageSettings(raw)
    next.connections = next.connections.map((c) => this.prepare(c))
    this.validatePaths(next)
    // Spec rule 2 and L5: only a changed source (service, adapter, or configuration) invalidates
    // an account's data, pin target, and deadlines; a label is display only.
    const invalidated = new Set<string>()
    for (const c of next.connections) {
      const previous = this.settings.connections.find((p) => p.id === c.id)
      if (
        !previous ||
        previous.serviceId !== c.serviceId ||
        previous.adapterId !== c.adapterId ||
        JSON.stringify(
          removedSource(c) || !this.resolvable(c)
            ? previous.config
            : this.declared(previous.config, this.adapter(c)),
        ) !== JSON.stringify(c.config)
      )
        invalidated.add(c.id)
    }
    const current = this.settings.pin
    const kept =
      current?.connectionId === next.pin?.connectionId && current?.metricId === next.pin?.metricId
    const refusal = next.pin && this.pinRefusal(next.pin, next, invalidated, kept)
    if (next.pin && refusal) {
      // Spec rule 9: a new pin request reports why it failed; a kept pin whose target is gone clears.
      if (!kept) throw new AppError('validation_error', refusal)
      next.pin = null
    }
    next.export.replaceExisting = undefined
    const revisions = Object.fromEntries(
      next.connections.map((c) => [
        c.id,
        invalidated.has(c.id) ? randomUUID() : (this.connectionRevisions[c.id] ?? randomUUID()),
      ]),
    )
    const pending = new Set(
      next.connections
        .filter((c) => this.pendingServiceIds.has(c.id) && !this.resolvable(c))
        .map((c) => c.id),
    )
    this.deps.state.transaction(() => {
      this.deps.state.set(USAGE_STATE_KEY, JSON.stringify(this.storedForm(next, pending)))
      this.deps.state.set(CONNECTION_REVISIONS_KEY, JSON.stringify(revisions))
    })
    this.connectionRevisions = revisions
    this.pendingServiceIds = pending
    for (const [controller, c] of this.tests)
      if (
        invalidated.has(c.id) ||
        next.connections.some((item) => item.id === c.id && !item.enabled)
      )
        controller.abort()
    const old = this.runtime
    const retained = new Map(old)
    for (const [id, r] of retained)
      if (invalidated.has(id) || !next.connections.some((c) => c.id === id && c.enabled))
        r.controller?.abort()
    old.clear()
    for (const c of next.connections) {
      const previous = this.settings.connections.find((p) => p.id === c.id)
      const changed = invalidated.has(c.id) || previous?.enabled !== c.enabled
      const r = changed ? this.newRuntime() : (retained.get(c.id) ?? this.newRuntime())
      const kept = retained.get(c.id)
      if (changed && !invalidated.has(c.id)) {
        r.subscription = kept?.subscription ?? null
        r.refreshResult = kept?.refreshResult ?? null
        r.refreshableSubscriptions = kept?.refreshableSubscriptions ?? null
      }
      // Spec L5: a save without a source change keeps every deadline, so neither a scheduled
      // nor a manual read starts before the interval or a provider retry deadline. A read this
      // save aborts never completed, so only its provider retry deadline remains.
      if (changed && kept && !invalidated.has(c.id)) {
        r.retryUntil = kept.retryUntil
        const aborted = kept.flight !== undefined && kept.flightAction === 'refresh'
        r.manualStartedAt = aborted && kept.flightSubscriptions === null ? 0 : kept.manualStartedAt
        r.subscriptionManualStartedAt = new Map(kept.subscriptionManualStartedAt)
        if (aborted)
          for (const subscriptionId of kept.flightSubscriptions ?? [])
            r.subscriptionManualStartedAt.delete(subscriptionId)
        r.due = kept.flight ? kept.retryUntil : Math.max(kept.due, kept.retryUntil)
      }
      if (r.subscription && r.subscription.label !== c.label)
        r.subscription = { ...r.subscription, label: c.label }
      old.set(c.id, r)
    }
    this.settings = next
    this.persistCache()
    this.exportDocument()
    this.tick()
    return this.getSettings()
  }
  read(): UsageSnapshot {
    let adapters: UsageAdapter[] = []
    try {
      adapters = this.discover()
    } catch {
      /* Collection reports an unavailable plugin on the account. */
    }
    const at = (plan: ManualPlan) =>
      'skip' in plan ? new Date(plan.skip.until).toISOString() : null
    const connections: UsageConnectionSnapshot[] = this.settings.connections
      .filter((c) => c.enabled && !this.paused(c, adapters))
      .map((c) => {
        const { config: _config, ...connection } = c
        const r = this.runtimeFor(c.id)
        const supported = this.subscriptionSupport(c, adapters)
        const canRefresh = !removedSource(c) && this.hasRefreshableSubscriptions(supported, r)
        return {
          connection,
          subscription: r.subscription,
          error: this.failure(c, r),
          refreshing: r.refreshing,
          nextRefreshAt: canRefresh ? at(this.manualPlan(c, r, supported)) : null,
          subscriptions: supported
            ? this.subscriptionsOf(r).map((subscriptionId) => ({
                subscriptionId,
                nextRefreshAt: at(this.manualPlan(c, r, supported, subscriptionId)),
              }))
            : null,
          refreshResult: r.refreshResult,
        }
      })
    return structuredClone({
      connections,
      pin: this.settings.pin,
      cacheError: this.cacheError,
      exportError: this.exportError,
    })
  }
  setVisible(visible: boolean): void {
    this.visible = visible
    if (visible) this.tick()
  }
  private tick(): void {
    if (this.visible && !this.stopped && this.enabled)
      for (const c of this.settings.connections) if (c.enabled) void this.collect(c, false)
  }
  /** Spec A6 and U7: a manual refresh of one account, or of one subscription of it. */
  async refresh(request: UsageRefreshRequest): Promise<UsageSnapshot> {
    const refresh: NonNullable<UsageSnapshot['refresh']> = { read: [], skipped: [] }
    const c = this.settings.connections.find((p) => p.id === request.connectionId && p.enabled)
    if (!c) throw new AppError('not_found', 'Usage source is not configured or is disabled.')
    const r = this.runtimeFor(c.id)
    const { subscriptionId } = request
    if (subscriptionId !== undefined) {
      if (!this.subscriptionSupport(c))
        throw new AppError('validation_error', 'This usage source cannot refresh one subscription.')
      if (!this.subscriptionsOf(r).includes(subscriptionId))
        throw new AppError('not_found', 'This usage source reports no such subscription.')
    } else if (!this.hasRefreshableSubscriptions(this.subscriptionSupport(c), r)) {
      throw new AppError('unsupported', 'This usage source has no refreshable subscriptions.')
    }
    if (this.enabled) {
      const result = await this.collect(c, true, subscriptionId)
      // A removed/reconfigured source cannot contribute an obsolete manual outcome.
      if (this.enabled && this.runtime.get(c.id) === r) {
        if (result && 'read' in result) {
          refresh.read.push(c.id)
          if (result.result) refresh.result = result.result
        } else if (result) refresh.skipped.push(result)
      }
    }
    return { ...this.read(), refresh }
  }
  /** Spec A7 and U6: the adapter declares `refreshOptions: ["subscriptions"]`. */
  private subscriptionSupport(c: UsageConnection, adapters?: UsageAdapter[]): boolean {
    if (removedSource(c)) return false
    let a: UsageAdapter
    try {
      if (adapters) {
        const matches = adapters.filter((p) => p.id === c.adapterId)
        if (matches.length !== 1 || matches[0].error) return false
        a = matches[0]
      } else a = this.adapter(c)
    } catch {
      /* Collection reports an unavailable adapter on the account. */
      return false
    }
    return a.refreshOptions?.includes('subscriptions') === true
  }
  /** Spec R3: a known empty list has no account action; an unknown list keeps the old behavior. */
  private hasRefreshableSubscriptions(supported: boolean, r: Runtime): boolean {
    return !supported || r.refreshableSubscriptions == null || r.refreshableSubscriptions.length > 0
  }
  /** Subscriptions of the retained metrics, in the order they first appear (spec A2, U4). */
  private metricSubscriptions(r: Runtime): string[] {
    const subscriptions: string[] = []
    for (const metric of r.subscription?.metrics ?? [])
      if (!subscriptions.includes(metric.subscriptionId)) subscriptions.push(metric.subscriptionId)
    return subscriptions
  }
  /** Spec R3: a known adapter list wins; without it the retained metrics supply the list. */
  private subscriptionsOf(r: Runtime): string[] {
    return r.refreshableSubscriptions == null
      ? this.metricSubscriptions(r)
      : [...r.refreshableSubscriptions]
  }
  private subscriptionDeadline(r: Runtime, subscriptionId: string): number {
    return (
      Math.max(r.manualStartedAt, r.subscriptionManualStartedAt.get(subscriptionId) ?? 0) +
      MANUAL_REFRESH_MS
    )
  }
  private readJson(path: string): unknown {
    if (statSync(path).size > USAGE_MAX_BYTES)
      throw new AppError('validation_error', 'Usage file exceeds 1 MiB.')
    const bytes = readFileSync(path)
    if (bytes.length > USAGE_MAX_BYTES)
      throw new AppError('validation_error', 'Usage file exceeds 1 MiB.')
    try {
      return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
    } catch (error) {
      if (error instanceof AppError) throw error
      throw new AppError(
        'protocol',
        'Cannot parse usage file. Write one complete version 2 JSON document.',
      )
    }
  }
  private secrets(c: UsageConnection, a: UsageAdapter): Record<string, string | boolean> {
    const config = { ...c.config }
    if (
      a.id === 'usage-quota' &&
      (!isBundledUsageQuota(a) || config[SUBSCRIPTION_FIELD] !== GO_SUBSCRIPTION)
    )
      delete config[GO_KEY_FIELD]
    for (const f of a.configSchema.filter((f) => f.type === 'secret')) {
      const value = config[f.key]
      if (typeof value === 'string' && value.startsWith('encrypted:')) {
        if (!this.deps.safeStorage?.isEncryptionAvailable())
          throw new AppError('config', 'Secret encryption is unavailable. Reconfigure the source.')
        try {
          config[f.key] = this.deps.safeStorage.decryptString(
            Buffer.from(value.slice(10), 'base64'),
          )
        } catch {
          throw new AppError(
            'config',
            'Cannot decrypt usage secret. Enter it again in Usage settings.',
          )
        }
      }
    }
    return config
  }
  /** Spec L7: an account of a removed source always reports the fixed configuration error. */
  private failure(c: UsageConnection, r: Runtime): UsageFailure | null {
    return removedSource(c) ? { ...REMOVED_SOURCE } : (r.error ?? r.refreshError)
  }
  /**
   * Spec L5, A9 and the partial contract: what a manual refresh of the account, or of one
   * subscription, reads now, or the deadline and reason that skip it.
   */
  private manualPlan(
    c: UsageConnection,
    r: Runtime,
    supported: boolean,
    subscriptionId?: string,
  ): ManualPlan {
    const now = this.now()
    const known = supported ? this.subscriptionsOf(r) : []
    if (subscriptionId === undefined && known.length > 0) {
      // A9: compare each subscription's combined interval and provider deadline. The first
      // interval alone may belong to a subscription still in backoff, while another reads sooner.
      const plans = known.map((id) => this.manualPlan(c, r, supported, id))
      if (plans.every((plan) => 'skip' in plan))
        return plans.reduce((earliest, plan) =>
          plan.skip.until < earliest.skip.until ? plan : earliest,
        )
    }
    let subscriptions: string[] | null = null
    let interval: number
    if (subscriptionId !== undefined) {
      subscriptions = [subscriptionId]
      interval = this.subscriptionDeadline(r, subscriptionId)
    } else if (known.length > 0) {
      const ready = known.filter((id) => this.subscriptionDeadline(r, id) <= now)
      interval = ready.length ? 0 : Math.min(...known.map((id) => this.subscriptionDeadline(r, id)))
      // Spec R4: when the adapter list leaves out a known metric subscription, a full account
      // refresh must still name the eligible listed ones so the adapter never sees another.
      const reported = this.metricSubscriptions(r)
      const allReportedListed =
        r.refreshableSubscriptions == null || reported.every((id) => known.includes(id))
      if (ready.length > 0 && (ready.length < known.length || !allReportedListed))
        subscriptions = ready
    } else interval = r.manualStartedAt + MANUAL_REFRESH_MS
    // Spec A7/R4: one request names at most 20 subscriptions; the rest stay eligible next time.
    if (subscriptions && subscriptions.length > 20) subscriptions = subscriptions.slice(0, 20)
    // Retry is per source; a subscription selection counts only the sources holding its metrics.
    const selected = subscriptions
    const subscriptionByMetric = new Map(
      (r.subscription?.metrics ?? []).map((m) => [m.id, m.subscriptionId]),
    )
    const sources = (r.refreshResult?.sources ?? []).filter(
      (source) =>
        !selected ||
        source.windows.some((w) => selected.includes(subscriptionByMetric.get(w.metricId) ?? '')),
    )
    const blockedUntil = (source: UsageRefreshSourceResult) => {
      const until = source.nextAllowedAt ? Date.parse(source.nextAllowedAt) : Number.NaN
      return Number.isFinite(until) && until > now ? until : 0
    }
    const eligible = sources.filter((source) => blockedUntil(source) === 0)
    const sourceUntil =
      sources.length > 0 && eligible.length === 0 ? Math.min(...sources.map(blockedUntil)) : 0
    const provider = Math.max(r.retryUntil, sourceUntil)
    if (now < Math.max(interval, provider))
      return {
        skip:
          provider >= interval && provider > 0
            ? { until: provider, reason: 'backoff' }
            : { until: interval, reason: 'interval' },
      }
    return {
      subscriptions,
      sources:
        eligible.length === sources.length ? undefined : eligible.map((source) => source.sourceId),
    }
  }
  /**
   * One adapter read. `refresh` (manual) responses must be live (spec L3): every available metric
   * observed no earlier than `startedAt`.
   */
  private async load(
    c: UsageConnection,
    signal: AbortSignal,
    action: UsageAdapterAction,
    startedAt: number,
    refreshSources?: string[],
    refreshSubscriptions?: string[],
  ): Promise<{
    report: UsageReport
    refresh: UsageRefreshResult | null
    refreshableSubscriptions: string[] | null
  }> {
    if (removedSource(c)) throw new AppError('config', USAGE_REMOVED_ADAPTER_MESSAGE)
    const a = this.adapter(c),
      config = this.secrets(c, a)
    const result = await this.sources.read(a, config, c.id, signal, action, {
      ...(refreshSources === undefined ? {} : { refreshSources }),
      ...(refreshSubscriptions === undefined ? {} : { refreshSubscriptions }),
    })
    const document = result
    if (action === 'refresh') assertLiveRefresh(document, startedAt)
    // Spec A8 and U6: a subscription refresh may return only metrics of the selection.
    if (
      refreshSubscriptions &&
      document.reports.some((report) =>
        report.metrics.some((m) => !refreshSubscriptions.includes(m.subscriptionId)),
      )
    )
      throw new AppError(
        'protocol',
        'Usage adapter returned metrics outside the selected subscriptions.',
      )
    // Spec rule 23 and U5: the service id must match only when the manifest declares one.
    if (
      document.reports.length !== 1 ||
      document.reports[0].id !== c.id ||
      (a.serviceId !== undefined && document.reports[0].serviceId !== c.serviceId)
    )
      throw new AppError(
        'validation_error',
        'Usage source must return one report for this source and its service.',
      )
    return {
      report: {
        ...document.reports[0],
        serviceId: c.serviceId,
        label: c.label,
        sourceKind: a.sourceKind,
      },
      refresh: result.refresh,
      refreshableSubscriptions: result.refreshableSubscriptions ?? null,
    }
  }
  async test(raw: UsageConnection): Promise<void> {
    // Rule 12: while off, even an explicit test reads no file and starts no process.
    if (!this.enabled)
      throw new AppError('config', 'Turn on Usage Quota in Plugins to test sources.')
    const settings = parseUsageSettings({
      ...this.getSettings(),
      connections: [raw],
      pin: null,
      export: { enabled: false, path: null },
    })
    const c = this.prepare(settings.connections[0])
    settings.connections = [c]
    this.validatePaths(settings)
    if (
      this.stopped ||
      !c.enabled ||
      this.paused(c) ||
      this.settings.connections.some((saved) => saved.id === c.id && !saved.enabled)
    )
      throw new AppError('config', 'Enable the adapter and source before testing.')
    const controller = new AbortController()
    this.tests.set(controller, c)
    try {
      await this.load(c, controller.signal, 'read', this.now())
      if (controller.signal.aborted) throw new AppError('config', 'Usage test cancelled.')
    } finally {
      this.tests.delete(controller)
    }
  }
  private async collect(
    c: UsageConnection,
    explicit: boolean,
    subscriptionId?: string,
  ): Promise<{ read: true; result: UsageRefreshResult | undefined } | UsageRefreshSkip | null> {
    const r = this.runtimeFor(c.id)
    // Spec L5 and A10: a manual refresh joins a refresh in flight that covers its selection. A
    // scheduled read, or a refresh of other subscriptions, in flight makes it wait and then start
    // its own.
    while (r.flight) {
      const covers =
        r.flightAction === 'refresh' &&
        (r.flightSubscriptions === null ||
          (subscriptionId !== undefined &&
            r.flightSubscriptions?.includes(subscriptionId) === true))
      if (!explicit || covers) {
        return { read: true, result: await r.flight }
      }
      const running = r.flight
      await running
      // An obsolete runtime or a flight not cleared (shutdown) ends the wait without a read.
      if (this.stopped || this.runtime.get(c.id) !== r || r.flight === running) return null
    }
    // Spec L7: an account of a removed source is never collected.
    if (this.stopped || !this.enabled || removedSource(c)) return null
    // Spec L5, A9 and the partial contract: a manual refresh honours only the 60-second limits and
    // provider retry deadlines; it ignores the adapter minimum interval, growing backoff and
    // suspension. Retry is per source, so blocked sources keep their typed result.
    let refreshSources: string[] | undefined
    let refreshSubscriptions: string[] | null = null
    if (explicit) {
      const plan = this.manualPlan(c, r, this.subscriptionSupport(c), subscriptionId)
      if ('skip' in plan)
        return {
          connectionId: c.id,
          ...(subscriptionId === undefined ? {} : { subscriptionId }),
          until: new Date(plan.skip.until).toISOString(),
          reason: plan.skip.reason,
        }
      refreshSources = plan.sources
      refreshSubscriptions = plan.subscriptions
    } else if (r.suspended || this.now() < r.due) return null
    let minimum = 60_000
    try {
      const adapter = this.adapter(c)
      if (!adapter.enabled) return null
      minimum = Math.max(60_000, adapter.minimumRefreshSeconds * 1000)
    } catch {
      /* Collection reports the actionable configuration failure. */
    }
    const selection = refreshSubscriptions
    const revision = this.revision,
      controller = new AbortController(),
      startedAt = this.now()
    r.controller = controller
    r.refreshing = true
    r.suspended = false
    // NEKODE-211 P5: a disabled or stopped plugin gets no request, so its failure restores these.
    const manualStartedAt = r.manualStartedAt
    const subscriptionManualStartedAt = new Map(r.subscriptionManualStartedAt)
    if (explicit && selection === null) r.manualStartedAt = startedAt
    for (const id of selection ?? []) r.subscriptionManualStartedAt.set(id, startedAt)
    r.due = startedAt + minimum
    r.flightAction = explicit ? 'refresh' : 'read'
    r.flightSubscriptions = explicit ? selection : undefined
    r.flight = (async () => {
      try {
        const loaded = await this.load(
          c,
          controller.signal,
          explicit ? 'refresh' : 'read',
          startedAt,
          refreshSources,
          selection ?? undefined,
        )
        if (
          controller.signal.aborted ||
          revision !== this.revision ||
          this.runtime.get(c.id) !== r ||
          this.stopped
        )
          return
        const sub = loaded.report
        if (loaded.refreshableSubscriptions !== null)
          r.refreshableSubscriptions = loaded.refreshableSubscriptions
        // A rename during the read keeps it (spec rule 2); show the current label.
        sub.label = this.settings.connections.find((p) => p.id === c.id)?.label ?? sub.label
        const now = this.now()
        const receivedAt = new Date(now).toISOString()
        const refresh = explicit ? loaded.refresh : null
        // Spec A11: metrics of subscriptions outside the selection keep their values and dates.
        const keepMissing = (metric: UsageMetric) =>
          refreshSources !== undefined ||
          (selection !== null && !selection.includes(metric.subscriptionId))
        if (refresh || selection) {
          // U3: retained metrics keep their declarations; a declaration that no metric references
          // and this response does not repeat is dropped.
          const declarations = combineSubscriptions(r.subscription, sub, selection)
          const declared = new Set(sub.subscriptions.map((declaration) => declaration.id))
          sub.metrics = mergePartialMetrics(
            r.subscription,
            sub,
            refresh?.sources.flatMap((source) => source.windows) ?? [],
            receivedAt,
            keepMissing,
            declarations,
            selection,
          )
          const referenced = new Set(sub.metrics.map((metric) => metric.subscriptionId))
          sub.subscriptions = declarations.filter(
            (declaration) => referenced.has(declaration.id) || declared.has(declaration.id),
          )
          sub.status = sub.metrics.some((metric) => metric.state !== 'unavailable')
            ? 'available'
            : 'unavailable'
        } else {
          sub.metrics = sub.metrics.map((metric) =>
            acceptMetric(
              metric,
              r.subscription?.metrics.find((m) => m.id === metric.id),
              receivedAt,
            ),
          )
        }
        r.subscription = sub
        if (explicit)
          r.refreshResult = refresh
            ? mergeRefreshResult(
                r.refreshResult,
                refresh,
                refreshSources !== undefined || selection !== null,
              )
            : null
        if (
          this.settings.pin?.connectionId === c.id &&
          !sub.metrics.some((m) => m.id === this.settings.pin?.metricId)
        ) {
          const settings = { ...this.settings, pin: null }
          this.deps.state.transaction(() =>
            this.deps.state.set(
              USAGE_STATE_KEY,
              JSON.stringify(this.storedForm(settings, this.pendingServiceIds)),
            ),
          )
          this.settings = settings
        }
        // An automatic read keeps a provider retry deadline from a failed manual refresh (L5).
        if (explicit) {
          r.refreshError = null
          r.retryUntil = 0
        }
        r.error = null
        r.failures = 0
        r.suspended = false
        this.persistCache()
        this.exportDocument()
        return refresh ?? undefined
      } catch (error) {
        if (
          controller.signal.aborted ||
          revision !== this.revision ||
          this.runtime.get(c.id) !== r ||
          this.stopped
        )
          return
        const failure = safeFailure(error)
        if (error instanceof UsagePluginUnavailableError || !this.resolvable(c)) {
          // NEKODE-211 P5: not a provider failure, also when the plugin is missing. No backoff, suspension or retry deadline; the
          // next due read checks the plugin again. Cache and pin stay.
          if (explicit) {
            r.refreshError = failure
            r.manualStartedAt = manualStartedAt
            r.subscriptionManualStartedAt = subscriptionManualStartedAt
            this.persistRefreshResults()
          } else r.error = failure
          this.exportDocument()
          return
        }
        const retryUntil =
          failure.code === 'rate_limited' && failure.retryAfterSeconds
            ? this.now() + failure.retryAfterSeconds * 1000
            : 0
        if (explicit || retryUntil > 0) r.retryUntil = retryUntil
        if (explicit) {
          // NEKODE-147: a failed manual refresh stays with this account and leaves automatic
          // reads on their adapter-minimum schedule; only read failures back off or suspend.
          r.refreshError = failure
        } else {
          r.error = failure
          r.failures++
          r.suspended = ['auth', 'unsupported', 'config'].includes(failure.code)
          if (!r.suspended) {
            r.due =
              this.now() +
              Math.max(
                minimum,
                Math.min(300, 60 * 2 ** Math.min(r.failures - 1, 3)) * 1000,
                (failure.retryAfterSeconds ?? 0) * 1000,
              )
          }
        }
        this.exportDocument()
        if (explicit) this.persistRefreshResults()
      } finally {
        if (revision === this.revision && this.runtime.get(c.id) === r) {
          r.refreshing = false
          r.flight = undefined
          r.flightAction = undefined
          r.flightSubscriptions = undefined
          r.controller = undefined
        }
      }
    })()
    return { read: true, result: await r.flight }
  }
  private document(cache = false): UsageReportDocument {
    const adapters = this.discover()
    return {
      schemaVersion: 2,
      reports: this.settings.connections
        .filter((c) => cache || (c.enabled && !this.paused(c, adapters)))
        // Without a reading or a manifest there is nothing to report for this source.
        .filter(
          (c) =>
            this.runtimeFor(c.id).subscription || removedSource(c) || this.resolvable(c, adapters),
        )
        .map((c) => {
          const r = this.runtimeFor(c.id)
          return r.subscription
            ? { ...r.subscription, status: this.failure(c, r) ? 'error' : r.subscription.status }
            : {
                id: c.id,
                serviceId: c.serviceId,
                label: c.label,
                // Exported documents keep `file` for accounts of removed passive sources (L6).
                sourceKind: removedSource(c) ? 'file' : this.adapter(c).sourceKind,
                subscriptions: [],
                metrics: [],
                status: this.failure(c, r) ? 'error' : 'unavailable',
              }
        }),
    }
  }
  private atomicWrite(
    path: string,
    document: UsageReportDocument,
    revisions?: Record<string, string>,
  ): void {
    const text = JSON.stringify(
      {
        // Retained metrics may keep a label from before a subscription rename; the adapter
        // declaration rules apply only at the adapter boundary (U4).
        ...parseUsageDocument(document, this.now(), { strict: false }),
        ...(revisions ? { connectionRevisions: revisions } : {}),
      },
      null,
      2,
    )
    if (Buffer.byteLength(text) > USAGE_MAX_BYTES)
      throw new AppError('io', 'Usage output exceeds 1 MiB.')
    const temporary = `${path}.${randomUUID()}.tmp`
    let created = false
    try {
      writeFileSync(temporary, text, { flag: 'wx', mode: 0o600 })
      created = true
      renameSync(temporary, path)
    } finally {
      if (created && existsSync(temporary)) unlinkSync(temporary)
    }
  }
  /** Restore the typed manual-refresh outcome only for the matching connection revision. */
  private loadRefreshResults(): void {
    if (!existsSync(this.refreshResultsPath)) return
    try {
      const raw = usageObject(this.readJson(this.refreshResultsPath))
      const revisions =
        raw.connectionRevisions === undefined ? {} : connectionRevisions(raw.connectionRevisions)
      const results = raw.results === undefined ? {} : usageObject(raw.results)
      // A file written before NEKODE-191 carries agent ids under another key; it is not read.
      const refreshables =
        raw.refreshableSubscriptions === undefined ? {} : usageObject(raw.refreshableSubscriptions)
      for (const c of this.settings.connections) {
        if (!revisions[c.id] || revisions[c.id] !== this.connectionRevisions[c.id]) continue
        const r = this.runtimeFor(c.id)
        const value = results[c.id]
        if (value !== undefined) {
          // Structural validation only: the stored result predates the merged report and its
          // failed windows intentionally have no metric in the current document.
          r.refreshResult = parseUsageRefreshResult(value, undefined, this.now())
        }
        const listed = refreshables[c.id]
        if (listed !== undefined)
          r.refreshableSubscriptions = parseUsageRefreshableSubscriptions(listed)
      }
    } catch {
      this.cacheError = 'Cannot load usage refresh results. Refresh the account to restore them.'
    }
  }
  /**
   * Persist per-source retry deadlines and the typed outcome under the usage cache, keyed by the
   * connection revision. The export document never carries this attempt metadata.
   */
  private persistRefreshResults(): void {
    try {
      const results: Record<string, UsageRefreshResult> = {}
      const refreshableSubscriptions: Record<string, string[]> = {}
      for (const c of this.settings.connections) {
        const r = this.runtime.get(c.id)
        if (r?.refreshResult) results[c.id] = r.refreshResult
        if (r?.refreshableSubscriptions !== null && r?.refreshableSubscriptions !== undefined)
          refreshableSubscriptions[c.id] = r.refreshableSubscriptions
      }
      const text = JSON.stringify(
        { connectionRevisions: this.connectionRevisions, results, refreshableSubscriptions },
        null,
        2,
      )
      if (Buffer.byteLength(text) > USAGE_MAX_BYTES)
        throw new AppError('io', 'Usage refresh results exceed 1 MiB.')
      mkdirSync(this.cacheDirectory, { recursive: true })
      const temporary = `${this.refreshResultsPath}.${randomUUID()}.tmp`
      let created = false
      try {
        writeFileSync(temporary, text, { flag: 'wx', mode: 0o600 })
        created = true
        renameSync(temporary, this.refreshResultsPath)
      } finally {
        if (created && existsSync(temporary)) unlinkSync(temporary)
      }
    } catch {
      this.cacheError =
        'Cannot write usage refresh results. Current data remains available until restart.'
    }
  }
  private persistCache(): void {
    try {
      if (this.settings.connections.some((c) => !this.connectionRevisions[c.id])) {
        const revisions = Object.fromEntries(
          this.settings.connections.map((c) => [
            c.id,
            this.connectionRevisions[c.id] ?? randomUUID(),
          ]),
        )
        this.deps.state.transaction(() =>
          this.deps.state.set(CONNECTION_REVISIONS_KEY, JSON.stringify(revisions)),
        )
        this.connectionRevisions = revisions
      }
      mkdirSync(this.cacheDirectory, { recursive: true })
      this.checkedPath(this.cachePath, false)
      this.atomicWrite(this.cachePath, this.document(true), this.connectionRevisions)
      this.cacheError = null
      this.persistRefreshResults()
    } catch {
      this.cacheError = 'Cannot write usage cache. Current data remains available until restart.'
    }
  }
  private exportDocument(): void {
    // While the switch is off nothing is written; the last export and its error are retained.
    if (!this.enabled) return
    if (!this.settings.export.enabled) {
      this.exportError = null
      return
    }
    try {
      this.validatePaths(this.settings)
      const path = this.settings.export.path
      if (!path) throw new AppError('config', 'Choose an output file for usage export.')
      this.atomicWrite(path, this.document())
      this.exportError = null
    } catch {
      this.exportError =
        'Usage export failed. Check the output path and permissions; the previous file is retained.'
    }
  }
  shutdown(): void {
    this.stopped = true
    this.revision++
    if (this.timer) clearInterval(this.timer)
    this.cancelRequests()
  }
}
