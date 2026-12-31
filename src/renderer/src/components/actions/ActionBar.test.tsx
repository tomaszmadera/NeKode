import {
  DEFAULT_CONTINUE_INSTRUCTION,
  DEFAULT_HANDOFF_INSTRUCTION,
} from '@shared/contracts/action-instructions-contract'
import type {
  ActionControl,
  AppApi,
  ChatInfo,
  DatabaseActionControl,
  TaskProgressSnapshot,
} from '@shared/ipc-contract'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type React from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_ACTION_BAR_LAYOUT, parseActionBarLayout } from '../../lib/action-bar-layout'
import { sessionTaskProgress } from '../../lib/task-progress'
import { registerTerminalClipboard } from '../../lib/terminal-clipboard-registry'
import { TEST_ID, testIdFor } from '../../lib/test-ids'
import { restoreClipboard, stubClipboard } from '../../test/clipboard-stub'
import { ActionBar, COPY_FAILED, COPY_NOTHING_SELECTED, PASTE_FAILED } from './ActionBar'
import { pickProgressFit } from './useActionRowFit'

afterEach(() => {
  cleanup()
  restoreClipboard()
})

function makeAppMock(): AppApi {
  return {
    actions: {
      status: vi.fn().mockResolvedValue({ status: 'idle', exitCode: null }),
      execute: vi.fn().mockResolvedValue({ status: 'success', exitCode: 0 }),
    },
    terminals: {
      write: vi.fn().mockResolvedValue(undefined),
    },
  } as unknown as AppApi
}

const customAction: ActionControl = {
  id: 'action-1',
  source: 'database',
  scope: 'global',
  projectId: null,
  title: 'Start',
  icon: null,
  group: null,
  command: 'npm start',
  cwd: null,
  runMode: 'background',
  confirm: false,
  sortOrder: 0,
}

const progressChat: ChatInfo = { id: 'c1', projectId: 'p1', name: '[PS7] NEKODE-82' }
const progressSnapshot: TaskProgressSnapshot = {
  projectId: 'p1',
  adapterId: 'example',
  status: 'ok',
  receivedAt: null,
  tasks: [
    {
      id: 'nekode-82-panel',
      ref: 'NEKODE-82',
      title: 'Active session panel',
      state: 'blocked',
      location: 'archived',
      recordState: 'valid',
      errors: [],
      activity: null,
      phases: [
        {
          name: 'Intake',
          steps: [
            { id: 'inspect', label: 'Inspect the record', shortLabel: 'Intake', done: false },
          ],
        },
        { name: 'Empty phase', steps: [] },
        {
          name: 'Delivery',
          steps: [
            { id: 'verify', label: 'Verify in Electron', shortLabel: 'Verify', done: false },
            {
              id: 'document',
              label: 'Document the panel',
              shortLabel: 'Docs',
              done: true,
            },
          ],
        },
      ],
      currentStepId: 'verify',
      currentLabel: 'Verify',
      corrections: 3,
      reviews: 0,
      nextAction: 'Run the local smoke test.',
      blockers: '<b>Terminal fixture missing.</b>',
      createdAt: null,
      updatedAt: null,
      completedAt: null,
      checkpoints: [],
      path: null,
    },
  ],
}

function progressActionBar(
  chat = progressChat,
  snapshot: TaskProgressSnapshot | null = progressSnapshot,
): React.JSX.Element {
  return (
    <ActionBar
      app={makeAppMock()}
      actions={[]}
      projectId={chat.projectId}
      activeChatId={chat.id}
      chatIsLive
      onNewTerminal={vi.fn()}
      onBottomTerminal={vi.fn()}
      onPromptCommand={vi.fn()}
      handoffInstruction={DEFAULT_HANDOFF_INSTRUCTION}
      continueInstruction={DEFAULT_CONTINUE_INSTRUCTION}
      onResume={vi.fn()}
      onError={vi.fn()}
      markdownView={null}
      task={sessionTaskProgress(chat, snapshot)}
    />
  )
}

