import type { DictationResult, SttProviderSummary } from '@shared/contracts/dictation-contract'
import type {
  AppNotification,
  NotificationsSnapshot,
} from '@shared/contracts/notifications-contract'
import type { AppApi, KanbanBoard, ProjectInfo, WorkItem } from '@shared/ipc-contract'
import { AI_CONSUMERS, APP_STATE_KEY, projectKanbanAdapterKey } from '@shared/ipc-contract'
import { AppError } from '@shared/ipc-error'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { App } from '../App'
import { pluginInfo } from '../components/plugins/plugin-test-fixtures'
import { TEST_ID, testIdFor } from '../lib/test-ids'
import { createAppApiStub } from './app-api-stub'
import { resetMockFitAddons } from './fit-addon-mock'
import { openProjectHome } from './open-project-home'
import { resetMockTerminals } from './xterm-mock'

// Expected results: spec kanban-ai-dictation, "Task from the toolbar
// microphone (NEKODE-277)", rules 1-9.

vi.mock('@xterm/xterm', () => import('./xterm-mock'))
vi.mock('@xterm/addon-fit', () => import('./fit-addon-mock'))
const mic = vi.hoisted(() => ({
  start: vi.fn(),
  stop: vi.fn(),
  discard: vi.fn(),
}))
vi.mock('../lib/dictation/recorder', () => ({
  RecordingFailure: class extends Error {},
  microphoneRecorder: { start: mic.start },
}))

const LONG = 'A very long name '.repeat(30).trim()
const demo: ProjectInfo = { id: 'p1', name: 'Demo', path: 'D:/demo', runtimeLabel: null }
const other: ProjectInfo = { id: 'p2', name: 'Other', path: 'D:/other', runtimeLabel: null }

function item(ref: string, title: string): WorkItem {
  return {
    ref,
    id: `id-${ref}`,
    title,
    description: null,
    stateId: 's-todo',
    stateName: 'Todo',
    stateGroup: 'unstarted',
    priority: null,
    assignee: null,
    url: null,
    updatedAt: null,
  }
}
const BACKLOG = { id: 's-back', name: 'Backlog', group: 'backlog', order: 1 } as const
const TODO = { id: 's-todo', name: 'Todo', group: 'unstarted', order: 2 } as const
const ANSWER = '{"title":"Spoken title","description":"Spoken text"}'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (cause: unknown) => void
  const promise = new Promise<T>((yes, no) => {
    resolve = yes
    reject = no
  })
  return { promise, resolve, reject }
}

const byId = (id: string) => screen.queryByTestId(id)
const voice = () => screen.getByTestId(TEST_ID.kanbanSpokenTask)
const cancel = () => screen.getByTestId(TEST_ID.kanbanSpokenTaskCancel)
const phase = () => voice().dataset.phase
const message = () =>
  [...document.querySelectorAll(`[data-testid="${TEST_ID.kanbanNotice}"]`)].map(
    (entry) => entry.querySelector('span')?.textContent,
  )
const click = (element: HTMLElement) => act(async () => void fireEvent.click(element))
const toastText = () =>
  [...document.querySelectorAll('.notification-toast')].map((entry) => ({
    title: entry.querySelector('.notification-title')?.textContent,
    message: entry.querySelector('.notification-message')?.textContent,
  }))

