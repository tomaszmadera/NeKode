import type { AppApi, KanbanBoard as KanbanBoardData, WorkItem } from '@shared/ipc-contract'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TEST_ID, testIdFor } from '../../lib/test-ids'
import { createAppApiStub } from '../../test/app-api-stub'
import { kanbanWorkItem as item } from '../../test/kanban-fixtures'
import { KanbanBoard } from './KanbanBoard'
import { KANBAN_NOTICE_MS, KanbanNotice, noticeLift } from './KanbanNotice'
import { KanbanSessions } from './KanbanSessions'
import type { KanbanToolbarControls } from './kanban-board-logic'

// Expected results: spec kanban-adapter-interface, Task board prototype
// amendment (NEKODE-277). The numbers in the names are its rules.

const PARENT = { ...item('NK-1', 'Parent task', 's1'), description: 'Old body' }
const CHILD: WorkItem = { ...item('NK-2', 'Child task', 's1'), parentId: PARENT.id }
const OTHER = item('NK-3', 'Other task', 's2')
const BOARD: KanbanBoardData = {
  states: [
    { id: 's1', name: 'Todo', group: 'unstarted', order: 1 },
    { id: 's2', name: 'Done', group: 'completed', order: 2 },
  ],
  items: [PARENT, CHILD, OTHER],
}
const COLLAPSED_KEY = 'nekode.kanban-collapsed-states.v1.p1'

let app: AppApi

beforeEach(() => {
  app = createAppApiStub()
  vi.mocked(app.kanban.listBoard).mockResolvedValue(BOARD)
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  localStorage.clear()
})

const byId = (id: string): HTMLElement => screen.getByTestId(id)
const queryId = (id: string): HTMLElement | null => screen.queryByTestId(id)
const row = (ref: string): HTMLElement => byId(testIdFor.kanbanItem(ref))
const rowTitle = (ref: string): HTMLElement => byId(testIdFor.kanbanItemTitle(ref))
const shownTitle = (): string | null => byId(TEST_ID.kanbanReviewTitle).textContent
const click = (id: string): void => {
  fireEvent.click(byId(id))
}
const type = (id: string, value: string): void => {
  fireEvent.change(byId(id), { target: { value } })
}
const fieldValue = (id: string): string => (byId(id) as HTMLInputElement).value
const noticeText = (): string | null =>
  queryId(TEST_ID.kanbanNotice)?.querySelector('span')?.textContent ?? null
const pressEscape = (target: Element | null = document.activeElement): void => {
  fireEvent.keyDown(target ?? document.body, { key: 'Escape' })
}

async function open(): Promise<void> {
  render(<KanbanBoard app={app} projectId="p1" onConfigure={vi.fn()} subtasks />)
  await screen.findByTestId(TEST_ID.kanbanList)
}

function refuse(message: string): unknown {
  return { nekodeAppError: true, code: 'adapter', message }
}

