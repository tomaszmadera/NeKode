import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PluginService } from '../plugins/plugin-service'
import {
  type TaskProgressAction,
  TaskProgressAdapterError,
  TaskProgressCancelledError,
  TaskProgressPluginClient,
} from './plugin-client'
import { validateTaskProgressSnapshot } from './snapshot'
import { TaskProgressService } from './task-progress-service'
import {
  APP_ROOT,
  buildBundledTaskProgressPlugin,
  realPluginService,
} from './task-progress-test-support'

// The bundled task-progress plugins built with their real vite configs and run
// as real processes by a real PluginService over JSON-RPC (spec
// task-progress-adapters Required tests): typed failures in `error.data.code`
// map to the same error codes, and `$/cancelRequest` stops only the request.

let pluginsRoot: string
let plugins: PluginService
let userDataPath: string
let harnessDir: string
let spawned: ReturnType<typeof realPluginService>['spawned']
let client: TaskProgressPluginClient
let root: string

beforeAll(async () => {
  pluginsRoot = mkdtempSync(join(tmpdir(), 'nekode-tp-bundled-'))
  const bundled = join(pluginsRoot, 'bundled')
  const bundledDirectories = [
    await buildBundledTaskProgressPlugin('task-progress-nekode-work-record', bundled),
    await buildBundledTaskProgressPlugin('task-progress-agent-harness', bundled),
  ]
  harnessDir = bundledDirectories[1]
  const host = realPluginService({ root: pluginsRoot, bundledDirectories })
  spawned = host.spawned
  plugins = host.plugins
  userDataPath = host.userDataPath
  plugins.startAll()
  await plugins.setEnabled('nekode-work-record', true)
  await plugins.setEnabled('agent-harness', true)
  client = new TaskProgressPluginClient({ plugins, userDataPath })
}, 120_000)

afterAll(async () => {
  await plugins?.shutdown()
  rmSync(pluginsRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
})

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'nekode-tp-project-'))
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
})

function write(relative: string, content = 'opaque record') {
  const file = join(root, relative)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, content)
  return file
}

function invoke(
  adapterId: string,
  action: TaskProgressAction = 'snapshot',
  signal = new AbortController().signal,
) {
  return client.invoke(
    adapterId,
    action,
    { config: {}, project: { root, environment: 'local' } },
    signal,
  )
}

function memoryState() {
  const store = new Map<string, string>()
  return {
    get: (key: string) => store.get(key) ?? null,
    set: (key: string, value: string) => {
      store.set(key, value)
    },
    delete: (key: string) => {
      store.delete(key)
    },
  }
}

describe('bundled plugins', () => {
  it('are listed as bundled, enabled, local-only task-progress plugins', () => {
    expect(client.list()).toEqual({
      adapters: [
        expect.objectContaining({
          id: 'agent-harness',
          name: 'Agent Harness',
          bundled: true,
          environments: ['local'],
          configSchema: [],
          enabled: true,
        }),
        expect.objectContaining({
          id: 'nekode-work-record',
          bundled: true,
          environments: ['local'],
          configSchema: [],
          enabled: true,
        }),
      ],
      warnings: [],
    })
  })
})

const STATE = {
  schemaVersion: 1,
  status: 'active',
  phases: [
    {
      name: 'Implementation',
      steps: [
        { id: '1.1', label: 'Add the parser', done: true },
        { id: '1.2', label: 'Wire the UI', done: false },
      ],
    },
  ],
  currentStepId: '1.2',
  nextAction: 'Add the renderer test',
  updatedAt: '2026-11-16T12:00:00Z',
}
const block = (state: unknown = STATE) =>
  `# Context\n\n\`\`\`nekode-state\n${JSON.stringify(state)}\n\`\`\`\n`
function record(path: string, text = block()) {
  return write(join(path, 'progress.md'), text)
}

