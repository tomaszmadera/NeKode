import type { TaskProgressTaskState } from '@shared/ipc-contract'
import type React from 'react'
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { cn } from '../../lib/cn'
import { clampMenuPosition } from '../../lib/menu-position'
import type { SessionTaskProgressWithDetails } from '../../lib/task-progress'
import { TEST_ID } from '../../lib/test-ids'
import './TaskProgressButton.css'

const taskStateAppearance: Record<TaskProgressTaskState, { label: string; tone: string }> = {
  active: { label: 'Active', tone: 'text-info' },
  blocked: { label: 'Blocked', tone: 'text-warning' },
  completed: { label: 'Completed', tone: 'text-success' },
}

function positionPanel(button: HTMLButtonElement, panel: HTMLElement): void {
  const gap = 8
  const anchor = button.getBoundingClientRect()
  const { innerHeight } = window
  const { left } = clampMenuPosition(anchor.left, gap, {
    menuWidth: panel.getBoundingClientRect().width,
    padding: gap,
  })

  const belowTop = Math.max(gap, anchor.bottom + gap)
  const aboveBottom = Math.max(gap, innerHeight - anchor.top + gap)
  const spaceBelow = Math.max(0, innerHeight - belowTop - gap)
  const spaceAbove = Math.max(0, innerHeight - aboveBottom - gap)
  // Leave room for the heading and a step, or the whole panel if it is shorter.
  const contentHeight = panel.scrollHeight + (panel.offsetHeight - panel.clientHeight)
  const minimumReadableHeight = Math.min(120, contentHeight)
  const openAbove = spaceBelow < minimumReadableHeight && spaceAbove > spaceBelow

  panel.style.left = `${left}px`
  panel.style.top = openAbove ? 'auto' : `${belowTop}px`
  panel.style.bottom = openAbove ? `${aboveBottom}px` : 'auto'
  panel.style.setProperty(
    '--task-progress-available-height',
    `${openAbove ? spaceAbove : spaceBelow}px`,
  )
}

export function TaskProgressButton({
  task,
}: {
  task: SessionTaskProgressWithDetails
}): React.JSX.Element {
  const [isOpen, setIsOpen] = useState(false)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const panelRef = useRef<HTMLElement>(null)
  const panelId = useId()
  const headingId = `${panelId}-heading`

  useLayoutEffect(() => {
    const button = buttonRef.current
    const panel = panelRef.current
    // The trigger width can change when a fresh snapshot updates its summary.
    if (button && panel) positionPanel(button, panel)
  })

  useEffect(() => {
    const button = buttonRef.current
    const panel = panelRef.current
    if (!isOpen || !button || !panel) return

    const reposition = (event: Event): void => {
      if (event.target !== panel) positionPanel(button, panel)
    }

    const closeOutside = (event: MouseEvent): void => {
      const target = event.target
      if (target instanceof Node && !button.contains(target) && !panel.contains(target)) {
        setIsOpen(false)
      }
    }

    const closeOnEscape = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      setIsOpen(false)
      button.focus()
    }

    window.addEventListener('resize', reposition)
    window.addEventListener('scroll', reposition, { capture: true, passive: true })
    document.addEventListener('click', closeOutside, true)
    window.addEventListener('keydown', closeOnEscape, true)
    return () => {
      window.removeEventListener('resize', reposition)
      window.removeEventListener('scroll', reposition, true)
      document.removeEventListener('click', closeOutside, true)
      window.removeEventListener('keydown', closeOnEscape, true)
    }
  }, [isOpen])

  const stepNames = task.stepNames ?? []
  const total = task.totalSteps || (stepNames.length > 0 ? stepNames.length : 1)
  const current = Math.max(0, Math.min(task.step - 1, total - 1))
  const stepName = task.stepName ?? stepNames[current] ?? `Step ${task.step}`
  const fix = task.fix

  const ariaLabel =
    task.ariaLabel ??
    `Step progress: step ${task.step} of ${total}, ${stepName}${fix ? `, fix ${fix}` : ''}`
  const progressLabel = task.label ?? `${stepName}${fix ? ` · fix:${fix}` : ''}`

  const steps = Array.from({ length: total }, (_, i) => ({
    label: `${i + 1}. ${stepNames[i] ?? `Step ${i + 1}`}`,
    isDone: i < current,
    isCurrent: i === current,
  }))

  const { currentStepId, phases, state, nextAction, blockers } = task.details
  const taskState = taskStateAppearance[state]
  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className="nk-tb inline-flex h-8 items-center gap-3 rounded-lg border border-[#2e364d] bg-[#151823] px-2.5 text-[#c3c7d4] transition-colors hover:bg-[#2d3852]"
        style={{ opacity: task.stale ? 0.5 : undefined }}
        onClick={() => setIsOpen((previous) => !previous)}
        aria-expanded={isOpen}
        aria-controls={isOpen ? panelId : undefined}
        aria-label={ariaLabel}
        title={ariaLabel}
        data-testid={TEST_ID.taskProgressButton}
      >
        <span aria-hidden="true" className="flex items-center gap-1">
          {steps.map((st) => (
            <span
              key={st.label}
              title={st.label}
              style={{
                width: '14px',
                height: '6px',
                borderRadius: '3px',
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

      {isOpen ? (
        <section
          ref={panelRef}
          id={panelId}
          className="task-progress-panel no-drag fixed z-30 overflow-y-auto overscroll-contain rounded-lg border border-edge bg-panel text-sm text-ink shadow-lg"
          // biome-ignore lint/a11y/noNoninteractiveTabindex: Keyboard users need to focus the scrollable region.
          tabIndex={0}
          aria-labelledby={headingId}
          data-testid={TEST_ID.taskProgressPanel}
        >
          <header className="flex items-start justify-between gap-3 border-b border-divider px-4 py-3">
            <h2 id={headingId} className="min-w-0 [overflow-wrap:anywhere]">
              <span className="font-mono text-xs font-medium text-accent">{task.taskId}</span>
              {task.taskTitle ? (
                <>
                  {' '}
                  <span className="block font-semibold">{task.taskTitle}</span>
                </>
              ) : null}
            </h2>
            <span
              className={cn('shrink-0 rounded-sm bg-highlight px-2 py-0.5 text-xs', taskState.tone)}
            >
              {taskState.label}
            </span>
          </header>
          {task.stale ? (
            <div className="border-b border-divider bg-highlight px-4 py-2 text-xs">
              <p className="font-medium text-warning">Out of date</p>
              <p className="text-ink-secondary [overflow-wrap:anywhere]">{task.staleReason}</p>
            </div>
          ) : null}
          <div className="space-y-3 px-4 py-3">
            {phases.map((phase) =>
              phase.steps.length > 0 ? (
                <div key={phase.steps[0].id}>
                  <h3 className="mb-1 text-xs font-semibold text-ink-secondary [overflow-wrap:anywhere]">
                    {phase.name}
                  </h3>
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
                            {isCurrent ? (
                              <span className="font-medium text-info">Current</span>
                            ) : null}
                            <span className={step.done ? 'text-success' : 'text-ink-secondary'}>
                              {step.done ? 'Done' : 'Pending'}
                            </span>
                          </span>
                        </li>
                      )
                    })}
                  </ol>
                </div>
              ) : null,
            )}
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
        </section>
      ) : null}
    </>
  )
}