describe('opening a task and going back', () => {
  it('rule 1: a click that ends a text selection in the row does not open the task', async () => {
    await open()
    const cell = row('NK-1')
    const selection = { isCollapsed: false, toString: () => 'Parent', rangeCount: 1 }
    vi.spyOn(window, 'getSelection').mockReturnValue({
      ...selection,
      anchorNode: cell,
      focusNode: cell,
      containsNode: () => true,
      getRangeAt: () => ({ intersectsNode: () => true }),
    } as unknown as Selection)
    fireEvent.mouseDown(cell, { clientX: 10, clientY: 10 })
    fireEvent.mouseUp(cell, { clientX: 80, clientY: 10 })
    fireEvent.click(cell, { clientX: 80, clientY: 10, detail: 1 })
    expect(queryId(TEST_ID.kanbanReview)).toBeNull()

    vi.mocked(window.getSelection).mockRestore()
    fireEvent.mouseDown(cell, { clientX: 10, clientY: 10 })
    fireEvent.click(cell, { clientX: 10, clientY: 10, detail: 1 })
    expect(shownTitle()).toBe('Parent task')
  })

  it('rule 3: Back and Escape return to the task this one was opened from, then to the list', async () => {
    await open()
    fireEvent.click(row('NK-1'))
    click(testIdFor.kanbanReviewSubtask('NK-2'))
    expect(shownTitle()).toBe('Child task')
    click(TEST_ID.kanbanReviewBack)
    expect(shownTitle()).toBe('Parent task')
    expect(document.activeElement).toBe(byId(testIdFor.kanbanReviewSubtask('NK-2')))

    click(testIdFor.kanbanReviewSubtask('NK-2'))
    click(TEST_ID.kanbanReviewParentOpen)
    pressEscape()
    expect(shownTitle()).toBe('Child task')
    pressEscape()
    expect(shownTitle()).toBe('Parent task')
    pressEscape()
    expect(queryId(TEST_ID.kanbanReview)).toBeNull()
    expect(document.activeElement).toBe(rowTitle('NK-1'))
  })

  it('rule 3: Back does not reopen the open task when a load removed the one between', async () => {
    vi.mocked(app.kanban.listBoard)
      .mockResolvedValueOnce(BOARD)
      .mockResolvedValue({ ...BOARD, items: [PARENT, OTHER] })
    await open()
    fireEvent.click(row('NK-1'))
    click(testIdFor.kanbanReviewSubtask('NK-2'))
    click(TEST_ID.kanbanReviewParentOpen)
    await act(async () => click(TEST_ID.kanbanBoardRefresh))
    expect(shownTitle()).toBe('Parent task')
    click(TEST_ID.kanbanReviewBack)
    expect(queryId(TEST_ID.kanbanReview)).toBeNull()
  })

  it('rule 3: Escape in a field or a select stays in the details', async () => {
    await open()
    fireEvent.click(row('NK-1'))
    byId(TEST_ID.kanbanReviewStatus).focus()
    pressEscape()
    expect(byId(TEST_ID.kanbanReview)).toBeTruthy()
  })

  it.each(['menu', 'dialog'])('rule 3: Escape leaves the details to an open %s', async (role) => {
    await open()
    fireEvent.click(row('NK-1'))
    const owner = document.createElement('div')
    owner.setAttribute('role', role)
    document.body.append(owner)
    // Like the app's menus: closes in the bubble phase and does not mark the event.
    const close = (): void => owner.remove()
    window.addEventListener('keydown', close, { once: true, capture: true })
    pressEscape(document.body)
    expect(owner.isConnected).toBe(false)
    expect(byId(TEST_ID.kanbanReview)).toBeTruthy()
    pressEscape(document.body)
    expect(queryId(TEST_ID.kanbanReview)).toBeNull()
  })

  it('rule 3: the Back callback the toolbar got first still follows the current trail', async () => {
    const reported: KanbanToolbarControls[] = []
    render(
      <KanbanBoard
        app={app}
        projectId="p1"
        onConfigure={vi.fn()}
        subtasks
        onToolbarControls={(next) => {
          if (next !== null) reported.push(next)
        }}
      />,
    )
    await screen.findByTestId(TEST_ID.kanbanList)
    const [first] = reported
    fireEvent.click(row('NK-1'))
    click(testIdFor.kanbanReviewSubtask('NK-2'))
    act(() => first.onCloseReview())
    expect(shownTitle()).toBe('Parent task')
  })
})

