import type { ChatInfo, TaskProgressItem, TaskProgressSnapshot } from '@shared/ipc-contract'
import { describe, expect, it } from 'vitest'
import { blockedRecordText, sessionTaskProgress, stepDisplayLabel } from './task-progress'

function task(overrides: Partial<TaskProgressItem> = {}): TaskProgressItem {
  return {
    id: 'nekode-74-work',
    ref: 'NEKODE-74',
    title: 'Work',
    state: 'active',
    location: 'live',
    recordState: 'valid',
    errors: [],
    activity: null,
    phases: [
      {
        name: 'Work',
        steps: [
          { id: 'one', label: 'Plan', done: true },
          { id: 'two', label: 'Implement', done: false },
          { id: 'three', label: 'Verify', done: false },
        ],
      },
    ],
    currentStepId: null,
    currentLabel: null,
    corrections: 0,
    reviews: 0,
    nextAction: null,
    blockers: null,
    createdAt: null,
    updatedAt: null,
    completedAt: null,
    checkpoints: [],
    path: null,
    ...overrides,
  }
}

function progress(
  tasks: TaskProgressItem[],
  chat: Partial<ChatInfo> = {},
  snapshot: Partial<TaskProgressSnapshot> = {},
) {
  return sessionTaskProgress(
    { id: 'c1', projectId: 'p1', name: '[PS7] NEKODE-74', ...chat },
    {
      projectId: 'p1',
      adapterId: 'example',
      status: 'ok',
      receivedAt: null,
      tasks,
      ...snapshot,
    },
  )
}

describe('normalized session task progress', () => {
  it('prefers taskRef, falls back to the first name token, and ignores shell prefixes', () => {
    const tasks = [task(), task({ id: 'other', ref: 'OTHER-2', title: 'Explicit' })]
    expect(progress(tasks, { taskRef: 'other-2' })?.taskTitle).toBe('Explicit')
    expect(progress(tasks, { taskRef: 'missing-1' })?.taskId).toBe('NEKODE-74')
    expect(progress(tasks, { name: '[OTHER-2] NEKODE-74 OTHER-2' })?.taskId).toBe('NEKODE-74')
    expect(progress(tasks, { name: '[NEKODE-74] Codex' })).toBeUndefined()
  })

  it('matches refs case-insensitively and ids only at a hyphen boundary', () => {
    expect(progress([task({ ref: 'nekode-74', id: 'custom' })])?.taskId).toBe('nekode-74')
    expect(progress([task({ ref: null, id: 'nekode-74' })])).toBeDefined()
    expect(progress([task({ ref: null, id: 'nekode-74-work' })])).toBeDefined()
    expect(progress([task({ ref: null, id: 'nekode-740-work' })])).toBeUndefined()
    expect(progress([task({ ref: null, id: 'nekode-74_work' })])).toBeUndefined()
    expect(progress([task()], { name: 'n74' })).toBeUndefined()
    expect(progress([task({ id: 'custom', ref: null })], { name: 'custom' })).toBeUndefined()
  })

  it('ranks active and blocked before completed, then by updated timestamp', () => {
    expect(
      progress([
        task({ id: 'done', state: 'completed', updatedAt: '2026-10-23T12:00:00Z', title: 'Done' }),
        task({ id: 'old', updatedAt: '2026-10-20T12:00:00Z', title: 'Old' }),
        task({ id: 'new', state: 'blocked', updatedAt: '2026-10-22T12:00:00Z', title: 'New' }),
      ])?.taskTitle,
    ).toBe('New')
    expect(
      progress([
        task({ id: 'second', updatedAt: '2026-10-23T12:00:00Z', title: 'Earlier' }),
        task({ id: 'millisecond', updatedAt: '2026-10-23T12:00:00.100Z', title: 'Later' }),
      ])?.taskTitle,
    ).toBe('Later')
  })

  it('uses explicit current step and label, counts corrections, and keeps archived active tasks active', () => {
    const timing = {
      entries: [
        {
          element: 'implement:1',
          kind: 'work' as const,
          startedAt: '2026-10-23T09:00:00Z',
          endedAt: null,
          durationSeconds: null,
        },
      ],
      workSeconds: null,
      waitSeconds: null,
      elapsedSeconds: 600,
    }
    expect(
      progress([
        task({
          location: 'archived',
          activity: 'working',
          currentStepId: 'one',
          currentLabel: 'Fixes',
          corrections: 3,
          reviews: 2,
          createdAt: '2026-10-23T08:50:00Z',
          updatedAt: '2026-10-23T09:00:00Z',
          completedAt: null,
          checkpoints: [{ stepId: 'one', completedAt: '2026-10-23T08:55:00Z' }],
          timing,
        }),
      ]),
    ).toMatchObject({
      step: 1,
      totalSteps: 3,
      stepName: 'Fixes',
      label: '1/3 · fix:3',
      fix: 3,
      review: 2,
      ariaLabel: 'Step progress: step 1 of 3, Fixes, fix 3',
      stepNames: ['Plan', 'Implement', 'Verify'],
      details: {
        location: 'archived',
        activity: 'working',
        createdAt: '2026-10-23T08:50:00Z',
        updatedAt: '2026-10-23T09:00:00Z',
        completedAt: null,
        checkpoints: [{ stepId: 'one', completedAt: '2026-10-23T08:55:00Z' }],
        timing,
        reviews: 2,
        corrections: 3,
      },
    })
    expect(progress([task()])).toMatchObject({ step: 2, details: { currentStepId: 'two' } })
    expect(progress([task({ state: 'completed', currentStepId: 'one' })])?.step).toBe(3)
  })

  it('omits the panel current step when all steps are done and no explicit current step exists', () => {
    expect(
      progress([
        task({ phases: [{ name: 'Work', steps: [{ id: 'one', label: 'Plan', done: true }] }] }),
      ]),
    ).toMatchObject({ step: 1, totalSteps: 1, details: { currentStepId: null } })
  })

  it('hides invalid records and data from other projects or absent bindings', () => {
    expect(progress([task({ recordState: 'invalid' })])).toBeUndefined()
    expect(progress([task({ recordState: 'unsupported' })])).toBeUndefined()
    expect(progress([task({ phases: [{ name: 'Empty', steps: [] }] })])).toBeUndefined()
    expect(progress([task()], {}, { projectId: 'p2' })).toBeUndefined()
    expect(
      sessionTaskProgress({ id: 'c', projectId: 'p', name: 'NEKODE-74' }, null),
    ).toBeUndefined()
  })

  it('prefixes stale accessibility text with the current error', () => {
    expect(
      progress(
        [task()],
        {},
        { status: 'stale', error: { code: 'runtime', message: 'Source unavailable' } },
      ),
    ).toMatchObject({
      stale: true,
      staleReason: 'Source unavailable',
      ariaLabel: 'Out of date: Source unavailable. Step progress: step 2 of 3, Implement',
    })
  })
})

