import type { AppApi, ProjectInfo } from '@shared/ipc-contract'
import { AI_CONSUMERS } from '@shared/ipc-contract'
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createAppApiStub } from '../../test/app-api-stub'
import { dictationControl } from '../../test/dictation-control-stub'
import type { UseDictationReturn } from '../useDictation'
import { type UseSpokenTaskOptions, useSpokenTask } from './useSpokenTask'

// Expected results: spec kanban-ai-dictation, "Task from the toolbar
// microphone", rules 7 and 8. The whole path is in test/spoken-task.app.test.tsx.

afterEach(cleanup)

const demo: ProjectInfo = { id: 'p1', name: 'Demo', path: 'D:/demo', runtimeLabel: null }
const RECORDING: Partial<UseDictationReturn> = {
  state: 'recording',
  destination: { kind: 'kanban-task-ai' },
  isRecording: true,
  isBusy: true,
}
const DONE: Partial<UseDictationReturn> = {
  result: {
    sessionId: 's1',
    chatId: '',
    destination: { kind: 'kanban-task-ai' },
    outcome: 'success',
    text: 'spoken words',
    warning: null,
    error: null,
    retryable: false,
  },
}

async function recording() {
  const app: AppApi = createAppApiStub()
  vi.mocked(app.ai.consumersList).mockResolvedValue([
    { consumer: AI_CONSUMERS[0], profileId: 'a', profileName: 'A', source: 'app-default' },
  ])
  let answer: (text: string) => void = () => undefined
  vi.mocked(app.ai.run).mockImplementation(
    () =>
      new Promise((resolve) => {
        answer = (text) => resolve({ text })
      }),
  )
  const control = dictationControl()
  let options: UseSpokenTaskOptions = {
    app,
    dictation: control,
    desktopDictation: {
      selected: false,
      disabledReason: null,
      busy: false,
      error: null,
      activate: async () => {},
    },
    projects: [demo],
    boundProjectIds: new Set(['p1']),
    shownProjectId: 'p1',
    todo: { id: 'todo', name: 'Todo', group: 'unstarted', order: 1 },
    versions: {},
    settingsOpen: false,
    notify: vi.fn(),
    showNotification: vi.fn(async () => {}),
    reportError: vi.fn(),
    reloadBoard: vi.fn(),
    openBoard: vi.fn(),
  }
  const hook = renderHook((props: UseSpokenTaskOptions) => useSpokenTask(props), {
    initialProps: options,
  })
  const update = (patch: Partial<UseSpokenTaskOptions>) =>
    act(async () => {
      options = { ...options, ...patch }
      hook.rerender(options)
    })
  const dictate = (view: Partial<UseDictationReturn>) =>
    update({ dictation: { ...control, ...view } })
  await act(async () => {})
  await act(async () => hook.result.current.control.toggle())
  await dictate(RECORDING)
  expect(hook.result.current.control.phase).toBe('recording')
  return {
    app,
    control,
    hook,
    update,
    dictate,
    options: () => options,
    answer: () => act(async () => answer('{"title":"T","description":""}')),
  }
}

describe('useSpokenTask', () => {
  it('sends nothing after a saved change of the source that only touched a secret', async () => {
    const h = await recording()
    await h.dictate(DONE)
    await h.update({ versions: { p1: 1 } })
    await h.answer()
    expect(h.app.kanban.createItem).not.toHaveBeenCalled()
    expect(h.options().showNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        message: 'The task source of this project changed during the dictation.',
      }),
      expect.objectContaining({ label: 'Open in New task', note: 'Your words are kept.' }),
    )
  })

  it('drops the recording and the AI run of a removed project without a message', async () => {
    const first = await recording()
    await first.update({ projects: [] })
    expect(first.control.cancel).toHaveBeenCalledOnce()
    expect(first.hook.result.current.control.phase).toBe('idle')
    expect(first.options().showNotification).not.toHaveBeenCalled()

    const second = await recording()
    await second.dictate(DONE)
    await second.update({ projects: [] })
    expect(second.app.ai.cancel).toHaveBeenCalledOnce()
    await second.answer()
    expect(second.app.kanban.createItem).not.toHaveBeenCalled()
  })

  it('shows the transcript in the app notice when the notification itself fails', async () => {
    const h = await recording()
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    vi.mocked(h.options().showNotification).mockRejectedValue(new Error('ipc'))
    vi.mocked(h.app.ai.run).mockRejectedValue(new Error('no answer'))
    await h.dictate(DONE)
    expect(h.options().reportError).toHaveBeenCalledWith(
      'Task not added in Demo: no answer. Your words are kept. spoken words',
    )
  })

  it('exposes the dictation level subscription on the toolbar control', async () => {
    const h = await recording()
    expect(h.hook.result.current.control.subscribeLevel).toBe(h.control.subscribeLevel)
  })
})