describe('drafts', () => {
  it('rule 6: New task keeps typed text on Escape, says so, and opening the form removes the message', async () => {
    await open()
    click(TEST_ID.kanbanNewTask)
    type(TEST_ID.kanbanNewTaskTitle, 'Half a thought')
    pressEscape(byId(TEST_ID.kanbanNewTaskTitle))
    expect(queryId(TEST_ID.kanbanNewTaskForm)).toBeNull()
    expect(noticeText()).toBe('Draft kept. Click New task to continue.')
    expect(queryId(TEST_ID.kanbanNoticeUndo)).toBeNull()
    expect(document.activeElement).toBe(byId(TEST_ID.kanbanNewTask))

    click(TEST_ID.kanbanNewTask)
    expect(noticeText()).toBeNull()
    expect(fieldValue(TEST_ID.kanbanNewTaskTitle)).toBe('Half a thought')
  })

  it('rule 6: New task and New subtask of each task keep separate drafts', async () => {
    localStorage.setItem(COLLAPSED_KEY, '[]')
    await open()
    click(TEST_ID.kanbanNewTask)
    type(TEST_ID.kanbanNewTaskTitle, 'Plain')
    fireEvent.click(row('NK-1'))
    expect(noticeText()).toBe('Draft kept. Click New task to continue.')

    click(TEST_ID.kanbanReviewNewSubtask)
    expect(noticeText()).toBeNull()
    expect(fieldValue(TEST_ID.kanbanNewTaskTitle)).toBe('')
    type(TEST_ID.kanbanNewTaskTitle, 'Under one')
    pressEscape(byId(TEST_ID.kanbanNewTaskTitle))
    expect(noticeText()).toBe('Draft kept. Click New subtask in NK-1 to continue.')

    fireEvent.click(row('NK-3'))
    expect(noticeText()).toBeNull()
    click(TEST_ID.kanbanReviewNewSubtask)
    expect(fieldValue(TEST_ID.kanbanNewTaskTitle)).toBe('')
    expect(fieldValue(TEST_ID.kanbanNewTaskParent)).toBe(OTHER.id)
    pressEscape(byId(TEST_ID.kanbanNewTaskTitle))
    expect(noticeText()).toBeNull()

    fireEvent.click(row('NK-1'))
    click(TEST_ID.kanbanReviewNewSubtask)
    expect(fieldValue(TEST_ID.kanbanNewTaskTitle)).toBe('Under one')
    expect(fieldValue(TEST_ID.kanbanNewTaskParent)).toBe(PARENT.id)
    click(TEST_ID.kanbanNewTaskCancel)
    click(TEST_ID.kanbanNewTask)
    expect(fieldValue(TEST_ID.kanbanNewTaskTitle)).toBe('Plain')
  })

  it('rule 6: Escape in Edit keeps the changes, marks the row Draft, and Edit shows them again', async () => {
    await open()
    fireEvent.click(row('NK-1'))
    click(TEST_ID.kanbanReviewEdit)
    type(TEST_ID.kanbanReviewEditTitle, 'Better title')
    pressEscape(byId(TEST_ID.kanbanReviewEditTitle))
    expect(queryId(TEST_ID.kanbanReviewEditForm)).toBeNull()
    expect(shownTitle()).toBe('Parent task')
    expect(noticeText()).toBe('Changes kept as a draft. Click Edit to continue.')
    expect(document.activeElement).toBe(byId(TEST_ID.kanbanReviewEdit))

    click(TEST_ID.kanbanReviewBack)
    expect(byId(testIdFor.kanbanItemDraft('NK-1')).textContent).toBe('Draft')
    expect(queryId(testIdFor.kanbanItemDraft('NK-2'))).toBeNull()
    fireEvent.click(row('NK-1'))
    click(TEST_ID.kanbanReviewEdit)
    expect(fieldValue(TEST_ID.kanbanReviewEditTitle)).toBe('Better title')
  })

  it('rule 6: Back from an open Edit keeps it for its task, and opening the task shows it again', async () => {
    localStorage.setItem(COLLAPSED_KEY, '[]')
    await open()
    fireEvent.click(row('NK-1'))
    click(TEST_ID.kanbanReviewEdit)
    type(TEST_ID.kanbanReviewEditDescription, 'New body')
    click(TEST_ID.kanbanReviewBack)
    expect(noticeText()).toBe('Changes kept as a draft. Open NK-1 to continue.')
    fireEvent.click(row('NK-3'))
    expect(noticeText()).toBeNull()
    expect(queryId(TEST_ID.kanbanReviewEditForm)).toBeNull()
    click(TEST_ID.kanbanReviewBack)
    fireEvent.click(row('NK-1'))
    expect(fieldValue(TEST_ID.kanbanReviewEditDescription)).toBe('New body')
  })

  it('rule 6: drafts are separate per project and end when the task source changes', async () => {
    const props = {
      app,
      projectIds: new Set(['p1', 'p2']),
      onConfigure: vi.fn(),
    }
    const view = render(<KanbanSessions {...props} versions={{}} activeProjectId="p1" />)
    const boards = async (count: number): Promise<HTMLElement[]> => {
      await waitFor(() => expect(screen.getAllByTestId(TEST_ID.kanbanList)).toHaveLength(count))
      return screen.getAllByTestId(TEST_ID.kanbanBoard)
    }
    const titleIn = (board: HTMLElement): HTMLInputElement => {
      fireEvent.click(within(board).getByTestId(TEST_ID.kanbanNewTask))
      return within(board).getByTestId(TEST_ID.kanbanNewTaskTitle)
    }
    const [one] = await boards(1)
    const title = titleIn(one)
    fireEvent.change(title, { target: { value: 'In one' } })
    pressEscape(title)
    view.rerender(<KanbanSessions {...props} versions={{}} activeProjectId="p2" />)
    const both = await boards(2)
    const two = both.find((board) => board !== one) as HTMLElement
    expect(titleIn(two).value).toBe('')
    view.rerender(<KanbanSessions {...props} versions={{}} activeProjectId="p1" />)
    const again = titleIn(one)
    expect(again.value).toBe('In one')
    pressEscape(again)

    view.rerender(<KanbanSessions {...props} versions={{ p1: 1 }} activeProjectId="p1" />)
    await waitFor(() => expect(one.isConnected).toBe(false))
    const fresh = (await boards(2)).find((board) => board !== two) as HTMLElement
    expect(titleIn(fresh).value).toBe('')
  })

  it('rule 6: a load that removes the task keeps its changed Edit and says it is gone', async () => {
    vi.mocked(app.kanban.listBoard)
      .mockResolvedValueOnce(BOARD)
      .mockResolvedValueOnce({ ...BOARD, items: [CHILD, OTHER] })
      .mockResolvedValue(BOARD)
    await open()
    fireEvent.click(row('NK-1'))
    click(TEST_ID.kanbanReviewEdit)
    type(TEST_ID.kanbanReviewEditTitle, 'Better title')
    await act(async () => click(TEST_ID.kanbanBoardRefresh))
    expect(queryId(TEST_ID.kanbanReview)).toBeNull()
    expect(noticeText()).toBe('Changes to NK-1 kept as a draft, but it is no longer on this board.')

    await act(async () => click(TEST_ID.kanbanBoardRefresh))
    fireEvent.click(row('NK-1'))
    expect(fieldValue(TEST_ID.kanbanReviewEditTitle)).toBe('Better title')
  })

  it('rule 6: a failed load that closes the details says where the changed Edit is', async () => {
    vi.mocked(app.kanban.listBoard)
      .mockResolvedValueOnce(BOARD)
      .mockRejectedValueOnce({ nekodeAppError: true, code: 'validation', message: 'Bad file.' })
      .mockResolvedValue(BOARD)
    await open()
    fireEvent.click(row('NK-1'))
    click(TEST_ID.kanbanReviewEdit)
    type(TEST_ID.kanbanReviewEditTitle, 'Better title')
    await act(async () => click(TEST_ID.kanbanBoardRefresh))
    expect(byId(TEST_ID.kanbanBoardError).textContent).toBe('Bad file.')
    expect(noticeText()).toBe('Changes to NK-1 kept as a draft. Open it when the tasks load again.')

    await act(async () => click(TEST_ID.kanbanBoardRetry))
    expect(byId(testIdFor.kanbanItemDraft('NK-1')).textContent).toBe('Draft')
  })

  it('rule 6: a load that closes an unchanged Edit gives no message', async () => {
    vi.mocked(app.kanban.listBoard)
      .mockResolvedValueOnce(BOARD)
      .mockResolvedValue({ ...BOARD, items: [CHILD, OTHER] })
    await open()
    fireEvent.click(row('NK-1'))
    click(TEST_ID.kanbanReviewEdit)
    await act(async () => click(TEST_ID.kanbanBoardRefresh))
    expect(queryId(TEST_ID.kanbanReview)).toBeNull()
    expect(noticeText()).toBeNull()
  })

  it('rule 7: a kept draft sends only the changed field and takes the newer value of the other', async () => {
    vi.mocked(app.kanban.listBoard)
      .mockResolvedValueOnce(BOARD)
      .mockResolvedValue({
        ...BOARD,
        items: [{ ...PARENT, description: 'Newer body' }, CHILD, OTHER],
      })
    vi.mocked(app.kanban.updateItem).mockResolvedValue({ ...PARENT, title: 'Better title' })
    await open()
    fireEvent.click(row('NK-1'))
    click(TEST_ID.kanbanReviewEdit)
    type(TEST_ID.kanbanReviewEditTitle, 'Better title')
    pressEscape(byId(TEST_ID.kanbanReviewEditTitle))
    click(TEST_ID.kanbanReviewBack)
    await act(async () => click(TEST_ID.kanbanBoardRefresh))
    fireEvent.click(row('NK-1'))
    click(TEST_ID.kanbanReviewEdit)
    expect(fieldValue(TEST_ID.kanbanReviewEditTitle)).toBe('Better title')
    expect(fieldValue(TEST_ID.kanbanReviewEditDescription)).toBe('Newer body')
    await act(async () => click(TEST_ID.kanbanReviewEditSave))
    expect(app.kanban.updateItem).toHaveBeenCalledExactlyOnceWith('p1', 'NK-1', {
      title: 'Better title',
    })
  })

  it('rule 8: Cancel discards a changed New task and Undo reopens it with the same values', async () => {
    await open()
    click(TEST_ID.kanbanNewTask)
    type(TEST_ID.kanbanNewTaskTitle, 'Wanted')
    type(TEST_ID.kanbanNewTaskDescription, 'Body')
    type(TEST_ID.kanbanNewTaskPriority, 'high')
    type(TEST_ID.kanbanNewTaskStatus, 's2')
    click(TEST_ID.kanbanNewTaskCancel)
    expect(noticeText()).toBe('Draft discarded.')
    click(TEST_ID.kanbanNoticeUndo)
    expect(noticeText()).toBeNull()
    expect(
      [
        TEST_ID.kanbanNewTaskTitle,
        TEST_ID.kanbanNewTaskDescription,
        TEST_ID.kanbanNewTaskPriority,
        TEST_ID.kanbanNewTaskStatus,
      ].map(fieldValue),
    ).toEqual(['Wanted', 'Body', 'high', 's2'])
  })

  it('rule 8: Undo reopens a discarded Edit from the list; without changes there is no message', async () => {
    await open()
    fireEvent.click(row('NK-1'))
    click(TEST_ID.kanbanReviewEdit)
    click(TEST_ID.kanbanReviewEditCancel)
    expect(noticeText()).toBeNull()
    click(TEST_ID.kanbanReviewEdit)
    type(TEST_ID.kanbanReviewEditTitle, 'Wanted')
    click(TEST_ID.kanbanReviewEditCancel)
    expect(noticeText()).toBe('Draft discarded.')
    click(TEST_ID.kanbanReviewBack)
    expect(queryId(testIdFor.kanbanItemDraft('NK-1'))).toBeNull()
    click(TEST_ID.kanbanNoticeUndo)
    expect(fieldValue(TEST_ID.kanbanReviewEditTitle)).toBe('Wanted')

    click(TEST_ID.kanbanReviewBack)
    click(TEST_ID.kanbanNewTask)
    click(TEST_ID.kanbanNewTaskCancel)
    expect(queryId(TEST_ID.kanbanNoticeUndo)).toBeNull()
  })

  it('rule 8: Undo of a discarded Edit takes the newer value of the unchanged field', async () => {
    vi.mocked(app.kanban.listBoard)
      .mockResolvedValueOnce(BOARD)
      .mockResolvedValue({
        ...BOARD,
        items: [{ ...PARENT, description: 'Newer body' }, CHILD, OTHER],
      })
    vi.mocked(app.kanban.updateItem).mockResolvedValue({ ...PARENT, title: 'Wanted' })
    await open()
    fireEvent.click(row('NK-1'))
    click(TEST_ID.kanbanReviewEdit)
    type(TEST_ID.kanbanReviewEditTitle, 'Wanted')
    click(TEST_ID.kanbanReviewEditCancel)
    await act(async () => click(TEST_ID.kanbanBoardRefresh))
    click(TEST_ID.kanbanNoticeUndo)
    expect(fieldValue(TEST_ID.kanbanReviewEditTitle)).toBe('Wanted')
    expect(fieldValue(TEST_ID.kanbanReviewEditDescription)).toBe('Newer body')
    await act(async () => click(TEST_ID.kanbanReviewEditSave))
    expect(app.kanban.updateItem).toHaveBeenCalledExactlyOnceWith('p1', 'NK-1', {
      title: 'Wanted',
    })
  })

  it('rule 8: the message lasts 10 s and stays while it has the pointer or the focus', async () => {
    await open()
    vi.useFakeTimers()
    click(TEST_ID.kanbanNewTask)
    type(TEST_ID.kanbanNewTaskTitle, 'Wanted')
    click(TEST_ID.kanbanNewTaskCancel)
    expect(KANBAN_NOTICE_MS).toBe(10_000)
    act(() => vi.advanceTimersByTime(9_999))
    fireEvent.mouseEnter(byId(TEST_ID.kanbanNotice))
    act(() => vi.advanceTimersByTime(60_000))
    expect(noticeText()).toBe('Draft discarded.')
    act(() => byId(TEST_ID.kanbanNoticeUndo).focus())
    fireEvent.mouseLeave(byId(TEST_ID.kanbanNotice))
    act(() => vi.advanceTimersByTime(60_000))
    expect(noticeText()).toBe('Draft discarded.')
    act(() => byId(TEST_ID.kanbanNoticeUndo).blur())
    act(() => vi.advanceTimersByTime(9_999))
    expect(noticeText()).toBe('Draft discarded.')
    act(() => vi.advanceTimersByTime(1))
    expect(noticeText()).toBeNull()
  })
})