describe('NeKode work record plugin process', () => {
  it('returns a validated fixture snapshot, parent identity, and watch roots', async () => {
    record('work/nested/T-1')
    record('work-completed/T-2', block({ ...STATE, status: 'completed' }))
    const snapshot = validateTaskProgressSnapshot(
      await invoke('nekode-work-record'),
      'fixture',
      root,
    )
    expect(snapshot.watch).toEqual([
      { path: 'work', recursive: true },
      { path: 'work-completed', recursive: true },
    ])
    expect(snapshot.tasks).toMatchObject([
      {
        id: 'T-1',
        ref: 'T-1',
        location: 'live',
        recordState: 'valid',
        phases: STATE.phases,
        currentStepId: '1.2',
        nextAction: STATE.nextAction,
        timing: null,
        path: 'work/nested/T-1/progress.md',
        updatedAt: STATE.updatedAt,
      },
      { id: 'T-2', location: 'archived', state: 'completed', timing: null },
    ])
  })
  it('keeps live over archived duplicates and reports invalid records in Test', async () => {
    record('work/T-1')
    record('work/T-2', 'context only')
    record('work-completed/T-1')
    const snapshot = validateTaskProgressSnapshot(
      await invoke('nekode-work-record'),
      'fixture',
      root,
    )
    expect(snapshot.tasks.map((task) => [task.id, task.recordState])).toEqual([
      ['T-1', 'valid'],
      ['T-2', 'invalid'],
    ])
    expect(await invoke('nekode-work-record', 'test')).toEqual({
      summary: '2 work records, 1 invalid, 0 unsupported, 1 duplicate ignored',
    })
  })
  it('returns an empty snapshot for missing directories', async () => {
    expect(
      validateTaskProgressSnapshot(await invoke('nekode-work-record'), 'fixture', root),
    ).toMatchObject({ watch: [], tasks: [] })
  })
  it('uses mtime when updatedAt is absent and accepts empty phases', async () => {
    const file = record('work/T-1', block({ schemaVersion: 1, status: 'completed', phases: [] }))
    const snapshot = validateTaskProgressSnapshot(
      await invoke('nekode-work-record'),
      'fixture',
      root,
    )
    expect(snapshot.tasks[0]).toMatchObject({
      recordState: 'valid',
      phases: [],
      updatedAt: statSync(file).mtime.toISOString(),
    })
  })
  it('excludes directory junctions, including a linked watch root', async () => {
    record('outside/T-out')
    mkdirSync(join(root, 'work'))
    symlinkSync(join(root, 'outside'), join(root, 'work/linked'), 'junction')
    symlinkSync(join(root, 'outside'), join(root, 'work-completed'), 'junction')
    expect(
      validateTaskProgressSnapshot(await invoke('nekode-work-record'), 'fixture', root),
    ).toMatchObject({ watch: [{ path: 'work', recursive: true }], tasks: [] })
  })
  it('maps a missing project root to a config error through the plugin host', async () => {
    rmSync(root, { recursive: true })
    const error = await invoke('nekode-work-record').catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(TaskProgressAdapterError)
    expect(error).toMatchObject({
      code: 'config',
      message: expect.stringContaining('Adapter "nekode-work-record" (snapshot): '),
    })
  })
  it('rejects WSL in the service before sending a request', async () => {
    const service = new TaskProgressService({
      projects: { get: () => ({ path: '\\\\wsl.localhost\\Ubuntu\\project' }) },
      state: memoryState(),
      plugins,
      userDataPath,
    })
    try {
      expect(await service.test('p1', 'nekode-work-record', {})).toMatchObject({
        ok: false,
        error: { code: 'environment_unsupported' },
      })
    } finally {
      service.shutdown()
    }
  })
  it('supports service binding, Test and observation with no user plugin', async () => {
    record('work/T-1')
    const service = new TaskProgressService({
      projects: { get: () => ({ path: root }) },
      state: memoryState(),
      plugins,
      userDataPath,
    })
    try {
      expect(await service.test('p1', 'nekode-work-record', {})).toMatchObject({ ok: true })
      service.saveBinding('p1', 'nekode-work-record', {})
      service.setVisible(true)
      service.observe(['p1'])
      await vi.waitFor(() => expect(service.get('p1')?.tasks[0]?.id).toBe('T-1'), {
        timeout: 5000,
      })
    } finally {
      service.shutdown()
    }
  })
})

