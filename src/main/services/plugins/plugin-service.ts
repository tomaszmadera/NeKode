import { spawn as nodeSpawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
} from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { isNewerRelease } from '@shared/app-version'
import { isNotificationKind, type NotificationKind } from '@shared/contracts/notifications-contract'
import {
  isPluginEditorRevision,
  isPluginEditorText,
  type LegacyUserAdapterNotice,
  PLUGIN_AI_RUN_ERROR_CODE,
  PLUGIN_AI_RUN_METHOD,
  PLUGIN_API_VERSIONS,
  PLUGIN_SLOT_LABEL,
  type PluginCapability,
  type PluginConfigField,
  type PluginConfigInput,
  type PluginConfigValue,
  type PluginEditorAction,
  type PluginEditorValue,
  type PluginEnvironmentOption,
  type PluginInfo,
  type PluginInstallPreview,
  type PluginProjectOverride,
  type PluginProjectOverrideInput,
  type PluginSlot,
  type PluginStatus,
  type PluginsChangedEvent,
  type PluginUpdateInfo,
  type PluginUpdatePreview,
  type PluginView,
  QUICK_NOTES_DIRECTORY_ENV,
  QUICK_NOTES_PLUGIN_ID,
} from '@shared/contracts/plugins-contract'
import {
  isQuickNotesAction,
  isQuickNotesResult,
  QUICK_NOTES_RPC_METHOD,
  type QuickNotesAction,
  type QuickNotesResult,
} from '@shared/contracts/quick-notes-contract'
import { AI_HEADLESS_ERROR, IPC_CHANNEL, type Unsubscribe } from '@shared/ipc-contract'
import { AppError } from '@shared/ipc-error'
import type { SafeStorageLike } from '../kanban/kanban-service'
import type { NotificationService } from '../notifications/notification-service'
import {
  HostExecRunner,
  parseExecParams,
  RPC_INVALID_PARAMS,
  RPC_METHOD_NOT_FOUND,
} from './host-exec'
import {
  detectLegacyAdapterManifest,
  legacyAdapterMigrationMessage,
  scanLegacyUserAdapters,
} from './legacy-adapters'
import {
  type DiscoveredPlugin,
  discoverPlugins,
  PLUGIN_MANIFEST_FILE,
  type PluginManifest,
  readPluginDirectory,
} from './manifest'
import {
  createAbortError,
  type KillTreeFn,
  killPluginTree,
  PLUGIN_DOMAIN_MAX_LINE_BYTES,
  PLUGIN_MAX_LINE_BYTES,
  PluginConnection,
  PluginRpcError,
  RpcRequestError,
  type SpawnFn,
} from './plugin-connection'
import {
  buildStoredConfig,
  effectiveConfig,
  mergeProjectConfig,
  overridableSchema,
  overrideEnablement,
  PLUGINS_STATE_KEY,
  PROJECT_PLUGINS_KEY_PREFIX,
  parseProjectOverrides,
  parseStoredState,
  projectPluginsKey,
  rendererConfig,
  type StoredPluginSettings,
  type StoredPluginsState,
  type StoredProjectOverride,
  type StoredProjectOverrides,
  settingsKey,
  storedEnabled,
  storedSlots,
} from './plugin-settings'
import { ViewError, validateEditorValue, validateView, viewHasAction, viewHasLink } from './view'

/** Spec rule 7 and 13 deadlines. */
export const PLUGIN_INITIALIZE_DEADLINE_MS = 10_000
export const PLUGIN_ACTION_DEADLINE_MS = 60_000
/** Spec rule 9 crash policy. */
export const PLUGIN_RESTART_DELAYS_MS = [1000, 2000, 4000, 8000, 16_000, 30_000]
export const PLUGIN_CRASH_LIMIT = 5
export const PLUGIN_CRASH_WINDOW_MS = 5 * 60_000
/**
 * Fixture seam read by the bundled usage plugins (usage-quota spec NEKODE-211 P10): only an
 * unpackaged (development or smoke) app passes it to plugin processes.
 */
export const USAGE_TEST_BASE_URL_ENV = 'NEKODE_USAGE_TEST_BASE_URL'
/** Notifications spec rule 17: at most 5 plugin notifications in any 10 s window. */
export const PLUGIN_NOTIFICATION_LIMIT = 5
export const PLUGIN_NOTIFICATION_WINDOW_MS = 10_000
export const PLUGIN_NOTIFICATION_RATE_LIMIT_MESSAGE =
  'Some notifications from this plugin were hidden because it sent too many.'
/** Notifications spec rule 20: shorter secret values are not redacted. */
const PLUGIN_NOTIFICATION_SECRET_MIN = 4
const ACTION_ERROR_MAX = 200
const WSL_LIST_CACHE_MS = 30_000
/** Channel the typed errors of a plugin `ai/run` name (ai-profiles spec rule 20). */
const AI_RUN_CHANNEL = 'plugins:aiRun'

/**
 * Host API 5 AI access (ai-profiles spec rules 18-21). Main resolves and
 * re-reads profiles; a plugin never supplies a profile definition.
 */
export interface PluginAiHost {
  /** Why a profile id cannot be an `aiProfile` value, or null when it exists with headless mode. */
  profileProblem(profileId: string): string | null
  /** Rule 15 from step 3: the project's default AI profile, then the app default; null when none. */
  defaultProfileId(projectId: string | null): string | null
  /** One headless run in the project's environment, locally when `projectId` is null. */
  run(
    profileId: string,
    projectId: string | null,
    prompt: string,
    signal: AbortSignal,
  ): Promise<string>
}

export interface PluginStateStore {
  get(key: string): string | null
  set(key: string, value: string): void
  delete(key: string): void
  listPrefix(prefix: string): Array<{ key: string; value: string }>
  transaction<T>(operation: () => T): T
}

export interface PluginServiceDeps {
  state: PluginStateStore
  userPluginsDir: string
  quickNotesDirectory?: string
  bundledDirectories: readonly string[]
  safeStorage?: SafeStorageLike
  host: { name: string; version: string }
  /** Session notification history for API 4 `notification/show` (notifications spec rule 14). */
  notifications: Pick<NotificationService, 'showFromPlugin'>
  openExternal(url: string): Promise<void>
  listWslDistributions(): Promise<string[]>
  /** Native folder picker for `Install plugin…` (spec rule 25); null on cancel. */
  pickFolder?: () => Promise<string | null>
  /** Native file picker for API 3 `file` config fields; null on cancel. */
  pickFile?: () => Promise<string | null>
  /** `<userData>` directory used to scan legacy `*-adapters` folders for migration notices. */
  userDataPath?: string
  /** `app.isPackaged`: a packaged app removes test seams from plugin environments (rule 9). */
  packaged?: boolean
  /** Whether a project id names an existing project (project overrides, rule 23). */
  projectExists?: (projectId: string) => boolean
  /** Name of an existing project, null when it no longer exists (ai-profiles rule 18 messages). */
  projectName?: (projectId: string) => string | null
  /** Host API 5 `aiProfile` fields and `ai/run`; without it `ai/run` fails explicitly. */
  ai?: PluginAiHost
  /** Project selected at app start; the renderer reports later changes. */
  activeProjectId?: string | null
  platform?: NodeJS.Platform
  spawn?: SpawnFn
  killTree?: KillTreeFn
  now?: () => number
  log?: (message: string) => void
}

type Phase = 'stopped' | 'starting' | 'running' | 'backoff' | 'crashed'

/** Descriptor returned by `PluginService.listByCapability` for domain services. */
export interface DomainPluginDescriptor {
  id: string
  name: string
  version: string
  source: DiscoveredPlugin['source']
  directory: string
  manifest: PluginManifest
  status: PluginStatus
  enabled: boolean
  running: boolean
}

/** A discovered plugin that declares a capability but cannot start (`invalid`, `incompatible`). */
export interface UnavailableDomainPlugin {
  id: string
  name: string
  directory: string
  status: 'invalid' | 'incompatible'
  error: string
}

export interface DomainInvokeOptions {
  timeoutMs?: number
  signal?: AbortSignal
}

interface Runtime {
  plugin: DiscoveredPlugin
  phase: Phase
  connection: PluginConnection | null
  exec: HostExecRunner | null
  /** Bumped on every start and stop so events of an older process are ignored. */
  generation: number
  instanceId: string
  initialized: boolean
  readyPromise: Promise<void> | null
  resolveReady: (() => void) | null
  rejectReady: ((error: Error) => void) | null
  view: PluginView | null
  viewError: string | null
  pluginError: string | null
  lastError: string | null
  stderrTail: string
  crashTimes: number[]
  restartTimer: ReturnType<typeof setTimeout> | null
  stableTimer: ReturnType<typeof setTimeout> | null
  /** Serializes start and stop of this plugin. */
  lifecycle: Promise<void>
  actions: Map<string, Promise<PluginEditorValue | undefined>>
  /** Effective config last sent to the process. */
  sentConfig: string
  /**
   * Secret values sent to the current process (initialize and every
   * `config/changed`); it may still use an old one (notifications rule 20).
   */
  sentSecrets: Set<string>
  /** The one `ai/run` in flight (ai-profiles rule 21), with the plugin's request id. */
  aiRun: { requestId: string | number; controller: AbortController } | null
}

/**
 * Plugin host (docs/features/plugin-system/spec.md): discovery, one
 * long-lived JSON-RPC process per enabled plugin, restart with backoff,
 * configuration, views and action routing.
 */
export class PluginService {
  private readonly runtimes = new Map<string, Runtime>()
  private readonly listeners = new Set<(event: PluginsChangedEvent) => void>()
  private visible = false
  quickNotesQuitWarning = false

  setQuickNotesQuitWarning(atRisk: boolean): void {
    this.quickNotesQuitWarning = atRisk
  }
  private shuttingDown = false
  private wslCache: { at: number; names: Promise<string[]> } | null = null
  private activeProjectId: string | null
  /** The folder `install` validated, waiting for the trust confirmation (rule 25). */
  private pendingInstall: { token: string; source: string; id: string } | null = null
  /** The local source validated for `prepareUpdate`, waiting for trust confirmation (rules 26a-26d). */
  private pendingUpdate: {
    token: string
    pluginId: string
    source: string
    version: string
    installedVersion: string
  } | null = null
  /** Parsed `project.plugins:*` rows for list(); cleared on every write to them. */
  private projectEnablementCache: Array<{
    projectId: string
    overrides: StoredProjectOverrides | null
  }> | null = null
  /** Serializes install, remove and reload, which rewrite the plugin registry. */
  private registry: Promise<unknown> = Promise.resolve()
  private readonly spawn: SpawnFn
  private readonly killTree: KillTreeFn
  private readonly platform: NodeJS.Platform
  private readonly now: () => number
  /**
   * Per plugin id rate-limit state (notifications spec rule 17); kept across
   * restarts so a crash loop cannot reset it.
   */
  private readonly notificationRates = new Map<
    string,
    { accepted: number[]; noticeAt: number | null; dropped: number }
  >()
  /**
   * Plugin ids with an `ai/run` that has not settled yet (ai-profiles rule
   * 21). A cancelled run keeps its slot until its CLI is gone, across a
   * restart that replaces the plugin process or its runtime.
   */
  private readonly aiRunPlugins = new Set<string>()

