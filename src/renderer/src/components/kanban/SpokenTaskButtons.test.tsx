import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { TEST_ID } from '../../lib/test-ids'
import { useTaskProgressDisclosure } from '../task-progress/useTaskProgressPanel'
import { AddTaskGroup, type SpokenTaskControl } from './SpokenTaskButtons'

// Expected results: spec kanban-ai-dictation, "Task from the toolbar
// microphone", rule 3, and `task-board.escape-order`.

afterEach(cleanup)

function Toolbar({ control }: { control: SpokenTaskControl }): React.JSX.Element {
  const { buttonRef, panelRef, isOpen, toggle } = useTaskProgressDisclosure()
  return (
    <>
      <AddTaskGroup newTask={null} control={control} />
      <button ref={buttonRef} type="button" onClick={toggle}>
        Task progress
      </button>
      {isOpen ? <section ref={panelRef} aria-label="Panel" /> : null}
    </>
  )
}

it('cancels on Escape and leaves an open Task progress panel open', () => {
  const cancel = vi.fn()
  const control = { phase: 'recording', seconds: 65, off: null, toggle: vi.fn(), cancel } as const
  render(<Toolbar control={control} />)
  fireEvent.click(screen.getByText('Task progress'))
  const voice = screen.getByTestId(TEST_ID.kanbanSpokenTask)
  expect(voice.textContent).toBe('1:05')
  fireEvent.keyDown(voice, { key: 'Escape' })
  expect(cancel).toHaveBeenCalledOnce()
  expect(screen.getByLabelText('Panel')).toBeTruthy()
  fireEvent.keyDown(document.body, { key: 'Escape' })
  expect(screen.queryByLabelText('Panel')).toBeNull()
})

it('separates the buttons and shows a running task as work, not as an inactive button', () => {
  const control = { seconds: 0, off: null, toggle: vi.fn(), cancel: vi.fn() }
  const group = (phase: SpokenTaskControl['phase'], off: string | null = null) => (
    <AddTaskGroup
      newTask={<button type="button">New task</button>}
      control={{ ...control, phase, off }}
    />
  )
  const { container, rerender } = render(group('idle', 'No profile'))
  const voice = () => screen.getByTestId(TEST_ID.kanbanSpokenTask)
  const dividers = () => container.querySelectorAll('span.w-px.bg-edge').length
  expect(dividers()).toBe(1)
  expect(voice().className).toContain('aria-disabled:!cursor-not-allowed')
  rerender(group('adding'))
  expect(dividers()).toBe(2)
  expect(voice().className).toContain('!cursor-progress')
  expect(voice().className).toContain('text-ink-secondary')
  expect(voice().className).not.toContain('text-ink-disabled')
  expect(screen.getByTestId(TEST_ID.kanbanSpokenTaskCancel).className).toContain(
    'aria-disabled:!cursor-not-allowed',
  )
})
