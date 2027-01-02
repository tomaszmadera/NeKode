import type {
  AppApi,
  KanbanBoard as KanbanBoardData,
  KanbanComment,
  ResumeSourceDiscovery,
  WorkItem,
} from '@shared/ipc-contract'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TEST_ID, testIdFor } from '../../lib/test-ids'
import { restoreClipboard, stubClipboard } from '../../test/clipboard-stub'
import { kanbanBoardFixture as fixture, kanbanWorkItem as item } from '../../test/kanban-fixtures'
import { KanbanBoard } from './KanbanBoard'
import { KanbanSessions } from './KanbanSessions'
import type { KanbanToolbarControls } from './kanban-board-logic'

// The stored preferences are addressed by their literal key text: the key is
// the persistence contract, so it must not be derived from the code under test.
const COLLAPSED_KEY_P1 = 'nekode.kanban-collapsed-states.v1.p1'
const SORT_KEY_P1 = 'nekode.kanban-sort.v1.p1'

// Read-only board surface (spec kanban-adapter-interface Behaviour 14, AC14):
// the grouped list in adapter order, item review, and every inline state
// (loading, ready groups, empty board, typed error, not-configured with a
// working Configure callback), plus the refresh icon re-running the load.

afterEach(() => {
  cleanup()
  localStorage.clear()
})

function deferred<T>(): {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (error: unknown) => void
} {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((yes, no) => {
    resolve = yes
    reject = no
  })
  return { promise, resolve, reject }
}

function listedKanbanItemIds(group: HTMLElement): Array<string | null> {
  return within(group)
    .getAllByTestId(/^kanban-item-NK-/)
    .map((element) => element.getAttribute('data-testid'))
}