describe('ActionBar', () => {
  it('renders fixed buttons on the left and custom actions on the right in non-kanban mode', async () => {
    const app = makeAppMock()
    render(
      <ActionBar
        app={app}
        actions={[customAction]}
        projectId="p1"
        activeChatId="c1"
        chatIsLive={true}
        onNewTerminal={vi.fn()}
        onBottomTerminal={vi.fn()}
        onPromptCommand={vi.fn()}
        handoffInstruction={DEFAULT_HANDOFF_INSTRUCTION}
        continueInstruction={DEFAULT_CONTINUE_INSTRUCTION}
        onResume={vi.fn()}
        onError={vi.fn()}
        markdownView={null}
        isKanban={false}
      />,
    )

    expect(screen.getByRole('button', { name: 'Handoff' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Resume' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Stop' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Continue' })).toBeTruthy()
    const customBtn = screen.getByRole('button', { name: 'Start' })
    expect(customBtn).toBeTruthy()

    // Custom button is inside the right ml-auto container across all tabs
    const rightContainer = customBtn.closest('div.ml-auto')
    expect(rightContainer).not.toBeNull()
  })

  it('in kanban mode, hides fixed buttons, renders kanban controls on the left, and custom actions on the right', async () => {
    const app = makeAppMock()
    const onSortByChange = vi.fn()
    const onToggleSortDirection = vi.fn()
    const onRefresh = vi.fn()
    const onNewTask = vi.fn()
    const onCloseReview = vi.fn()
    const onSearchQueryChange = vi.fn()

    render(
      <ActionBar
        app={app}
        actions={[customAction]}
        projectId="p1"
        activeChatId="c1"
        chatIsLive={true}
        onNewTerminal={vi.fn()}
        onBottomTerminal={vi.fn()}
        onPromptCommand={vi.fn()}
        handoffInstruction={DEFAULT_HANDOFF_INSTRUCTION}
        continueInstruction={DEFAULT_CONTINUE_INSTRUCTION}
        onResume={vi.fn()}
        onError={vi.fn()}
        markdownView={null}
        isKanban={true}
        kanbanControls={{
          phase: 'ready',
          listShown: true,
          refreshing: false,
          isReviewing: false,
          creatingBusy: false,
          todoState: null,
          sortState: { sortBy: 'slug', direction: 'asc' },
          searchQuery: 'first',
          onSearchQueryChange,
          onSortByChange,
          onToggleSortDirection,
          onRefresh,
          onNewTask,
          onCloseReview,
        }}
      />,
    )

    // Fixed buttons should not exist on kanban view
    expect(screen.queryByRole('button', { name: 'Handoff' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Resume' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Continue' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Copy' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Paste' })).toBeNull()

    // Kanban controls exist on the left
    expect(screen.getByTestId('kanban-sort-by')).toBeTruthy()
    expect(screen.getByTestId('kanban-sort-direction')).toBeTruthy()
    expect(screen.getByTestId('kanban-board-refresh')).toBeTruthy()
    expect(screen.getByTestId('kanban-search-input')).toBeTruthy()
    expect(screen.getByTestId('kanban-new-task')).toBeTruthy()

    // Search is controlled by the active board session.
    const searchInput = screen.getByTestId('kanban-search-input') as HTMLInputElement
    expect(searchInput.placeholder).toBe('Search titles...')
    expect(searchInput.disabled).toBe(false)
    expect(searchInput.value).toBe('first')
    fireEvent.change(searchInput, { target: { value: 'second' } })
    expect(onSearchQueryChange).toHaveBeenCalledWith('second')
    fireEvent.keyDown(searchInput, { key: 'Escape' })
    expect(onSearchQueryChange).toHaveBeenLastCalledWith('')
    fireEvent.click(screen.getByRole('button', { name: 'Clear search' }))
    expect(onSearchQueryChange).toHaveBeenLastCalledWith('')

    // Interacting with controls invokes callbacks
    fireEvent.change(screen.getByTestId('kanban-sort-by'), { target: { value: 'priority' } })
    expect(onSortByChange).toHaveBeenCalledWith('priority')

    fireEvent.click(screen.getByTestId('kanban-sort-direction'))
    expect(onToggleSortDirection).toHaveBeenCalled()

    fireEvent.click(screen.getByTestId('kanban-board-refresh'))
    expect(onRefresh).toHaveBeenCalled()

    fireEvent.click(screen.getByTestId('kanban-new-task'))
    expect(onNewTask).toHaveBeenCalled()

    // Custom button is on the right
    const customBtn = screen.getByRole('button', { name: 'Start' })
    expect(customBtn).toBeTruthy()
    expect(customBtn.closest('div.ml-auto')).not.toBeNull()

    fireEvent.click(customBtn)
    await waitFor(() => {
      expect(app.actions.execute).toHaveBeenCalledWith('action-1', 'p1', false)
    })
  })

  it('in kanban mode reviewing an item, renders the Back button', () => {
    const app = makeAppMock()
    const onCloseReview = vi.fn()

    render(
      <ActionBar
        app={app}
        actions={[]}
        projectId="p1"
        activeChatId={null}
        chatIsLive={false}
        onNewTerminal={vi.fn()}
        onBottomTerminal={vi.fn()}
        onPromptCommand={vi.fn()}
        handoffInstruction={DEFAULT_HANDOFF_INSTRUCTION}
        continueInstruction={DEFAULT_CONTINUE_INSTRUCTION}
        onResume={vi.fn()}
        onError={vi.fn()}
        markdownView={null}
        isKanban={true}
        kanbanControls={{
          phase: 'ready',
          listShown: false,
          refreshing: false,
          isReviewing: true,
          creatingBusy: false,
          todoState: null,
          searchQuery: 'first',
          onSearchQueryChange: vi.fn(),
          sortState: { sortBy: 'slug', direction: 'asc' },
          onSortByChange: vi.fn(),
          onToggleSortDirection: vi.fn(),
          onRefresh: vi.fn(),
          onNewTask: vi.fn(),
          onCloseReview,
        }}
      />,
    )

    const backButton = screen.getByTestId('kanban-review-back')
    expect(backButton).toBeTruthy()
    expect(screen.getAllByRole('button')[0]).toBe(backButton)
    fireEvent.click(backButton)
    expect(onCloseReview).toHaveBeenCalled()

    // New task button is not rendered during review
    expect(screen.queryByTestId('kanban-new-task')).toBeNull()
    // Nor do the list controls stand over the details (NEKODE-277 rule 4).
    expect(screen.queryByRole('textbox', { name: 'Search titles' })).toBeNull()
    expect(screen.queryByTestId('kanban-sort-by')).toBeNull()
    expect(screen.queryByTestId('kanban-sort-direction')).toBeNull()
  })

  it('opens the compact panel below the toolbar with grouped short names and details on demand', () => {
    render(progressActionBar())

    const button = screen.getByRole('button', {
      name: 'Step progress: step 2 of 3, Verify, fix 3',
    })
    expect(button.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(button)

    const panel = screen.getByRole('region', { name: /NEKODE-82.*Active session panel/ })
    expect(screen.getByRole('toolbar').nextElementSibling).toBe(panel)
    const steps = within(panel).getByRole('region', { name: 'Task steps' })
    expect(button.getAttribute('aria-expanded')).toBe('true')
    expect(button.getAttribute('aria-controls')).toBe(panel.id)
    expect(within(panel).getByText('Step 2/3')).toBeTruthy()
    expect(within(panel).getByText('Blocked')).toBeTruthy()
    expect(within(panel).getByText('Archived')).toBeTruthy()
    expect(within(panel).queryByText('Fix #3')).toBeNull()
    expect(within(panel).queryByText('Checklist progress: 1/3')).toBeNull()
    expect(within(panel).queryByText('No timing measurements recorded')).toBeNull()
    expect(within(panel).queryByText(/Record activity/i)).toBeNull()
    expect(within(panel).queryByText('No checkpoint')).toBeNull()
    expect(within(panel).queryByText('Done')).toBeNull()
    expect(within(panel).queryByText('Pending')).toBeNull()
    expect(panel.querySelector('time')).toBeNull()
    expect(within(panel).getByText('Next:')).toBeTruthy()
    expect(within(panel).getByText('Run the local smoke test.')).toBeTruthy()
    expect(within(panel).getByText('Blocked:')).toBeTruthy()
    expect(within(panel).getByText('<b>Terminal fixture missing.</b>')).toBeTruthy()
    expect(
      within(steps)
        .getAllByRole('heading', { level: 3 })
        .map((node) => node.textContent),
    ).toEqual(['Intake', 'Empty phase', 'Delivery'])
    expect(within(steps).getByText('No steps yet')).toBeTruthy()

    const chips = within(steps).getAllByRole('listitem')
    expect(chips).toHaveLength(3)
    const [intake, current, documented] = chips
    expect(intake.textContent).toBe('Intake')
    expect(intake.getAttribute('title')).toBe('Inspect the record (Pending)')
    expect(intake.getAttribute('data-done')).toBe('false')
    expect(current.textContent).toBe('Verify')
    expect(current.getAttribute('title')).toBe('Verify in Electron (Current)')
    expect(current.getAttribute('aria-current')).toBe('step')
    expect(documented.textContent).toBe('Docs')
    expect(documented.getAttribute('title')).toBe('Document the panel (Done)')
    expect(documented.getAttribute('data-done')).toBe('true')

    const toggle = within(panel).getByRole('button', { name: 'Show details' })
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    const details = within(panel).getByRole('region', { name: 'Task details' })
    expect(within(details).queryByText('Run the local smoke test.')).toBeNull()
    expect(within(details).getByText('Fix #3')).toBeTruthy()
    expect(within(details).getByText('Checklist progress: 1/3')).toBeTruthy()
    expect(within(details).getByText('No timing measurements recorded')).toBeTruthy()
    expect(within(details).getAllByRole('listitem')).toHaveLength(3)
    expect(within(details).getByText('Inspect the record')).toBeTruthy()
    expect(within(details).getAllByText('Pending')).toHaveLength(2)
    expect(within(details).getByText('Done')).toBeTruthy()
    expect(within(details).getByText('Current')).toBeTruthy()

    fireEvent.click(button)
    expect(button.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByRole('region')).toBeNull()
  })

  // kanban-adapter-interface, NEKODE-277 rule 3.
  it('leaves the focus in the task details when Escape there closes the panel', () => {
    render(
      <>
        {progressActionBar()}
        <article data-task-details tabIndex={-1}>
          <button type="button">In details</button>
        </article>
      </>,
    )
    fireEvent.click(screen.getByTestId(TEST_ID.taskProgressButton))
    const inDetails = screen.getByRole('button', { name: 'In details' })
    inDetails.focus()
    // The panel takes the key, so the details do not see it.
    expect(fireEvent.keyDown(inDetails, { key: 'Escape' })).toBe(false)
    expect(screen.queryByRole('region', { name: /NEKODE-82/ })).toBeNull()
    expect(document.activeElement).toBe(inDetails)
  })

  // kanban-adapter-interface, NEKODE-277 rule 3.
  it('leaves Escape in an open menu to the menu', () => {
    render(
      <>
        {progressActionBar()}
        <div role="menu">
          <button type="button" role="menuitem">
            Copy slug
          </button>
        </div>
      </>,
    )
    fireEvent.click(screen.getByTestId(TEST_ID.taskProgressButton))
    const menuItem = screen.getByRole('menuitem', { name: 'Copy slug' })
    menuItem.focus()
    fireEvent.keyDown(menuItem, { key: 'Escape' })
    expect(screen.getByRole('region', { name: /NEKODE-82/ })).toBeTruthy()
    expect(document.activeElement).toBe(menuItem)
  })

  it('returns keyboard focus to the trigger on Escape and permits outside clicks', () => {
    render(progressActionBar())
    const button = screen.getByTestId(TEST_ID.taskProgressButton)
    button.focus()
    fireEvent.click(button)

    const panel = screen.getByRole('region', { name: /NEKODE-82/ })
    expect(panel.tabIndex).toBe(0)
    panel.focus()
    expect(document.activeElement).toBe(panel)
    fireEvent.keyDown(panel, { key: 'Escape' })
    expect(button.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByRole('region')).toBeNull()
    expect(document.activeElement).toBe(button)

    fireEvent.click(button)
    expect(screen.getByRole('region', { name: /NEKODE-82/ })).toBeTruthy()
    const stop = screen.getByRole('button', { name: 'Stop' })
    stop.focus()
    fireEvent.click(stop)
    expect(screen.queryByRole('region')).toBeNull()
    expect(document.activeElement).toBe(stop)
  })

  it('refreshes open details for the same task and closes them on a new session or task', () => {
    const { rerender } = render(progressActionBar())
    fireEvent.click(screen.getByTestId(TEST_ID.taskProgressButton))
    expect(screen.getByRole('region', { name: /NEKODE-82/ })).toBeTruthy()

    const staleSnapshot: TaskProgressSnapshot = {
      ...progressSnapshot,
      status: 'stale',
      error: { code: 'runtime', message: 'Source unavailable' },
    }
    rerender(progressActionBar(progressChat, staleSnapshot))
    const stale = screen.getByRole('region', { name: /NEKODE-82/ })
    expect(within(stale).getByText('Out of date')).toBeTruthy()
    expect(within(stale).getByText('Source unavailable')).toBeTruthy()
    expect(within(stale).getByText('Run the local smoke test.')).toBeTruthy()
    expect(within(stale).getByText('<b>Terminal fixture missing.</b>')).toBeTruthy()

    const completedSnapshot: TaskProgressSnapshot = {
      ...progressSnapshot,
      tasks: [
        {
          ...progressSnapshot.tasks[0],
          state: 'completed',
          phases: [
            {
              name: 'Intake',
              steps: [{ id: 'inspect', label: 'Inspect the record', done: true }],
            },
            ...progressSnapshot.tasks[0].phases.slice(1),
          ],
          nextAction: null,
          blockers: null,
        },
      ],
    }
    rerender(progressActionBar(progressChat, completedSnapshot))
    const completed = screen.getByRole('region', { name: /NEKODE-82/ })
    expect(within(completed).getByText('Completed')).toBeTruthy()
    expect(within(completed).queryByText('Current step')).toBeNull()
    const intakeChip = within(completed).getAllByRole('listitem')[0]
    expect(intakeChip.textContent).toBe('Record')
    expect(intakeChip.getAttribute('title')).toBe('Inspect the record (Done)')
    fireEvent.click(within(completed).getByRole('button', { name: 'Show details' }))
    const completedDetails = within(completed).getByRole('region', { name: 'Task details' })
    expect(within(completedDetails).getByText('Inspect the record')).toBeTruthy()
    expect(within(completedDetails).getAllByText('Done')).toHaveLength(2)
    expect(within(completed).queryByText('Current')).toBeNull()
    expect(within(completed).queryByText('Out of date')).toBeNull()
    expect(within(completed).queryByText('Next:')).toBeNull()
    expect(within(completed).queryByText('Blocked:')).toBeNull()

    const nextChat = { ...progressChat, id: 'c2' }
    rerender(progressActionBar(nextChat, completedSnapshot))
    expect(screen.getByTestId(TEST_ID.taskProgressButton).getAttribute('aria-expanded')).toBe(
      'false',
    )
    expect(screen.queryByRole('region')).toBeNull()

    fireEvent.click(screen.getByTestId(TEST_ID.taskProgressButton))
    expect(screen.getByRole('region', { name: /NEKODE-82.*Active session panel/ })).toBeTruthy()
    const nextSnapshot: TaskProgressSnapshot = {
      ...progressSnapshot,
      tasks: [{ ...progressSnapshot.tasks[0], id: 'different-id', title: 'Different task' }],
    }
    rerender(progressActionBar(nextChat, nextSnapshot))
    expect(screen.getByTestId(TEST_ID.taskProgressButton).getAttribute('aria-expanded')).toBe(
      'false',
    )
    expect(screen.queryByRole('region')).toBeNull()
    fireEvent.click(screen.getByTestId(TEST_ID.taskProgressButton))
    expect(screen.getByRole('region', { name: /NEKODE-82.*Different task/ })).toBeTruthy()

    rerender(progressActionBar(nextChat, null))
    expect(screen.queryByTestId(TEST_ID.taskProgressButton)).toBeNull()
    expect(screen.queryByRole('region')).toBeNull()
  })

  it('displays checkpoints, partial missing checkpoints, unmapped checkpoints, record activity, timestamps, and timing states', () => {
    const measuredSnapshot: TaskProgressSnapshot = {
      ...progressSnapshot,
      tasks: [
        {
          ...progressSnapshot.tasks[0],
          location: 'live',
          state: 'active',
          activity: 'working',
          phases: [
            {
              name: 'Intake',
              steps: [
                { id: 'Phase 0.1', label: 'Inspect repository', done: true },
                { id: 'Phase 0.2', label: 'Legacy step without checkpoint', done: true },
              ],
            },
            {
              name: 'Delivery',
              steps: [{ id: 'Phase 1.1', label: 'Ship measurement UI', done: false }],
            },
          ],
          currentStepId: 'Phase 1.1',
          currentLabel: 'Ship UI',
          createdAt: '2026-10-23T09:00:00Z',
          updatedAt: '2026-10-23T09:25:00Z',
          completedAt: null,
          checkpoints: [
            { stepId: 'Phase 0.1', completedAt: '2026-10-23T09:10:05Z' },
            { stepId: 'Phase 9.9', completedAt: '2026-10-23T09:12:00Z' },
          ],
          timing: {
            entries: [
              {
                element: 'implement:1',
                kind: 'work',
                startedAt: '2026-10-23T09:10:05Z',
                endedAt: '2026-10-23T09:17:55Z',
                durationSeconds: 470,
              },
              {
                element: 'blocked',
                kind: 'wait',
                startedAt: '2026-10-23T09:18:00Z',
                endedAt: null,
                durationSeconds: null,
              },
              {
                element: 'approval',
                kind: 'wait',
                startedAt: null,
                endedAt: null,
                durationSeconds: null,
              },
            ],
            workSeconds: 470,
            waitSeconds: null,
            elapsedSeconds: 1500,
          },
        },
      ],
    }

    render(progressActionBar(progressChat, measuredSnapshot))
    fireEvent.click(screen.getByTestId(TEST_ID.taskProgressButton))

    const panel = screen.getByRole('region', { name: /NEKODE-82/ })
    expect(within(panel).getByText('Step 3/3')).toBeTruthy()
    expect(within(panel).queryByText('Checklist progress: 2/3')).toBeNull()
    expect(panel.textContent).not.toContain('%')
    expect(panel.textContent).not.toMatch(/\bETA\b/i)
    expect(within(panel).queryByText('Archived')).toBeNull()
    expect(within(panel).queryByText('Record activity')).toBeNull()
    expect(panel.querySelector('time')).toBeNull()

    fireEvent.click(within(panel).getByRole('button', { name: 'Show details' }))
    const details = within(panel).getByRole('region', { name: 'Task details' })
    expect(within(details).getByText('Checklist progress: 2/3')).toBeTruthy()
    expect(within(details).getByText('Record activity')).toBeTruthy()
    expect(within(details).getByText('Working (from record)')).toBeTruthy()
    expect(within(details).getByText('Created')).toBeTruthy()
    expect(within(details).getByText('Updated')).toBeTruthy()
    expect(within(details).queryByText('Completed')).toBeNull()

    const [step1, step2, step3] = within(details).getAllByRole('listitem')
    expect(within(step1).getByText('Done')).toBeTruthy()
    const cpTime = step1.querySelector('time[datetime="2026-10-23T09:10:05Z"]')
    expect(cpTime).toBeTruthy()
    expect(cpTime?.getAttribute('title')).toBe('2026-10-23T09:10:05Z')

    expect(within(step2).getByText('Done')).toBeTruthy()
    expect(within(step2).getByText('No checkpoint')).toBeTruthy()

    expect(within(step3).getByText('Pending')).toBeTruthy()
    expect(within(step3).getByText('Current')).toBeTruthy()
    expect(within(step3).queryByText('No checkpoint')).toBeNull()

    expect(within(details).getByText('Phase 9.9')).toBeTruthy()
    expect(details.querySelector('time[datetime="2026-10-23T09:12:00Z"]')).toBeTruthy()

    expect(within(details).getByText('implement:1')).toBeTruthy()
    expect(within(details).getAllByText('7m 50s').length).toBeGreaterThanOrEqual(1)
    expect(within(details).getByText('blocked')).toBeTruthy()
    expect(within(details).getByText('Ongoing')).toBeTruthy()
    expect(details.querySelector('time[datetime="2026-10-23T09:18:00Z"]')).toBeTruthy()
    expect(within(details).getByText('approval')).toBeTruthy()
    expect(within(details).getAllByText('Not measured').length).toBeGreaterThanOrEqual(2)
    expect(within(details).queryByText('0s')).toBeNull()
  })

  it('does not render TaskProgressButton when task is undefined', async () => {
    const app = makeAppMock()
    render(
      <ActionBar
        app={app}
        actions={[]}
        projectId="p1"
        activeChatId="c1"
        chatIsLive={true}
        onNewTerminal={vi.fn()}
        onBottomTerminal={vi.fn()}
        onPromptCommand={vi.fn()}
        handoffInstruction={DEFAULT_HANDOFF_INSTRUCTION}
        continueInstruction={DEFAULT_CONTINUE_INSTRUCTION}
        onResume={vi.fn()}
        onError={vi.fn()}
        markdownView={null}
        isKanban={false}
      />,
    )

    expect(screen.queryByTestId('task-progress-button')).toBeNull()
  })

  it('opens context menu on right click of custom action button and copies command to clipboard', async () => {
    const app = makeAppMock()
    const clipboard = stubClipboard()
    render(
      <ActionBar
        app={app}
        actions={[customAction]}
        projectId="p1"
        activeChatId="c1"
        chatIsLive={true}
        onNewTerminal={vi.fn()}
        onBottomTerminal={vi.fn()}
        onPromptCommand={vi.fn()}
        handoffInstruction={DEFAULT_HANDOFF_INSTRUCTION}
        continueInstruction={DEFAULT_CONTINUE_INSTRUCTION}
        onResume={vi.fn()}
        onError={vi.fn()}
        markdownView={null}
        isKanban={false}
      />,
    )

    const actionBtn = screen.getByTestId(testIdFor.actionButton('action-1'))
    fireEvent.contextMenu(actionBtn)

    const menu = screen.getByTestId(TEST_ID.actionContextMenu)
    expect(menu).toBeTruthy()

    const copyItem = screen.getByTestId(TEST_ID.actionContextCopyCommand)
    expect(copyItem.textContent).toBe('Copy command')

    fireEvent.click(copyItem)

    await waitFor(() => {
      expect(clipboard.writeText).toHaveBeenCalledWith('npm start')
    })
    expect(screen.queryByTestId(TEST_ID.actionContextMenu)).toBeNull()
  })

  it('opens context menu via ContextMenu and Shift+F10 keyboard shortcuts', () => {
    const app = makeAppMock()
    render(
      <ActionBar
        app={app}
        actions={[customAction]}
        projectId="p1"
        activeChatId="c1"
        chatIsLive={true}
        onNewTerminal={vi.fn()}
        onBottomTerminal={vi.fn()}
        onPromptCommand={vi.fn()}
        handoffInstruction={DEFAULT_HANDOFF_INSTRUCTION}
        continueInstruction={DEFAULT_CONTINUE_INSTRUCTION}
        onResume={vi.fn()}
        onError={vi.fn()}
        markdownView={null}
        isKanban={false}
      />,
    )

    const actionBtn = screen.getByTestId(testIdFor.actionButton('action-1'))

    // ContextMenu key
    fireEvent.keyDown(actionBtn, { key: 'ContextMenu' })
    expect(screen.getByTestId(TEST_ID.actionContextMenu)).toBeTruthy()

    // Escape closes it
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByTestId(TEST_ID.actionContextMenu)).toBeNull()

    // Shift+F10
    fireEvent.keyDown(actionBtn, { key: 'F10', shiftKey: true })
    expect(screen.getByTestId(TEST_ID.actionContextMenu)).toBeTruthy()
  })

  it('dismisses context menu on backdrop click', () => {
    const app = makeAppMock()
    render(
      <ActionBar
        app={app}
        actions={[customAction]}
        projectId="p1"
        activeChatId="c1"
        chatIsLive={true}
        onNewTerminal={vi.fn()}
        onBottomTerminal={vi.fn()}
        onPromptCommand={vi.fn()}
        handoffInstruction={DEFAULT_HANDOFF_INSTRUCTION}
        continueInstruction={DEFAULT_CONTINUE_INSTRUCTION}
        onResume={vi.fn()}
        onError={vi.fn()}
        markdownView={null}
        isKanban={false}
      />,
    )

    const actionBtn = screen.getByTestId(testIdFor.actionButton('action-1'))
    fireEvent.contextMenu(actionBtn)

    const overlay = screen.getByRole('menu', { name: 'Action' })
    fireEvent.click(overlay)
    expect(screen.queryByTestId(TEST_ID.actionContextMenu)).toBeNull()
  })

  it('does not open action context menu when right clicking fixed buttons', () => {
    const app = makeAppMock()
    render(
      <ActionBar
        app={app}
        actions={[customAction]}
        projectId="p1"
        activeChatId="c1"
        chatIsLive={true}
        onNewTerminal={vi.fn()}
        onBottomTerminal={vi.fn()}
        onPromptCommand={vi.fn()}
        handoffInstruction={DEFAULT_HANDOFF_INSTRUCTION}
        continueInstruction={DEFAULT_CONTINUE_INSTRUCTION}
        onResume={vi.fn()}
        onError={vi.fn()}
        markdownView={null}
        isKanban={false}
      />,
    )

    fireEvent.contextMenu(screen.getByRole('button', { name: 'Handoff' }))
    expect(screen.queryByTestId(TEST_ID.actionContextMenu)).toBeNull()
  })

  it('renders the new session button on the left without text and triggers onNewChat when clicked', () => {
    const app = makeAppMock()
    const onNewChat = vi.fn()
    render(
      <ActionBar
        app={app}
        actions={[]}
        projectId="p1"
        activeChatId="c1"
        chatIsLive={true}
        onNewChat={onNewChat}
        onNewTerminal={vi.fn()}
        onBottomTerminal={vi.fn()}
        onPromptCommand={vi.fn()}
        handoffInstruction={DEFAULT_HANDOFF_INSTRUCTION}
        continueInstruction={DEFAULT_CONTINUE_INSTRUCTION}
        onResume={vi.fn()}
        onError={vi.fn()}
        markdownView={null}
        isKanban={false}
      />,
    )

    const btn = screen.getByTestId(TEST_ID.actionNewChat)
    expect(btn).toBeTruthy()
    expect(btn.getAttribute('aria-label')).toBe('New session')
    expect(btn.getAttribute('title')).toBe('New session')
    expect(btn.textContent).toBe('')
    expect(btn.hasAttribute('disabled')).toBe(false)

    fireEvent.click(btn)
    expect(onNewChat).toHaveBeenCalledTimes(1)
  })

  it('disables the new session button when projectId is null or onNewChat is missing', () => {
    const app = makeAppMock()
    const { rerender } = render(
      <ActionBar
        app={app}
        actions={[]}
        projectId={null}
        activeChatId={null}
        chatIsLive={false}
        onNewChat={vi.fn()}
        onNewTerminal={vi.fn()}
        onBottomTerminal={vi.fn()}
        onPromptCommand={vi.fn()}
        handoffInstruction={DEFAULT_HANDOFF_INSTRUCTION}
        continueInstruction={DEFAULT_CONTINUE_INSTRUCTION}
        onResume={vi.fn()}
        onError={vi.fn()}
        markdownView={null}
        isKanban={false}
      />,
    )

    const btn = screen.getByTestId(TEST_ID.actionNewChat)
    expect(btn.hasAttribute('disabled')).toBe(true)

    rerender(
      <ActionBar
        app={app}
        actions={[]}
        projectId="p1"
        activeChatId="c1"
        chatIsLive={true}
        onNewTerminal={vi.fn()}
        onBottomTerminal={vi.fn()}
        onPromptCommand={vi.fn()}
        handoffInstruction={DEFAULT_HANDOFF_INSTRUCTION}
        continueInstruction={DEFAULT_CONTINUE_INSTRUCTION}
        onResume={vi.fn()}
        onError={vi.fn()}
        markdownView={null}
        isKanban={false}
      />,
    )
    expect(screen.getByTestId(TEST_ID.actionNewChat).hasAttribute('disabled')).toBe(true)
  })

  it('renders the new session button on the left in kanban mode as well', () => {
    const app = makeAppMock()
    render(
      <ActionBar
        app={app}
        actions={[]}
        projectId="p1"
        activeChatId={null}
        chatIsLive={false}
        onNewChat={vi.fn()}
        onNewTerminal={vi.fn()}
        onBottomTerminal={vi.fn()}
        onPromptCommand={vi.fn()}
        handoffInstruction={DEFAULT_HANDOFF_INSTRUCTION}
        continueInstruction={DEFAULT_CONTINUE_INSTRUCTION}
        onResume={vi.fn()}
        onError={vi.fn()}
        markdownView={null}
        isKanban={true}
      />,
    )

    const btn = screen.getByTestId(TEST_ID.actionNewChat)
    expect(btn).toBeTruthy()
    expect(btn.hasAttribute('disabled')).toBe(false)
  })

  it('renders exactly one icon: emoji when custom emoji is set, without svg status icon', () => {
    const app = makeAppMock()
    const emojiAction: ActionControl = {
      ...customAction,
      id: 'action-emoji',
      icon: '🚀',
      title: 'Deploy',
    }
    render(
      <ActionBar
        app={app}
        actions={[emojiAction]}
        projectId="p1"
        activeChatId="c1"
        chatIsLive={true}
        onNewTerminal={vi.fn()}
        onBottomTerminal={vi.fn()}
        onPromptCommand={vi.fn()}
        handoffInstruction={DEFAULT_HANDOFF_INSTRUCTION}
        continueInstruction={DEFAULT_CONTINUE_INSTRUCTION}
        onResume={vi.fn()}
        onError={vi.fn()}
        markdownView={null}
        isKanban={false}
      />,
    )

    const button = screen.getByTestId(testIdFor.actionButton('action-emoji'))
    expect(button.textContent).toContain('🚀')
    expect(button.textContent).toContain('Deploy')
    // No svg status icon inside button when emoji is present
    expect(button.querySelector('svg')).toBeNull()
  })

  it('renders svg icon when preset icon is chosen, without duplicate spans', () => {
    const app = makeAppMock()
    const presetAction: ActionControl = {
      ...customAction,
      id: 'action-preset',
      icon: 'run',
      title: 'Run Tests',
    }
    render(
      <ActionBar
        app={app}
        actions={[presetAction]}
        projectId="p1"
        activeChatId="c1"
        chatIsLive={true}
        onNewTerminal={vi.fn()}
        onBottomTerminal={vi.fn()}
        onPromptCommand={vi.fn()}
        handoffInstruction={DEFAULT_HANDOFF_INSTRUCTION}
        continueInstruction={DEFAULT_CONTINUE_INSTRUCTION}
        onResume={vi.fn()}
        onError={vi.fn()}
        markdownView={null}
        isKanban={false}
      />,
    )

    const button = screen.getByTestId(testIdFor.actionButton('action-preset'))
    expect(button.querySelector('svg')).not.toBeNull()
    // No extra emoji span
    expect(button.querySelector('span[aria-hidden="true"]')).toBeNull()
  })
})

describe('current-terminal action delivery', () => {
  const currentAction: ActionControl = {
    ...customAction,
    id: 'action-current',
    title: 'Lint here',
    command: 'pnpm lint',
    runMode: 'current-terminal',
  }

  function bar(
    app: AppApi,
    props: Partial<React.ComponentProps<typeof ActionBar>> = {},
  ): React.JSX.Element {
    return (
      <ActionBar
        app={app}
        actions={[currentAction]}
        projectId="p1"
        activeChatId="c1"
        chatIsLive={true}
        onNewTerminal={vi.fn()}
        onBottomTerminal={vi.fn()}
        onPromptCommand={vi.fn()}
        handoffInstruction={DEFAULT_HANDOFF_INSTRUCTION}
        continueInstruction={DEFAULT_CONTINUE_INSTRUCTION}
        onResume={vi.fn()}
        onError={vi.fn()}
        markdownView={null}
        isKanban={false}
        {...props}
      />
    )
  }

  function delivery() {
    return {
      status: 'success' as const,
      exitCode: null,
      completedAt: null,
      error: null,
      terminalCommand: 'pnpm lint',
      activeTerminal: true,
    }
  }

  it('writes the configured command and one CR into the active chat without creating a tab', async () => {
    const app = makeAppMock()
    vi.mocked(app.actions.execute).mockResolvedValue(delivery())
    const onNewTerminal = vi.fn()
    const onBottomTerminal = vi.fn()
    render(bar(app, { onNewTerminal, onBottomTerminal }))

    fireEvent.click(screen.getByTestId(testIdFor.actionButton('action-current')))

    await waitFor(() => expect(app.terminals.write).toHaveBeenCalledWith('c1', 'pnpm lint'))
    await waitFor(() => expect(app.terminals.write).toHaveBeenCalledWith('c1', '\r'))
    expect(app.terminals.write).toHaveBeenCalledTimes(2)
    expect(onNewTerminal).not.toHaveBeenCalled()
    expect(onBottomTerminal).not.toHaveBeenCalled()
  })

  it('disables the button while no live terminal exists and runs nothing', () => {
    const app = makeAppMock()
    render(bar(app, { activeChatId: null, chatIsLive: false }))

    const button = screen.getByTestId(testIdFor.actionButton('action-current'))
    expect(button.hasAttribute('disabled')).toBe(true)
    fireEvent.click(button)
    expect(app.actions.execute).not.toHaveBeenCalled()
    expect(app.terminals.write).not.toHaveBeenCalled()
  })

  it('honors the confirmation flag before delivering', async () => {
    const app = makeAppMock()
    vi.mocked(app.actions.execute).mockResolvedValue(delivery())
    render(bar(app, { actions: [{ ...currentAction, confirm: true }] }))
    const action = screen.getByTestId(testIdFor.actionButton('action-current'))
    action.focus()
    fireEvent.click(action)
    expect(screen.getByRole('dialog', { name: 'Run Lint here?' })).toBeTruthy()
    expect(app.actions.execute).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(action)
    expect(app.actions.execute).not.toHaveBeenCalled()
    expect(app.terminals.write).not.toHaveBeenCalled()

    fireEvent.click(action)
    fireEvent.click(screen.getByRole('button', { name: 'Run' }))
    expect(app.actions.execute).toHaveBeenCalledExactlyOnceWith('action-current', 'p1', true)
    await waitFor(() => expect(app.terminals.write).toHaveBeenCalledWith('c1', 'pnpm lint'))
  })

  it('dismisses confirmation if the terminal that would receive the action changes', () => {
    const app = makeAppMock()
    const actions = [{ ...currentAction, confirm: true }]
    const { rerender } = render(bar(app, { actions }))

    fireEvent.click(screen.getByTestId(testIdFor.actionButton('action-current')))
    expect(screen.getByRole('dialog')).toBeTruthy()

    rerender(bar(app, { actions, activeChatId: 'c2' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(app.actions.execute).not.toHaveBeenCalled()
    expect(app.terminals.write).not.toHaveBeenCalled()
  })

  it('cancels the pending submit when the row unmounts', async () => {
    const app = makeAppMock()
    vi.mocked(app.actions.execute).mockResolvedValue(delivery())
    window.NEKODE_PROMPT_SUBMIT_GAP_MS = 100
    try {
      const view = render(bar(app))
      fireEvent.click(screen.getByTestId(testIdFor.actionButton('action-current')))
      await waitFor(() => expect(app.terminals.write).toHaveBeenCalledWith('c1', 'pnpm lint'))

      view.unmount()
      await new Promise((resolve) => setTimeout(resolve, 150))
      expect(app.terminals.write).not.toHaveBeenCalledWith('c1', '\r')
    } finally {
      window.NEKODE_PROMPT_SUBMIT_GAP_MS = 0
    }
  })

  it('submits a pending terminal command while the Midnight file bar is visible', async () => {
    const app = makeAppMock()
    vi.mocked(app.actions.execute).mockResolvedValue(delivery())
    window.NEKODE_PROMPT_SUBMIT_GAP_MS = 100
    try {
      const { rerender } = render(bar(app))
      fireEvent.click(screen.getByTestId(testIdFor.actionButton('action-current')))
      await waitFor(() => expect(app.terminals.write).toHaveBeenCalledWith('c1', 'pnpm lint'))

      rerender(bar(app, { filePath: 'src/index.ts' }))
      expect(screen.queryByTestId(testIdFor.actionButton('action-current'))).toBeNull()
      expect(screen.getByRole('toolbar', { name: 'File controls' })).toBeTruthy()
      await waitFor(() => expect(app.terminals.write).toHaveBeenCalledWith('c1', '\r'))
      expect(app.terminals.write).toHaveBeenCalledTimes(2)
    } finally {
      window.NEKODE_PROMPT_SUBMIT_GAP_MS = 0
    }
  })

  it('delivers to the chat that was active when the action was invoked', async () => {
    const app = makeAppMock()
    let resolveExecute: (value: Awaited<ReturnType<AppApi['actions']['execute']>>) => void = () =>
      undefined
    vi.mocked(app.actions.execute).mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveExecute = resolve
        }),
    )
    const view = render(bar(app))
    fireEvent.click(screen.getByTestId(testIdFor.actionButton('action-current')))

    // The user switches chats while the execute call is in flight.
    view.rerender(bar(app, { activeChatId: 'c2' }))
    resolveExecute(delivery())

    await waitFor(() => expect(app.terminals.write).toHaveBeenCalledWith('c1', 'pnpm lint'))
    expect(app.terminals.write).not.toHaveBeenCalledWith('c2', 'pnpm lint')
  })

  it('keeps a grouped current-terminal member unavailable without a live terminal', () => {
    const app = makeAppMock()
    render(
      bar(app, {
        activeChatId: null,
        chatIsLive: false,
        actions: [
          { ...currentAction, id: 'g1', title: 'Lint', group: 'Checks', sortOrder: 0 },
          { ...customAction, id: 'g2', title: 'Build', group: 'Checks', sortOrder: 1 },
        ],
      }),
    )

    fireEvent.click(screen.getByTestId(testIdFor.actionGroup('Checks')))
    expect(screen.getByTestId(testIdFor.actionButton('g1')).hasAttribute('disabled')).toBe(true)
    expect(screen.getByTestId(testIdFor.actionButton('g2')).hasAttribute('disabled')).toBe(false)
  })
})

describe('action groups', () => {
  function groupedAction(
    id: string,
    title: string,
    group: string | null,
    sortOrder: number,
    extra: Partial<DatabaseActionControl> = {},
  ): DatabaseActionControl {
    return {
      id,
      source: 'database',
      scope: 'global',
      projectId: null,
      title,
      icon: null,
      group,
      command: `${title} cmd`,
      cwd: null,
      runMode: 'background',
      confirm: false,
      sortOrder,
      ...extra,
    }
  }

  function barElement(app: AppApi, actions: ActionControl[], isKanban = false, projectId = 'p1') {
    return (
      <ActionBar
        app={app}
        actions={actions}
        projectId={projectId}
        activeChatId="c1"
        chatIsLive={true}
        onNewTerminal={vi.fn()}
        onBottomTerminal={vi.fn()}
        onPromptCommand={vi.fn()}
        handoffInstruction={DEFAULT_HANDOFF_INSTRUCTION}
        continueInstruction={DEFAULT_CONTINUE_INSTRUCTION}
        onResume={vi.fn()}
        onError={vi.fn()}
        markdownView={null}
        isKanban={isKanban}
      />
    )
  }

  function renderBar(app: AppApi, actions: ActionControl[], isKanban = false) {
    return render(barElement(app, actions, isKanban))
  }

  it('collapses grouped actions into one trigger and runs the chosen member', async () => {
    const app = makeAppMock()
    renderBar(app, [
      groupedAction('a1', 'Build', 'Build', 0),
      groupedAction('a2', 'Build all', 'Build', 1),
      groupedAction('a3', 'Start', null, 2),
    ])

    expect(screen.getByTestId(testIdFor.actionButton('a3'))).toBeTruthy()
    expect(screen.queryByTestId(testIdFor.actionButton('a1'))).toBeNull()
    expect(screen.queryByTestId(testIdFor.actionButton('a2'))).toBeNull()

    fireEvent.click(screen.getByTestId(testIdFor.actionGroup('Build')))
    expect(screen.getByTestId(testIdFor.actionGroupMenu('Build'))).toBeTruthy()
    fireEvent.click(screen.getByTestId(testIdFor.actionButton('a2')))

    await waitFor(() => expect(app.actions.execute).toHaveBeenCalledWith('a2', 'p1', false))
    expect(screen.queryByTestId(testIdFor.actionGroupMenu('Build'))).toBeNull()
  })

  it('keeps a one-member group as the member button', () => {
    const app = makeAppMock()
    renderBar(app, [groupedAction('a1', 'Build', 'Build', 0), groupedAction('a2', 'Lint', null, 1)])

    expect(screen.queryByTestId(testIdFor.actionGroup('Build'))).toBeNull()
    expect(screen.getByTestId(testIdFor.actionButton('a1'))).toBeTruthy()
    expect(screen.getByTestId(testIdFor.actionButton('a2'))).toBeTruthy()
  })

  it('groups a global and a project action that share a name', () => {
    const app = makeAppMock()
    renderBar(app, [
      groupedAction('a1', 'Build', 'Release', 0),
      groupedAction('a2', 'Publish', 'Release', 1, { scope: 'project', projectId: 'p1' }),
    ])

    expect(screen.getByTestId(testIdFor.actionGroup('Release'))).toBeTruthy()
    expect(screen.queryByTestId(testIdFor.actionButton('a1'))).toBeNull()
    expect(screen.queryByTestId(testIdFor.actionButton('a2'))).toBeNull()
  })

  it('asks before running a confirmed member and runs nothing on cancel', () => {
    const app = makeAppMock()
    renderBar(app, [
      groupedAction('a1', 'Deploy', 'Ops', 0, { confirm: true }),
      groupedAction('a2', 'Restart', 'Ops', 1),
    ])

    const group = screen.getByTestId(testIdFor.actionGroup('Ops'))
    fireEvent.click(group)
    const member = screen.getByTestId(testIdFor.actionButton('a1'))
    member.focus()
    fireEvent.click(member)

    expect(screen.getByRole('dialog', { name: 'Run Deploy?' })).toBeTruthy()
    expect(screen.queryByRole('menu')).toBeNull()
    fireEvent.keyDown(screen.getByRole('button', { name: 'Run' }), { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(group)
    expect(app.actions.execute).not.toHaveBeenCalled()
  })

  it('marks the trigger while a member runs and disables only that member', async () => {
    const app = makeAppMock()
    vi.mocked(app.actions.status).mockImplementation(async (id: string) =>
      id === 'a1'
        ? { status: 'running', exitCode: null, completedAt: null, error: null }
        : { status: 'idle', exitCode: null, completedAt: null, error: null },
    )
    renderBar(app, [groupedAction('a1', 'Build', 'Ops', 0), groupedAction('a2', 'Test', 'Ops', 1)])

    fireEvent.click(screen.getByTestId(testIdFor.actionGroup('Ops')))
    await waitFor(() =>
      expect(screen.getByTestId(testIdFor.actionButton('a1')).hasAttribute('disabled')).toBe(true),
    )
    const trigger = screen.getByRole('button', { name: 'Ops, Build running' })
    expect(trigger.getAttribute('data-running')).toBe('true')
    expect(trigger.getAttribute('data-failed')).toBe('false')
    const running = screen.getByTestId(testIdFor.actionButton('a1'))
    expect(running.textContent).toContain('Running')
    expect(running.title).toBe('Build is running.\nBuild cmd')
    expect(screen.getByTestId(testIdFor.actionButton('a2')).hasAttribute('disabled')).toBe(false)
  })

  it('moves focus through the menu and gives it back to the trigger', () => {
    renderBar(makeAppMock(), [
      groupedAction('a1', 'Build', 'Ops', 0),
      groupedAction('a2', 'Test', 'Ops', 1),
    ])
    const trigger = screen.getByTestId(testIdFor.actionGroup('Ops'))
    fireEvent.click(trigger)
    const [first, second] = screen.getAllByRole('menuitem')
    expect(document.activeElement).toBe(first)
    fireEvent.keyDown(first, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(second)
    fireEvent.keyDown(second, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(first)
    fireEvent.keyDown(first, { key: 'End' })
    expect(document.activeElement).toBe(second)
    fireEvent.keyDown(second, { key: 'Escape' })
    expect(screen.queryByRole('menu')).toBeNull()
    expect(document.activeElement).toBe(trigger)
  })

  it('closes the menu on Escape and on an outside click', () => {
    const app = makeAppMock()
    renderBar(app, [groupedAction('a1', 'Build', 'Ops', 0), groupedAction('a2', 'Test', 'Ops', 1)])

    fireEvent.click(screen.getByTestId(testIdFor.actionGroup('Ops')))
    expect(screen.getByTestId(testIdFor.actionGroupMenu('Ops'))).toBeTruthy()
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByTestId(testIdFor.actionGroupMenu('Ops'))).toBeNull()

    fireEvent.click(screen.getByTestId(testIdFor.actionGroup('Ops')))
    fireEvent.click(screen.getByTestId(testIdFor.actionGroupMenu('Ops')))
    expect(screen.queryByTestId(testIdFor.actionGroupMenu('Ops'))).toBeNull()
  })

  it('keeps the copy-command menu available on a group item', async () => {
    const app = makeAppMock()
    const clipboard = stubClipboard()
    renderBar(app, [groupedAction('a1', 'Build', 'Ops', 0), groupedAction('a2', 'Test', 'Ops', 1)])

    fireEvent.click(screen.getByTestId(testIdFor.actionGroup('Ops')))
    fireEvent.contextMenu(screen.getByTestId(testIdFor.actionButton('a1')))

    expect(screen.queryByTestId(testIdFor.actionGroupMenu('Ops'))).toBeNull()
    fireEvent.click(screen.getByTestId(TEST_ID.actionContextCopyCommand))
    await waitFor(() => expect(clipboard.writeText).toHaveBeenCalledWith('Build cmd'))
  })

  it('groups actions in kanban mode as well', () => {
    const app = makeAppMock()
    renderBar(
      app,
      [groupedAction('a1', 'Build', 'Ops', 0), groupedAction('a2', 'Test', 'Ops', 1)],
      true,
    )

    expect(screen.queryByRole('button', { name: 'Handoff' })).toBeNull()
    expect(screen.getByTestId(testIdFor.actionGroup('Ops'))).toBeTruthy()
  })

  it('lists the grouped members in configured order with their titles', () => {
    const app = makeAppMock()
    renderBar(app, [
      groupedAction('a1', 'Build', 'Ops', 0),
      groupedAction('a2', 'Test suite', 'Ops', 1),
      groupedAction('a3', 'Deploy', 'Ops', 2),
    ])

    fireEvent.click(screen.getByTestId(testIdFor.actionGroup('Ops')))

    const items = screen.getAllByRole('menuitem')
    expect(items.map((item) => item.textContent)).toEqual(['Build', 'Test suite', 'Deploy'])
    expect(items.map((item) => item.getAttribute('data-testid'))).toEqual([
      testIdFor.actionButton('a1'),
      testIdFor.actionButton('a2'),
      testIdFor.actionButton('a3'),
    ])
  })

  it('marks a failed member inside the menu and on the trigger', async () => {
    const app = makeAppMock()
    vi.mocked(app.actions.status).mockImplementation(async (id: string) =>
      id === 'a1'
        ? { status: 'failed', exitCode: 1, completedAt: null, error: null }
        : { status: 'idle', exitCode: null, completedAt: null, error: null },
    )
    renderBar(app, [groupedAction('a1', 'Build', 'Ops', 0), groupedAction('a2', 'Test', 'Ops', 1)])

    fireEvent.click(screen.getByTestId(testIdFor.actionGroup('Ops')))

    await waitFor(() =>
      expect(screen.getByTestId(testIdFor.actionButton('a1')).getAttribute('data-status')).toBe(
        'failed',
      ),
    )
    expect(screen.getByTestId(testIdFor.actionButton('a1')).className).toContain('text-error')
    expect(screen.getByTestId(testIdFor.actionButton('a1')).textContent).toContain('Failed')
    const trigger = screen.getByRole('button', { name: 'Ops, Build failed' })
    expect(trigger.getAttribute('data-failed')).toBe('true')
    expect(trigger.getAttribute('data-running')).toBe('false')
  })

  it('closes the menu when the group disappears or the project changes', () => {
    const app = makeAppMock()
    const members = [groupedAction('a1', 'Build', 'Ops', 0), groupedAction('a2', 'Test', 'Ops', 1)]
    const view = renderBar(app, members)

    fireEvent.click(screen.getByTestId(testIdFor.actionGroup('Ops')))
    expect(screen.getByTestId(testIdFor.actionGroupMenu('Ops'))).toBeTruthy()

    view.rerender(barElement(app, [members[0]]))
    expect(screen.queryByTestId(testIdFor.actionGroupMenu('Ops'))).toBeNull()

    view.rerender(barElement(app, members))
    fireEvent.click(screen.getByTestId(testIdFor.actionGroup('Ops')))
    expect(screen.getByTestId(testIdFor.actionGroupMenu('Ops'))).toBeTruthy()

    view.rerender(barElement(app, members, false, 'p2'))
    expect(screen.queryByTestId(testIdFor.actionGroupMenu('Ops'))).toBeNull()
  })

  it('sends the configured Handoff instruction and keeps Stop on Ctrl+C', async () => {
    const app = makeAppMock()
    const onPromptCommand = vi.fn()
    render(
      <ActionBar
        app={app}
        actions={[]}
        projectId="p1"
        activeChatId="c1"
        chatIsLive={true}
        onNewTerminal={vi.fn()}
        onBottomTerminal={vi.fn()}
        onPromptCommand={onPromptCommand}
        handoffInstruction={'Record\nthe context'}
        continueInstruction={DEFAULT_CONTINUE_INSTRUCTION}
        onResume={vi.fn()}
        onError={vi.fn()}
        markdownView={null}
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: 'Handoff' }))
    expect(onPromptCommand).toHaveBeenCalledWith('Record\nthe context')

    fireEvent.click(screen.getByRole('button', { name: 'Stop' }))
    await waitFor(() => expect(app.terminals.write).toHaveBeenCalledWith('c1', '\x03'))
    expect(onPromptCommand).toHaveBeenCalledTimes(1)
  })

  it('sends Escape on Stop for an OpenCode chat and Ctrl+C for other agents', async () => {
    const app = makeAppMock()
    const props = {
      app,
      actions: [],
      projectId: 'p1',
      activeChatId: 'c1',
      chatIsLive: true,
      onNewTerminal: vi.fn(),
      onBottomTerminal: vi.fn(),
      onPromptCommand: vi.fn(),
      handoffInstruction: DEFAULT_HANDOFF_INSTRUCTION,
      continueInstruction: DEFAULT_CONTINUE_INSTRUCTION,
      onResume: vi.fn(),
      onError: vi.fn(),
      markdownView: null,
    }
    const view = render(<ActionBar {...props} chatAgentName="OpenCode" />)
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }))
    await waitFor(() => expect(app.terminals.write).toHaveBeenCalledWith('c1', '\x1b'))
    expect(app.terminals.write).not.toHaveBeenCalledWith('c1', '\x03')

    vi.mocked(app.terminals.write).mockClear()
    view.rerender(<ActionBar {...props} chatAgentName="Codex" />)
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }))
    await waitFor(() => expect(app.terminals.write).toHaveBeenCalledWith('c1', '\x03'))
    expect(app.terminals.write).not.toHaveBeenCalledWith('c1', '\x1b')
  })

  it('writes the configured Continue instruction and submits it once', async () => {
    const app = makeAppMock()
    render(
      <ActionBar
        app={app}
        actions={[]}
        projectId="p1"
        activeChatId="c1"
        chatIsLive={true}
        onNewTerminal={vi.fn()}
        onBottomTerminal={vi.fn()}
        onPromptCommand={vi.fn()}
        handoffInstruction={DEFAULT_HANDOFF_INSTRUCTION}
        continueInstruction={'Go\non'}
        onResume={vi.fn()}
        onError={vi.fn()}
        markdownView={null}
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
    await waitFor(() => {
      expect(app.terminals.write).toHaveBeenCalledWith('c1', 'Go\non')
      expect(app.terminals.write).toHaveBeenCalledWith('c1', '\r')
    })
    expect(app.terminals.write).toHaveBeenCalledTimes(2)
  })
})