function task(overrides: Record<string, unknown> = {}) {
  return {
    id: 'demo-live',
    title: 'Fixture work',
    status: 'active',
    record_state: 'valid',
    activity: 'working',
    errors: [],
    path: '.agents/tasks/demo-live/task.md',
    phases: [
      {
        number: 2,
        name: 'Implementation',
        steps: [
          { id: 'Phase 2.1', label: 'Implement fixture', checked: true },
          { id: 'Phase 2.2', label: 'Verify fixture', checked: false },
        ],
      },
    ],
    current_step: 'Phase 2.2',
    next_action: 'Run the check',
    blockers: 'none',
    timing: { checkpoints: [{ step: 'Phase 2.1', phase: 2, completed: '2026-01-01T00:30:00Z' }] },
    ...overrides,
  }
}
function source(tasks: unknown[] = [task()]) {
  return { schema_version: 2, tasks }
}
function producer(payload: unknown, expectedPaths?: string[]) {
  const pathCheck =
    expectedPaths === undefined
      ? `assert sys.argv[1] == '--json' and len(sys.argv) >= 3`
      : `assert sys.argv[1:] == ['--json', *${JSON.stringify(expectedPaths)}], sys.argv[1:]`
  write(
    '.agents/scripts/task-status',
    `import json, os, sys\n${pathCheck}\nassert os.path.isfile('.agents/scripts/task-status')\nprint(${JSON.stringify(JSON.stringify(payload))})\n`,
  )
}
const realHarnessAvailable = existsSync(join(APP_ROOT, '.agents/scripts/task-status'))

