import type { AppApi, KanbanComment } from '@shared/ipc-contract'
import {
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TEST_ID, testIdFor } from '../../lib/test-ids'
import { restoreClipboard, stubClipboard } from '../../test/clipboard-stub'
import { kanbanBoardFixture, kanbanWorkItem } from '../../test/kanban-fixtures'
import {
  KanbanItemReview,
  type KanbanItemReviewProps,
  type ReviewSubtasks,
  ReviewTextMenu,
  useReviewComments,
} from './KanbanItemReview'

afterEach(() => {
  cleanup()
  restoreClipboard()
})

const ITEM = { ...kanbanWorkItem('NK-1', 'First task', 's1'), stateName: 'Backlog' }

function renderReview(overrides: Partial<KanbanItemReviewProps> = {}): KanbanItemReviewProps {
  const props: KanbanItemReviewProps = {
    item: ITEM,
    states: kanbanBoardFixture.states,
    statusValue: 'Backlog',
    statusError: null,
    priorityValue: null,
    priorityError: null,
    fieldsDisabled: false,
    resumeEnabled: false,
    comments: [],
    commentsLoading: false,
    commentsError: null,
    onStart: vi.fn(),
    onResume: vi.fn(),
    onStatusChange: vi.fn(),
    onPriorityChange: vi.fn(),
    textDraft: null,
    textError: null,
    onEditText: vi.fn(),
    onTextDraftChange: vi.fn(),
    onSaveText: vi.fn(),
    onKeepText: vi.fn(),
    onCancelText: vi.fn(),
    onCopyText: vi.fn(),
    ...overrides,
  }
  render(<KanbanItemReview {...props} />)
  return props
}