  constructor(private readonly deps: PluginServiceDeps) {
    this.spawn = deps.spawn ?? nodeSpawn
    this.killTree = deps.killTree ?? ((child) => killPluginTree(child))
    this.platform = deps.platform ?? process.platform
    this.now = deps.now ?? Date.now
    this.activeProjectId = deps.activeProjectId ?? null
  }

  /** Discovers plugins and starts every enabled valid one (spec rule 6). */
  startAll(): void {
    for (const plugin of discoverPlugins(this.deps.userPluginsDir, this.deps.bundledDirectories)) {
      this.runtimes.set(plugin.id, this.newRuntime(plugin))
      if (plugin.status !== 'ok') this.log(`${plugin.id}: ${plugin.error}`)
    }
    // Corrupt stored settings show as an error on each plugin, not an app start failure.
    const stateError = this.stateError()
    if (stateError) {
      this.log(stateError)
      this.emit()
      return
    }
    for (const runtime of this.runtimes.values())
      if (runtime.plugin.status === 'ok' && this.isEnabled(runtime)) this.queueStart(runtime)
    this.emit()
  }

  list(): PluginInfo[] {
    let state: StoredPluginsState = {}
    let stateError: string | null = null
    try {
      state = this.readState()
    } catch (error) {
      stateError = (error as Error).message
    }
    const projects = this.projectEnablementSource()
    return [...this.runtimes.values()].map((runtime) => {
      const info = this.info(runtime, state, projects)
      if (!stateError || runtime.plugin.status !== 'ok') return info
      return { ...info, status: 'error', error: stateError, view: null }
    })
  }

  onChanged(callback: (event: PluginsChangedEvent) => void): Unsubscribe {
    this.listeners.add(callback)
    return () => this.listeners.delete(callback)
  }

  async setEnabled(pluginId: string, enabled: boolean): Promise<void> {
    const runtime = this.runnable(pluginId, IPC_CHANNEL.pluginsSetEnabled)
    this.updateStored(runtime, (stored) => ({ ...stored, enabled }))
    if (enabled) runtime.crashTimes = []
    // A project `On` override keeps the process for the active project (rule 23).
    if (this.isEnabled(runtime)) {
      if (runtime.phase === 'stopped' || runtime.phase === 'crashed') this.queueStart(runtime)
    } else {
      await this.queueStop(runtime)
    }
    this.emit()
  }

  /** `Restart` in settings: stop, reset the crash counter, start (spec rule 9). */
  async restart(pluginId: string): Promise<void> {
    const runtime = this.runnable(pluginId, IPC_CHANNEL.pluginsRestart)
    if (!this.isEnabled(runtime))
      throw new AppError(
        'validation',
        'Enable the plugin before restarting it.',
        IPC_CHANNEL.pluginsRestart,
      )
    runtime.crashTimes = []
    await this.queueStop(runtime)
    await this.queueStart(runtime)
  }

  saveConfig(pluginId: string, input: PluginConfigInput): void {
    const channel = IPC_CHANNEL.pluginsSaveConfig
    const runtime = this.runnable(pluginId, channel)
    const schema = runtime.plugin.manifest?.configSchema ?? []
    const state = this.readState()
    const previous = state[settingsKey(runtime.plugin)]?.config ?? {}
    const config = buildStoredConfig(schema, input, previous, this.deps.safeStorage, channel)
    this.checkAiProfiles(schema, config, channel)
    this.updateStored(runtime, (stored) => ({ ...stored, config }))
    this.sendConfigIfChanged(runtime)
    this.emit()
  }

  /** `Display in` (spec rule 21). Only slots the manifest offers; no restart. */
  saveSlots(pluginId: string, slots: PluginSlot[]): void {
    const channel = IPC_CHANNEL.pluginsSaveSlots
    const runtime = this.runnable(pluginId, channel)
    const offered = runtime.plugin.manifest?.slots ?? []
    const rejected = slots.find((slot) => !offered.includes(slot))
    if (rejected !== undefined)
      throw new AppError(
        'validation',
        `This plugin cannot be shown in ${PLUGIN_SLOT_LABEL[rejected]}.`,
        channel,
      )
    this.updateStored(runtime, (stored) => ({ ...stored, slots: [...new Set(slots)] }))
    this.emit()
  }

  async quickNotes(instanceId: string, action: QuickNotesAction): Promise<QuickNotesResult> {
    const channel = IPC_CHANNEL.pluginsQuickNotes
    const runtime = this.runtimes.get(QUICK_NOTES_PLUGIN_ID)
    if (
      !instanceId ||
      !runtime?.connection ||
      this.shuttingDown ||
      this.list().find((plugin) => plugin.id === QUICK_NOTES_PLUGIN_ID)?.quickNotesInstanceId !==
        instanceId
    )
      throw new AppError('conflict', 'Quick notes is no longer available.', channel)
    if (!isQuickNotesAction(action))
      throw new AppError('validation', 'The Quick notes action is invalid.', channel)
    const connection = runtime.connection
    let result: unknown
    try {
      result = await connection.request(QUICK_NOTES_RPC_METHOD, action, PLUGIN_ACTION_DEADLINE_MS)
    } catch (error) {
      if (error instanceof PluginRpcError)
        throw new AppError('adapter', error.rpc.message.slice(0, ACTION_ERROR_MAX), channel)
      if (error instanceof AppError && error.code === 'timeout')
        throw new AppError('timeout', 'Quick notes did not finish the action within 60 s.', channel)
      throw new AppError('protocol', 'Quick notes stopped before finishing the action.', channel)
    }
    if (runtime.connection !== connection || runtime.instanceId !== instanceId)
      throw new AppError('conflict', 'Quick notes restarted before confirming the action.', channel)
    if (!isQuickNotesResult(action, result))
      throw new AppError('protocol', 'Quick notes returned an invalid result.', channel)
    return result
  }

  async invokeAction(
    pluginId: string,
    actionId: string,
    targetId: string,
    editor?: PluginEditorAction,
  ): Promise<PluginEditorValue | undefined> {
    const channel = IPC_CHANNEL.pluginsInvokeAction
    const runtime = this.runtimes.get(pluginId)
    if (runtime?.phase !== 'running' || !runtime.connection || !runtime.initialized)
      throw new AppError('conflict', 'The plugin is not running.', channel)
    // Spec rule 20: only an action present in the current view reaches the plugin.
    if (editor) {
      const info = this.list().find((plugin) => plugin.id === pluginId)
      const shown = info?.view?.editor
      if (
        info?.editorInstanceId !== editor.instanceId ||
        !info?.displaySlots.includes('titleBar') ||
        shown?.id !== targetId ||
        shown.saveActionId !== actionId
      )
        throw new AppError('conflict', 'This editor is no longer available.', channel)
      if (
        editor.kind === 'save' &&
        (!isPluginEditorText(editor.text) || !isPluginEditorRevision(editor.revision))
      )
        throw new AppError('validation', 'The editor update is invalid.', channel)
    } else if (!viewHasAction(runtime.view, actionId, targetId)) {
      throw new AppError('validation', 'This action is not in the current plugin view.', channel)
    }
    const key = `${actionId}\u0000${targetId}\u0000${editor?.kind ?? ''}`
    const inFlight = runtime.actions.get(key)
    if (inFlight && editor?.kind === 'save')
      throw new AppError('conflict', 'An editor save is already in progress.', channel)
    if (inFlight) return inFlight
    const connection = runtime.connection
    const params =
      editor?.kind === 'save'
        ? {
            actionId,
            targetId,
            editor: { kind: 'save', text: editor.text, revision: editor.revision },
          }
        : editor
          ? { actionId, targetId, editor: { kind: 'read' } }
          : { actionId, targetId }
    const call = connection
      .request('action/invoke', params, PLUGIN_ACTION_DEADLINE_MS)
      .then(
        (result) => {
          if (!editor) return
          const currentEditor = runtime.view?.editor
          if (
            runtime.connection !== connection ||
            runtime.instanceId !== editor.instanceId ||
            currentEditor?.id !== targetId ||
            currentEditor.saveActionId !== actionId
          )
            throw new AppError('protocol', 'The editor changed.', channel)
          try {
            const value = validateEditorValue(result)
            if (
              editor.kind === 'save' &&
              (value.text !== editor.text || value.revision <= editor.revision)
            )
              throw new ViewError('The save result does not confirm the submitted text.')
            return value
          } catch (error) {
            if (!(error instanceof ViewError)) throw error
            throw new AppError('protocol', error.message, channel)
          }
        },
        (error: unknown) => {
          if (error instanceof PluginRpcError)
            throw new AppError(
              'adapter',
              error.rpc.message.slice(0, ACTION_ERROR_MAX) || 'Action failed.',
              channel,
            )
          if (error instanceof AppError && error.code === 'timeout')
            throw new AppError(
              'timeout',
              'The plugin did not finish the action within 60 s.',
              channel,
            )
          throw new AppError(
            'protocol',
            'The plugin stopped before it finished the action.',
            channel,
          )
        },
      )
      .finally(() => {
        if (runtime.actions.get(key) === call) runtime.actions.delete(key)
      })
    runtime.actions.set(key, call)
    return call
  }

  async openLink(pluginId: string, href: string): Promise<void> {
    const runtime = this.runtimes.get(pluginId)
    // Spec rule 19: validated again in main; only a link of the current view opens.
    if (!runtime || !viewHasLink(runtime.view, href))
      throw new AppError(
        'validation',
        'This link is not in the current plugin view.',
        IPC_CHANNEL.pluginsOpenLink,
      )
    await this.deps.openExternal(href)
  }

  /** Native file picker for API 3 `file` config fields; returns null on cancel. */
  async pickFile(): Promise<string | null> {
    if (!this.deps.pickFile)
      throw new AppError(
        'unsupported',
        'Choosing files is not available.',
        IPC_CHANNEL.pluginsPickFile,
      )
    return this.deps.pickFile()
  }