describe('board states', () => {
  it('rule 9: Try again loads the board after a failed load', async () => {
    vi.mocked(app.kanban.listBoard).mockRejectedValueOnce(refuse('Tracker is offline.'))
    render(<KanbanBoard app={app} projectId="p1" onConfigure={vi.fn()} />)
    expect((await screen.findByTestId(TEST_ID.kanbanBoardError)).textContent).toBe(
      'Tracker is offline.',
    )
    await act(async () => click(TEST_ID.kanbanBoardRetry))
    expect(byId(TEST_ID.kanbanList)).toBeTruthy()
    expect(queryId(TEST_ID.kanbanBoardError)).toBeNull()
  })

  it('rule 9: a disabled plugin shows its error with the way to the settings', async () => {
    const message = 'Kanban plugin "plane" is disabled. Enable it in Settings > Plugins.'
    vi.mocked(app.kanban.listBoard).mockRejectedValue({
      nekodeAppError: true,
      code: 'validation',
      message,
    })
    const onConfigure = vi.fn()
    render(<KanbanBoard app={app} projectId="p1" onConfigure={onConfigure} />)
    expect((await screen.findByTestId(TEST_ID.kanbanBoardError)).textContent).toBe(message)
    click(TEST_ID.kanbanBoardConfigure)
    expect(onConfigure).toHaveBeenCalledOnce()
  })

  it('rule 9: an invalid task file shows its error with Try again, not a missing source', async () => {
    const message = '.nekode/tasks.json is not a valid task list.'
    vi.mocked(app.kanban.listBoard).mockRejectedValueOnce({
      nekodeAppError: true,
      code: 'validation',
      message,
    })
    render(<KanbanBoard app={app} projectId="p1" onConfigure={vi.fn()} />)
    expect((await screen.findByTestId(TEST_ID.kanbanBoardError)).textContent).toBe(message)
    expect(queryId(TEST_ID.kanbanBoardUnconfigured)).toBeNull()
    await act(async () => click(TEST_ID.kanbanBoardRetry))
    expect(byId(TEST_ID.kanbanList)).toBeTruthy()
  })

  it('rule 9: an empty board points to New task, which works', async () => {
    vi.mocked(app.kanban.listBoard).mockResolvedValue({ ...BOARD, items: [] })
    render(<KanbanBoard app={app} projectId="p1" onConfigure={vi.fn()} />)
    await screen.findByRole('heading', { name: 'No tasks yet' })
    expect(byId(TEST_ID.kanbanBoardEmpty).textContent).toContain('New task')
    // Nothing to sort or search (rule 4).
    expect(queryId(TEST_ID.kanbanSortBy)).toBeNull()
    expect(screen.queryByRole('textbox', { name: 'Search titles' })).toBeNull()
    click(TEST_ID.kanbanNewTask)
    expect(byId(TEST_ID.kanbanNewTaskForm)).toBeTruthy()
    expect(queryId(TEST_ID.kanbanBoardEmpty)).toBeNull()
  })

  it('rule 10: New subtask starts with Todo and Medium', async () => {
    localStorage.setItem(COLLAPSED_KEY, '[]')
    await open()
    fireEvent.click(row('NK-3'))
    click(TEST_ID.kanbanReviewNewSubtask)
    expect(fieldValue(TEST_ID.kanbanNewTaskStatus)).toBe('s1')
    expect(fieldValue(TEST_ID.kanbanNewTaskPriority)).toBe('medium')
  })
})

