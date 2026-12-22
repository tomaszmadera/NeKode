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
    onCancel: vi.fn(),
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

  it('is disabled while another surface records', async () => {
    const h = await setup()
    await h.rerender({ ...RECORDING, destination: { kind: 'chat', chatId: 'c' } })
    expect(ai().disabled).toBe(true)
    expect(ai().title).toBe('Dictation is active in a chat.')
  })

  it("names a new task as the place of this form's own plain take", async () => {
    const h = await setup()
    await act(async () => fireEvent.click(button(TEST_ID.kanbanNewTaskDictation)))
    await h.rerender({ ...RECORDING, destination: { kind: 'kanban-task' } })
    expect(ai().disabled).toBe(true)
    expect(ai().title).toBe('Dictation is active in a new task.')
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
    expect(h.props.draft).toEqual({ ...DRAFT, title: 'New title', description: 'New text' })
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

  it('withdraws Undo when plain Dictation starts', async () => {
    const h = await setup()
    await h.speak()
    await h.answer(ANSWER)
    await act(async () => fireEvent.click(button(TEST_ID.kanbanNewTaskDictation)))
    expect(h.control.start).toHaveBeenLastCalledWith({ kind: 'kanban-task' })
    expect(screen.queryByTestId(TEST_ID.kanbanNewTaskAiUndo)).toBeNull()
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
    expect(h.props.draft).toEqual(DRAFT)
    expect(screen.queryByTestId(TEST_ID.kanbanNewTaskAiDictationError)).toBeNull()

    fireEvent.click(button(TEST_ID.kanbanNewTaskAiInsert))
    expect(h.props.draft).toEqual({ ...DRAFT, description: 'Old text spoken words' })
    expect(screen.queryByTestId(TEST_ID.kanbanNewTaskAiInsert)).toBeNull()
  })

  it('an invalid answer or a failed run changes nothing, shows why and offers the transcript', async () => {
    const h = await setup()
    await h.speak()
    await h.answer('Sure! Here is your task.')
    expect(h.props.onChange).not.toHaveBeenCalled()
    expect(screen.getByTestId(TEST_ID.kanbanNewTaskAiDictationError).textContent).toContain(
      'unexpected format',
    )
    expect(screen.getByTestId(TEST_ID.kanbanNewTaskAiInsert)).toBeTruthy()

    await h.speak(take({ sessionId: 'take-2' }))
    expect(screen.queryByTestId(TEST_ID.kanbanNewTaskAiInsert)).toBeNull()
    await h.fail(new Error('boom'))
    expect(h.props.onChange).not.toHaveBeenCalled()
    expect(screen.getByTestId(TEST_ID.kanbanNewTaskAiDictationError).textContent).toBe(
      'AI Dictation failed.',
    )
    expect(screen.getByTestId(TEST_ID.kanbanNewTaskAiInsert)).toBeTruthy()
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
