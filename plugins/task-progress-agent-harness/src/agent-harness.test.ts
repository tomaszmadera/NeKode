import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { validateTaskProgressSnapshot } from '../../../src/main/services/task-progress/snapshot'
import type * as AgentHarness from './agent-harness.cjs'

// Schema 2 mapping and task record discovery of the bundled Agent Harness
// plugin (docs/features/task-progress-adapters/spec.md). The JSON-RPC process,
// the real task-status producer, error mapping and cancellation are tested
// through NeKode's plugin host in
// src/main/services/task-progress/bundled-plugins.test.ts.
const require = createRequire(import.meta.url)
const childProcess = require('node:child_process') as typeof import('node:child_process')
const fs = require('node:fs') as typeof import('node:fs')
const harness = require('./agent-harness.cjs') as typeof AgentHarness
let root: string
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'nekode-harness-progress-'))
})
afterEach(() => {
  vi.restoreAllMocks()
  rmSync(root, { recursive: true, force: true })
})
function write(relative: string, content = 'opaque record') {
  const file = join(root, relative)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, content)
  return file
}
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
describe('Agent Harness schema 2 mapping', () => {
  it('maps phases, current step, checkpoints, mtime and optional fields', () => {
    const file = write(task().path)
    const mapped = harness.mapSnapshot(source(), root)
    expect(mapped.tasks[0]).toMatchObject({
      id: 'demo-live',
      ref: 'demo-live',
      title: 'Fixture work',
      state: 'active',
      recordState: 'valid',
      activity: 'working',
      phases: [{ number: 2, name: 'Implementation', steps: [{ done: true }, { done: false }] }],
      currentStepId: 'Phase 2.2',
      currentLabel: 'Verify fixture',
      nextAction: 'Run the check',
      blockers: null,
      corrections: 0,
      reviews: 0,
      updatedAt: statSync(file).mtime.toISOString(),
      createdAt: null,
      completedAt: null,
      checkpoints: [{ stepId: 'Phase 2.1', completedAt: '2026-01-01T00:30:00Z' }],
      timing: null,
      path: task().path,
    })
    expect(validateTaskProgressSnapshot(mapped, 'fixture', root).tasks).toHaveLength(1)
  })
  it('maps createdAt, completedAt, reviews, corrections, and timing with null sums when no closed interval of that kind exists', () => {
    write(task().path)
    const mapped = harness.mapSnapshot(
      source([
        task({
          timing: {
            created: '2026-01-01T00:00:00Z',
            completed: '2026-01-01T01:00:00Z',
            checkpoints: [{ step: 'Phase 2.1', phase: 2, completed: '2026-01-01T00:30:00Z' }],
            entries: [
              {
                element: 'implement:1',
                kind: 'work',
                started: '2026-01-01T00:05:00Z',
                ended: '2026-01-01T00:25:00Z',
                duration_seconds: 1200,
              },
              {
                element: 'review:1',
                kind: 'work',
                started: '2026-01-01T00:25:00Z',
                ended: '2026-01-01T00:30:00Z',
                duration_seconds: 300,
              },
              {
                element: 'correction:1',
                kind: 'work',
                started: '2026-01-01T00:30:00Z',
                ended: '2026-01-01T00:35:00Z',
                duration_seconds: 300,
              },
              {
                element: 'review',
                kind: 'work',
                started: '2026-01-01T00:35:00Z',
                ended: '2026-01-01T00:40:00Z',
                duration_seconds: 300,
              },
              {
                element: 'correction',
                kind: 'work',
                started: '2026-01-01T00:40:00Z',
                ended: '2026-01-01T00:45:00Z',
                duration_seconds: 300,
              },
              {
                element: 'blocked',
                kind: 'wait',
                started: '2026-01-01T00:45:00Z',
                ended: null,
                duration_seconds: null,
              },
            ],
            total_work_seconds: 2400,
            total_wait_seconds: 0,
            total_elapsed_seconds: 3600,
          },
        }),
      ]),
      root,
    )
    expect(validateTaskProgressSnapshot(mapped, 'fixture', root).tasks[0]).toMatchObject({
      createdAt: '2026-01-01T00:00:00Z',
      completedAt: '2026-01-01T01:00:00Z',
      reviews: 2,
      corrections: 2,
      timing: {
        entries: [
          {
            element: 'implement:1',
            kind: 'work',
            startedAt: '2026-01-01T00:05:00Z',
            endedAt: '2026-01-01T00:25:00Z',
            durationSeconds: 1200,
          },
          {
            element: 'review:1',
            kind: 'work',
            startedAt: '2026-01-01T00:25:00Z',
            endedAt: '2026-01-01T00:30:00Z',
            durationSeconds: 300,
          },
          {
            element: 'correction:1',
            kind: 'work',
            startedAt: '2026-01-01T00:30:00Z',
            endedAt: '2026-01-01T00:35:00Z',
            durationSeconds: 300,
          },
          {
            element: 'review',
            kind: 'work',
            startedAt: '2026-01-01T00:35:00Z',
            endedAt: '2026-01-01T00:40:00Z',
            durationSeconds: 300,
          },
          {
            element: 'correction',
            kind: 'work',
            startedAt: '2026-01-01T00:40:00Z',
            endedAt: '2026-01-01T00:45:00Z',
            durationSeconds: 300,
          },
          {
            element: 'blocked',
            kind: 'wait',
            startedAt: '2026-01-01T00:45:00Z',
            endedAt: null,
            durationSeconds: null,
          },
        ],
        workSeconds: 2400,
        waitSeconds: null,
        elapsedSeconds: 3600,
      },
    })
  })
  it('maps workSeconds and waitSeconds to null when task-status reports 0 without closed intervals', () => {
    write(task().path)
    const mapped = harness.mapSnapshot(
      source([
        task({
          timing: {
            created: '2026-01-01T00:00:00Z',
            completed: null,
            checkpoints: [],
            entries: [],
            total_work_seconds: 0,
            total_wait_seconds: 0,
            total_elapsed_seconds: 180,
          },
        }),
      ]),
      root,
    )
    expect(validateTaskProgressSnapshot(mapped, 'fixture', root).tasks[0]).toMatchObject({
      createdAt: '2026-01-01T00:00:00Z',
      completedAt: null,
      timing: {
        entries: [],
        workSeconds: null,
        waitSeconds: null,
        elapsedSeconds: 180,
      },
    })
  })
  it('preserves invalid and unsupported records, including identity-only producer fields', () => {
    write(task().path)
    for (const record_state of ['invalid', 'unsupported']) {
      const mapped = harness.mapSnapshot(
        source([
          task({
            record_state,
            title: '',
            activity: undefined,
            phases: [],
            current_step: '',
            next_action: '',
            errors: ['Producer record error'],
            timing: { checkpoints: [] },
          }),
        ]),
        root,
      )
      expect(validateTaskProgressSnapshot(mapped, 'fixture', root).tasks[0]).toMatchObject({
        recordState: record_state,
        errors: ['Producer record error'],
        title: null,
        activity: null,
        phases: [],
        currentStepId: null,
        currentLabel: null,
        nextAction: null,
      })
    }
  })
  it('keeps full labels and bounds the protocol currentLabel', () => {
    write(task().path)
    const label = 'x'.repeat(80)
    const mapped = harness.mapSnapshot(
      source([
        task({
          phases: [
            { number: 0, name: 'Intake', steps: [{ id: 'Phase 2.2', label, checked: false }] },
          ],
        }),
      ]),
      root,
    )
    expect(mapped.tasks[0]).toMatchObject({
      currentLabel: 'x'.repeat(40),
      phases: [{ steps: [{ label }] }],
    })
  })
  it('maps compact shortLabel for standard workflow labels and omits it for unknown labels', () => {
    write(task().path)
    const phases = [
      {
        number: 0,
        name: 'Intake',
        steps: [
          {
            id: 'Phase 0.1',
            label: 'Inspect the repository and refine the provisional classification',
            checked: true,
          },
        ],
      },
      {
        number: 1,
        name: 'Specification and plan',
        steps: [
          { id: 'Phase 1.1', label: 'Write the specification', checked: true },
          { id: 'Phase 1.2', label: 'Write the plan', checked: true },
          { id: 'Phase 1.3', label: 'Obtain plan approval', checked: true },
        ],
      },
      {
        number: 2,
        name: 'Implementation',
        steps: [
          { id: 'Phase 2.1', label: 'Stage 1: Move local state (Local)', checked: false },
          { id: 'Phase 2.2', label: 'Stage 2: Migrate data (migration)', checked: false },
          { id: 'Phase 2.3', label: 'Custom unlisted step', checked: false },
        ],
      },
      {
        number: 3,
        name: 'Verification and closure',
        steps: [
          {
            id: 'Phase 3.1',
            label: 'Prepare closure, run final verification, and close the recorded task',
            checked: false,
          },
        ],
      },
    ]
    const mapped = harness.mapSnapshot(source([task({ phases, current_step: 'Phase 2.1' })]), root)
    const validated = validateTaskProgressSnapshot(mapped, 'fixture', root)
    const steps = validated.tasks[0].phases.flatMap((phase) => phase.steps)
    expect(steps.map((step) => step.shortLabel)).toEqual([
      'Intake',
      'Specification',
      'Plan',
      'Approval',
      'Stage 1 (Local)',
      'Stage 2 (Migration)',
      undefined,
      'Closure',
    ])
    expect(steps[5].shortLabel).toBe('Stage 2 (Migration)')
  })
  it.each([
    ['non-object source', null, 'protocol'],
    ['unsupported schema', { schema_version: 3, tasks: [] }, 'unsupported_source'],
    ['missing tasks', { schema_version: 2 }, 'protocol'],
    ['duplicate ids', source([task(), task()]), 'protocol'],
    ['non-object task', source([null]), 'protocol'],
    ['wrong status', source([task({ status: 'waiting' })]), 'protocol'],
    ['wrong record state', source([task({ record_state: 'broken' })]), 'protocol'],
    ['wrong activity', source([task({ activity: 'busy' })]), 'protocol'],
    ['wrong errors', source([task({ errors: [1] })]), 'protocol'],
    ['wrong title', source([task({ title: 1 })]), 'protocol'],
    ['wrong next action', source([task({ next_action: false })]), 'protocol'],
    ['missing phases', source([task({ phases: null })]), 'protocol'],
    [
      'wrong phase number',
      source([task({ phases: [{ number: '2', name: 'A', steps: [] }] })]),
      'protocol',
    ],
    [
      'wrong checked flag',
      source([
        task({
          phases: [{ number: 2, name: 'A', steps: [{ id: 'a', label: 'A', checked: 'false' }] }],
        }),
      ]),
      'protocol',
    ],
    [
      'duplicate step ids',
      source([task({ phases: [task().phases[0], task().phases[0]] })]),
      'protocol',
    ],
    ['unknown current step', source([task({ current_step: 'absent' })]), 'protocol'],
    [
      'bad checkpoint',
      source([task({ timing: { checkpoints: [{ step: 'Phase 2.1', completed: 'bad' }] } })]),
      'protocol',
    ],
    [
      'bad timing kind',
      source([
        task({
          timing: {
            checkpoints: [],
            entries: [
              {
                element: 'implement',
                kind: 'pause',
                started: '2026-01-01T00:05:00Z',
                ended: null,
                duration_seconds: null,
              },
            ],
          },
        }),
      ]),
      'protocol',
    ],
    [
      'timing ended without started',
      source([
        task({
          timing: {
            checkpoints: [],
            entries: [
              {
                element: 'implement',
                kind: 'work',
                started: null,
                ended: '2026-01-01T00:05:00Z',
                duration_seconds: null,
              },
            ],
          },
        }),
      ]),
      'protocol',
    ],
    [
      'timing duration without ended',
      source([
        task({
          timing: {
            checkpoints: [],
            entries: [
              {
                element: 'implement',
                kind: 'work',
                started: '2026-01-01T00:05:00Z',
                ended: null,
                duration_seconds: 10,
              },
            ],
          },
        }),
      ]),
      'protocol',
    ],
    [
      'negative total_work_seconds',
      source([
        task({
          timing: {
            created: '2026-01-01T00:00:00Z',
            checkpoints: [],
            entries: [],
            total_work_seconds: -1,
          },
        }),
      ]),
      'protocol',
    ],
    ['outside path', source([task({ path: '../outside/task.md' })]), 'protocol'],
    ['absolute path', source([task({ path: 'C:/outside/task.md' })]), 'protocol'],
  ])('rejects %s with a typed error', (_name, payload, code) => {
    write(task().path)
    expect(() => harness.mapSnapshot(payload, root)).toThrow(expect.objectContaining({ code }))
  })
  it('reports disappearing files and rejects linked records outside the root', () => {
    expect(() => harness.mapSnapshot(source(), root)).toThrow(
      expect.objectContaining({ code: 'transient' }),
    )
    const outside = mkdtempSync(join(tmpdir(), 'nekode-harness-outside-'))
    try {
      writeFileSync(join(outside, 'task.md'), 'outside')
      mkdirSync(join(root, '.agents/tasks'), { recursive: true })
      symlinkSync(outside, join(root, '.agents/tasks/demo-live'), 'junction')
      expect(() => harness.mapSnapshot(source(), root)).toThrow(
        expect.objectContaining({ code: 'protocol' }),
      )
    } finally {
      rmSync(outside, { recursive: true, force: true })
    }
  })
})