describe('cached background refresh', () => {
  it('deduplicates activation while the first request is pending and preserves an empty snapshot on failure', async () => {
    const pending = deferred<KanbanBoardData>()
    const listBoard = vi
      .fn()
      .mockReturnValueOnce(pending.promise)
      .mockRejectedValueOnce({ nekodeAppError: true, code: 'timeout', message: 'Timed out' })
    const app = appWith(listBoard)
    const onConfigure = vi.fn()
    const ui = render(<KanbanBoard app={app} projectId="p1" onConfigure={onConfigure} active />)
    ui.rerender(<KanbanBoard app={app} projectId="p1" onConfigure={onConfigure} active={false} />)
    ui.rerender(<KanbanBoard app={app} projectId="p1" onConfigure={onConfigure} active />)
    expect(listBoard).toHaveBeenCalledTimes(1)
    await act(async () => pending.resolve({ states: [], items: [] }))
    fireEvent.click(screen.getByTestId(TEST_ID.kanbanBoardRefresh))
    expect((await screen.findByRole('alert')).textContent).toBe('Timed out')
    expect(screen.getByTestId(TEST_ID.kanbanBoardEmpty)).toBeTruthy()
  })

  it('disposes removed and invalidated sessions and excludes their late responses', async () => {
    const old = deferred<KanbanBoardData>()
    const fresh = deferred<KanbanBoardData>()
    const removed = deferred<KanbanBoardData>()
    const listBoard = vi
      .fn()
      .mockReturnValueOnce(old.promise)
      .mockReturnValueOnce(fresh.promise)
      .mockReturnValueOnce(removed.promise)
      .mockResolvedValueOnce({ states: [], items: [] })
    const app = appWith(listBoard)
    const onConfigure = vi.fn()
    const ui = render(
      <KanbanSessions
        app={app}
        projectIds={new Set(['p1'])}
        activeProjectId="p1"
        versions={{}}
        onConfigure={onConfigure}
      />,
    )
    ui.rerender(
      <KanbanSessions
        app={app}
        projectIds={new Set(['p1'])}
        activeProjectId="p1"
        versions={{ p1: 1 }}
        onConfigure={onConfigure}
      />,
    )
    await act(async () => old.resolve(fixture))
    expect(screen.queryByTestId(testIdFor.kanbanItem('NK-1'))).toBeNull()
    await act(async () => fresh.resolve({ ...fixture, items: [item('NEW', 'New binding', 's1')] }))
    expect(screen.getByTestId(testIdFor.kanbanItem('NEW'))).toBeTruthy()
    fireEvent.click(screen.getByTestId(TEST_ID.kanbanBoardRefresh))
    ui.rerender(
      <KanbanSessions
        app={app}
        projectIds={new Set()}
        activeProjectId={null}
        versions={{ p1: 1 }}
        onConfigure={onConfigure}
      />,
    )
    await act(async () => removed.resolve(fixture))
    expect(screen.queryByTestId(TEST_ID.kanbanBoard)).toBeNull()
    ui.rerender(
      <KanbanSessions
        app={app}
        projectIds={new Set(['p1'])}
        activeProjectId="p1"
        versions={{ p1: 1 }}
        onConfigure={onConfigure}
      />,
    )
    await screen.findByTestId(TEST_ID.kanbanBoardEmpty)
    expect(screen.queryByTestId(testIdFor.kanbanItem('NK-1'))).toBeNull()
    expect(listBoard).toHaveBeenCalledTimes(4)
  })
  it('keeps content, DOM identity, view and scroll while reactivating and reconciling snapshots', async () => {
    const pending = deferred<KanbanBoardData>()
    const listBoard = vi.fn().mockResolvedValueOnce(fixture).mockReturnValueOnce(pending.promise)
    const app = appWith(listBoard)
    const onConfigure = vi.fn()
    const ui = render(<KanbanBoard app={app} projectId="p1" onConfigure={onConfigure} active />)
    const unchanged = await screen.findByTestId(testIdFor.kanbanItem('NK-1'))
    const root = screen.getByTestId(TEST_ID.kanbanBoard)
    root.scrollTop = 180
    ui.rerender(<KanbanBoard app={app} projectId="p1" onConfigure={onConfigure} active={false} />)
    ui.rerender(<KanbanBoard app={app} projectId="p1" onConfigure={onConfigure} active />)
    expect(screen.getByTestId(testIdFor.kanbanItem('NK-1'))).toBe(unchanged)
    const refreshBtn = screen.getByTestId(TEST_ID.kanbanBoardRefresh) as HTMLButtonElement
    expect(refreshBtn.disabled).toBe(true)
    expect(screen.queryByRole('status')).toBeNull()
    expect(root.scrollTop).toBe(180)
    expect(screen.getByTestId(TEST_ID.kanbanList)).toBeTruthy()
    fireEvent.click(screen.getByTestId(TEST_ID.kanbanBoardRefresh))
    expect(listBoard).toHaveBeenCalledTimes(2)
    await act(async () =>
      pending.resolve({
        states: fixture.states.map((s) =>
          s.id === 's2' ? { ...s, order: 0, name: 'Working' } : s,
        ),
        items: [
          item('NK-9', 'New task', 's1'),
          fixture.items[0],
          { ...fixture.items[2], title: 'Moved task', stateId: 's1' },
        ],
      }),
    )
    expect(screen.queryByTestId(testIdFor.kanbanItem('NK-3'))).toBeNull()
    expect(screen.getByTestId(testIdFor.kanbanItem('NK-1'))).toBe(unchanged)
    const groups = screen.getAllByTestId(/^kanban-list-group-/)
    expect(groups[0]?.getAttribute('data-testid')).toBe(testIdFor.kanbanListGroup('s2'))
    expect(within(groups[0] as HTMLElement).getByText('Working')).toBeTruthy()
    const backlog = screen.getByTestId(testIdFor.kanbanListGroup('s1'))
    expect(listedKanbanItemIds(backlog)).toEqual([
      testIdFor.kanbanItem('NK-9'),
      testIdFor.kanbanItem('NK-2'),
      testIdFor.kanbanItem('NK-1'),
    ])
    expect(root.scrollTop).toBe(180)
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('retains and updates review, keeps cached data after failure, retries and closes a removed review', async () => {
    const pending = deferred<KanbanBoardData>()
    const listBoard = vi
      .fn()
      .mockResolvedValueOnce(fixture)
      .mockReturnValueOnce(pending.promise)
      .mockRejectedValueOnce({ nekodeAppError: true, code: 'network', message: 'Offline' })
      .mockResolvedValueOnce({ ...fixture, items: [] })
    render(<KanbanBoard app={appWith(listBoard)} projectId="p1" onConfigure={vi.fn()} />)
    fireEvent.click(await screen.findByTestId(testIdFor.kanbanItemTitle('NK-1')))
    const review = screen.getByTestId(TEST_ID.kanbanReview)
    fireEvent.click(screen.getByTestId(TEST_ID.kanbanBoardRefresh))
    expect(screen.getByTestId(TEST_ID.kanbanReview)).toBe(review)
    await act(async () =>
      pending.resolve({
        ...fixture,
        items: fixture.items.map((i) =>
          i.ref === 'NK-1' ? { ...i, title: 'Edited', description: 'New description' } : i,
        ),
      }),
    )
    expect(screen.getByTestId(TEST_ID.kanbanReview)).toBe(review)
    expect(screen.getByTestId(TEST_ID.kanbanReviewTitle).textContent).toBe('Edited')
    fireEvent.click(screen.getByTestId(TEST_ID.kanbanBoardRefresh))
    expect((await screen.findByRole('alert')).textContent).toBe('Offline')
    expect(screen.getByTestId(TEST_ID.kanbanReview)).toBe(review)
    fireEvent.click(screen.getByTestId(TEST_ID.kanbanBoardRefresh))
    await waitFor(() => expect(screen.queryByTestId(TEST_ID.kanbanReview)).toBeNull())
    expect(screen.getByTestId(TEST_ID.kanbanBoardEmpty)).toBeTruthy()
    expect(listBoard).toHaveBeenCalledTimes(4)
  })

  it.each(['validation', 'not_found'])('clears cached data on binding error %s', async (code) => {
    const listBoard = vi
      .fn()
      .mockResolvedValueOnce(fixture)
      .mockRejectedValueOnce({ nekodeAppError: true, code, message: 'Binding unavailable' })
    render(<KanbanBoard app={appWith(listBoard)} projectId="p1" onConfigure={vi.fn()} />)
    await screen.findByTestId(testIdFor.kanbanItem('NK-1'))
    fireEvent.click(screen.getByTestId(TEST_ID.kanbanBoardRefresh))
    await waitFor(() => expect(screen.queryByTestId(testIdFor.kanbanItem('NK-1'))).toBeNull())
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('cleans up in-flight requests when load is superseded by project change', async () => {
    const p1Deferred = deferred<KanbanBoardData>()
    const p2Deferred = deferred<KanbanBoardData>()
    const listBoard = vi
      .fn()
      .mockReturnValueOnce(p1Deferred.promise)
      .mockReturnValueOnce(p2Deferred.promise)
    const ui = render(<KanbanBoard app={appWith(listBoard)} projectId="p1" onConfigure={vi.fn()} />)
    expect(listBoard).toHaveBeenCalledWith('p1')

    // Switch project to p2 while p1 load is in flight
    ui.rerender(<KanbanBoard app={appWith(listBoard)} projectId="p2" onConfigure={vi.fn()} />)
    expect(listBoard).toHaveBeenCalledWith('p2')

    // p1 load resolves late - should be ignored cleanly without crashing or setting p1 data
    await act(async () => p1Deferred.resolve(fixture))
    expect(screen.queryByTestId(testIdFor.kanbanItem('NK-1'))).toBeNull()

    // p2 load resolves
    await act(async () =>
      p2Deferred.resolve({
        states: [{ id: 'p2-s1', name: 'Todo', group: 'unstarted', order: 1 }],
        items: [item('P2-1', 'Project 2 Task', 'p2-s1')],
      }),
    )
    expect(await screen.findByTestId(testIdFor.kanbanItem('P2-1'))).toBeTruthy()
    expect(screen.queryByTestId(testIdFor.kanbanItem('NK-1'))).toBeNull()
  })
})

function appWith(listBoard: AppApi['kanban']['listBoard']): AppApi {
  return {
    // The New task form reads the AI Dictation profile.
    ai: { consumersList: vi.fn().mockResolvedValue([]) },
    kanban: {
      listBoard,
      getComments: vi.fn().mockResolvedValue([]),
    },
    resumeSources: {
      binding: vi.fn().mockResolvedValue({ projectId: 'p1', templateId: 'tmpl-1' }),
      availability: vi.fn(async () => ({
        projectId: 'p1',
        templateId: 'tmpl-1',
        revision: 1,
        candidates: [
          'NK-1',
          'NK-2',
          'NK-3',
          'A-1',
          'B-1',
          'NEW',
          'ITEM-1',
          'ITEM-2',
          'DEMO-1',
          'TASK-1',
        ].map((id) => ({
          token: `tok-${id}`,
          id,
          title: id,
          displayPath: `h/${id}.md`,
          modifiedAt: new Date().toISOString(),
        })),
        rejections: [],
      })),
      onChanged: vi.fn(),
    },
  } as unknown as AppApi
}

describe('kanban board — columns (spec Behaviour 14, AC14)', () => {
  it('orders columns by the adapter order key and lists item titles underneath', async () => {
    const listBoard = vi.fn().mockResolvedValue(fixture)
    render(<KanbanBoard app={appWith(listBoard)} projectId="p1" onConfigure={vi.fn()} />)

    const backlog = await screen.findByTestId(testIdFor.kanbanListGroup('s1'))
    // Groups follow the adapter `order` (s1=1, s2=2, s3=3), not the array order.
    const columnIds = screen
      .getAllByTestId(/^kanban-list-group-/)
      .map((element) => element.getAttribute('data-testid'))
    expect(columnIds).toEqual([
      testIdFor.kanbanListGroup('s1'),
      testIdFor.kanbanListGroup('s2'),
      testIdFor.kanbanListGroup('s3'),
    ])
    // State name is the heading; the item titles sit underneath.
    expect(within(backlog).getByText('Backlog')).toBeTruthy()
    expect(within(backlog).getByTestId(testIdFor.kanbanItem('NK-1')).textContent).toContain(
      'First task',
    )
    expect(within(backlog).getByTestId(testIdFor.kanbanItem('NK-3')).textContent).toContain(
      'Third task',
    )
    // Items are grouped by their state, never leaked into another column.
    const started = screen.getByTestId(testIdFor.kanbanListGroup('s2'))
    expect(within(started).getByTestId(testIdFor.kanbanItem('NK-2')).textContent).toContain(
      'Second task',
    )
    expect(within(started).queryByTestId(testIdFor.kanbanItem('NK-1'))).toBeNull()
    expect(listBoard).toHaveBeenCalledTimes(1)
  })

  it('renders unmatched-state items in a trailing column instead of dropping them', async () => {
    const listBoard = vi.fn().mockResolvedValue({
      states: [{ id: 's1', name: 'Backlog', group: 'backlog', order: 1 }],
      items: [
        item('NK-1', 'Known task', 's1'),
        { ...item('NK-2', 'Orphan task', 'sx'), stateName: 'Ghost state' },
      ],
    } satisfies KanbanBoardData)
    render(<KanbanBoard app={appWith(listBoard)} projectId="p1" onConfigure={vi.fn()} />)

    const orphan = await screen.findByTestId(testIdFor.kanbanListGroup('sx'))
    expect(within(orphan).getByText('Ghost state')).toBeTruthy()
    expect(within(orphan).getByTestId(testIdFor.kanbanItem('NK-2')).textContent).toContain(
      'Orphan task',
    )
    // The unmatched group trails the adapter-ordered states.
    expect(
      screen
        .getAllByTestId(/^kanban-list-group-/)
        .map((element) => element.getAttribute('data-testid')),
    ).toEqual([testIdFor.kanbanListGroup('s1'), testIdFor.kanbanListGroup('sx')])
  })

  it('does not treat a board with items but no states as empty', async () => {
    const listBoard = vi.fn().mockResolvedValue({
      states: [],
      items: [{ ...item('NK-9', 'Orphan', 'sx'), stateName: 'Ghost state' }],
    } satisfies KanbanBoardData)
    render(<KanbanBoard app={appWith(listBoard)} projectId="p1" onConfigure={vi.fn()} />)

    expect(await screen.findByTestId(testIdFor.kanbanListGroup('sx'))).toBeTruthy()
    expect(screen.queryByTestId(TEST_ID.kanbanBoardEmpty)).toBeNull()
  })
})

describe('kanban board — header (spec Behaviour 14, AC14)', () => {
  it('opens on the list, with an icon refresh on the right and no board view', async () => {
    render(
      <KanbanBoard
        app={appWith(vi.fn().mockResolvedValue(richBoard()))}
        projectId="p1"
        onConfigure={vi.fn()}
      />,
    )

    expect(await screen.findByTestId(TEST_ID.kanbanList)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Board view' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'List view' })).toBeNull()

    const title = screen.getByRole('heading', { name: 'Tasks' })
    const refresh = screen.getByLabelText('Refresh')
    expect(refresh.tagName).toBe('BUTTON')
    expect(refresh.textContent).toBe('')
    expect(title.compareDocumentPosition(refresh) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })
})

describe('kanban board — inline states (spec Behaviour 14, AC14)', () => {
  it('shows the loading state until the load resolves', () => {
    // A load that never settles keeps the surface in its loading phase.
    const listBoard = vi.fn().mockReturnValue(new Promise<KanbanBoardData>(() => undefined))
    render(<KanbanBoard app={appWith(listBoard)} projectId="p1" onConfigure={vi.fn()} />)
    expect(screen.getByTestId(TEST_ID.kanbanBoardLoading)).toBeTruthy()
  })

  it('shows the empty-board state when the adapter returns no states', async () => {
    const listBoard = vi.fn().mockResolvedValue({ states: [], items: [] })
    render(<KanbanBoard app={appWith(listBoard)} projectId="p1" onConfigure={vi.fn()} />)
    expect(await screen.findByTestId(TEST_ID.kanbanBoardEmpty)).toBeTruthy()
    expect(screen.queryByTestId(TEST_ID.kanbanBoardUnconfigured)).toBeNull()
  })

  it('shows a typed error inline (never a toast or a Configure button)', async () => {
    const listBoard = vi.fn().mockRejectedValue({
      nekodeAppError: true,
      code: 'network',
      message: 'Backend unreachable.',
    })
    render(<KanbanBoard app={appWith(listBoard)} projectId="p1" onConfigure={vi.fn()} />)
    const error = await screen.findByTestId(TEST_ID.kanbanBoardError)
    expect(error.textContent).toContain('Backend unreachable.')
    expect(error.getAttribute('role')).toBe('alert')
    expect(screen.queryByTestId(TEST_ID.kanbanBoardConfigure)).toBeNull()
  })

  it('treats the unconfigured validation error as the not-configured state with a Configure button', async () => {
    const listBoard = vi.fn().mockRejectedValue({
      nekodeAppError: true,
      code: 'validation',
      message: 'No Kanban adapter is configured for project "p1".',
    })
    const onConfigure = vi.fn()
    render(<KanbanBoard app={appWith(listBoard)} projectId="p1" onConfigure={onConfigure} />)
    const unconfigured = await screen.findByTestId(TEST_ID.kanbanBoardUnconfigured)
    // project-home spec Behaviour 6: Tasks wording, no Kanban in the setup copy.
    expect(unconfigured.textContent).toContain(
      'No task source is configured for this project. Connect one in Project Settings to see its tasks.',
    )
    expect(unconfigured.textContent).not.toMatch(/kanban/i)
    expect(screen.queryByTestId(TEST_ID.kanbanBoardError)).toBeNull()
    fireEvent.click(screen.getByTestId(TEST_ID.kanbanBoardConfigure))
    expect(onConfigure).toHaveBeenCalledTimes(1)
  })
})

describe('kanban board — load count and refresh (spec Behaviour 14, AC14)', () => {
  it('loads exactly once on mount and does not re-fire on re-render', async () => {
    const listBoard = vi.fn().mockResolvedValue(fixture)
    const app = appWith(listBoard)
    const view = render(<KanbanBoard app={app} projectId="p1" onConfigure={vi.fn()} />)
    await screen.findByTestId(testIdFor.kanbanListGroup('s1'))
    expect(listBoard).toHaveBeenCalledTimes(1)
    view.rerender(<KanbanBoard app={app} projectId="p1" onConfigure={vi.fn()} />)
    await waitFor(() => expect(listBoard).toHaveBeenCalledTimes(1))
  })

  it('re-runs the load when the refresh control is used', async () => {
    const changed: KanbanBoardData = {
      states: [{ id: 's1', name: 'Backlog', group: 'backlog', order: 1 }],
      items: [item('NK-9', 'Refreshed task', 's1')],
    }
    const listBoard = vi.fn().mockResolvedValueOnce(fixture).mockResolvedValueOnce(changed)
    render(<KanbanBoard app={appWith(listBoard)} projectId="p1" onConfigure={vi.fn()} />)
    await screen.findByTestId(testIdFor.kanbanListGroup('s1'))

    fireEvent.click(screen.getByTestId(TEST_ID.kanbanBoardRefresh))
    expect(await screen.findByTestId(testIdFor.kanbanItem('NK-9'))).toBeTruthy()
    expect(listBoard).toHaveBeenCalledTimes(2)
    // The stale column content is gone with the refreshed board.
    expect(screen.queryByTestId(testIdFor.kanbanItem('NK-2'))).toBeNull()
  })
})

const longTitle = 'Write the migration notes for the session scroll fix and keep every word'

function copyBoard(): KanbanBoardData {
  return {
    states: [{ id: 's1', name: 'Backlog', group: 'backlog', order: 1 }],
    items: [
      { ...item('NK-1', 'First task', 's1'), url: ' https://plane.example/NK-1 ' },
      { ...item('NK-2', 'Second task', 's1'), url: null },
      { ...item('NK-3', 'Third task', 's1'), url: '   ' },
    ],
  }
}

function richBoard(): KanbanBoardData {
  return {
    states: [
      { id: 's1', name: 'Backlog', group: 'backlog', order: 1 },
      { id: 's2', name: 'Done', group: 'completed', order: 2 },
    ],
    items: [
      {
        ...item('NK-1', longTitle, 's1'),
        description: 'Line one\n\nLine two',
        priority: 'high',
        stateName: 'Backlog',
      },
      {
        ...item('NK-2', 'Second task', 's1'),
        description: null,
        priority: null,
        stateName: 'Backlog',
      },
    ],
  }
}

describe('kanban board: list view and item review (spec Behaviour 14, AC14)', () => {
  it('shows separate slug and title columns with the priority label and no inline editor', async () => {
    render(
      <KanbanBoard
        app={appWith(vi.fn().mockResolvedValue(richBoard()))}
        projectId="p1"
        onConfigure={vi.fn()}
      />,
    )

    await screen.findByTestId(TEST_ID.kanbanList)
    const groups = screen
      .getAllByTestId(/^kanban-list-group-/)
      .map((element) => element.getAttribute('data-testid'))
    expect(groups).toEqual([testIdFor.kanbanListGroup('s1'), testIdFor.kanbanListGroup('s2')])
    const row = within(screen.getByTestId(testIdFor.kanbanListGroup('s1'))).getByTestId(
      testIdFor.kanbanItem('NK-1'),
    )
    const slug = within(row).getByTestId(testIdFor.kanbanItemRef('NK-1'))
    const title = within(row).getByTestId(testIdFor.kanbanItemTitle('NK-1'))
    // Column separation: the slug and the title are their own cells with their
    // own text, and no separate link element carries either.
    expect(slug.textContent).toBe('NK-1')
    expect(title.textContent).toBe(longTitle)
    expect(within(row).queryByTestId('kanban-item-link-NK-1')).toBeNull()
    // The priority label sits beside the title text, never inside it; the row
    // carries no inline status editor.
    expect(title.textContent).not.toContain('High')
    expect(within(row).getByText('High')).toBeTruthy()
    expect(within(row).queryByRole('combobox')).toBeNull()
    const blank = within(screen.getByTestId(testIdFor.kanbanListGroup('s1'))).getByTestId(
      testIdFor.kanbanItem('NK-2'),
    )
    // None renders nothing in the priority cell: no dot and no label.
    const blankPriority = within(blank).getByTestId(testIdFor.kanbanItemPriority('NK-2'))
    expect(blankPriority.textContent).toBe('')
    expect(within(blank).queryByTestId(testIdFor.kanbanItemPriorityDot('NK-2'))).toBeNull()
    expect(within(blank).getByTestId(testIdFor.kanbanItemRef('NK-2')).textContent).toBe('NK-2')
    expect(within(blank).getByTestId(testIdFor.kanbanItemTitle('NK-2')).textContent).toBe(
      'Second task',
    )
  })

  it('applies priority-specific dot colours on the board item rows', async () => {
    const boardWithPriorities: KanbanBoardData = {
      states: [{ id: 's1', name: 'Todo', group: 'unstarted', order: 1 }],
      items: [
        { ...item('NK-1', 'Low item', 's1'), priority: 'low' },
        { ...item('NK-2', 'Medium item', 's1'), priority: 'medium' },
        { ...item('NK-3', 'High item', 's1'), priority: 'high' },
        { ...item('NK-4', 'Urgent item', 's1'), priority: 'urgent' },
        { ...item('NK-5', 'None item', 's1'), priority: null },
      ],
    }
    const listBoard = vi.fn().mockResolvedValue(boardWithPriorities)
    render(<KanbanBoard app={appWith(listBoard)} projectId="p1" onConfigure={vi.fn()} />)
    await screen.findByTestId(TEST_ID.kanbanList)

    const noneRow = screen.getByTestId(testIdFor.kanbanItem('NK-5'))

    // The four dots name existing theme tokens, so the row keeps one palette.
    const dotColor = (ref: string): string =>
      within(screen.getByTestId(testIdFor.kanbanItem(ref))).getByTestId(
        testIdFor.kanbanItemPriorityDot(ref),
      ).style.backgroundColor
    expect(dotColor('NK-1')).toBe('var(--color-info)')
    expect(dotColor('NK-2')).toBe('var(--color-warning)')
    expect(dotColor('NK-3')).toBe('var(--color-usage-stale)')
    expect(dotColor('NK-4')).toBe('var(--color-error)')
    expect(within(noneRow).queryByTestId(testIdFor.kanbanItemPriorityDot('NK-5'))).toBeNull()
  })

  it('opens a review with the full title and the description, then Back returns to the list', async () => {
    render(
      <KanbanBoard
        app={appWith(vi.fn().mockResolvedValue(richBoard()))}
        projectId="p1"
        onConfigure={vi.fn()}
      />,
    )
    fireEvent.click(await screen.findByTestId(testIdFor.kanbanItemTitle('NK-1')))

    const review = await screen.findByTestId(TEST_ID.kanbanReview)
    const title = within(review).getByTestId(TEST_ID.kanbanReviewTitle)
    const priority = within(review).getByTestId(TEST_ID.kanbanReviewPriority)
    const status = within(review).getByTestId(TEST_ID.kanbanReviewStatus)
    const columns = title.parentElement?.parentElement
    // Full review content: the whole title, the description verbatim, and the
    // ref, priority and status.
    expect(title.textContent).toBe(longTitle)
    // Column separation: the title column holds the title; the controls column
    // holds the priority and status controls.
    expect(columns?.children[0]?.contains(title)).toBe(true)
    expect(columns?.children[1]?.contains(priority)).toBe(true)
    expect(columns?.children[1]?.contains(status)).toBe(true)
    expect(columns?.children[0]?.contains(priority)).toBe(false)
    const back = screen.getByTestId(TEST_ID.kanbanReviewBack)
    expect(back.textContent).toBe('Back')
    expect(review.textContent).toContain('NK-1')
    expect(review.textContent).toContain('High')
    expect(review.textContent).toContain('Backlog')
    expect(within(review).getByTestId(TEST_ID.kanbanReviewDescription).textContent).toBe(
      'Line one\n\nLine two',
    )
    expect(screen.queryByTestId(TEST_ID.kanbanList)).toBeNull()

    fireEvent.click(back)
    expect(screen.queryByTestId(TEST_ID.kanbanReview)).toBeNull()
    expect(screen.getByTestId(TEST_ID.kanbanList)).toBeTruthy()
    expect(screen.queryByTestId(/^kanban-column-/)).toBeNull()
  })
})

describe('live title filtering (NEKODE-117)', () => {
  it('filters hundreds of loaded titles from the first character and restores the full source on every edit', async () => {
    const board = {
      states: fixture.states,
      items: Array.from({ length: 500 }, (_, index) =>
        item(`NK-${index}`, index % 2 === 0 ? `Alpha ${index}` : `Beta ${index}`, 's1'),
      ),
    }
    const listBoard = vi.fn().mockResolvedValue(board)
    const app = appWith(listBoard)
    render(<KanbanBoard app={app} projectId="p1" onConfigure={vi.fn()} />)
    await screen.findByTestId(testIdFor.kanbanItem('NK-0'))
    const search = screen.getByRole('textbox', { name: 'Search titles' })
    fireEvent.change(search, { target: { value: 'b' } })
    expect(screen.queryByTestId(testIdFor.kanbanItem('NK-0'))).toBeNull()
    expect(screen.getAllByTestId(/^kanban-item-NK-/)).toHaveLength(250)
    fireEvent.change(search, { target: { value: '  LpH  ' } })
    expect(screen.getAllByTestId(/^kanban-item-NK-/)).toHaveLength(250)
    expect(screen.getByTestId(testIdFor.kanbanItem('NK-0'))).toBeTruthy()
    fireEvent.change(search, { target: { value: 'NK-' } })
    expect(screen.getByRole('status').textContent).toBe(
      'No matching tasks. Clear the search to see all tasks.',
    )
    expect(screen.queryByTestId(TEST_ID.kanbanBoardEmpty)).toBeNull()
    fireEvent.change(search, { target: { value: '   ' } })
    expect(screen.getAllByTestId(/^kanban-item-NK-/)).toHaveLength(500)
    fireEvent.change(search, { target: { value: 'missing' } })
    fireEvent.click(screen.getByRole('button', { name: 'Clear search' }))
    expect(search).toHaveProperty('value', '')
    expect(document.activeElement).toBe(search)
    expect(screen.getAllByTestId(/^kanban-item-NK-/)).toHaveLength(500)
    expect(listBoard).toHaveBeenCalledTimes(1)
    expect(app.resumeSources.availability).toHaveBeenCalledTimes(1)
  })

  it('reveals collapsed matches, counts and sorts results, then restores the saved collapse state', async () => {
    localStorage.setItem(COLLAPSED_KEY_P1, JSON.stringify(['s1']))
    const board = {
      ...fixture,
      items: [
        { ...item('NK-10', 'Match low', 's1'), priority: 'low' as const },
        { ...item('NK-2', 'Match urgent', 's1'), priority: 'urgent' as const },
        { ...item('NK-1', 'Other', 's2'), description: 'Match' },
      ],
    }
    render(
      <KanbanBoard
        app={appWith(vi.fn().mockResolvedValue(board))}
        projectId="p1"
        onConfigure={vi.fn()}
      />,
    )
    await screen.findByTestId(testIdFor.kanbanGroupToggle('s1'))
    const search = screen.getByRole('textbox', { name: 'Search titles' })
    fireEvent.change(search, { target: { value: 'match' } })
    const group = screen.getByTestId(testIdFor.kanbanListGroup('s1'))
    const toggle = within(group).getByTestId(testIdFor.kanbanGroupToggle('s1'))
    expect(within(toggle).getByText('2')).toBeTruthy()
    expect(toggle).toHaveProperty('disabled', true)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(screen.queryByTestId(testIdFor.kanbanListGroup('s2'))).toBeNull()
    expect(screen.queryByTestId(testIdFor.kanbanListGroup('s3'))).toBeNull()
    fireEvent.change(screen.getByTestId(TEST_ID.kanbanSortBy), { target: { value: 'priority' } })
    expect(listedKanbanItemIds(group)).toEqual([
      testIdFor.kanbanItem('NK-2'),
      testIdFor.kanbanItem('NK-10'),
    ])
    fireEvent.click(screen.getByTestId(TEST_ID.kanbanSortDirection))
    expect(listedKanbanItemIds(group)).toEqual([
      testIdFor.kanbanItem('NK-10'),
      testIdFor.kanbanItem('NK-2'),
    ])
    fireEvent.keyDown(search, { key: 'Escape' })
    expect(search).toHaveProperty('value', '')
    expect(toggle).toHaveProperty('disabled', false)
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByTestId(testIdFor.kanbanItem('NK-2'))).toBeNull()
    expect(localStorage.getItem(COLLAPSED_KEY_P1)).toBe(JSON.stringify(['s1']))
    expect(screen.getByTestId(testIdFor.kanbanListGroup('s2'))).toBeTruthy()
  })

  it('retains the query through review and applies it to refreshed and locally written items', async () => {
    const created = item('NK-8', 'First added', 's1')
    const listBoard = vi
      .fn()
      .mockResolvedValueOnce(fixture)
      .mockResolvedValue({
        ...fixture,
        items: [item('NK-4', 'First refreshed', 's1'), item('NK-5', 'Other refreshed', 's1')],
      })
    const app = appWith(listBoard)
    app.kanban.createItem = vi.fn().mockResolvedValue(created)
    app.kanban.updateItem = vi
      .fn()
      .mockResolvedValue({ ...fixture.items[0], title: 'Changed title' })
    render(<KanbanBoard app={app} projectId="p1" onConfigure={vi.fn()} />)
    await screen.findByTestId(testIdFor.kanbanItem('NK-1'))
    const search = screen.getByRole('textbox', { name: 'Search titles' })
    fireEvent.change(search, { target: { value: 'first' } })
    fireEvent.click(screen.getByTestId(testIdFor.kanbanItemTitle('NK-1')))
    fireEvent.change(screen.getByTestId(TEST_ID.kanbanReviewPriority), {
      target: { value: 'high' },
    })
    await waitFor(() => expect(app.kanban.updateItem).toHaveBeenCalled())
    await waitFor(() =>
      expect(screen.getByTestId(TEST_ID.kanbanReviewPriority)).toHaveProperty('disabled', false),
    )
    fireEvent.click(screen.getByTestId(TEST_ID.kanbanReviewBack))
    expect(screen.getByRole('textbox', { name: 'Search titles' })).toHaveProperty('value', 'first')
    expect(screen.getByRole('status').textContent).toBe(
      'No matching tasks. Clear the search to see all tasks.',
    )
    fireEvent.click(screen.getByTestId(TEST_ID.kanbanNewTask))
    fireEvent.change(screen.getByTestId(TEST_ID.kanbanNewTaskStatus), {
      target: { value: 's1' },
    })
    fireEvent.change(screen.getByTestId(TEST_ID.kanbanNewTaskTitle), {
      target: { value: created.title },
    })
    fireEvent.click(screen.getByTestId(TEST_ID.kanbanNewTaskCreate))
    await screen.findByTestId(testIdFor.kanbanItem('NK-8'))
    // Create clears the search (NEKODE-277 rule 12).
    expect(search).toHaveProperty('isConnected', false)
    expect(screen.getByRole('textbox', { name: 'Search titles' })).toHaveProperty('value', '')
    fireEvent.change(screen.getByRole('textbox', { name: 'Search titles' }), {
      target: { value: 'first' },
    })
    fireEvent.click(screen.getByTestId(TEST_ID.kanbanBoardRefresh))
    await screen.findByTestId(testIdFor.kanbanItem('NK-4'))
    expect(screen.queryByTestId(testIdFor.kanbanItem('NK-5'))).toBeNull()
    expect(screen.queryByTestId(testIdFor.kanbanItem('NK-8'))).toBeNull()
    expect(screen.getByRole('textbox', { name: 'Search titles' })).toHaveProperty('value', 'first')
    expect(listBoard).toHaveBeenCalledTimes(2)
  })

  it('retains independent in-memory queries in project sessions', async () => {
    const listBoard = vi.fn().mockResolvedValue(fixture)
    const app = appWith(listBoard)
    const reported: { controls: KanbanToolbarControls | null } = { controls: null }
    const onToolbarControls = (_id: string, next: KanbanToolbarControls | null): void => {
      if (next !== null) reported.controls = next
    }
    const props = {
      app,
      projectIds: new Set(['p1', 'p2']),
      versions: {},
      onConfigure: vi.fn(),
      onToolbarControls,
    }
    const ui = render(<KanbanSessions {...props} activeProjectId="p1" />)
    await waitFor(() => expect(reported.controls?.phase).toBe('ready'))
    act(() => reported.controls?.onSearchQueryChange('first'))
    expect(reported.controls?.searchQuery).toBe('first')
    ui.rerender(<KanbanSessions {...props} activeProjectId="p2" />)
    await waitFor(() => expect(reported.controls?.searchQuery).toBe(''))
    await waitFor(() => expect(reported.controls?.phase).toBe('ready'))
    act(() => reported.controls?.onSearchQueryChange('second'))
    ui.rerender(<KanbanSessions {...props} activeProjectId="p1" />)
    await waitFor(() => expect(reported.controls?.searchQuery).toBe('first'))
  })
})

describe('kanban list — collapsible status sections', () => {
  it('toggles collapse and expand on list section headers, updating aria-expanded and hiding items', async () => {
    const listBoard = vi.fn().mockResolvedValue(fixture)
    render(<KanbanBoard app={appWith(listBoard)} projectId="p1" onConfigure={vi.fn()} />)

    // Wait for list to render
    const toggleS1 = await screen.findByTestId(testIdFor.kanbanGroupToggle('s1'))
    expect(toggleS1.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByTestId(testIdFor.kanbanItem('NK-1'))).toBeTruthy()
    expect(screen.getByTestId(testIdFor.kanbanItem('NK-3'))).toBeTruthy()

    // Collapse section s1
    fireEvent.click(toggleS1)
    expect(toggleS1.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByTestId(testIdFor.kanbanItem('NK-1'))).toBeNull()
    expect(screen.queryByTestId(testIdFor.kanbanItem('NK-3'))).toBeNull()
    // Section s2 is still expanded
    expect(screen.getByTestId(testIdFor.kanbanItem('NK-2'))).toBeTruthy()

    // Expand section s1 back
    fireEvent.click(toggleS1)
    expect(toggleS1.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByTestId(testIdFor.kanbanItem('NK-1'))).toBeTruthy()
    expect(screen.getByTestId(testIdFor.kanbanItem('NK-3'))).toBeTruthy()
  })

  it('persists collapsed state in localStorage and restores it on remount', async () => {
    const listBoard = vi.fn().mockResolvedValue(fixture)
    const { unmount } = render(
      <KanbanBoard app={appWith(listBoard)} projectId="p1" onConfigure={vi.fn()} />,
    )

    const toggleS1 = await screen.findByTestId(testIdFor.kanbanGroupToggle('s1'))
    fireEvent.click(toggleS1)

    // Check localStorage
    const saved = localStorage.getItem(COLLAPSED_KEY_P1)
    expect(saved).not.toBeNull()
    expect(JSON.parse(saved as string)).toContain('s1')

    unmount()

    // Remount - s1 should start collapsed
    render(<KanbanBoard app={appWith(listBoard)} projectId="p1" onConfigure={vi.fn()} />)
    const newToggleS1 = await screen.findByTestId(testIdFor.kanbanGroupToggle('s1'))
    expect(newToggleS1.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByTestId(testIdFor.kanbanItem('NK-1'))).toBeNull()

    // Expanding it is saved too, so the defaults do not come back
    fireEvent.click(newToggleS1)
    expect(newToggleS1.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByTestId(testIdFor.kanbanItem('NK-1'))).toBeTruthy()
    expect(JSON.parse(localStorage.getItem(COLLAPSED_KEY_P1) ?? '')).toEqual(['s3'])
  })

  it('isolates collapsed states between different projects', async () => {
    localStorage.setItem(COLLAPSED_KEY_P1, JSON.stringify(['s1']))

    const listBoard = vi.fn().mockResolvedValue(fixture)
    const ui = render(<KanbanBoard app={appWith(listBoard)} projectId="p1" onConfigure={vi.fn()} />)

    // For p1, s1 is collapsed
    const toggleP1 = await screen.findByTestId(testIdFor.kanbanGroupToggle('s1'))
    expect(toggleP1.getAttribute('aria-expanded')).toBe('false')

    ui.unmount()

    // For p2, s1 is not collapsed
    render(<KanbanBoard app={appWith(listBoard)} projectId="p2" onConfigure={vi.fn()} />)
    const toggleP2 = await screen.findByTestId(testIdFor.kanbanGroupToggle('s1'))
    expect(toggleP2.getAttribute('aria-expanded')).toBe('true')
  })
})

describe('kanban list — sorting items', () => {
  it('renders sort controls in header on list view and re-sorts on user interaction', async () => {
    const boardWithUnsorted: KanbanBoardData = {
      states: [{ id: 's1', name: 'Backlog', group: 'backlog', order: 1 }],
      items: [
        { ...item('NK-10', 'Task 10', 's1'), priority: 'low' },
        { ...item('NK-2', 'Task 2', 's1'), priority: 'urgent' },
        { ...item('NK-1', 'Task 1', 's1'), priority: null },
      ],
    }

    const listBoard = vi.fn().mockResolvedValue(boardWithUnsorted)
    render(<KanbanBoard app={appWith(listBoard)} projectId="p1" onConfigure={vi.fn()} />)

    await screen.findByTestId(TEST_ID.kanbanList)

    const sortSelect = screen.getByTestId<HTMLSelectElement>(TEST_ID.kanbanSortBy)
    const directionBtn = screen.getByTestId(TEST_ID.kanbanSortDirection)
    expect(sortSelect.value).toBe('slug')
    expect(within(sortSelect).getByRole('option', { name: 'Slug' })).toBeTruthy()
    expect(within(sortSelect).getByRole('option', { name: 'Priority' })).toBeTruthy()
    expect(directionBtn.getAttribute('aria-label')).toBe('Sort descending')

    const s1Group = screen.getByTestId(testIdFor.kanbanListGroup('s1'))
    let itemRefs = listedKanbanItemIds(s1Group)
    expect(itemRefs).toEqual([
      testIdFor.kanbanItem('NK-10'),
      testIdFor.kanbanItem('NK-2'),
      testIdFor.kanbanItem('NK-1'),
    ])

    fireEvent.click(directionBtn)
    expect(directionBtn.getAttribute('aria-label')).toBe('Sort ascending')
    itemRefs = listedKanbanItemIds(s1Group)
    expect(itemRefs).toEqual([
      testIdFor.kanbanItem('NK-1'),
      testIdFor.kanbanItem('NK-2'),
      testIdFor.kanbanItem('NK-10'),
    ])

    fireEvent.change(sortSelect, { target: { value: 'priority' } })
    expect(sortSelect.value).toBe('priority')
    itemRefs = listedKanbanItemIds(s1Group)
    expect(itemRefs).toEqual([
      testIdFor.kanbanItem('NK-10'),
      testIdFor.kanbanItem('NK-2'),
      testIdFor.kanbanItem('NK-1'),
    ])

    fireEvent.click(directionBtn)
    expect(directionBtn.getAttribute('aria-label')).toBe('Sort descending')
    itemRefs = listedKanbanItemIds(s1Group)
    expect(itemRefs).toEqual([
      testIdFor.kanbanItem('NK-2'),
      testIdFor.kanbanItem('NK-10'),
      testIdFor.kanbanItem('NK-1'),
    ])
  })

  it('persists sort settings to localStorage and restores on remount', async () => {
    const boardWithUnsorted: KanbanBoardData = {
      states: [{ id: 's1', name: 'Backlog', group: 'backlog', order: 1 }],
      items: [
        { ...item('NK-10', 'Task 10', 's1'), priority: 'low' },
        { ...item('NK-2', 'Task 2', 's1'), priority: 'urgent' },
      ],
    }

    const listBoard = vi.fn().mockResolvedValue(boardWithUnsorted)
    const { unmount } = render(
      <KanbanBoard app={appWith(listBoard)} projectId="p1" onConfigure={vi.fn()} />,
    )

    const sortSelect = await screen.findByTestId<HTMLSelectElement>(TEST_ID.kanbanSortBy)
    const directionBtn = screen.getByTestId(TEST_ID.kanbanSortDirection)

    fireEvent.change(sortSelect, { target: { value: 'priority' } })
    fireEvent.click(directionBtn)

    const saved = localStorage.getItem(SORT_KEY_P1)
    expect(saved).not.toBeNull()
    expect(JSON.parse(saved as string)).toEqual({ sortBy: 'priority', direction: 'asc' })

    unmount()

    render(<KanbanBoard app={appWith(listBoard)} projectId="p1" onConfigure={vi.fn()} />)
    const newSelect = await screen.findByTestId<HTMLSelectElement>(TEST_ID.kanbanSortBy)
    const newDirection = screen.getByTestId(TEST_ID.kanbanSortDirection)
    expect(newSelect.value).toBe('priority')
    expect(newDirection.getAttribute('aria-label')).toBe('Sort ascending')
  })
})

describe('kanban work item controls (task launch navigation)', () => {
  it('opens the review from the row by click and from its link by Enter and Space, never from Start or Resume', async () => {
    render(
      <KanbanBoard
        app={appWith(vi.fn().mockResolvedValue(richBoard()))}
        projectId="p1"
        onConfigure={vi.fn()}
      />,
    )

    const row = await screen.findByTestId(testIdFor.kanbanItem('NK-1'))
    expect(within(row).getByTestId(testIdFor.kanbanItemStart('NK-1')).textContent).toBe('Start')
    expect((await within(row).findByTestId(testIdFor.kanbanItemResume('NK-1'))).textContent).toBe(
      'Resume',
    )

    const link = within(row).getByTestId(testIdFor.kanbanItemTitle('NK-1'))
    const slug = within(row).getByTestId(testIdFor.kanbanItemRef('NK-1'))
    const start = within(row).getByTestId(testIdFor.kanbanItemStart('NK-1'))
    const resume = await within(row).findByTestId(testIdFor.kanbanItemResume('NK-1'))
    // Start stays blocked while the item has a Resume.
    expect(start.hasAttribute('disabled')).toBe(true)
    // Submit guard re-pin: the row controls must carry type="button" so they
    // cannot trigger an accidental form submit.
    for (const control of [start, resume]) {
      expect(control.getAttribute('type')).toBe('button')
    }
    // The review-open controls are buttons and each one is reachable by focus.
    const buttons = within(row).getAllByRole('button')
    for (const control of [slug, link, resume]) {
      expect(buttons).toContain(control)
      control.focus()
      expect(document.activeElement).toBe(control)
    }

    start.focus()
    fireEvent.keyDown(start, { key: 'Enter' })
    fireEvent.keyDown(start, { key: ' ' })
    fireEvent.click(start)
    resume.focus()
    fireEvent.keyDown(resume, { key: 'Enter' })
    fireEvent.keyDown(resume, { key: ' ' })
    fireEvent.click(resume)
    expect(screen.queryByTestId(TEST_ID.kanbanReview)).toBeNull()
    expect(screen.queryByRole('dialog')).toBeNull()

    // NEKODE-277 rule 1: anywhere in the row outside its buttons.
    fireEvent.click(row)
    expect(screen.getByTestId(TEST_ID.kanbanReview)).toBeTruthy()
    fireEvent.click(screen.getByTestId(TEST_ID.kanbanReviewBack))
    fireEvent.click(within(screen.getByTestId(testIdFor.kanbanItem('NK-1'))).getByText('High'))
    expect(screen.getByTestId(TEST_ID.kanbanReview)).toBeTruthy()
    fireEvent.click(screen.getByTestId(TEST_ID.kanbanReviewBack))

    const entered = screen.getByTestId(testIdFor.kanbanItemTitle('NK-1'))
    entered.focus()
    fireEvent.keyDown(entered, { key: 'Enter' })
    expect(screen.getByTestId(TEST_ID.kanbanReview)).toBeTruthy()
    expect(screen.getByTestId(TEST_ID.kanbanReviewTitle).textContent).toBe(longTitle)
    fireEvent.click(screen.getByTestId(TEST_ID.kanbanReviewBack))

    const spaced = screen.getByTestId(testIdFor.kanbanItemTitle('NK-1'))
    spaced.focus()
    fireEvent.keyDown(spaced, { key: ' ' })
    expect(screen.getByTestId(TEST_ID.kanbanReview)).toBeTruthy()
    fireEvent.click(screen.getByTestId(TEST_ID.kanbanReviewBack))

    fireEvent.click(screen.getByTestId(testIdFor.kanbanItemTitle('NK-1')))
    expect(screen.getByTestId(TEST_ID.kanbanReview)).toBeTruthy()
    fireEvent.click(screen.getByTestId(TEST_ID.kanbanReviewBack))

    fireEvent.click(screen.getByTestId(testIdFor.kanbanItemRef('NK-1')))
    expect(screen.getByTestId(TEST_ID.kanbanReview)).toBeTruthy()
    fireEvent.click(screen.getByTestId(TEST_ID.kanbanReviewBack))
  })

  it('asks the host to open Resume and blocks Start when Resume exists', async () => {
    const onStart = vi.fn()
    const onResume = vi.fn()
    render(
      <KanbanBoard
        app={appWith(vi.fn().mockResolvedValue(richBoard()))}
        projectId="p1"
        onConfigure={vi.fn()}
        onStart={onStart}
        onResume={onResume}
      />,
    )
    const start = await screen.findByTestId(testIdFor.kanbanItemStart('NK-1'))
    await screen.findByTestId(testIdFor.kanbanItemResume('NK-1'))
    fireEvent.click(start)
    expect(onStart).not.toHaveBeenCalled()
    expect(screen.queryByTestId(TEST_ID.kanbanReview)).toBeNull()
    expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.click(await screen.findByTestId(testIdFor.kanbanItemResume('NK-1')))
    expect(onStart).not.toHaveBeenCalled()
    expect(onResume).toHaveBeenCalledTimes(1)
    expect(onResume.mock.calls[0]?.[0].ref).toBe('NK-1')
    expect(screen.queryByTestId(TEST_ID.kanbanReview)).toBeNull()
  })

  it('leaves Resume inert when the host wires no handler', async () => {
    render(
      <KanbanBoard
        app={appWith(vi.fn().mockResolvedValue(richBoard()))}
        projectId="p1"
        onConfigure={vi.fn()}
      />,
    )
    fireEvent.click(await screen.findByTestId(testIdFor.kanbanItemResume('NK-1')))
    expect(screen.queryByTestId(TEST_ID.kanbanReview)).toBeNull()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('renders Start and Resume on item review, matching availability rules and triggering launch handlers', async () => {
    const onStart = vi.fn()
    const onResume = vi.fn()
    const app = {
      kanban: {
        listBoard: vi.fn().mockResolvedValue(richBoard()),
        getComments: vi.fn().mockResolvedValue([]),
      },
      resumeSources: {
        binding: vi.fn().mockResolvedValue({ projectId: 'p1', templateId: 'tmpl-1' }),
        availability: vi.fn().mockResolvedValue({
          projectId: 'p1',
          templateId: 'tmpl-1',
          revision: 1,
          candidates: [
            {
              token: 'tok-NK-1',
              id: 'NK-1',
              title: 'NK-1',
              displayPath: 'h/NK-1.md',
              modifiedAt: new Date().toISOString(),
            },
          ],
          rejections: [],
        }),
        onChanged: vi.fn(),
      },
    } as unknown as AppApi

    render(
      <KanbanBoard
        app={app}
        projectId="p1"
        onConfigure={vi.fn()}
        onStart={onStart}
        onResume={onResume}
      />,
    )
    // Open review for NK-1 (which has an available handoff)
    fireEvent.click(await screen.findByTestId(testIdFor.kanbanItemTitle('NK-1')))
    const review = await screen.findByTestId(TEST_ID.kanbanReview)
    const reviewStart = within(review).getByTestId(testIdFor.kanbanItemStart('NK-1'))
    const reviewResume = await within(review).findByTestId(testIdFor.kanbanItemResume('NK-1'))

    // In review, Start is disabled because Resume is available
    expect(reviewStart.hasAttribute('disabled')).toBe(true)
    expect(reviewStart.textContent).toBe('Start')
    expect(reviewResume.textContent).toBe('Resume')

    // Clicking Start while disabled does not trigger onStart
    fireEvent.click(reviewStart)
    expect(onStart).not.toHaveBeenCalled()

    // Clicking Resume in review triggers onResume with the item
    fireEvent.click(reviewResume)
    expect(onResume).toHaveBeenCalledTimes(1)
    expect(onResume.mock.calls[0]?.[0].ref).toBe('NK-1')

    // Context menu on Start/Resume does not open review text menu
    fireEvent.contextMenu(reviewStart)
    fireEvent.contextMenu(reviewResume)
    expect(screen.queryByRole('menu', { name: 'Copy selection' })).toBeNull()

    // Return to list and open review for NK-2 (which has no handoff, so Resume is not available)
    fireEvent.click(screen.getByTestId(TEST_ID.kanbanReviewBack))
    fireEvent.click(await screen.findByTestId(testIdFor.kanbanItemTitle('NK-2')))
    const review2 = await screen.findByTestId(TEST_ID.kanbanReview)
    const review2Start = within(review2).getByTestId(testIdFor.kanbanItemStart('NK-2'))
    expect(within(review2).queryByTestId(testIdFor.kanbanItemResume('NK-2'))).toBeNull()
    expect(review2Start.hasAttribute('disabled')).toBe(false)

    // Clicking Start in review triggers onStart with the item
    fireEvent.click(review2Start)
    expect(onStart).toHaveBeenCalledTimes(1)
    expect(onStart.mock.calls[0]?.[0].ref).toBe('NK-2')
  })

  it('leaves review Start and Resume inert when the host wires no handler', async () => {
    render(
      <KanbanBoard
        app={appWith(vi.fn().mockResolvedValue(richBoard()))}
        projectId="p1"
        onConfigure={vi.fn()}
      />,
    )
    fireEvent.click(await screen.findByTestId(testIdFor.kanbanItemTitle('NK-1')))
    const review = await screen.findByTestId(TEST_ID.kanbanReview)
    const resume = await within(review).findByTestId(testIdFor.kanbanItemResume('NK-1'))
    fireEvent.click(resume)
    expect(screen.getByTestId(TEST_ID.kanbanReview)).toBe(review)
  })
})

describe('kanban item copy menu', () => {
  afterEach(() => {
    restoreClipboard()
  })

  async function renderCopyList(): Promise<void> {
    render(
      <KanbanBoard
        app={appWith(vi.fn().mockResolvedValue(copyBoard()))}
        projectId="p1"
        onConfigure={vi.fn()}
      />,
    )
    await screen.findByTestId(testIdFor.kanbanItemTitle('NK-1'))
  }

  it('copies the ref or the exact url from the link menu and closes on success', async () => {
    const writeText = vi.fn(() => Promise.resolve())
    stubClipboard({ writeText })
    await renderCopyList()
    const link = screen.getByTestId(testIdFor.kanbanItemTitle('NK-1'))
    expect(fireEvent.contextMenu(link)).toBe(false)
    expect(screen.getByRole('menuitem', { name: 'Copy slug' }).textContent).toBe('Copy slug')
    expect(screen.getByRole('menuitem', { name: 'Copy link' }).textContent).toBe('Copy link')
    fireEvent.click(screen.getByRole('menuitem', { name: 'Copy slug' }))
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('NK-1'))
    expect(screen.queryByRole('menu')).toBeNull()
    expect(screen.getByTestId(TEST_ID.kanbanNotice).textContent).toBe('NK-1 copied.')
    expect(screen.queryByTestId(TEST_ID.kanbanReview)).toBeNull()

    fireEvent.contextMenu(screen.getByTestId(testIdFor.kanbanItemTitle('NK-1')))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Copy link' }))
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(' https://plane.example/NK-1 '))
    expect(writeText).toHaveBeenCalledTimes(2)
    expect(screen.queryByRole('menu')).toBeNull()
    expect(screen.getByTestId(TEST_ID.kanbanNotice).textContent).toBe('Link to NK-1 copied.')
  })

  it('does not close the menu until the clipboard write succeeds', async () => {
    let finish: () => void = () => {}
    const writeText = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve
        }),
    )
    stubClipboard({ writeText })
    await renderCopyList()
    fireEvent.contextMenu(screen.getByTestId(testIdFor.kanbanItemTitle('NK-1')))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Copy slug' }))
    expect(writeText).toHaveBeenCalledWith('NK-1')
    expect(screen.getByRole('menu')).toBeTruthy()
    await act(async () => {
      finish()
    })
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
  })

  it.each([
    ['keeps a clipboard failure visible and does not treat it as success', 'reject'],
    ['shows a clipboard failure when the clipboard is missing', 'missing'],
  ] as Array<[string, 'reject' | 'missing']>)('%s', async (_title, cause) => {
    const writeText = cause === 'reject' ? vi.fn(() => Promise.reject(new Error('denied'))) : null
    stubClipboard(writeText === null ? { missing: true } : { writeText })
    await renderCopyList()
    fireEvent.contextMenu(screen.getByTestId(testIdFor.kanbanItemTitle('NK-1')))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Copy slug' }))
    expect((await screen.findByRole('alert')).textContent).toBe('Could not copy to the clipboard.')
    expect(screen.getByRole('menu')).toBeTruthy()
    if (cause === 'reject') {
      // A failed write is not a success: the item stays actionable and no
      // review side effect fires.
      expect(screen.getByRole('menuitem', { name: 'Copy slug' })).toBeTruthy()
      expect(screen.queryByTestId(TEST_ID.kanbanReview)).toBeNull()
      expect(screen.queryByTestId(TEST_ID.kanbanNotice)).toBeNull()
      expect(writeText).toHaveBeenCalledTimes(1)
    }
  })

  it('makes Copy link inactive when the url is null or blank, with the reason in the tooltip and on click', async () => {
    const writeText = vi.fn(() => Promise.resolve())
    stubClipboard({ writeText })
    await renderCopyList()
    for (const ref of ['NK-2', 'NK-3']) {
      fireEvent.contextMenu(screen.getByTestId(testIdFor.kanbanItemTitle(ref)))
      const copyLink = screen.getByRole('menuitem', { name: 'Copy link' }) as HTMLButtonElement
      const reason = 'This task has no link, because it is not in a tracker.'
      expect(copyLink.getAttribute('aria-disabled')).toBe('true')
      expect(copyLink.title).toBe(reason)
      fireEvent.click(copyLink)
      expect(writeText).not.toHaveBeenCalled()
      expect(screen.queryByRole('menu')).toBeNull()
      expect(screen.getByTestId(TEST_ID.kanbanNotice).textContent).toBe(reason)
    }
  })

  it('opens from the context-menu key or Shift+F10 and closes on Escape or an outside pointer', async () => {
    const writeText = vi.fn(() => Promise.resolve())
    stubClipboard({ writeText })
    await renderCopyList()
    const link = screen.getByTestId(testIdFor.kanbanItemTitle('NK-1'))
    link.focus()
    fireEvent.keyDown(link, { key: 'F10' })
    expect(screen.queryByRole('menu')).toBeNull()

    link.focus()
    fireEvent.keyDown(link, { key: 'ContextMenu' })
    expect(screen.getByRole('menuitem', { name: 'Copy slug' })).toBeTruthy()
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByRole('menu')).toBeNull()
    expect(writeText).not.toHaveBeenCalled()

    link.focus()
    fireEvent.keyDown(link, { key: 'F10', shiftKey: true })
    fireEvent.click(screen.getByRole('menu'))
    expect(screen.queryByRole('menu')).toBeNull()
    expect(writeText).not.toHaveBeenCalled()
  })

  // NEKODE-277 rule 2.
  it.each([
    ['the title', testIdFor.kanbanItemTitle('NK-1'), { key: 'F10', shiftKey: true }],
    ['the ref', testIdFor.kanbanItemRef('NK-1'), { key: 'ContextMenu' }],
  ])(
    'takes the focus from %s, moves it with the keys and gives it back',
    async (_name, id, key) => {
      const writeText = vi.fn(() => Promise.resolve())
      stubClipboard({ writeText })
      await renderCopyList()
      const opener = screen.getByTestId(id)
      const open = (): void => {
        opener.focus()
        fireEvent.keyDown(opener, key)
      }
      const press = (pressed: string): boolean =>
        fireEvent.keyDown(document.activeElement ?? document.body, { key: pressed })
      open()
      const slug = screen.getByRole('menuitem', { name: 'Copy slug' })
      const link = screen.getByRole('menuitem', { name: 'Copy link' })
      expect(document.activeElement).toBe(slug)
      // Windows sends this event when the key that opened the menu goes up.
      fireEvent.contextMenu(slug)
      expect(slug.isConnected).toBe(true)
      for (const [pressed, target] of [
        ['ArrowDown', link],
        ['ArrowDown', slug],
        ['ArrowUp', link],
        ['Home', slug],
        ['End', link],
      ] as const) {
        expect(press(pressed)).toBe(false)
        expect(document.activeElement).toBe(target)
      }
      expect(press('Escape')).toBe(false)
      expect(screen.queryByRole('menu')).toBeNull()
      expect(document.activeElement).toBe(opener)

      open()
      fireEvent.click(document.activeElement ?? document.body)
      await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
      expect(writeText).toHaveBeenCalledWith('NK-1')
      expect(document.activeElement).toBe(opener)

      open()
      // Tab closes the menu and moves on by itself.
      expect(press('Tab')).toBe(true)
      expect(screen.queryByRole('menu')).toBeNull()
    },
  )

  it('skips an inactive Copy link with the keys and returns the focus after its reason', async () => {
    stubClipboard({ writeText: vi.fn(() => Promise.resolve()) })
    await renderCopyList()
    const title = screen.getByTestId(testIdFor.kanbanItemTitle('NK-2'))
    title.focus()
    fireEvent.keyDown(title, { key: 'F10', shiftKey: true })
    const slug = screen.getByRole('menuitem', { name: 'Copy slug' })
    expect(document.activeElement).toBe(slug)
    for (const key of ['ArrowDown', 'ArrowUp', 'End', 'Home']) {
      expect(fireEvent.keyDown(document.activeElement ?? document.body, { key })).toBe(false)
      expect(document.activeElement).toBe(slug)
    }
    fireEvent.click(screen.getByRole('menuitem', { name: 'Copy link' }))
    expect(screen.queryByRole('menu')).toBeNull()
    expect(screen.getByTestId(TEST_ID.kanbanNotice).textContent).toContain('This task has no link')
    expect(document.activeElement).toBe(title)
  })

  it('closes the menu for good when the board is left, so Escape reaches the next surface', async () => {
    const app = appWith(vi.fn().mockResolvedValue(copyBoard()))
    const onConfigure = vi.fn()
    const view = (active: boolean): React.JSX.Element => (
      <>
        <KanbanBoard app={app} projectId="p1" onConfigure={onConfigure} active={active} />
        <textarea aria-label="Chat" />
      </>
    )
    const ui = render(view(true))
    fireEvent.contextMenu(await screen.findByTestId(testIdFor.kanbanItemTitle('NK-1')))
    const chat = screen.getByRole('textbox', { name: 'Chat' })
    chat.focus()
    ui.rerender(view(false))
    expect(document.activeElement).toBe(chat)
    const onEscape = vi.fn()
    chat.addEventListener('keydown', onEscape)
    expect(fireEvent.keyDown(chat, { key: 'Escape' })).toBe(true)
    expect(onEscape).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('menu')).toBeNull()
    expect(document.activeElement).toBe(chat)
    ui.rerender(view(true))
    await act(async () => {})
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it.each([
    ['the moved title', 'moved'],
    ['the board when the task is gone', 'gone'],
  ])('gives the focus to %s after a load under the open menu', async (_name, change) => {
    const items =
      change === 'gone'
        ? fixture.items.filter((entry) => entry.ref !== 'NK-1')
        : fixture.items.map((entry) => (entry.ref === 'NK-1' ? { ...entry, stateId: 's2' } : entry))
    const listBoard = vi
      .fn()
      .mockResolvedValueOnce(fixture)
      .mockResolvedValue({ ...fixture, items })
    render(<KanbanBoard app={appWith(listBoard)} projectId="p1" onConfigure={vi.fn()} />)
    const title = await screen.findByTestId(testIdFor.kanbanItemTitle('NK-1'))
    fireEvent.contextMenu(title)
    fireEvent.click(screen.getByTestId(TEST_ID.kanbanBoardRefresh))
    await waitFor(() => expect(title.isConnected).toBe(false))
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
    expect(screen.queryByRole('menu')).toBeNull()
    expect(document.activeElement).toBe(
      change === 'gone'
        ? screen.getByTestId(TEST_ID.kanbanBoard)
        : screen.getByTestId(testIdFor.kanbanItemTitle('NK-1')),
    )
  })

  it('takes the focus on a right click too, and Escape gives it to the title of the row', async () => {
    await renderCopyList()
    fireEvent.contextMenu(screen.getByTestId(testIdFor.kanbanItemPriority('NK-1')))
    expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: 'Copy slug' }))
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
    expect(document.activeElement).toBe(screen.getByTestId(testIdFor.kanbanItemTitle('NK-1')))
  })

  it('opens from the priority and the row background, not from Start or Resume', async () => {
    await renderCopyList()
    const row = screen.getByTestId(testIdFor.kanbanItem('NK-1'))
    const start = within(row).getByTestId(testIdFor.kanbanItemStart('NK-1'))
    expect(fireEvent.contextMenu(start)).toBe(true)
    expect(
      fireEvent.contextMenu(await within(row).findByTestId(testIdFor.kanbanItemResume('NK-1'))),
    ).toBe(true)
    expect(screen.queryByRole('menu')).toBeNull()
    for (const target of [
      row,
      within(row).getByTestId(testIdFor.kanbanItemPriority('NK-1')),
      within(row).getByTestId(testIdFor.kanbanItemRef('NK-1')),
    ]) {
      expect(fireEvent.contextMenu(target)).toBe(false)
      expect(screen.getByRole('menu', { name: 'Copy NK-1' })).toBeTruthy()
      fireEvent.keyDown(window, { key: 'Escape' })
      expect(screen.queryByRole('menu')).toBeNull()
    }
    start.focus()
    fireEvent.keyDown(start, { key: 'ContextMenu' })
    fireEvent.keyDown(start, { key: 'F10', shiftKey: true })
    expect(screen.queryByRole('menu')).toBeNull()
  })
})

