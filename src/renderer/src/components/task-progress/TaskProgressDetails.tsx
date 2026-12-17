import type {
  TaskProgressActivity,
  TaskProgressItem,
  TaskProgressTaskState,
} from '@shared/ipc-contract'
import type React from 'react'
import { useId, useState } from 'react'
import { cn } from '../../lib/cn'
import { Icon } from '../../lib/icons'
import { stepDisplayLabel } from '../../lib/task-progress'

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

function NextActionList({
  nextAction,
  blockers,
}: {
  nextAction: string | null
  blockers: string | null
}): React.JSX.Element | null {
  if (!nextAction && !blockers) return null
  return (
    <dl className="space-y-1.5 text-xs">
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
  reviews?: number
  corrections?: number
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
  reviews = 0,
  corrections = 0,
}: TaskProgressDetailsProps): React.JSX.Element {
  const [detailsOpen, setDetailsOpen] = useState(false)
  const detailsId = useId()
  const allSteps = phases.flatMap((phase) => phase.steps)
  const totalSteps = allSteps.length
  const visiblePhases = totalSteps > 0 ? phases : []
  const phaseKeyCounts = new Map<string, number>()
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
  const currentStep =
    currentStepId === null ? undefined : allSteps.find((step) => step.id === currentStepId)
  const currentPosition = currentStep
    ? allSteps.findIndex((step) => step.id === currentStep.id) + 1
    : 0
  const currentDisplay = currentStep ? stepDisplayLabel(currentStep) : null
  const showCounters = reviews > 0 || corrections > 0
  const timelineColumns = visiblePhases.reduce(
    (sum, phase) => sum + Math.max(1, phase.steps.length),
    0,
  )
  const previousStep = allSteps[currentPosition - 2]
  const gradientStartId = previousStep?.done ? previousStep.id : undefined

  return (
    <>
      {currentStep || blockers ? (
        <div className="space-y-1.5 border-b border-divider px-4 py-2 text-xs">
          {currentStep ? (
            <p className="flex flex-wrap items-baseline gap-x-2">
              <span className="font-mono font-medium text-info">
                Step {currentPosition}/{totalSteps}
              </span>
              <span aria-hidden="true" className="text-ink-secondary">
                ·
              </span>
              <span className="font-semibold text-ink [overflow-wrap:anywhere]">
                {currentDisplay}
              </span>
              {currentStep.label !== currentDisplay ? (
                <>
                  <span aria-hidden="true" className="text-ink-secondary">
                    ·
                  </span>
                  <span className="min-w-0 text-ink-secondary [overflow-wrap:anywhere]">
                    {currentStep.label}
                  </span>
                </>
              ) : null}
            </p>
          ) : null}
          {blockers ? <NextActionList nextAction={null} blockers={blockers} /> : null}
        </div>
      ) : null}
      <section
        className={timelineColumns > 0 ? 'task-progress-timeline' : 'px-4 py-3'}
        aria-label="Task steps"
        tabIndex={timelineColumns > 0 ? 0 : undefined}
        style={
          timelineColumns > 0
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
              className="task-progress-timeline-phase"
              style={{ gridColumn: `span ${phaseColumns}` }}
            >
              <PhaseHeading className="task-progress-timeline-phase-heading">
                {phase.name}
                {currentPhase ? (
                  <>
                    {' '}
                    <span className="pl-1 text-info">Current phase</span>
                  </>
                ) : null}
              </PhaseHeading>
              {phase.steps.length === 0 ? (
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
                <ol className="task-progress-timeline-steps" aria-label={phase.name}>
                  {phase.steps.map((step) => {
                    const isCurrent = currentStepId === step.id
                    const state = step.done ? 'done' : isCurrent ? 'current' : 'pending'
                    const stateLabel = isCurrent
                      ? step.done
                        ? 'Current, Done'
                        : 'Current'
                      : step.done
                        ? 'Done'
                        : 'Pending'
                    const displayName = stepDisplayLabel(step)
                    const gradientSegment =
                      gradientStartId === step.id
                        ? 'start'
                        : gradientStartId && isCurrent
                          ? 'end'
                          : undefined
                    return (
                      <li
                        key={step.id}
                        className="task-progress-timeline-step"
                        data-state={state}
                        data-done={step.done ? 'true' : 'false'}
                        data-current-connection={gradientSegment}
                        aria-current={isCurrent ? 'step' : undefined}
                        aria-label={`${step.label} (${stateLabel})`}
                        title={`${step.label} (${stateLabel})`}
                      >
                        <span className="task-progress-timeline-track" aria-hidden="true">
                          <span className="task-progress-timeline-point">
                            {state === 'done' ? (
                              <Icon.checkSmall size={14} />
                            ) : state === 'current' ? (
                              <span className="task-progress-timeline-current" />
                            ) : (
                              <span className="task-progress-timeline-number" />
                            )}
                          </span>
                        </span>
                        <span className="task-progress-timeline-label">{displayName}</span>
                      </li>
                    )
                  })}
                </ol>
              )}
            </div>
          )
        })}
      </section>
      <div className="border-t border-divider px-4 py-2">
        <button
          type="button"
          className="nk-tb"
          aria-expanded={detailsOpen}
          aria-controls={detailsOpen ? detailsId : undefined}
          onClick={() => setDetailsOpen((open) => !open)}
        >
          {detailsOpen ? (
            <Icon.chevronDown size={14} aria-hidden="true" />
          ) : (
            <Icon.chevronRight size={14} aria-hidden="true" />
          )}
          {detailsOpen ? 'Hide details' : 'Show details'}
        </button>
      </div>
      {detailsOpen ? (
        <section id={detailsId} aria-label="Task details" className="task-progress-details">
          {totalSteps > 0 || showCounters || hasMetadata ? (
            <div className="task-progress-details-facts">
              {totalSteps > 0 ? (
                <p className="font-medium text-ink-secondary">
                  Checklist progress: {completedSteps}/{totalSteps}
                </p>
              ) : null}
              {showCounters ? (
                <p className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                  {reviews > 0 ? <span>Code review #{reviews}</span> : null}
                  {corrections > 0 ? <span>Fix #{corrections}</span> : null}
                </p>
              ) : null}
              {hasMetadata ? (
                <dl className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
                  {activity !== null ? (
                    <div className="flex items-baseline gap-1.5">
                      <dt className="font-semibold text-ink-secondary">Record activity</dt>
                      <dd className="[overflow-wrap:anywhere]">{recordActivityLabels[activity]}</dd>
                    </div>
                  ) : null}
                  {createdAt !== null ? (
                    <div className="flex items-baseline gap-1.5">
                      <dt className="font-semibold text-ink-secondary">Created</dt>
                      <dd className="font-mono text-ink-secondary">
                        <time dateTime={createdAt} title={createdAt}>
                          {formatUtcTimestamp(createdAt)}
                        </time>
                      </dd>
                    </div>
                  ) : null}
                  {updatedAt !== null ? (
                    <div className="flex items-baseline gap-1.5">
                      <dt className="font-semibold text-ink-secondary">Updated</dt>
                      <dd className="font-mono text-ink-secondary">
                        <time dateTime={updatedAt} title={updatedAt}>
                          {formatUtcTimestamp(updatedAt)}
                        </time>
                      </dd>
                    </div>
                  ) : null}
                  {completedAt !== null ? (
                    <div className="flex items-baseline gap-1.5">
                      <dt className="font-semibold text-ink-secondary">Completed</dt>
                      <dd className="font-mono text-ink-secondary">
                        <time dateTime={completedAt} title={completedAt}>
                          {formatUtcTimestamp(completedAt)}
                        </time>
                      </dd>
                    </div>
                  ) : null}
                </dl>
              ) : null}
            </div>
          ) : null}
          {nextAction || visiblePhases.length > 0 ? (
            <div className="task-progress-details-column">
              <NextActionList nextAction={nextAction} blockers={null} />
              {visiblePhases.length > 0 ? (
                <div className="space-y-2">
                  <p className="font-semibold text-ink-secondary">Steps</p>
                  {visiblePhases.map((phase) => {
                    const phaseKey = uniqueKey(phaseKeyCounts, phase.steps[0]?.id ?? phase.name)
                    return (
                      <div key={phaseKey} className="space-y-1">
                        <p className="font-medium text-ink-secondary [overflow-wrap:anywhere]">
                          {phase.name}
                        </p>
                        {phase.steps.length === 0 ? (
                          <p className="text-ink-secondary">No steps yet</p>
                        ) : (
                          <ol className="space-y-1">
                            {phase.steps.map((step) => {
                              const isCurrent = currentStepId === step.id
                              const checkpointAt = checkpointByStep.get(step.id)
                              return (
                                <li
                                  key={step.id}
                                  className="task-progress-detail-row"
                                  data-current={isCurrent ? 'true' : undefined}
                                >
                                  <span className="min-w-0 [overflow-wrap:anywhere]">
                                    {step.label}
                                  </span>
                                  <span className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                                    <span className="flex items-baseline gap-2">
                                      {isCurrent ? (
                                        <span className="font-medium text-info">Current</span>
                                      ) : null}
                                      <span
                                        className={
                                          step.done ? 'text-success' : 'text-ink-secondary'
                                        }
                                      >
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
                                      <span className="text-[11px] text-ink-secondary">
                                        No checkpoint
                                      </span>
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
                </div>
              ) : null}
            </div>
          ) : null}
          <div className="task-progress-details-column">
            <div className="space-y-2">
              <p className="font-semibold text-ink-secondary">Measurements</p>
              {unmappedCheckpoints.length > 0 ? (
                <div className="space-y-1">
                  <p className="font-medium text-ink-secondary">Additional checkpoints</p>
                  <dl className="space-y-1">
                    {unmappedCheckpoints.map((checkpoint) => (
                      <div key={checkpoint.key} className="task-progress-detail-row">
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
                          <div key={key} className="task-progress-detail-row">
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
          </div>
        </section>
      ) : null}
    </>
  )
}
