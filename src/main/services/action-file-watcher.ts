import { watch as fsWatch } from 'node:fs'
import { stat as fsStat } from 'node:fs/promises'
import { errnoCode } from './kanban/local-task-file'
import { joinProjectPath } from './project-path'

// Live reload of `.nekode/actions.json` (project-actions-file spec Behaviour
// 18-21). A local project watches its root (for `.nekode` appearing or
// disappearing) and its `.nekode` folder (for `actions.json`), both
// non-recursive. A change is debounced and announced with the project id;
// the renderer then lists the actions again. WSL projects, whose changes over
// UNC are not reported reliably, and local projects whose watch fails, poll
// the file's modification time and size instead. Timers use the global clock,
// which tests replace with fake timers.

export const ACTION_FILE_DEBOUNCE_MS = 300
export const ACTION_FILE_POLL_MS = 10_000

const ACTION_DIR = '.nekode'
const ACTION_FILE = 'actions.json'

/** A file-capable project as the watcher sees it. */
export interface ActionFileProject {
  id: string
  root: string
  environment: 'local' | 'wsl'
}

export interface ActionFileWatchHandle {
  close(): void
}

/**
 * Starts watching one directory, non-recursively. Throws when it cannot; a
 * missing directory throws an error whose `code` is `ENOENT`. `onChange`
 * receives the changed entry's name when the platform reports it.
 */
export type ActionFileWatchFactory = (
  path: string,
  onChange: (filename: string | null) => void,
  onError: (error: Error) => void,
) => ActionFileWatchHandle

/**
 * Polling signature of the file (also used to tell whether the `.nekode`
 * folder still exists): `absent`, `<mtimeMs>:<size>`, or
 * `error:<code>` for a stat that failed otherwise. A change of signature is
 * announced, so a file that becomes unreadable is listed again and shows its
 * error status.
 */
export type ActionFileSignature = (path: string) => Promise<string>

export interface ActionFileWatcherDeps {
  /** The registered file-capable projects (local and WSL; never SSH). */
  projects(): ActionFileProject[]
  emit(projectId: string): void
  watch?: ActionFileWatchFactory
  signature?: ActionFileSignature
  log?: (message: string) => void
}

/** fs.watch on a directory; `persistent: false` never keeps the app alive. */
export const watchActionDirectory: ActionFileWatchFactory = (path, onChange, onError) => {
  const watcher = fsWatch(path, { persistent: false }, (_event, filename) => {
    onChange(typeof filename === 'string' ? filename : null)
  })
  watcher.on('error', onError)
  return { close: () => watcher.close() }
}

export const actionFileSignature: ActionFileSignature = async (path) => {
  try {
    const stats = await fsStat(path)
    return `${stats.mtimeMs}:${stats.size}`
  } catch (error) {
    const code = errnoCode(error)
    return code === 'ENOENT' ? 'absent' : `error:${code ?? 'unknown'}`
  }
}

interface Runtime {
  project: ActionFileProject
  rootWatcher: ActionFileWatchHandle | null
  dirWatcher: ActionFileWatchHandle | null
  debounce: ReturnType<typeof setTimeout> | null
  poll: ReturnType<typeof setTimeout> | null
  polling: boolean
  signature: string | null
  /** A watch failure was logged for this project (spec Behaviour 19: once). */
  logged: boolean
  stopped: boolean
}

export class ActionFileWatcher {
  readonly #deps: ActionFileWatcherDeps
  readonly #watch: ActionFileWatchFactory
  readonly #signature: ActionFileSignature
  readonly #log: (message: string) => void
  readonly #runtimes = new Map<string, Runtime>()
  /** Logged watch failures survive a project's restart, so each is logged once. */
  readonly #loggedFailures = new Set<string>()
  #started = false

  constructor(deps: ActionFileWatcherDeps) {
    this.#deps = deps
    this.#watch = deps.watch ?? watchActionDirectory
    this.#signature = deps.signature ?? actionFileSignature
    this.#log = deps.log ?? ((message) => console.warn(message))
  }

