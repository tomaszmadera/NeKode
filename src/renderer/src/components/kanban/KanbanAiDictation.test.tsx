import type { DictationResult } from '@shared/contracts/dictation-contract'
import type { AiConsumerState } from '@shared/ipc-contract'
import { AI_CONSUMERS } from '@shared/ipc-contract'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DesktopDictationControl } from '../../hooks/useDesktopDictation'
import type { UseDictationReturn } from '../../hooks/useDictation'
import { installDictationHotkey } from '../../lib/dictation/hotkey'
import { TEST_ID } from '../../lib/test-ids'
import { createAppApiStub } from '../../test/app-api-stub'
import { dictationControl } from '../../test/dictation-control-stub'
import { kanbanBoardFixture } from '../../test/kanban-fixtures'
import { KanbanBoard } from './KanbanBoard'
import { KanbanCreateTaskForm, type KanbanCreateTaskFormProps } from './KanbanCreateTaskForm'
import type { NewTaskDraft } from './kanban-board-logic'

// Expected results: spec kanban-ai-dictation rules 1-11 and its failure list.

afterEach(cleanup)

const DRAFT: NewTaskDraft = {
  stateRef: 's1',
  title: 'Old title',
  description: 'Old text',
  priority: 'high',
  parentId: 'parent-1',
}
const RECORDING: Partial<UseDictationReturn> = {
  state: 'recording',
  destination: { kind: 'kanban-task-ai' },
  isRecording: true,
  isBusy: true,
}
const PREPARING: Partial<UseDictationReturn> = {
  ...RECORDING,
  state: 'preparing',
  isRecording: false,
}
const ANSWER = '{"title":"New title","description":"New text"}'

function consumer(profileId: string | null): AiConsumerState[] {
  return [
    {
      consumer: AI_CONSUMERS[0],
      profileId,
      profileName: profileId,
      source: profileId === null ? 'none' : 'app-default',
    },
  ]
}

function take(overrides: Partial<DictationResult> = {}): DictationResult {
  return {
    sessionId: 'take-1',
    chatId: '',
    destination: { kind: 'kanban-task-ai' },
    outcome: 'success',
    text: 'spoken words',
    warning: null,
    error: null,
    retryable: false,
    ...overrides,
  }
}

const button = (id: string) => screen.getByTestId(id) as HTMLButtonElement
const ai = () => button(TEST_ID.kanbanNewTaskAiDictation)
const plain = () => button(TEST_ID.kanbanNewTaskDictation)
const form = () => screen.getByTestId(TEST_ID.kanbanNewTaskForm)
const title = () => screen.getByTestId(TEST_ID.kanbanNewTaskTitle) as HTMLInputElement
const description = () =>
  screen.getByTestId(TEST_ID.kanbanNewTaskDescription) as HTMLTextAreaElement

function desktopShortcut(): DesktopDictationControl {
  return {
    selected: true,
    disabledReason: null,
    busy: false,
    error: null,
    activate: vi.fn(async () => {}),
  } as unknown as DesktopDictationControl
}

async function setup(
  options: { profileId?: string | null; desktop?: DesktopDictationControl } = {},
) {
  const app = createAppApiStub()
  vi.mocked(app.ai.consumersList).mockResolvedValue(
    consumer(options.profileId === undefined ? 'p1' : options.profileId),
  )
  let finish: { resolve: (text: string) => void; reject: (cause: unknown) => void } | undefined
  vi.mocked(app.ai.run).mockImplementation(
    () =>
      new Promise((resolve, reject) => {
        finish = { resolve: (text) => resolve({ text }), reject }
      }),
  )
  const control = dictationControl()
  const props: KanbanCreateTaskFormProps = {
    app,
    projectId: 'project-1',
    states: kanbanBoardFixture.states,
    draft: DRAFT,
    busy: false,
    error: null,
    onChange: vi.fn((next: NewTaskDraft) => {
      props.draft = next
      view.rerender(<KanbanCreateTaskForm {...props} />)
    }),
    onSubmit: vi.fn(),
    onKeep: vi.fn(),
    onCancel: vi.fn(),
    onNotice: vi.fn(),
    dictation: control,
    desktopDictation: options.desktop,
  }
  const view = render(<KanbanCreateTaskForm {...props} />)
  await act(async () => {})
  const rerender = async (next: Partial<UseDictationReturn>) => {
    await act(async () => {
      props.dictation = { ...control, ...next }
      view.rerender(<KanbanCreateTaskForm {...props} />)
    })
  }
  const record = async () => {
    await act(async () => fireEvent.click(ai()))
    await rerender(RECORDING)
  }
  const speak = async (result = take()) => {
    await record()
    await rerender({ state: 'idle', isRecording: false, isBusy: false, result })
  }
  return {
    app,
    control,
    props,
    view,
    rerender,
    record,
    speak,
    answer: (text: string) => act(async () => finish?.resolve(text)),
    fail: (cause: unknown) => act(async () => finish?.reject(cause)),
  }
}

