import {
  projectTaskProgressAdapterKey,
  projectTaskProgressConfigKey,
  type TaskProgressAdapterInfo,
  type TaskProgressAdapterList,
  type TaskProgressBinding,
  type TaskProgressChangedEvent,
  type TaskProgressError,
  type TaskProgressSnapshot,
  type TaskProgressTestResult,
} from '@shared/ipc-contract'
import { AppError } from '@shared/ipc-error'
import { projectWslLocation } from '@shared/project-environment'
import {
  type TaskProgressAction,
  TaskProgressAdapterError,
  TaskProgressPluginClient,
  type TaskProgressPluginHost,
  type TaskProgressProjectContext,
} from './plugin-client'
import { validateTaskProgressSnapshot } from './snapshot'
import {
  type TaskProgressReadOutcome,
  TaskProgressScheduler,
  type TaskProgressTarget,
  type TaskProgressWatchFactory,
} from './snapshot-scheduler'

// TaskProgressService (spec task-progress-adapters): the main-process facade
// behind the taskProgress:* channels: the task-progress plugin list, the
// persisted project binding, the `test` action, and the observed `snapshot`
// reads driven by TaskProgressScheduler. The renderer only names an adapter
// id; the plugin system owns discovery and the plugin process.

const CHANNEL = {
  getBinding: 'taskProgress:getBinding',
  saveBinding: 'taskProgress:saveBinding',
  test: 'taskProgress:test',
  get: 'taskProgress:get',
  refresh: 'taskProgress:refresh',
} as const

const MAX_SUMMARY_CHARS = 500

type Failure = { ok: false; error: TaskProgressError }

type Prepared = { ok: true; context: TaskProgressProjectContext } | Failure

export interface TaskProgressServiceDeps {
  projects: { get(projectId: string): { path: string } | null }
  state: {
    get(key: string): string | null
    set(key: string, value: string): void
    delete(key: string): void
  }
  /** PluginService: lists and invokes plugins with the `task-progress` capability. */
  plugins: TaskProgressPluginHost
  /** `<userData>`, for migration notices of legacy one-shot adapters (spec Behaviour 6a). */
  userDataPath: string | null
  /** Request deadline; the spec value (15 s) by default. */
  timeoutMs?: number
  /** Directory watcher seam for the scheduler; defaults to fs.watch. */
  watch?: TaskProgressWatchFactory
  log?: (message: string) => void
}

export class TaskProgressService {
  readonly #projects: TaskProgressServiceDeps['projects']
  readonly #state: TaskProgressServiceDeps['state']
  readonly #client: TaskProgressPluginClient
  readonly #log: (message: string) => void
  readonly #scheduler: TaskProgressScheduler
  readonly #unsubscribePlugins: () => void
  readonly #listeners = new Set<(event: TaskProgressChangedEvent) => void>()
  /** In-flight Test invocations, killed on app quit (spec Behaviour 18). */
  readonly #tests = new Set<AbortController>()