  /** User-installed legacy adapters detected under `<userData>/*-adapters` (NEKODE-208). */
  legacyAdapters(): LegacyUserAdapterNotice[] {
    if (!this.deps.userDataPath) return []
    return scanLegacyUserAdapters(this.deps.userDataPath)
  }

  /** Main-process API: list valid plugins declaring a domain capability (NEKODE-208). */
  listByCapability(capability: PluginCapability): DomainPluginDescriptor[] {
    let state: StoredPluginsState = {}
    let stateError = false
    try {
      state = this.readState()
    } catch {
      stateError = true
    }
    const result: DomainPluginDescriptor[] = []
    for (const runtime of this.runtimes.values()) {
      const manifest = runtime.plugin.manifest
      if (runtime.plugin.status !== 'ok' || !manifest?.capabilities.includes(capability)) continue
      if (stateError) {
        result.push({
          id: runtime.plugin.id,
          name: runtime.plugin.name,
          version: runtime.plugin.version,
          source: runtime.plugin.source,
          directory: runtime.plugin.directory,
          manifest,
          status: 'error',
          enabled: false,
          running: false,
        })
        continue
      }
      const globalEnabled = storedEnabled(state[settingsKey(runtime.plugin)])
      let projectOn = false
      let projectError = false
      try {
        projectOn = overrideEnablement(this.activeOverride(runtime)) === 'on'
      } catch {
        projectError = true
      }
      const effectiveEnabled = globalEnabled || projectOn
      result.push({
        id: runtime.plugin.id,
        name: runtime.plugin.name,
        version: runtime.plugin.version,
        source: runtime.plugin.source,
        directory: runtime.plugin.directory,
        manifest,
        status: projectError ? 'error' : this.status(runtime, effectiveEnabled),
        enabled: effectiveEnabled,
        running: runtime.phase === 'running' && runtime.initialized && runtime.connection !== null,
      })
    }
    return result
  }

  /** Main-process API: invalid or incompatible plugins whose raw manifest lists `capability`. */
  unavailableByCapability(capability: PluginCapability): UnavailableDomainPlugin[] {
    const result: UnavailableDomainPlugin[] = []
    for (const { plugin } of this.runtimes.values()) {
      if (plugin.status !== 'invalid' && plugin.status !== 'incompatible') continue
      if (!plugin.declaredCapabilities?.includes(capability)) continue
      result.push({
        id: plugin.id,
        name: plugin.name,
        directory: plugin.directory,
        status: plugin.status,
        error: plugin.error ?? 'The plugin cannot start.',
      })
    }
    return result
  }

  /**
   * Main-process API: send a JSON-RPC request to a domain plugin declaring `capability`.
   * Awaits in-flight initialization when `phase === 'starting'` (or a queued start),
   * bounding total wait + request time by `timeoutMs`, and preserves `PluginRpcError`
   * and `AbortError` for domain-level mapping.
   */
  async invokeDomain<T = unknown>(
    pluginId: string,
    capability: PluginCapability,
    method: string,
    params: unknown,
    options?: DomainInvokeOptions,
  ): Promise<T> {
    if (options?.signal?.aborted) throw createAbortError()
    const runtime = this.runtimes.get(pluginId)
    if (!runtime) throw new AppError('not_found', `Plugin "${pluginId}" not found.`)
    if (runtime.plugin.status !== 'ok' || !runtime.plugin.manifest)
      throw new AppError('validation', `Plugin "${pluginId}" cannot run.`)
    if (!runtime.plugin.manifest.capabilities.includes(capability))
      throw new AppError(
        'unsupported',
        `Plugin "${pluginId}" does not declare capability "${capability}".`,
      )
    const timeoutMs = options?.timeoutMs ?? PLUGIN_ACTION_DEADLINE_MS
    const deadline = this.now() + timeoutMs
    const remainingMs = (): number => Math.max(0, deadline - this.now())
    try {
      if (runtime.phase === 'stopped') {
        // A start queued by startAll() runs on a microtask; let it enter `starting` before checking.
        await waitForReady(runtime.lifecycle, remainingMs(), options?.signal)
      }
      if (runtime.phase === 'starting' && runtime.readyPromise) {
        const left = remainingMs()
        if (left <= 0) throw new AppError('timeout', 'The plugin did not finish starting in time.')
        await waitForReady(runtime.readyPromise, left, options?.signal)
      }
    } catch (error) {
      // A failed or stopped start never sent the request: `conflict`, unlike a
      // `protocol` failure of a request the plugin received.
      if ((error as Error).name === 'AbortError') throw error
      if (error instanceof AppError && error.code === 'timeout') throw error
      throw new AppError(
        'conflict',
        `Plugin "${pluginId}" did not start: ${(error as Error).message}`,
      )
    }
    if (options?.signal?.aborted) throw createAbortError()
    if (runtime.phase !== 'running' || !runtime.connection || !runtime.initialized)
      throw new AppError('conflict', `Plugin "${pluginId}" is not running.`)
    const requestTimeoutMs = remainingMs()
    if (requestTimeoutMs <= 0)
      throw new AppError('timeout', `The plugin did not answer ${method} in time.`)
    return (await runtime.connection.request(
      method,
      params,
      requestTimeoutMs,
      undefined,
      options?.signal,
    )) as T
  }

  /** `environment` field options (spec rule 27). */
  async environmentOptions(): Promise<PluginEnvironmentOption[]> {
    if (this.platform !== 'win32') return [{ value: 'local', label: 'This computer' }]
    const names = await this.wslDistributions()
    return [
      { value: 'local', label: 'Windows' },
      ...names.map((name) => ({ value: `wsl:${name}`, label: `WSL: ${name}` })),
    ]
  }

  /**
   * `Install plugin…` step 1 (spec rule 25): folder picker in main, then
   * validation. Nothing is copied until `confirmInstall` with the token.
   */
  async install(): Promise<PluginInstallPreview> {
    const channel = IPC_CHANNEL.pluginsInstall
    if (!this.deps.pickFolder)
      throw new AppError('unsupported', 'Installing plugins is not available.', channel)
    const folder = await this.deps.pickFolder()
    if (folder === null) return { status: 'canceled' }
    // The real path: a symlinked folder is copied as its content, and the
    // plugins-folder check sees where it really points.
    const source = canonicalFolder(folder, channel)
    const plugin = this.readInstallable(source, channel)
    this.checkInstallTarget(plugin.id, channel)
    const current = this.runtimes.get(plugin.id)
    const replaces =
      current && current.plugin.source !== 'bundled'
        ? { name: current.plugin.name, version: current.plugin.version }
        : null
    const token = randomUUID()
    this.pendingInstall = { token, source, id: plugin.id }
    return {
      status: 'confirm',
      token,
      id: plugin.id,
      name: plugin.name,
      version: plugin.version,
      replaces,
      overridesBundled:
        current?.plugin.source === 'bundled' || current?.plugin.source === 'overridesBundled',
    }
  }

  /**
   * `Install plugin…` step 2, after the trust confirmation: copies the folder
   * to `<userData>/plugins/<id>`, replacing a user plugin with that id after
   * stopping it. The new plugin appears disabled.
   */
  confirmInstall(token: string): Promise<void> {
    return this.serial(async () => {
      const channel = IPC_CHANNEL.pluginsConfirmInstall
      const pending = this.pendingInstall
      if (pending?.token !== token)
        throw new AppError(
          'conflict',
          'This install is no longer pending. Choose the plugin folder again.',
          channel,
        )
      this.pendingInstall = null
      this.pendingUpdate = null
      // The folder may have changed since the preview; validate it again.
      const plugin = this.readInstallable(pending.source, channel)
      if (plugin.id !== pending.id || canonicalFolder(pending.source, channel) !== pending.source)
        throw new AppError(
          'conflict',
          'The plugin folder changed after it was chosen. Choose it again.',
          channel,
        )
      // A folder that appeared at the target since the preview is never deleted.
      this.checkInstallTarget(plugin.id, channel)
      // Validate stored settings before the first file change.
      this.readState()
      this.readProjectEntries(channel)
      const key = settingsKey({ id: plugin.id, source: 'user' })
      await this.replacePluginFromSource({
        source: pending.source,
        plugin,
        token,
        channel,
        key,
        clearProjectOverrides: true,
        // New code never runs until the user enables it (rule 25).
        updateState: (state, settingsKey) => {
          state[settingsKey] = { ...state[settingsKey], enabled: false, sourceDir: pending.source }
        },
      })
    })
  }

  /** Re-evaluates local update sources and pushes the refreshed plugin list (rules 26a-26b). */
  checkUpdates(): Promise<void> {
    return this.serial(async () => {
      this.readState()
      this.emit()
    })
  }

  /**
   * `Update` step 1 (rules 26a-26d): validate the recorded source folder and
   * return a trust-confirmation preview. Nothing is copied until `confirmUpdate`.
   */
  prepareUpdate(pluginId: string): Promise<PluginUpdatePreview> {
    return this.serial(async () => {
      const channel = IPC_CHANNEL.pluginsPrepareUpdate
      const runtime = this.runnable(pluginId, channel)
      if (runtime.plugin.source === 'bundled')
        throw new AppError(
          'validation',
          'Bundled plugins cannot be updated from a local source.',
          channel,
        )
      const sourceDir = this.readState()[settingsKey(runtime.plugin)]?.sourceDir
      if (!sourceDir)
        throw new AppError(
          'validation',
          'This plugin has no recorded source folder. Install it again with Install plugin… to enable updates.',
          channel,
        )
      const source = this.readUpdateSource(sourceDir, channel)
      const plugin = this.readInstallable(source, channel)
      if (plugin.id !== runtime.plugin.id)
        throw new AppError(
          'validation',
          `The update source contains plugin "${plugin.id}", not "${runtime.plugin.id}".`,
          channel,
        )
      if (!isNewerRelease(plugin.version, runtime.plugin.version))
        throw new AppError(
          'validation',
          `No newer version is available in ${source} (installed ${runtime.plugin.version}, source ${plugin.version}).`,
          channel,
        )
      const token = randomUUID()
      this.pendingUpdate = {
        token,
        pluginId: runtime.plugin.id,
        source,
        version: plugin.version,
        installedVersion: runtime.plugin.version,
      }
      return {
        token,
        id: plugin.id,
        name: plugin.name,
        version: plugin.version,
        installedVersion: runtime.plugin.version,
        sourceDir: source,
      }
    })
  }

