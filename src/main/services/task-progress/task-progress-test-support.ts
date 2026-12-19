import { type ChildProcess, spawn as nodeSpawn } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { build } from 'vite'
import { vi } from 'vitest'
import { NotificationService } from '../notifications/notification-service'
import { PluginService } from '../plugins/plugin-service'
import {
  type FakeChild,
  type FakeSpawner,
  fakeSpawner,
  MemoryState,
  writeManifest,
} from '../plugins/plugin-test-support'

// A real PluginService over scripted plugin processes (the process boundary is
// faked, the plugin host is not). Plugins answer `initialize`, `shutdown` and
// `exit` by themselves; `onRequest` scripts the task-progress methods.

export interface FakePluginSpec {
  id: string
  name: string
  source?: 'bundled' | 'user'
  /** The manifest `taskProgress` section; omitted when undefined. */
  taskProgress?: unknown
  /** Extra or replacing manifest fields (for invalid manifests). */
  manifest?: Record<string, unknown>
}

export interface TaskProgressPluginHarness {
  root: string
  userDataPath: string
  plugins: PluginService
  spawner: FakeSpawner
  /** Scripts `taskProgress/*` requests; unanswered by default. */
  onRequest: ((message: Record<string, unknown>, child: FakeChild) => void) | null
  /** When false, `initialize` waits for `child.answer('initialize', ...)`. */
  autoInitialize: boolean
  /** The newest process of a plugin. */
  child(pluginId: string): FakeChild
  /** Requests with `method` the plugin received, newest last. */
  requests(pluginId: string, method?: string): Array<Record<string, unknown>>
  writeLegacyAdapter(dir: string, manifest: Record<string, unknown>): void
  dispose(): Promise<void>
}

export function taskProgressPluginManifest(spec: FakePluginSpec): Record<string, unknown> {
  return {
    id: spec.id,
    name: spec.name,
    version: '1.0.0',
    apiVersion: 3,
    invocation: { command: 'node', args: ['index.cjs'] },
    capabilities: ['task-progress'],
    slots: [],
    configSchema: [],
    ...(spec.taskProgress === undefined ? {} : { taskProgress: spec.taskProgress }),
    ...spec.manifest,
  }
}

export function taskProgressPluginHarness(specs: FakePluginSpec[]): TaskProgressPluginHarness {
  const root = mkdtempSync(join(tmpdir(), 'nekode-tp-plugins-'))
  const userDataPath = join(root, 'userData')
  const userPluginsDir = join(userDataPath, 'plugins')
  const directories = new Map<string, string>()
  const bundledDirectories: string[] = []
  for (const spec of specs) {
    const dir =
      spec.source === 'user' ? join(userPluginsDir, spec.id) : join(root, 'bundled', spec.id)
    writeManifest(dir, taskProgressPluginManifest(spec))
    directories.set(spec.id, dir)
    if (spec.source !== 'user') bundledDirectories.push(dir)
  }
  const spawner = fakeSpawner()
  const plugins = new PluginService({
    state: new MemoryState(),
    userPluginsDir,
    userDataPath,
    bundledDirectories,
    host: { name: 'NeKode', version: '1.0.0' },
    notifications: new NotificationService(),
    openExternal: vi.fn().mockResolvedValue(undefined),
    listWslDistributions: vi.fn().mockResolvedValue([]),
    spawn: spawner.spawn,
    killTree: spawner.killTree,
    log: vi.fn(),
  })
  const harness: TaskProgressPluginHarness = {
    root,
    userDataPath,
    plugins,
    spawner,
    onRequest: null,
    autoInitialize: true,
    child(pluginId) {
      const dir = directories.get(pluginId)
      const child = spawner.children.filter((entry) => entry.options.cwd === dir).at(-1)
      if (child === undefined) throw new Error(`plugin ${pluginId} has no process`)
      return child
    },
    requests(pluginId, method) {
      const dir = directories.get(pluginId)
      return spawner.children
        .filter((entry) => entry.options.cwd === dir)
        .flatMap((entry) => entry.received)
        .filter((message) =>
          method === undefined
            ? typeof message.method === 'string' && message.method.startsWith('taskProgress/')
            : message.method === method,
        )
    },
    writeLegacyAdapter(dir, manifest) {
      const target = join(userDataPath, 'task-progress-adapters', dir)
      mkdirSync(target, { recursive: true })
      writeFileSync(join(target, 'adapter.json'), JSON.stringify(manifest))
    },
    async dispose() {
      await plugins.shutdown()
      rmSync(root, { recursive: true, force: true })
    },
  }
  spawner.onSpawn = (child) => {
    child.on('message', (message: Record<string, unknown>) => {
      if (message.id === undefined) {
        if (message.method === 'exit') child.exit(0)
        return
      }
      if (message.method === 'initialize') {
        if (harness.autoInitialize) child.send({ id: message.id, result: { apiVersion: 3 } })
        return
      }
      if (message.method === 'shutdown') {
        child.send({ id: message.id, result: {} })
        return
      }
      harness.onRequest?.(message, child)
    })
  }
  plugins.startAll()
  return harness
}

/** Repository root, for the plugin sources under `plugins/`. */
export const APP_ROOT = resolve(import.meta.dirname, '../../../..')

/**
 * Builds a bundled task-progress plugin with its real vite config into a new
 * directory holding exactly what packaging copies (`plugin.json`,
 * `dist/index.cjs`), so tests never depend on a stale or missing checkout dist.
 */
export async function buildBundledTaskProgressPlugin(name: string, into: string): Promise<string> {
  const source = join(APP_ROOT, 'plugins', name)
  const dir = join(into, basename(source))
  mkdirSync(dir, { recursive: true })
  copyFileSync(join(source, 'plugin.json'), join(dir, 'plugin.json'))
  await build({
    configFile: join(source, 'vite.config.ts'),
    build: { outDir: join(dir, 'dist'), emptyOutDir: true },
  })
  return dir
}

/** A real PluginService that spawns real plugin processes; `spawned` records them. */
export function realPluginService(options: {
  root: string
  bundledDirectories: readonly string[]
}): {
  plugins: PluginService
  userDataPath: string
  userPluginsDir: string
  spawned: Array<{ cwd: string | undefined; child: ChildProcess }>
} {
  const spawned: Array<{ cwd: string | undefined; child: ChildProcess }> = []
  const userDataPath = join(options.root, 'userData')
  const userPluginsDir = join(userDataPath, 'plugins')
  mkdirSync(userPluginsDir, { recursive: true })
  const plugins = new PluginService({
    state: new MemoryState(),
    userPluginsDir,
    userDataPath,
    bundledDirectories: options.bundledDirectories,
    host: { name: 'NeKode', version: '1.0.0' },
    notifications: new NotificationService(),
    openExternal: vi.fn().mockResolvedValue(undefined),
    listWslDistributions: vi.fn().mockResolvedValue([]),
    spawn: (command, args, spawnOptions) => {
      const child = nodeSpawn(command, args, spawnOptions)
      spawned.push({ cwd: spawnOptions.cwd?.toString(), child })
      return child
    },
    log: vi.fn(),
  })
  return { plugins, userDataPath, userPluginsDir, spawned }
}
