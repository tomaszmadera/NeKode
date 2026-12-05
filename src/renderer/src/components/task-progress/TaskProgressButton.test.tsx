import type { SessionTaskProgress } from '@shared/ipc-contract'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import type { SessionTaskProgressWithDetails } from '../../lib/task-progress'
import { TEST_ID } from '../../lib/test-ids'
import { TaskProgressButton } from './TaskProgressButton'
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
    expect(screen.getByText('Fixes · fix:3')).toBeTruthy()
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
