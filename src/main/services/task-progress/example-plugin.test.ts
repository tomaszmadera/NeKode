import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { TaskProgressChangedEvent } from '@shared/ipc-contract'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PluginService } from '../plugins/plugin-service'
import { TaskProgressPluginClient } from './plugin-client'
import { TaskProgressService } from './task-progress-service'
import { APP_ROOT, realPluginService } from './task-progress-test-support'

// Integration (spec task-progress-adapters Required tests): the shipped example
// plugin is copied into a temp user plugins directory, read through its real
// manifest by a real PluginService, and run as a real `node` process over
// JSON-RPC.

const EXAMPLE_DIR = join(APP_ROOT, 'plugins/task-progress-example')
const ID = 'task-progress-example'

let root: string
let projectDir: string
let plugins: PluginService
let userDataPath: string
let service: TaskProgressService | null = null

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'nekode-progress-example-'))
  projectDir = join(root, 'project with spaces')
  const host = realPluginService({ root, bundledDirectories: [] })
  plugins = host.plugins
  userDataPath = host.userDataPath
  cpSync(EXAMPLE_DIR, join(host.userPluginsDir, 'example'), { recursive: true })
  mkdirSync(join(projectDir, '.nekode'), { recursive: true })
  plugins.startAll()
  await plugins.setEnabled(ID, true)
})

afterEach(async () => {
  service?.shutdown()
  service = null
  await plugins.shutdown()
  // Windows can still hold the plugin directory briefly after shutdown (EPERM).
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
})

function createService(): TaskProgressService {
  const store = new Map<string, string>()
  service = new TaskProgressService({
    projects: { get: (id) => (id === 'p1' ? { path: projectDir } : null) },
    state: {
      get: (key) => store.get(key) ?? null,
      set: (key, value) => {
        store.set(key, value)
      },
      delete: (key) => {
        store.delete(key)
      },
    },
    plugins,
    userDataPath,
  })
  return service
}

function writeSnapshot(content: string): void {
  writeFileSync(join(projectDir, '.nekode', 'task-progress.json'), content)
}

describe('example task progress plugin', () => {
  it('is listed from its real manifest as an enabled user plugin', () => {
    const { adapters, warnings } = createService().adaptersList()
    expect(warnings).toEqual([])
    expect(adapters).toEqual([
      {
        id: ID,
        name: 'Example: JSON snapshot file',
        environments: ['local', 'wsl'],
        configSchema: [
          {
            key: 'path',
            label: 'Snapshot file (relative to the project root)',
            type: 'string',
            required: true,
            default: '.nekode/task-progress.json',
          },
        ],
        enabled: true,
        running: expect.any(Boolean),
      },
    ])
  })

  it('passes Test with the example snapshot', async () => {
    writeSnapshot(readFileSync(join(EXAMPLE_DIR, 'example-snapshot.json'), 'utf8'))
    const result = await createService().test('p1', ID, { path: '.nekode/task-progress.json' })
    expect(result).toEqual({ ok: true, summary: 'Found 1 task in .nekode/task-progress.json.' })
  })

  it('reports a missing snapshot file as a config error', async () => {
    const result = await createService().test('p1', ID, { path: '.nekode/missing.json' })
    expect(result).toEqual({
      ok: false,
      error: {
        code: 'config',
        message: `Adapter "${ID}" (test): Snapshot file not found: .nekode/missing.json`,
      },
    })
  })

  it('reports a path outside the project as a config error', async () => {
    // The escaping path exists, so a missing-file failure cannot satisfy the row:
    // only the plugin's containment guard can produce this message.
    writeFileSync(join(root, 'x.json'), '{}')
    const result = await createService().test('p1', ID, { path: '../x.json' })
    expect(result).toEqual({
      ok: false,
      error: {
        code: 'config',
        message: `Adapter "${ID}" (test): Field "path" must stay inside the project: ../x.json`,
      },
    })
  })

  it('reports a file of another format as unsupported_source', async () => {
    writeSnapshot('{"tasks": "nope"}')
    const result = await createService().test('p1', ID, { path: '.nekode/task-progress.json' })
    expect(result).toMatchObject({ ok: false, error: { code: 'unsupported_source' } })
  })

  it('answers taskProgress/snapshot with the file and a default watch entry', async () => {
    const { schemaVersion, generatedAt, tasks } = JSON.parse(
      readFileSync(join(EXAMPLE_DIR, 'example-snapshot.json'), 'utf8'),
    ) as Record<string, unknown>
    writeSnapshot(JSON.stringify({ schemaVersion, generatedAt, tasks }))
    const client = new TaskProgressPluginClient({ plugins, userDataPath })
    const data = await client.invoke(
      ID,
      'snapshot',
      {
        config: { path: '.nekode/task-progress.json' },
        project: { root: projectDir, environment: 'local' },
      },
      new AbortController().signal,
    )
    expect(data).toEqual({
      schemaVersion,
      generatedAt,
      tasks,
      watch: [{ path: '.nekode', recursive: false }],
    })
  })
})

describe('example task progress plugin observed through the service', () => {
  it('reads the snapshot as a real process and refreshes after a watched file change', async () => {
    const snapshot = JSON.parse(
      readFileSync(join(EXAMPLE_DIR, 'example-snapshot.json'), 'utf8'),
    ) as { tasks: Record<string, unknown>[] }
    writeSnapshot(JSON.stringify(snapshot))
    const service = createService()
    const events: TaskProgressChangedEvent[] = []
    service.onChanged((event) => events.push(event))
    service.setVisible(true)
    service.saveBinding('p1', ID, { path: '.nekode/task-progress.json' })
    service.observe(['p1'])
    try {
      await vi.waitFor(() => expect(service.get('p1')?.status).toBe('ok'), { timeout: 10_000 })
      expect(service.get('p1')?.tasks.map((task) => task.id)).toEqual(['demo-1-first-task'])
      // The minimum gap between reads is 2 s; wait it out so the change read is not throttled.
      await new Promise((resolve) => setTimeout(resolve, 2_100))
      writeSnapshot(
        JSON.stringify({
          ...snapshot,
          tasks: [...snapshot.tasks, { ...snapshot.tasks[0], id: 'demo-2-second-task' }],
        }),
      )
      await vi.waitFor(
        () =>
          expect(service.get('p1')?.tasks.map((task) => task.id)).toEqual([
            'demo-1-first-task',
            'demo-2-second-task',
          ]),
        { timeout: 3_000, interval: 50 },
      )
      expect(events.every((event) => event.projectId === 'p1')).toBe(true)
    } finally {
      service.shutdown()
    }
  }, 20_000)
})
