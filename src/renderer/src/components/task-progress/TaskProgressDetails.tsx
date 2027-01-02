import type {
  TaskProgressActivity,
  TaskProgressItem,
  TaskProgressRecordState,
  TaskProgressTaskState,
} from '@shared/ipc-contract'
import type React from 'react'
import { useId, useLayoutEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { cn } from '../../lib/cn'
import { Icon } from '../../lib/icons'
import { stepDisplayLabel } from '../../lib/task-progress'
import { dateTimeText } from '../kanban/kanban-board-logic'
import { TaskIcon } from '../kanban/TaskIcon'
import { RangeText } from './TaskProgressText'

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
    <span className="nk-progress-state shrink-0 rounded-sm bg-highlight px-2 py-0.5 text-xs text-ink-secondary">
      Archived
    </span>
  )
}

/** State of a task; an invalid or unsupported record has no state to trust. */
export function TaskProgressStatus({
  state,
  recordState = 'valid',
}: {
  state: TaskProgressTaskState
  recordState?: TaskProgressRecordState
}): React.JSX.Element {
  if (recordState !== 'valid') {
    const invalid = recordState === 'invalid'
    return (
      <span
        className={cn(
          'nk-progress-state inline-flex shrink-0 items-center gap-1 rounded-sm bg-highlight px-2 py-0.5 text-xs',
          invalid ? 'task-progress-invalid' : 'text-warning',
        )}
      >
        {invalid ? <TaskIcon icon={Icon.fail} size={13} /> : null}
        {invalid ? 'Invalid record' : 'Unsupported record'}
      </span>
    )
  }
  const { label, tone } = taskStateAppearance[state]
  return (
    <span
      className={cn('nk-progress-state shrink-0 rounded-sm bg-highlight px-2 py-0.5 text-xs', tone)}
      data-state={state}
    >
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
      <span className="nk-task-id font-mono text-xs font-medium text-accent">{identifier}</span>
      {title ? (
        inline ? (
          <>
            {' '}
            <span aria-hidden="true" className="text-ink-secondary">
              ·
            </span>{' '}
            <span className="font-semibold">
              <RangeText>{title}</RangeText>
            </span>
          </>
        ) : (
          <>
            {' '}
            <span className="nk-progress-name block font-semibold">
              <RangeText>{title}</RangeText>
            </span>
          </>
        )
      ) : null}
    </>
  )
}

