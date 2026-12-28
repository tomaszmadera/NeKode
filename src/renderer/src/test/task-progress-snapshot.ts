import type { TaskProgressSnapshot } from '@shared/ipc-contract'

/** A Task progress snapshot with one valid blocked record. */
export function blockedTaskSnapshot(id: string, blockers: string): TaskProgressSnapshot {
  return {
    projectId: 'p1',
    adapterId: 'example',
    status: 'ok',
    receivedAt: null,
    tasks: [
      {
        id,
        ref: null,
        title: null,
        state: 'blocked',
        location: 'live',
        recordState: 'valid',
        errors: [],
        activity: null,
        phases: [],
        currentStepId: null,
        currentLabel: null,
        corrections: 0,
        reviews: 0,
        nextAction: null,
        blockers,
        createdAt: null,
        updatedAt: null,
        completedAt: null,
        checkpoints: [],
        path: null,
      },
    ],
  }
}
