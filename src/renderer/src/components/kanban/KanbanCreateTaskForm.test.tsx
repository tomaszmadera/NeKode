import type { DictationResult } from '@shared/contracts/dictation-contract'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DesktopDictationControl } from '../../hooks/useDesktopDictation'
import type { UseDictationReturn } from '../../hooks/useDictation'
import { installDictationHotkey } from '../../lib/dictation/hotkey'
import { TEST_ID } from '../../lib/test-ids'
import { createAppApiStub } from '../../test/app-api-stub'
import { dictationControl } from '../../test/dictation-control-stub'
import { kanbanBoardFixture } from '../../test/kanban-fixtures'
import { KanbanCreateTaskForm, type KanbanCreateTaskFormProps } from './KanbanCreateTaskForm'
import type { NewTaskDraft } from './kanban-board-logic'

afterEach(() => {
  cleanup()
})

const EMPTY_DRAFT: NewTaskDraft = { stateRef: '', title: '', description: '', priority: null }

function renderForm(overrides: Partial<KanbanCreateTaskFormProps> = {}): KanbanCreateTaskFormProps {
  const props: KanbanCreateTaskFormProps = {
    app: createAppApiStub(),
    projectId: 'project-1',
    states: kanbanBoardFixture.states,
    draft: EMPTY_DRAFT,
    busy: false,
    error: null,
    onChange: vi.fn(),
    onSubmit: vi.fn(),
    onKeep: vi.fn(),
    onCancel: vi.fn(),
    onNotice: vi.fn(),
    ...overrides,
  }
  render(<KanbanCreateTaskForm {...props} />)
  return props
}

describe('KanbanCreateTaskForm', () => {
  it('lists states in adapter order with a blank first option and edits each draft field', () => {
    const props = renderForm()
    const status = screen.getByTestId(TEST_ID.kanbanNewTaskStatus) as HTMLSelectElement
    expect([...status.options].map((option) => option.value)).toEqual(['', 's1', 's2', 's3'])
    expect([...status.options].map((option) => option.textContent)).toEqual([
      ' ',
      'Backlog',
      'In Progress',
      'Done',
    ])

    fireEvent.change(status, { target: { value: 's3' } })
    expect(props.onChange).toHaveBeenLastCalledWith({ ...EMPTY_DRAFT, stateRef: 's3' })
    fireEvent.change(screen.getByTestId(TEST_ID.kanbanNewTaskPriority), {
      target: { value: 'high' },
    })
    expect(props.onChange).toHaveBeenLastCalledWith({ ...EMPTY_DRAFT, priority: 'high' })
    fireEvent.change(screen.getByTestId(TEST_ID.kanbanNewTaskTitle), { target: { value: 'T' } })
    expect(props.onChange).toHaveBeenLastCalledWith({ ...EMPTY_DRAFT, title: 'T' })
    fireEvent.change(screen.getByTestId(TEST_ID.kanbanNewTaskDescription), {
      target: { value: 'D' },
    })
    expect(props.onChange).toHaveBeenLastCalledWith({ ...EMPTY_DRAFT, description: 'D' })
  })

  it('enables Create only for a title and a state, and submits through onSubmit', () => {
    renderForm()
    expect((screen.getByTestId(TEST_ID.kanbanNewTaskCreate) as HTMLButtonElement).disabled).toBe(
      true,
    )
    cleanup()

    const props = renderForm({ draft: { ...EMPTY_DRAFT, stateRef: 'Backlog', title: 'New' } })
    const create = screen.getByTestId(TEST_ID.kanbanNewTaskCreate) as HTMLButtonElement
    expect(create.disabled).toBe(false)
    fireEvent.click(create)
    expect(props.onSubmit).toHaveBeenCalledTimes(1)
  })

  it('keeps the draft on Escape, discards it on Cancel, and shows the create error', () => {
    const props = renderForm({ error: 'Could not create the task.' })
    expect(screen.getByTestId(TEST_ID.kanbanNewTaskError).textContent).toBe(
      'Could not create the task.',
    )
    fireEvent.keyDown(screen.getByTestId(TEST_ID.kanbanNewTaskTitle), { key: 'Escape' })
    fireEvent.click(screen.getByTestId(TEST_ID.kanbanNewTaskCancel))
    expect(props.onKeep).toHaveBeenCalledTimes(1)
    expect(props.onCancel).toHaveBeenCalledTimes(1)
  })

  // NEKODE-277 rule 5.
  it('orders Status, Priority, Parent and says why Create is inactive without a title', () => {
    renderForm({ parentOptions: kanbanBoardFixture.items })
    const form = screen.getByTestId(TEST_ID.kanbanNewTaskForm)
    expect([...form.querySelectorAll('select')].map((select) => select.dataset.testid)).toEqual([
      TEST_ID.kanbanNewTaskStatus,
      TEST_ID.kanbanNewTaskPriority,
      TEST_ID.kanbanNewTaskParent,
    ])
    expect(screen.getByLabelText('Title').getAttribute('aria-required')).toBe('true')
    expect(screen.getByText('(required)')).toBeTruthy()
    expect(screen.getByTestId(TEST_ID.kanbanNewTaskCreate).title).toBe('Enter a title first.')
  })

  it('ignores Escape and disables Cancel and Create while busy', () => {
    const props = renderForm({
      busy: true,
      draft: { ...EMPTY_DRAFT, stateRef: 'Backlog', title: 'New' },
    })
    fireEvent.keyDown(screen.getByTestId(TEST_ID.kanbanNewTaskTitle), { key: 'Escape' })
    expect(props.onKeep).not.toHaveBeenCalled()
    expect((screen.getByTestId(TEST_ID.kanbanNewTaskCancel) as HTMLButtonElement).disabled).toBe(
      true,
    )
    expect((screen.getByTestId(TEST_ID.kanbanNewTaskCreate) as HTMLButtonElement).disabled).toBe(
      true,
    )
  })
})