// Handoff availability (spec Resume availability): Resume renders only for an
// item the batch check proved available; Start and the directory notices stay.
describe('kanban handoff availability', () => {
  function appWithAvailability(
    listBoard: AppApi['kanban']['listBoard'],
    availability: AppApi['resumeSources']['availability'],
    binding?: AppApi['resumeSources']['binding'],
  ): AppApi {
    return {
      kanban: { listBoard, getComments: vi.fn().mockResolvedValue([]) },
      resumeSources: {
        binding: binding ?? vi.fn().mockResolvedValue({ projectId: 'p1', templateId: 'tmpl-1' }),
        availability,
        onChanged: vi.fn(),
      },
    } as unknown as AppApi
  }

  it('disables Start only for items with Resume and re-enables it after handoff removal', async () => {
    const availability = vi
      .fn()
      .mockResolvedValueOnce({
        projectId: 'p1',
        templateId: 'tmpl-1',
        revision: 1,
        candidates: [
          {
            token: 'tok-NK-1',
            id: 'NK-1',
            title: 'NK-1',
            displayPath: 'h/NK-1.md',
            modifiedAt: '',
          },
        ],
        rejections: [],
      })
      .mockResolvedValue({
        projectId: 'p1',
        templateId: 'tmpl-1',
        revision: 1,
        candidates: [],
        rejections: [],
      })
    const onStart = vi.fn()
    const onResume = vi.fn()
    const app = appWithAvailability(vi.fn().mockResolvedValue(richBoard()), availability)
    render(
      <KanbanBoard
        app={app}
        projectId="p1"
        onConfigure={vi.fn()}
        onStart={onStart}
        onResume={onResume}
      />,
    )
    await screen.findByTestId(testIdFor.kanbanItemResume('NK-1'))
    const start = screen.getByTestId(testIdFor.kanbanItemStart('NK-1')) as HTMLButtonElement
    const otherStart = screen.getByTestId(testIdFor.kanbanItemStart('NK-2')) as HTMLButtonElement
    expect(start.disabled).toBe(true)
    start.focus()
    expect(document.activeElement).not.toBe(start)
    fireEvent.click(start)
    expect(onStart).not.toHaveBeenCalled()
    expect(otherStart.disabled).toBe(false)
    fireEvent.click(otherStart)
    expect(onStart).toHaveBeenCalledWith(expect.objectContaining({ ref: 'NK-2' }))
    fireEvent.click(screen.getByTestId(testIdFor.kanbanItemResume('NK-1')))
    expect(onResume).toHaveBeenCalledWith(expect.objectContaining({ ref: 'NK-1' }))
    fireEvent.click(screen.getByTestId(TEST_ID.kanbanBoardRefresh))
    await waitFor(() => expect(screen.queryByTestId(testIdFor.kanbanItemResume('NK-1'))).toBeNull())
    expect(start.disabled).toBe(false)
    fireEvent.click(start)
    expect(onStart).toHaveBeenCalledWith(expect.objectContaining({ ref: 'NK-1' }))
  })

  it('hides Resume until the batch check succeeds, and always shows Start', async () => {
    const pending = deferred<ResumeSourceDiscovery>()
    const app = appWithAvailability(
      vi.fn().mockResolvedValue(richBoard()),
      vi.fn(() => pending.promise),
    )
    render(<KanbanBoard app={app} projectId="p1" onConfigure={vi.fn()} />)
    await screen.findByTestId(testIdFor.kanbanItemStart('NK-1'))
    expect(screen.queryByTestId(testIdFor.kanbanItemResume('NK-1'))).toBeNull()
    await act(async () =>
      pending.resolve({
        projectId: 'p1',
        templateId: 'tmpl-1',
        revision: 1,
        candidates: [
          {
            token: 'tok-NK-1',
            id: 'NK-1',
            title: 'NK-1',
            displayPath: 'h/NK-1.md',
            modifiedAt: '',
          },
        ],
        rejections: [],
      }),
    )
    expect(await screen.findByTestId(testIdFor.kanbanItemResume('NK-1'))).toBeTruthy()
    // The other loaded item had no candidate: its Resume stays hidden.
    expect(screen.queryByTestId(testIdFor.kanbanItemResume('NK-2'))).toBeNull()
    expect(screen.getByTestId(testIdFor.kanbanItemStart('NK-2'))).toBeTruthy()
  })

  it('shows the not-configured notice with Configure handoffs and hides Resume', async () => {
    const onConfigureHandoffs = vi.fn()
    const app = appWithAvailability(
      vi.fn().mockResolvedValue(richBoard()),
      vi.fn(),
      vi.fn().mockResolvedValue({ projectId: 'p1', templateId: null }),
    )
    render(
      <KanbanBoard
        app={app}
        projectId="p1"
        onConfigure={vi.fn()}
        onConfigureHandoffs={onConfigureHandoffs}
      />,
    )
    await screen.findByTestId(TEST_ID.kanbanHandoffNotConfigured)
    expect(screen.queryByTestId(testIdFor.kanbanItemResume('NK-1'))).toBeNull()
    // The loaded board is never removed by a scan state.
    expect(screen.getByTestId(testIdFor.kanbanItem('NK-1'))).toBeTruthy()
    fireEvent.click(screen.getByTestId(TEST_ID.kanbanHandoffConfigure))
    expect(onConfigureHandoffs).toHaveBeenCalledTimes(1)
  })

  it('shows a directory read error with Retry and keeps the board', async () => {
    const availability = vi
      .fn()
      .mockRejectedValueOnce(new Error('Handoff directory not found: D:/nowhere'))
      .mockResolvedValueOnce({
        projectId: 'p1',
        templateId: 'tmpl-1',
        revision: 1,
        candidates: [
          {
            token: 'tok-NK-1',
            id: 'NK-1',
            title: 'NK-1',
            displayPath: 'h/NK-1.md',
            modifiedAt: '',
          },
        ],
        rejections: [],
      })
    const app = appWithAvailability(vi.fn().mockResolvedValue(richBoard()), availability)
    render(<KanbanBoard app={app} projectId="p1" onConfigure={vi.fn()} />)
    const notice = await screen.findByTestId(TEST_ID.kanbanHandoffError)
    expect(notice.textContent).toContain('Handoff directory not found: D:/nowhere')
    expect(screen.queryByTestId(testIdFor.kanbanItemResume('NK-1'))).toBeNull()
    expect(screen.getByTestId(testIdFor.kanbanItem('NK-1'))).toBeTruthy()
    fireEvent.click(screen.getByTestId(TEST_ID.kanbanHandoffRetry))
    expect(await screen.findByTestId(testIdFor.kanbanItemResume('NK-1'))).toBeTruthy()
    expect(availability).toHaveBeenCalledTimes(2)
  })

  it('treats a ready scan with no candidate as an empty state, not an error', async () => {
    const app = appWithAvailability(
      vi.fn().mockResolvedValue(richBoard()),
      vi.fn().mockResolvedValue({
        projectId: 'p1',
        templateId: 'tmpl-1',
        revision: 1,
        candidates: [],
        rejections: [],
      }),
    )
    render(<KanbanBoard app={app} projectId="p1" onConfigure={vi.fn()} />)
    await screen.findByTestId(TEST_ID.kanbanList)
    expect(screen.queryByTestId(TEST_ID.kanbanHandoffError)).toBeNull()
    expect(screen.queryByTestId(testIdFor.kanbanItemResume('NK-1'))).toBeNull()
    expect(screen.getByTestId(testIdFor.kanbanItemStart('NK-1'))).toBeTruthy()
  })

  it('names rejected files as warnings without hiding the available Resume', async () => {
    const app = appWithAvailability(
      vi.fn().mockResolvedValue(richBoard()),
      vi.fn().mockResolvedValue({
        projectId: 'p1',
        templateId: 'tmpl-1',
        revision: 1,
        candidates: [
          {
            token: 'tok-NK-1',
            id: 'NK-1',
            title: 'NK-1',
            displayPath: 'h/NK-1.md',
            modifiedAt: '',
          },
        ],
        rejections: [{ path: 'h/big.md', reason: 'File is larger than 1 MiB.' }],
      }),
    )
    render(<KanbanBoard app={app} projectId="p1" onConfigure={vi.fn()} />)
    const warnings = await screen.findByTestId(TEST_ID.kanbanHandoffWarnings)
    expect(warnings.textContent).toContain('h/big.md')
    expect(warnings.textContent).toContain('File is larger than 1 MiB.')
    expect(await screen.findByTestId(testIdFor.kanbanItemResume('NK-1'))).toBeTruthy()
  })

  it('shows task details without a manual handoff action', async () => {
    const onResume = vi.fn()
    const app = appWithAvailability(
      vi.fn().mockResolvedValue(richBoard()),
      vi.fn().mockResolvedValue({
        projectId: 'p1',
        templateId: 'tmpl-1',
        revision: 1,
        candidates: [],
        rejections: [],
      }),
    )
    render(<KanbanBoard app={app} projectId="p1" onConfigure={vi.fn()} onResume={onResume} />)
    fireEvent.click(await screen.findByTestId(testIdFor.kanbanItemTitle('NK-1')))
    expect(screen.getByTestId(TEST_ID.kanbanReview)).toBeTruthy()
    expect(screen.queryByTestId(testIdFor.kanbanItemResume('NK-1'))).toBeNull()
    expect(screen.queryByRole('button', { name: 'Link handoff' })).toBeNull()
    expect(screen.getByTestId(TEST_ID.kanbanReviewTitle).textContent).toBe(
      richBoard().items[0]?.title,
    )
    fireEvent.click(screen.getByTestId(TEST_ID.kanbanReviewBack))
    expect(screen.queryByTestId(TEST_ID.kanbanReview)).toBeNull()
    expect(screen.getByTestId(testIdFor.kanbanItemStart('NK-1'))).toBeTruthy()
    expect(onResume).not.toHaveBeenCalled()
  })

  it('never restores Resume from a late response after the project changes', async () => {
    const stale = deferred<ResumeSourceDiscovery>()
    const availability = vi.fn().mockReturnValueOnce(stale.promise).mockResolvedValueOnce({
      projectId: 'p2',
      templateId: 'tmpl-1',
      revision: 1,
      candidates: [],
      rejections: [],
    })
    const app = appWithAvailability(vi.fn().mockResolvedValue(richBoard()), availability)
    const ui = render(<KanbanBoard app={app} projectId="p1" onConfigure={vi.fn()} />)
    await screen.findByTestId(testIdFor.kanbanItem('NK-1'))
    ui.rerender(<KanbanBoard app={app} projectId="p2" onConfigure={vi.fn()} />)
    await act(async () =>
      stale.resolve({
        projectId: 'p1',
        templateId: 'tmpl-1',
        revision: 1,
        candidates: [
          {
            token: 'tok-NK-1',
            id: 'NK-1',
            title: 'NK-1',
            displayPath: 'h/NK-1.md',
            modifiedAt: '',
          },
        ],
        rejections: [],
      }),
    )
    expect(screen.queryByTestId(testIdFor.kanbanItemResume('NK-1'))).toBeNull()
  })

  it('coalesces parallel triggers of the same check into one request', async () => {
    const pending = deferred<ResumeSourceDiscovery>()
    const availability = vi.fn(() => pending.promise)
    const listBoard = vi.fn().mockResolvedValue(richBoard())
    const app = appWithAvailability(listBoard, availability)
    render(<KanbanBoard app={app} projectId="p1" onConfigure={vi.fn()} active />)
    await screen.findByTestId(testIdFor.kanbanItem('NK-1'))
    expect(availability).toHaveBeenCalledTimes(1)
    // Refresh re-loads the board with the same item set while the first check
    // is still in flight: the availability request is coalesced.
    fireEvent.click(screen.getByTestId(TEST_ID.kanbanBoardRefresh))
    await waitFor(() => expect(listBoard).toHaveBeenCalledTimes(2))
    expect(availability).toHaveBeenCalledTimes(1)
    await act(async () =>
      pending.resolve({
        projectId: 'p1',
        templateId: 'tmpl-1',
        revision: 1,
        candidates: [],
        rejections: [],
      }),
    )
  })
})