describe('KanbanItemReview text edit (NEKODE-196)', () => {
  it('shows Edit with read-only text and asks the board to start editing', () => {
    const props = renderReview()
    expect(screen.queryByTestId(TEST_ID.kanbanReviewEditForm)).toBeNull()
    fireEvent.click(screen.getByTestId(TEST_ID.kanbanReviewEdit))
    expect(props.onEditText).toHaveBeenCalledTimes(1)
  })

  it('disables Edit while a review write is in flight', () => {
    renderReview({ fieldsDisabled: true })
    expect((screen.getByTestId(TEST_ID.kanbanReviewEdit) as HTMLButtonElement).disabled).toBe(true)
  })

  it('replaces the title and description with the form, the plain-text note, and the error', () => {
    const props = renderReview({
      textDraft: { title: 'Draft title', description: 'Draft body' },
      textError: 'Could not update the task.',
    })
    expect(screen.queryByTestId(TEST_ID.kanbanReviewEdit)).toBeNull()
    expect(screen.queryByTestId(TEST_ID.kanbanReviewTitle)).toBeNull()
    expect(screen.queryByTestId(TEST_ID.kanbanReviewDescription)).toBeNull()
    const title = screen.getByLabelText('Title') as HTMLInputElement
    const description = screen.getByLabelText('Description') as HTMLTextAreaElement
    expect(title.value).toBe('Draft title')
    expect(description.value).toBe('Draft body')
    expect(screen.getByTestId(TEST_ID.kanbanReviewEditNote).textContent).toBe(
      'The description is saved as plain text. Formatting from the tracker, such as headings, lists, and links, is not kept.',
    )
    expect(screen.getByTestId(TEST_ID.kanbanReviewEditError).textContent).toBe(
      'Could not update the task.',
    )

    fireEvent.change(title, { target: { value: 'New title' } })
    expect(props.onTextDraftChange).toHaveBeenLastCalledWith({
      title: 'New title',
      description: 'Draft body',
    })
    fireEvent.change(description, { target: { value: 'New body' } })
    expect(props.onTextDraftChange).toHaveBeenLastCalledWith({
      title: 'Draft title',
      description: 'New body',
    })
    fireEvent.click(screen.getByTestId(TEST_ID.kanbanReviewEditSave))
    expect(props.onSaveText).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByTestId(TEST_ID.kanbanReviewEditCancel))
    expect(props.onCancelText).toHaveBeenCalledTimes(1)
  })

  it('blocks Save for a blank title with the reason, and Escape keeps the draft', () => {
    const props = renderReview({ textDraft: { title: '   ', description: '' } })
    const save = screen.getByTestId(TEST_ID.kanbanReviewEditSave) as HTMLButtonElement
    expect(save.disabled).toBe(true)
    expect(save.title).toBe('Enter a title first.')
    expect(screen.getByText('(required)')).toBeTruthy()
    fireEvent.keyDown(screen.getByLabelText('Title'), { key: 'Enter', ctrlKey: true })
    fireEvent.submit(screen.getByTestId(TEST_ID.kanbanReviewEditForm))
    expect(props.onSaveText).not.toHaveBeenCalled()
    fireEvent.keyDown(screen.getByLabelText('Title'), { key: 'Escape' })
    expect(props.onKeepText).toHaveBeenCalledTimes(1)
    expect(props.onCancelText).not.toHaveBeenCalled()
  })

  // NEKODE-277 rule 14.
  it('saves on Ctrl+Enter from both fields without a newline', () => {
    const props = renderReview({ textDraft: { title: 'Draft title', description: '' } })
    for (const label of ['Title', 'Description']) {
      const field = screen.getByLabelText(label)
      expect(fireEvent.keyDown(field, { key: 'Enter', ctrlKey: true })).toBe(false)
      fireEvent.keyDown(field, { key: 'Enter', ctrlKey: true, altKey: true })
    }
    expect(props.onSaveText).toHaveBeenCalledTimes(2)
  })

  // NEKODE-277 rule 5.
  it('orders the fields Status, Priority, Parent', () => {
    const subtasks: ReviewSubtasks = {
      items: [ITEM],
      parentValue: null,
      parentError: null,
      onParentChange: vi.fn(),
      onOpenItem: vi.fn(),
      onNewSubtask: vi.fn(),
    }
    renderReview({ subtasks })
    const selects = screen.getByTestId(TEST_ID.kanbanReview).querySelectorAll('select')
    expect([...selects].map((select) => select.dataset.testid)).toEqual([
      TEST_ID.kanbanReviewStatus,
      TEST_ID.kanbanReviewPriority,
      TEST_ID.kanbanReviewParent,
    ])
  })

  it('locks the form while saving: no Save, Cancel, or Escape', () => {
    const props = renderReview({
      textDraft: { title: 'Draft title', description: '' },
      fieldsDisabled: true,
    })
    expect((screen.getByTestId(TEST_ID.kanbanReviewEditSave) as HTMLButtonElement).disabled).toBe(
      true,
    )
    expect((screen.getByTestId(TEST_ID.kanbanReviewEditCancel) as HTMLButtonElement).disabled).toBe(
      true,
    )
    expect((screen.getByLabelText('Title') as HTMLInputElement).disabled).toBe(true)
    fireEvent.keyDown(screen.getByTestId(TEST_ID.kanbanReviewEditForm), { key: 'Escape' })
    fireEvent.keyDown(screen.getByTestId(TEST_ID.kanbanReviewEditForm), {
      key: 'Enter',
      ctrlKey: true,
    })
    expect(props.onSaveText).not.toHaveBeenCalled()
    expect(props.onKeepText).not.toHaveBeenCalled()
    expect(props.onCancelText).not.toHaveBeenCalled()
  })

  it('does not open the copy menu from the edit fields', () => {
    const props = renderReview({ textDraft: { title: 'Draft title', description: '' } })
    fireEvent.contextMenu(screen.getByLabelText('Title'))
    fireEvent.contextMenu(screen.getByLabelText('Description'))
    expect(props.onCopyText).not.toHaveBeenCalled()
  })
})

