import type {
  TaskProgressActivity,
  TaskProgressItem,
  TaskProgressTaskState,
} from '@shared/ipc-contract'
import type React from 'react'
import { cn } from '../../lib/cn'
import { Icon } from '../../lib/icons'

const taskStateAppearance: Record<TaskProgressTaskState, { label: string; tone: string }> = {
  active: { label: 'Active', tone: 'text-info' },
  blocked: { label: 'Blocked', tone: 'text-warning' },
  completed: { label: 'Completed', tone: 'text-success' },
}

const recordActivityLabels: Record<TaskProgressActivity, string> = {
  working: 'Working (from record)',
  waiting: 'Waiting (from record)',
  idle: 'Idle (from record)',
}

function formatUtcTimestamp(iso: string): string {
  return iso
    .replace('T', ' ')
    .replace(/\.\d+Z$/, ' UTC')
    .replace(/Z$/, ' UTC')
}

function formatDuration(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds))
  if (total === 0) return '0s'
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const secs = total % 60
  const parts: string[] = []
  if (hours > 0) parts.push(`${hours}h`)
  if (minutes > 0) parts.push(`${minutes}m`)
  if (secs > 0) parts.push(`${secs}s`)
  return parts.join(' ')
}

function uniqueKey(counts: Map<string, number>, base: string): string {
  const seen = counts.get(base) ?? 0
  counts.set(base, seen + 1)
  return seen === 0 ? base : `${base}#${seen}`
}

export function TaskProgressArchivedBadge(): React.JSX.Element {
  return (
    <span className="shrink-0 rounded-sm bg-highlight px-2 py-0.5 text-xs text-ink-secondary">
      Archived
    </span>
  )
}

export function TaskProgressStatus({ state }: { state: TaskProgressTaskState }): React.JSX.Element {
  const { label, tone } = taskStateAppearance[state]
  return (
    <span className={cn('shrink-0 rounded-sm bg-highlight px-2 py-0.5 text-xs', tone)}>
      {label}
    </span>
  )
}

export function TaskProgressTitle({
  identifier,
  title,
  inline = false,
}: {
  identifier: string
  title?: string | null
  inline?: boolean
}): React.JSX.Element {
  return (
    <>
      <span className="font-mono text-xs font-medium text-accent">{identifier}</span>
      {title ? (
        inline ? (
          <>
            {' '}
            <span aria-hidden="true" className="text-ink-secondary">
              ·
            </span>{' '}
            <span className="font-semibold">{title}</span>
          </>
        ) : (
          <>
            {' '}
            <span className="block font-semibold">{title}</span>
          </>
        )
      ) : null}
    </>
  )
}

type TaskProgressDetailsProps = Pick<
  TaskProgressItem,
  | 'phases'
  | 'currentStepId'
  | 'nextAction'
  | 'blockers'
  | 'activity'
  | 'createdAt'
  | 'updatedAt'
  | 'completedAt'
  | 'checkpoints'
  | 'timing'
> & {
  phaseHeading: 'h3' | 'h4'
  showCurrentPhase?: boolean
  stepLayout?: 'list' | 'timeline'
  stepSummary?: React.ReactNode
}

