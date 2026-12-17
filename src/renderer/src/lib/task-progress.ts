import type {
  ChatInfo,
  SessionTaskProgress,
  TaskProgressItem,
  TaskProgressSnapshot,
  TaskProgressStep,
} from '@shared/ipc-contract'

/**
 * Display name for a compact step chip: an adapter-provided shortLabel wins;
 * otherwise derive a bounded phrase from label while keeping the full label
 * available to tooltips, accessibility names, and the current-step block.
 */
export function stepDisplayLabel(step: Pick<TaskProgressStep, 'label' | 'shortLabel'>): string {
  const explicit = step.shortLabel?.trim()
  if (explicit) return explicit
  const text = step.label.trim()
  if (text.length === 0) return step.label
  const withoutVerbArticle = /^[A-Za-z]+\s+(?:the|a|an)\s+(.+)$/.exec(text)
  const base = withoutVerbArticle ? withoutVerbArticle[1] : text
  const clause = base.split(/[,;:]/)[0].trim().replace(/\.+$/, '')
  const short = clause.split(/\s+/).slice(0, 3).join(' ')
  const bounded = short.length > 24 ? `${short.slice(0, 23).trimEnd()}…` : short
  return bounded.charAt(0).toUpperCase() + bounded.slice(1)
}

export interface SessionTaskProgressWithDetails extends SessionTaskProgress {
  details: Pick<
    TaskProgressItem,
    | 'id'
    | 'state'
    | 'location'
    | 'activity'
    | 'phases'
    | 'currentStepId'
    | 'nextAction'
    | 'blockers'
    | 'createdAt'
    | 'updatedAt'
    | 'completedAt'
    | 'checkpoints'
    | 'timing'
    | 'reviews'
    | 'corrections'
  >
}

function matchTask(tasks: TaskProgressItem[], candidate: string): TaskProgressItem | undefined {
  const token = candidate.toLowerCase()
  return tasks
    .filter((task) => {
      const id = task.id.toLowerCase()
      return task.ref?.toLowerCase() === token || id === token || id.startsWith(`${token}-`)
    })
    .sort((a, b) => {
      const stateOrder = Number(a.state === 'completed') - Number(b.state === 'completed')
      return (
        stateOrder ||
        (b.updatedAt === null ? 0 : Date.parse(b.updatedAt)) -
          (a.updatedAt === null ? 0 : Date.parse(a.updatedAt))
      )
    })[0]
}

/** Project-scoped matching and display only; the renderer never reads work records. */
export function sessionTaskProgress(
  chat: ChatInfo,
  snapshot: TaskProgressSnapshot | null | undefined,
): SessionTaskProgressWithDetails | undefined {
  if (snapshot == null || snapshot.projectId !== chat.projectId) return undefined
  const name = chat.name.replace(/^\[[^\]]+\](?:\s+|$)/, '')
  const token = name.match(/(?:^|[^a-zA-Z0-9])([A-Za-z]+-\d+)(?=[^a-zA-Z0-9]|$)/)?.[1]
  const task =
    (chat.taskRef?.trim() ? matchTask(snapshot.tasks, chat.taskRef.trim()) : undefined) ??
    (token ? matchTask(snapshot.tasks, token) : undefined)
  if (task === undefined || task.recordState !== 'valid') return undefined

  const steps = task.phases.flatMap((phase) => phase.steps)
  if (steps.length === 0) return undefined
  const current =
    task.currentStepId === null
      ? steps.findIndex((step) => !step.done)
      : steps.findIndex((step) => step.id === task.currentStepId)
  const index = task.state === 'completed' || current < 0 ? steps.length - 1 : current
  const step = index + 1
  const stepName = task.currentLabel ?? steps[index].label
  const fix = task.corrections || undefined
  const description = `Step progress: step ${step} of ${steps.length}, ${stepName}${fix ? `, fix ${fix}` : ''}`
  const stale = snapshot.status === 'stale'
  const staleReason = stale ? (snapshot.error?.message ?? 'Snapshot unavailable') : undefined
  return {
    taskId: task.ref ?? task.id,
    taskTitle: task.title ?? undefined,
    step,
    totalSteps: steps.length,
    stepName,
    stepNames: steps.map((step) => step.label),
    fix,
    review: task.reviews || undefined,
    label: `${step}/${steps.length}${fix ? ` · fix:${fix}` : ''}`,
    ariaLabel: stale ? `Out of date: ${staleReason}. ${description}` : description,
    stale,
    staleReason,
    details: {
      id: task.id,
      state: task.state,
      location: task.location,
      activity: task.activity,
      phases: task.phases,
      currentStepId: task.state === 'completed' ? null : (steps[current]?.id ?? null),
      nextAction: task.nextAction,
      blockers: task.blockers,
      createdAt: task.createdAt,
      updatedAt: task.updatedAt,
      completedAt: task.completedAt,
      checkpoints: task.checkpoints,
      timing: task.timing ?? null,
      reviews: task.reviews,
      corrections: task.corrections,
    },
  }
}
