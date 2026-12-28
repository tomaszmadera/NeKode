import type React from 'react'
import type { SessionTaskProgressWithDetails } from '../../lib/task-progress'
import { TEST_ID } from '../../lib/test-ids'
import {
  TaskProgressArchivedBadge,
  TaskProgressDetails,
  TaskProgressStatus,
  TaskProgressTitle,
} from './TaskProgressDetails'
import type { useTaskProgressDisclosure } from './useTaskProgressPanel'
import './TaskProgressButton.css'

type SessionProgressProps = {
  task: SessionTaskProgressWithDetails
  panel: ReturnType<typeof useTaskProgressDisclosure>
}

export function TaskProgressButton({
  task,
  panel: { isOpen, toggle, buttonRef, panelId },
}: SessionProgressProps): React.JSX.Element {
  const stepNames = task.stepNames ?? []
  const total = task.totalSteps || (stepNames.length > 0 ? stepNames.length : 1)
  const current = Math.max(0, Math.min(task.step - 1, total - 1))
  const stepName = task.stepName ?? stepNames[current] ?? `Step ${task.step}`
  const fix = task.fix

  const ariaLabel =
    task.ariaLabel ??
    `Step progress: step ${task.step} of ${total}, ${stepName}${fix ? `, fix ${fix}` : ''}`
  const progressLabel = task.label ?? `${task.step}/${total}${fix ? ` · fix:${fix}` : ''}`

  const steps = Array.from({ length: total }, (_, i) => ({
    label: `${i + 1}. ${stepNames[i] ?? `Step ${i + 1}`}`,
    isDone: i < current,
    isCurrent: i === current,
  }))

  return (
    <button
      ref={buttonRef}
      type="button"
      className="nk-tb task-progress-button inline-flex h-8 shrink-0 items-center gap-3 rounded-lg border border-[#2e364d] bg-[#151823] px-2.5 text-[#c3c7d4] transition-colors hover:bg-[#2d3852]"
      style={{ opacity: task.stale ? 0.5 : undefined }}
      onClick={toggle}
      aria-expanded={isOpen}
      aria-controls={isOpen ? panelId : undefined}
      aria-label={ariaLabel}
      title={ariaLabel}
      data-testid={TEST_ID.taskProgressButton}
    >
      <span aria-hidden="true" className="task-progress-bars flex items-center gap-1">
        {steps.map((st) => (
          <span
            key={st.label}
            title={st.label}
            className="task-progress-bar"
            style={{
              backgroundColor: st.isDone ? '#8b7cf6' : st.isCurrent ? '#7dd3fc' : '#2e364d',
              boxShadow: st.isCurrent ? '0 0 6px rgba(125,211,252,0.55)' : undefined,
            }}
          />
        ))}
      </span>
      <span className="font-mono text-[13px] whitespace-nowrap text-[#c3c7d4] leading-none">
        {progressLabel}
      </span>
      <svg
        aria-hidden="true"
        width="14"
        height="14"
        viewBox="0 0 24 24"
        fill="none"
        stroke="#8a90a6"
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{
          transition: 'transform .15s',
          transform: `rotate(${isOpen ? 180 : 0}deg)`,
        }}
      >
        <path d="M6 9l6 6 6-6" />
      </svg>
    </button>
  )
}

export function SessionTaskProgressPanel({
  task,
  panel: { panelRef, panelId, headingId },
}: SessionProgressProps): React.JSX.Element {
  const { state, location, reviews, corrections } = task.details

  // A long list goes on below the higher panel too. The scroll padding in
  // TaskProgressButton.css keeps the row above the faded edge.
  const scrollToCurrentStep = (): void => {
    panelRef.current
      ?.querySelector('.task-progress-detail-row[data-current]')
      ?.scrollIntoView?.({ block: 'nearest' })
  }

  return (
    <section
      ref={panelRef}
      id={panelId}
      className="task-progress-session-panel min-h-0 min-w-0 overflow-y-auto overscroll-contain border-b border-edge bg-panel text-sm text-ink"
      // biome-ignore lint/a11y/noNoninteractiveTabindex: Keyboard users need to focus the scrollable region.
      tabIndex={0}
      aria-labelledby={headingId}
      data-testid={TEST_ID.taskProgressPanel}
    >
      <TaskProgressDetails
        key={task.details.id}
        {...task.details}
        onDetailsShown={scrollToCurrentStep}
        heading={
          <h2 id={headingId}>
            <TaskProgressTitle identifier={task.taskId} title={task.taskTitle} inline />
          </h2>
        }
        badges={
          <>
            <div className="flex flex-wrap items-center gap-1.5">
              <TaskProgressStatus state={state} />
              {location === 'archived' ? <TaskProgressArchivedBadge /> : null}
            </div>
            {task.stale ? (
              <div className="-mx-4 my-1 border-y border-divider bg-highlight px-4 py-2 text-xs">
                <p className="font-medium text-warning">Out of date</p>
                <p className="text-ink-secondary [overflow-wrap:anywhere]">{task.staleReason}</p>
              </div>
            ) : null}
          </>
        }
        phaseHeading="h3"
        reviews={reviews}
        corrections={corrections}
      />
    </section>
  )
}