// New task form (kanban item editing amendment, acceptance criteria 3 and 4).
describe('kanban new task form', () => {
  function todoBoard(): KanbanBoardData {
    return {
      states: [
        { id: 's-done', name: 'Done', group: 'completed', order: 3 },
        { id: 's-todo-late', name: 'TODO', group: 'unstarted', order: 2 },
        { id: 's-backlog', name: 'Backlog', group: 'backlog', order: 0 },
        { id: 's-todo', name: 'todo', group: 'unstarted', order: 1 },
      ],
      items: [item('NK-1', 'First task', 's-backlog')],
    }
  }

  function renderReady(
    board: KanbanBoardData,
    createItem: AppApi['kanban']['createItem'] = vi.fn(),
  ): AppApi['kanban']['createItem'] {
    const app = appWith(vi.fn().mockResolvedValue(board))
    app.kanban.createItem = createItem
    render(<KanbanBoard app={app} projectId="p1" onConfigure={vi.fn()} />)
    return createItem
  }

  async function openForm(): Promise<HTMLElement> {
    fireEvent.click(await screen.findByRole('button', { name: /^New task$/ }))
    return screen.getByRole('form', { name: 'New task' })
  }

  function field(
    form: HTMLElement,
    name: 'Status' | 'Priority' | 'Title' | 'Description',
  ): HTMLElement {
    return within(form).getByLabelText(name)
  }

  function groupItemCount(stateId: string): number {
    const toggle = screen.getByTestId(testIdFor.kanbanGroupToggle(stateId))
    const count = toggle.lastElementChild?.textContent
    if (count === null || count === undefined) {
      throw new Error(`missing count for ${stateId}`)
    }
    return Number(count)
  }

  it('shows New task only when the board is ready and the review is closed', async () => {
    const pending = deferred<KanbanBoardData>()
    const listBoard = vi
      .fn()
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValueOnce({ states: [], items: [] })
    render(<KanbanBoard app={appWith(listBoard)} projectId="p1" onConfigure={vi.fn()} />)
    expect(screen.queryByRole('button', { name: /^New task$/ })).toBeNull()

    await act(async () => pending.resolve(todoBoard()))
    const opener = await screen.findByRole('button', { name: /^New task$/ })
    expect(opener.textContent?.replace(/\s+/g, ' ').trim()).toBe('New task')
    expect(opener.firstElementChild?.tagName.toLowerCase()).toBe('svg')
    const headerBar = screen.getByRole('heading', { name: /^Tasks$/ }).parentElement
    expect(headerBar?.contains(opener)).toBe(true)

    fireEvent.click(screen.getByTestId(testIdFor.kanbanItemTitle('NK-1')))
    expect(screen.getByTestId(TEST_ID.kanbanReview)).toBeTruthy()
    expect(screen.queryByRole('button', { name: /^New task$/ })).toBeNull()
    expect(screen.queryByRole('form', { name: 'New task' })).toBeNull()

    fireEvent.click(screen.getByTestId(TEST_ID.kanbanReviewBack))
    expect(screen.getByRole('button', { name: /^New task$/ })).toBeTruthy()
    fireEvent.click(screen.getByTestId(TEST_ID.kanbanBoardRefresh))
    await screen.findByTestId(TEST_ID.kanbanBoardEmpty)
    expect(screen.queryByRole('button', { name: /^New task$/ })).toBeNull()
  })

  it('defaults Status to the first Todo and keeps Create disabled until the title is non-empty', async () => {
    const createItem = renderReady(todoBoard())
    const form = await openForm()
    const headerBar = screen.getByRole('heading', { name: /^Tasks$/ }).parentElement
    expect(headerBar?.contains(form)).toBe(false)
    expect(
      (headerBar?.compareDocumentPosition(form) ?? 0) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
    expect(field(form, 'Status')).toBeTruthy()
    expect(field(form, 'Priority')).toBeTruthy()
    expect(field(form, 'Title')).toBeTruthy()
    expect(field(form, 'Description')).toBeTruthy()
    expect(within(form).getByRole('button', { name: /^Create$/ })).toBeTruthy()
    expect(within(form).getByRole('button', { name: /^Cancel$/ })).toBeTruthy()
    expect(within(form).queryByLabelText('Column')).toBeNull()

    const priority = field(form, 'Priority') as HTMLSelectElement
    expect(priority.value).toBe('medium')
    expect(Array.from(priority.options).map((option) => option.value)).toEqual([
      'urgent',
      'high',
      'medium',
      'low',
      'none',
    ])

    const status = field(form, 'Status') as HTMLSelectElement
    expect(Array.from(status.options).map((option) => option.value)).toEqual([
      's-backlog',
      's-todo',
      's-todo-late',
      's-done',
    ])
    expect(Array.from(status.options).map((option) => option.textContent)).toEqual([
      'Backlog',
      'todo',
      'TODO',
      'Done',
    ])
    expect(status.value).toBe('s-todo')

    const create = within(form).getByRole('button', { name: /^Create$/ }) as HTMLButtonElement
    expect(create.disabled).toBe(true)
    fireEvent.change(field(form, 'Title'), { target: { value: '   ' } })
    expect(create.disabled).toBe(true)
    fireEvent.submit(form)
    expect(createItem).not.toHaveBeenCalled()

    fireEvent.change(field(form, 'Title'), { target: { value: '  Ship the form  ' } })
    expect(create.disabled).toBe(false)
  })

  it('defaults Status to the first status of a board without Todo', async () => {
    renderReady(fixture)
    const form = await openForm()
    const status = field(form, 'Status') as HTMLSelectElement
    expect(status.value).toBe('s1')
    expect(Array.from(status.options).map((option) => option.value)).toEqual(['s1', 's2', 's3'])
    fireEvent.change(field(form, 'Title'), { target: { value: 'Needs no choice' } })
    const create = within(form).getByRole('button', { name: /^Create$/ }) as HTMLButtonElement
    expect(create.disabled).toBe(false)
    fireEvent.change(status, { target: { value: 's2' } })
    expect(status.value).toBe('s2')
    expect(create.disabled).toBe(false)
  })

  it('inserts the created item into the selected status and closes the form without opening review', async () => {
    const pending = deferred<WorkItem>()
    const firstCreated: WorkItem = {
      ...item('NK-40', 'Ship the form', 's-todo'),
      stateName: 'todo',
      priority: 'medium',
      url: 'https://plane.example/NK-40',
    }
    const secondCreated: WorkItem = {
      ...item('NK-41', 'Another', 's-todo'),
      stateName: 'todo',
      description: ' Notes ',
    }
    const createItem = vi
      .fn()
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValueOnce(secondCreated)
    renderReady(todoBoard(), createItem)
    const form = await openForm()
    fireEvent.change(field(form, 'Title'), { target: { value: '  Ship the form  ' } })
    fireEvent.change(field(form, 'Description'), { target: { value: '   ' } })
    const create = within(form).getByRole('button', { name: /^Create$/ }) as HTMLButtonElement
    fireEvent.click(create)
    fireEvent.click(create)
    expect(createItem).toHaveBeenCalledTimes(1)
    expect(createItem.mock.calls[0]).toEqual([
      'p1',
      { title: '  Ship the form  ', stateRef: 's-todo', priority: 'medium' },
    ])
    expect(screen.queryByTestId(testIdFor.kanbanItem('NK-40'))).toBeNull()
    expect(screen.getAllByTestId(/^kanban-item-NK-/)).toHaveLength(1)

    await act(async () => pending.resolve(firstCreated))
    expect(screen.queryByRole('form', { name: 'New task' })).toBeNull()
    expect(screen.queryByTestId(TEST_ID.kanbanReview)).toBeNull()
    expect(screen.getByTestId(TEST_ID.kanbanList)).toBeTruthy()
    const column = screen.getByTestId(testIdFor.kanbanListGroup('s-todo'))
    expect(within(column).getByTestId(testIdFor.kanbanItemTitle('NK-40')).textContent).toBe(
      'Ship the form',
    )
    expect(
      within(screen.getByTestId(testIdFor.kanbanListGroup('s-backlog'))).queryByTestId(
        testIdFor.kanbanItem('NK-40'),
      ),
    ).toBeNull()
    expect(
      within(screen.getByTestId(testIdFor.kanbanItem('NK-40'))).queryByRole('combobox'),
    ).toBeNull()

    const again = await openForm()
    expect((field(again, 'Title') as HTMLInputElement).value).toBe('')
    expect((field(again, 'Description') as HTMLTextAreaElement).value).toBe('')
    expect((field(again, 'Priority') as HTMLSelectElement).value).toBe('medium')
    fireEvent.change(field(again, 'Title'), { target: { value: 'Another' } })
    fireEvent.change(field(again, 'Description'), { target: { value: ' Notes ' } })
    fireEvent.change(field(again, 'Priority'), { target: { value: 'high' } })
    fireEvent.click(within(again).getByRole('button', { name: /^Create$/ }))
    await waitFor(() => expect(screen.getByTestId(testIdFor.kanbanItem('NK-41'))).toBeTruthy())
    expect(createItem.mock.calls[1]).toEqual([
      'p1',
      { title: 'Another', stateRef: 's-todo', description: ' Notes ', priority: 'high' },
    ])
    expect(screen.queryByTestId(TEST_ID.kanbanReview)).toBeNull()
    expect(screen.getByTestId(TEST_ID.kanbanList)).toBeTruthy()
  })

  it('keeps the draft and shows the error when create fails', async () => {
    const createItem = vi.fn().mockRejectedValue({
      nekodeAppError: true,
      code: 'adapter',
      message: 'Plane refused the item.',
    })
    renderReady(todoBoard(), createItem)
    const form = await openForm()
    fireEvent.change(field(form, 'Title'), { target: { value: 'Ship the form' } })
    fireEvent.change(field(form, 'Description'), { target: { value: 'Keep me' } })
    fireEvent.change(field(form, 'Priority'), { target: { value: 'none' } })
    fireEvent.click(within(form).getByRole('button', { name: /^Create$/ }))

    expect((await within(form).findByRole('alert')).textContent).toBe('Plane refused the item.')
    expect(screen.getByRole('form', { name: 'New task' })).toBe(form)
    expect((field(form, 'Title') as HTMLInputElement).value).toBe('Ship the form')
    expect((field(form, 'Description') as HTMLTextAreaElement).value).toBe('Keep me')
    expect((field(form, 'Status') as HTMLSelectElement).value).toBe('s-todo')
    expect((field(form, 'Priority') as HTMLSelectElement).value).toBe('none')
    expect(
      (within(form).getByRole('button', { name: /^Create$/ }) as HTMLButtonElement).disabled,
    ).toBe(false)
    expect(screen.queryByTestId(testIdFor.kanbanItem('NK-40'))).toBeNull()
    expect(screen.getAllByTestId(/^kanban-item-NK-/)).toHaveLength(1)
    expect(createItem).toHaveBeenCalledTimes(1)
    expect(createItem.mock.calls[0]).toEqual([
      'p1',
      { title: 'Ship the form', stateRef: 's-todo', description: 'Keep me' },
    ])
  })

  it('drops the draft on Cancel and keeps it on opening an item and on Escape inside the form', async () => {
    renderReady(todoBoard())
    const form = await openForm()
    fireEvent.change(field(form, 'Title'), { target: { value: 'Draft title' } })
    fireEvent.change(field(form, 'Description'), { target: { value: 'Draft body' } })
    fireEvent.change(field(form, 'Status'), { target: { value: 's-done' } })
    fireEvent.change(field(form, 'Priority'), { target: { value: 'urgent' } })
    fireEvent.click(within(form).getByRole('button', { name: /^Cancel$/ }))
    expect(screen.queryByRole('form', { name: 'New task' })).toBeNull()

    const reopened = await openForm()
    expect((field(reopened, 'Title') as HTMLInputElement).value).toBe('')
    expect((field(reopened, 'Description') as HTMLTextAreaElement).value).toBe('')
    expect((field(reopened, 'Status') as HTMLSelectElement).value).toBe('s-todo')
    expect((field(reopened, 'Priority') as HTMLSelectElement).value).toBe('medium')

    fireEvent.change(field(reopened, 'Title'), { target: { value: 'Draft title' } })
    fireEvent.click(screen.getByTestId(testIdFor.kanbanItemTitle('NK-1')))
    expect(screen.queryByRole('form', { name: 'New task' })).toBeNull()
    expect(screen.getByTestId(TEST_ID.kanbanReview)).toBeTruthy()
    expect(screen.queryByRole('button', { name: /^New task$/ })).toBeNull()
    fireEvent.click(screen.getByTestId(TEST_ID.kanbanReviewBack))

    const afterReview = await openForm()
    expect((field(afterReview, 'Title') as HTMLInputElement).value).toBe('Draft title')
    fireEvent.change(field(afterReview, 'Title'), { target: { value: 'Draft title' } })

    const forEscape = screen.getByRole('form', { name: 'New task' })
    const title = field(forEscape, 'Title') as HTMLInputElement
    fireEvent.change(title, { target: { value: 'Escape me' } })
    title.focus()
    fireEvent.keyDown(title, { key: 'Escape' })
    expect(screen.queryByRole('form', { name: 'New task' })).toBeNull()

    const staying = await openForm()
    const stayTitle = field(staying, 'Title') as HTMLInputElement
    expect(stayTitle.value).toBe('Escape me')
    fireEvent.change(stayTitle, { target: { value: 'Stay' } })
    const opener = screen.getByRole('button', { name: /^New task$/ })
    opener.focus()
    fireEvent.keyDown(window, { key: 'Escape' })
    fireEvent.keyDown(opener, { key: 'Escape' })
    expect(screen.getByRole('form', { name: 'New task' })).toBeTruthy()
    expect((screen.getByLabelText('Title') as HTMLInputElement).value).toBe('Stay')
  })

  it('keeps in-flight create valid and upserts the item when form is dismissed by opening an item', async () => {
    const pending = deferred<WorkItem>()
    const createItem = vi.fn().mockReturnValue(pending.promise)
    renderReady(todoBoard(), createItem)
    const form = await openForm()
    fireEvent.change(field(form, 'Title'), { target: { value: 'In flight task' } })
    const createBtn = within(form).getByRole('button', { name: /^Create$/ })
    fireEvent.click(createBtn)
    expect(createItem).toHaveBeenCalledTimes(1)

    // Cancel button should be disabled while busy
    const cancelBtn = within(form).getByRole('button', { name: /^Cancel$/ }) as HTMLButtonElement
    expect(cancelBtn.disabled).toBe(true)

    // Escape should be ignored while busy
    fireEvent.keyDown(field(form, 'Title'), { key: 'Escape' })
    expect(screen.queryByRole('form', { name: 'New task' })).not.toBeNull()

    // Dismissing by clicking an existing item title to open review
    fireEvent.click(screen.getByTestId(testIdFor.kanbanItemTitle('NK-1')))
    expect(screen.queryByRole('form', { name: 'New task' })).toBeNull()
    expect(screen.getByTestId(TEST_ID.kanbanReview)).toBeTruthy()

    // Resolve the in-flight create
    const createdItem: WorkItem = {
      ...item('NK-40', 'In flight task', 's-todo'),
      stateName: 'todo',
    }
    await act(async () => pending.resolve(createdItem))

    // Close review to return to list
    fireEvent.click(screen.getByTestId(TEST_ID.kanbanReviewBack))
    expect(screen.getByTestId(TEST_ID.kanbanList)).toBeTruthy()

    // The created item MUST be present on the board
    expect(screen.getByTestId(testIdFor.kanbanItemTitle('NK-40'))).toBeTruthy()
    expect(
      within(screen.getByTestId(testIdFor.kanbanListGroup('s-todo'))).getByTestId(
        testIdFor.kanbanItemTitle('NK-40'),
      ).textContent,
    ).toBe('In flight task')
  })

  it('keeps one copy when an in-flight list already contains the created ref', async () => {
    const initial = todoBoard()
    const fromBoard: WorkItem = {
      ...item('NK-40', 'From board', 's-todo'),
      stateName: 'todo',
    }
    const created: WorkItem = {
      ...item('NK-40', 'Ship the form', 's-todo'),
      stateName: 'todo',
    }
    const overlapping = deferred<KanbanBoardData>()
    const later = deferred<KanbanBoardData>()
    const listBoard = vi
      .fn()
      .mockResolvedValueOnce(initial)
      .mockReturnValueOnce(overlapping.promise)
      .mockReturnValueOnce(later.promise)
    const createPending = deferred<WorkItem>()
    const createItem = vi.fn().mockReturnValueOnce(createPending.promise)
    const app = appWith(listBoard)
    app.kanban.createItem = createItem
    render(<KanbanBoard app={app} projectId="p1" onConfigure={vi.fn()} />)
    await screen.findByRole('button', { name: /^New task$/ })

    fireEvent.click(screen.getByTestId(TEST_ID.kanbanBoardRefresh))
    expect(listBoard).toHaveBeenCalledTimes(2)
    const form = await openForm()
    fireEvent.change(field(form, 'Title'), { target: { value: 'Ship the form' } })
    fireEvent.click(within(form).getByRole('button', { name: /^Create$/ }))
    expect(createItem).toHaveBeenCalledTimes(1)

    await act(async () => {
      overlapping.resolve({ ...initial, items: [...initial.items, fromBoard] })
    })
    expect(groupItemCount('s-todo')).toBe(1)
    expect(screen.getByTestId(testIdFor.kanbanItemTitle('NK-40')).textContent).toBe('From board')

    await act(async () => {
      createPending.resolve(created)
    })
    expect(screen.queryByRole('form', { name: 'New task' })).toBeNull()
    expect(groupItemCount('s-todo')).toBe(1)
    expect(screen.getAllByTestId(testIdFor.kanbanItem('NK-40'))).toHaveLength(1)
    expect(screen.getByTestId(testIdFor.kanbanItemTitle('NK-40')).textContent).toBe('Ship the form')

    fireEvent.click(screen.getByTestId(TEST_ID.kanbanBoardRefresh))
    expect(listBoard).toHaveBeenCalledTimes(3)
    await act(async () => {
      later.resolve({ ...initial, items: [...initial.items, fromBoard] })
    })
    expect(groupItemCount('s-todo')).toBe(1)
    expect(screen.getAllByTestId(testIdFor.kanbanItem('NK-40'))).toHaveLength(1)
    expect(screen.getByTestId(testIdFor.kanbanItemTitle('NK-40')).textContent).toBe('From board')
  })

  it('keeps one copy when create lands before an in-flight list that already has that ref', async () => {
    const initial = todoBoard()
    const created: WorkItem = {
      ...item('NK-40', 'Ship the form', 's-todo'),
      stateName: 'todo',
    }
    const fromBoard: WorkItem = {
      ...item('NK-40', 'From board', 's-todo'),
      stateName: 'todo',
    }
    const overlapping = deferred<KanbanBoardData>()
    const listBoard = vi
      .fn()
      .mockResolvedValueOnce(initial)
      .mockReturnValueOnce(overlapping.promise)
    const createPending = deferred<WorkItem>()
    const createItem = vi.fn().mockReturnValueOnce(createPending.promise)
    const app = appWith(listBoard)
    app.kanban.createItem = createItem
    render(<KanbanBoard app={app} projectId="p1" onConfigure={vi.fn()} />)
    await screen.findByRole('button', { name: /^New task$/ })

    fireEvent.click(screen.getByTestId(TEST_ID.kanbanBoardRefresh))
    expect(listBoard).toHaveBeenCalledTimes(2)
    const form = await openForm()
    fireEvent.change(field(form, 'Title'), { target: { value: 'Ship the form' } })
    fireEvent.click(within(form).getByRole('button', { name: /^Create$/ }))
    await act(async () => {
      createPending.resolve(created)
    })
    expect(screen.queryByRole('form', { name: 'New task' })).toBeNull()
    expect(groupItemCount('s-todo')).toBe(1)

    await act(async () => {
      overlapping.resolve({ ...initial, items: [...initial.items, fromBoard] })
    })
    expect(groupItemCount('s-todo')).toBe(1)
    expect(screen.getAllByTestId(testIdFor.kanbanItem('NK-40'))).toHaveLength(1)
    expect(screen.getByTestId(testIdFor.kanbanItemTitle('NK-40')).textContent).toBe('From board')
  })

  it('keeps a created ref omitted by an in-flight list and lets a later refresh remove it', async () => {
    const initial = todoBoard()
    const created: WorkItem = {
      ...item('NK-40', 'Ship the form', 's-todo'),
      stateName: 'todo',
    }
    const overlapping = deferred<KanbanBoardData>()
    const later = deferred<KanbanBoardData>()
    const listBoard = vi
      .fn()
      .mockResolvedValueOnce(initial)
      .mockReturnValueOnce(overlapping.promise)
      .mockReturnValueOnce(later.promise)
    const createPending = deferred<WorkItem>()
    const createItem = vi.fn().mockReturnValueOnce(createPending.promise)
    const app = appWith(listBoard)
    app.kanban.createItem = createItem
    render(<KanbanBoard app={app} projectId="p1" onConfigure={vi.fn()} />)
    await screen.findByRole('button', { name: /^New task$/ })

    fireEvent.click(screen.getByTestId(TEST_ID.kanbanBoardRefresh))
    expect(listBoard).toHaveBeenCalledTimes(2)
    const form = await openForm()
    fireEvent.change(field(form, 'Title'), { target: { value: 'Ship the form' } })
    fireEvent.click(within(form).getByRole('button', { name: /^Create$/ }))

    await act(async () => {
      createPending.resolve(created)
    })
    expect(screen.queryByRole('form', { name: 'New task' })).toBeNull()
    expect(groupItemCount('s-todo')).toBe(1)
    fireEvent.click(screen.getByTestId(testIdFor.kanbanItemTitle('NK-40')))
    expect(screen.getByTestId(TEST_ID.kanbanReviewTitle).textContent).toBe('Ship the form')

    const takenBeforeCreate: KanbanBoardData = {
      ...initial,
      items: initial.items.map((entry) =>
        entry.ref === 'NK-1' ? { ...entry, title: 'Renamed while creating' } : entry,
      ),
    }
    await act(async () => {
      overlapping.resolve(takenBeforeCreate)
    })
    expect(screen.getByTestId(TEST_ID.kanbanReviewTitle).textContent).toBe('Ship the form')
    fireEvent.click(screen.getByTestId(TEST_ID.kanbanReviewBack))
    expect(groupItemCount('s-todo')).toBe(1)
    expect(screen.getAllByTestId(testIdFor.kanbanItem('NK-40'))).toHaveLength(1)
    expect(screen.getByTestId(testIdFor.kanbanItemTitle('NK-1')).textContent).toBe(
      'Renamed while creating',
    )

    fireEvent.click(screen.getByTestId(TEST_ID.kanbanBoardRefresh))
    expect(listBoard).toHaveBeenCalledTimes(3)
    await act(async () => {
      later.resolve(initial)
    })
    expect(screen.queryByTestId(testIdFor.kanbanItem('NK-40'))).toBeNull()
    expect(groupItemCount('s-todo')).toBe(0)
    expect(screen.getByTestId(testIdFor.kanbanItemTitle('NK-1')).textContent).toBe('First task')
  })
})

// Review status (kanban item editing amendment, acceptance criteria 5 and 6).
describe('kanban review status change', () => {
  // The task moves to Done, which is closed by default.
  beforeEach(() => {
    localStorage.setItem(COLLAPSED_KEY_P1, '[]')
  })

  function statusBoard(): KanbanBoardData {
    return {
      states: [
        { id: 's2', name: 'Done', group: 'completed', order: 2 },
        { id: 's1', name: 'Backlog', group: 'backlog', order: 1 },
      ],
      items: [
        {
          ...item('NK-1', longTitle, 's1'),
          description: 'Line one\n\nLine two',
          priority: 'high',
          stateName: 'Backlog',
        },
        {
          ...item('NK-2', 'Second task', 's1'),
          description: null,
          priority: null,
          stateName: 'Backlog',
        },
      ],
    }
  }

  function listGroupCount(stateId: string): number {
    const toggle = screen.getByTestId(testIdFor.kanbanGroupToggle(stateId))
    const count = toggle.lastElementChild?.textContent
    if (count === null || count === undefined) {
      throw new Error(`missing count for ${stateId}`)
    }
    return Number(count)
  }

  function savedItem(board: KanbanBoardData): WorkItem {
    return {
      ...board.items[0],
      title: 'Status saved',
      stateId: 's2',
      stateName: 'Done',
    }
  }

  it('saves only stateRef from the review and keeps that review on the returned item', async () => {
    const board = statusBoard()
    const updated: WorkItem = { ...savedItem(board), stateName: 'Shipped' }
    const listBoard = vi.fn().mockResolvedValue(board)
    const updateItem = vi.fn().mockResolvedValue(updated)
    const app = appWith(listBoard)
    app.kanban.updateItem = updateItem
    render(<KanbanBoard app={app} projectId="p1" onConfigure={vi.fn()} />)
    fireEvent.click(await screen.findByTestId(testIdFor.kanbanItemTitle('NK-1')))

    const review = await screen.findByTestId(TEST_ID.kanbanReview)
    const status = within(review).getByLabelText('Status') as HTMLSelectElement
    expect(status.getAttribute('data-testid')).toBe(TEST_ID.kanbanReviewStatus)
    expect(Array.from(status.options).map((option) => option.value)).toEqual(['s1', 's2'])
    expect(Array.from(status.options).map((option) => option.textContent)).toEqual([
      'Backlog',
      'Done',
    ])
    expect(status.value).toBe('s1')
    expect(within(review).queryByRole('textbox')).toBeNull()
    expect(within(review).getByTestId(TEST_ID.kanbanReviewTitle).textContent).toBe(longTitle)
    expect(within(review).getByTestId(TEST_ID.kanbanReviewDescription).textContent).toBe(
      'Line one\n\nLine two',
    )
    expect(review.textContent).toContain('NK-1')
    expect(review.textContent).toContain('High')

    fireEvent.change(status, { target: { value: 's2' } })
    await waitFor(() => {
      expect(screen.getByTestId(TEST_ID.kanbanReviewTitle).textContent).toBe('Status saved')
    })
    expect(updateItem).toHaveBeenCalledTimes(1)
    expect(updateItem.mock.calls[0]).toEqual(['p1', 'NK-1', { stateRef: 's2' }])
    expect(screen.getByTestId(TEST_ID.kanbanReview)).toBe(review)
    expect((within(review).getByLabelText('Status') as HTMLSelectElement).value).toBe('Shipped')
    expect(within(review).getByTestId(TEST_ID.kanbanReviewDescription).textContent).toBe(
      'Line one\n\nLine two',
    )
    expect(review.textContent).toContain('High')
    expect(within(review).queryByRole('textbox')).toBeNull()
    expect(listBoard).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByTestId(TEST_ID.kanbanReviewBack))
    expect(screen.getAllByTestId(testIdFor.kanbanItem('NK-1'))).toHaveLength(1)
    expect(listGroupCount('s2')).toBe(1)
    expect(listGroupCount('s1')).toBe(1)
    expect(
      within(screen.getByTestId(testIdFor.kanbanListGroup('s2'))).getByTestId(
        testIdFor.kanbanItem('NK-1'),
      ),
    ).toBeTruthy()
    expect(
      within(screen.getByTestId(testIdFor.kanbanListGroup('s1'))).queryByTestId(
        testIdFor.kanbanItem('NK-1'),
      ),
    ).toBeNull()
  })

  it('keeps a state name that is not on the board as the selected Status option', async () => {
    const board = statusBoard()
    board.items[0] = { ...board.items[0], stateName: 'Ghost state' }
    render(
      <KanbanBoard
        app={appWith(vi.fn().mockResolvedValue(board))}
        projectId="p1"
        onConfigure={vi.fn()}
      />,
    )
    fireEvent.click(await screen.findByTestId(testIdFor.kanbanItemTitle('NK-1')))
    const status = within(await screen.findByTestId(TEST_ID.kanbanReview)).getByLabelText(
      'Status',
    ) as HTMLSelectElement
    expect(Array.from(status.options).map((option) => option.value)).toEqual([
      's1',
      's2',
      'Ghost state',
    ])
    expect(Array.from(status.options).map((option) => option.textContent)).toEqual([
      'Backlog',
      'Done',
      'Ghost state',
    ])
    expect(status.value).toBe('Ghost state')
  })

  it('restores the confirmed status and shows the error when the update fails', async () => {
    const pendingUpdate = deferred<WorkItem>()
    const listBoard = vi.fn().mockResolvedValue(statusBoard())
    const updateItem = vi.fn().mockReturnValueOnce(pendingUpdate.promise)
    const app = appWith(listBoard)
    app.kanban.updateItem = updateItem
    render(<KanbanBoard app={app} projectId="p1" onConfigure={vi.fn()} />)
    fireEvent.click(await screen.findByTestId(testIdFor.kanbanItemTitle('NK-1')))
    const review = await screen.findByTestId(TEST_ID.kanbanReview)
    const status = within(review).getByLabelText('Status') as HTMLSelectElement
    expect(status.value).toBe('s1')

    fireEvent.change(status, { target: { value: 's2' } })
    expect(updateItem).toHaveBeenCalledTimes(1)
    expect(updateItem.mock.calls[0]).toEqual(['p1', 'NK-1', { stateRef: 's2' }])
    expect(status.value).toBe('s2')

    await act(async () => {
      pendingUpdate.reject({
        nekodeAppError: true,
        code: 'adapter',
        message: 'Plane refused the status.',
      })
    })
    const alert = within(review).getByRole('alert')
    expect(alert.textContent).toBe('Plane refused the status.')
    expect(alert.getAttribute('data-testid')).toBe(TEST_ID.kanbanReviewError)
    expect((within(review).getByLabelText('Status') as HTMLSelectElement).value).toBe('s1')
    expect(screen.getByTestId(TEST_ID.kanbanReviewTitle).textContent).toBe(longTitle)
    expect(listBoard).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByTestId(TEST_ID.kanbanReviewBack))
    expect(screen.getAllByTestId(testIdFor.kanbanItem('NK-1'))).toHaveLength(1)
    expect(listGroupCount('s1')).toBe(2)
    expect(listGroupCount('s2')).toBe(0)
  })

  it('ignores a second Status change while the first update is in flight', async () => {
    const initial = statusBoard()
    const updated = savedItem(initial)
    const staleItem: WorkItem = { ...initial.items[0], title: 'Stale snapshot' }
    const overlapping = deferred<KanbanBoardData>()
    const pendingUpdate = deferred<WorkItem>()
    const listBoard = vi
      .fn()
      .mockResolvedValueOnce(initial)
      .mockReturnValueOnce(overlapping.promise)
    const updateItem = vi.fn().mockReturnValueOnce(pendingUpdate.promise).mockRejectedValueOnce({
      nekodeAppError: true,
      code: 'adapter',
      message: 'Plane refused the follow-up.',
    })
    const app = appWith(listBoard)
    app.kanban.updateItem = updateItem
    render(<KanbanBoard app={app} projectId="p1" onConfigure={vi.fn()} />)
    fireEvent.click(await screen.findByTestId(testIdFor.kanbanItemTitle('NK-1')))
    const review = await screen.findByTestId(TEST_ID.kanbanReview)
    const status = within(review).getByLabelText('Status') as HTMLSelectElement
    expect(status.disabled).toBe(false)
    expect(status.value).toBe('s1')

    fireEvent.click(screen.getByTestId(TEST_ID.kanbanBoardRefresh))
    expect(listBoard).toHaveBeenCalledTimes(2)
    fireEvent.change(status, { target: { value: 's2' } })
    expect(updateItem).toHaveBeenCalledTimes(1)
    expect(updateItem.mock.calls[0]).toEqual(['p1', 'NK-1', { stateRef: 's2' }])
    expect(status.disabled).toBe(true)
    expect(status.value).toBe('s2')

    fireEvent.change(status, { target: { value: 's1' } })
    expect(updateItem).toHaveBeenCalledTimes(1)
    expect(updateItem.mock.calls).toEqual([['p1', 'NK-1', { stateRef: 's2' }]])
    expect(status.disabled).toBe(true)
    expect(status.value).toBe('s2')
    expect(within(review).queryByRole('alert')).toBeNull()
    expect(screen.getByTestId(TEST_ID.kanbanReviewTitle).textContent).toBe(longTitle)

    await act(async () => {
      pendingUpdate.resolve(updated)
    })
    expect(screen.getByTestId(TEST_ID.kanbanReviewTitle).textContent).toBe('Status saved')
    expect((within(review).getByLabelText('Status') as HTMLSelectElement).disabled).toBe(false)
    expect((within(review).getByLabelText('Status') as HTMLSelectElement).value).toBe('s2')
    expect(within(review).queryByRole('alert')).toBeNull()
    expect(updateItem).toHaveBeenCalledTimes(1)

    await act(async () => {
      overlapping.resolve({ ...initial, items: [staleItem, initial.items[1]] })
    })
    expect(screen.getByTestId(TEST_ID.kanbanReview)).toBe(review)
    expect(screen.getByTestId(TEST_ID.kanbanReviewTitle).textContent).toBe('Status saved')
    expect((within(review).getByLabelText('Status') as HTMLSelectElement).value).toBe('s2')
    expect(within(review).queryByRole('alert')).toBeNull()
    expect(updateItem).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByTestId(TEST_ID.kanbanReviewBack))
    expect(screen.getAllByTestId(testIdFor.kanbanItem('NK-1'))).toHaveLength(1)
    expect(listGroupCount('s2')).toBe(1)
    expect(listGroupCount('s1')).toBe(1)
    expect(
      within(screen.getByTestId(testIdFor.kanbanListGroup('s1'))).queryByTestId(
        testIdFor.kanbanItem('NK-1'),
      ),
    ).toBeNull()
    expect(screen.getByTestId(testIdFor.kanbanItemTitle('NK-1')).textContent).toBe('Status saved')
  })

  it('keeps one updated copy when an in-flight list still has the old item', async () => {
    const initial = statusBoard()
    const updated = savedItem(initial)
    const staleItem: WorkItem = { ...initial.items[0], title: 'Stale snapshot' }
    const overlapping = deferred<KanbanBoardData>()
    const laterStale = deferred<KanbanBoardData>()
    const laterMissing = deferred<KanbanBoardData>()
    const listBoard = vi
      .fn()
      .mockResolvedValueOnce(initial)
      .mockReturnValueOnce(overlapping.promise)
      .mockReturnValueOnce(laterStale.promise)
      .mockReturnValueOnce(laterMissing.promise)
    const updatePending = deferred<WorkItem>()
    const updateItem = vi.fn().mockReturnValueOnce(updatePending.promise)
    const app = appWith(listBoard)
    app.kanban.updateItem = updateItem
    render(<KanbanBoard app={app} projectId="p1" onConfigure={vi.fn()} />)
    fireEvent.click(await screen.findByTestId(testIdFor.kanbanItemTitle('NK-1')))
    const review = await screen.findByTestId(TEST_ID.kanbanReview)

    fireEvent.click(screen.getByTestId(TEST_ID.kanbanBoardRefresh))
    expect(listBoard).toHaveBeenCalledTimes(2)
    fireEvent.change(within(review).getByLabelText('Status'), { target: { value: 's2' } })
    expect(updateItem).toHaveBeenCalledTimes(1)
    expect(updateItem.mock.calls[0]).toEqual(['p1', 'NK-1', { stateRef: 's2' }])

    await act(async () => {
      updatePending.resolve(updated)
    })
    expect(screen.getByTestId(TEST_ID.kanbanReviewTitle).textContent).toBe('Status saved')
    expect((within(review).getByLabelText('Status') as HTMLSelectElement).value).toBe('s2')

    await act(async () => {
      overlapping.resolve({ ...initial, items: [staleItem, initial.items[1]] })
    })
    expect(screen.getByTestId(TEST_ID.kanbanReview)).toBe(review)
    expect(screen.getByTestId(TEST_ID.kanbanReviewTitle).textContent).toBe('Status saved')
    expect((within(review).getByLabelText('Status') as HTMLSelectElement).value).toBe('s2')

    fireEvent.click(screen.getByTestId(TEST_ID.kanbanReviewBack))
    expect(screen.getAllByTestId(testIdFor.kanbanItem('NK-1'))).toHaveLength(1)
    expect(listGroupCount('s2')).toBe(1)
    expect(listGroupCount('s1')).toBe(1)
    expect(
      within(screen.getByTestId(testIdFor.kanbanListGroup('s1'))).queryByTestId(
        testIdFor.kanbanItem('NK-1'),
      ),
    ).toBeNull()
    expect(screen.getByTestId(testIdFor.kanbanItemTitle('NK-1')).textContent).toBe('Status saved')

    fireEvent.click(screen.getByTestId(TEST_ID.kanbanBoardRefresh))
    expect(listBoard).toHaveBeenCalledTimes(3)
    await act(async () => {
      laterStale.resolve({ ...initial, items: [staleItem, initial.items[1]] })
    })
    expect(screen.getAllByTestId(testIdFor.kanbanItem('NK-1'))).toHaveLength(1)
    expect(listGroupCount('s1')).toBe(2)
    expect(listGroupCount('s2')).toBe(0)
    expect(screen.getByTestId(testIdFor.kanbanItemTitle('NK-1')).textContent).toBe('Stale snapshot')

    fireEvent.click(screen.getByTestId(TEST_ID.kanbanBoardRefresh))
    expect(listBoard).toHaveBeenCalledTimes(4)
    await act(async () => {
      laterMissing.resolve({ ...initial, items: [initial.items[1]] })
    })
    expect(screen.queryByTestId(testIdFor.kanbanItem('NK-1'))).toBeNull()
    expect(listGroupCount('s1')).toBe(1)
    expect(screen.getByTestId(testIdFor.kanbanItemTitle('NK-2')).textContent).toBe('Second task')
  })

  it('keeps an updated ref that an in-flight list omits', async () => {
    const initial = statusBoard()
    const updated = savedItem(initial)
    const overlapping = deferred<KanbanBoardData>()
    const listBoard = vi
      .fn()
      .mockResolvedValueOnce(initial)
      .mockReturnValueOnce(overlapping.promise)
    const updatePending = deferred<WorkItem>()
    const updateItem = vi.fn().mockReturnValueOnce(updatePending.promise)
    const app = appWith(listBoard)
    app.kanban.updateItem = updateItem
    render(<KanbanBoard app={app} projectId="p1" onConfigure={vi.fn()} />)
    fireEvent.click(await screen.findByTestId(testIdFor.kanbanItemTitle('NK-1')))
    const review = await screen.findByTestId(TEST_ID.kanbanReview)

    fireEvent.click(screen.getByTestId(TEST_ID.kanbanBoardRefresh))
    expect(listBoard).toHaveBeenCalledTimes(2)
    fireEvent.change(within(review).getByLabelText('Status'), { target: { value: 's2' } })
    await act(async () => {
      updatePending.resolve(updated)
    })
    await act(async () => {
      overlapping.resolve({
        ...initial,
        items: [{ ...initial.items[1], title: 'Other kept' }],
      })
    })

    expect(screen.getByTestId(TEST_ID.kanbanReview)).toBe(review)
    expect(screen.getByTestId(TEST_ID.kanbanReviewTitle).textContent).toBe('Status saved')
    expect((within(review).getByLabelText('Status') as HTMLSelectElement).value).toBe('s2')
    fireEvent.click(screen.getByTestId(TEST_ID.kanbanReviewBack))
    expect(screen.getAllByTestId(testIdFor.kanbanItem('NK-1'))).toHaveLength(1)
    expect(listGroupCount('s2')).toBe(1)
    expect(listGroupCount('s1')).toBe(1)
    expect(screen.getByTestId(testIdFor.kanbanItemTitle('NK-1')).textContent).toBe('Status saved')
    expect(screen.getByTestId(testIdFor.kanbanItemTitle('NK-2')).textContent).toBe('Other kept')
  })
})