  constructor(deps: TaskProgressServiceDeps) {
    this.#projects = deps.projects
    this.#state = deps.state
    this.#log = deps.log ?? ((message) => console.warn(message))
    this.#client = new TaskProgressPluginClient({
      plugins: deps.plugins,
      userDataPath: deps.userDataPath,
      timeoutMs: deps.timeoutMs,
    })
    this.#scheduler = new TaskProgressScheduler({
      target: (projectId) => this.target(projectId),
      read: (projectId, target, signal) => this.readSnapshot(projectId, target, signal),
      emit: (event) => {
        for (const listener of this.#listeners) listener(event)
      },
      watch: deps.watch,
      log: this.#log,
    })
    // Spec Behaviour 6b: a plugin state change reads every observed project
    // bound to it; disabling or removing it cancels a running read.
    this.#unsubscribePlugins = this.#client.onStateChanged(({ pluginId, available }) =>
      this.#scheduler.pluginChanged(pluginId, !available),
    )
  }

  /** Current task-progress plugins on every call; notices are logged and returned. */
  adaptersList(): TaskProgressAdapterList {
    const list = this.#client.list()
    for (const warning of list.warnings) {
      this.#log(`[task-progress] ${warning}`)
    }
    return list
  }

  getBinding(projectId: string): TaskProgressBinding {
    this.project(projectId, CHANNEL.getBinding)
    const adapterId = this.#state.get(projectTaskProgressAdapterKey(projectId))
    return {
      adapterId: adapterId === null || adapterId.length === 0 ? null : adapterId,
      config: this.storedConfig(projectId),
    }
  }

  /**
   * Saves the binding (spec Behaviour 7). `null` removes the adapter key and
   * keeps the stored values; an adapter id must name an installed adapter and
   * the values must satisfy its manifest. Either way the project's snapshot
   * and observation stop before a new one starts (Behaviour 12).
   */
  saveBinding(projectId: string, adapterId: string | null, config: Record<string, string>): void {
    this.project(projectId, CHANNEL.saveBinding)
    if (adapterId === null) {
      this.#state.delete(projectTaskProgressAdapterKey(projectId))
      this.#scheduler.rebind(projectId)
      return
    }
    // A disabled plugin can be bound; reads then report plugin_disabled (Behaviour 7).
    const adapter = this.#client.find(adapterId)
    if (adapter === null) {
      throw new AppError(
        'not_found',
        `Task progress adapter "${adapterId}" is not installed.`,
        CHANNEL.saveBinding,
      )
    }
    const invalid = configError(adapter, config)
    if (invalid !== null) {
      throw new AppError('validation', invalid, CHANNEL.saveBinding)
    }
    this.#state.set(projectTaskProgressAdapterKey(projectId), adapterId)
    this.#state.set(projectTaskProgressConfigKey(projectId), JSON.stringify(config))
    this.#scheduler.rebind(projectId)
  }

  /**
   * Runs `test` with the given values (spec Behaviour 8, 14); persists
   * nothing. Afterwards a paused observation of the project resumes
   * (Behaviour 19).
   */
  async test(
    projectId: string,
    adapterId: string,
    config: Record<string, string>,
  ): Promise<TaskProgressTestResult> {
    const project = this.project(projectId, CHANNEL.test)
    const controller = new AbortController()
    this.#tests.add(controller)
    try {
      return await this.runTest(project.path, adapterId, config, controller.signal)
    } finally {
      this.#tests.delete(controller)
      this.#scheduler.resume(projectId)
    }
  }

  /** The full visible project set from the renderer (spec Behaviour 15). */
  observe(projectIds: readonly string[]): void {
    this.#scheduler.observe(projectIds)
  }

  /** In-memory snapshot of an observed bound project, or null (spec Behaviour 22). */
  get(projectId: string): TaskProgressSnapshot | null {
    this.project(projectId, CHANNEL.get)
    return this.#scheduler.get(projectId)
  }

  /** `Try again` after a read error (spec Behaviour 45). */
  refresh(projectId: string): boolean {
    this.project(projectId, CHANNEL.refresh)
    return this.#scheduler.refresh(projectId)
  }

  onChanged(listener: (event: TaskProgressChangedEvent) => void): () => void {
    this.#listeners.add(listener)
    return () => {
      this.#listeners.delete(listener)
    }
  }

  setVisible(visible: boolean): void {
    this.#scheduler.setVisible(visible)
  }

  /** App quit: stop observations and cancel running requests; plugins stop in the plugin system. */
  shutdown(): void {
    this.#unsubscribePlugins()
    this.#scheduler.shutdown()
    for (const controller of this.#tests) controller.abort()
    this.#tests.clear()
  }

  /** projects:remove cleanup (spec Behaviour 12): stop observing, then drop the keys. */
  cleanupProject(projectId: string): void {
    this.#scheduler.remove(projectId)
    this.#state.delete(projectTaskProgressAdapterKey(projectId))
    this.#state.delete(projectTaskProgressConfigKey(projectId))
  }

  private async runTest(
    root: string,
    adapterId: string,
    config: Record<string, string>,
    signal: AbortSignal,
  ): Promise<TaskProgressTestResult> {
    const prepared = this.prepare(root, adapterId, config, 'test')
    if (!prepared.ok) return prepared
    let data: Record<string, unknown>
    try {
      data = await this.#client.invoke(
        adapterId,
        'test',
        { config, project: prepared.context },
        signal,
      )
    } catch (error) {
      if (error instanceof TaskProgressAdapterError) {
        return failure(error.code, error.message)
      }
      throw error
    }
    const summary = data.summary
    if (
      typeof summary !== 'string' ||
      summary.trim().length === 0 ||
      summary.length > MAX_SUMMARY_CHARS
    ) {
      return failure(
        'protocol',
        `${actionLabel(adapterId, 'test')}: data.summary must be a non-empty string of at most ${MAX_SUMMARY_CHARS} characters.`,
      )
    }
    return { ok: true, summary }
  }

  /** The bound adapter of an existing project, or null (spec Behaviour 13). */
  private target(projectId: string): TaskProgressTarget | null {
    const project = this.#projects.get(projectId)
    if (project === null) return null
    const adapterId = this.#state.get(projectTaskProgressAdapterKey(projectId))
    if (adapterId === null || adapterId.length === 0) return null
    return {
      adapterId,
      root: project.path,
      environment: projectContext(project.path).environment,
    }
  }

  /**
   * One `snapshot` read for the scheduler. Typed failures become outcomes; a
   * cancelled invocation rejects and the scheduler discards it.
   */
  private async readSnapshot(
    projectId: string,
    target: TaskProgressTarget,
    signal: AbortSignal,
  ): Promise<TaskProgressReadOutcome> {
    const label = actionLabel(target.adapterId, 'snapshot')
    let config: Record<string, string>
    try {
      config = this.storedConfig(projectId)
    } catch (error) {
      if (error instanceof AppError) {
        return failure('config', `${label}: ${error.message}`)
      }
      throw error
    }
    const prepared = this.prepare(target.root, target.adapterId, config, 'snapshot')
    if (!prepared.ok) return prepared
    try {
      const data = await this.#client.invoke(
        target.adapterId,
        'snapshot',
        { config, project: prepared.context },
        signal,
      )
      return { ok: true, snapshot: validateTaskProgressSnapshot(data, label, target.root) }
    } catch (error) {
      if (error instanceof TaskProgressAdapterError) {
        return failure(error.code, error.message)
      }
      throw error
    }
  }

  /** Checks shared by Test and snapshot before any request (spec Behaviour 6a, 14). */
  private prepare(
    root: string,
    adapterId: string,
    config: Record<string, string>,
    action: TaskProgressAction,
  ): Prepared {
    const label = actionLabel(adapterId, action)
    const adapter = this.#client.find(adapterId)
    if (adapter === null) {
      return failure('adapter_missing', `${label}: ${this.#client.missingDetail(adapterId)}`)
    }
    const context = projectContext(root)
    if (!adapter.environments.includes(context.environment)) {
      return failure(
        'environment_unsupported',
        `${label}: does not support ${context.environment === 'wsl' ? 'WSL' : 'local'} projects.`,
      )
    }
    const invalid = configError(adapter, config)
    if (invalid !== null) {
      return failure('config', `${label}: ${invalid}`)
    }
    return { ok: true, context }
  }

  private project(projectId: string, channel: string): { path: string } {
    const project = this.#projects.get(projectId)
    if (project === null) {
      throw new AppError('not_found', `Project "${projectId}" not found.`, channel)
    }
    return project
  }

  private storedConfig(projectId: string): Record<string, string> {
    const key = projectTaskProgressConfigKey(projectId)
    const raw = this.#state.get(key)
    if (raw === null) {
      return {}
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      parsed = null
    }
    if (
      typeof parsed !== 'object' ||
      parsed === null ||
      Array.isArray(parsed) ||
      Object.values(parsed).some((value) => typeof value !== 'string')
    ) {
      throw new AppError(
        'validation',
        `Stored task progress config "${key}" is corrupt; save the tab again to replace it.`,
        CHANNEL.getBinding,
      )
    }
    return parsed as Record<string, string>
  }
}