export function TaskProgressDetails({
  phases,
  currentStepId,
  nextAction,
  blockers,
  activity,
  createdAt,
  updatedAt,
  completedAt,
  checkpoints,
  timing,
  phaseHeading: PhaseHeading,
  showCurrentPhase = false,
  stepLayout = 'list',
  stepSummary,
}: TaskProgressDetailsProps): React.JSX.Element {
  const allSteps = phases.flatMap((phase) => phase.steps)
  const totalSteps = allSteps.length
  const visiblePhases = totalSteps > 0 ? phases : []
  const phaseKeyCounts = new Map<string, number>()
  const timelineColumns = visiblePhases.reduce(
    (sum, phase) => sum + Math.max(1, phase.steps.length),
    0,
  )
  const completedSteps = allSteps.filter((step) => step.done).length
  const stepIds = new Set(allSteps.map((step) => step.id))
  const checkpointByStep = new Map<string, string>()
  const unmappedKeyCounts = new Map<string, number>()
  const unmappedCheckpoints: { key: string; stepId: string; completedAt: string }[] = []
  for (const checkpoint of checkpoints) {
    if (stepIds.has(checkpoint.stepId)) {
      checkpointByStep.set(checkpoint.stepId, checkpoint.completedAt)
    } else {
      unmappedCheckpoints.push({
        key: uniqueKey(unmappedKeyCounts, `${checkpoint.stepId}|${checkpoint.completedAt}`),
        stepId: checkpoint.stepId,
        completedAt: checkpoint.completedAt,
      })
    }
  }
  const normalizedTiming = timing ?? null
  const timingKeyCounts = new Map<string, number>()
  const timingEntries = (normalizedTiming?.entries ?? []).map((entry) => ({
    key: uniqueKey(
      timingKeyCounts,
      `${entry.element}|${entry.kind}|${entry.startedAt ?? ''}|${entry.endedAt ?? ''}`,
    ),
    entry,
  }))
  const hasTimingData =
    normalizedTiming !== null &&
    (normalizedTiming.entries.length > 0 ||
      normalizedTiming.workSeconds !== null ||
      normalizedTiming.waitSeconds !== null ||
      normalizedTiming.elapsedSeconds !== null)
  const showMissingCheckpoint = checkpoints.length > 0 || hasTimingData
  const hasMetadata =
    activity !== null || createdAt !== null || updatedAt !== null || completedAt !== null
  const isTimeline = stepLayout === 'timeline' && totalSteps > 0
  const currentStepIndex = isTimeline ? allSteps.findIndex((step) => step.id === currentStepId) : -1
  const previousStep = allSteps[currentStepIndex - 1]
  const gradientStartId = previousStep?.done ? previousStep.id : undefined

  const summary = (
    <div className="space-y-1.5 border-b border-divider px-4 py-2.5 text-xs">
      {stepSummary}
      {totalSteps > 0 ? (
        <p className="font-medium text-ink-secondary">
          Checklist progress: {completedSteps}/{totalSteps}
        </p>
      ) : null}
      {hasMetadata ? (
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1">
          {activity !== null ? (
            <>
              <dt className="font-semibold text-ink-secondary">Record activity</dt>
              <dd className="min-w-0 [overflow-wrap:anywhere]">{recordActivityLabels[activity]}</dd>
            </>
          ) : null}
          {createdAt !== null ? (
            <>
              <dt className="font-semibold text-ink-secondary">Created</dt>
              <dd className="min-w-0 font-mono text-ink-secondary">
                <time dateTime={createdAt} title={createdAt}>
                  {formatUtcTimestamp(createdAt)}
                </time>
              </dd>
            </>
          ) : null}
          {updatedAt !== null ? (
            <>
              <dt className="font-semibold text-ink-secondary">Updated</dt>
              <dd className="min-w-0 font-mono text-ink-secondary">
                <time dateTime={updatedAt} title={updatedAt}>
                  {formatUtcTimestamp(updatedAt)}
                </time>
              </dd>
            </>
          ) : null}
          {completedAt !== null ? (
            <>
              <dt className="font-semibold text-ink-secondary">Completed</dt>
              <dd className="min-w-0 font-mono text-ink-secondary">
                <time dateTime={completedAt} title={completedAt}>
                  {formatUtcTimestamp(completedAt)}
                </time>
              </dd>
            </>
          ) : null}
        </dl>
      ) : null}
    </div>
  )

  return (
    <>
      {!isTimeline && (totalSteps > 0 || hasMetadata) ? summary : null}
      <section
        className={isTimeline ? 'task-progress-timeline' : 'space-y-3 px-4 py-3'}
        aria-label={isTimeline ? 'Step timeline' : undefined}
        tabIndex={isTimeline ? 0 : undefined}
        style={
          isTimeline
            ? ({ '--task-progress-steps': timelineColumns } as React.CSSProperties)
            : undefined
        }
      >
        {visiblePhases.length === 0 ? (
          <p className="text-sm text-ink-secondary">No steps recorded</p>
        ) : null}
        {visiblePhases.map((phase) => {
          const currentPhase =
            showCurrentPhase && phase.steps.some((step) => step.id === currentStepId)
          const phaseColumns = Math.max(1, phase.steps.length)
          const phaseKey = uniqueKey(phaseKeyCounts, phase.steps[0]?.id ?? phase.name)
          return (
            <div
              key={phaseKey}
              className={isTimeline ? 'task-progress-timeline-phase' : undefined}
              style={isTimeline ? { gridColumn: `span ${phaseColumns}` } : undefined}
            >
              <PhaseHeading
                className={cn(
                  'mb-1 text-xs font-semibold text-ink-secondary [overflow-wrap:anywhere]',
                  isTimeline && 'task-progress-timeline-phase-heading',
                )}
              >
                {phase.name}
                {currentPhase ? (
                  <>
                    {' '}
                    <span className="pl-1 text-info">Current phase</span>
                  </>
                ) : null}
              </PhaseHeading>
              {phase.steps.length === 0 ? (
                isTimeline ? (
                  <div className="task-progress-timeline-steps">
                    <div
                      className="task-progress-timeline-step task-progress-timeline-placeholder"
                      data-placeholder="true"
                    >
                      <span className="task-progress-timeline-track" aria-hidden="true">
                        <span className="task-progress-timeline-point task-progress-timeline-point-placeholder">
                          …
                        </span>
                      </span>
                      <span className="task-progress-timeline-label text-ink-secondary">
                        No steps yet
                      </span>
                    </div>
                  </div>
                ) : (
                  <p className="px-2 py-1 text-xs text-ink-secondary">No steps yet</p>
                )
              ) : (
                <ol
                  className={isTimeline ? 'task-progress-timeline-steps' : 'space-y-0.5'}
                  aria-label={isTimeline ? phase.name : undefined}
                >
                  {phase.steps.map((step) => {
                    const isCurrent = currentStepId === step.id
                    const checkpointAt = checkpointByStep.get(step.id)
                    const gradientSegment =
                      gradientStartId === step.id
                        ? 'start'
                        : gradientStartId && isCurrent
                          ? 'end'
                          : undefined
                    return (
                      <li
                        key={step.id}
                        aria-current={isCurrent ? 'step' : undefined}
                        data-done={isTimeline ? step.done : undefined}
                        data-current-connection={gradientSegment}
                        className={
                          isTimeline
                            ? 'task-progress-timeline-step'
                            : cn(
                                'flex items-start justify-between gap-3 rounded-sm px-2 py-1',
                                isCurrent && 'bg-highlight',
                              )
                        }
                      >
                        {isTimeline ? (
                          <span className="task-progress-timeline-track" aria-hidden="true">
                            <span className="task-progress-timeline-point">
                              {step.done ? (
                                <Icon.checkSmall size={14} />
                              ) : isCurrent ? (
                                <span className="task-progress-timeline-current" />
                              ) : (
                                <span className="task-progress-timeline-number" />
                              )}
                            </span>
                          </span>
                        ) : null}
                        <span
                          className={cn(
                            'min-w-0 [overflow-wrap:anywhere]',
                            isTimeline && 'task-progress-timeline-label',
                          )}
                          title={isTimeline ? step.label : undefined}
                        >
                          {step.label}
                        </span>
                        <span
                          className={cn(
                            'flex shrink-0 flex-col gap-0.5 text-xs',
                            isTimeline ? 'items-center' : 'items-end',
                          )}
                        >
                          <span className="flex items-baseline gap-2">
                            {isCurrent ? (
                              <span className="font-medium text-info">Current</span>
                            ) : null}
                            <span className={step.done ? 'text-success' : 'text-ink-secondary'}>
                              {step.done ? 'Done' : 'Pending'}
                            </span>
                          </span>
                          {checkpointAt !== undefined ? (
                            <time
                              dateTime={checkpointAt}
                              title={checkpointAt}
                              className="font-mono text-[11px] text-ink-secondary"
                            >
                              {formatUtcTimestamp(checkpointAt)}
                            </time>
                          ) : step.done && showMissingCheckpoint ? (
                            <span className="text-[11px] text-ink-secondary">No checkpoint</span>
                          ) : null}
                        </span>
                      </li>
                    )
                  })}
                </ol>
              )}
            </div>
          )
        })}
      </section>
      {isTimeline ? summary : null}
      {nextAction || blockers ? (
        <dl className="space-y-2 border-t border-divider px-4 py-3 text-xs">
          {nextAction ? (
            <div>
              <dt className="font-semibold text-ink-secondary">Next action</dt>
              <dd className="whitespace-pre-wrap [overflow-wrap:anywhere]">{nextAction}</dd>
            </div>
          ) : null}
          {blockers ? (
            <div>
              <dt className="font-semibold text-warning">Blockers</dt>
              <dd className="whitespace-pre-wrap [overflow-wrap:anywhere]">{blockers}</dd>
            </div>
          ) : null}
        </dl>
      ) : null}
      <div className="space-y-2 border-t border-divider px-4 py-3 text-xs">
        <p className="font-semibold text-ink-secondary">Measurements</p>
        {unmappedCheckpoints.length > 0 ? (
          <div className="space-y-1">
            <p className="font-medium text-ink-secondary">Additional checkpoints</p>
            <dl className="space-y-1">
              {unmappedCheckpoints.map((checkpoint) => (
                <div key={checkpoint.key} className="flex justify-between gap-3">
                  <dt className="min-w-0 font-mono [overflow-wrap:anywhere]">
                    {checkpoint.stepId}
                  </dt>
                  <dd className="shrink-0 font-mono text-ink-secondary">
                    <time dateTime={checkpoint.completedAt} title={checkpoint.completedAt}>
                      {formatUtcTimestamp(checkpoint.completedAt)}
                    </time>
                  </dd>
                </div>
              ))}
            </dl>
          </div>
        ) : null}
        {!hasTimingData || normalizedTiming === null ? (
          <p className="text-ink-secondary">No timing measurements recorded</p>
        ) : (
          <div className="space-y-2">
            <dl className="flex flex-wrap gap-x-4 gap-y-1">
              <div className="flex gap-1.5">
                <dt className="font-medium text-ink-secondary">Work</dt>
                <dd className="font-mono">
                  {normalizedTiming.workSeconds !== null
                    ? formatDuration(normalizedTiming.workSeconds)
                    : 'Not measured'}
                </dd>
              </div>
              <div className="flex gap-1.5">
                <dt className="font-medium text-ink-secondary">Wait</dt>
                <dd className="font-mono">
                  {normalizedTiming.waitSeconds !== null
                    ? formatDuration(normalizedTiming.waitSeconds)
                    : 'Not measured'}
                </dd>
              </div>
              <div className="flex gap-1.5">
                <dt className="font-medium text-ink-secondary">Elapsed</dt>
                <dd className="font-mono">
                  {normalizedTiming.elapsedSeconds !== null
                    ? formatDuration(normalizedTiming.elapsedSeconds)
                    : 'Not measured'}
                </dd>
              </div>
            </dl>
            {timingEntries.length === 0 ? (
              <p className="text-ink-secondary">No timing measurements recorded</p>
            ) : (
              <div className="space-y-1">
                {timingEntries.map(({ key, entry }) => {
                  const kindLabel = entry.kind === 'work' ? 'Work' : 'Wait'
                  const isCompleted =
                    entry.startedAt !== null &&
                    entry.endedAt !== null &&
                    entry.durationSeconds !== null
                  const isOngoing = entry.startedAt !== null && entry.endedAt === null
                  return (
                    <div
                      key={key}
                      className="flex items-start justify-between gap-3 rounded-sm bg-highlight px-2 py-1"
                    >
                      <span className="flex min-w-0 items-baseline gap-1.5 [overflow-wrap:anywhere]">
                        <span className="font-mono font-medium">{entry.element}</span>
                        <span className="text-ink-secondary">{kindLabel}</span>
                      </span>
                      <span className="shrink-0 text-right">
                        {isCompleted ? (
                          <span
                            className="font-mono"
                            title={`${entry.startedAt} - ${entry.endedAt}`}
                          >
                            {formatDuration(entry.durationSeconds as number)}
                          </span>
                        ) : isOngoing ? (
                          <span className="flex flex-col items-end gap-0.5">
                            <span className="font-medium text-info">Ongoing</span>
                            <time
                              dateTime={entry.startedAt as string}
                              title={entry.startedAt as string}
                              className="font-mono text-[11px] text-ink-secondary"
                            >
                              {formatUtcTimestamp(entry.startedAt as string)}
                            </time>
                          </span>
                        ) : (
                          <span className="text-ink-secondary">Not measured</span>
                        )}
                      </span>
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        )}
      </div>
    </>
  )
}