// Expected results: spec dictation-hotkey Behaviour 5-9 and AC4-AC7.

const RECORDING: Partial<UseDictationReturn> = {
  state: 'recording',
  destination: { kind: 'kanban-task' },
  isRecording: true,
  isBusy: true,
}

function take(text: string, overrides: Partial<DictationResult> = {}): DictationResult {
  return {
    sessionId: 'take-1',
    chatId: '',
    destination: { kind: 'kanban-task' },
    outcome: 'success',
    text,
    warning: null,
    error: null,
    retryable: false,
    ...overrides,
  }
}

const VALID: NewTaskDraft = { ...EMPTY_DRAFT, stateRef: 's1', title: 'Fix login' }

describe('KanbanCreateTaskForm dictation and Ctrl+Enter', () => {
  function setup(draft: NewTaskDraft, control = dictationControl()) {
    const props: KanbanCreateTaskFormProps = {
      app: createAppApiStub(),
      projectId: 'project-1',
      states: kanbanBoardFixture.states,
      draft,
      busy: false,
      error: null,
      onChange: vi.fn(),
      onSubmit: vi.fn(),
      onKeep: vi.fn(),
      onCancel: vi.fn(),
      onNotice: vi.fn(),
      dictation: control,
    }
    const view = render(<KanbanCreateTaskForm {...props} />)
    const rerender = (next: Partial<UseDictationReturn>) => {
      props.dictation = { ...control, ...next }
      view.rerender(<KanbanCreateTaskForm {...props} />)
    }
    return { props, view, control, rerender }
  }

  it('starts a kanban-task take from the button and from F8, and stops it with F8', async () => {
    const remove = installDictationHotkey(window)
    try {
      const { control, rerender } = setup(VALID)
      await act(async () => fireEvent.click(screen.getByTestId(TEST_ID.kanbanNewTaskDictation)))
      expect(control.start).toHaveBeenCalledExactlyOnceWith({ kind: 'kanban-task' })
      rerender({ ...RECORDING, durationSeconds: 2 })
      expect(screen.getByTestId(TEST_ID.kanbanNewTaskDictation).textContent).toBe(
        'Recording (2s)...',
      )
      screen.getByTestId(TEST_ID.kanbanNewTaskTitle).focus()
      await act(async () => {
        fireEvent.keyDown(screen.getByTestId(TEST_ID.kanbanNewTaskTitle), { key: 'F8' })
      })
      expect(control.stop).toHaveBeenCalledOnce()
    } finally {
      remove()
    }
  })

  it('appends a transcript to the remembered field with one separating space', async () => {
    const { props, rerender } = setup(VALID)
    fireEvent.focus(screen.getByTestId(TEST_ID.kanbanNewTaskDescription))
    await act(async () => fireEvent.click(screen.getByTestId(TEST_ID.kanbanNewTaskDictation)))
    rerender(RECORDING)
    // Focus moves after the take started: the remembered field still wins.
    fireEvent.focus(screen.getByTestId(TEST_ID.kanbanNewTaskTitle))
    rerender({ state: 'idle', isRecording: false, isBusy: false, result: take('it works') })
    expect(props.onChange).toHaveBeenLastCalledWith({ ...VALID, description: 'it works' })

    cleanup()
    const second = setup({ ...VALID, title: 'Fix login' })
    await act(async () => fireEvent.click(screen.getByTestId(TEST_ID.kanbanNewTaskDictation)))
    second.rerender(RECORDING)
    second.rerender({ state: 'idle', isRecording: false, isBusy: false, result: take('page') })
    expect(second.props.onChange).toHaveBeenLastCalledWith({ ...VALID, title: 'Fix login page' })
  })

  it('inserts nothing for a take it did not start or a failed take, and shows its own error', async () => {
    const { props, rerender } = setup(VALID)
    // The controller keeps one result object until the next take replaces it.
    const foreign = take('foreign')
    rerender({ result: foreign })
    expect(props.onChange).not.toHaveBeenCalled()
    await act(async () => fireEvent.click(screen.getByTestId(TEST_ID.kanbanNewTaskDictation)))
    // The earlier result still shown when this take started is never its own.
    rerender({ result: foreign })
    expect(props.onChange).not.toHaveBeenCalled()
    rerender(RECORDING)
    rerender({
      state: 'error',
      isRecording: false,
      isBusy: false,
      result: take('', { sessionId: 'take-2', outcome: 'failed', error: 'timeout' }),
      error: 'Dictation timed out.',
    })
    expect(props.onChange).not.toHaveBeenCalled()
    expect(screen.getByTestId(TEST_ID.kanbanNewTaskDictationError).textContent).toBe(
      'Dictation timed out.',
    )
  })

  it('shows every failed start, and a form whose start returned no session never claims a later take', async () => {
    const failed = (): Partial<UseDictationReturn> => ({
      state: 'error',
      isBusy: false,
      result: take('', { sessionId: '', outcome: 'failed', error: 'unreachable' }),
      error: 'Dictation is unreachable.',
    })
    const a = setup(VALID)
    const dictate = () => screen.getByTestId(TEST_ID.kanbanNewTaskDictation)
    await act(async () => fireEvent.click(dictate()))
    a.rerender(failed())
    expect(screen.getByTestId(TEST_ID.kanbanNewTaskDictationError)).toBeTruthy()
    await act(async () => fireEvent.click(dictate()))
    // A second failure is a new result object with the same empty sessionId.
    a.rerender(failed())
    expect(screen.getByTestId(TEST_ID.kanbanNewTaskDictationError)).toBeTruthy()

    // A start that returns no session settles idle with no result, also when
    // no result was shown before the start (the identity check alone misses it).
    a.rerender({ state: 'idle', isBusy: false, result: null, error: null })
    await act(async () => fireEvent.click(dictate()))
    a.rerender({ state: 'preparing', isBusy: true, destination: { kind: 'kanban-task' } })
    a.rerender({ state: 'idle', isBusy: false, result: null, error: null })
    // Another form's take: this form neither shows it as its own nor inserts it.
    a.rerender(RECORDING)
    expect(dictate().textContent).toBe('Dictation')
    expect(dictate().getAttribute('aria-disabled')).toBe('true')
    a.rerender({ state: 'idle', isRecording: false, isBusy: false, result: take('B text') })
    expect(a.props.onChange).not.toHaveBeenCalled()
  })

  it('disables Create and Ctrl+Enter during its own take; Escape cancels only the take', async () => {
    const { props, control, rerender } = setup(VALID)
    await act(async () => fireEvent.click(screen.getByTestId(TEST_ID.kanbanNewTaskDictation)))
    rerender(RECORDING)
    const create = screen.getByTestId(TEST_ID.kanbanNewTaskCreate) as HTMLButtonElement
    expect(create.disabled).toBe(true)
    expect(create.title).toBe('Finish the dictation first.')
    fireEvent.keyDown(screen.getByTestId(TEST_ID.kanbanNewTaskDescription), {
      key: 'Enter',
      ctrlKey: true,
    })
    expect(props.onSubmit).not.toHaveBeenCalled()
    fireEvent.keyDown(screen.getByTestId(TEST_ID.kanbanNewTaskTitle), { key: 'Escape' })
    expect(control.cancel).toHaveBeenCalledOnce()
    expect(props.onKeep).not.toHaveBeenCalled()
  })

  it('cancels its own busy take on unmount, and not a take owned by another surface', async () => {
    const own = setup(VALID)
    await act(async () => fireEvent.click(screen.getByTestId(TEST_ID.kanbanNewTaskDictation)))
    own.rerender(RECORDING)
    own.view.unmount()
    expect(own.control.cancel).toHaveBeenCalledOnce()

    const other = setup(
      VALID,
      dictationControl({
        state: 'recording',
        destination: { kind: 'chat', chatId: 'c' },
        isRecording: true,
        isBusy: true,
      }),
    )
    expect(screen.getByTestId(TEST_ID.kanbanNewTaskDictation).getAttribute('aria-disabled')).toBe(
      'true',
    )
    other.view.unmount()
    expect(other.control.cancel).not.toHaveBeenCalled()
  })

  it('submits on Ctrl+Enter from any field without a newline, and ignores it when Create is disabled', () => {
    const { props } = setup(VALID)
    for (const id of [
      TEST_ID.kanbanNewTaskTitle,
      TEST_ID.kanbanNewTaskDescription,
      TEST_ID.kanbanNewTaskStatus,
      TEST_ID.kanbanNewTaskPriority,
    ]) {
      const event = new KeyboardEvent('keydown', {
        key: 'Enter',
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      })
      screen.getByTestId(id).dispatchEvent(event)
      expect(event.defaultPrevented).toBe(true)
    }
    expect(props.onSubmit).toHaveBeenCalledTimes(4)
    fireEvent.keyDown(screen.getByTestId(TEST_ID.kanbanNewTaskTitle), {
      key: 'Enter',
      ctrlKey: true,
      altKey: true,
    })
    expect(props.onSubmit).toHaveBeenCalledTimes(4)

    cleanup()
    const empty = setup({ ...VALID, title: ' ' })
    fireEvent.keyDown(screen.getByTestId(TEST_ID.kanbanNewTaskDescription), {
      key: 'Enter',
      ctrlKey: true,
    })
    expect(empty.props.onSubmit).not.toHaveBeenCalled()
  })

  it('desktop method focuses the remembered field with the caret at the end before the shortcut', async () => {
    const order: string[] = []
    const desktop: DesktopDictationControl = {
      selected: true,
      disabledReason: null,
      busy: false,
      error: null,
      activate: vi.fn(async () => {
        const active = document.activeElement as HTMLTextAreaElement
        order.push(`${active.dataset.testid}:${active.selectionStart}`)
      }),
    }
    render(
      <KanbanCreateTaskForm
        app={createAppApiStub()}
        projectId="project-1"
        states={kanbanBoardFixture.states}
        draft={{ ...VALID, description: 'abc' }}
        busy={false}
        error={null}
        onChange={vi.fn()}
        onSubmit={vi.fn()}
        onKeep={vi.fn()}
        onCancel={vi.fn()}
        onNotice={vi.fn()}
        dictation={dictationControl()}
        desktopDictation={desktop}
      />,
    )
    fireEvent.focus(screen.getByTestId(TEST_ID.kanbanNewTaskDescription))
    await act(async () => fireEvent.click(screen.getByTestId(TEST_ID.kanbanNewTaskDictation)))
    expect(order).toEqual([`${TEST_ID.kanbanNewTaskDescription}:3`])
  })
})

