import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { PluginService } from '../plugins/plugin-service'
import { TASK_PROGRESS_CAPABILITY, TaskProgressPluginClient } from './plugin-client'
import { validateTaskProgressSnapshot } from './snapshot'
import { TaskProgressService } from './task-progress-service'
import { APP_ROOT, realPluginService } from './task-progress-test-support'

// Integration (spec task-progress-adapters Required tests): an external
// task-progress plugin named by NEKODE_TASK_PROGRESS_ADAPTER_DIR is installed
// as a user plugin, enabled, and run as a real process by a real
// PluginService over fixture Agent Harness task records, including an archived
// and a completed record. Without the variable the suite is skipped.

const ENV = 'NEKODE_TASK_PROGRESS_ADAPTER_DIR'
const pluginSource = process.env[ENV]

/** The real task-status producer files the fixture project needs. */
const PRODUCER_FILES = [
  '.agents/scripts/task-status',
  '.agents/scripts/common.py',
  '.agents/skills/task-record/scripts/verification_subject.py',
]

const FIXTURES = [
  { id: 'demo-live', status: 'active', archived: false },
  { id: 'demo-completed', status: 'completed', archived: false },
  { id: 'demo-archived-completed', status: 'completed', archived: true },
] as const

function taskRecord(id: string, status: string): string {
  const completed = status === 'completed'
  return `---
id: ${id}
schema_version: 4
status: ${status}
intent: analysis
complexity: small
durability: recorded
created: 2026-01-01T00:00:00Z
completed: ${completed ? '2026-01-01T01:00:00Z' : 'none'}
current_phase: Phase 0
current_step: ${completed ? 'none' : 'Phase 0.1'}
updated: 2026-01-01
branch: main
worktree: current
next_action: ${completed ? 'none' : 'Inspect fixture'}
blockers: none
---
# ${id}
## Objective
Read the fixture.
## Scope
Fixture only.
## Phase 0 - Intake
- [${completed ? 'x' : ' '}] Phase 0.1 - Inspect the repository and refine the provisional classification
## Decisions
Fixture only.
## Changed files
No product changes.
## Verification
Informational result with no final check.
## Timing
| Element | Kind | Started | Ended |
|---|---|---|---|
## Checkpoints
| Step | Completed |
|---|---|
${completed ? '| Phase 0.1 | 2026-01-01T00:30:00Z |\n' : ''}
## Risks and blockers
None.
## Resume instructions
${completed ? 'Complete.' : 'Inspect fixture.'}
`
}

describe.skipIf(pluginSource === undefined || pluginSource === '')(
  `external task-progress plugin (skipped unless ${ENV} names a task-progress plugin directory)`,
  () => {
    let root: string
    let projectDir: string
    let plugins: PluginService
    let userDataPath: string
    let service: TaskProgressService
    let pluginId: string
    let config: Record<string, string>

    beforeAll(async () => {
      root = mkdtempSync(join(tmpdir(), 'nekode-tp-external-'))
      projectDir = join(root, 'project')
      for (const relative of PRODUCER_FILES) {
        const target = join(projectDir, relative)
        mkdirSync(dirname(target), { recursive: true })
        writeFileSync(target, readFileSync(join(APP_ROOT, relative)))
      }
      writeFileSync(
        join(projectDir, '.agents/project-profile.yaml'),
        'project:\n  name: Adapter fixtures\n',
      )
      for (const { id, status, archived } of FIXTURES) {
        const file = join(projectDir, '.agents/tasks', archived ? 'archive' : '', id, 'task.md')
        mkdirSync(dirname(file), { recursive: true })
        writeFileSync(file, taskRecord(id, status))
      }

      const host = realPluginService({ root, bundledDirectories: [] })
      plugins = host.plugins
      userDataPath = host.userDataPath
      const installed = join(host.userPluginsDir, basename(resolve(pluginSource as string)))
      cpSync(resolve(pluginSource as string), installed, { recursive: true })
      plugins.startAll()
      const plugin = plugins
        .listByCapability(TASK_PROGRESS_CAPABILITY)
        .find((entry) => entry.directory === installed)
      if (plugin === undefined) {
        const problems = plugins
          .unavailableByCapability(TASK_PROGRESS_CAPABILITY)
          .map((entry) => `${entry.status}: ${entry.error}`)
        throw new Error(
          `${ENV}=${pluginSource} is not a runnable task-progress plugin${problems.length > 0 ? ` (${problems.join('; ')})` : ''}`,
        )
      }
      pluginId = plugin.id
      config = Object.fromEntries(
        (plugin.manifest.taskProgress?.configSchema ?? [])
          .filter((field) => field.default !== undefined)
          .map((field) => [field.key, String(field.default)]),
      )
      await plugins.setEnabled(pluginId, true)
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
    }, 60_000)

    afterAll(async () => {
      service?.shutdown()
      await plugins?.shutdown()
      if (root) rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
    })

    it('passes Test and returns a valid snapshot with archived and completed records', async () => {
      const result = await service.test('p1', pluginId, config)
      // A failing Test names its reason, for example a required field without a default.
      expect(result, `Test failed: ${JSON.stringify(result)}`).toMatchObject({ ok: true })
      const client = new TaskProgressPluginClient({ plugins, userDataPath })
      const data = await client.invoke(
        pluginId,
        'snapshot',
        { config, project: { root: projectDir, environment: 'local' } },
        new AbortController().signal,
      )
      const snapshot = validateTaskProgressSnapshot(data, 'external plugin fixture', projectDir)
      expect(snapshot.tasks).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            id: 'demo-live',
            state: 'active',
            location: 'live',
            recordState: 'valid',
          }),
          expect.objectContaining({
            id: 'demo-completed',
            state: 'completed',
            location: 'live',
            recordState: 'valid',
          }),
          expect.objectContaining({
            id: 'demo-archived-completed',
            state: 'completed',
            location: 'archived',
            recordState: 'valid',
          }),
        ]),
      )
    }, 30_000)
  },
)