  /**
   * `Update` step 2 after the trust confirmation: replace the installed copy
   * from the previewed local source, preserving stored settings, project
   * overrides and enablement (rules 26a-26d).
   */
  confirmUpdate(token: string): Promise<void> {
    return this.serial(async () => {
      const channel = IPC_CHANNEL.pluginsConfirmUpdate
      const pending = this.pendingUpdate
      if (pending?.token !== token)
        throw new AppError(
          'conflict',
          'This update is no longer pending. Check for updates again.',
          channel,
        )
      this.pendingUpdate = null
      this.pendingInstall = null
      const runtime = this.runtimes.get(pending.pluginId)
      if (!runtime || runtime.plugin.source === 'bundled')
        throw new AppError('conflict', 'The plugin is no longer installed.', channel)
      if (runtime.plugin.status !== 'ok' || !runtime.plugin.manifest)
        throw new AppError('validation', 'This plugin cannot run. Fix its manifest first.', channel)
      if (runtime.plugin.version !== pending.installedVersion)
        throw new AppError(
          'conflict',
          'The installed plugin changed after the update preview. Check for updates again.',
          channel,
        )
      const staleSource = (): AppError =>
        new AppError(
          'conflict',
          'The update source changed after the preview. Check for updates again.',
          channel,
        )
      let source: string
      try {
        source = canonicalFolder(pending.source, channel)
      } catch (error) {
        if (!(error instanceof AppError)) throw error
        throw staleSource()
      }
      if (source !== pending.source) throw staleSource()
      let plugin: DiscoveredPlugin
      try {
        plugin = this.readInstallable(source, channel)
      } catch (error) {
        if (!(error instanceof AppError)) throw error
        throw staleSource()
      }
      if (plugin.id !== pending.pluginId || plugin.version !== pending.version)
        throw new AppError(
          'conflict',
          'The plugin source changed after the update preview. Check for updates again.',
          channel,
        )
      this.checkInstallTarget(plugin.id, channel)
      this.readState()
      this.readProjectEntries(channel)
      const key = settingsKey({ id: plugin.id, source: 'user' })
      await this.replacePluginFromSource({
        source,
        plugin,
        token,
        channel,
        key,
        clearProjectOverrides: false,
        updateState: (state, settingsKey) => {
          state[settingsKey] = { ...state[settingsKey], sourceDir: source }
        },
      })
    })
  }

  /**
   * `Remove` (spec rule 26): user plugins only. Stops the process, moves the
   * directory aside, deletes the plugin's stored settings, then the moved
   * folder; a bundled plugin it overrode comes back with its own settings.
   */
  remove(pluginId: string): Promise<void> {
    return this.serial(async () => {
      const channel = IPC_CHANNEL.pluginsRemove
      const runtime = this.runtimes.get(pluginId)
      if (!runtime) throw new AppError('not_found', 'Plugin not found.', channel)
      const { plugin } = runtime
      const directory = resolve(plugin.directory)
      if (plugin.source === 'bundled' || dirname(directory) !== resolve(this.deps.userPluginsDir))
        throw new AppError('validation', 'Only user plugins can be removed.', channel)
      // Validate every settings value before the first change; corrupt ones fail here.
      const key = plugin.manifest ? settingsKey(plugin) : null
      if (key) {
        this.readState()
        this.readProjectEntries(channel)
      }
      await this.queueStop(runtime)
      // Dot folders are never discovered (rule 2): a failed delete of the
      // moved folder never leaves a half-deleted plugin that starts again.
      const trash = join(dirname(directory), `.remove-${randomUUID()}`)
      try {
        try {
          renameSync(directory, trash)
        } catch (error) {
          throw new AppError(
            'io',
            `Cannot delete the plugin folder: ${(error as NodeJS.ErrnoException).code ?? (error as Error).message}`,
            channel,
          )
        }
        if (key) {
          try {
            this.updateInstallationSettings(key, channel, (state) => {
              delete state[key]
            })
          } catch (error) {
            try {
              renameSync(trash, directory)
            } catch (restoreError) {
              this.log(
                `${plugin.id}: cannot restore the plugin from ${trash}: ${(restoreError as Error).message}`,
              )
            }
            if (error instanceof AppError) throw error
            throw new AppError(
              'io',
              `Cannot delete the plugin settings: ${(error as NodeJS.ErrnoException).code ?? (error as Error).message}`,
              channel,
            )
          }
        }
        try {
          rmSync(trash, { recursive: true, force: true })
        } catch (error) {
          // The plugin is removed; the dot folder is never discovered.
          this.log(`${plugin.id}: cannot delete ${trash}: ${(error as Error).message}`)
        }
      } finally {
        // A stopped runtime never stays `Starting` after a failed delete.
        await this.rescan()
      }
    })
  }

  /** `Reload plugins` (spec rule 26). */
  reload(): Promise<void> {
    return this.serial(() => this.rescan())
  }

  /**
   * The project whose overrides apply (spec rule 23). A change sends
   * `config/changed` when the effective configuration changes and shows or
   * hides views; `Off` keeps the process running.
   */
  setActiveProject(projectId: string | null): void {
    // The renderer reports only after its startup hydration settled, so the
    // first report is the real selection.
    if (projectId === this.activeProjectId) return
    this.activeProjectId = projectId
    for (const runtime of this.runtimes.values()) {
      if (!runtime.plugin.manifest?.projectScoped) continue
      this.applyEnablement(runtime)
      this.sendConfigIfChanged(runtime)
    }
    this.emit()
  }

  /** Overrides of every runnable `projectScoped` plugin for one project, by plugin id. */
  projectOverrides(projectId: string): Record<string, PluginProjectOverride> {
    const overrides = this.readProjectOverrides(projectId, IPC_CHANNEL.pluginsProjectOverrides)
    const result: Record<string, PluginProjectOverride> = {}
    for (const runtime of this.runtimes.values()) {
      const manifest = runtime.plugin.manifest
      if (runtime.plugin.status !== 'ok' || !manifest?.projectScoped) continue
      const stored = overrides[settingsKey(runtime.plugin)]
      result[runtime.plugin.id] = {
        enabled: overrideEnablement(stored),
        ...rendererConfig(overridableSchema(manifest.configSchema), stored?.config ?? {}),
      }
    }
    return result
  }

  /** Saves one plugin's overrides for one project after validation (spec rules 23-24). */
  saveProjectOverrides(
    projectId: string,
    pluginId: string,
    input: PluginProjectOverrideInput,
  ): void {
    const channel = IPC_CHANNEL.pluginsSaveProjectOverrides
    if (this.deps.projectExists && !this.deps.projectExists(projectId))
      throw new AppError('not_found', 'Project not found.', channel)
    const runtime = this.runnable(pluginId, channel)
    const manifest = runtime.plugin.manifest
    if (!manifest?.projectScoped)
      throw new AppError('validation', 'This plugin has no project settings.', channel)
    const overrides = this.readProjectOverrides(projectId, channel)
    const key = settingsKey(runtime.plugin)
    const config = buildStoredConfig(
      overridableSchema(manifest.configSchema),
      input.config,
      overrides[key]?.config ?? {},
      this.deps.safeStorage,
      channel,
    )
    this.checkAiProfiles(manifest.configSchema, config, channel)
    if (input.enabled === 'inherit' && Object.keys(config).length === 0) delete overrides[key]
    else overrides[key] = { enabled: input.enabled, config }
    this.projectEnablementCache = null
    if (Object.keys(overrides).length === 0) this.deps.state.delete(projectPluginsKey(projectId))
    else this.deps.state.set(projectPluginsKey(projectId), JSON.stringify(overrides))
    if (projectId === this.activeProjectId) {
      this.applyEnablement(runtime)
      this.sendConfigIfChanged(runtime)
    }
    this.emit()
  }

  /**
   * Plugin `aiProfile` values that select a profile, global and per existing
   * project, named for the ai-profiles rule 18 refusal. A corrupt stored
   * value of the global settings or of an existing project fails, so a
   * profile is never deleted past an unreadable reference.
   */
  aiProfileReferences(profileId: string, channel: string): string[] {
    const places: string[] = []
    let state: StoredPluginsState | null = null
    let projects: Array<{ name: string; overrides: StoredProjectOverrides }> | null = null
    for (const runtime of this.runtimes.values()) {
      const manifest = runtime.plugin.manifest
      const field = manifest?.configSchema.find((entry) => entry.type === 'aiProfile')
      if (runtime.plugin.status !== 'ok' || !manifest || !field) continue
      const key = settingsKey(runtime.plugin)
      state ??= this.readState()
      if (state[key]?.config?.[field.key] === profileId)
        places.push(`Plugin "${manifest.name}": ${field.label}`)
      if (!manifest.projectScoped || !field.projectOverridable) continue
      projects ??= this.deps.state.listPrefix(PROJECT_PLUGINS_KEY_PREFIX).flatMap((entry) => {
        const projectId = entry.key.slice(PROJECT_PLUGINS_KEY_PREFIX.length)
        const name = this.deps.projectName ? this.deps.projectName(projectId) : projectId
        // An override of a removed project has no settings page and never runs,
        // so it is skipped before parsing: a corrupt one cannot block deletion.
        if (name === null) return []
        return [{ name, overrides: this.parseProjectEntry(entry.value, channel) }]
      })
      for (const project of projects) {
        if (project.overrides[key]?.config?.[field.key] !== profileId) continue
        places.push(`Plugin "${manifest.name}" in project "${project.name}": ${field.label}`)
      }
    }
    return places
  }

  /** Window visibility (spec rule 10). The process keeps running. */
  setVisible(visible: boolean): void {
    if (visible === this.visible) return
    this.visible = visible
    for (const runtime of this.runtimes.values())
      if (runtime.initialized) runtime.connection?.notify('visibility/changed', { visible })
  }

  /** App quit: stop every plugin in parallel (spec rule 8); never rejects. */
  async shutdown(): Promise<void> {
    this.shuttingDown = true
    await Promise.all(
      [...this.runtimes.values()].map((runtime) => this.queueStop(runtime).catch(() => undefined)),
    )
  }

  // -------------------------------------------------------------------------

  private newRuntime(plugin: DiscoveredPlugin): Runtime {
    return {
      plugin,
      phase: 'stopped',
      connection: null,
      exec: null,
      generation: 0,
      instanceId: '',
      initialized: false,
      readyPromise: null,
      resolveReady: null,
      rejectReady: null,
      view: null,
      viewError: null,
      pluginError: null,
      lastError: null,
      stderrTail: '',
      crashTimes: [],
      restartTimer: null,
      stableTimer: null,
      lifecycle: Promise.resolve(),
      actions: new Map(),
      sentConfig: '',
      sentSecrets: new Set(),
      aiRun: null,
    }
  }

  private log(message: string): void {
    ;(this.deps.log ?? ((text: string) => console.error(text)))(`[plugins] ${message}`)
  }

