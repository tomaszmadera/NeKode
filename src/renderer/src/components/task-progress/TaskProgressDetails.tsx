import type { TaskProgressItem, TaskProgressTaskState } from '@shared/ipc-contract'
import type React from 'react'
import { cn } from '../../lib/cn'

const taskStateAppearance: Record<TaskProgressTaskState, { label: string; tone: string }> = {
  active: { label: 'Active', tone: 'text-info' },
  blocked: { label: 'Blocked', tone: 'text-warning' },
  completed: { label: 'Completed', tone: 'text-success' },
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
}: {
  identifier: string
  title?: string | null
}): React.JSX.Element {
  return (
    <>
      <span className="font-mono text-xs font-medium text-accent">{identifier}</span>
      {title ? (
        <>
          {' '}
          <span className="block font-semibold">{title}</span>
        </>
      ) : null}
    </>
  )
}

type TaskProgressDetailsProps = Pick<
  TaskProgressItem,
  'phases' | 'currentStepId' | 'nextAction' | 'blockers'
> & {
  phaseHeading: 'h3' | 'h4'
  showCurrentPhase?: boolean
}

export function TaskProgressDetails({
  phases,
  currentStepId,
  nextAction,
  blockers,
  phaseHeading: PhaseHeading,
  showCurrentPhase = false,
}: TaskProgressDetailsProps): React.JSX.Element {
  const phasesWithSteps = phases.filter((phase) => phase.steps.length > 0)
  return (
    <>
      <div className="space-y-3 px-4 py-3">
        {phasesWithSteps.length === 0 ? (
          <p className="text-sm text-ink-secondary">No steps recorded</p>
        ) : null}
        {phasesWithSteps.map((phase) => {
          const currentPhase =
            showCurrentPhase && phase.steps.some((step) => step.id === currentStepId)
          return (
            <div key={phase.steps[0].id}>
              <PhaseHeading className="mb-1 text-xs font-semibold text-ink-secondary [overflow-wrap:anywhere]">
                {phase.name}
                {currentPhase ? (
                  <>
                    {' '}
                    <span className="pl-1 text-info">Current phase</span>
                  </>
                ) : null}
              </PhaseHeading>
              <ol className="space-y-0.5">
                {phase.steps.map((step) => {
                  const isCurrent = currentStepId === step.id
                  return (
                    <li
                      key={step.id}
                      aria-current={isCurrent ? 'step' : undefined}
                      className={cn(
                        'flex justify-between gap-3 rounded-sm px-2 py-1',
                        isCurrent && 'bg-highlight',
                      )}
                    >
                      <span className="min-w-0 [overflow-wrap:anywhere]">{step.label}</span>
                      <span className="flex shrink-0 items-baseline gap-2 text-xs">
                        {isCurrent ? <span className="font-medium text-info">Current</span> : null}
                        <span className={step.done ? 'text-success' : 'text-ink-secondary'}>
                          {step.done ? 'Done' : 'Pending'}
                        </span>
                      </span>
                    </li>
                  )
                })}
              </ol>
            </div>
          )
        })}
      </div>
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
    </>
  )
}
