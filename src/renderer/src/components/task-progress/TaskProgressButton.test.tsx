import type { SessionTaskProgress } from '@shared/ipc-contract'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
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
  it('shows the current step, the connected timeline, and details only on demand', () => {
    const task: SessionTaskProgressWithDetails = {
      taskId: 'designs-25',
      taskTitle: 'Obsługa Grok Build w UI strony studia',
      step: 1,
      totalSteps: 5,
      details: {
        id: 'designs-25',
        state: 'active',
        location: 'live',
        activity: 'working',
        phases: [
          {
            name: 'Intake',
            steps: [
              {
                id: '0.1',
                label: 'Inspect the repository and refine the provisional classification',
                shortLabel: 'Intake',
                done: false,
              },
            ],
          },
          {
            name: 'Specification and plan',
            steps: [
              {
                id: '1.1',
                label: 'Write the specification',
                shortLabel: 'Specification',
                done: true,
              },
              { id: '1.2', label: 'Write the plan', shortLabel: 'Plan', done: true },
              { id: '1.3', label: 'Obtain plan approval', shortLabel: 'Approval', done: true },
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
                shortLabel: 'Closure',
                done: false,
              },
            ],
          },
        ],
        currentStepId: '0.1',
        nextAction: null,
        blockers: null,
        createdAt: '2026-10-23T09:00:00Z',
        updatedAt: '2026-10-23T09:25:00Z',
        completedAt: null,
        checkpoints: [{ stepId: '1.1', completedAt: '2026-10-23T09:14:57Z' }],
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

    expect(within(panel).queryByText('Current step')).toBeNull()
    expect(within(panel).getByText('Step 1/5')).toBeTruthy()
    expect(
      within(panel).getByText('Inspect the repository and refine the provisional classification'),
    ).toBeTruthy()

    const steps = within(panel).getByRole('region', { name: 'Task steps' })
    expect(steps.classList.contains('task-progress-timeline')).toBe(true)
    expect(steps.querySelector('.task-progress-chip')).toBeNull()
    expect(steps.querySelectorAll('.task-progress-timeline-track')).toHaveLength(6)
    expect(
      within(steps)
        .getAllByRole('heading', { level: 3 })
        .map((node) => node.textContent),
    ).toEqual(['Intake', 'Specification and plan', 'Implementation', 'Verification and closure'])
    expect(within(steps).getByText('No steps yet')).toBeTruthy()
    const chips = within(steps).getAllByRole('listitem')
    expect(chips).toHaveLength(5)
    expect(chips.map((chip) => chip.textContent)).toEqual([
      'Intake',
      'Specification',
      'Plan',
      'Approval',
      'Closure',
    ])
    expect(chips[0].getAttribute('aria-current')).toBe('step')
    expect(chips[0].getAttribute('title')).toBe(
      'Inspect the repository and refine the provisional classification (Current)',
    )
    expect(chips[4].getAttribute('title')).toBe(
      'Prepare closure, run final verification, and close the recorded task (Pending)',
    )
    expect(panel.querySelector('time')).toBeNull()
    expect(panel.textContent).not.toContain('Done')
    expect(panel.textContent).not.toContain('Pending')
    expect(panel.textContent).not.toContain('Checklist progress')
    expect(panel.textContent).not.toContain('Record activity')
    expect(panel.textContent).not.toContain('09:14:57')

    const toggle = within(panel).getByRole('button', { name: 'Show details' })
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(within(panel).queryByRole('region', { name: 'Task details' })).toBeNull()
    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(toggle.textContent).toBe('Hide details')
    const details = within(panel).getByRole('region', { name: 'Task details' })
    expect(within(details).getByText('Checklist progress: 3/5')).toBeTruthy()
    expect(within(details).getByText('Record activity')).toBeTruthy()
    expect(within(details).getAllByText('Done')).toHaveLength(3)
    expect(within(details).getAllByText('Pending')).toHaveLength(2)
    expect(details.querySelector('time[datetime="2026-10-23T09:14:57Z"]')).toBeTruthy()
    expect(within(details).getByText('No timing measurements recorded')).toBeTruthy()
    expect(within(details).getByText('Created')).toBeTruthy()
    expect(within(details).getByText('Updated')).toBeTruthy()
    expect(within(details).getByText('Steps')).toBeTruthy()
    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(within(panel).queryByRole('region', { name: 'Task details' })).toBeNull()
  })

  it('labels a done current step with both states consistently', () => {
    const task: SessionTaskProgressWithDetails = {
      taskId: 'designs-26',
      step: 1,
      totalSteps: 1,
      details: {
        id: 'designs-26',
        state: 'active',
        location: 'live',
        activity: null,
        phases: [
          {
            name: 'Intake',
            steps: [
              {
                id: '0.1',
                label: 'Inspect the repository and refine the provisional classification',
                shortLabel: 'Intake',
                done: true,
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
    const steps = within(screen.getByTestId(TEST_ID.taskProgressPanel)).getByRole('region', {
      name: 'Task steps',
    })
    const [chip] = within(steps).getAllByRole('listitem')
    expect(chip.getAttribute('data-state')).toBe('done')
    expect(chip.getAttribute('aria-current')).toBe('step')
    expect(chip.getAttribute('title')).toBe(
      'Inspect the repository and refine the provisional classification (Current, Done)',
    )
  })
})