describe('kanban review priority change', () => {
  it('saves priority only from the review, including None', async () => {
    const board = richBoard()
    const lowered = { ...board.items[0], priority: 'low' as const }
    const cleared = { ...lowered, priority: null }
    const updateItem = vi.fn().mockResolvedValueOnce(lowered).mockResolvedValueOnce(cleared)
    const app = appWith(vi.fn().mockResolvedValue(board))
    app.kanban.updateItem = updateItem
    render(<KanbanBoard app={app} projectId="p1" onConfigure={vi.fn()} />)

    const row = await screen.findByTestId(testIdFor.kanbanItem('NK-1'))
    expect(within(row).queryByLabelText('Priority')).toBeNull()
    expect(within(row).queryByRole('combobox')).toBeNull()
    fireEvent.click(within(row).getByTestId(testIdFor.kanbanItemTitle('NK-1')))

    const review = await screen.findByTestId(TEST_ID.kanbanReview)
    const priority = within(review).getByLabelText('Priority') as HTMLSelectElement
    expect(priority.getAttribute('data-testid')).toBe(TEST_ID.kanbanReviewPriority)
    expect(Array.from(priority.options).map((option) => option.value)).toEqual([
      'urgent',
      'high',
      'medium',
      'low',
      'none',
    ])
    expect(Array.from(priority.options).map((option) => option.textContent)).toEqual([
      'Urgent',
      'High',
      'Medium',
      'Low',
      'None',
    ])
    expect(priority.value).toBe('high')

    fireEvent.change(priority, { target: { value: 'low' } })
    await waitFor(() => {
      expect((within(review).getByLabelText('Priority') as HTMLSelectElement).value).toBe('low')
    })
    expect(updateItem).toHaveBeenCalledTimes(1)
    expect(updateItem.mock.calls[0]).toEqual(['p1', 'NK-1', { priority: 'low' }])
    expect(screen.getByTestId(TEST_ID.kanbanReview)).toBe(review)

    fireEvent.change(within(review).getByLabelText('Priority'), { target: { value: 'none' } })
    await waitFor(() => {
      expect(updateItem).toHaveBeenCalledTimes(2)
    })
    expect(updateItem.mock.calls[1]).toEqual(['p1', 'NK-1', { priority: null }])
    expect((within(review).getByLabelText('Priority') as HTMLSelectElement).value).toBe('none')

    fireEvent.click(screen.getByTestId(TEST_ID.kanbanReviewBack))
    const saved = screen.getByTestId(testIdFor.kanbanItem('NK-1'))
    expect(within(saved).getByTestId(testIdFor.kanbanItemPriority('NK-1')).textContent).toBe('')
    expect(within(saved).queryByTestId(testIdFor.kanbanItemPriorityDot('NK-1'))).toBeNull()
    expect(within(saved).queryByRole('combobox')).toBeNull()
  })

  it('restores priority when the update fails and ignores another write while it is in flight', async () => {
    const pendingUpdate = deferred<WorkItem>()
    const board = richBoard()
    const updateItem = vi.fn().mockReturnValueOnce(pendingUpdate.promise)
    const app = appWith(vi.fn().mockResolvedValue(board))
    app.kanban.updateItem = updateItem
    render(<KanbanBoard app={app} projectId="p1" onConfigure={vi.fn()} />)
    fireEvent.click(await screen.findByTestId(testIdFor.kanbanItemTitle('NK-1')))
    const review = await screen.findByTestId(TEST_ID.kanbanReview)
    const priority = within(review).getByLabelText('Priority') as HTMLSelectElement
    const status = within(review).getByLabelText('Status') as HTMLSelectElement

    fireEvent.change(priority, { target: { value: 'low' } })
    expect(updateItem).toHaveBeenCalledTimes(1)
    expect(updateItem.mock.calls[0]).toEqual(['p1', 'NK-1', { priority: 'low' }])
    expect(priority.disabled).toBe(true)
    expect(status.disabled).toBe(true)
    expect(priority.value).toBe('low')

    fireEvent.change(priority, { target: { value: 'urgent' } })
    fireEvent.change(status, { target: { value: 'Done' } })
    expect(updateItem).toHaveBeenCalledTimes(1)
    expect(priority.value).toBe('low')
    expect(status.value).toBe('s1')

    await act(async () => {
      pendingUpdate.reject({
        nekodeAppError: true,
        code: 'adapter',
        message: 'Plane refused the priority.',
      })
    })
    const alert = within(review).getByRole('alert')
    expect(alert.textContent).toBe('Plane refused the priority.')
    expect(alert.getAttribute('data-testid')).toBe(TEST_ID.kanbanReviewPriorityError)
    expect((within(review).getByLabelText('Priority') as HTMLSelectElement).value).toBe('high')
    expect((within(review).getByLabelText('Priority') as HTMLSelectElement).disabled).toBe(false)
    expect((within(review).getByLabelText('Status') as HTMLSelectElement).disabled).toBe(false)
    expect(updateItem).toHaveBeenCalledTimes(1)
  })
})