function failure(code: TaskProgressError['code'], message: string): Failure {
  return { ok: false, error: { code, message } }
}

function actionLabel(adapterId: string, action: TaskProgressAction): string {
  return `Adapter "${adapterId}" (${action})`
}

function projectContext(root: string): TaskProgressProjectContext {
  const wsl = projectWslLocation(root)
  return wsl === null
    ? { root, environment: 'local' }
    : { root, environment: 'wsl', distribution: wsl.distribution, linuxRoot: wsl.linuxPath }
}

/** First rule the values break against the manifest schema, or null. */
function configError(
  adapter: TaskProgressAdapterInfo,
  config: Record<string, string>,
): string | null {
  const fields = new Map(adapter.configSchema.map((field) => [field.key, field]))
  for (const key of Object.keys(config)) {
    if (!fields.has(key)) {
      return `Unknown field "${key}" for adapter "${adapter.id}".`
    }
  }
  for (const field of adapter.configSchema) {
    const value = config[field.key]
    if (value === undefined || value.trim().length === 0) {
      if (field.required) {
        return `Field "${field.label}" is required.`
      }
      continue
    }
    if (field.type === 'select' && !(field.options ?? []).includes(value)) {
      return `Field "${field.label}" must be one of ${(field.options ?? []).join('|')}.`
    }
    if (field.type === 'boolean' && value !== 'true' && value !== 'false') {
      return `Field "${field.label}" must be "true" or "false".`
    }
  }
  return null
}