describe('stepDisplayLabel', () => {
  it('prefers an adapter shortLabel and falls back to a compact phrase from label', () => {
    expect(
      stepDisplayLabel({
        label: 'Inspect the repository and refine the provisional classification',
        shortLabel: 'Intake',
      }),
    ).toBe('Intake')
    expect(stepDisplayLabel({ label: 'Inspect the record' })).toBe('Record')
    expect(stepDisplayLabel({ label: 'Ship measurement UI' })).toBe('Ship measurement UI')
    expect(
      stepDisplayLabel({
        label: 'Prepare closure, run final verification, and close the recorded task',
      }),
    ).toBe('Prepare closure')
    expect(stepDisplayLabel({ label: '   ' })).toBe('   ')
  })
})

describe('blockedRecordText (task-launch.blocked)', () => {
  const blockedTask = task({ id: 'nekode-74', state: 'blocked', blockers: 'Await approval' })
  function text(status: string | undefined, tasks: TaskProgressItem[] | null) {
    return blockedRecordText(
      { id: 'NEKODE-74', status },
      tasks === null
        ? undefined
        : {
            projectId: 'p1',
            adapterId: 'example',
            status: 'ok',
            receivedAt: null,
            tasks,
          },
    )
  }

  it.each([
    ['source and snapshot agree', 'blocked', [blockedTask], 'Blocked: Await approval'],
    ['only the snapshot knows the state', undefined, [blockedTask], 'Blocked: Await approval'],
    ['no snapshot', 'blocked', null, 'Blocked'],
    ['no reason in the snapshot', 'blocked', [{ ...blockedTask, blockers: null }], 'Blocked'],
    [
      'the snapshot record is invalid',
      'blocked',
      [{ ...blockedTask, recordState: 'invalid' }],
      'Blocked',
    ],
    [
      'the snapshot is older and not blocked',
      'blocked',
      [{ ...blockedTask, state: 'active' }],
      'Blocked',
    ],
    ['another record is blocked', undefined, [{ ...blockedTask, id: 'nekode-740' }], null],
    ['the source reports it active again', 'active', [blockedTask], null],
    ['neither reports a state', undefined, null, null],
  ] as Array<[string, string | undefined, TaskProgressItem[] | null, string | null]>)(
    '%s',
    (_name, status, tasks, expected) => {
      expect(text(status, tasks)).toBe(expected)
    },
  )
})