describe('kanban review text selection', () => {
  afterEach(() => {
    restoreClipboard()
    vi.restoreAllMocks()
  })

  it('selects review text and copies that selection', async () => {
    const writeText = vi.fn(() => Promise.resolve())
    stubClipboard({ writeText })
    render(
      <KanbanBoard
        app={appWith(vi.fn().mockResolvedValue(richBoard()))}
        projectId="p1"
        onConfigure={vi.fn()}
      />,
    )
    fireEvent.click(await screen.findByTestId(testIdFor.kanbanItemTitle('NK-1')))
    const review = await screen.findByTestId(TEST_ID.kanbanReview)
    const title = within(review).getByTestId(TEST_ID.kanbanReviewTitle)
    const description = within(review).getByTestId(TEST_ID.kanbanReviewDescription)

    vi.spyOn(window, 'getSelection').mockReturnValue({
      toString: () => 'Line one',
    } as Selection)
    // The text surfaces open the copy menu and the copy carries the current
    // selection, not the whole field.
    expect(fireEvent.contextMenu(title)).toBe(false)
    fireEvent.click(screen.getByRole('menuitem', { name: 'Copy' }))
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('Line one'))
    expect(screen.queryByRole('menu')).toBeNull()

    // A blank selection disables Copy: the menu stays open and nothing is written.
    vi.spyOn(window, 'getSelection').mockReturnValue({
      toString: () => '   ',
    } as Selection)
    fireEvent.contextMenu(description)
    const copy = screen.getByRole('menuitem', { name: 'Copy' }) as HTMLButtonElement
    expect(copy.disabled).toBe(true)
    fireEvent.click(copy)
    expect(writeText).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('menu', { name: 'Copy selection' })).toBeTruthy()

    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByRole('menu')).toBeNull()
    expect(fireEvent.contextMenu(screen.getByTestId(TEST_ID.kanbanReviewBack))).toBe(true)
    expect(screen.queryByRole('menu')).toBeNull()
  })
})