describe('AI Dictation availability', () => {
  it('is disabled with the reason without an AI profile, and follows a settings change', async () => {
    const h = await setup({ profileId: null })
    expect(ai().disabled).toBe(true)
    expect(ai().title).toContain('No AI profile is selected')
    expect(button(TEST_ID.kanbanNewTaskDictation).disabled).toBe(false)
    vi.mocked(h.app.ai.consumersList).mockResolvedValue(consumer('p1'))
    await act(async () => {
      fireEvent.pointerEnter(screen.getByTestId(TEST_ID.kanbanNewTaskForm))
    })
    await waitFor(() => expect(ai().disabled).toBe(false))
    expect(h.app.ai.consumersList).toHaveBeenCalledWith('project-1')
  })

  it('is disabled with the reason for the OpenWhispr desktop shortcut', async () => {
    await setup({ desktop: desktopShortcut() })
    expect(ai().disabled).toBe(true)
    expect(ai().title).toContain('OpenWhispr')
  })

  it('is inactive while another surface records, and a click says where', async () => {
    const h = await setup()
    await h.rerender({ ...RECORDING, destination: { kind: 'chat', chatId: 'c' } })
    const reason = 'Dictation is active in a chat. Finish it first.'
    for (const control of [ai(), plain()]) {
      expect(control.getAttribute('aria-disabled')).toBe('true')
      expect(control.title).toBe(reason)
      fireEvent.click(control)
      expect(h.props.onNotice).toHaveBeenLastCalledWith(reason)
    }
    expect(h.props.onNotice).toHaveBeenCalledTimes(2)
    expect(h.control.start).not.toHaveBeenCalled()
  })

  it("names a new task as the place of this form's own plain take", async () => {
    const h = await setup()
    await act(async () => fireEvent.click(button(TEST_ID.kanbanNewTaskDictation)))
    await h.rerender({ ...RECORDING, destination: { kind: 'kanban-task' } })
    expect(ai().getAttribute('aria-disabled')).toBe('true')
    expect(ai().title).toBe('Dictation is active in the New task form. Finish it first.')
  })

  it('keeps the dictation to itself during the AI run, so no other one starts', async () => {
    const h = await setup()
    const release = vi.fn()
    const hold = vi.fn(() => release)
    await h.record()
    await h.rerender({ state: 'idle', isRecording: false, isBusy: false, result: take(), hold })
    expect(hold).toHaveBeenCalledExactlyOnceWith('new-task')
    expect(release).not.toHaveBeenCalled()
    await h.answer(ANSWER)
    expect(release).toHaveBeenCalledOnce()
  })

  it('is disabled with the reason while the form creates the item', async () => {
    const h = await setup()
    h.props.busy = true
    await h.rerender({})
    expect(ai().disabled).toBe(true)
    expect(ai().title).toBe('The task is being created.')
    expect(plain().disabled).toBe(true)
    expect(plain().title).toBe('The task is being created.')
  })

  it('gives plain Dictation the creating reason with the OpenWhispr desktop shortcut too', async () => {
    const h = await setup({ desktop: desktopShortcut() })
    h.props.busy = true
    await h.rerender({})
    expect(plain().disabled).toBe(true)
    expect(plain().title).toBe('The task is being created.')
  })
})