describe('KanbanItemReview', () => {
  it('shows the ref, title, description fallback, and the empty comments state', () => {
    renderReview()
    expect(screen.getByTestId(TEST_ID.kanbanReviewTitle).textContent).toBe('First task')
    expect(screen.getByTestId(TEST_ID.kanbanReviewDescription).textContent).toBe('No description.')
    expect(screen.getByTestId(TEST_ID.kanbanReviewCommentsEmpty)).toBeTruthy()
  })

  it('renders comments, their loading state, and their typed error', () => {
    const comments: KanbanComment[] = [
      { id: 'c1', author: null, text: 'Hello', createdAt: 'not a date' },
    ]
    renderReview({ comments })
    const comment = screen.getByTestId(testIdFor.kanbanReviewComment('c1'))
    expect(comment.textContent).toContain('Unknown')
    expect(comment.textContent).toContain('Hello')
    expect(comment.textContent).toContain('not a date')
    cleanup()

    renderReview({ commentsLoading: true })
    expect(screen.getByText('Loading comments...')).toBeTruthy()
    cleanup()

    renderReview({ commentsError: 'Failed to load comments.' })
    expect(screen.getByTestId(TEST_ID.kanbanReviewCommentsError).textContent).toBe(
      'Failed to load comments.',
    )
  })

  it('saves Status and Priority through callbacks, None as null', () => {
    const props = renderReview({ priorityValue: 'urgent' })
    const priority = screen.getByTestId(TEST_ID.kanbanReviewPriority) as HTMLSelectElement
    expect(priority.value).toBe('urgent')

    fireEvent.change(priority, { target: { value: 'none' } })
    expect(props.onPriorityChange).toHaveBeenCalledWith(null)
    fireEvent.change(screen.getByTestId(TEST_ID.kanbanReviewStatus), {
      target: { value: 's3' },
    })
    expect(props.onStatusChange).toHaveBeenCalledWith('s3')
  })

  it('offers an unknown state name once and disables the selects during a write', () => {
    renderReview({ item: { ...ITEM, stateName: 'Archived' }, statusValue: 'Archived' })
    const status = screen.getByTestId(TEST_ID.kanbanReviewStatus) as HTMLSelectElement
    expect([...status.options].map((option) => option.value)).toEqual([
      's1',
      's2',
      's3',
      'Archived',
    ])
    expect([...status.options].map((option) => option.textContent)).toEqual([
      'Backlog',
      'In Progress',
      'Done',
      'Archived',
    ])
    cleanup()

    renderReview({ fieldsDisabled: true, statusError: 'Nope', priorityError: 'No' })
    expect((screen.getByTestId(TEST_ID.kanbanReviewStatus) as HTMLSelectElement).disabled).toBe(
      true,
    )
    expect((screen.getByTestId(TEST_ID.kanbanReviewPriority) as HTMLSelectElement).disabled).toBe(
      true,
    )
    expect(screen.getByTestId(TEST_ID.kanbanReviewError).textContent).toBe('Nope')
    expect(screen.getByTestId(TEST_ID.kanbanReviewPriorityError).textContent).toBe('No')
  })

  it('routes Start and Resume and opens the copy menu only off controls', () => {
    const props = renderReview({ resumeEnabled: true })
    expect(
      (screen.getByTestId(testIdFor.kanbanItemStart('NK-1')) as HTMLButtonElement).disabled,
    ).toBe(true)
    fireEvent.click(screen.getByTestId(testIdFor.kanbanItemResume('NK-1')))
    expect(props.onResume).toHaveBeenCalledWith(ITEM)

    fireEvent.contextMenu(screen.getByTestId(TEST_ID.kanbanReviewStatus))
    expect(props.onCopyText).not.toHaveBeenCalled()
    fireEvent.contextMenu(screen.getByTestId(TEST_ID.kanbanReviewTitle), {
      clientX: 5,
      clientY: 6,
    })
    expect(props.onCopyText).toHaveBeenCalledWith('', 5, 6)
  })
})

describe('ReviewTextMenu', () => {
  it('copies the captured text and closes, and disables Copy for blank text', async () => {
    const clipboard = stubClipboard()
    const onClose = vi.fn()
    const onNotice = vi.fn()
    render(<ReviewTextMenu text="picked" x={1} y={2} onClose={onClose} onNotice={onNotice} />)
    fireEvent.click(screen.getByRole('menuitem', { name: 'Copy' }))
    await waitFor(() => {
      expect(onClose).toHaveBeenCalledTimes(1)
    })
    expect(clipboard.writeText).toHaveBeenCalledWith('picked')
    expect(onNotice).toHaveBeenCalledExactlyOnceWith('Selection copied to the clipboard.')
    cleanup()

    render(<ReviewTextMenu text="  " x={1} y={2} onClose={onClose} onNotice={onNotice} />)
    expect((screen.getByRole('menuitem', { name: 'Copy' }) as HTMLButtonElement).disabled).toBe(
      true,
    )
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(2)
  })

  it('shows the copy error when the clipboard rejects', async () => {
    stubClipboard({ writeText: vi.fn(() => Promise.reject(new Error('denied'))) })
    const onClose = vi.fn()
    const onNotice = vi.fn()
    render(<ReviewTextMenu text="picked" x={1} y={2} onClose={onClose} onNotice={onNotice} />)
    fireEvent.click(screen.getByRole('menuitem', { name: 'Copy' }))
    expect((await screen.findByRole('alert')).textContent).toBe('Could not copy to the clipboard.')
    expect(onClose).not.toHaveBeenCalled()
    expect(onNotice).not.toHaveBeenCalled()
  })

  it('keeps the menu inside the viewport when opened at the right edge', () => {
    const originalInnerWidth = window.innerWidth
    const originalInnerHeight = window.innerHeight
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 800 })
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 600 })
    try {
      render(<ReviewTextMenu text="picked" x={790} y={40} onClose={vi.fn()} onNotice={vi.fn()} />)
      const menu = screen.getByRole('menu', { name: 'Copy selection' })
      const panel = menu.firstElementChild as HTMLElement
      const left = Number.parseFloat(panel.style.left)
      const top = Number.parseFloat(panel.style.top)
      // 800 - estimated width 200 - padding 8. The click at 790 would paint off-screen.
      expect(left).toBe(592)
      expect(top).toBe(40)
      expect(left).toBeGreaterThanOrEqual(8)
      expect(left).toBeLessThan(790)
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: originalInnerWidth })
      Object.defineProperty(window, 'innerHeight', {
        configurable: true,
        value: originalInnerHeight,
      })
    }
  })
})