describe('kanban review comments', () => {
  function commentsBoard(): KanbanBoardData {
    return {
      states: [{ id: 's1', name: 'Backlog', group: 'backlog', order: 1 }],
      items: [
        {
          ...item('NK-1', 'Task with comments', 's1'),
          description: 'Task description',
          stateName: 'Backlog',
        },
      ],
    }
  }

  it('renders loading state then comments list with author, timestamp and text', async () => {
    const pendingComments = deferred<KanbanComment[]>()
    const getComments = vi.fn().mockReturnValue(pendingComments.promise)
    const app = appWith(vi.fn().mockResolvedValue(commentsBoard()))
    app.kanban.getComments = getComments

    render(<KanbanBoard app={app} projectId="p1" onConfigure={vi.fn()} />)
    fireEvent.click(await screen.findByTestId(testIdFor.kanbanItemTitle('NK-1')))

    expect(await screen.findByTestId(TEST_ID.kanbanReview)).toBeTruthy()
    expect(screen.getByText('Loading comments...')).toBeTruthy()
    expect(getComments).toHaveBeenCalledWith('p1', 'NK-1')

    const sampleComments: KanbanComment[] = [
      {
        id: 'comm-1',
        author: 'Alice',
        text: 'First comment body',
        createdAt: '2026-10-17T12:00:00Z',
      },
      {
        id: 'comm-2',
        author: null,
        text: 'Second comment by unknown',
        createdAt: null,
      },
      {
        id: 'comm-3',
        author: 'Bob',
        text: 'Comment with an unparseable timestamp',
        createdAt: 'yesterday',
      },
    ]

    await act(async () => {
      pendingComments.resolve(sampleComments)
    })

    expect(screen.queryByText('Loading comments...')).toBeNull()
    const list = screen.getByTestId(TEST_ID.kanbanReviewCommentsList)
    expect(list).toBeTruthy()

    const item1 = screen.getByTestId(testIdFor.kanbanReviewComment('comm-1'))
    expect(item1.textContent).toContain('Alice')
    expect(item1.textContent).toContain('First comment body')
    // The adapter's ISO UTC timestamp is shown in local time, formatted the
    // same way as the dates of work records, never as the raw string.
    expect(item1.textContent).toContain(
      new Date('2026-10-17T12:00:00Z').toLocaleString(undefined, {
        dateStyle: 'medium',
        timeStyle: 'short',
      }),
    )
    expect(item1.textContent).not.toContain('2026-10-17T12:00:00Z')

    const item2 = screen.getByTestId(testIdFor.kanbanReviewComment('comm-2'))
    expect(item2.textContent).toContain('Unknown')
    expect(item2.textContent).toContain('Second comment by unknown')

    // A value that does not parse as a date is shown unchanged.
    const item3 = screen.getByTestId(testIdFor.kanbanReviewComment('comm-3'))
    expect(item3.textContent).toContain('yesterday')
  })

  it('surfaces a rejected comments load inside the review', async () => {
    const app = appWith(vi.fn().mockResolvedValue(commentsBoard()))
    app.kanban.getComments = vi.fn().mockRejectedValue({
      nekodeAppError: true,
      code: 'network',
      message: 'Comments unavailable.',
    })

    render(<KanbanBoard app={app} projectId="p1" onConfigure={vi.fn()} />)
    fireEvent.click(await screen.findByTestId(testIdFor.kanbanItemTitle('NK-1')))

    const notice = await screen.findByTestId(TEST_ID.kanbanReviewCommentsError)
    expect(notice.textContent).toBe('Comments unavailable.')
    expect(notice.getAttribute('role')).toBe('alert')
    expect(screen.queryByTestId(TEST_ID.kanbanReviewCommentsList)).toBeNull()
  })
})

describe('kanban Start context menu (NEKODE-99)', () => {
  afterEach(() => {
    cleanup()
  })

  function appWithResumeOnNk1(): AppApi {
    return {
      kanban: {
        listBoard: vi.fn().mockResolvedValue(richBoard()),
        getComments: vi.fn().mockResolvedValue([]),
      },
      resumeSources: {
        binding: vi.fn().mockResolvedValue({ projectId: 'p1', templateId: 'tmpl-1' }),
        availability: vi.fn().mockResolvedValue({
          projectId: 'p1',
          templateId: 'tmpl-1',
          revision: 1,
          candidates: [
            {
              token: 'tok-NK-1',
              id: 'NK-1',
              title: 'NK-1',
              displayPath: 'h/NK-1.md',
              modifiedAt: new Date().toISOString(),
            },
          ],
          rejections: [],
        }),
        onChanged: vi.fn(),
      },
    } as unknown as AppApi
  }

  it('offers Start and Start without sending by mouse and keyboard on an enabled Start', async () => {
    const onStart = vi.fn()
    const onStartDraft = vi.fn()
    render(
      <KanbanBoard
        app={appWithResumeOnNk1()}
        projectId="p1"
        onConfigure={vi.fn()}
        onStart={onStart}
        onStartDraft={onStartDraft}
      />,
    )
    await screen.findByTestId(testIdFor.kanbanItemResume('NK-1'))
    const start = screen.getByTestId(testIdFor.kanbanItemStart('NK-2'))

    fireEvent.contextMenu(start)
    const menu = screen.getByRole('menu', { name: 'Start NK-2' })
    expect(within(menu).getByTestId(TEST_ID.kanbanStartMenuStart).textContent).toBe('Start')
    fireEvent.click(within(menu).getByTestId(TEST_ID.kanbanStartMenuDraft))
    expect(onStartDraft).toHaveBeenCalledTimes(1)
    expect(onStartDraft.mock.calls[0]?.[0].ref).toBe('NK-2')
    expect(onStart).not.toHaveBeenCalled()
    expect(screen.queryByTestId(TEST_ID.kanbanStartMenu)).toBeNull()

    fireEvent.keyDown(start, { key: 'ContextMenu' })
    fireEvent.click(screen.getByTestId(TEST_ID.kanbanStartMenuStart))
    expect(onStart).toHaveBeenCalledTimes(1)
    expect(onStart.mock.calls[0]?.[0].ref).toBe('NK-2')
    expect(screen.queryByTestId(TEST_ID.kanbanStartMenu)).toBeNull()

    fireEvent.keyDown(start, { key: 'F10', shiftKey: true })
    expect(screen.getByTestId(TEST_ID.kanbanStartMenu)).toBeTruthy()
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByTestId(TEST_ID.kanbanStartMenu)).toBeNull()
    expect(onStartDraft).toHaveBeenCalledTimes(1)
    expect(onStart).toHaveBeenCalledTimes(1)
  })

  it('opens no menu on a disabled Start or without a draft handler', async () => {
    const onStartDraft = vi.fn()
    const view = render(
      <KanbanBoard
        app={appWithResumeOnNk1()}
        projectId="p1"
        onConfigure={vi.fn()}
        onStart={vi.fn()}
        onStartDraft={onStartDraft}
      />,
    )
    await screen.findByTestId(testIdFor.kanbanItemResume('NK-1'))
    const disabled = screen.getByTestId(testIdFor.kanbanItemStart('NK-1'))
    fireEvent.contextMenu(disabled)
    fireEvent.keyDown(disabled, { key: 'ContextMenu' })
    expect(screen.queryByTestId(TEST_ID.kanbanStartMenu)).toBeNull()
    view.unmount()

    render(
      <KanbanBoard
        app={appWithResumeOnNk1()}
        projectId="p1"
        onConfigure={vi.fn()}
        onStart={vi.fn()}
      />,
    )
    await screen.findByTestId(testIdFor.kanbanItemResume('NK-1'))
    fireEvent.contextMenu(screen.getByTestId(testIdFor.kanbanItemStart('NK-2')))
    expect(screen.queryByTestId(TEST_ID.kanbanStartMenu)).toBeNull()
    expect(onStartDraft).not.toHaveBeenCalled()
  })

  it('opens the Start menu from the review without the copy menu', async () => {
    const onStartDraft = vi.fn()
    render(
      <KanbanBoard
        app={appWithResumeOnNk1()}
        projectId="p1"
        onConfigure={vi.fn()}
        onStart={vi.fn()}
        onStartDraft={onStartDraft}
      />,
    )
    fireEvent.click(await screen.findByTestId(testIdFor.kanbanItemTitle('NK-2')))
    const review = await screen.findByTestId(TEST_ID.kanbanReview)
    fireEvent.contextMenu(within(review).getByTestId(testIdFor.kanbanItemStart('NK-2')))
    expect(screen.queryByRole('menu', { name: 'Copy selection' })).toBeNull()
    fireEvent.click(screen.getByTestId(TEST_ID.kanbanStartMenuDraft))
    expect(onStartDraft).toHaveBeenCalledTimes(1)
    expect(onStartDraft.mock.calls[0]?.[0].ref).toBe('NK-2')
  })

  it('offers Resume and Resume without sending from the Resume chevron', async () => {
    const onResume = vi.fn()
    const onResumeDraft = vi.fn()
    render(
      <KanbanBoard
        app={appWithResumeOnNk1()}
        projectId="p1"
        onConfigure={vi.fn()}
        onStart={vi.fn()}
        onStartDraft={vi.fn()}
        onResume={onResume}
        onResumeDraft={onResumeDraft}
      />,
    )
    const options = await screen.findByTestId(testIdFor.kanbanResumeOptions('NK-1'))
    expect(options.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(options)
    expect(options.getAttribute('aria-expanded')).toBe('true')
    const menu = screen.getByRole('menu', { name: 'Resume NK-1' })
    expect(within(menu).getByTestId(TEST_ID.kanbanResumeMenuResume).textContent).toBe('Resume')
    expect(within(menu).getByTestId(TEST_ID.kanbanResumeMenuDraft).textContent).toBe(
      'Resume without sending',
    )
    fireEvent.click(within(menu).getByTestId(TEST_ID.kanbanResumeMenuDraft))
    expect(onResumeDraft).toHaveBeenCalledTimes(1)
    expect(onResumeDraft.mock.calls[0]?.[0].ref).toBe('NK-1')
    expect(onResume).not.toHaveBeenCalled()
    expect(screen.queryByTestId(TEST_ID.kanbanResumeMenu)).toBeNull()

    fireEvent.click(screen.getByTestId(testIdFor.kanbanResumeOptions('NK-1')))
    fireEvent.click(screen.getByTestId(TEST_ID.kanbanResumeMenuResume))
    expect(onResume).toHaveBeenCalledTimes(1)
    expect(onResume.mock.calls[0]?.[0].ref).toBe('NK-1')
    expect(screen.queryByTestId(TEST_ID.kanbanResumeMenu)).toBeNull()

    fireEvent.click(screen.getByTestId(testIdFor.kanbanResumeOptions('NK-1')))
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByTestId(TEST_ID.kanbanResumeMenu)).toBeNull()
    expect(onResumeDraft).toHaveBeenCalledTimes(1)
    expect(onResume).toHaveBeenCalledTimes(1)
  })

  it('opens the Resume menu from the review without the copy menu', async () => {
    const onResumeDraft = vi.fn()
    render(
      <KanbanBoard
        app={appWithResumeOnNk1()}
        projectId="p1"
        onConfigure={vi.fn()}
        onStart={vi.fn()}
        onStartDraft={vi.fn()}
        onResume={vi.fn()}
        onResumeDraft={onResumeDraft}
      />,
    )
    fireEvent.click(await screen.findByTestId(testIdFor.kanbanItemTitle('NK-1')))
    const review = await screen.findByTestId(TEST_ID.kanbanReview)
    fireEvent.click(within(review).getByTestId(testIdFor.kanbanResumeOptions('NK-1')))
    expect(screen.queryByRole('menu', { name: 'Copy selection' })).toBeNull()
    fireEvent.click(screen.getByTestId(TEST_ID.kanbanResumeMenuDraft))
    expect(onResumeDraft).toHaveBeenCalledTimes(1)
    expect(onResumeDraft.mock.calls[0]?.[0].ref).toBe('NK-1')
  })

  it('closes an open Resume menu when the item stops being resumable', async () => {
    const app = appWithResumeOnNk1()
    render(
      <KanbanBoard
        app={app}
        projectId="p1"
        onConfigure={vi.fn()}
        onStart={vi.fn()}
        onStartDraft={vi.fn()}
        onResume={vi.fn()}
        onResumeDraft={vi.fn()}
      />,
    )
    fireEvent.click(await screen.findByTestId(testIdFor.kanbanResumeOptions('NK-1')))
    expect(screen.getByTestId(TEST_ID.kanbanResumeMenu)).toBeTruthy()
    vi.mocked(app.resumeSources.availability).mockResolvedValue({
      candidates: [],
      rejections: [],
    })
    fireEvent.click(screen.getByTestId(TEST_ID.kanbanBoardRefresh))
    await waitFor(() => expect(screen.queryByTestId(TEST_ID.kanbanResumeMenu)).toBeNull())
    await waitFor(() => expect(screen.queryByTestId(testIdFor.kanbanItemResume('NK-1'))).toBeNull())
  })

  it('shows no Resume menu trigger without a draft handler', async () => {
    render(
      <KanbanBoard
        app={appWithResumeOnNk1()}
        projectId="p1"
        onConfigure={vi.fn()}
        onStart={vi.fn()}
        onResume={vi.fn()}
      />,
    )
    await screen.findByTestId(testIdFor.kanbanItemResume('NK-1'))
    expect(screen.queryByTestId(testIdFor.kanbanResumeOptions('NK-1'))).toBeNull()
  })
})

describe('kanban board - local-file revision (project-home spec Behaviour 9, Data / API, Edge cases)', () => {
  afterEach(() => {
    cleanup()
  })

  function localBoard(revision: number): KanbanBoardData {
    return {
      states: [
        { id: 'backlog', name: 'Backlog', group: 'backlog', order: 0 },
        { id: 'todo', name: 'Todo', group: 'unstarted', order: 1 },
        { id: 'done', name: 'Done', group: 'completed', order: 3 },
      ],
      items: [{ ...item('T-1', 'Local task', 'backlog'), stateName: 'Backlog' }],
      revision,
    }
  }

  async function submitNewTask(title: string): Promise<void> {
    fireEvent.click(await screen.findByRole('button', { name: /^New task$/ }))
    const form = screen.getByRole('form', { name: 'New task' })
    // Todo is the default status of a new task.
    expect((within(form).getByLabelText('Status') as HTMLSelectElement).value).toBe('todo')
    fireEvent.change(within(form).getByLabelText('Title'), { target: { value: title } })
    fireEvent.click(within(form).getByRole('button', { name: /^Create$/ }))
  }

  it('echoes the board revision on create, then the revision the write returned', async () => {
    const listBoard = vi.fn().mockResolvedValue(localBoard(4))
    const createItem = vi
      .fn()
      .mockResolvedValueOnce({
        ...item('T-2', 'One', 'todo'),
        stateName: 'Todo',
        revision: 5,
      })
      .mockResolvedValueOnce({
        ...item('T-3', 'Two', 'todo'),
        stateName: 'Todo',
        revision: 6,
      })
    const app = appWith(listBoard)
    app.kanban.createItem = createItem
    render(<KanbanBoard app={app} projectId="p1" onConfigure={vi.fn()} />)

    await submitNewTask('One')
    await screen.findByTestId(testIdFor.kanbanItem('T-2'))
    await submitNewTask('Two')
    await screen.findByTestId(testIdFor.kanbanItem('T-3'))
    expect(createItem.mock.calls).toEqual([
      ['p1', { title: 'One', stateRef: 'todo', priority: 'medium' }, 4],
      ['p1', { title: 'Two', stateRef: 'todo', priority: 'medium' }, 5],
    ])
  })

  it('echoes the revision on a status update', async () => {
    const listBoard = vi.fn().mockResolvedValue(localBoard(2))
    const updateItem = vi.fn().mockResolvedValue({
      ...item('T-1', 'Local task', 'done'),
      stateName: 'Done',
      revision: 3,
    })
    const app = appWith(listBoard)
    app.kanban.updateItem = updateItem
    render(<KanbanBoard app={app} projectId="p1" onConfigure={vi.fn()} />)
    fireEvent.click(await screen.findByTestId(testIdFor.kanbanItemTitle('T-1')))
    const review = await screen.findByTestId(TEST_ID.kanbanReview)
    fireEvent.change(within(review).getByLabelText('Status'), { target: { value: 'done' } })
    await waitFor(() => expect(updateItem).toHaveBeenCalledTimes(1))
    expect(updateItem.mock.calls[0]).toEqual(['p1', 'T-1', { stateRef: 'done' }, 2])
  })

  it('a conflict shows the error and refetches without merging', async () => {
    const listBoard = vi
      .fn()
      .mockResolvedValueOnce(localBoard(1))
      .mockResolvedValueOnce({
        ...localBoard(2),
        items: [
          { ...item('T-1', 'Local task', 'backlog'), stateName: 'Backlog' },
          { ...item('T-2', 'Written elsewhere', 'todo'), stateName: 'Todo' },
        ],
      })
    const createItem = vi.fn().mockRejectedValue({
      nekodeAppError: true,
      code: 'conflict',
      message: '.nekode/tasks.json changed since it was read. The list was reloaded; try again.',
    })
    const app = appWith(listBoard)
    app.kanban.createItem = createItem
    render(<KanbanBoard app={app} projectId="p1" onConfigure={vi.fn()} />)

    await submitNewTask('Mine')
    expect((await screen.findByRole('alert')).textContent).toContain('changed since it was read')
    await screen.findByTestId(testIdFor.kanbanItem('T-2'))
    expect(listBoard).toHaveBeenCalledTimes(2)
    expect(createItem).toHaveBeenCalledTimes(1)
    expect(createItem.mock.calls[0][2]).toBe(1)
    // The draft is kept; the user decides whether to create it again.
    expect(screen.getByRole('form', { name: 'New task' })).toBeTruthy()
  })
})