describe('AI Dictation run', () => {
  it('replaces the title and description only, and Undo restores both', async () => {
    const h = await setup()
    await h.speak()
    expect(h.control.start).toHaveBeenCalledExactlyOnceWith({ kind: 'kanban-task-ai' })
    const [consumerId, projectId, prompt] = vi.mocked(h.app.ai.run).mock.calls[0]
    expect([consumerId, projectId]).toEqual(['kanban-ai-dictation', 'project-1'])
    expect(prompt).toContain(
      '{"currentTitle":"Old title","currentDescription":"Old text","transcript":"spoken words"}',
    )
    await h.answer(ANSWER)
    expect(h.props.draft).toMatchObject({ ...DRAFT, title: 'New title', description: 'New text' })
    expect(h.props.onSubmit).not.toHaveBeenCalled()

    fireEvent.click(button(TEST_ID.kanbanNewTaskAiUndo))
    expect(h.props.draft).toEqual(DRAFT)
    expect(screen.queryByTestId(TEST_ID.kanbanNewTaskAiUndo)).toBeNull()
  })

  it('sends the stored instruction', async () => {
    const h = await setup()
    vi.mocked(h.app.state.get).mockResolvedValue('Write like a pirate.')
    await h.speak()
    expect(vi.mocked(h.app.ai.run).mock.calls[0][2]).toMatch(/^Write like a pirate\.\n/)
  })

  it('locks the text fields and Create while the AI works', async () => {
    const h = await setup()
    await h.speak()
    expect([title().readOnly, description().readOnly]).toEqual([true, true])
    expect(button(TEST_ID.kanbanNewTaskCreate).disabled).toBe(true)
    expect(plain().disabled).toBe(true)
    expect(plain().title).toBe('AI is filling in the title and description.')
    expect(ai().getAttribute('aria-busy')).toBe('true')
    fireEvent.keyDown(title(), { key: 'Enter', ctrlKey: true })
    expect(h.props.onSubmit).not.toHaveBeenCalled()
    await h.answer(ANSWER)
    expect([title().readOnly, description().readOnly]).toEqual([false, false])
    expect(button(TEST_ID.kanbanNewTaskCreate).disabled).toBe(false)
  })

  it('keeps a status chosen while the AI works', async () => {
    const h = await setup()
    await h.speak()
    fireEvent.change(screen.getByTestId(TEST_ID.kanbanNewTaskStatus), { target: { value: 's3' } })
    await h.answer(ANSWER)
    expect(h.props.draft).toMatchObject({ stateRef: 's3', title: 'New title' })
  })

  // Spec kanban-ai-dictation rule 9 as changed by NEKODE-277.
  it.each([
    ['plain Dictation', TEST_ID.kanbanNewTaskDictation, 'kanban-task'],
    ['AI Dictation', TEST_ID.kanbanNewTaskAiDictation, 'kanban-task-ai'],
  ] as const)(
    'keeps Undo through a cancelled take of %s, inactive with the reason meanwhile',
    async (_name, id, kind) => {
      const h = await setup()
      await h.speak()
      await h.answer(ANSWER)
      await act(async () => fireEvent.click(button(id)))
      await h.rerender({ ...RECORDING, destination: { kind } })
      const undo = button(TEST_ID.kanbanNewTaskAiUndo)
      expect(undo.getAttribute('aria-disabled')).toBe('true')
      expect(undo.title).toBe('Finish the dictation first.')
      fireEvent.click(undo)
      expect(h.props.onNotice).toHaveBeenCalledExactlyOnceWith('Finish the dictation first.')
      expect(title().value).toBe('New title')

      fireEvent.keyDown(title(), { key: 'Escape' })
      await h.rerender({
        state: 'cancelled',
        isRecording: false,
        isBusy: false,
        result: take({
          sessionId: 'take-2',
          destination: { kind },
          outcome: 'cancelled',
          text: '',
        }),
      })
      expect(undo.getAttribute('aria-disabled')).toBe('false')
      fireEvent.click(undo)
      expect([title().value, description().value]).toEqual(['Old title', 'Old text'])
    },
  )

  it('goes back one AI Dictation at a time to the own text, then Undo disappears', async () => {
    const h = await setup()
    await h.speak()
    await h.answer(ANSWER)
    await h.speak(take({ sessionId: 'take-2' }))
    await h.answer('{"title":"Second title","description":"Second text"}')
    expect([title().value, description().value]).toEqual(['Second title', 'Second text'])
    fireEvent.click(button(TEST_ID.kanbanNewTaskAiUndo))
    expect([title().value, description().value]).toEqual(['New title', 'New text'])
    fireEvent.click(button(TEST_ID.kanbanNewTaskAiUndo))
    expect([title().value, description().value]).toEqual(['Old title', 'Old text'])
    expect(screen.queryByTestId(TEST_ID.kanbanNewTaskAiUndo)).toBeNull()
  })

  it('adds text dictated after an AI Dictation to the text that Undo restores', async () => {
    const h = await setup()
    await h.speak()
    await h.answer(ANSWER)
    act(() => description().focus())
    await act(async () => fireEvent.click(plain()))
    await h.rerender({ ...RECORDING, destination: { kind: 'kanban-task' } })
    await h.rerender({
      state: 'idle',
      isRecording: false,
      isBusy: false,
      result: take({
        sessionId: 'plain-1',
        destination: { kind: 'kanban-task' },
        text: 'by voice',
      }),
    })
    expect(description().value).toBe('New text by voice')
    fireEvent.click(button(TEST_ID.kanbanNewTaskAiUndo))
    expect([title().value, description().value]).toEqual(['Old title', 'Old text by voice'])
  })

  it('returns the focus to its button when recording starts, and only from the form', async () => {
    const h = await setup()
    ai().focus()
    await act(async () => fireEvent.click(ai()))
    await h.rerender(PREPARING)
    expect(document.activeElement).toBe(form())
    await h.rerender(RECORDING)
    expect(document.activeElement).toBe(ai())

    await h.rerender(PREPARING)
    title().focus()
    await h.rerender(RECORDING)
    expect(document.activeElement).toBe(title())
  })

  it('ignores F8 during its own take', async () => {
    const remove = installDictationHotkey(window)
    try {
      const h = await setup()
      await h.record()
      title().focus()
      await act(async () => {
        fireEvent.keyDown(title(), { key: 'F8' })
      })
      expect(h.control.stop).not.toHaveBeenCalled()
      expect(h.control.start).toHaveBeenCalledOnce()
    } finally {
      remove()
    }
  })
})