describe('file actions and the trust dialog', () => {
  const fileAction: ActionControl = {
    id: 'file:p1:dev',
    source: 'file',
    scope: 'project',
    projectId: 'p1',
    title: 'Dev server',
    icon: null,
    group: null,
    command: 'pnpm dev',
    cwd: 'web',
    runMode: 'bottom-terminal',
    confirm: true,
    sortOrder: 0,
    fileRevision: 1,
    trusted: false,
  }
  const prompt = {
    digest: 'digest-1',
    title: 'Dev server',
    command: 'pnpm dev',
    cwd: '/repo/web',
    runMode: 'bottom-terminal',
  }
  const untrusted = {
    nekodeAppError: true,
    code: 'validation',
    message: 'Confirm this action from .nekode/actions.json before it runs.',
    detail: 'ACTION_UNTRUSTED',
    data: prompt,
  }

  function fileApp(): AppApi {
    const app = makeAppMock()
    Object.assign(app.actions, { trust: vi.fn().mockResolvedValue(undefined) })
    return app
  }

  function bar(
    app: AppApi,
    props: Partial<React.ComponentProps<typeof ActionBar>> = {},
  ): React.JSX.Element {
    return (
      <ActionBar
        app={app}
        actions={[fileAction]}
        projectId="p1"
        activeChatId="c1"
        chatIsLive={true}
        onNewTerminal={vi.fn()}
        onBottomTerminal={vi.fn()}
        onPromptCommand={vi.fn()}
        handoffInstruction={DEFAULT_HANDOFF_INSTRUCTION}
        continueInstruction={DEFAULT_CONTINUE_INSTRUCTION}
        onResume={vi.fn()}
        onError={vi.fn()}
        markdownView={null}
        isKanban={false}
        {...props}
      />
    )
  }

  it('shows the trust dialog instead of the confirmation and runs nothing on Cancel', async () => {
    const app = fileApp()
    vi.mocked(app.actions.execute).mockRejectedValue(untrusted)
    const onError = vi.fn()
    render(bar(app, { onError }))

    fireEvent.click(screen.getByTestId(testIdFor.actionButton('file:p1:dev')))

    const dialog = await screen.findByRole('dialog', { name: 'Run Dev server?' })
    expect(app.actions.execute).toHaveBeenCalledExactlyOnceWith('file:p1:dev', 'p1', false)
    expect(
      within(dialog).getByText(/comes from \.nekode\/actions\.json in the repository/),
    ).toBeTruthy()
    expect(within(dialog).getByText('pnpm dev')).toBeTruthy()
    expect(within(dialog).getByText('/repo/web')).toBeTruthy()
    expect(within(dialog).getByText('Bottom terminal')).toBeTruthy()
    expect(onError).not.toHaveBeenCalled()

    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(app.actions.trust).not.toHaveBeenCalled()
    expect(app.actions.execute).toHaveBeenCalledTimes(1)
  })

  it('trusts the digest shown, reloads the list and runs once on Run', async () => {
    const app = fileApp()
    vi.mocked(app.actions.execute).mockRejectedValueOnce(untrusted).mockResolvedValue({
      status: 'success',
      exitCode: null,
      completedAt: null,
      error: null,
      bottomTabId: 'bottom:p1:t',
      terminalCommand: 'pnpm dev',
      terminalCwd: '/repo/web',
    })
    const onReloadActions = vi.fn()
    const onBottomTerminal = vi.fn()
    render(bar(app, { onReloadActions, onBottomTerminal }))

    fireEvent.click(screen.getByTestId(testIdFor.actionButton('file:p1:dev')))
    fireEvent.click(await screen.findByRole('button', { name: 'Run' }))

    await waitFor(() => expect(onBottomTerminal).toHaveBeenCalledTimes(1))
    expect(app.actions.trust).toHaveBeenCalledExactlyOnceWith('file:p1:dev', 'digest-1')
    expect(app.actions.execute).toHaveBeenLastCalledWith('file:p1:dev', 'p1', true)
    expect(app.actions.execute).toHaveBeenCalledTimes(2)
    expect(onReloadActions).toHaveBeenCalled()
  })

  it('reports a trust conflict, reloads the list and runs nothing', async () => {
    const app = fileApp()
    vi.mocked(app.actions.execute).mockRejectedValue(untrusted)
    vi.mocked(app.actions.trust).mockRejectedValue({
      nekodeAppError: true,
      code: 'conflict',
      message: 'The action file changed. Reload and try again.',
    })
    const onError = vi.fn()
    const onReloadActions = vi.fn()
    render(bar(app, { onError, onReloadActions }))

    fireEvent.click(screen.getByTestId(testIdFor.actionButton('file:p1:dev')))
    fireEvent.click(await screen.findByRole('button', { name: 'Run' }))

    await waitFor(() =>
      expect(onError).toHaveBeenCalledWith('The action file changed. Reload and try again.'),
    )
    expect(onReloadActions).toHaveBeenCalled()
    expect(app.actions.execute).toHaveBeenCalledTimes(1)
  })

  it('keeps the ordinary confirmation for a trusted file action', () => {
    const app = fileApp()
    render(bar(app, { actions: [{ ...fileAction, trusted: true }] }))
    fireEvent.click(screen.getByTestId(testIdFor.actionButton('file:p1:dev')))
    expect(screen.getByRole('dialog', { name: 'Run Dev server?' })).toBeTruthy()
    expect(app.actions.execute).not.toHaveBeenCalled()
  })

  it('shows the error of the active project file next to the actions', () => {
    render(
      bar(fileApp(), {
        actions: [],
        fileStatus: {
          projectId: 'p1',
          state: 'error',
          revision: null,
          message:
            'The action file .nekode/actions.json is not valid: revision must be a positive integer.',
        },
      }),
    )
    expect(screen.getByRole('alert').textContent).toBe(
      'The action file .nekode/actions.json is not valid: revision must be a positive integer.',
    )
  })
})