describe('kanban review title and description edit (NEKODE-196)', () => {
  function textBoard(revision?: number): KanbanBoardData {
    return {
      states: [
        { id: 's1', name: 'Backlog', group: 'backlog', order: 1 },
        { id: 's2', name: 'Done', group: 'completed', order: 2 },
      ],
      items: [
        {
          ...item('NK-1', 'Old title', 's1'),
          description: 'Old body',
          priority: 'high',
          stateName: 'Backlog',
        },
        { ...item('NK-2', 'No body', 's1'), description: null, stateName: 'Backlog' },
      ],
      ...(revision === undefined ? {} : { revision }),
    }
  }

  async function openEdit(app: AppApi, ref: string): Promise<HTMLElement> {
    render(<KanbanBoard app={app} projectId="p1" onConfigure={vi.fn()} />)
    fireEvent.click(await screen.findByTestId(testIdFor.kanbanItemTitle(ref)))
    const review = await screen.findByTestId(TEST_ID.kanbanReview)
    fireEvent.click(within(review).getByTestId(TEST_ID.kanbanReviewEdit))
    return screen.getByTestId(TEST_ID.kanbanReviewEditForm)
  }

  it('opens with the confirmed text and saves only the changed title', async () => {
    const board = textBoard()
    const listBoard = vi.fn().mockResolvedValue(board)
    const updateItem = vi.fn().mockResolvedValue({ ...board.items[0], title: 'New title' })
    const app = appWith(listBoard)
    app.kanban.updateItem = updateItem
    const form = await openEdit(app, 'NK-1')
    expect((within(form).getByLabelText('Title') as HTMLInputElement).value).toBe('Old title')
    expect((within(form).getByLabelText('Description') as HTMLTextAreaElement).value).toBe(
      'Old body',
    )

    fireEvent.change(within(form).getByLabelText('Title'), { target: { value: 'New title' } })
    fireEvent.click(within(form).getByTestId(TEST_ID.kanbanReviewEditSave))
    await waitFor(() => {
      expect(screen.getByTestId(TEST_ID.kanbanReviewTitle).textContent).toBe('New title')
    })
    expect(updateItem.mock.calls).toEqual([['p1', 'NK-1', { title: 'New title' }]])
    expect(screen.queryByTestId(TEST_ID.kanbanReviewEditForm)).toBeNull()
    expect(screen.getByTestId(TEST_ID.kanbanReviewDescription).textContent).toBe('Old body')
    expect(listBoard).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByTestId(TEST_ID.kanbanReviewBack))
    expect(screen.getByTestId(testIdFor.kanbanItemTitle('NK-1')).textContent).toBe('New title')
  })

  it('edits a missing description as empty text and sends only the description', async () => {
    const board = textBoard()
    const listBoard = vi.fn().mockResolvedValue(board)
    const updateItem = vi.fn().mockResolvedValue({ ...board.items[1], description: 'Added' })
    const app = appWith(listBoard)
    app.kanban.updateItem = updateItem
    const form = await openEdit(app, 'NK-2')
    const description = within(form).getByLabelText('Description') as HTMLTextAreaElement
    expect(description.value).toBe('')

    fireEvent.change(description, { target: { value: 'Added' } })
    fireEvent.click(within(form).getByTestId(TEST_ID.kanbanReviewEditSave))
    await waitFor(() => {
      expect(screen.getByTestId(TEST_ID.kanbanReviewDescription).textContent).toBe('Added')
    })
    expect(updateItem.mock.calls).toEqual([['p1', 'NK-2', { description: 'Added' }]])
  })

  it('sends a cleared description as empty text', async () => {
    const board = textBoard()
    const updateItem = vi.fn().mockResolvedValue({ ...board.items[0], description: '' })
    const app = appWith(vi.fn().mockResolvedValue(board))
    app.kanban.updateItem = updateItem
    const form = await openEdit(app, 'NK-1')
    fireEvent.change(within(form).getByLabelText('Description'), { target: { value: '  \n ' } })
    fireEvent.click(within(form).getByTestId(TEST_ID.kanbanReviewEditSave))
    await waitFor(() => {
      expect(screen.getByTestId(TEST_ID.kanbanReviewDescription).textContent).toBe(
        'No description.',
      )
    })
    expect(updateItem.mock.calls).toEqual([['p1', 'NK-1', { description: '' }]])
  })

  it('closes without a write when nothing changed, and Cancel discards the draft', async () => {
    const updateItem = vi.fn()
    const app = appWith(vi.fn().mockResolvedValue(textBoard()))
    app.kanban.updateItem = updateItem
    const form = await openEdit(app, 'NK-1')
    fireEvent.click(within(form).getByTestId(TEST_ID.kanbanReviewEditSave))
    expect(screen.queryByTestId(TEST_ID.kanbanReviewEditForm)).toBeNull()

    fireEvent.click(screen.getByTestId(TEST_ID.kanbanReviewEdit))
    const again = screen.getByTestId(TEST_ID.kanbanReviewEditForm)
    fireEvent.change(within(again).getByLabelText('Title'), { target: { value: 'Discarded' } })
    fireEvent.click(within(again).getByTestId(TEST_ID.kanbanReviewEditCancel))
    expect(screen.getByTestId(TEST_ID.kanbanReviewTitle).textContent).toBe('Old title')

    fireEvent.click(screen.getByTestId(TEST_ID.kanbanReviewEdit))
    expect(
      (
        within(screen.getByTestId(TEST_ID.kanbanReviewEditForm)).getByLabelText(
          'Title',
        ) as HTMLInputElement
      ).value,
    ).toBe('Old title')
    expect(updateItem).not.toHaveBeenCalled()
  })

  it('keeps the draft and shows the error when the save fails', async () => {
    const updateItem = vi.fn().mockRejectedValue({
      nekodeAppError: true,
      code: 'adapter',
      message: 'Plane rejected the update.',
    })
    const app = appWith(vi.fn().mockResolvedValue(textBoard()))
    app.kanban.updateItem = updateItem
    const form = await openEdit(app, 'NK-1')
    fireEvent.change(within(form).getByLabelText('Title'), { target: { value: 'Kept' } })
    fireEvent.click(within(form).getByTestId(TEST_ID.kanbanReviewEditSave))

    expect((await screen.findByTestId(TEST_ID.kanbanReviewEditError)).textContent).toContain(
      'Plane rejected the update.',
    )
    const still = screen.getByTestId(TEST_ID.kanbanReviewEditForm)
    expect((within(still).getByLabelText('Title') as HTMLInputElement).value).toBe('Kept')
    expect(
      (within(still).getByTestId(TEST_ID.kanbanReviewEditSave) as HTMLButtonElement).disabled,
    ).toBe(false)
  })

  it('locks Status, Priority, and Save while the text save is in flight', async () => {
    const board = textBoard()
    const write = deferred<WorkItem>()
    const updateItem = vi.fn().mockReturnValue(write.promise)
    const app = appWith(vi.fn().mockResolvedValue(board))
    app.kanban.updateItem = updateItem
    const form = await openEdit(app, 'NK-1')
    fireEvent.change(within(form).getByLabelText('Title'), { target: { value: 'Locked' } })
    fireEvent.click(within(form).getByTestId(TEST_ID.kanbanReviewEditSave))

    const review = screen.getByTestId(TEST_ID.kanbanReview)
    expect((within(review).getByLabelText('Status') as HTMLSelectElement).disabled).toBe(true)
    expect((within(review).getByLabelText('Priority') as HTMLSelectElement).disabled).toBe(true)
    expect(
      (within(form).getByTestId(TEST_ID.kanbanReviewEditSave) as HTMLButtonElement).disabled,
    ).toBe(true)
    fireEvent.submit(form)
    expect(updateItem).toHaveBeenCalledTimes(1)

    await act(async () => {
      write.resolve({ ...board.items[0], title: 'Locked' })
      await write.promise
    })
    expect(screen.getByTestId(TEST_ID.kanbanReviewTitle).textContent).toBe('Locked')
  })

  it('drops an unchanged Edit when the review closes', async () => {
    const app = appWith(vi.fn().mockResolvedValue(textBoard()))
    app.kanban.updateItem = vi.fn()
    await openEdit(app, 'NK-1')
    fireEvent.click(screen.getByTestId(TEST_ID.kanbanReviewBack))
    expect(screen.queryByTestId(TEST_ID.kanbanNotice)).toBeNull()
    fireEvent.click(await screen.findByTestId(testIdFor.kanbanItemTitle('NK-1')))
    expect(screen.queryByTestId(TEST_ID.kanbanReviewEditForm)).toBeNull()
    expect(screen.getByTestId(TEST_ID.kanbanReviewTitle).textContent).toBe('Old title')
  })

  it('echoes the local-file revision on a text save', async () => {
    const board = textBoard(7)
    const updateItem = vi.fn().mockResolvedValue({ ...board.items[0], title: 'Rev', revision: 8 })
    const app = appWith(vi.fn().mockResolvedValue(board))
    app.kanban.updateItem = updateItem
    const form = await openEdit(app, 'NK-1')
    fireEvent.change(within(form).getByLabelText('Title'), { target: { value: 'Rev' } })
    fireEvent.click(within(form).getByTestId(TEST_ID.kanbanReviewEditSave))
    await waitFor(() => expect(updateItem).toHaveBeenCalledTimes(1))
    expect(updateItem.mock.calls[0]).toEqual(['p1', 'NK-1', { title: 'Rev' }, 7])
  })
})

// Subtasks amendment (NEKODE-212): row text, review navigation, the Parent
// select on the single review write lock, and New subtask, all only when the
// bound source declares `subtasks`.
describe('kanban board - subtasks (NEKODE-212)', () => {
  const parentItem = item('NK-1', 'Parent task', 's1')
  const childItem: WorkItem = { ...item('NK-2', 'Child task', 's1'), parentId: 'id-NK-1' }
  const orphan: WorkItem = { ...item('NK-3', 'Orphan task', 's1'), parentId: 'id-GONE' }
  const subtaskBoard = (): KanbanBoardData => ({
    states: fixture.states,
    items: [parentItem, childItem, orphan],
  })

  it('unfolds the parent after Back and after Create, and keeps the other families folded', async () => {
    const other = item('NK-5', 'Other parent', 's1')
    const otherChild: WorkItem = { ...item('NK-6', 'Other child', 's1'), parentId: 'id-NK-5' }
    const board = { states: fixture.states, items: [parentItem, childItem, other, otherChild] }
    const app = appWith(vi.fn().mockResolvedValue(board))
    app.kanban.createItem = vi
      .fn()
      .mockResolvedValue({ ...item('NK-7', 'New child', 's1'), parentId: 'id-NK-1' })
    render(<KanbanBoard app={app} projectId="p1" onConfigure={vi.fn()} subtasks />)
    const isShown = (ref: string): boolean =>
      screen.queryByTestId(testIdFor.kanbanItem(ref)) !== null
    const fold = (ref: string): void => {
      fireEvent.click(screen.getByTestId(testIdFor.kanbanSubtasksToggle(ref)))
    }
    await screen.findByTestId(testIdFor.kanbanItem('NK-2'))
    fold('NK-1')
    fold('NK-5')
    expect([isShown('NK-2'), isShown('NK-6')]).toEqual([false, false])

    // A search shows the folded subtask; the folded state comes back after it.
    const search = (value: string): void => {
      fireEvent.change(screen.getByTestId(TEST_ID.kanbanSearchInput), { target: { value } })
    }
    search('child')
    expect([isShown('NK-2'), isShown('NK-6')]).toEqual([true, true])
    search('')
    expect([isShown('NK-2'), isShown('NK-6')]).toEqual([false, false])

    // The subtask opens from its parent, so Back first returns to the parent.
    fireEvent.click(screen.getByTestId(testIdFor.kanbanItemTitle('NK-1')))
    fireEvent.click(screen.getByTestId(testIdFor.kanbanReviewSubtask('NK-2')))
    fireEvent.keyDown(document.body, { key: 'Escape' })
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect([isShown('NK-2'), isShown('NK-6')]).toEqual([false, false])

    search('child')
    fireEvent.click(screen.getByTestId(testIdFor.kanbanItemTitle('NK-2')))
    fireEvent.keyDown(document.body, { key: 'Escape' })
    search('')
    expect([isShown('NK-2'), isShown('NK-6')]).toEqual([true, false])

    fold('NK-1')
    fireEvent.click(screen.getByTestId(testIdFor.kanbanItemTitle('NK-1')))
    fireEvent.click(screen.getByTestId(TEST_ID.kanbanReviewNewSubtask))
    fireEvent.change(screen.getByTestId(TEST_ID.kanbanNewTaskTitle), {
      target: { value: 'New child' },
    })
    fireEvent.click(screen.getByTestId(TEST_ID.kanbanNewTaskCreate))
    await waitFor(() => expect(isShown('NK-7')).toBe(true))
    expect([isShown('NK-2'), isShown('NK-6')]).toEqual([true, false])
    expect(document.activeElement).toBe(screen.getByTestId(testIdFor.kanbanItemTitle('NK-7')))
  })

  it('focuses the board after Back from a parent that the search does not list', async () => {
    const app = appWith(vi.fn().mockResolvedValue(subtaskBoard()))
    render(<KanbanBoard app={app} projectId="p1" onConfigure={vi.fn()} subtasks />)
    await screen.findByTestId(testIdFor.kanbanItem('NK-2'))
    fireEvent.change(screen.getByTestId(TEST_ID.kanbanSearchInput), { target: { value: 'child' } })
    const parent = within(screen.getByTestId(testIdFor.kanbanContextItem('s1', 'NK-1')))
    fireEvent.keyDown(parent.getByRole('button', { name: 'Parent task' }), { key: 'Enter' })
    expect(screen.getByTestId(TEST_ID.kanbanReviewTitle).textContent).toBe('Parent task')
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(document.activeElement).toBe(screen.getByTestId(TEST_ID.kanbanBoard))
  })

  it('keeps the focus on a task that gets its first subtask from a refresh', async () => {
    const listBoard = vi
      .fn()
      .mockResolvedValueOnce({ states: fixture.states, items: [parentItem] })
      .mockResolvedValueOnce(subtaskBoard())
    render(<KanbanBoard app={appWith(listBoard)} projectId="p1" onConfigure={vi.fn()} subtasks />)
    const title = await screen.findByTestId(testIdFor.kanbanItemTitle('NK-1'))
    title.focus()
    fireEvent.click(screen.getByTestId(TEST_ID.kanbanBoardRefresh))
    await screen.findByTestId(testIdFor.kanbanItem('NK-2'))
    expect(document.activeElement).toBe(title)
  })

  it('shows a subtask under its parent and Subtask without one, and navigates between them', async () => {
    render(
      <KanbanBoard
        app={appWith(vi.fn().mockResolvedValue(subtaskBoard()))}
        projectId="p1"
        onConfigure={vi.fn()}
        subtasks
      />,
    )
    const family = await screen.findByRole('list', { name: 'Subtasks of NK-1' })
    expect(within(family).getByTestId(testIdFor.kanbanItem('NK-2'))).toBeTruthy()
    expect(screen.getByTestId(testIdFor.kanbanItemSubtask('NK-3')).textContent).toBe('Subtask')
    expect(screen.queryByTestId(testIdFor.kanbanItemSubtask('NK-1'))).toBeNull()
    fireEvent.click(screen.getByTestId(testIdFor.kanbanItemTitle('NK-1')))
    fireEvent.click(await screen.findByTestId(testIdFor.kanbanReviewSubtask('NK-2')))
    expect(screen.getByTestId(TEST_ID.kanbanReviewTitle).textContent).toBe('Child task')
    fireEvent.click(screen.getByTestId(TEST_ID.kanbanReviewParentOpen))
    expect(screen.getByTestId(TEST_ID.kanbanReviewTitle).textContent).toBe('Parent task')
  })

  it('sets and clears the parent through updateItem under the shared review lock', async () => {
    const pendingSet = deferred<WorkItem>()
    const updateItem = vi
      .fn()
      .mockReturnValueOnce(pendingSet.promise)
      .mockResolvedValueOnce(item('NK-3', 'Orphan task', 's1'))
    const app = appWith(vi.fn().mockResolvedValue(subtaskBoard()))
    app.kanban.updateItem = updateItem
    render(<KanbanBoard app={app} projectId="p1" onConfigure={vi.fn()} subtasks />)
    fireEvent.click(await screen.findByTestId(testIdFor.kanbanItemTitle('NK-3')))
    const parent = screen.getByLabelText('Parent') as HTMLSelectElement
    fireEvent.change(parent, { target: { value: 'id-NK-1' } })
    expect(updateItem).toHaveBeenLastCalledWith('p1', 'NK-3', { parentId: 'id-NK-1' })
    expect(parent.disabled).toBe(true)
    expect((screen.getByTestId(TEST_ID.kanbanReviewStatus) as HTMLSelectElement).disabled).toBe(
      true,
    )
    expect((screen.getByTestId(TEST_ID.kanbanReviewPriority) as HTMLSelectElement).disabled).toBe(
      true,
    )
    fireEvent.change(screen.getByTestId(TEST_ID.kanbanReviewStatus), { target: { value: 's2' } })
    expect(updateItem).toHaveBeenCalledTimes(1)
    await act(async () => pendingSet.resolve({ ...orphan, parentId: 'id-NK-1' }))
    expect(parent.disabled).toBe(false)
    expect(parent.value).toBe('id-NK-1')
    expect(screen.getByTestId(TEST_ID.kanbanReviewParentOpen).textContent).toBe('NK-1 Parent task')
    fireEvent.change(parent, { target: { value: '' } })
    expect(updateItem).toHaveBeenLastCalledWith('p1', 'NK-3', { parentId: null })
    await waitFor(() => expect(screen.queryByTestId(TEST_ID.kanbanReviewParentLine)).toBeNull())
    expect(parent.value).toBe('')
  })

  it('restores the confirmed parent and shows the error when the update fails', async () => {
    const app = appWith(vi.fn().mockResolvedValue(subtaskBoard()))
    app.kanban.updateItem = vi.fn().mockRejectedValue({
      nekodeAppError: true,
      code: 'validation',
      message: 'A task cannot be its own parent.',
    })
    render(<KanbanBoard app={app} projectId="p1" onConfigure={vi.fn()} subtasks />)
    fireEvent.click(await screen.findByTestId(testIdFor.kanbanItemTitle('NK-2')))
    const parent = screen.getByLabelText('Parent') as HTMLSelectElement
    fireEvent.change(parent, { target: { value: '' } })
    expect((await screen.findByTestId(TEST_ID.kanbanReviewParentError)).textContent).toBe(
      'A task cannot be its own parent.',
    )
    expect(parent.value).toBe('id-NK-1')
  })

  it('New subtask opens New task with the reviewed item as parent and creates with parentId', async () => {
    const created: WorkItem = { ...item('NK-4', 'New child', 's1'), parentId: 'id-NK-1' }
    const app = appWith(vi.fn().mockResolvedValue(subtaskBoard()))
    app.kanban.createItem = vi.fn().mockResolvedValue(created)
    render(<KanbanBoard app={app} projectId="p1" onConfigure={vi.fn()} subtasks />)
    fireEvent.click(await screen.findByTestId(testIdFor.kanbanItemTitle('NK-1')))
    fireEvent.click(screen.getByTestId(TEST_ID.kanbanReviewNewSubtask))
    expect(screen.queryByTestId(TEST_ID.kanbanReview)).toBeNull()
    const parent = screen.getByTestId(TEST_ID.kanbanNewTaskParent) as HTMLSelectElement
    expect(parent.value).toBe('id-NK-1')
    fireEvent.change(screen.getByTestId(TEST_ID.kanbanNewTaskTitle), {
      target: { value: 'New child' },
    })
    fireEvent.change(screen.getByTestId(TEST_ID.kanbanNewTaskStatus), { target: { value: 's1' } })
    fireEvent.click(screen.getByTestId(TEST_ID.kanbanNewTaskCreate))
    await waitFor(() => expect(app.kanban.createItem).toHaveBeenCalledTimes(1))
    expect(app.kanban.createItem).toHaveBeenCalledWith('p1', {
      title: 'New child',
      stateRef: 's1',
      priority: 'medium',
      parentId: 'id-NK-1',
    })
    const row = await screen.findByTestId(testIdFor.kanbanItem('NK-4'))
    expect(row.closest('ul')?.getAttribute('aria-label')).toBe('Subtasks of NK-1')
    fireEvent.click(screen.getByTestId(testIdFor.kanbanItemTitle('NK-1')))
    expect(screen.getByTestId(testIdFor.kanbanReviewSubtask('NK-4'))).toBeTruthy()
  })

  it('resets the New task parent to None when it leaves the loaded items, and Create sends none', async () => {
    const listBoard = vi
      .fn()
      .mockResolvedValueOnce(subtaskBoard())
      .mockResolvedValueOnce({ states: fixture.states, items: [childItem, orphan] })
    const app = appWith(listBoard)
    app.kanban.createItem = vi.fn().mockResolvedValue(item('NK-5', 'Plain', 's1'))
    render(<KanbanBoard app={app} projectId="p1" onConfigure={vi.fn()} subtasks />)
    fireEvent.click(await screen.findByTestId(testIdFor.kanbanItemTitle('NK-1')))
    fireEvent.click(screen.getByTestId(TEST_ID.kanbanReviewNewSubtask))
    const parent = screen.getByTestId(TEST_ID.kanbanNewTaskParent) as HTMLSelectElement
    expect(parent.value).toBe('id-NK-1')
    fireEvent.click(screen.getByTestId(TEST_ID.kanbanBoardRefresh))
    await waitFor(() => expect(screen.queryByTestId(testIdFor.kanbanItem('NK-1'))).toBeNull())
    expect(parent.value).toBe('')
    fireEvent.change(screen.getByTestId(TEST_ID.kanbanNewTaskTitle), { target: { value: 'Plain' } })
    fireEvent.change(screen.getByTestId(TEST_ID.kanbanNewTaskStatus), { target: { value: 's1' } })
    fireEvent.click(screen.getByTestId(TEST_ID.kanbanNewTaskCreate))
    await waitFor(() => expect(app.kanban.createItem).toHaveBeenCalledTimes(1))
    expect(app.kanban.createItem).toHaveBeenCalledWith('p1', {
      title: 'Plain',
      stateRef: 's1',
      priority: 'medium',
    })
  })

  it('New task sends no parentId while the Parent select stays None', async () => {
    const app = appWith(vi.fn().mockResolvedValue(subtaskBoard()))
    app.kanban.createItem = vi.fn().mockResolvedValue(item('NK-5', 'Plain', 's1'))
    render(<KanbanBoard app={app} projectId="p1" onConfigure={vi.fn()} subtasks />)
    await screen.findByTestId(testIdFor.kanbanItem('NK-1'))
    fireEvent.click(screen.getByTestId(TEST_ID.kanbanNewTask))
    expect((screen.getByTestId(TEST_ID.kanbanNewTaskParent) as HTMLSelectElement).value).toBe('')
    fireEvent.change(screen.getByTestId(TEST_ID.kanbanNewTaskTitle), { target: { value: 'Plain' } })
    fireEvent.change(screen.getByTestId(TEST_ID.kanbanNewTaskStatus), { target: { value: 's1' } })
    fireEvent.click(screen.getByTestId(TEST_ID.kanbanNewTaskCreate))
    await waitFor(() => expect(app.kanban.createItem).toHaveBeenCalledTimes(1))
    expect(app.kanban.createItem).toHaveBeenCalledWith('p1', {
      title: 'Plain',
      stateRef: 's1',
      priority: 'medium',
    })
  })

  it('shows no subtask text, section or control without the capability', async () => {
    render(
      <KanbanBoard
        app={appWith(vi.fn().mockResolvedValue(subtaskBoard()))}
        projectId="p1"
        onConfigure={vi.fn()}
      />,
    )
    await screen.findByTestId(testIdFor.kanbanItem('NK-2'))
    expect(screen.queryByText(/^Subtask/)).toBeNull()
    fireEvent.click(screen.getByTestId(TEST_ID.kanbanNewTask))
    expect(screen.queryByTestId(TEST_ID.kanbanNewTaskParent)).toBeNull()
    fireEvent.click(screen.getByTestId(TEST_ID.kanbanNewTaskCancel))
    fireEvent.click(screen.getByTestId(testIdFor.kanbanItemTitle('NK-2')))
    expect(screen.queryByTestId(TEST_ID.kanbanReviewParentLine)).toBeNull()
    expect(screen.queryByTestId(TEST_ID.kanbanReviewSubtasks)).toBeNull()
    expect(screen.queryByLabelText('Parent')).toBeNull()
  })
})