describe('writes and messages', () => {
  const created = { ...item('NK-9', 'Fresh', 's1'), stateName: 'Todo' }

  async function create(): Promise<void> {
    click(TEST_ID.kanbanNewTask)
    type(TEST_ID.kanbanNewTaskTitle, 'Fresh')
    await act(async () => click(TEST_ID.kanbanNewTaskCreate))
  }

  it('rules 12-13: Create clears the search, focuses the new task and confirms', async () => {
    vi.mocked(app.kanban.createItem).mockResolvedValue(created)
    await open()
    fireEvent.change(screen.getByRole('textbox', { name: 'Search titles' }), {
      target: { value: 'other' },
    })
    expect(queryId(testIdFor.kanbanItem('NK-1'))).toBeNull()
    await create()
    expect(screen.getByRole('textbox', { name: 'Search titles' })).toHaveProperty('value', '')
    expect(document.activeElement).toBe(rowTitle('NK-9'))
    // Opening a task or a form removes a draft message (rule 6), not a confirmation.
    fireEvent.click(row('NK-1'))
    expect(noticeText()).toBe('NK-9 created in Todo.')
    click(TEST_ID.kanbanReviewBack)
    click(TEST_ID.kanbanNewTask)
    expect(noticeText()).toBe('NK-9 created in Todo.')
    expect(fieldValue(TEST_ID.kanbanNewTaskTitle)).toBe('')
  })

  it('rule 12: Create focuses the group of the new task when it is collapsed', async () => {
    localStorage.setItem(COLLAPSED_KEY, JSON.stringify(['s1']))
    vi.mocked(app.kanban.createItem).mockResolvedValue(created)
    await open()
    await create()
    expect(queryId(testIdFor.kanbanItem('NK-9'))).toBeNull()
    expect(document.activeElement).toBe(byId(testIdFor.kanbanGroupToggle('s1')))
  })

  it('rule 12: Create focuses the group of the new task when it is closed by default', async () => {
    vi.mocked(app.kanban.createItem).mockResolvedValue({
      ...created,
      stateId: 's3',
      stateName: 'Done',
      stateGroup: 'completed',
    })
    await open()
    await create()
    expect(queryId(testIdFor.kanbanItem('NK-9'))).toBeNull()
    expect(document.activeElement).toBe(byId(testIdFor.kanbanGroupToggle('s3')))
  })

  it('rule 13: a failed Create keeps its error in the form and gives no confirmation', async () => {
    vi.mocked(app.kanban.createItem).mockRejectedValue(refuse('No access.'))
    await open()
    await create()
    expect(within(byId(TEST_ID.kanbanNewTaskForm)).getByRole('alert').textContent).toBe(
      'No access.',
    )
    expect(noticeText()).toBeNull()
  })

  it('rule 13: a changed field and a saved text confirm; a failed one does not', async () => {
    const update = vi.mocked(app.kanban.updateItem)
    await open()
    fireEvent.click(row('NK-2'))

    update.mockRejectedValueOnce(refuse('No access.'))
    await act(async () => type(TEST_ID.kanbanReviewPriority, 'high'))
    expect(screen.getByRole('alert').textContent).toBe('No access.')
    expect(noticeText()).toBeNull()

    update.mockResolvedValueOnce({ ...CHILD, priority: 'high' })
    await act(async () => type(TEST_ID.kanbanReviewPriority, 'high'))
    expect(noticeText()).toBe('NK-2: priority changed to High.')

    update.mockResolvedValueOnce({ ...CHILD, stateId: 's2', stateName: 'Done' })
    await act(async () => type(TEST_ID.kanbanReviewStatus, 's2'))
    expect(noticeText()).toBe('NK-2: status changed to Done.')

    update.mockResolvedValueOnce({ ...CHILD, parentId: OTHER.id })
    await act(async () => type(TEST_ID.kanbanReviewParent, OTHER.id))
    expect(noticeText()).toBe('NK-2 is a subtask of NK-3.')

    update.mockResolvedValueOnce({ ...CHILD, title: 'Renamed' })
    click(TEST_ID.kanbanReviewEdit)
    type(TEST_ID.kanbanReviewEditTitle, 'Renamed')
    await act(async () => {
      fireEvent.keyDown(byId(TEST_ID.kanbanReviewEditTitle), { key: 'Enter', ctrlKey: true })
    })
    expect(shownTitle()).toBe('Renamed')
    expect(noticeText()).toBe('NK-2 saved.')
  })

  it('a failed Save of a task that was left keeps the draft and says so', async () => {
    let reject!: (cause: unknown) => void
    vi.mocked(app.kanban.updateItem).mockReturnValue(
      new Promise((_resolve, no) => {
        reject = no
      }),
    )
    await open()
    fireEvent.click(row('NK-1'))
    click(TEST_ID.kanbanReviewEdit)
    type(TEST_ID.kanbanReviewEditTitle, 'Better title')
    click(TEST_ID.kanbanReviewEditSave)
    click(TEST_ID.kanbanReviewBack)
    await act(async () => reject(refuse('No access.')))
    expect(noticeText()).toBe('No access. Changes kept as a draft. Open NK-1 to continue.')
    fireEvent.click(row('NK-1'))
    expect(fieldValue(TEST_ID.kanbanReviewEditTitle)).toBe('Better title')
    expect(byId(TEST_ID.kanbanReviewEditError).textContent).toContain('No access.')
  })

  it('rule 13: stands above the toasts it would overlap and never moves back down', () => {
    const box = { top: 700, bottom: 740, left: 400, right: 700 }
    const toast = { top: 680, bottom: 760, left: 650, right: 1000 }
    expect(noticeLift(box, [], 0)).toBe(0)
    expect(noticeLift(box, [{ ...toast, left: 710 }], 0)).toBe(0)
    const lift = noticeLift(box, [toast], 0)
    expect(box.bottom - lift).toBeLessThan(toast.top)
    expect(noticeLift(box, [], lift)).toBe(lift)
    const higher = { ...toast, top: 590, bottom: 670 }
    expect(box.bottom - noticeLift(box, [toast, higher], lift)).toBeLessThan(higher.top)
  })

  it('rule 13: a toast shown after the message lifts it', async () => {
    const place = (top: number, bottom: number): DOMRect =>
      ({ top, bottom, left: 400, right: 700 }) as DOMRect
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement,
    ) {
      if (this.className === 'notification-toast') return place(680, 760)
      const lift = Number(/-(\d+)px/.exec(this.style.transform)?.[1] ?? 0)
      return place(700 - lift, 740 - lift)
    })
    await open()
    click(TEST_ID.kanbanNewTask)
    type(TEST_ID.kanbanNewTaskTitle, 'Wanted')
    click(TEST_ID.kanbanNewTaskCancel)
    const message = byId(TEST_ID.kanbanNotice)
    expect(message.style.transform).toBe('')
    const toast = document.createElement('div')
    toast.className = 'notification-toast'
    document.body.append(toast)
    await waitFor(() => expect(message.getBoundingClientRect().bottom).toBeLessThan(680))
    const lifted = message.style.transform
    toast.remove()
    await act(async () => undefined)
    expect(message.style.transform).toBe(lifted)
  })
})