describe('Copy and Paste fixed group (window-screenshot-terminal-clipboard)', () => {
  function bar(
    app: AppApi,
    overrides: { activeChatId?: string | null; chatIsLive?: boolean; onError?: () => void } = {},
  ) {
    return (
      <ActionBar
        app={app}
        actions={[customAction]}
        projectId="p1"
        activeChatId={overrides.activeChatId === undefined ? 'c1' : overrides.activeChatId}
        chatIsLive={overrides.chatIsLive ?? true}
        onNewTerminal={vi.fn()}
        onBottomTerminal={vi.fn()}
        onPromptCommand={vi.fn()}
        handoffInstruction={DEFAULT_HANDOFF_INSTRUCTION}
        continueInstruction={DEFAULT_CONTINUE_INSTRUCTION}
        onResume={vi.fn()}
        onError={overrides.onError ?? vi.fn()}
        markdownView={null}
      />
    )
  }

  it('places Copy | Paste right after Stop | Continue and before configurable actions', () => {
    render(bar(makeAppMock()))
    const labels = Array.from(document.querySelectorAll('button')).map(
      (b) => b.getAttribute('aria-label') ?? b.textContent,
    )
    const order = ['Handoff', 'Resume', 'Stop', 'Continue', 'Copy', 'Paste', 'Start'].map((label) =>
      labels.indexOf(label),
    )
    expect(order.every((index) => index >= 0)).toBe(true)
    expect([...order].sort((a, b) => a - b)).toEqual(order)
    expect(screen.getByRole('group', { name: 'Copy and Paste' })).toBeTruthy()
    // Icon-only: no visible text, the label is the accessible name and tooltip.
    for (const name of ['Copy', 'Paste']) {
      const button = screen.getByRole('button', { name })
      expect(button.textContent).toBe('')
      expect(button.getAttribute('title')).toBe(name)
    }
  })

  it('disables Copy and Paste without a live active chat', () => {
    const view = render(bar(makeAppMock(), { chatIsLive: false }))
    expect((screen.getByRole('button', { name: 'Copy' }) as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByRole('button', { name: 'Paste' }) as HTMLButtonElement).disabled).toBe(true)
    view.rerender(bar(makeAppMock(), { activeChatId: null }))
    expect((screen.getByRole('button', { name: 'Copy' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('copies and pastes through the active chat terminal only', async () => {
    const active = { copy: vi.fn(async () => true), paste: vi.fn(async () => {}) }
    const hidden = { copy: vi.fn(async () => true), paste: vi.fn(async () => {}) }
    const offActive = registerTerminalClipboard('c1', active)
    const offHidden = registerTerminalClipboard('c2', hidden)
    const onError = vi.fn()
    render(bar(makeAppMock(), { onError }))
    fireEvent.click(screen.getByRole('button', { name: 'Copy' }))
    fireEvent.click(screen.getByRole('button', { name: 'Paste' }))
    await waitFor(() => expect(active.paste).toHaveBeenCalledOnce())
    expect(active.copy).toHaveBeenCalledOnce()
    expect(hidden.copy).not.toHaveBeenCalled()
    expect(hidden.paste).not.toHaveBeenCalled()
    expect(onError).not.toHaveBeenCalled()
    offActive()
    offHidden()
  })

  it('reports an empty selection and clipboard failures through the notice', async () => {
    const entry = {
      copy: vi.fn(async () => false),
      paste: vi.fn(async () => {
        throw new Error('denied')
      }),
    }
    const off = registerTerminalClipboard('c1', entry)
    const onError = vi.fn()
    render(bar(makeAppMock(), { onError }))
    fireEvent.click(screen.getByRole('button', { name: 'Copy' }))
    await waitFor(() => expect(onError).toHaveBeenCalledWith(COPY_NOTHING_SELECTED))
    fireEvent.click(screen.getByRole('button', { name: 'Paste' }))
    await waitFor(() => expect(onError).toHaveBeenCalledWith(PASTE_FAILED))
    entry.copy.mockRejectedValueOnce(new Error('denied'))
    fireEvent.click(screen.getByRole('button', { name: 'Copy' }))
    await waitFor(() => expect(onError).toHaveBeenCalledWith(COPY_FAILED))
    off()
  })
})

describe('Action bar layout template (spec action-bar-layout)', () => {
  function bar(
    template: string,
    overrides: {
      isKanban?: boolean
      fileError?: boolean
      progress?: boolean
      app?: AppApi
      file?: Pick<React.ComponentProps<typeof ActionBar>, 'markdownView' | 'fileWrap'>
    } = {},
  ) {
    return (
      <ActionBar
        app={overrides.app ?? makeAppMock()}
        actions={[customAction]}
        fileStatus={
          overrides.fileError
            ? { projectId: 'p1', state: 'error', revision: null, message: 'Bad actions file' }
            : null
        }
        projectId="p1"
        activeChatId="c1"
        chatIsLive
        onNewChat={vi.fn()}
        onNewTerminal={vi.fn()}
        onBottomTerminal={vi.fn()}
        onPromptCommand={vi.fn()}
        handoffInstruction={DEFAULT_HANDOFF_INSTRUCTION}
        continueInstruction={DEFAULT_CONTINUE_INSTRUCTION}
        onResume={vi.fn()}
        onError={vi.fn()}
        markdownView={{ mode: 'preview', onChange: vi.fn() }}
        {...overrides.file}
        projectTaskProgress={
          overrides.progress ? <span data-testid="project-progress">progress</span> : undefined
        }
        isKanban={overrides.isKanban ?? false}
        layout={parseActionBarLayout(template)}
      />
    )
  }

  /** Row controls in DOM order, named by accessible name or text. */
  function controlOrder(): string[] {
    const row = screen.getByTestId(TEST_ID.actionRowSlot)
    return Array.from(
      row.querySelectorAll('button, [role="alert"], [data-testid="project-progress"]'),
    )
      .map((element) =>
        element.getAttribute('role') === 'alert'
          ? 'alert'
          : (element.getAttribute('aria-label') ?? element.textContent ?? ''),
      )
      .filter((name) => name !== '')
  }

  function rightAligned(element: Element): boolean {
    return element.closest('.ml-auto') !== null
  }

  it('renders the default as today row: groups, actions on the right, Code | Preview last (AC1)', () => {
    render(bar(DEFAULT_ACTION_BAR_LAYOUT, { fileError: true, progress: true }))
    expect(controlOrder()).toEqual([
      'New session',
      'Handoff',
      'Resume',
      'Stop',
      'Continue',
      'Copy',
      'Paste',
      'progress',
      'alert',
      'Start',
      'Code',
      'Preview',
    ])
    for (const name of ['Handoff and Resume', 'Stop and Continue', 'Copy and Paste']) {
      expect(screen.getByRole('group', { name })).toBeTruthy()
    }
    expect(screen.getByTestId(TEST_ID.actionNewChat).parentElement?.tagName).toBe('DIV')
    expect(rightAligned(screen.getByRole('button', { name: 'Handoff' }))).toBe(false)
    expect(rightAligned(screen.getByTestId(testIdFor.actionButton('action-1')))).toBe(true)
  })

  it('ends with Wrap and the views of the file, each only when it applies (Behaviour 6)', () => {
    const onChange = vi.fn()
    const onToggle = vi.fn()
    const view = render(
      bar('{stop} {spacer} {actions}', {
        file: {
          markdownView: { mode: 'code', onChange, changes: { added: 3, removed: 1 } },
          fileWrap: { on: false, onToggle },
        },
      }),
    )
    expect(controlOrder()).toEqual([
      'Stop',
      'Start',
      'Wrap lines',
      'Code',
      'Preview',
      'Changes, 3 added, 1 removed',
    ])
    const changes = screen.getByRole('button', { name: 'Changes, 3 added, 1 removed' })
    expect(changes.textContent).toBe('Changes+3-1')
    fireEvent.click(changes)
    expect(onChange).toHaveBeenCalledWith('changes')
    const wrap = screen.getByRole('button', { name: 'Wrap lines' })
    expect(wrap.getAttribute('aria-pressed')).toBe('false')
    fireEvent.click(wrap)
    expect(onToggle).toHaveBeenCalledTimes(1)
    view.unmount()

    render(
      bar('{stop}', {
        file: {
          markdownView: {
            mode: 'changes',
            onChange,
            preview: false,
            changes: { added: 0, removed: 2 },
          },
          fileWrap: null,
        },
      }),
    )
    expect(controlOrder()).toEqual(['Stop', 'Code', 'Changes, 2 removed'])
  })

  it('reorders, regroups and hides buttons from a custom template (AC2)', () => {
    render(bar('{stop}|{continue} {actions} {spacer} {newChat}'))
    expect(controlOrder()).toEqual(['Stop', 'Continue', 'Start', 'New session', 'Code', 'Preview'])
    for (const name of ['Handoff', 'Resume', 'Copy', 'Paste']) {
      expect(screen.queryByRole('button', { name })).toBeNull()
    }
    expect(screen.getByRole('group', { name: 'Stop and Continue' })).toBeTruthy()
    expect(rightAligned(screen.getByTestId(testIdFor.actionButton('action-1')))).toBe(false)
    expect(rightAligned(screen.getByTestId(TEST_ID.actionNewChat))).toBe(true)
  })

  it('names a mixed group of three and keeps each button behaviour (AC3)', () => {
    const app = makeAppMock()
    render(bar('{newChat}|{stop}|{paste}', { app }))
    expect(screen.getByRole('group', { name: 'New session, Stop and Paste' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }))
    expect(app.terminals.write).toHaveBeenCalledWith('c1', '\x03')
    expect(screen.getByRole('button', { name: 'Paste' }).getAttribute('title')).toBe('Paste')
  })

  it('keeps task progress and the actions-file alert at the right without {actions} (Behaviour 6)', () => {
    render(bar('{handoff} {stop}', { fileError: true, progress: true }))
    expect(screen.queryByTestId(testIdFor.actionButton('action-1'))).toBeNull()
    expect(controlOrder()).toEqual(['Handoff', 'Stop', 'progress', 'alert', 'Code', 'Preview'])
    expect(rightAligned(screen.getByRole('alert'))).toBe(true)
    expect(rightAligned(screen.getByTestId('project-progress'))).toBe(true)
  })

  it('left-aligns every entry without {spacer} and right-aligns every entry after a leading one', () => {
    const view = render(bar('{actions} {stop}'))
    expect(rightAligned(screen.getByTestId(testIdFor.actionButton('action-1')))).toBe(false)
    expect(rightAligned(screen.getByRole('button', { name: 'Stop' }))).toBe(false)
    expect(rightAligned(screen.getByTestId(TEST_ID.fileMarkdownPreview))).toBe(true)
    view.unmount()

    render(bar('{spacer} {stop} {actions}'))
    expect(rightAligned(screen.getByRole('button', { name: 'Stop' }))).toBe(true)
    expect(rightAligned(screen.getByTestId(testIdFor.actionButton('action-1')))).toBe(true)
  })

  it('leaves the Kanban row unchanged for any template (AC6)', () => {
    render(bar('{stop}', { isKanban: true }))
    expect(screen.getByTestId(TEST_ID.actionNewChat)).toBeTruthy()
    expect(screen.getByTestId(TEST_ID.kanbanBoardRefresh)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull()
    expect(screen.getByTestId(testIdFor.actionButton('action-1'))).toBeTruthy()
  })
})

describe('running, long and bottom-terminal actions (project-actions-bar)', () => {
  function renderActions(
    actions: ActionControl[],
    props: Partial<React.ComponentProps<typeof ActionBar>> = {},
    app = makeAppMock(),
  ) {
    return render(
      <ActionBar
        app={app}
        actions={actions}
        projectId="p1"
        activeChatId="c1"
        chatIsLive
        onNewTerminal={vi.fn()}
        onBottomTerminal={vi.fn()}
        onPromptCommand={vi.fn()}
        handoffInstruction={DEFAULT_HANDOFF_INSTRUCTION}
        continueInstruction={DEFAULT_CONTINUE_INSTRUCTION}
        onResume={vi.fn()}
        onError={vi.fn()}
        markdownView={null}
        {...props}
      />,
    )
  }

  it('gives the reason of a disabled action before its command', async () => {
    const app = makeAppMock()
    vi.mocked(app.actions.status).mockResolvedValue({
      status: 'running',
      exitCode: null,
      completedAt: null,
      error: null,
    })
    renderActions([customAction], {}, app)
    const button = screen.getByTestId<HTMLButtonElement>(testIdFor.actionButton('action-1'))
    await waitFor(() => expect(button.disabled).toBe(true))
    expect(button.title).toBe('Start is running.\nnpm start')
    cleanup()

    renderActions([{ ...customAction, runMode: 'current-terminal' }], { chatIsLive: false })
    expect(screen.getByTestId(testIdFor.actionButton('action-1')).title).toBe(
      'Open a terminal to run this action.\nnpm start',
    )
  })

  it('shows a name over 24 characters in full in the tooltip', () => {
    const fits = 'a'.repeat(24)
    const long = 'b'.repeat(25)
    renderActions([
      { ...customAction, title: fits },
      { ...customAction, id: 'action-2', title: long },
    ])
    expect(screen.getByRole('button', { name: fits }).title).toBe('npm start')
    expect(screen.getByRole('button', { name: long }).title).toBe(`${long}\nnpm start`)
  })

  it('shows the tab of a running bottom-terminal action without a confirmation or a run', () => {
    const app = makeAppMock()
    const onShowBottomTab = vi.fn()
    renderActions(
      [{ ...customAction, runMode: 'bottom-terminal', confirm: true }],
      { runningBottomTabs: new Map([['action-1', 'bottom:p1:t']]), onShowBottomTab },
      app,
    )
    const button = screen.getByTestId<HTMLButtonElement>(testIdFor.actionButton('action-1'))
    expect(button.disabled).toBe(false)
    expect(button.getAttribute('data-status')).toBe('running')
    expect(button.title).toBe('Show the terminal of Start\nnpm start')
    fireEvent.click(button)
    expect(onShowBottomTab).toHaveBeenCalledWith('p1', 'bottom:p1:t')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(app.actions.execute).not.toHaveBeenCalled()
  })

  it('keeps a running bottom-terminal member of a group enabled', () => {
    const onShowBottomTab = vi.fn()
    renderActions(
      [
        { ...customAction, runMode: 'bottom-terminal', group: 'Dev' },
        { ...customAction, id: 'action-2', title: 'Test', group: 'Dev' },
      ],
      { runningBottomTabs: new Map([['action-1', 'bottom:p1:t']]), onShowBottomTab },
    )
    fireEvent.click(screen.getByRole('button', { name: 'Dev, Start running' }))
    fireEvent.click(screen.getByTestId(testIdFor.actionButton('action-1')))
    expect(onShowBottomTab).toHaveBeenCalledWith('p1', 'bottom:p1:t')
    expect(screen.queryByRole('menu')).toBeNull()
  })
})

describe('More actions in a narrow row (action-bar-layout Behaviour 9-13)', () => {
  let width = 0
  let resize: () => void = () => undefined

  beforeEach(() => {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => width)
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(callback: () => void) {
          resize = callback
        }
        observe(): void {}
        disconnect(): void {}
      },
    )
    vi.stubGlobal('requestAnimationFrame', (callback: () => void) => {
      callback()
      return 0
    })
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  function setWidth(next: number): void {
    width = next
    act(() => resize())
  }

  const grouped: ActionControl[] = [
    customAction,
    { ...customAction, id: 'action-2', title: 'Build', group: 'Ops' },
    { ...customAction, id: 'action-3', title: 'Lint', group: 'Ops' },
  ]

  function renderRow(
    rowWidth: number,
    template: string = DEFAULT_ACTION_BAR_LAYOUT,
    props: Partial<React.ComponentProps<typeof ActionBar>> = {},
    app = makeAppMock(),
  ) {
    width = rowWidth
    return render(
      <ActionBar
        app={app}
        actions={grouped}
        projectId="p1"
        activeChatId="c1"
        chatIsLive
        onNewTerminal={vi.fn()}
        onBottomTerminal={vi.fn()}
        onPromptCommand={vi.fn()}
        handoffInstruction={DEFAULT_HANDOFF_INSTRUCTION}
        continueInstruction={DEFAULT_CONTINUE_INSTRUCTION}
        onResume={vi.fn()}
        onError={vi.fn()}
        markdownView={null}
        layout={parseActionBarLayout(template)}
        {...props}
      />,
    )
  }

  const more = (): HTMLElement => screen.getByTestId(TEST_ID.actionMore)
  const itemNames = (): Array<string | null> =>
    screen.getAllByRole('menuitem').map((item) => item.textContent)

  it('replaces the actions, Copy and Paste below 576 px (AC8)', () => {
    renderRow(576)
    expect(screen.queryByTestId(TEST_ID.actionMore)).toBeNull()
    expect(screen.getByRole('button', { name: 'Copy' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Start' })).toBeTruthy()

    setWidth(575)
    for (const name of ['Copy', 'Paste', 'Start', 'Ops']) {
      expect(screen.queryByRole('button', { name })).toBeNull()
    }
    expect(screen.getByRole('button', { name: 'Handoff' })).toBeTruthy()
    fireEvent.click(more())
    expect(itemNames()).toEqual(['Copy', 'Paste', 'Start', 'Build', 'Lint'])
    const group = screen.getByRole('group', { name: 'Ops' })
    expect(within(group).getAllByRole('menuitem')).toHaveLength(2)
  })

  it('shows a long group name in full in the tooltip of its heading (Behaviour 12)', () => {
    const long = 'Checks that run before every release'
    renderRow(400, DEFAULT_ACTION_BAR_LAYOUT, {
      actions: grouped.map((action) =>
        action.group === null ? action : { ...action, group: long },
      ),
    })
    fireEvent.click(more())
    expect(screen.getByTitle(long).textContent).toBe(long)
  })

  it('lists only what the template has (AC9)', () => {
    const view = renderRow(400, '{paste} {actions}')
    fireEvent.click(more())
    expect(itemNames()).toEqual(['Paste', 'Start', 'Build', 'Lint'])
    view.unmount()

    const second = renderRow(400, '{stop} {copy}')
    fireEvent.click(more())
    expect(itemNames()).toEqual(['Copy'])
    expect(more().closest('.ml-auto')).not.toBeNull()
    second.unmount()

    renderRow(400, '{stop}')
    expect(screen.queryByTestId(TEST_ID.actionMore)).toBeNull()
  })

  it('lists only the configurable actions in the Kanban view', () => {
    renderRow(400, DEFAULT_ACTION_BAR_LAYOUT, { isKanban: true })
    expect(screen.getByTestId(TEST_ID.kanbanBoardRefresh)).toBeTruthy()
    fireEvent.click(more())
    expect(itemNames()).toEqual(['Start', 'Build', 'Lint'])
  })

  // kanban-adapter-interface, NEKODE-277 rule 4.
  it('leaves actions without a live terminal out of a task board up to 640 px wide', () => {
    const exh = { ...customAction, id: 'action-4', title: 'Exh', runMode: 'current-terminal' }
    const props = {
      isKanban: true,
      chatIsLive: false,
      actions: [...grouped, exh] as typeof grouped,
    }
    const view = renderRow(641, DEFAULT_ACTION_BAR_LAYOUT, props)
    expect(screen.getByRole('button', { name: 'Exh' })).toBeTruthy()
    setWidth(640)
    expect(screen.queryByRole('button', { name: 'Exh' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Start' })).toBeTruthy()
    view.unmount()

    const live = renderRow(640, DEFAULT_ACTION_BAR_LAYOUT, { ...props, chatIsLive: true })
    expect(screen.getByRole('button', { name: 'Exh' })).toBeTruthy()
    live.unmount()
    // The home tab of a project without a task list, then a session tab.
    const home = renderRow(640, DEFAULT_ACTION_BAR_LAYOUT, {
      ...props,
      isKanban: false,
      projectTaskProgress: <span>progress</span>,
    })
    expect(screen.queryByRole('button', { name: 'Exh' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Start' })).toBeTruthy()
    home.unmount()
    renderRow(640, DEFAULT_ACTION_BAR_LAYOUT, { ...props, isKanban: false })
    expect(screen.getByRole('button', { name: 'Exh' })).toBeTruthy()
  })

  it('carries the marks of every action in its menu', async () => {
    const app = makeAppMock()
    vi.mocked(app.actions.status).mockImplementation(async (id) => ({
      status: id === 'action-1' ? 'running' : id === 'action-3' ? 'failed' : 'idle',
      exitCode: null,
      completedAt: null,
      error: null,
    }))
    renderRow(400, DEFAULT_ACTION_BAR_LAYOUT, {}, app)
    const trigger = await screen.findByRole('button', {
      name: 'More actions, Start running, Lint failed',
    })
    expect(trigger.getAttribute('data-running')).toBe('true')
    expect(trigger.getAttribute('data-failed')).toBe('true')
  })

  it('runs an action and copies the selection from the menu', async () => {
    const app = makeAppMock()
    const copy = vi.fn().mockResolvedValue(true)
    const unregister = registerTerminalClipboard('c1', { copy, paste: vi.fn() })
    renderRow(400, DEFAULT_ACTION_BAR_LAYOUT, {}, app)
    fireEvent.click(more())
    fireEvent.click(screen.getByRole('menuitem', { name: 'Copy' }))
    expect(copy).toHaveBeenCalledTimes(1)
    fireEvent.click(more())
    fireEvent.click(screen.getByRole('menuitem', { name: 'Build' }))
    await waitFor(() => expect(app.actions.execute).toHaveBeenCalledWith('action-2', 'p1', false))
    expect(screen.queryByRole('menu')).toBeNull()
    unregister()
  })

  it('moves focus with the replaced control and closes an open menu (Behaviour 13)', () => {
    renderRow(800)
    screen.getByRole('button', { name: 'Start' }).focus()
    setWidth(500)
    expect(document.activeElement).toBe(more())
    setWidth(800)
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Start' }))

    fireEvent.click(screen.getByTestId(testIdFor.actionGroup('Ops')))
    setWidth(500)
    expect(screen.queryByRole('menu')).toBeNull()
    expect(document.activeElement).toBe(more())

    const handoff = screen.getByRole('button', { name: 'Handoff' })
    handoff.focus()
    setWidth(800)
    expect(document.activeElement).toBe(handoff)
  })

  it('uses the longest progress version that gives the lowest row (AC10)', () => {
    expect(pickProgressFit([46, 46, 46])).toBe('full')
    expect(pickProgressFit([84, 46, 46])).toBe('narrow')
    expect(pickProgressFit([84, 84, 46])).toBe('none')
    expect(pickProgressFit([84, 84, 84])).toBe('full')

    const heights: Record<string, number> = { full: 84, narrow: 46, none: 46 }
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (
      this: HTMLElement,
    ) {
      return heights[this.dataset.progressFit ?? 'full'] ?? 0
    })
    renderRow(800, DEFAULT_ACTION_BAR_LAYOUT, {
      task: sessionTaskProgress(progressChat, progressSnapshot),
    })
    expect(screen.getByTestId(TEST_ID.actionRowSlot).dataset.progressFit).toBe('narrow')
  })
})