  private serial<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.registry.then(operation)
    this.registry = result.catch(() => undefined)
    return result
  }

  /** Validates that a recorded local update folder still exists and resolves it. */
  private readUpdateSource(sourceDir: string, channel: string): string {
    let isDirectory = false
    try {
      isDirectory = statSync(sourceDir).isDirectory()
    } catch {
      isDirectory = false
    }
    if (!isDirectory)
      throw new AppError(
        'validation',
        `The update source folder is not available: ${sourceDir}`,
        channel,
      )
    return canonicalFolder(sourceDir, channel)
  }

  /**
   * Copies a validated plugin folder into `<userData>/plugins/<id>` through
   * staging and backup, replacing the old copy after stopping it. Shared by
   * `Install plugin…` and trust-confirmed local updates.
   */
  private async replacePluginFromSource(options: {
    source: string
    plugin: DiscoveredPlugin
    token: string
    channel: string
    key: string
    clearProjectOverrides: boolean
    updateState: (state: StoredPluginsState, key: string) => void
  }): Promise<void> {
    const { source, plugin, token, channel, key, clearProjectOverrides, updateState } = options
    const userDir = resolve(this.deps.userPluginsDir)
    const target = join(userDir, plugin.id)
    // Dot folders are never discovered (rule 2).
    const staging = join(userDir, `.install-${token}`)
    const backup = join(userDir, `.backup-${token}`)
    const replaced = this.runtimes.get(plugin.id)
    // checkInstallTarget left the target free or the replaced plugin's folder.
    const replacedDir =
      replaced && replaced.plugin.source !== 'bundled' ? resolve(replaced.plugin.directory) : null
    mkdirSync(userDir, { recursive: true })
    try {
      let backedUp = false
      let installed = false
      // The step a failure names in its message.
      let step = 'copy the plugin'
      try {
        // verbatimSymlinks: relative links inside the plugin stay relative.
        cpSync(source, staging, { recursive: true, verbatimSymlinks: true })
        if (replaced && replacedDir !== null) {
          await this.queueStop(replaced)
          step = 'move the old version aside'
          renameSync(replacedDir, backup)
          backedUp = true
        }
        step = 'move the new version into place'
        renameSync(staging, target)
        installed = true
        step = 'save the plugin settings'
        this.updateInstallationSettings(
          key,
          channel,
          (state) => updateState(state, key),
          clearProjectOverrides,
        )
      } catch (error) {
        // A failed install or update leaves the replaced plugin as it was.
        try {
          if (installed) renameSync(target, staging)
          if (backedUp && replacedDir !== null) renameSync(backup, replacedDir)
        } catch (restoreError) {
          this.log(
            `${plugin.id}: cannot restore the replaced plugin from ${backup}: ${(restoreError as Error).message}`,
          )
        }
        if (error instanceof AppError) throw error
        throw new AppError(
          'io',
          `Cannot ${step}: ${(error as NodeJS.ErrnoException).code ?? (error as Error).message}`,
          channel,
        )
      } finally {
        rmSync(staging, { recursive: true, force: true })
      }
      if (backedUp) {
        try {
          rmSync(backup, { recursive: true, force: true })
        } catch (error) {
          // The plugin is installed; the dot folder is never discovered.
          this.log(`${plugin.id}: cannot delete ${backup}: ${(error as Error).message}`)
        }
      }
    } finally {
      // A stopped runtime never stays `Starting` after a failed file change.
      await this.rescan()
    }
  }

  /** Local version-only update state of a runnable non-bundled plugin (rules 26a-26b). */
  private updateInfo(plugin: DiscoveredPlugin, state: StoredPluginsState): PluginUpdateInfo | null {
    if (plugin.source === 'bundled' || plugin.status !== 'ok' || !plugin.manifest) return null
    const sourceDir = state[settingsKey(plugin)]?.sourceDir
    if (!sourceDir) return { status: 'not-recorded' }
    try {
      if (!statSync(sourceDir).isDirectory()) return { status: 'source-missing', sourceDir }
    } catch {
      return { status: 'source-missing', sourceDir }
    }
    const source = readPluginDirectory(sourceDir, 'user', false)
    const invalidSourceVersion = source.version || undefined
    if (source.status !== 'ok' || !source.manifest)
      return {
        status: 'source-invalid',
        sourceDir,
        ...(invalidSourceVersion ? { sourceVersion: invalidSourceVersion } : {}),
        error: source.error ?? 'Invalid plugin.json.',
      }
    if (source.id !== plugin.id)
      return {
        status: 'source-invalid',
        sourceDir,
        ...(invalidSourceVersion ? { sourceVersion: invalidSourceVersion } : {}),
        error: `Source plugin id is "${source.id}", expected "${plugin.id}".`,
      }
    const sourceVersion = source.version
    if (sourceVersion === plugin.version) return { status: 'up-to-date', sourceDir, sourceVersion }
    if (isNewerRelease(sourceVersion, plugin.version))
      return { status: 'available', sourceDir, sourceVersion }
    return { status: 'source-older', sourceDir, sourceVersion }
  }

  /**
   * `<userData>/plugins/<id>` must be free or hold the user plugin the
   * install replaces (spec rule 25): the trust dialog names only that plugin,
   * so any other folder there is never deleted.
   */
  private checkInstallTarget(id: string, channel: string): void {
    const target = join(resolve(this.deps.userPluginsDir), id)
    if (!pathExists(target)) return
    const replaced = this.runtimes.get(id)
    if (
      replaced &&
      replaced.plugin.source !== 'bundled' &&
      resolve(replaced.plugin.directory) === target &&
      !lstatSync(target).isSymbolicLink()
    )
      return
    throw new AppError(
      'conflict',
      `A folder named "${id}" already exists in the NeKode plugins folder. Move or remove it first.`,
      channel,
    )
  }

  /** Validates a folder chosen for install (spec rule 25); nothing is copied here. */
  private readInstallable(source: string, channel: string): DiscoveredPlugin {
    const userDir = canonicalPath(this.deps.userPluginsDir)
    if (isWithin(source, userDir) || isWithin(userDir, source))
      throw new AppError(
        'validation',
        'Choose a plugin folder outside the NeKode plugins folder.',
        channel,
      )
    if (!existsSync(join(source, PLUGIN_MANIFEST_FILE))) {
      const legacy = detectLegacyAdapterManifest(source)
      if (legacy) throw new AppError('validation', legacyAdapterMigrationMessage(legacy), channel)
      throw new AppError('validation', `The chosen folder has no ${PLUGIN_MANIFEST_FILE}.`, channel)
    }
    const plugin = readPluginDirectory(source, 'user', false)
    if (plugin.status !== 'ok' || !plugin.manifest)
      throw new AppError('validation', plugin.error ?? 'Invalid plugin.json.', channel)
    return plugin
  }

  /**
   * Rediscovers both plugin directories (spec rule 26): unchanged plugins
   * keep running, removed or changed ones stop first, then new enabled ones
   * start.
   */
  private async rescan(): Promise<void> {
    if (this.shuttingDown) return
    this.projectEnablementCache = null
    const previous = this.runtimes
    const next = new Map<string, Runtime>()
    const replaced: Runtime[] = []
    for (const plugin of discoverPlugins(this.deps.userPluginsDir, this.deps.bundledDirectories)) {
      const current = previous.get(plugin.id)
      if (current && samePlugin(current.plugin, plugin)) {
        next.set(plugin.id, current)
        continue
      }
      if (current) replaced.push(current)
      next.set(plugin.id, this.newRuntime(plugin))
      if (plugin.status !== 'ok') this.log(`${plugin.id}: ${plugin.error}`)
    }
    for (const [id, runtime] of previous) if (!next.has(id)) replaced.push(runtime)
    this.runtimes.clear()
    for (const [id, runtime] of next) this.runtimes.set(id, runtime)
    await Promise.all(replaced.map((runtime) => this.queueStop(runtime).catch(() => undefined)))
    if (!this.stateError())
      for (const runtime of this.runtimes.values())
        if (
          runtime.plugin.status === 'ok' &&
          runtime.phase === 'stopped' &&
          this.isEnabled(runtime)
        )
          void this.queueStart(runtime)
    this.emit()
  }

  private parseProjectEntry(raw: string | null, channel?: string): StoredProjectOverrides {
    try {
      return parseProjectOverrides(raw)
    } catch (error) {
      throw new AppError(
        'config',
        `Stored project plugin settings are corrupt: ${(error as Error).message}`,
        channel,
      )
    }
  }

  /** Every stored project override value, parsed; a corrupt one fails. */
  private readProjectEntries(
    channel: string,
  ): Array<{ key: string; overrides: StoredProjectOverrides }> {
    return this.deps.state.listPrefix(PROJECT_PLUGINS_KEY_PREFIX).map((entry) => ({
      key: entry.key,
      overrides: this.parseProjectEntry(entry.value, channel),
    }))
  }

  /** Commits the global settings and, when requested, project override removal as one change. */
  private updateInstallationSettings(
    key: string,
    channel: string,
    update: (state: StoredPluginsState) => void,
    clearProjectOverrides = true,
  ): void {
    this.deps.state.transaction(() => {
      // Include settings saved while the plugin process was stopping.
      const state = this.readState()
      const projects = clearProjectOverrides ? this.readProjectEntries(channel) : []
      update(state)
      this.deps.state.set(PLUGINS_STATE_KEY, JSON.stringify(state))
      for (const project of projects) {
        if (!(key in project.overrides)) continue
        delete project.overrides[key]
        if (Object.keys(project.overrides).length === 0) this.deps.state.delete(project.key)
        else this.deps.state.set(project.key, JSON.stringify(project.overrides))
      }
    })
  }

  /**
   * Every project's overrides for `PluginInfo.projectEnablement`, by project
   * id, cached until a write to them. A corrupt value is null: its project
   * hides the plugin's views and a project `On` does not apply (info,
   * isEnabled), and info() reports it for the active project.
   */
  private projectEnablementSource(): Array<{
    projectId: string
    overrides: StoredProjectOverrides | null
  }> {
    this.projectEnablementCache ??= this.deps.state
      .listPrefix(PROJECT_PLUGINS_KEY_PREFIX)
      .map((entry) => {
        let overrides: StoredProjectOverrides | null
        try {
          overrides = parseProjectOverrides(entry.value)
        } catch {
          overrides = null
        }
        return { projectId: entry.key.slice(PROJECT_PLUGINS_KEY_PREFIX.length), overrides }
      })
    return this.projectEnablementCache
  }

  private readProjectOverrides(projectId: string, channel?: string): StoredProjectOverrides {
    return this.parseProjectEntry(this.deps.state.get(projectPluginsKey(projectId)), channel)
  }

  /** The active project's stored override of a `projectScoped` plugin. */
  private activeOverride(runtime: Runtime): StoredProjectOverride | undefined {
    if (!runtime.plugin.manifest?.projectScoped || this.activeProjectId === null) return undefined
    return this.readProjectOverrides(this.activeProjectId)[settingsKey(runtime.plugin)]
  }

  /** Starts or stops the process to match the effective enablement (rules 6, 23). */
  private applyEnablement(runtime: Runtime): void {
    if (runtime.plugin.status !== 'ok') return
    let enabled: boolean
    try {
      enabled = this.isEnabled(runtime)
    } catch (error) {
      this.log(`${runtime.plugin.id}: ${(error as Error).message}`)
      return
    }
    if (enabled && runtime.phase === 'stopped') void this.queueStart(runtime)
    else if (!enabled && runtime.phase !== 'stopped') void this.queueStop(runtime)
  }

  private runnable(pluginId: string, channel: string): Runtime {
    const runtime = this.runtimes.get(pluginId)
    if (!runtime) throw new AppError('not_found', 'Plugin not found.', channel)
    if (runtime.plugin.status !== 'ok' || !runtime.plugin.manifest)
      throw new AppError('validation', 'This plugin cannot run. Fix its manifest first.', channel)
    return runtime
  }

  private readState(): StoredPluginsState {
    try {
      return parseStoredState(this.deps.state.get(PLUGINS_STATE_KEY))
    } catch (error) {
      throw new AppError(
        'config',
        `Stored plugin settings are corrupt: ${(error as Error).message}`,
      )
    }
  }

  /** The corrupt stored settings message, or null when they read. */
  private stateError(): string | null {
    try {
      this.readState()
      return null
    } catch (error) {
      return (error as Error).message
    }
  }

  private updateStored(
    runtime: Runtime,
    update: (stored: StoredPluginSettings) => StoredPluginSettings,
  ): void {
    const state = this.readState()
    const key = settingsKey(runtime.plugin)
    state[key] = update(state[key] ?? {})
    this.deps.state.set(PLUGINS_STATE_KEY, JSON.stringify(state))
  }

  /**
   * Whether the process should run: enabled globally, or `On` for the active
   * project (spec rule 23). `Off` only hides views; the process keeps running.
   */
  private isEnabled(runtime: Runtime): boolean {
    if (storedEnabled(this.readState()[settingsKey(runtime.plugin)])) return true
    try {
      return overrideEnablement(this.activeOverride(runtime)) === 'on'
    } catch {
      // info() reports the corrupt project value on the plugin; the global value applies.
      return false
    }
  }

  private status(runtime: Runtime, enabled: boolean): PluginStatus {
    const { status } = runtime.plugin
    if (status !== 'ok') return status
    if (!enabled) return 'disabled'
    switch (runtime.phase) {
      case 'crashed':
        return 'crashed'
      case 'backoff':
        return 'error'
      case 'running':
        return runtime.viewError || runtime.pluginError ? 'error' : 'running'
      default:
        return 'starting'
    }
  }

  private info(
    runtime: Runtime,
    state: StoredPluginsState,
    projects: ReturnType<PluginService['projectEnablementSource']>,
  ): PluginInfo {
    const { plugin } = runtime
    const stored = state[settingsKey(plugin)]
    const enabled = plugin.status === 'ok' && storedEnabled(stored)
    const schema = plugin.manifest?.configSchema ?? []
    const { config, secretsSet } = rendererConfig(schema, stored?.config ?? {})
    let projectEnablement = overrideEnablement(undefined)
    let projectError: string | null = null
    try {
      projectEnablement = overrideEnablement(this.activeOverride(runtime))
    } catch (error) {
      projectError = (error as Error).message
    }
    const projectEnablements: Record<string, 'on' | 'off'> = {}
    if (plugin.status === 'ok' && plugin.manifest?.projectScoped)
      for (const project of projects) {
        const enablement =
          project.overrides === null
            ? 'off'
            : overrideEnablement(project.overrides[settingsKey(plugin)])
        if (enablement !== 'inherit') projectEnablements[project.projectId] = enablement
      }
    const running = plugin.status === 'ok' && (enabled || projectEnablement === 'on')
    const shown = running && projectEnablement !== 'off' && projectError === null
    const displaySlots = storedSlots(stored, plugin)
    return {
      id: plugin.id,
      name: plugin.name,
      version: plugin.version,
      description: plugin.manifest?.description ?? null,
      source: plugin.source,
      status: this.status(runtime, running),
      error:
        plugin.error ??
        projectError ??
        (runtime.viewError ? `Invalid view: ${runtime.viewError}` : null) ??
        runtime.pluginError ??
        runtime.lastError,
      stderrTail: runtime.stderrTail,
      enabled,
      slots: plugin.manifest?.slots ?? [],
      displaySlots,
      capabilities: plugin.manifest?.capabilities ?? [],
      configSchema: schema,
      config,
      secretsSet,
      projectScoped: plugin.manifest?.projectScoped ?? false,
      shown,
      projectEnablement: projectEnablements,
      view: shown && runtime.phase === 'running' ? runtime.view : null,
      update: this.updateInfo(plugin, state),
      ...(shown && runtime.phase === 'running' && runtime.view?.editor
        ? { editorInstanceId: runtime.instanceId }
        : {}),
      ...(shown &&
      runtime.phase === 'running' &&
      runtime.initialized &&
      plugin.source === 'bundled' &&
      plugin.id === QUICK_NOTES_PLUGIN_ID &&
      this.deps.quickNotesDirectory &&
      displaySlots.includes('titleBar')
        ? { quickNotesInstanceId: runtime.instanceId }
        : {}),
    }
  }

  private emit(): void {
    if (this.listeners.size === 0) return
    let event: PluginsChangedEvent
    try {
      event = { plugins: this.list() }
    } catch (error) {
      this.log(`cannot publish plugin state: ${(error as Error).message}`)
      return
    }
    for (const listener of this.listeners) listener(event)
  }

  private queueStart(runtime: Runtime): Promise<void> {
    runtime.lifecycle = runtime.lifecycle.then(() => {
      if (!this.shuttingDown && this.isEnabled(runtime) && !runtime.connection) this.start(runtime)
    })
    return runtime.lifecycle
  }

  private queueStop(runtime: Runtime): Promise<void> {
    runtime.lifecycle = runtime.lifecycle.then(() => this.stop(runtime))
    return runtime.lifecycle
  }

  private clearTimers(runtime: Runtime): void {
    if (runtime.restartTimer) clearTimeout(runtime.restartTimer)
    if (runtime.stableTimer) clearTimeout(runtime.stableTimer)
    runtime.restartTimer = null
    runtime.stableTimer = null
  }

  private settleReady(runtime: Runtime, error?: Error): void {
    const resolve = runtime.resolveReady
    const reject = runtime.rejectReady
    runtime.readyPromise = null
    runtime.resolveReady = null
    runtime.rejectReady = null
    if (error) reject?.(error)
    else resolve?.()
  }

  private async stop(runtime: Runtime): Promise<void> {
    runtime.generation++
    this.clearTimers(runtime)
    this.settleReady(runtime, new AppError('conflict', 'The plugin was stopped.'))
    const { connection, exec, initialized } = runtime
    this.cancelAiRun(runtime)
    runtime.connection = null
    runtime.exec = null
    runtime.initialized = false
    runtime.phase = 'stopped'
    runtime.view = null
    runtime.viewError = null
    runtime.pluginError = null
    this.emit()
    exec?.dispose()
    if (connection) await connection.stop(initialized)
  }

  private start(runtime: Runtime): void {
    const { plugin } = runtime
    const manifest = plugin.manifest
    if (!manifest) return
    const generation = ++runtime.generation
    runtime.instanceId = randomUUID()
    this.clearTimers(runtime)
    runtime.phase = 'starting'
    runtime.initialized = false
    this.settleReady(runtime, new AppError('conflict', 'The plugin restarted.'))
    runtime.readyPromise = new Promise<void>((resolve, reject) => {
      runtime.resolveReady = resolve
      runtime.rejectReady = reject
    })
    // Avoid unhandledRejection when no domain caller awaits startup.
    runtime.readyPromise.catch(() => undefined)
    runtime.view = null
    runtime.viewError = null
    runtime.pluginError = null
    runtime.stderrTail = ''
    let config: Record<string, PluginConfigValue>
    try {
      config = this.effective(runtime)
    } catch (error) {
      this.crash(runtime, generation, (error as Error).message)
      return
    }
    const env = { ...process.env }
    for (const key of Object.keys(env)) {
      if (['ELECTRON_RUN_AS_NODE', QUICK_NOTES_DIRECTORY_ENV].includes(key.toUpperCase()))
        delete env[key]
    }
    // Bundled `node` plugins run on the NeKode executable in Node mode.
    if (plugin.bundled && manifest.invocation.command === 'node') env.ELECTRON_RUN_AS_NODE = '1'
    // Rule 9 (NEKODE-211 P10): Windows variable names are case-insensitive, so a variant reaches
    // the child under the exact name and is removed too.
    if (this.deps.packaged)
      for (const key of Object.keys(env))
        if (
          key === USAGE_TEST_BASE_URL_ENV ||
          (this.platform === 'win32' && key.toUpperCase() === USAGE_TEST_BASE_URL_ENV)
        )
          delete env[key]
    if (plugin.bundled && plugin.id === QUICK_NOTES_PLUGIN_ID && this.deps.quickNotesDirectory)
      env[QUICK_NOTES_DIRECTORY_ENV] = this.deps.quickNotesDirectory
    const current = () => runtime.generation === generation
    const maxLineBytes =
      manifest.capabilities.length > 0 ? PLUGIN_DOMAIN_MAX_LINE_BYTES : PLUGIN_MAX_LINE_BYTES
    let connection: PluginConnection
    try {
      connection = new PluginConnection(
        plugin.command,
        plugin.args,
        { cwd: plugin.directory, env, maxLineBytes },
        {
          onRequest: (method, params, id) =>
            this.onRequest(runtime, generation, method, params, id),
          onNotification: (method, params) => {
            if (current()) this.onNotification(runtime, method, params)
          },
          onProtocolError: (message) =>
            this.crash(runtime, generation, `Protocol error: ${message}`),
          onExit: (description) => this.crash(runtime, generation, description),
          onStderr: (tail) => {
            if (!current()) return
            runtime.stderrTail = tail
            this.emit()
          },
        },
        this.spawn,
        this.killTree,
      )
    } catch (error) {
      this.crash(runtime, generation, `Cannot start the plugin: ${(error as Error).message}`)
      return
    }
    runtime.connection = connection
    runtime.exec = new HostExecRunner({
      spawn: this.spawn,
      killTree: this.killTree,
      platform: this.platform,
      listDistributions: () => this.wslDistributions(),
    })
    runtime.sentConfig = JSON.stringify(config)
    runtime.sentSecrets = new Set()
    this.recordSentSecrets(runtime, config)
    this.emit()
    const sentVisible = this.visible
    connection
      .request(
        'initialize',
        {
          apiVersion: manifest.apiVersion,
          host: { ...this.deps.host, platform: this.platform },
          config,
          visible: sentVisible,
        },
        PLUGIN_INITIALIZE_DEADLINE_MS,
        // Synchronous: a message right after the answer in the same chunk is valid.
        (result) => {
          if (!current()) return
          const answered = (result as { apiVersion?: unknown } | null)?.apiVersion
          if (
            answered !== manifest.apiVersion ||
            !PLUGIN_API_VERSIONS.includes(answered as number)
          ) {
            this.crash(
              runtime,
              generation,
              `Protocol error: initialize answered apiVersion ${String(answered)}`,
            )
            return
          }
          runtime.initialized = true
          connection.notify('initialized')
          // A visibility change while initialize was in flight (spec rule 10).
          if (this.visible !== sentVisible)
            connection.notify('visibility/changed', { visible: this.visible })
          runtime.phase = 'running'
          runtime.lastError = null
          this.settleReady(runtime)
          // A run of 5 minutes without a crash resets the counter (spec rule 9).
          runtime.stableTimer = setTimeout(() => {
            runtime.crashTimes = []
          }, PLUGIN_CRASH_WINDOW_MS)
          // Configuration saved while initialize was in flight.
          this.sendConfigIfChanged(runtime)
          this.emit()
        },
      )
      .then(
        () => undefined,
        (error: unknown) => {
          if (!current()) return
          const message =
            error instanceof AppError && error.code === 'timeout'
              ? 'The plugin did not answer initialize within 10 s'
              : error instanceof PluginRpcError
                ? `initialize failed: ${error.rpc.message.slice(0, ACTION_ERROR_MAX)}`
                : 'The plugin stopped during initialize'
          this.crash(runtime, generation, message)
        },
      )
  }

  /** Unexpected exit, protocol error or missed initialize deadline (spec rule 9). */
  private crash(runtime: Runtime, generation: number, message: string): void {
    if (runtime.generation !== generation || this.shuttingDown) return
    runtime.generation++
    this.log(`${runtime.plugin.id}: ${message}`)
    this.clearTimers(runtime)
    this.settleReady(runtime, new AppError('protocol', message))
    this.cancelAiRun(runtime)
    runtime.connection?.kill()
    runtime.exec?.dispose()
    runtime.connection = null
    runtime.exec = null
    runtime.initialized = false
    runtime.view = null
    runtime.viewError = null
    runtime.pluginError = null
    const now = this.now()
    runtime.crashTimes = [
      ...runtime.crashTimes.filter((at) => now - at < PLUGIN_CRASH_WINDOW_MS),
      now,
    ]
    if (runtime.crashTimes.length >= PLUGIN_CRASH_LIMIT) {
      runtime.phase = 'crashed'
      runtime.lastError = `${message}. Stopped after ${PLUGIN_CRASH_LIMIT} crashes; use Restart.`
    } else {
      const delay =
        PLUGIN_RESTART_DELAYS_MS[
          Math.min(runtime.crashTimes.length - 1, PLUGIN_RESTART_DELAYS_MS.length - 1)
        ]
      runtime.phase = 'backoff'
      runtime.lastError = `${message}. Restarting in ${delay / 1000} s.`
      runtime.restartTimer = setTimeout(() => {
        runtime.restartTimer = null
        if (runtime.phase === 'backoff') void this.queueStart(runtime)
      }, delay)
    }
    this.emit()
  }

  private effective(runtime: Runtime): Record<string, PluginConfigValue> {
    const schema = runtime.plugin.manifest?.configSchema ?? []
    const stored = this.readState()[settingsKey(runtime.plugin)]?.config ?? {}
    const override = this.activeOverride(runtime)?.config
    return effectiveConfig(
      schema,
      mergeProjectConfig(schema, stored, override),
      this.deps.safeStorage,
    )
  }

  /** Spec rule 11: `config/changed` with the effective configuration, no restart. */
  private sendConfigIfChanged(runtime: Runtime): void {
    if (!runtime.initialized || !runtime.connection) return
    let config: Record<string, PluginConfigValue>
    try {
      config = this.effective(runtime)
    } catch (error) {
      runtime.pluginError = (error as Error).message
      return
    }
    const serialized = JSON.stringify(config)
    if (serialized === runtime.sentConfig) return
    runtime.sentConfig = serialized
    this.recordSentSecrets(runtime, config)
    runtime.connection.notify('config/changed', { config })
  }

  private recordSentSecrets(runtime: Runtime, config: Record<string, PluginConfigValue>): void {
    for (const field of runtime.plugin.manifest?.configSchema ?? []) {
      const value = config[field.key]
      if (field.type === 'secret' && typeof value === 'string') runtime.sentSecrets.add(value)
    }
  }

  private onNotification(runtime: Runtime, method: string, params: unknown): void {
    // Spec edge case: a plugin message before initialize completes is a protocol error.
    if (!runtime.initialized) throw new Error(`${method} before initialize completed`)
    const p = (params ?? {}) as Record<string, unknown>
    if (method === 'view/update') {
      const manifest = runtime.plugin.manifest
      if ((manifest?.slots.length ?? 0) === 0)
        throw new Error('view/update is not allowed for a plugin without UI slots')
      try {
        runtime.view = validateView(
          p.view,
          (manifest?.apiVersion ?? 0) >= 2 && (manifest?.slots.includes('titleBar') ?? false),
        )
        runtime.viewError = null
      } catch (error) {
        if (!(error instanceof ViewError)) throw error
        // Spec rule 18: the last valid view stays.
        runtime.viewError = error.message
        this.log(`${runtime.plugin.id}: invalid view: ${error.message}`)
      }
      this.emit()
      return
    }
    if (method === 'status/error') {
      if (p.message === null) runtime.pluginError = null
      else if (typeof p.message === 'string') runtime.pluginError = p.message.slice(0, 500)
      else throw new Error('status/error message must be a string or null')
      this.emit()
      return
    }
    // Notifications spec rules 14-15: API 1-3 keep the unknown notification path.
    if (method === 'notification/show' && (runtime.plugin.manifest?.apiVersion ?? 0) >= 4) {
      this.showNotification(runtime, params)
      return
    }
    // Host API 5: the plugin cancels its own `ai/run` (ai-profiles rule 20).
    if (method === '$/cancelRequest' && (runtime.plugin.manifest?.apiVersion ?? 0) >= 5) {
      const id = p.id
      if (typeof id !== 'string' && !(typeof id === 'number' && Number.isInteger(id)))
        throw new Error('$/cancelRequest id must be a string or integer')
      // An unknown or finished request id is ignored, as in JSON-RPC cancellation.
      if (runtime.aiRun?.requestId === id) runtime.aiRun.controller.abort()
      return
    }
    throw new Error(`unknown notification ${method}`)
  }

  /**
   * API 4 `notification/show` (notifications spec rules 14-17, 20-21). A bad
   * payload throws, which the connection turns into a protocol error; the
   * rate limit only drops.
   */
  private showNotification(runtime: Runtime, params: unknown): void {
    if (typeof params !== 'object' || params === null || Array.isArray(params))
      throw new Error('notification/show params must be an object')
    const p = params as Record<string, unknown>
    for (const key of Object.keys(p))
      if (key !== 'kind' && key !== 'message')
        throw new Error(`notification/show has an unknown field "${key}"`)
    if (!isNotificationKind(p.kind))
      throw new Error('notification/show kind must be info, success or error')
    if (typeof p.message !== 'string') throw new Error('notification/show message must be a string')
    if (p.message.trim().length === 0)
      throw new Error('notification/show message must not be empty')
    const { plugin } = runtime
    const title = plugin.manifest?.name ?? plugin.id
    const kind: NotificationKind = p.kind
    const admission = this.admitNotification(plugin.id, kind)
    if (admission !== 'show') {
      if (admission === 'notice')
        this.deps.notifications.showFromPlugin({
          pluginId: plugin.id,
          title,
          kind: 'info',
          message: PLUGIN_NOTIFICATION_RATE_LIMIT_MESSAGE,
        })
      return
    }
    let secrets: string[]
    try {
      secrets = this.notificationSecrets(runtime)
    } catch (error) {
      // Without the secret values the text cannot be redacted, so it is not stored.
      this.log(
        `${plugin.id}: ${kind} notification dropped: cannot read its secret settings: ${(error as Error).message}`,
      )
      return
    }
    const message = redactSecrets(p.message, secrets)
    this.deps.notifications.showFromPlugin({ pluginId: plugin.id, title, kind, message })
  }

  /**
   * Sliding-window rate limit (rule 17): `show`, `drop`, or `notice` for the
   * first drop in a window. A drop logs the plugin id, kind and dropped count,
   * never text.
   */
  private admitNotification(pluginId: string, kind: NotificationKind): 'show' | 'drop' | 'notice' {
    const now = this.now()
    let rate = this.notificationRates.get(pluginId)
    if (!rate) {
      rate = { accepted: [], noticeAt: null, dropped: 0 }
      this.notificationRates.set(pluginId, rate)
    }
    rate.accepted = rate.accepted.filter((at) => now - at < PLUGIN_NOTIFICATION_WINDOW_MS)
    if (rate.accepted.length < PLUGIN_NOTIFICATION_LIMIT) {
      rate.accepted.push(now)
      return 'show'
    }
    // The first drop in a window starts a new notice window (one notice per window).
    const first = rate.noticeAt === null || now - rate.noticeAt >= PLUGIN_NOTIFICATION_WINDOW_MS
    if (first) {
      rate.noticeAt = now
      rate.dropped = 0
    }
    rate.dropped++
    this.log(
      `${pluginId}: ${kind} notification dropped by the rate limit; ${rate.dropped} dropped in this window`,
    )
    return first ? 'notice' : 'drop'
  }

  /**
   * Decrypted `secret` config values of the plugin (global and active-project
   * overrides) plus every secret value sent to the current process, of at
   * least 4 characters (rule 20).
   */
  private notificationSecrets(runtime: Runtime): string[] {
    const schema = runtime.plugin.manifest?.configSchema ?? []
    const secretFields = schema.filter((field) => field.type === 'secret')
    const values: PluginConfigValue[] = [...runtime.sentSecrets]
    if (secretFields.length > 0) values.push(...this.storedSecrets(runtime, secretFields))
    return [
      ...new Set(
        values.filter(
          (value): value is string =>
            typeof value === 'string' && value.length >= PLUGIN_NOTIFICATION_SECRET_MIN,
        ),
      ),
    ]
  }

  private storedSecrets(runtime: Runtime, secretFields: PluginConfigField[]): PluginConfigValue[] {
    const stored = this.readState()[settingsKey(runtime.plugin)]?.config ?? {}
    const values = Object.values(effectiveConfig(secretFields, stored, this.deps.safeStorage))
    const override = this.activeOverride(runtime)?.config
    if (override)
      values.push(
        ...Object.values(
          effectiveConfig(overridableSchema(secretFields), override, this.deps.safeStorage),
        ),
      )
    return values
  }

  private async onRequest(
    runtime: Runtime,
    generation: number,
    method: string,
    params: unknown,
    id: string | number,
  ): Promise<unknown> {
    if (runtime.generation !== generation)
      throw new RpcRequestError(-32603, 'The plugin is stopping.')
    if (!runtime.initialized) {
      this.crash(runtime, generation, `Protocol error: ${method} before initialize completed`)
      throw new RpcRequestError(-32600, `${method} before initialize completed`)
    }
    // API 1-4 keep the unknown method answer for `ai/run`.
    if (method === PLUGIN_AI_RUN_METHOD && (runtime.plugin.manifest?.apiVersion ?? 0) >= 5)
      return this.aiRun(runtime, params, id)
    if (method !== 'host/exec')
      throw new RpcRequestError(RPC_METHOD_NOT_FOUND, `Unknown method ${method}`)
    const exec = runtime.exec
    if (!exec) throw new RpcRequestError(-32603, 'The plugin is stopping.')
    return exec.run(parseExecParams(params))
  }

  /**
   * Host API 5 `ai/run` (ai-profiles spec rules 20-21): the plugin's effective
   * `aiProfile` value for the active project, then the project and app
   * default AI profile. The project is fixed when the run starts. One run per
   * plugin; a second one is refused as busy, never queued.
   */
  private async aiRun(
    runtime: Runtime,
    params: unknown,
    id: string | number,
  ): Promise<{ text: string }> {
    const manifest = runtime.plugin.manifest
    const field = manifest?.configSchema.find((entry) => entry.type === 'aiProfile')
    if (!manifest || !field)
      throw new RpcRequestError(
        RPC_METHOD_NOT_FOUND,
        'ai/run needs an aiProfile field in the plugin configSchema',
      )
    const prompt = parseAiRunParams(params)
    if (this.aiRunPlugins.has(runtime.plugin.id))
      throw new RpcRequestError(
        PLUGIN_AI_RUN_ERROR_CODE,
        'An AI run of this plugin is already in progress.',
        { code: AI_HEADLESS_ERROR.pluginBusy },
      )
    const ai = this.deps.ai
    if (!ai) throw new RpcRequestError(-32603, 'AI profiles are unavailable.')
    const run = { requestId: id, controller: new AbortController() }
    runtime.aiRun = run
    this.aiRunPlugins.add(runtime.plugin.id)
    try {
      const projectId = this.activeProjectId
      const profileId =
        this.aiFieldValue(runtime, field, projectId) ?? ai.defaultProfileId(projectId)
      if (profileId === null)
        throw new AppError(
          'validation',
          `No AI profile is selected for ${manifest.name}. Choose one in its plugin settings or set a Default AI profile in App Settings > AI profiles.`,
          AI_RUN_CHANNEL,
          undefined,
          AI_HEADLESS_ERROR.noEffectiveProfile,
        )
      return { text: await ai.run(profileId, projectId, prompt, run.controller.signal) }
    } catch (error) {
      if (error instanceof RpcRequestError) throw error
      if (error instanceof AppError) {
        // `data.exitCode` is a JSON number in the API 5 contract (plugin-system spec).
        const { exitCode, ...data } = error.data ?? {}
        throw new RpcRequestError(PLUGIN_AI_RUN_ERROR_CODE, error.message, {
          ...data,
          ...(exitCode === undefined ? {} : { exitCode: Number(exitCode) }),
          code: error.detail ?? error.code,
        })
      }
      this.log(`${runtime.plugin.id}: ai/run failed: ${(error as Error).message}`)
      throw new RpcRequestError(-32603, 'Internal host error')
    } finally {
      if (runtime.aiRun === run) runtime.aiRun = null
      this.aiRunPlugins.delete(runtime.plugin.id)
    }
  }

  /** The plugin's `aiProfile` value in a project: its override, else the global value; null is `Use default`. */
  private aiFieldValue(
    runtime: Runtime,
    field: PluginConfigField,
    projectId: string | null,
  ): string | null {
    const global = this.readState()[settingsKey(runtime.plugin)]?.config?.[field.key]
    let value = global
    if (runtime.plugin.manifest?.projectScoped && field.projectOverridable && projectId !== null) {
      const override = this.readProjectOverrides(projectId, AI_RUN_CHANNEL)[
        settingsKey(runtime.plugin)
      ]?.config?.[field.key]
      if (override !== undefined) value = override
    }
    return typeof value === 'string' && value !== '' ? value : null
  }

  /**
   * Plugin exit, stop and app quit cancel the plugin's run, which kills its
   * process tree. The plugin's busy slot stays until that run settles.
   */
  private cancelAiRun(runtime: Runtime): void {
    runtime.aiRun?.controller.abort()
    runtime.aiRun = null
  }

  /** Saving an `aiProfile` value needs an existing profile with headless mode (rule 16). */
  private checkAiProfiles(
    schema: PluginConfigField[],
    config: Record<string, PluginConfigValue>,
    channel: string,
  ): void {
    for (const field of schema) {
      const value = config[field.key]
      if (field.type !== 'aiProfile' || typeof value !== 'string') continue
      const problem = this.deps.ai
        ? this.deps.ai.profileProblem(value)
        : 'cannot be checked because AI profiles are unavailable'
      if (problem !== null)
        throw new AppError(
          'validation',
          `${field.label} ${problem}.`,
          channel,
          undefined,
          field.key,
        )
    }
  }

  private wslDistributions(): Promise<string[]> {
    const now = this.now()
    if (!this.wslCache || now - this.wslCache.at > WSL_LIST_CACHE_MS) {
      const names = this.deps.listWslDistributions()
      this.wslCache = { at: now, names }
      names.catch(() => {
        if (this.wslCache?.names === names) this.wslCache = null
      })
    }
    return this.wslCache.names
  }
}