describe('AI Dictation without a result', () => {
  it('Esc during the take cancels it without a run', async () => {
    const h = await setup()
    ai().focus()
    await act(async () => fireEvent.click(ai()))
    await h.rerender(PREPARING)
    expect(document.activeElement).toBe(form())
    fireEvent.keyDown(document.activeElement as Element, { key: 'Escape' })
    expect(h.control.cancel).toHaveBeenCalledOnce()
    expect(h.props.onCancel).not.toHaveBeenCalled()
    await h.rerender({
      state: 'cancelled',
      isRecording: false,
      isBusy: false,
      result: take({ outcome: 'cancelled', text: '' }),
    })
    expect(h.app.ai.run).not.toHaveBeenCalled()
  })

  it('Esc during the run cancels it, discards a late answer and offers the transcript', async () => {
    const h = await setup()
    act(() => description().focus())
    ai().focus()
    await h.speak()
    expect(document.activeElement).toBe(form())
    const requestId = vi.mocked(h.app.ai.run).mock.calls[0][3]
    fireEvent.keyDown(document.activeElement as Element, { key: 'Escape' })
    expect(h.app.ai.cancel).toHaveBeenCalledExactlyOnceWith(requestId)
    expect(h.props.onCancel).not.toHaveBeenCalled()
    await h.answer(ANSWER)
    expect(h.props.draft).toMatchObject(DRAFT)
    expect(screen.queryByTestId(TEST_ID.kanbanNewTaskAiDictationError)).toBeNull()

    fireEvent.click(button(TEST_ID.kanbanNewTaskAiInsert))
    expect(h.props.draft).toEqual({ ...DRAFT, description: 'Old text spoken words' })
    expect(screen.queryByTestId(TEST_ID.kanbanNewTaskAiInsert)).toBeNull()
  })

  it('an invalid answer or a failed run changes nothing, shows why and offers the transcript', async () => {
    const h = await setup()
    await h.speak()
    await h.answer('Sure! Here is your task.')
    expect(h.props.draft).toMatchObject(DRAFT)
    expect(screen.getByTestId(TEST_ID.kanbanNewTaskAiDictationError).textContent).toContain(
      'unexpected format',
    )
    expect(screen.getByTestId(TEST_ID.kanbanNewTaskAiInsert)).toBeTruthy()

    // A later run keeps the waiting transcript, inactive, and adds its own after it.
    await h.speak(take({ sessionId: 'take-2', text: 'and more' }))
    const insert = button(TEST_ID.kanbanNewTaskAiInsert)
    expect(insert.getAttribute('aria-disabled')).toBe('true')
    expect(insert.title).toBe('Finish the dictation first.')
    fireEvent.click(insert)
    expect(h.props.onNotice).toHaveBeenCalledExactlyOnceWith('Finish the dictation first.')
    await h.fail(new Error('boom'))
    expect(h.props.draft).toMatchObject(DRAFT)
    expect(screen.getByTestId(TEST_ID.kanbanNewTaskAiDictationError).textContent).toBe(
      'AI Dictation failed.',
    )
    fireEvent.click(insert)
    expect(title().value).toBe('Old title spoken words and more')
    expect(document.activeElement).toBe(title())
    expect(screen.queryByTestId(TEST_ID.kanbanNewTaskAiInsert)).toBeNull()
  })

  it('a transcript inserted after an AI Dictation is also in the text that Undo restores', async () => {
    const h = await setup()
    await h.speak()
    await h.answer(ANSWER)
    await h.speak(take({ sessionId: 'take-2', text: 'more' }))
    await h.fail(new Error('boom'))
    fireEvent.click(button(TEST_ID.kanbanNewTaskAiInsert))
    expect(title().value).toBe('New title more')
    fireEvent.click(button(TEST_ID.kanbanNewTaskAiUndo))
    expect(title().value).toBe('Old title more')
  })

  it('a take without speech starts no run', async () => {
    const h = await setup()
    await h.speak(take({ outcome: 'no-speech', text: '' }))
    expect(h.app.ai.run).not.toHaveBeenCalled()
    expect(title().readOnly).toBe(false)
  })

  it('closing the form cancels the run and discards its answer', async () => {
    const h = await setup()
    await h.speak()
    const requestId = vi.mocked(h.app.ai.run).mock.calls[0][3]
    h.view.unmount()
    expect(h.app.ai.cancel).toHaveBeenCalledExactlyOnceWith(requestId)
    await h.answer(ANSWER)
    expect(h.props.onChange).not.toHaveBeenCalled()
  })
})