describe('place of the shell message (task-board.voice-one)', () => {
  it('is below the action row and an open Task progress panel, but at the bottom on the board', () => {
    const bars: [string, number][] = [
      ['nk-action-row', 80],
      ['task-progress-session-panel', 290],
    ]
    const added = bars.map(([className, bottom]) => {
      const bar = document.createElement('div')
      bar.className = className
      bar.getBoundingClientRect = () => ({ top: 0, left: 0, right: 900, bottom }) as DOMRect
      document.body.append(bar)
      return bar
    })
    const notice = { id: 1, text: 'Finish it first.', topic: 'info' } as const
    const shell = (onBoard: boolean) => (
      <KanbanNotice notice={notice} onClose={vi.fn()} shell onBoard={onBoard} />
    )
    const { rerender } = render(shell(false))
    const region = byId(TEST_ID.kanbanNotice).parentElement as HTMLElement
    expect(region.style.top).toBe('298px')
    rerender(shell(true))
    expect(region.style.top).toBe('')
    expect(region.className).toContain('bottom-10')
    rerender(shell(false))
    expect(region.style.top).toBe('298px')
    expect(region.className).not.toContain('bottom-10')
    // A panel as high as the window leaves the message inside the window.
    if (added[1]) {
      added[1].getBoundingClientRect = () => ({ bottom: window.innerHeight }) as DOMRect
    }
    fireEvent(window, new Event('resize'))
    expect(region.style.top).toBe(`${window.innerHeight - 16}px`)
    for (const bar of added) bar.remove()
  })
})