/** Validates `ai/run` params `{prompt}` or throws an invalid-params error. */
function parseAiRunParams(raw: unknown): string {
  const invalid = (rule: string) => new RpcRequestError(RPC_INVALID_PARAMS, `ai/run ${rule}`)
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw))
    throw invalid('params must be an object')
  const params = raw as Record<string, unknown>
  for (const key of Object.keys(params))
    if (key !== 'prompt') throw invalid(`has an unknown field "${key}"`)
  if (typeof params.prompt !== 'string' || params.prompt.trim() === '')
    throw invalid('prompt must be non-empty text')
  if (params.prompt.includes('\0')) throw invalid('prompt must not contain NUL')
  return params.prompt
}

/**
 * Replaces every occurrence of any secret with `***` (notifications rule 20).
 * Ranges are found on the original text and overlapping or adjacent ones are
 * merged, so no part of an overlapping secret stays visible.
 */
function redactSecrets(message: string, secrets: string[]): string {
  const ranges: Array<[number, number]> = []
  for (const secret of secrets) {
    if (secret.length === 0) continue
    for (let at = message.indexOf(secret); at !== -1; at = message.indexOf(secret, at + 1))
      ranges.push([at, at + secret.length])
  }
  if (ranges.length === 0) return message
  ranges.sort((a, b) => a[0] - b[0])
  let result = ''
  let cursor = 0
  let [start, end] = ranges[0]
  for (const [nextStart, nextEnd] of ranges.slice(1)) {
    if (nextStart <= end) {
      end = Math.max(end, nextEnd)
      continue
    }
    result += `${message.slice(cursor, start)}***`
    cursor = end
    ;[start, end] = [nextStart, nextEnd]
  }
  return `${result}${message.slice(cursor, start)}***${message.slice(end)}`
}