  /** Starts watching every registered file-capable project (app start). */
  start(): void {
    if (this.#started) return
    this.#started = true
    for (const project of this.#deps.projects()) this.#start(project)
  }

  /**
   * Reconciles with the registered projects after one was added or removed
   * (spec Behaviour 21). A project added at runtime is announced once, so a
   * repository that already holds `.nekode/actions.json` shows its actions.
   */
  sync(): void {
    if (!this.#started) return
    const projects = this.#deps.projects()
    const ids = new Set(projects.map((project) => project.id))
    for (const runtime of [...this.#runtimes.values()]) {
      if (!ids.has(runtime.project.id)) this.#stop(runtime)
    }
    for (const project of projects) {
      if (this.#runtimes.has(project.id)) continue
      this.#start(project)
      this.#deps.emit(project.id)
    }
  }

  /** projects:remove: stops watching the project without an announcement. */
  remove(projectId: string): void {
    const runtime = this.#runtimes.get(projectId)
    if (runtime !== undefined) this.#stop(runtime)
  }

  /** App quit: stops every watcher and timer; later calls do nothing. */
  shutdown(): void {
    for (const runtime of [...this.#runtimes.values()]) this.#stop(runtime)
    this.#started = false
  }

  #start(project: ActionFileProject): void {
    const runtime: Runtime = {
      project,
      rootWatcher: null,
      dirWatcher: null,
      debounce: null,
      poll: null,
      polling: false,
      signature: null,
      logged: this.#loggedFailures.has(project.id),
      stopped: false,
    }
    this.#runtimes.set(project.id, runtime)
    if (project.environment === 'wsl') {
      this.#startPolling(runtime)
      return
    }
    try {
      runtime.rootWatcher = this.#watch(
        project.root,
        (filename) => this.#onRootChange(runtime, filename),
        (error) => this.#fail(runtime, project.root, error),
      )
    } catch (error) {
      this.#fail(runtime, project.root, error)
      return
    }
    this.#watchDir(runtime)
  }

  #stop(runtime: Runtime): void {
    runtime.stopped = true
    this.#closeWatchers(runtime)
    if (runtime.debounce !== null) clearTimeout(runtime.debounce)
    if (runtime.poll !== null) clearTimeout(runtime.poll)
    runtime.debounce = null
    runtime.poll = null
    if (this.#runtimes.get(runtime.project.id) === runtime) {
      this.#runtimes.delete(runtime.project.id)
    }
  }

  /** (Re)opens the `.nekode` watcher; a missing folder waits for the root watcher. */
  #watchDir(runtime: Runtime): void {
    runtime.dirWatcher?.close()
    runtime.dirWatcher = null
    const dir = joinProjectPath(runtime.project.root.replace(/\\/g, '/'), ACTION_DIR)
    try {
      const handle: ActionFileWatchHandle = this.#watch(
        dir,
        (filename) => {
          if (filename === null || filename === ACTION_FILE) this.#changed(runtime)
        },
        (error) => void this.#onDirError(runtime, handle, dir, error),
      )
      runtime.dirWatcher = handle
    } catch (error) {
      const code = errnoCode(error)
      if (code === 'ENOENT' || code === 'ENOTDIR') return
      this.#fail(runtime, dir, error)
    }
  }

  /**
   * On Windows, deleting the watched `.nekode` makes its watch report an
   * error (EPERM). The handle is closed at once, so it cannot keep the folder
   * delete-pending. A folder that is gone is no watch failure: the root watch
   * reopens it when it reappears, and the deletion is announced. An error
   * while the folder still exists falls back to polling.
   */
  async #onDirError(
    runtime: Runtime,
    handle: ActionFileWatchHandle,
    dir: string,
    error: Error,
  ): Promise<void> {
    if (runtime.stopped || runtime.polling) return
    handle.close()
    if (runtime.dirWatcher === handle) runtime.dirWatcher = null
    const state = await this.#signature(dir)
    if (runtime.stopped || runtime.polling) return
    if (state === 'absent') this.#changed(runtime)
    else this.#fail(runtime, dir, error)
  }

  #onRootChange(runtime: Runtime, filename: string | null): void {
    if (runtime.stopped || runtime.polling) return
    if (filename !== null && filename !== ACTION_DIR) return
    // `.nekode` appeared, disappeared or was replaced: watch the new folder.
    this.#watchDir(runtime)
    this.#changed(runtime)
  }

  #changed(runtime: Runtime): void {
    if (runtime.stopped) return
    if (runtime.debounce !== null) clearTimeout(runtime.debounce)
    runtime.debounce = setTimeout(() => {
      runtime.debounce = null
      if (!runtime.stopped) this.#deps.emit(runtime.project.id)
    }, ACTION_FILE_DEBOUNCE_MS)
  }

  /** A watch that cannot start or reports an error falls back to polling (spec Behaviour 19). */
  #fail(runtime: Runtime, path: string, error: unknown): void {
    if (runtime.stopped || runtime.polling) return
    if (!runtime.logged) {
      runtime.logged = true
      this.#loggedFailures.add(runtime.project.id)
      this.#log(
        `[actions] cannot watch ${path} for project ${runtime.project.id}; polling every ${
          ACTION_FILE_POLL_MS / 1000
        } s: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
    this.#closeWatchers(runtime)
    this.#startPolling(runtime)
  }

  #closeWatchers(runtime: Runtime): void {
    runtime.rootWatcher?.close()
    runtime.dirWatcher?.close()
    runtime.rootWatcher = null
    runtime.dirWatcher = null
  }

  #filePath(runtime: Runtime): string {
    return joinProjectPath(runtime.project.root.replace(/\\/g, '/'), ACTION_DIR, ACTION_FILE)
  }

  /** The first signature is the baseline; each later one that differs is announced. */
  #startPolling(runtime: Runtime): void {
    runtime.polling = true
    void this.#pollOnce(runtime)
  }

  async #pollOnce(runtime: Runtime): Promise<void> {
    runtime.poll = null
    const signature = await this.#signature(this.#filePath(runtime))
    if (runtime.stopped) return
    const previous = runtime.signature
    runtime.signature = signature
    if (previous !== null && previous !== signature) this.#deps.emit(runtime.project.id)
    runtime.poll = setTimeout(() => {
      void this.#pollOnce(runtime)
    }, ACTION_FILE_POLL_MS)
  }
}