describe('task from the toolbar microphone', () => {
  let app: AppApi
  let board: KanbanBoard
  let adapters: Record<string, string>
  let configValues: Record<string, string>
  let emit: (patch?: Partial<DictationResult>) => Promise<void>
  let answer: ReturnType<typeof deferred<{ text: string }>>
  let created: ReturnType<typeof deferred<WorkItem>>
  let history: AppNotification[]

  beforeEach(() => {
    resetMockTerminals()
    resetMockFitAddons()
    mic.start.mockReset().mockResolvedValue({ stop: mic.stop, discard: mic.discard })
    mic.stop.mockReset().mockResolvedValue({ wav: new ArrayBuffer(8), noSpeech: false })
    mic.discard.mockReset()
    app = createAppApiStub()
    board = { states: [BACKLOG, TODO], items: [item('NK-1', 'First task')] }
    adapters = { p1: 'plane', p2: 'plane' }
    configValues = { workspace: 'one' }
    vi.mocked(app.projects.list).mockResolvedValue([demo, other])
    vi.mocked(app.kanban.listBoard).mockImplementation(async () => board)
    vi.mocked(app.state.get).mockImplementation(
      async (key) =>
        Object.entries(adapters).find(([id]) => key === projectKanbanAdapterKey(id))?.[1] ??
        (key === APP_STATE_KEY.selectedProjectId ? 'p1' : null),
    )
    vi.mocked(app.kanban.getConfig).mockImplementation(async (id) => ({
      adapterId: adapters[id] ?? null,
      values: configValues,
      secretKeys: [],
    }))
    vi.mocked(app.ai.consumersList).mockResolvedValue([
      { consumer: AI_CONSUMERS[0], profileId: 'a', profileName: 'A', source: 'app-default' },
    ])
    answer = deferred()
    vi.mocked(app.ai.run).mockImplementation(() => answer.promise)
    created = deferred()
    vi.mocked(app.kanban.createItem).mockImplementation(() => created.promise)
    let session = 0
    vi.mocked(app.dictation.start).mockImplementation(async () => {
      session += 1
      return { sessionId: `s${session}`, error: null }
    })
    vi.mocked(app.dictation.audio).mockResolvedValue(undefined)
    vi.mocked(app.dictation.cancel).mockResolvedValue(undefined)
    let listener: (result: DictationResult) => void = () => undefined
    vi.mocked(app.dictation.onResult).mockImplementation((callback) => {
      listener = callback
      return () => undefined
    })
    emit = (patch = {}) =>
      act(async () =>
        listener({
          sessionId: `s${session}`,
          chatId: '',
          destination: { kind: 'kanban-task-ai' },
          outcome: 'success',
          text: 'spoken words',
          warning: null,
          error: null,
          retryable: false,
          ...patch,
        }),
      )
    history = []
    let changed: (snapshot: NotificationsSnapshot) => void = () => undefined
    const push = (next: AppNotification[]) => {
      history = next
      changed({ notifications: next, unreadCount: next.filter((entry) => !entry.read).length })
    }
    vi.mocked(app.notifications.onChanged).mockImplementation((callback) => {
      changed = callback
      return () => undefined
    })
    vi.mocked(app.notifications.show).mockImplementation(async (input) => {
      if (input.title.length > 80 || input.message.length > 300) throw new Error('too long')
      const entry: AppNotification = {
        ...input,
        id: `n${history.length + 1}`,
        createdAt: new Date().toISOString(),
        source: { type: 'app' },
        read: false,
      }
      push([...history, entry])
      return entry
    })
    vi.mocked(app.notifications.dismiss).mockImplementation(async (id) =>
      push(history.filter((entry) => entry.id !== id)),
    )
  })
  afterEach(cleanup)

  async function open() {
    const view = render(<App app={app} />)
    openProjectHome(await screen.findByTestId(testIdFor.projectSelect('p1')))
    await screen.findByTestId(TEST_ID.kanbanSpokenTask)
    await act(async () => {})
    return view
  }
  async function record() {
    await click(voice())
    expect(phase()).toBe('recording')
  }
  /** Up to the AI run. */
  async function speak() {
    await record()
    await click(voice())
    await emit()
    expect(app.ai.run).toHaveBeenCalled()
  }
  const reply = (text = ANSWER) => act(async () => answer.resolve({ text }))
  async function finish(result = item('NK-9', 'Spoken title')) {
    await reply()
    await act(async () => created.resolve(result))
  }
  const failTracker = async () => {
    await speak()
    await reply()
    await act(async () => created.reject(new AppError('network', 'The tracker is down')))
  }
  const openInNewTask = () =>
    click(screen.getByRole('button', { name: 'Open in New task' }) as HTMLElement)
  const description = () =>
    screen.getByTestId<HTMLTextAreaElement>(TEST_ID.kanbanNewTaskDescription)

  describe('recording and adding (rules 1 and 2)', () => {
    it('records without the form, then adds the task to Todo and reports it', async () => {
      await open()
      expect(voice().title).toBe('Dictate a new task. AI writes it and adds it to Todo.')
      expect(byId(TEST_ID.kanbanSpokenTaskCancel)).toBeNull()
      await record()
      expect(app.dictation.start).toHaveBeenCalledWith({ kind: 'kanban-task-ai' }, null)
      expect(byId(TEST_ID.kanbanNewTaskForm)).toBeNull()
      expect(voice().getAttribute('aria-label')).toBe('Stop and add task')
      expect(voice().textContent).toBe('0:00')
      expect(cancel().getAttribute('aria-label')).toBe('Cancel dictation')

      await click(voice())
      expect(voice().textContent).toBe('Adding…')
      expect(screen.getByTestId(TEST_ID.kanbanSpokenTaskStatus).textContent).toBe('Adding task.')
      expect(mic.stop).toHaveBeenCalledOnce()
      await emit()
      const [consumer, projectId, prompt] = vi.mocked(app.ai.run).mock.calls[0]
      expect([consumer, projectId]).toEqual(['kanban-ai-dictation', 'p1'])
      expect(prompt).toContain('spoken words')

      const loads = vi.mocked(app.kanban.listBoard).mock.calls.length
      board = { ...board, items: [...board.items, item('NK-9', 'Spoken title')] }
      await finish()
      // No priority and no parent.
      expect(app.kanban.createItem).toHaveBeenCalledExactlyOnceWith('p1', {
        title: 'Spoken title',
        description: 'Spoken text',
        stateRef: 's-todo',
      })
      expect(app.notifications.show).toHaveBeenCalledExactlyOnceWith({
        kind: 'success',
        title: 'Task added to Todo in Demo',
        message: 'NK-9 Spoken title',
      })
      expect(phase()).toBe('idle')
      expect(app.kanban.listBoard).toHaveBeenCalledTimes(loads + 1)
      expect(await screen.findByText('Spoken title')).toBeTruthy()
    })

    it('leaves the focus, the search and an open form as they are', async () => {
      await open()
      await click(screen.getByTestId(TEST_ID.kanbanNewTask))
      fireEvent.change(description(), { target: { value: 'typed' } })
      const search = screen.getByTestId<HTMLInputElement>(TEST_ID.kanbanSearchInput)
      fireEvent.change(search, { target: { value: 'first' } })
      await speak()
      search.focus()
      await finish()
      expect(document.activeElement).toBe(search)
      expect(search.value).toBe('first')
      expect(description().value).toBe('typed')
    })

    it('sends the revision last read to the local task list', async () => {
      adapters.p1 = 'local-file'
      board = { ...board, revision: 7 }
      await open()
      await speak()
      board = { ...board, revision: 8 }
      await finish()
      expect(vi.mocked(app.kanban.createItem).mock.calls[0]?.[2]).toBe(8)
    })
  })

  describe('cancel (rule 3)', () => {
    it.each(['button', 'Escape'])('prevents the task while recording: %s', async (way) => {
      await open()
      await record()
      if (way === 'button') {
        cancel().focus()
        await click(cancel())
      } else {
        voice().focus()
        await act(async () => void fireEvent.keyDown(voice(), { key: 'Escape' }))
      }
      expect(phase()).toBe('idle')
      expect(document.activeElement).toBe(voice())
      expect(mic.discard).toHaveBeenCalled()
      expect(app.ai.run).not.toHaveBeenCalled()
      expect(app.notifications.show).not.toHaveBeenCalled()
    })

    it('prevents the task while the take is transcribed', async () => {
      await open()
      await record()
      await click(voice())
      await click(cancel())
      await emit()
      expect(phase()).toBe('idle')
      expect(app.ai.run).not.toHaveBeenCalled()
    })

    it('prevents the task while the AI writes; its late answer does nothing', async () => {
      await open()
      await speak()
      await click(cancel())
      expect(app.ai.cancel).toHaveBeenCalledWith(vi.mocked(app.ai.run).mock.calls[0][3])
      await reply()
      expect(app.kanban.createItem).not.toHaveBeenCalled()
      expect(app.notifications.show).not.toHaveBeenCalled()
    })

    it('prevents the task while the source is compared', async () => {
      await open()
      await speak()
      const slow = deferred<Awaited<ReturnType<AppApi['kanban']['getConfig']>>>()
      vi.mocked(app.kanban.getConfig).mockReturnValueOnce(slow.promise)
      await reply()
      await click(cancel())
      await act(async () =>
        slow.resolve({ adapterId: 'plane', values: configValues, secretKeys: [] }),
      )
      expect(app.kanban.createItem).not.toHaveBeenCalled()
    })

    it('is inactive with the reason once the tracker has the request', async () => {
      await open()
      await speak()
      await reply()
      expect(phase()).toBe('adding')
      expect(cancel().getAttribute('aria-disabled')).toBe('true')
      expect(cancel().title).toBe('The task is already being added.')
      await click(cancel())
      expect(message()).toEqual(['The task is already being added.'])
      expect(phase()).toBe('adding')
      await act(async () => created.resolve(item('NK-9', 'Spoken title')))
      expect(app.notifications.show).toHaveBeenCalledOnce()
    })

    it('takes Escape from the open details of a task', async () => {
      await open()
      await click(screen.getByText('First task'))
      expect(byId(TEST_ID.kanbanSpokenTask)).toBeNull()
      await click(screen.getByTestId(TEST_ID.kanbanReviewBack))
      await record()
      await click(screen.getByText('First task'))
      // Opening the details neither ends the recording nor hides stop (rule 4).
      expect(phase()).toBe('recording')
      expect(byId(TEST_ID.kanbanNewTask)).toBeNull()
      voice().focus()
      await act(async () => void fireEvent.keyDown(voice(), { key: 'Escape' }))
      expect(byId(TEST_ID.kanbanSpokenTask)).toBeNull()
      expect(byId(TEST_ID.kanbanReview)).toBeTruthy()
      expect(document.activeElement).toBe(screen.getByTestId(TEST_ID.kanbanReviewBack))
    })
  })

  describe('leaving (rule 4)', () => {
    it('ends the recording on another tab, and the task is still added', async () => {
      await open()
      await record()
      await click(screen.getByTestId(TEST_ID.tabTerminal))
      expect(mic.stop).toHaveBeenCalledOnce()
      await emit()
      await finish()
      expect(vi.mocked(app.kanban.createItem).mock.calls[0]?.[0]).toBe('p1')
      expect(toastText()[0]?.title).toBe('Task added to Todo in Demo')
    })

    it('adds the task to the project where the recording started', async () => {
      await open()
      await record()
      await act(async () => openProjectHome(screen.getByTestId(testIdFor.projectSelect('p2'))))
      expect(mic.stop).toHaveBeenCalledOnce()
      await emit()
      await finish()
      expect(vi.mocked(app.ai.run).mock.calls[0]?.[1]).toBe('p1')
      expect(vi.mocked(app.kanban.createItem).mock.calls[0]?.[0]).toBe('p1')
    })

    it('ends a recording whose microphone still starts, as soon as it records', async () => {
      const slow = deferred<{ stop: () => void; discard: () => void }>()
      mic.start.mockReturnValueOnce(slow.promise)
      await open()
      await record()
      await click(screen.getByTestId(TEST_ID.tabTerminal))
      expect(mic.stop).not.toHaveBeenCalled()
      await act(async () => slow.resolve({ stop: mic.stop, discard: mic.discard }))
      expect(mic.stop).toHaveBeenCalledOnce()
    })

    it('leaves no recording and no AI run behind an unmounted app', async () => {
      const recording = await open()
      await record()
      recording.unmount()
      expect(mic.discard).toHaveBeenCalled()

      const writing = await open()
      await speak()
      writing.unmount()
      expect(app.ai.cancel).toHaveBeenCalledOnce()
      await reply()
      expect(app.kanban.createItem).not.toHaveBeenCalled()
    })
  })

  describe('inactive microphone (rule 5)', () => {
    async function expectOff(reason: string) {
      await waitFor(() => expect(voice().title).toBe(reason))
      expect(voice().getAttribute('aria-disabled')).toBe('true')
      await click(voice())
      expect(message()).toEqual([reason])
      expect(app.dictation.start).not.toHaveBeenCalled()
    }

    it('without an AI profile', async () => {
      vi.mocked(app.ai.consumersList).mockResolvedValue([
        { consumer: AI_CONSUMERS[0], profileId: null, profileName: null, source: 'none' },
      ])
      await open()
      await expectOff('No AI profile is selected. Choose one in App Settings > Dictation.')
    })

    it('with a cloud provider that is not configured', async () => {
      const cloud = { id: 'cloud', name: 'Cloud', configured: false } as SttProviderSummary
      vi.mocked(app.dictation.getActiveProvider).mockResolvedValue('cloud')
      vi.mocked(app.dictation.providersList).mockResolvedValue([cloud])
      await open()
      await expectOff(
        'Dictation is not available. Check the microphone and App Settings > Dictation.',
      )
    })

    it('on a board without Todo', async () => {
      board = { states: [BACKLOG], items: [] }
      await open()
      await expectOff('This board has no Todo column. Use New task instead.')
    })

    it('with the OpenWhispr desktop shortcut', async () => {
      vi.mocked(app.dictation.desktopSetup).mockResolvedValue({
        settings: { enabled: true, confirmed: true },
        supported: true,
      })
      await open()
      await expectOff(
        'Dictation here does not work with the OpenWhispr desktop shortcut. Choose another provider in App Settings > Dictation.',
      )
    })

    it('with dictation turned off', async () => {
      vi.mocked(app.dictation.getSettings).mockResolvedValue({
        enabled: false,
        language: 'en',
        model: 'default',
        timeoutSeconds: 30,
      })
      await open()
      await expectOff(
        'Dictation is not available. Check the microphone and App Settings > Dictation.',
      )
    })
  })

  describe('one dictation at a time (rule 6)', () => {
    it('refuses the form while the toolbar records and while its AI writes', async () => {
      await open()
      await click(screen.getByTestId(TEST_ID.kanbanNewTask))
      const reason = 'Dictation is active beside New task. Finish it first.'
      const refused = async () => {
        for (const id of [TEST_ID.kanbanNewTaskDictation, TEST_ID.kanbanNewTaskAiDictation]) {
          expect(screen.getByTestId(id).title).toBe(reason)
          await click(screen.getByTestId(id))
          expect(message()).toContain(reason)
        }
      }
      await record()
      await refused()
      await click(voice())
      await emit()
      await refused()
      expect(app.dictation.start).toHaveBeenCalledOnce()
      await finish()
      expect(screen.getByTestId(TEST_ID.kanbanNewTaskDictation).title).not.toBe(reason)
    })

    it('refuses the toolbar while the form records and while its AI writes', async () => {
      await open()
      await click(screen.getByTestId(TEST_ID.kanbanNewTask))
      const reason = 'Dictation is active in the New task form. Finish it first.'
      const ai = () => screen.getByTestId(TEST_ID.kanbanNewTaskAiDictation)
      await click(ai())
      await click(voice())
      expect(phase()).toBe('idle')
      expect(message()).toEqual([reason])
      // At the bottom, clear of the search, and open to clicks.
      const shown = screen.getByTestId(TEST_ID.kanbanNotice)
      expect(shown.className).toContain('pointer-events-none')
      expect(shown.parentElement?.className).toContain('fixed z-[110] bottom-10')
      expect(shown.parentElement?.style.top).toBe('')
      await click(ai())
      await emit()
      expect(app.ai.run).toHaveBeenCalledOnce()
      await click(voice())
      expect(phase()).toBe('idle')
      expect(app.dictation.start).toHaveBeenCalledOnce()
    })
  })

  describe('failure (rules 7 and 8)', () => {
    const shown = () => vi.mocked(app.notifications.show).mock.calls.map(([input]) => input)

    it('of the recording has no button, because there is no transcript', async () => {
      await open()
      await record()
      const [, onFailure] = mic.start.mock.calls[0]
      await act(async () => onFailure())
      expect(shown()).toEqual([
        {
          kind: 'error',
          title: 'Task not added in Demo',
          message: 'The microphone stopped working. Check it, then dictate again.',
        },
      ])
      expect(screen.queryByRole('button', { name: 'Open in New task' })).toBeNull()
      expect(phase()).toBe('idle')
    })

    it.each([
      [
        'transcription',
        { outcome: 'failed', text: '', error: 'timeout' },
        'Dictation timed out. Try again.',
      ],
      ['no speech', { outcome: 'no-speech', text: '' }, 'No speech detected.'],
    ] as const)('of the transcription: %s', async (_name, patch, reason) => {
      await open()
      await record()
      await click(voice())
      await emit(patch)
      expect(shown()).toEqual([{ kind: 'error', title: 'Task not added in Demo', message: reason }])
    })

    it('of the AI keeps the words', async () => {
      await open()
      await speak()
      await act(async () => answer.reject(new AppError('timeout', 'AI did not answer in 60 s.')))
      expect(toastText()[0]?.message).toBe('AI did not answer in 60 s. Your words are kept.')
      expect(screen.getByRole('button', { name: 'Open in New task' })).toBeTruthy()
      expect(app.kanban.createItem).not.toHaveBeenCalled()
    })

    it('of an AI answer in another format', async () => {
      await open()
      await speak()
      await reply('no json')
      expect(toastText()[0]?.message).toBe(
        'The AI answer has an unexpected format. Your words are kept.',
      )
    })

    it('of the tracker keeps the words', async () => {
      await open()
      await failTracker()
      expect(shown()).toEqual([
        {
          kind: 'error',
          title: 'Task not added in Demo',
          message: 'The tracker is down.',
        },
      ])
      expect(toastText()[0]?.message).toBe('The tracker is down. Your words are kept.')
    })

    it.each([
      ['another tracker', () => (adapters.p1 = 'other')],
      ['another workspace of the tracker', () => (configValues = { workspace: 'two' })],
    ])('of a changed source sends nothing: %s', async (_name, change) => {
      await open()
      await speak()
      change()
      await reply()
      expect(app.kanban.createItem).not.toHaveBeenCalled()
      expect(toastText()[0]?.message).toBe(
        'The task source of this project changed during the dictation. Your words are kept.',
      )
    })

    it('shortens long names and texts (rule 9)', async () => {
      vi.mocked(app.projects.list).mockResolvedValue([{ ...demo, name: LONG }, other])
      await open()
      await speak()
      await finish(item('NK-9', LONG))
      const [success] = shown()
      expect(success.title).toHaveLength(80)
      expect(success.title.endsWith('…')).toBe(true)
      expect(success.message.length).toBeLessThanOrEqual(300)
      expect(success.message).toMatch(/^NK-9 A very.*…$/)
      expect(toastText()).toHaveLength(1)
    })

    it('shortens a long reason and still says that the words are kept', async () => {
      await open()
      await speak()
      await act(async () => answer.reject(new AppError('internal', LONG)))
      expect(shown()[0]?.message.length).toBeLessThanOrEqual(300)
      expect(toastText()[0]?.message).toMatch(/… Your words are kept\.$/)
    })
  })

  describe('Open in New task (rule 7)', () => {
    it('opens the form with the transcript, not the AI text, and works once', async () => {
      await open()
      await failTracker()
      const button = screen.getByRole('button', { name: 'Open in New task' })
      button.focus()
      await click(button)
      expect(description().value).toBe('spoken words')
      expect(screen.getByTestId<HTMLInputElement>(TEST_ID.kanbanNewTaskTitle).value).toBe('')
      expect(screen.getByTestId<HTMLSelectElement>(TEST_ID.kanbanNewTaskPriority).value).toBe(
        'medium',
      )
      expect(document.activeElement).toBe(screen.getByTestId(TEST_ID.kanbanNewTaskTitle))
      expect(toastText()).toEqual([])
      expect(history).toEqual([])
    })

    it('closes the notification center, and the form keeps the focus', async () => {
      await open()
      await failTracker()
      await click(screen.getByRole('button', { name: /^Notifications/ }))
      expect(toastText()).toEqual([])
      const button = document.querySelector<HTMLElement>(
        '.notification-center .notification-action',
      )
      await click(button as HTMLElement)
      expect(document.querySelector('.notification-center')).toBeNull()
      expect(document.querySelector('.notification-backdrop')).toBeNull()
      expect(description().value).toBe('spoken words')
      expect(document.activeElement).toBe(screen.getByTestId(TEST_ID.kanbanNewTaskTitle))
    })

    it('closes App Settings', async () => {
      await open()
      await failTracker()
      await click(screen.getByTestId(TEST_ID.appSettingsButton))
      expect(await screen.findByRole('dialog', { name: 'App Settings' })).toBeTruthy()
      await openInNewTask()
      expect(screen.queryByRole('dialog', { name: 'App Settings' })).toBeNull()
      expect(description().value).toBe('spoken words')
    })

    it('closes the Quick notes panel', async () => {
      vi.mocked(app.plugins.list).mockResolvedValue([
        pluginInfo({
          id: 'quick-notes',
          name: 'Quick notes',
          quickNotesInstanceId: 'running',
          view: null,
        }),
      ])
      await open()
      await failTracker()
      await click(await screen.findByRole('button', { name: 'Quick notes: Running' }))
      expect(screen.getByRole('dialog', { name: 'Quick notes' })).toBeTruthy()
      await openInNewTask()
      expect(screen.queryByRole('dialog', { name: 'Quick notes' })).toBeNull()
      expect(description().value).toBe('spoken words')
    })

    it('returns to the project of the recording and waits for its board', async () => {
      await open()
      await speak()
      await act(async () => openProjectHome(screen.getByTestId(testIdFor.projectSelect('p2'))))
      await act(async () => answer.reject(new Error('no answer')))
      await openInNewTask()
      expect(await screen.findByTestId(TEST_ID.kanbanNewTaskForm)).toBeTruthy()
      expect(description().value).toBe('spoken words')
      expect(screen.getByTestId(TEST_ID.kanbanTab).textContent).toBe('Demo')
    })

    it('keeps typed text, and Undo of an earlier AI Dictation keeps the transcript', async () => {
      await open()
      await click(screen.getByTestId(TEST_ID.kanbanNewTask))
      fireEvent.change(description(), { target: { value: 'typed' } })
      const ai = () => screen.getByTestId(TEST_ID.kanbanNewTaskAiDictation)
      await click(ai())
      await click(ai())
      await emit({ text: 'first' })
      await reply()
      expect(description().value).toBe('Spoken text')
      answer = deferred()
      await failTracker()
      await openInNewTask()
      expect(description().value).toBe('Spoken text\n\nspoken words')
      await click(screen.getByTestId(TEST_ID.kanbanNewTaskAiUndo))
      expect(description().value).toBe('typed\n\nspoken words')
    })

    it('adds to a kept draft', async () => {
      await open()
      await click(screen.getByTestId(TEST_ID.kanbanNewTask))
      fireEvent.change(description(), { target: { value: 'typed' } })
      await act(async () => void fireEvent.keyDown(description(), { key: 'Escape' }))
      expect(byId(TEST_ID.kanbanNewTaskForm)).toBeNull()
      await failTracker()
      await openInNewTask()
      expect(description().value).toBe('typed\n\nspoken words')
    })

    it('keeps an open New subtask as a draft of its task', async () => {
      adapters = { p1: 'plane', p2: 'plane' }
      vi.mocked(app.kanban.adaptersList).mockResolvedValue([
        { id: 'plane', name: 'Plane', configSchema: [], subtasks: true },
      ])
      await open()
      const subtask = async () => {
        await click(screen.getByText('First task'))
        await click(screen.getByRole('button', { name: /New subtask/ }))
      }
      await subtask()
      fireEvent.change(description(), { target: { value: 'subtask text' } })
      const subtaskForm = screen.getByTestId(TEST_ID.kanbanNewTaskForm)
      // An AI Dictation error of the subtask does not go to the new form.
      vi.mocked(app.ai.run).mockRejectedValueOnce(new Error('subtask error'))
      const ai = () => screen.getByTestId(TEST_ID.kanbanNewTaskAiDictation)
      await click(ai())
      await click(ai())
      await emit()
      expect(subtaskForm.textContent).toContain('AI Dictation failed.')
      await failTracker()
      await openInNewTask()
      expect(description().value).toBe('spoken words')
      expect(screen.getByTestId(TEST_ID.kanbanNewTaskForm).textContent).not.toContain(
        'AI Dictation failed.',
      )
      expect(document.activeElement).toBe(screen.getByTestId(TEST_ID.kanbanNewTaskTitle))
      expect(screen.getByTestId<HTMLSelectElement>(TEST_ID.kanbanNewTaskParent).value).toBe('')
      expect(message()).toEqual(['Draft kept. Click New subtask in NK-1 to continue.'])
      await act(async () => void fireEvent.keyDown(description(), { key: 'Escape' }))
      await subtask()
      expect(description().value).toBe('subtask text')
    })

    it('says why while a dictation runs in the form, and the notification stays', async () => {
      await open()
      await failTracker()
      await click(screen.getByTestId(TEST_ID.kanbanNewTask))
      await click(screen.getByTestId(TEST_ID.kanbanNewTaskDictation))
      await openInNewTask()
      expect(message()).toEqual(['Dictation is active in the New task form. Finish it first.'])
      expect(description().value).toBe('')
      expect(toastText()).toHaveLength(1)
    })

    it('says why when the tasks do not load, and works later', async () => {
      await open()
      await failTracker()
      vi.mocked(app.kanban.listBoard).mockRejectedValue(new AppError('not_found', 'Gone.'))
      await click(screen.getByTestId(TEST_ID.kanbanBoardRefresh))
      await openInNewTask()
      await waitFor(() =>
        expect(message()).toEqual(['Tasks could not be loaded. Try again when the board is back.']),
      )
      expect(toastText()).toHaveLength(1)
      vi.mocked(app.kanban.listBoard).mockImplementation(async () => board)
      await click(screen.getByTestId(TEST_ID.kanbanBoardRefresh))
      await openInNewTask()
      expect(description().value).toBe('spoken words')
    })

    it('waits for a Create in progress, which would take the text away with its form', async () => {
      await open()
      await failTracker()
      created = deferred()
      await click(screen.getByTestId(TEST_ID.kanbanNewTask))
      fireEvent.change(screen.getByTestId(TEST_ID.kanbanNewTaskTitle), { target: { value: 'T' } })
      await click(screen.getByTestId(TEST_ID.kanbanNewTaskCreate))
      await openInNewTask()
      expect(message()).toEqual(['The task is being created.'])
      expect(toastText()).toHaveLength(1)
    })

    it('says why for a project without a task list', async () => {
      await open()
      await failTracker()
      adapters = { p2: 'plane' }
      await act(async () => openProjectHome(screen.getByTestId(testIdFor.projectSelect('p2'))))
      vi.mocked(app.projects.list).mockResolvedValue([demo, other])
      // Closing Project Settings reads the bindings again.
      await click(screen.getByRole('button', { name: /project settings/i }))
      const dialog = await screen.findByRole('dialog')
      await act(
        async () =>
          void fireEvent.keyDown(within(dialog).getAllByRole('button')[0], { key: 'Escape' }),
      )
      await openInNewTask()
      expect(message()).toEqual(['Demo has no task list. Choose one first.'])
      expect(toastText()).toHaveLength(1)
    })
  })
})