/** Title of a record, with its action on the same row (the header) and the rest below. */
export function TaskProgressHeader({
  heading,
  action,
  children,
}: {
  heading: React.ReactNode
  action?: React.ReactNode
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <>
      <header className="task-progress-header text-xs">
        <div className="min-w-0 text-sm [overflow-wrap:anywhere]">{heading}</div>
        {action}
      </header>
      <div className="task-progress-summary text-xs">{children}</div>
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
  heading: React.ReactNode
  /** State and location, under the heading. */
  badges: React.ReactNode
  /** Runs once the details are on screen. */
  onDetailsShown?: () => void
  phaseHeading: 'h3' | 'h4'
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
  heading,
  badges,
  onDetailsShown,
  phaseHeading: PhaseHeading,
  reviews = 0,
  corrections = 0,
}: TaskProgressDetailsProps): React.JSX.Element {
  const [detailsOpen, setDetailsOpen] = useState(false)
  const detailsId = useId()
  const timelineRef = useRef<HTMLElement>(null)
  const allSteps = phases.flatMap((phase) => phase.steps)
  const totalSteps = allSteps.length
  const visiblePhases = totalSteps > 0 ? phases : []
  // The name of an only phase says nothing that the steps do not.
  const phaseNamesShown = visiblePhases.length > 1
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

  // Opens on the current step; a new current step moves the timeline again.
  // biome-ignore lint/correctness/useExhaustiveDependencies: The effect reads the step from the DOM.
  useLayoutEffect(() => {
    const timeline = timelineRef.current
    const step = timeline?.querySelector('[aria-current="step"]')
    if (!timeline || !step) return
    const view = timeline.getBoundingClientRect()
    const { left, width } = step.getBoundingClientRect()
    timeline.scrollLeft += left - view.left - (view.width - width) / 2
  }, [currentStepId])

  return (
    <>
      <TaskProgressHeader
        heading={heading}
        action={
          <button
            type="button"
            className="nk-tb nk-progress-disclose"
            aria-expanded={detailsOpen}
            aria-controls={detailsOpen ? detailsId : undefined}
            onClick={() => {
              // The caller scrolls the panel, so the details must be there.
              flushSync(() => setDetailsOpen(!detailsOpen))
              if (!detailsOpen) onDetailsShown?.()
            }}
          >
            {detailsOpen ? 'Hide details' : 'Show details'}
            <TaskIcon
              icon={Icon.chevronDown}
              size={14}
              className={detailsOpen ? 'rotate-180' : undefined}
            />
          </button>
        }
      >
        {badges}
        {blockers ? (
          <p className="nk-progress-blocked text-warning [overflow-wrap:anywhere]">
            <span className="font-semibold">Blocked:</span>{' '}
            <span className="whitespace-pre-wrap">{blockers}</span>
          </p>
        ) : null}
        {nextAction ? (
          <p className="nk-progress-next text-ink-secondary [overflow-wrap:anywhere]">
            <span className="font-semibold text-info">Next:</span>{' '}
            <span className="whitespace-pre-wrap">{nextAction}</span>
          </p>
        ) : null}
        {currentStep && currentDisplay !== null ? (
          <p className="nk-progress-step text-ink-secondary [overflow-wrap:anywhere]">
            <span className="font-semibold text-ink">
              Step {currentPosition}/{totalSteps}
            </span>
            {' · '}
            <span className="text-ink">
              <RangeText>{currentDisplay}</RangeText>
            </span>
            {currentStep.label !== currentDisplay ? (
              <>
                {' · '}
                <span>
                  <RangeText>{currentStep.label}</RangeText>
                </span>
              </>
            ) : null}
          </p>
        ) : null}
      </TaskProgressHeader>
      {/* Holds the faded edges: useTaskProgressPanel.ts marks the sides with more steps. */}
      <div className="task-progress-timeline-frame">
        <section
          ref={timelineRef}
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
            const phaseColumns = Math.max(1, phase.steps.length)
            const phaseKey = uniqueKey(phaseKeyCounts, phase.steps[0]?.id ?? phase.name)
            return (
              <div
                key={phaseKey}
                className="task-progress-timeline-phase"
                style={{ gridColumn: `span ${phaseColumns}` }}
              >
                {phaseNamesShown ? (
                  <PhaseHeading className="task-progress-timeline-phase-heading">
                    {phase.name}
                  </PhaseHeading>
                ) : null}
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
                                <TaskIcon icon={Icon.checkSmall} size={14} />
                              ) : state === 'current' ? (
                                <span className="task-progress-timeline-current" />
                              ) : (
                                <span className="task-progress-timeline-number" />
                              )}
                            </span>
                          </span>
                          <span className="task-progress-timeline-label">
                            <RangeText>{displayName}</RangeText>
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
                          {dateTimeText(createdAt)}
                        </time>
                      </dd>
                    </div>
                  ) : null}
                  {updatedAt !== null ? (
                    <div className="flex items-baseline gap-1.5">
                      <dt className="font-semibold text-ink-secondary">Updated</dt>
                      <dd className="font-mono text-ink-secondary">
                        <time dateTime={updatedAt} title={updatedAt}>
                          {dateTimeText(updatedAt)}
                        </time>
                      </dd>
                    </div>
                  ) : null}
                  {completedAt !== null ? (
                    <div className="flex items-baseline gap-1.5">
                      <dt className="font-semibold text-ink-secondary">Completed</dt>
                      <dd className="font-mono text-ink-secondary">
                        <time dateTime={completedAt} title={completedAt}>
                          {dateTimeText(completedAt)}
                        </time>
                      </dd>
                    </div>
                  ) : null}
                </dl>
              ) : null}
            </div>
          ) : null}
          {visiblePhases.length > 0 ? (
            <div className="task-progress-details-column">
              <div className="space-y-2">
                <p className="nk-progress-details-title font-semibold text-ink-secondary">Steps</p>
                {visiblePhases.map((phase) => {
                  const phaseKey = uniqueKey(phaseKeyCounts, phase.steps[0]?.id ?? phase.name)
                  return (
                    <div key={phaseKey} className="space-y-1">
                      {phaseNamesShown ? (
                        <p className="font-medium text-ink-secondary [overflow-wrap:anywhere]">
                          {phase.name}
                        </p>
                      ) : null}
                      {phase.steps.length === 0 ? (
                        <p className="text-ink-secondary">No steps yet</p>
                      ) : (
                        <ol className="space-y-1">
                          {phase.steps.map((step) => {
                            const isCurrent = currentStepId === step.id && !step.done
                            const checkpointAt = checkpointByStep.get(step.id)
                            return (
                              <li
                                key={step.id}
                                className="task-progress-detail-row"
                                data-current={isCurrent ? 'true' : undefined}
                                data-done={step.done ? 'true' : 'false'}
                              >
                                <span className="nk-progress-row-label min-w-0 [overflow-wrap:anywhere]">
                                  <RangeText>{step.label}</RangeText>
                                </span>
                                <span className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                                  <span
                                    className={cn(
                                      'nk-progress-row-state',
                                      step.done
                                        ? 'text-success'
                                        : isCurrent
                                          ? 'font-medium text-info'
                                          : 'text-ink-secondary',
                                    )}
                                  >
                                    {step.done ? 'Done' : isCurrent ? 'Current' : 'Pending'}
                                  </span>
                                  {checkpointAt !== undefined ? (
                                    <time
                                      dateTime={checkpointAt}
                                      title={checkpointAt}
                                      className="font-mono text-[11px] text-ink-secondary"
                                    >
                                      {dateTimeText(checkpointAt)}
                                    </time>
                                  ) : step.done && showMissingCheckpoint ? (
                                    <span className="text-[11px] text-ink-secondary">
                                      No checkpoint
                                    </span>
                                  ) : null}
                                </span>
                                {/* Shown before the name, in NeKode Midnight only. */}
                                <span aria-hidden="true" className="nk-progress-row-mark hidden">
                                  {step.done ? <TaskIcon icon={Icon.checkSmall} size={16} /> : null}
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
            </div>
          ) : null}
          <div className="task-progress-details-column">
            <div className="space-y-2">
              <p className="nk-progress-details-title font-semibold text-ink-secondary">
                Measurements
              </p>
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
                            {dateTimeText(checkpoint.completedAt)}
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
                                    {dateTimeText(entry.startedAt as string)}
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
