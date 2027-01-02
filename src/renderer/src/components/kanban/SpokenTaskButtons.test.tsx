import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { TEST_ID } from '../../lib/test-ids'
import { useTaskProgressDisclosure } from '../task-progress/useTaskProgressPanel'
import { AddTaskGroup, type SpokenTaskControl } from './SpokenTaskButtons'

// Expected results: spec kanban-ai-dictation, "Task from the toolbar
// microphone", rules 1 and 3, and `task-board.escape-order`.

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

it('shows a live audio level meter instead of a stop icon while recording and unsubscribes when idle', () => {
  let listener: ((level: number) => void) | null = null
  const unsubscribe = vi.fn()
  const subscribeLevel = vi.fn((next: (level: number) => void) => {
    listener = next
    return unsubscribe
  })
  const makeControl = (phase: SpokenTaskControl['phase']): SpokenTaskControl => ({
    phase,
    seconds: 12,
    off: null,
    subscribeLevel,
    toggle: vi.fn(),
    cancel: vi.fn(),
  })

  const { rerender, unmount } = render(
    <AddTaskGroup
      newTask={<button type="button">New task</button>}
      control={makeControl('idle')}
    />,
  )
  expect(screen.queryByTestId(TEST_ID.kanbanSpokenTaskLevel)).toBeNull()
  expect(subscribeLevel).not.toHaveBeenCalled()

  rerender(
    <AddTaskGroup
      newTask={<button type="button">New task</button>}
      control={makeControl('recording')}
    />,
  )
  const voice = screen.getByTestId(TEST_ID.kanbanSpokenTask)
  const meter = screen.getByTestId(TEST_ID.kanbanSpokenTaskLevel)
  expect(voice.querySelector('svg')).toBeNull()
  expect(meter.className).toContain('nk-dictation-level')
  expect(meter.children).toHaveLength(4)
  expect(subscribeLevel).toHaveBeenCalledOnce()

  act(() => listener?.(0.42))
  expect(meter.style.getPropertyValue('--dictation-level')).toBe('0.420')
  act(() => listener?.(4))
  expect(meter.style.getPropertyValue('--dictation-level')).toBe('1.000')
  act(() => listener?.(-0.5))
  expect(meter.style.getPropertyValue('--dictation-level')).toBe('0.000')
  act(() => listener?.(Number.NaN))
  expect(meter.style.getPropertyValue('--dictation-level')).toBe('0.000')

  rerender(
    <AddTaskGroup
      newTask={<button type="button">New task</button>}
      control={makeControl('writing')}
    />,
  )
  expect(screen.queryByTestId(TEST_ID.kanbanSpokenTaskLevel)).toBeNull()
  expect(unsubscribe).toHaveBeenCalledOnce()

  unmount()
})