function params(environment = 'local') {
  return { config: {}, project: { root, environment } }
}
function producer(payload: unknown) {
  write('.agents/scripts/task-status', `print(${JSON.stringify(JSON.stringify(payload))})\n`)
}

describe('Agent Harness task record discovery', () => {
  it('returns an empty snapshot without executing Python when no task records exist', async () => {
    write('.agents/scripts/task-status', 'raise SystemExit(99)\n')
    const spy = vi.spyOn(childProcess, 'spawn')
    const snapshot = validateTaskProgressSnapshot(
      await harness.handle('snapshot', params()),
      'fixture',
      root,
    )
    expect(snapshot.tasks).toEqual([])
    expect(snapshot.watch).toEqual([{ path: '.agents/tasks', recursive: true }])
    expect(await harness.handle('test', params())).toEqual({
      summary: '0 task records, 0 completed',
    })
    expect(spy).not.toHaveBeenCalled()
  })
  it('excludes symlink and junction task directories during discovery without invoking Python', async () => {
    write('.agents/scripts/task-status', 'raise SystemExit(99)\n')
    const outside = mkdtempSync(join(tmpdir(), 'nekode-harness-link-'))
    try {
      writeFileSync(join(outside, 'task.md'), 'outside')
      mkdirSync(join(root, '.agents/tasks/archive'), { recursive: true })
      symlinkSync(outside, join(root, '.agents/tasks/linked-live'), 'junction')
      symlinkSync(outside, join(root, '.agents/tasks/archive/linked-archived'), 'junction')
      const spy = vi.spyOn(childProcess, 'spawn')
      const snapshot = validateTaskProgressSnapshot(
        await harness.handle('snapshot', params()),
        'fixture',
        root,
      )
      expect(snapshot.tasks).toEqual([])
      expect(spy).not.toHaveBeenCalled()
    } finally {
      rmSync(outside, { recursive: true, force: true })
    }
  })
  it('excludes a symbolic link named task.md during discovery', async () => {
    write('.agents/scripts/task-status', 'raise SystemExit(99)\n')
    const file = write('.agents/tasks/demo-sym/task.md')
    const original = fs.lstatSync
    vi.spyOn(fs, 'lstatSync').mockImplementation(((target: Parameters<typeof fs.lstatSync>[0]) => {
      if (target === file) return { isSymbolicLink: () => true }
      return original(target)
    }) as typeof fs.lstatSync)
    const spy = vi.spyOn(childProcess, 'spawn')
    const snapshot = validateTaskProgressSnapshot(
      await harness.handle('snapshot', params()),
      'fixture',
      root,
    )
    expect(snapshot.tasks).toEqual([])
    expect(spy).not.toHaveBeenCalled()
  })
  it('returns a typed runtime error when discovered task paths exceed the OS command-line limit', async () => {
    write('.agents/scripts/task-status', 'raise SystemExit(99)\n')
    for (let i = 0; i < 600; i++) {
      write(
        `.agents/tasks/archive/task-record-long-identifier-${String(i).padStart(4, '0')}/task.md`,
      )
    }
    const spy = vi.spyOn(childProcess, 'spawn')
    await expect(harness.handle('snapshot', params())).rejects.toMatchObject({
      code: 'runtime',
      message: expect.stringContaining('command-line'),
    })
    expect(spy).not.toHaveBeenCalled()
  })
  it('returns an actionable missing Python error without trying a replacement', async () => {
    write(task().path)
    producer(source([]))
    const spy = vi.spyOn(childProcess, 'spawn').mockImplementation((() => {
      const child = Object.assign(new EventEmitter(), {
        pid: undefined,
        exitCode: null,
        stdout: new EventEmitter(),
        stderr: new EventEmitter(),
      })
      process.nextTick(() =>
        child.emit('error', Object.assign(new Error('spawn python ENOENT'), { code: 'ENOENT' })),
      )
      return child
    }) as unknown as typeof childProcess.spawn)
    await expect(harness.handle('snapshot', params())).rejects.toMatchObject({
      code: 'runtime',
      message: expect.stringContaining('Install Python'),
    })
    expect(spy).toHaveBeenCalledTimes(1)
    expect(spy).toHaveBeenCalledWith(
      'python',
      ['.agents/scripts/task-status', '--json', '.agents/tasks/demo-live/task.md'],
      expect.objectContaining({
        cwd: root,
        shell: false,
        windowsHide: true,
        env: expect.objectContaining({ PYTHONIOENCODING: 'utf-8' }),
      }),
    )
  })
  it('cancellation on Windows ends the task-status tree with taskkill /T /F', async () => {
    write(task().path)
    producer(source([]))
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
    try {
      const child = Object.assign(new EventEmitter(), {
        pid: 4242,
        exitCode: null,
        stdout: new EventEmitter(),
        stderr: new EventEmitter(),
        kill: vi.fn(),
      })
      const killer = Object.assign(new EventEmitter(), { unref: vi.fn() })
      const spawn = vi
        .spyOn(childProcess, 'spawn')
        .mockImplementation(((command: string) =>
          command === 'taskkill' ? killer : child) as unknown as typeof childProcess.spawn)
      const kill = vi.spyOn(process, 'kill')
      const controller = new AbortController()
      const pending = harness
        .handle('snapshot', params(), controller.signal)
        .catch((caught: unknown) => caught)
      expect(spawn).toHaveBeenCalledWith(
        'python',
        expect.any(Array),
        expect.objectContaining({ detached: false }),
      )
      controller.abort()
      expect(spawn).toHaveBeenLastCalledWith('taskkill', ['/PID', '4242', '/T', '/F'], {
        windowsHide: true,
        stdio: 'ignore',
      })
      expect(killer.unref).toHaveBeenCalled()
      expect(kill).not.toHaveBeenCalled()
      expect(child.kill).not.toHaveBeenCalled()
      child.emit('close', null)
      expect(await pending).toBeInstanceOf(harness.Cancelled)
    } finally {
      if (platform) Object.defineProperty(process, 'platform', platform)
    }
  })
  it('rejects nonlocal projects before executing Python', async () => {
    const spy = vi.spyOn(childProcess, 'spawn')
    await expect(harness.handle('snapshot', params('wsl'))).rejects.toMatchObject({
      code: 'config',
    })
    expect(spy).not.toHaveBeenCalled()
  })
})