describe('useReviewComments', () => {
  it('loads comments for the open ref, reports a typed error, and clears on close', async () => {
    const comments: KanbanComment[] = [{ id: 'c1', author: 'A', text: 'T', createdAt: null }]
    const getComments = vi
      .fn()
      .mockResolvedValueOnce(comments)
      .mockRejectedValueOnce({ nekodeAppError: true, code: 'network', message: 'Offline' })
    const app = { kanban: { getComments } } as unknown as AppApi
    const { result, rerender } = renderHook(
      ({ ref }: { ref: string | null }) => useReviewComments(app, 'p1', ref),
      { initialProps: { ref: null as string | null } },
    )
    expect(result.current).toEqual({ comments: null, loading: false, error: null })
    expect(getComments).not.toHaveBeenCalled()

    rerender({ ref: 'NK-1' })
    expect(result.current.loading).toBe(true)
    await waitFor(() => {
      expect(result.current).toEqual({ comments, loading: false, error: null })
    })
    expect(getComments).toHaveBeenCalledWith('p1', 'NK-1')

    rerender({ ref: 'NK-2' })
    await waitFor(() => {
      expect(result.current).toEqual({ comments: null, loading: false, error: 'Offline' })
    })

    rerender({ ref: null })
    expect(result.current).toEqual({ comments: null, loading: false, error: null })
    expect(getComments).toHaveBeenCalledTimes(2)
  })
})

