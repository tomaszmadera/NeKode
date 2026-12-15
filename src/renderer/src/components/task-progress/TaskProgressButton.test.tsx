import type { SessionTaskProgress } from '@shared/ipc-contract'
import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import type { SessionTaskProgressWithDetails } from '../../lib/task-progress'
import { TEST_ID } from '../../lib/test-ids'
import { SessionTaskProgressPanel, TaskProgressButton } from './TaskProgressButton'
import { useTaskProgressDisclosure } from './useTaskProgressPanel'

afterEach(cleanup)

function renderCompactProgress(task: SessionTaskProgress): void {
  const details: SessionTaskProgressWithDetails['details'] = {
    id: 'nekode-74',
    state: 'active',
    location: 'live',
    activity: null,
    phases: [],
    currentStepId: null,
    nextAction: null,
    blockers: null,
    createdAt: null,
    updatedAt: null,
    completedAt: null,
    checkpoints: [],
    timing: null,
    reviews: 0,
    corrections: 0,
  }
  function CompactProgress(): React.JSX.Element {
    const panel = useTaskProgressDisclosure()
    return <TaskProgressButton task={{ ...task, details }} panel={panel} />
  }
  render(<CompactProgress />)
}

describe('TaskProgressButton', () => {
  it('dims stale progress and exposes the error in its tooltip and accessible label', () => {
    renderCompactProgress({
      taskId: 'NEKODE-74',
      step: 1,
      totalSteps: 2,
      stale: true,
      staleReason: 'Source unavailable',
      ariaLabel: 'Out of date: Source unavailable. Step progress: step 1 of 2, Plan',
    })
    const button = screen.getByTestId(TEST_ID.taskProgressButton)
    expect(button.style.opacity).toBe('0.5')
    expect(button.getAttribute('title')).toBe(
      'Out of date: Source unavailable. Step progress: step 1 of 2, Plan',
    )
    expect(button.getAttribute('aria-label')).toBe(button.getAttribute('title'))
  })
  it('renders with exact aria-label "Step progress: step 5 of 8, Fixes, fix 3"', () => {
    const task: SessionTaskProgress = {
      taskId: 'NEKODE-74',
      step: 5,
      totalSteps: 8,
      stepName: 'Fixes',
      fix: 3,
    }

    renderCompactProgress(task)

    const button = screen.getByRole('button', {
      name: 'Step progress: step 5 of 8, Fixes, fix 3',
    })
    expect(button).toBeTruthy()
    expect(button.getAttribute('aria-label')).toBe('Step progress: step 5 of 8, Fixes, fix 3')
    expect(button.getAttribute('title')).toBe('Step progress: step 5 of 8, Fixes, fix 3')
    expect(button.textContent).toBe('5/8 · fix:3')
  })

  it('renders dynamic step pill indicators with correct done, current and pending counts', () => {
    const task: SessionTaskProgress = {
      taskId: 'NEKODE-74',
      step: 5,
      totalSteps: 6,
      stepName: 'Fixes',
      fix: 3,
      stepNames: ['Intake', 'Specification', 'Plan', 'Plan approval', 'Fixes', 'Verification'],
    }

    renderCompactProgress(task)

    // Check titles on steps
    expect(screen.getByTitle('1. Intake')).toBeTruthy()
    expect(screen.getByTitle('5. Fixes')).toBeTruthy()
    expect(screen.getByTitle('6. Verification')).toBeTruthy()

    const step1 = screen.getByTitle('1. Intake')
    expect(step1.style.backgroundColor).toBe('rgb(139, 124, 246)') // #8b7cf6 (done)

    const step5 = screen.getByTitle('5. Fixes')
    expect(step5.style.backgroundColor).toBe('rgb(125, 211, 252)') // #7dd3fc (current)
    expect(step5.style.boxShadow).toBe('0 0 6px rgba(125,211,252,0.55)')

    const step6 = screen.getByTitle('6. Verification')
    expect(step6.style.backgroundColor).toBe('rgb(46, 54, 77)') // #2e364d (pending)
  })
})

describe('SessionTaskProgressPanel', () => {
  it('renders empty phases as timeline placeholders, keeps step counts accurate, exposes full step titles, and keeps slug and title inline', () => {
    const task: SessionTaskProgressWithDetails = {
      taskId: 'designs-25',
      taskTitle: 'Obsługa Grok Build w UI strony studia',
      step: 1,
      totalSteps: 5,
      details: {
        id: 'designs-25',
        state: 'active',
        location: 'live',
        activity: 'idle',
        phases: [
          {
            name: 'Intake',
            steps: [
              {
                id: '0.1',
                label: 'Inspect the repository and refine the provisional classification',
                done: false,
              },
            ],
          },
          {
            name: 'Specification and plan',
            steps: [
              { id: '1.1', label: 'Write the specification', done: false },
              { id: '1.2', label: 'Write the plan', done: false },
              { id: '1.3', label: 'Obtain plan approval', done: false },
            ],
          },
          {
            name: 'Implementation',
            steps: [],
          },
          {
            name: 'Verification and closure',
            steps: [
              {
                id: '3.1',
                label: 'Prepare closure, run final verification, and close the recorded task',
                done: false,
              },
            ],
          },
        ],
        currentStepId: '0.1',
        nextAction: null,
        blockers: null,
        createdAt: null,
        updatedAt: null,
        completedAt: null,
        checkpoints: [],
        timing: null,
        reviews: 0,
        corrections: 0,
      },
    }

    function OpenPanel(): React.JSX.Element {
      const panel = useTaskProgressDisclosure()
      return <SessionTaskProgressPanel task={task} panel={panel} />
    }

    render(<OpenPanel />)

    const panel = screen.getByTestId(TEST_ID.taskProgressPanel)
    const heading = within(panel).getByRole('heading', { level: 2 })
    expect(heading.textContent).toContain('designs-25')
    expect(heading.textContent).toContain('Obsługa Grok Build w UI strony studia')
    const titleSpan = within(heading).getByText('Obsługa Grok Build w UI strony studia')
    expect(titleSpan.className).not.toContain('block')

    const timeline = within(panel).getByRole('region', { name: 'Step timeline' })
    expect(timeline.style.getPropertyValue('--task-progress-steps')).toBe('6')
    expect(
      within(timeline)
        .getAllByRole('heading', { level: 3 })
        .map((node) => node.textContent),
    ).toEqual(['Intake', 'Specification and plan', 'Implementation', 'Verification and closure'])
    expect(within(timeline).getByText('No steps yet')).toBeTruthy()
    expect(within(timeline).getAllByRole('listitem')).toHaveLength(5)
    expect(within(panel).getByText('Checklist progress: 0/5')).toBeTruthy()

    const longStep = within(timeline).getByTitle(
      'Inspect the repository and refine the provisional classification',
    )
    expect(longStep.className).toContain('task-progress-timeline-label')
  })
})