// Subtasks amendment (NEKODE-212) rule 14: a labelled Parent select with
// `None` first, only for a source with subtasks.
describe('KanbanCreateTaskForm Parent select', () => {
  it('lists None and the given items as `<ref> <title>`, and sets or clears the parent', () => {
    const items = kanbanBoardFixture.items
    const props = renderForm({
      parentOptions: items,
      draft: { ...EMPTY_DRAFT, parentId: 'id-NK-3' },
    })
    const parent = screen.getByLabelText('Parent') as HTMLSelectElement
    expect(parent.value).toBe('id-NK-3')
    expect([...parent.options].map((option) => option.textContent)).toEqual([
      'None',
      'NK-1 First task',
      'NK-3 Third task',
      'NK-2 Second task',
    ])
    fireEvent.change(parent, { target: { value: 'id-NK-1' } })
    expect(props.onChange).toHaveBeenLastCalledWith({ ...EMPTY_DRAFT, parentId: 'id-NK-1' })
    fireEvent.change(parent, { target: { value: '' } })
    const cleared = vi.mocked(props.onChange).mock.lastCall?.[0]
    expect(cleared?.parentId).toBeUndefined()
  })

  it('has no Parent select without the capability', () => {
    renderForm()
    expect(screen.queryByTestId(TEST_ID.kanbanNewTaskParent)).toBeNull()
  })
})