/** The real path of a folder chosen for install; symlinks resolved. */
function canonicalFolder(folder: string, channel: string): string {
  try {
    return realpathSync(resolve(folder))
  } catch (error) {
    throw new AppError(
      'validation',
      `Cannot read the chosen folder: ${(error as NodeJS.ErrnoException).code ?? (error as Error).message}`,
      channel,
    )
  }
}

/** The real path when it exists, else the resolved path. */
function canonicalPath(path: string): string {
  const resolved = resolve(path)
  return existsSync(resolved) ? realpathSync(resolved) : resolved
}

/** Whether anything, a dangling symlink included, sits at `path`. */
function pathExists(path: string): boolean {
  try {
    lstatSync(path)
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
}

function isWithin(path: string, parent: string): boolean {
  const fromParent = relative(parent, path)
  return fromParent === '' || (!fromParent.startsWith('..') && !isAbsolute(fromParent))
}

/** Awaits an in-flight plugin initialize, bounded by timeoutMs and AbortSignal. */
function waitForReady(
  readyPromise: Promise<void>,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<void> {
  if (signal?.aborted) return Promise.reject(createAbortError())
  return new Promise<void>((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
    }
    const onAbort = () => {
      cleanup()
      reject(createAbortError())
    }
    const timer = setTimeout(() => {
      cleanup()
      reject(new AppError('timeout', 'The plugin did not finish starting in time.'))
    }, timeoutMs)
    signal?.addEventListener('abort', onAbort, { once: true })
    readyPromise.then(
      () => {
        cleanup()
        resolve()
      },
      (error: unknown) => {
        cleanup()
        reject(error)
      },
    )
  })
}

/** Same directory, source and manifest: a rescan keeps the running process. */
function samePlugin(a: DiscoveredPlugin, b: DiscoveredPlugin): boolean {
  return (
    a.directory === b.directory &&
    a.source === b.source &&
    a.status === b.status &&
    a.error === b.error &&
    a.command === b.command &&
    JSON.stringify(a.args) === JSON.stringify(b.args) &&
    JSON.stringify(a.manifest) === JSON.stringify(b.manifest)
  )
}
