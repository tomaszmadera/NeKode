import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TEST_ID } from '../../lib/test-ids'
import { KanbanBoardStatus, type KanbanBoardStatusProps } from './KanbanBoardStatus'

afterEach(() => {
  cleanup()
})

function statusProps(overrides: Partial<KanbanBoardStatusProps> = {}): KanbanBoardStatusProps {
  return {
    phase: 'ready',
    error: null,
    sourceMissing: false,
    pluginUnavailable: false,
    canAddTask: true,
    onRetry: vi.fn(),
    onConfigure: vi.fn(),
    ...overrides,
  }
}

// Expected results: spec kanban-adapter-interface, Task board prototype
// amendment (NEKODE-277) rule 9.
describe('KanbanBoardStatus', () => {
  it('shows loading, empty, and nothing on a ready board without an error', () => {
    const { rerender, container } = render(
      <KanbanBoardStatus {...statusProps({ phase: 'loading' })} />,
    )
    expect(screen.getByTestId(TEST_ID.kanbanBoardLoading).getAttribute('role')).toBe('status')

    rerender(<KanbanBoardStatus {...statusProps({ phase: 'empty' })} />)
    expect(screen.getByRole('heading', { name: 'No tasks yet' })).toBeTruthy()
    expect(screen.getByTestId(TEST_ID.kanbanBoardEmpty).textContent).toContain('Click New task')

    rerender(<KanbanBoardStatus {...statusProps()} />)
    expect(container.textContent).toBe('')
  })

  it('does not point to New task on a board without a status for it', () => {
    render(<KanbanBoardStatus {...statusProps({ phase: 'empty', canAddTask: false })} />)
    expect(screen.getByRole('heading', { name: 'No tasks yet' })).toBeTruthy()
    expect(screen.getByTestId(TEST_ID.kanbanBoardEmpty).textContent).not.toContain('New task')
  })

  it('offers Configure when not configured and hides the validation message', () => {
    const props = statusProps({
      phase: 'not-configured',
      error: 'Project p1 has no task source',
    })
    render(<KanbanBoardStatus {...props} />)
    expect(screen.queryByTestId(TEST_ID.kanbanBoardError)).toBeNull()
    fireEvent.click(screen.getByTestId(TEST_ID.kanbanBoardConfigure))
    expect(props.onConfigure).toHaveBeenCalledTimes(1)
  })

  it('shows the typed error with Try again, and Use a local task list only for a missing task file', () => {
    const props = statusProps({
      phase: 'error',
      error: 'Task file is missing',
      sourceMissing: true,
      onUseLocalTaskList: vi.fn(() => Promise.resolve()),
    })
    const { rerender } = render(<KanbanBoardStatus {...props} />)
    expect(screen.getByTestId(TEST_ID.kanbanBoardError).textContent).toBe('Task file is missing')
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(props.onRetry).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByTestId(TEST_ID.kanbanBoardUseLocal))
    expect(props.onUseLocalTaskList).toHaveBeenCalledTimes(1)

    rerender(<KanbanBoardStatus {...props} error="Offline" sourceMissing={false} />)
    expect(screen.queryByTestId(TEST_ID.kanbanBoardUseLocal)).toBeNull()
    expect(screen.queryByTestId(TEST_ID.kanbanBoardConfigure)).toBeNull()
  })

  it('offers the settings of the source when its plugin is unavailable', () => {
    const props = statusProps({
      phase: 'error',
      error: 'Kanban plugin "Plane" is disabled. Enable it in Settings > Plugins.',
      pluginUnavailable: true,
    })
    render(<KanbanBoardStatus {...props} />)
    fireEvent.click(screen.getByRole('button', { name: 'Open Work items settings' }))
    expect(props.onConfigure).toHaveBeenCalledTimes(1)
  })

  it('offers Try again beside the error of a failed refresh over kept tasks', () => {
    const props = statusProps({ error: 'Offline' })
    render(<KanbanBoardStatus {...props} />)
    expect(screen.getByRole('alert').textContent).toBe('Offline')
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(props.onRetry).toHaveBeenCalledTimes(1)
  })
})