describe('Agent Harness plugin process', () => {
  it.skipIf(!realHarnessAvailable)(
    'reads the real task-status producer without changing fixture project files',
    async () => {
      for (const relative of [
        '.agents/scripts/task-status',
        '.agents/scripts/common.py',
        '.agents/skills/task-record/scripts/verification_subject.py',
      ]) {
        write(relative, readFileSync(join(APP_ROOT, relative), 'utf8'))
      }
      write('.agents/project-profile.yaml', 'project:\n  name: Adapter fixtures\n')
      for (const [id, status, archived] of [
        ['demo-live', 'active', false],
        ['demo-archived', 'blocked', true],
        ['demo-completed', 'completed', false],
        ['demo-archived-completed', 'completed', true],
      ] as const) {
        const completed = status === 'completed'
        write(
          `.agents/tasks/${archived ? 'archive/' : ''}${id}/task.md`,
          `---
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
blockers: ${status === 'blocked' ? 'Await approval' : 'none'}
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
${completed ? '| implement | work | 2026-01-01T00:05:00Z | 2026-01-01T00:25:00Z |\n| review | work | 2026-01-01T00:25:00Z | 2026-01-01T00:35:00Z |\n| correction | work | 2026-01-01T00:35:00Z | 2026-01-01T00:45:00Z |\n' : status === 'active' ? '| implement | work | 2026-01-01T00:05:00Z |  |\n' : ''}
## Checkpoints
| Step | Completed |
|---|---|
${completed ? '| Phase 0.1 | 2026-01-01T00:30:00Z |\n' : ''}
## Risks and blockers
None.
## Resume instructions
${completed ? 'Complete.' : 'Inspect fixture.'}
`,
        )
      }
      write(
        '.agents/tasks/demo-unsupported/task.md',
        '---\nid: demo-unsupported\nschema_version: 999\nstatus: active\n---\n',
      )
      write(
        '.agents/tasks/demo-invalid/task.md',
        readFileSync(join(root, '.agents/tasks/demo-live/task.md'), 'utf8')
          .replace('id: demo-live', 'id: demo-invalid')
          .replace('## Objective', '## Missing objective'),
      )
      const files = () => readdirSync(root, { recursive: true }).map(String).sort()
      const before = files()
      const bytes = before
        .filter((relative) => statSync(join(root, relative)).isFile())
        .map((relative) => [relative, readFileSync(join(root, relative))] as const)
      const snapshot = validateTaskProgressSnapshot(
        await invoke('agent-harness'),
        'real task-status fixture',
        root,
      )
      expect(snapshot.tasks).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            id: 'demo-live',
            state: 'active',
            location: 'live',
            recordState: 'valid',
            activity: 'working',
            currentStepId: 'Phase 0.1',
            createdAt: '2026-01-01T00:00:00Z',
            completedAt: null,
            timing: expect.objectContaining({
              entries: [
                {
                  element: 'implement',
                  kind: 'work',
                  startedAt: '2026-01-01T00:05:00Z',
                  endedAt: null,
                  durationSeconds: null,
                },
              ],
              workSeconds: null,
              waitSeconds: null,
            }),
          }),
          expect.objectContaining({
            id: 'demo-archived',
            state: 'blocked',
            location: 'archived',
            recordState: 'valid',
            blockers: 'Await approval',
            timing: expect.objectContaining({
              entries: [],
              workSeconds: null,
              waitSeconds: null,
            }),
          }),
          expect.objectContaining({
            id: 'demo-completed',
            state: 'completed',
            location: 'live',
            recordState: 'valid',
            currentStepId: null,
            nextAction: null,
            createdAt: '2026-01-01T00:00:00Z',
            completedAt: '2026-01-01T01:00:00Z',
            reviews: 1,
            corrections: 1,
            checkpoints: [{ stepId: 'Phase 0.1', completedAt: '2026-01-01T00:30:00Z' }],
            timing: expect.objectContaining({
              workSeconds: 2400,
              waitSeconds: null,
              elapsedSeconds: 3600,
            }),
          }),
          expect.objectContaining({
            id: 'demo-archived-completed',
            state: 'completed',
            location: 'archived',
            recordState: 'valid',
            createdAt: '2026-01-01T00:00:00Z',
            completedAt: '2026-01-01T01:00:00Z',
            reviews: 1,
            corrections: 1,
            checkpoints: [{ stepId: 'Phase 0.1', completedAt: '2026-01-01T00:30:00Z' }],
          }),
          expect.objectContaining({
            id: 'demo-unsupported',
            state: 'active',
            recordState: 'unsupported',
            phases: [],
            currentStepId: null,
            timing: null,
            errors: [expect.stringContaining('unsupported task record schema_version')],
          }),
          expect.objectContaining({
            id: 'demo-invalid',
            recordState: 'invalid',
            errors: expect.arrayContaining([expect.stringContaining('Objective')]),
          }),
        ]),
      )
      expect(await invoke('agent-harness', 'test')).toEqual({
        summary: '6 task records, 2 completed',
      })
      expect(files()).toEqual(before)
      for (const [relative, content] of bytes)
        expect(readFileSync(join(root, relative))).toEqual(content)
    },
  )
  it('returns live, archived unfinished and completed fixtures', async () => {
    const tasks = [
      task(),
      task({
        id: 'demo-archived',
        path: '.agents/tasks/archive/demo-archived/task.md',
        status: 'blocked',
        blockers: 'Await approval',
      }),
      task({
        id: 'demo-completed',
        path: '.agents/tasks/demo-completed/task.md',
        status: 'completed',
        current_step: 'none',
        next_action: 'none',
      }),
    ]
    for (const entry of tasks) write(entry.path)
    producer(source(tasks), [
      '.agents/tasks/demo-completed/task.md',
      '.agents/tasks/demo-live/task.md',
      '.agents/tasks/archive/demo-archived/task.md',
    ])
    const before = tasks.map((entry) => readFileSync(join(root, entry.path), 'utf8'))
    const snapshot = validateTaskProgressSnapshot(await invoke('agent-harness'), 'fixture', root)
    expect(snapshot.watch).toEqual([{ path: '.agents/tasks', recursive: true }])
    expect(snapshot.tasks).toMatchObject([
      { id: 'demo-live', state: 'active', location: 'live' },
      { id: 'demo-archived', state: 'blocked', location: 'archived', blockers: 'Await approval' },
      { id: 'demo-completed', state: 'completed', currentStepId: null, nextAction: null },
    ])
    expect(await invoke('agent-harness', 'test')).toEqual({
      summary: '3 task records, 1 completed',
    })
    expect(tasks.map((entry) => readFileSync(join(root, entry.path), 'utf8'))).toEqual(before)
  })
  it.each([
    ['invalid JSON', "print('not json')", 'protocol', 'JSON'],
    [
      'unsupported schema',
      'print(\'{"schema_version":3,"tasks":[]}\')',
      'unsupported_source',
      'schema_version',
    ],
    [
      'non-zero exit',
      'import sys; print("secret diagnostic", file=sys.stderr); sys.exit(7)',
      'runtime',
      '7',
    ],
  ])('maps %s to its typed error through the plugin host', async (_name, script, code, message) => {
    write(task().path)
    write('.agents/scripts/task-status', script)
    const error = await invoke('agent-harness').catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(TaskProgressAdapterError)
    expect(error).toMatchObject({ code, message: expect.stringContaining(message) })
  })
  it('returns an actionable missing script error', async () => {
    await expect(invoke('agent-harness')).rejects.toMatchObject({
      code: 'runtime',
      message: expect.stringContaining('.agents/scripts/task-status'),
    })
  })
  // Producer pids a failing test could leave running; killed after each test.
  const producerPids: number[] = []
  afterEach(() => {
    for (const pid of producerPids.splice(0)) if (alive(pid)) process.kill(pid, 'SIGKILL')
  })
  // A task-status producer that sleeps with a sleeping grandchild; `started`
  // resolves their pids once both run.
  async function startSleepingProducer() {
    write(task().path)
    const pids = join(root, 'pids.txt')
    write(
      '.agents/scripts/task-status',
      [
        'import os, subprocess, sys, time',
        "child = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(60)'])",
        `open(${JSON.stringify(pids)}, 'w').write(f'{os.getpid()} {child.pid}')`,
        'time.sleep(60)',
        '',
      ].join('\n'),
    )
    return {
      started: async () => {
        await vi.waitFor(
          () => expect(existsSync(pids) && readFileSync(pids, 'utf8')).toMatch(/ /),
          { timeout: 10_000 },
        )
        const started = readFileSync(pids, 'utf8').split(' ').map(Number)
        producerPids.push(...started)
        return started
      },
    }
  }
  const alive = (pid: number) => {
    try {
      process.kill(pid, 0)
      return true
    } catch {
      return false
    }
  }
  const harnessProcesses = () => spawned.filter((entry) => entry.cwd === harnessDir)
  const stderrTail = () =>
    plugins.list().find((plugin) => plugin.id === 'agent-harness')?.stderrTail ?? ''
  // Real-process cancellation is not yet verified on Windows (taskkill /T);
  // the win32 kill path has a unit test in agent-harness.test.ts.
  it.skipIf(process.platform === 'win32')(
    'cancellation kills the task-status process tree, writes no stderr and keeps the plugin running',
    async () => {
      const producerRun = await startSleepingProducer()
      const [pluginProcess] = harnessProcesses()
      const stderrBefore = stderrTail()
      const controller = new AbortController()
      const pending = invoke('agent-harness', 'snapshot', controller.signal).catch(
        (caught: unknown) => caught,
      )
      const [producerPid, grandchildPid] = await producerRun.started()
      controller.abort()
      expect(await pending).toBeInstanceOf(TaskProgressCancelledError)
      await vi.waitFor(
        () => expect([alive(producerPid), alive(grandchildPid)]).toEqual([false, false]),
        { timeout: 5000 },
      )
      producer(source([task()]))
      expect(await invoke('agent-harness', 'test')).toEqual({
        summary: '1 task records, 0 completed',
      })
      // The cancelled request ended without a stack trace in the plugin status.
      expect(stderrTail()).toBe(stderrBefore)
      expect(harnessProcesses()).toEqual([pluginProcess])
      expect(pluginProcess.child.exitCode).toBeNull()
    },
    20_000,
  )
  it.skipIf(process.platform === 'win32')(
    'a plugin restart during a snapshot kills the task-status process tree',
    async () => {
      const producerRun = await startSleepingProducer()
      const pending = invoke('agent-harness').catch((caught: unknown) => caught)
      const [producerPid, grandchildPid] = await producerRun.started()
      await plugins.restart('agent-harness')
      expect(await pending).toBeInstanceOf(TaskProgressAdapterError)
      await vi.waitFor(
        () => expect([alive(producerPid), alive(grandchildPid)]).toEqual([false, false]),
        { timeout: 5000 },
      )
      producer(source([task()]))
      expect(await invoke('agent-harness', 'test')).toEqual({
        summary: '1 task records, 0 completed',
      })
    },
    20_000,
  )
})