// Subtasks amendment (NEKODE-212) rules 12, 13 and 15.
describe('KanbanItemReview subtasks', () => {
  const sub = (ref: string, title: string, parentRef?: string, stateName = 'Backlog') => ({
    ...kanbanWorkItem(ref, title, 's1'),
    stateName,
    ...(parentRef === undefined ? {} : { parentId: `id-${parentRef}` }),
  })
  // NK-2 is the reviewed item: parent NK-1, children NK-4 then NK-3, grandchild NK-5.
  const REVIEWED = sub('NK-2', 'Reviewed', 'NK-1')
  const ITEMS = [
    sub('NK-1', 'Parent task'),
    REVIEWED,
    sub('NK-4', 'Later child', 'NK-2', 'Done'),
    sub('NK-3', 'Child task', 'NK-2', 'In Progress'),
    sub('NK-5', 'Grandchild', 'NK-4'),
    sub('NK-6', 'Unrelated'),
  ]
  function subtasks(overrides: Partial<ReviewSubtasks> = {}): ReviewSubtasks {
    return {
      items: ITEMS,
      parentValue: 'id-NK-1',
      parentError: null,
      onParentChange: vi.fn(),
      onOpenItem: vi.fn(),
      onNewSubtask: vi.fn(),
      ...overrides,
    }
  }

  it('shows the parent as a button named by ref and title that opens its review', () => {
    const parts = subtasks()
    renderReview({ item: REVIEWED, subtasks: parts })
    expect(screen.getByTestId(TEST_ID.kanbanReviewParentLine).textContent).toBe(
      'Parent:NK-1 Parent task',
    )
    fireEvent.click(screen.getByRole('button', { name: 'NK-1 Parent task' }))
    expect(parts.onOpenItem).toHaveBeenCalledWith('NK-1')
  })

  it('shows a parent missing from the loaded items without a button', () => {
    renderReview({
      item: sub('NK-9', 'Orphan', 'GONE'),
      subtasks: subtasks({ parentValue: 'id-GONE' }),
    })
    expect(screen.getByTestId(TEST_ID.kanbanReviewParentLine).textContent).toBe(
      'Parent:not on this board',
    )
    expect(screen.queryByTestId(TEST_ID.kanbanReviewParentOpen)).toBeNull()
    const parent = screen.getByLabelText('Parent') as HTMLSelectElement
    expect(parent.value).toBe('id-GONE')
    expect(parent.selectedOptions[0]?.textContent).toBe('Not on this board')
    expect(parent.selectedOptions[0]?.disabled).toBe(true)
  })

  it('shows a current parent that cyclic data makes a descendant as a disabled ref and title', () => {
    // NK-4 is a child of NK-2, so it is excluded from NK-2's options.
    renderReview({ item: REVIEWED, subtasks: subtasks({ parentValue: 'id-NK-4' }) })
    const parent = screen.getByLabelText('Parent') as HTMLSelectElement
    expect(parent.value).toBe('id-NK-4')
    expect(parent.selectedOptions[0]?.textContent).toBe('NK-4 Later child')
    expect(parent.selectedOptions[0]?.disabled).toBe(true)
    expect(
      [...parent.options].filter((option) => !option.disabled).map((option) => option.textContent),
    ).toEqual(['None', 'NK-1 Parent task', 'NK-6 Unrelated'])
  })

  it('lists direct children in board order with status, each opening its review, then New subtask', () => {
    const parts = subtasks()
    renderReview({ item: REVIEWED, subtasks: parts })
    const section = screen.getByRole('region', { name: 'Subtasks' })
    expect(
      within(section)
        .getAllByRole('listitem')
        .map((row) => row.textContent),
    ).toEqual(['NK-4 Later childDone', 'NK-3 Child taskIn Progress'])
    fireEvent.click(within(section).getByRole('button', { name: 'NK-3 Child task' }))
    expect(parts.onOpenItem).toHaveBeenCalledWith('NK-3')
    fireEvent.click(within(section).getByRole('button', { name: 'New subtask' }))
    expect(parts.onNewSubtask).toHaveBeenCalledTimes(1)
  })

  it('shows only New subtask and no parent line for an item without parent or children', () => {
    renderReview({ item: sub('NK-6', 'Unrelated'), subtasks: subtasks({ parentValue: null }) })
    const section = screen.getByRole('region', { name: 'Subtasks' })
    expect(within(section).queryAllByRole('listitem')).toEqual([])
    expect(within(section).getByRole('button', { name: 'New subtask' })).toBeTruthy()
    expect(screen.queryByTestId(TEST_ID.kanbanReviewParentLine)).toBeNull()
  })

  it('offers None and every loaded item except the item and its descendants, and writes the choice', () => {
    const parts = subtasks()
    renderReview({ item: REVIEWED, subtasks: parts })
    const parent = screen.getByLabelText('Parent') as HTMLSelectElement
    expect(parent.value).toBe('id-NK-1')
    expect([...parent.options].map((option) => option.textContent)).toEqual([
      'None',
      'NK-1 Parent task',
      'NK-6 Unrelated',
    ])
    fireEvent.change(parent, { target: { value: 'id-NK-6' } })
    fireEvent.change(parent, { target: { value: '' } })
    expect(parts.onParentChange).toHaveBeenNthCalledWith(1, 'id-NK-6')
    expect(parts.onParentChange).toHaveBeenNthCalledWith(2, null)
  })

  it('disables Parent with the other review fields and shows its error', () => {
    renderReview({
      item: REVIEWED,
      fieldsDisabled: true,
      subtasks: subtasks({ parentError: 'Plane rejected the parent.' }),
    })
    expect((screen.getByLabelText('Parent') as HTMLSelectElement).disabled).toBe(true)
    expect((screen.getByTestId(TEST_ID.kanbanReviewStatus) as HTMLSelectElement).disabled).toBe(
      true,
    )
    expect(screen.getByTestId(TEST_ID.kanbanReviewParentError).textContent).toBe(
      'Plane rejected the parent.',
    )
  })

  it('shows no subtask text, section or control without the capability', () => {
    renderReview({ item: REVIEWED })
    expect(screen.queryByTestId(TEST_ID.kanbanReviewParentLine)).toBeNull()
    expect(screen.queryByTestId(TEST_ID.kanbanReviewSubtasks)).toBeNull()
    expect(screen.queryByTestId(TEST_ID.kanbanReviewParent)).toBeNull()
    expect(screen.queryByText('New subtask')).toBeNull()
  })
})