describe('AI Dictation in a kept draft', () => {
  // Rule 9, `task-board.ai-undo`: the draft belongs to the board, not to the form.
  it('keeps Undo and Insert transcript through Escape and New task', async () => {
    const app = createAppApiStub()
    vi.mocked(app.kanban.listBoard).mockResolvedValue(kanbanBoardFixture)
    vi.mocked(app.ai.consumersList).mockResolvedValue(consumer('p1'))
    vi.mocked(app.ai.run)
      .mockResolvedValueOnce({ text: ANSWER })
      .mockRejectedValueOnce(new Error('boom'))
    const control = dictationControl()
    const board = (next: Partial<UseDictationReturn> = {}) => (
      <KanbanBoard
        app={app}
        projectId="project-1"
        onConfigure={vi.fn()}
        dictation={{ ...control, ...next }}
      />
    )
    const view = render(board())
    await screen.findByTestId(TEST_ID.kanbanList)
    const speak = async (result: DictationResult) => {
      act(() => title().focus())
      await waitFor(() => expect(ai().disabled).toBe(false))
      await act(async () => fireEvent.click(ai()))
      await act(async () => view.rerender(board(RECORDING)))
      await act(async () => view.rerender(board({ result })))
    }
    await act(async () => fireEvent.click(button(TEST_ID.kanbanNewTask)))
    fireEvent.change(title(), { target: { value: 'Own title' } })
    await speak(take())
    expect([title().value, description().value]).toEqual(['New title', 'New text'])
    await speak(take({ sessionId: 'take-2', text: 'more' }))
    expect(button(TEST_ID.kanbanNewTaskAiInsert)).toBeTruthy()

    fireEvent.keyDown(title(), { key: 'Escape' })
    expect(screen.queryByTestId(TEST_ID.kanbanNewTaskForm)).toBeNull()
    await act(async () => fireEvent.click(button(TEST_ID.kanbanNewTask)))
    expect([title().value, description().value]).toEqual(['New title', 'New text'])
    fireEvent.click(button(TEST_ID.kanbanNewTaskAiInsert))
    expect(title().value).toBe('New title more')
    expect(screen.queryByTestId(TEST_ID.kanbanNewTaskAiInsert)).toBeNull()
    fireEvent.click(button(TEST_ID.kanbanNewTaskAiUndo))
    expect([title().value, description().value]).toEqual(['Own title more', ''])
    expect(screen.queryByTestId(TEST_ID.kanbanNewTaskAiUndo)).toBeNull()
    expect(app.ai.run).toHaveBeenCalledTimes(2)
  })
})
