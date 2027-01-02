import type { ChatInfo, GitBranches, ProjectInfo, TaskProgressSnapshot } from '@shared/ipc-contract'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type React from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TEST_ID, testIdFor } from '../../lib/test-ids'
import { ChatStoreContext, createChatStore } from '../../stores/useChatStore'
import { createProjectStore, ProjectStoreContext } from '../../stores/useProjectStore'
import {
  createSettingsStore,
  SESSION_GROUPS_STORAGE_KEY,
  SettingsStoreContext,
} from '../../stores/useSettingsStore'
import { createAppApiStub } from '../../test/app-api-stub'
import { LeftNavigation } from './LeftNavigation'

afterEach(cleanup)

type NavigationFixture = React.ComponentProps<typeof LeftNavigation> & {
  projects: ProjectInfo[]
  projectColors: Record<string, string>
  chatsByProject: Record<string, ChatInfo[]>
  expandedProjectIds: ReadonlySet<string>
  selectedProjectId: string | null
  selectedChatId: string | null
  attention: Record<string, { message: string | null }>
  activity?: ReadonlySet<string>
  taskSnapshots?: Record<string, TaskProgressSnapshot>
  kanbanProjectIds: ReadonlySet<string>
}

function navigation(
  {
    projects,
    projectColors,
    chatsByProject,
    expandedProjectIds,
    selectedProjectId,
    selectedChatId,
    attention,
    activity = new Set(),
    taskSnapshots = {},
    kanbanProjectIds,
    ...props
  }: NavigationFixture,
  projectStore = createProjectStore(),
  chatStore = createChatStore(),
  settingsStore = createSettingsStore({
    app: props.app ?? createAppApiStub(),
    reportError: vi.fn(),
  }),
): React.JSX.Element {
  projectStore.setState({
    projects,
    projectColors,
    expandedProjectIds,
    selectedProjectId,
    kanbanProjectIds,
  })
  chatStore.setState({
    chatsByProject,
    selectedChatId,
    chatAttention: attention,
    chatActivity: activity,
    taskSnapshots,
  })
  return (
    <ProjectStoreContext.Provider value={projectStore}>
      <ChatStoreContext.Provider value={chatStore}>
        <SettingsStoreContext.Provider value={settingsStore}>
          <LeftNavigation {...props} />
        </SettingsStoreContext.Provider>
      </ChatStoreContext.Provider>
    </ProjectStoreContext.Provider>
  )
}

function progressSnapshot(ref: string, stale = false): TaskProgressSnapshot {
  return {
    projectId: 'p1',
    adapterId: 'example',
    status: stale ? 'stale' : 'ok',
    receivedAt: null,
    ...(stale ? { error: { code: 'transient' as const, message: 'Source unavailable' } } : {}),
    tasks: [
      {
        id: ref.toLowerCase(),
        ref,
        title: null,
        state: 'active',
        location: 'live',
        recordState: 'valid',
        errors: [],
        activity: null,
        phases: [
          {
            name: 'Work',
            steps: Array.from({ length: 8 }, (_, index) => ({
              id: `step-${index + 1}`,
              label: index === 4 ? 'Fixes' : `Step ${index + 1}`,
              done: index < 4,
            })),
          },
        ],
        currentStepId: 'step-5',
        currentLabel: null,
        corrections: 0,
        reviews: 0,
        nextAction: null,
        blockers: null,
        createdAt: null,
        updatedAt: null,
        completedAt: null,
        checkpoints: [],
        path: '.agents/tasks/example/task.md',
      },
    ],
  }
}

function defaultProps() {
  const projects: ProjectInfo[] = [
    { id: 'p1', name: 'NEKODE', path: 'F:/projects/NeKode', runtimeLabel: null },
    { id: 'p2', name: 'AGENT-HARNESS', path: 'F:/projects/agent-harness', runtimeLabel: null },
  ]
  return {
    projects,
    projectColors: {},
    chatsByProject: {},
    expandedProjectIds: new Set(['p1']),
    selectedProjectId: 'p1',
    selectedChatId: null,
    attention: {},
    attentionBadgeEnabled: true,
    attentionActiveIndicatorEnabled: true,
    onSelectProject: vi.fn(),
    onToggleProject: vi.fn(),
    onSelectChat: vi.fn(),
    onAddProject: vi.fn(),
    onRemoveProject: vi.fn(),
    onOpenProjectFiles: vi.fn(),
    kanbanProjectIds: new Set<string>(),
    onOpenProjectKanban: vi.fn(),
    onOpenProjectSettings: vi.fn(),
    onCreateChat: vi.fn().mockResolvedValue(true),
    onCreateAgentChat: vi.fn().mockResolvedValue(true),
    loadAgentProfiles: vi.fn().mockResolvedValue({ version: 1, profiles: [] }),
    onConfigureAgents: vi.fn(),
    onOpenInFileExplorer: vi.fn(),
    onCopyProjectPath: vi.fn(),
    onRequestCloseChat: vi.fn(),
    notice: null,
  }
}

describe('LeftNavigation session status indicators', () => {
  it('subscribes directly to project and chat store updates without domain props', () => {
    const projectStore = createProjectStore()
    const chatStore = createChatStore()
    render(
      navigation(
        { ...defaultProps(), projects: [], expandedProjectIds: new Set(), selectedProjectId: null },
        projectStore,
        chatStore,
      ),
    )
    expect(screen.queryByTestId(testIdFor.projectSelect('p1'))).toBeNull()
    act(() => {
      projectStore.getState().setProjects(defaultProps().projects)
      projectStore.getState().setExpandedProjectIds(new Set(['p1']))
      projectStore.getState().setSelectedProjectId('p1')
      chatStore
        .getState()
        .setChatsByProject({ p1: [{ id: 'c1', projectId: 'p1', name: 'Direct' }] })
      chatStore.getState().setSelectedChatId('c1')
      chatStore.getState().setChatAttention({ c1: { message: 'Confirm?' } })
    })
    expect(screen.getByTestId(testIdFor.chatRow('c1')).getAttribute('data-selected')).toBe('true')
    expect(screen.getByTestId(testIdFor.chatAttentionBadge('c1')).getAttribute('title')).toBe(
      'Confirm?',
    )
    act(() => {
      chatStore.getState().setChatsByProject({})
      projectStore.getState().setProjects([])
    })
    expect(screen.queryByTestId(testIdFor.projectSelect('p1'))).toBeNull()
  })

  it('shows the Kanban ref with its app and uses its identity for selection and closing', () => {
    const props = defaultProps()
    const chat: ChatInfo = {
      id: 'task',
      projectId: 'p1',
      name: '[PS7] Analysis',
      taskRef: 'NEKODE-42',
      agentName: 'Codex',
    }
    render(navigation({ ...props, chatsByProject: { p1: [chat] } }))
    const row = screen.getByTestId(testIdFor.chatRow(chat.id))
    expect(within(row).getByText('NEKODE-42')).toBeTruthy()
    expect(within(row).getByText('Codex')).toBeTruthy()
    expect(row.textContent).not.toContain('[PS7]')
    expect(row.textContent).not.toContain('Analysis')
    expect(row.getAttribute('aria-label')).toBe('NEKODE-42, Codex, idle')
    expect(row.getAttribute('title')).toContain('NEKODE-42')
    fireEvent.click(row)
    expect(props.onSelectChat).toHaveBeenCalledWith('p1', 'task')
    fireEvent.mouseEnter(row)
    fireEvent.click(screen.getByRole('button', { name: 'Close session NEKODE-42, Codex' }))
    expect(props.onRequestCloseChat).toHaveBeenCalledWith('task')
  })

  it('shows a non-Kanban profile name, plain Terminal, and legacy names without guessed agents', () => {
    const chats: ChatInfo[] = [
      { id: 'agent', projectId: 'p1', name: '[PS7] Code analysis', agentName: 'Claude' },
      { id: 'shell', projectId: 'p1', name: '[bash]' },
      { id: 'legacy', projectId: 'p1', name: '[WSL] Old profile' },
      { id: 'custom', projectId: 'p1', name: 'Existing name' },
    ]
    render(navigation({ ...defaultProps(), chatsByProject: { p1: chats } }))
    const agent = screen.getByTestId(testIdFor.chatRow('agent'))
    expect(within(agent).getByText('Code analysis')).toBeTruthy()
    expect(within(agent).getByText('Claude')).toBeTruthy()
    // The label and the app name without an agent are both Terminal.
    expect(
      within(screen.getByTestId(testIdFor.chatRow('shell'))).getAllByText('Terminal'),
    ).toHaveLength(2)
    const legacy = screen.getByTestId(testIdFor.chatRow('legacy'))
    expect(within(legacy).getByText('Old profile')).toBeTruthy()
    expect(legacy.textContent).not.toContain('WSL')
    expect(
      within(screen.getByTestId(testIdFor.chatRow('custom'))).getByText('Existing name'),
    ).toBeTruthy()
  })

  it.each([
    '\\\\wsl.localhost\\Ubuntu\\home\\user\\Project',
    '\\\\wsl$\\Ubuntu\\home\\user\\Project',
  ])('marks only WSL project locations and exposes the distribution: %s', (path) => {
    const props = defaultProps()
    props.projects[0].path = path
    props.projects[1].runtimeLabel = 'WSL: misleading legacy label'
    render(navigation({ ...props }))
    const wslProject = screen.getByTestId(testIdFor.projectSelect('p1'))
    const badge = within(wslProject).getByText('WSL')
    expect(badge.getAttribute('title')).toBe('WSL: Ubuntu')
    expect(within(screen.getByTestId(testIdFor.projectSelect('p2'))).queryByText('WSL')).toBeNull()
  })

  it.each([
    ['ssh://minipc/srv/app', 'SSH: minipc'],
    ['ssh://tomek@minipc/srv/app', 'SSH: tomek@minipc'],
    ['ssh://tomek@minipc:2222/srv/app', 'SSH: tomek@minipc:2222'],
    ['ssh://tomek@[2001:db8::1]:2200/srv/app', 'SSH: tomek@[2001:db8::1]:2200'],
  ])('marks an SSH project location with its destination and port: %s', (path, title) => {
    const props = defaultProps()
    props.projects[0].path = path
    props.projects[1].runtimeLabel = 'SSH: misleading legacy label'
    render(navigation({ ...props }))
    const project = screen.getByTestId(testIdFor.projectSelect('p1'))
    const badge = within(project).getByText('SSH')
    expect(badge.getAttribute('title')).toBe(title)
    expect(badge).toBe(screen.getByTestId(testIdFor.projectEnvironmentBadge('p1')))
    expect(within(project).queryByText('WSL')).toBeNull()
    expect(within(screen.getByTestId(testIdFor.projectSelect('p2'))).queryByText('SSH')).toBeNull()
  })

  it('renders every session status and names it with the app', () => {
    render(
      navigation({
        ...defaultProps(),
        selectedChatId: 'running',
        chatsByProject: {
          p1: [
            { id: 'running', projectId: 'p1', name: 'Working', status: 'running' },
            { id: 'waiting', projectId: 'p1', name: 'Question', status: 'waiting' },
            { id: 'idle', projectId: 'p1', name: 'Resting' },
          ],
        },
      }),
    )
    for (const [id, label, status] of [
      ['running', 'Working', 'running'],
      ['waiting', 'Question', 'waiting for input'],
      ['idle', 'Resting', 'idle'],
    ]) {
      expect(screen.getByTestId(testIdFor.chatStatusDot(id)).getAttribute('data-status')).toBe(id)
      expect(screen.getByTestId(testIdFor.chatRow(id)).getAttribute('aria-label')).toBe(
        `${label}, Terminal, ${status}`,
      )
      expect(screen.getByTestId(testIdFor.chatRow(id)).getAttribute('aria-current')).toBe(
        id === 'running' ? 'true' : 'false',
      )
    }
  })

  it('renders task progress badge only when normalized progress is supplied', () => {
    const props = {
      ...defaultProps(),
      chatsByProject: {
        p1: [
          {
            id: 't1',
            projectId: 'p1',
            name: 'Task session',
            taskRef: 'NEKODE-42',
          },
          {
            id: 't2',
            projectId: 'p1',
            name: 'Plain session',
          },
        ],
      },
      taskSnapshots: { p1: progressSnapshot('NEKODE-42') },
    }
    render(navigation({ ...props }))

    const badge1 = screen.getByTestId(testIdFor.chatTaskProgress('t1'))
    expect(badge1.textContent).toBe('5/8')
    expect(badge1.getAttribute('title')).toBe('Task NEKODE-42: step 5 of 8')
    expect(badge1.className).toBe('nk-session-progress')

    expect(screen.queryByTestId(testIdFor.chatTaskProgress('t2'))).toBeNull()
  })

  it.each(['Projects', 'Sessions'])(
    'restores output-driven status with attention priority in %s, without treating task progress as activity',
    (viewName) => {
      const props = {
        ...defaultProps(),
        chatsByProject: {
          p1: [
            { id: 't1', projectId: 'p1', name: 'Agent', taskRef: 'NEKODE-42', agentName: 'Codex' },
            { id: 't2', projectId: 'p1', name: 'Other' },
          ],
        },
        taskSnapshots: { p1: progressSnapshot('NEKODE-42') },
      }
      const view = render(navigation(props))
      fireEvent.click(
        viewName === 'Projects'
          ? screen.getByTestId(TEST_ID.projectsHeader)
          : screen.getByRole('button', { name: /^Sessions/ }),
      )
      const status = (id: string) =>
        screen.getByTestId(testIdFor.chatStatusDot(id)).getAttribute('data-status')
      expect(screen.getByTestId(testIdFor.chatTaskProgress('t1')).textContent).toBe('5/8')
      expect(status('t1')).toBe('idle')
      const active = { ...props, activity: new Set(['t1']) }
      view.rerender(navigation(active))
      expect(status('t1')).toBe('running')
      expect(status('t2')).toBe('idle')
      const waiting = { ...active, attention: { t1: { message: 'Confirm?' } } }
      view.rerender(navigation(waiting))
      expect(status('t1')).toBe('waiting')
      view.rerender(navigation({ ...waiting, attentionBadgeEnabled: false }))
      expect(status('t1')).toBe('running')
      view.rerender(navigation(active))
      expect(status('t1')).toBe('running')
      view.rerender(navigation(props))
      expect(status('t1')).toBe('idle')
      expect(screen.getByTestId(testIdFor.chatTaskProgress('t1')).textContent).toBe('5/8')
    },
  )

  it('shows the reported context count in both views only while the beta is enabled', async () => {
    const app = createAppApiStub()
    const readContextUsage = vi.fn().mockResolvedValue({ t1: 170_500 })
    app.chats.contextUsage = readContextUsage
    const settingsStore = createSettingsStore({ app, reportError: vi.fn() })
    const props = {
      ...defaultProps(),
      chatsByProject: { p1: [{ id: 't1', projectId: 'p1', name: 'Agent', agentName: 'Claude' }] },
      app,
    }
    await act(async () => {
      render(navigation(props, undefined, undefined, settingsStore))
    })
    expect(readContextUsage).toHaveBeenCalled()
    expect(screen.queryByTestId(testIdFor.chatContext('t1'))).toBeNull()

    act(() => settingsStore.setState({ contextUsageVisible: true }))
    const meter = screen.getByTestId(testIdFor.chatContext('t1'))
    expect(meter.textContent).toBe('170k')
    expect(meter.getAttribute('data-level')).toBe('warning')
    expect(screen.getByTestId(testIdFor.chatRow('t1')).getAttribute('aria-label')).toBe(
      'Agent, Claude, idle',
    )
    expect(meter.getAttribute('aria-label')).toBe('Agent, Claude, context 170,500 tokens in use')

    fireEvent.click(screen.getByRole('button', { name: /^Sessions/ }))
    expect(screen.getByTestId(testIdFor.chatContext('t1')).textContent).toBe('170k')
    act(() => settingsStore.setState({ contextUsageVisible: false }))
    expect(screen.queryByTestId(testIdFor.chatContext('t1'))).toBeNull()
  })

  it('keeps a separate accessible close button without removing the status indicator', () => {
    const props = {
      ...defaultProps(),
      chatsByProject: { p1: [{ id: 't1', projectId: 'p1', name: 'Chat 1' }] },
    }
    render(navigation(props))
    const row = screen.getByTestId(testIdFor.chatRow('t1'))
    const close = screen.getByRole('button', { name: 'Close session Chat 1' })
    expect(row.contains(close)).toBe(false)
    fireEvent.click(close)
    expect(props.onRequestCloseChat).toHaveBeenCalledWith('t1')
    expect(screen.getByTestId(testIdFor.chatStatusDot('t1'))).toBeTruthy()
  })
})

describe('LeftNavigation project avatar and initials', () => {
  it('renders project avatar with initials and stable color by default', () => {
    const props = defaultProps()
    render(navigation({ ...props }))

    const avatar1 = screen.getByTestId(testIdFor.projectAvatar('p1'))
    expect(avatar1).toBeTruthy()
    expect(avatar1.textContent).toBe('N')
    expect(avatar1.getAttribute('aria-hidden')).toBe('true')
    // A theme can replace the shade; the fallback keeps it everywhere else.
    expect(avatar1.style.color).toBe('var(--midnight-project-violet, #8B7CF6)')

    const avatar2 = screen.getByTestId(testIdFor.projectAvatar('p2'))
    expect(avatar2).toBeTruthy()
    expect(avatar2.textContent).toBe('AH')
    expect(avatar2.getAttribute('aria-hidden')).toBe('true')
    expect(avatar2.style.color).toBe('var(--midnight-project-blue, #5AA9FF)')
  })

  it('uses custom project color when provided in projectColors', () => {
    const props = defaultProps()
    props.projectColors = { p1: '#F472B7' }
    render(navigation({ ...props }))

    const avatar1 = screen.getByTestId(testIdFor.projectAvatar('p1'))
    expect(avatar1.style.color).toBe('rgb(244, 114, 183)')
    expect(avatar1.style.backgroundColor).toContain('color-mix(in srgb, #F472B7 18%, transparent)')
  })

  it('selects and opens the project home from its name while the row button toggles expansion', () => {
    const props = defaultProps()
    render(navigation(props))
    fireEvent.click(screen.getByTestId(testIdFor.projectToggle('p2')))
    expect(props.onToggleProject.mock.calls).toEqual([['p2']])
    expect(props.onSelectProject).not.toHaveBeenCalled()
    fireEvent.click(screen.getByTestId(testIdFor.projectSelect('p1')))
    expect(props.onSelectProject).toHaveBeenCalledWith('p1')
    // The name click never collapses or expands through the row button.
    expect(props.onToggleProject.mock.calls).toEqual([['p2']])
    fireEvent.contextMenu(screen.getByTestId(testIdFor.projectSelect('p2')))
    const menu = screen.getByTestId(TEST_ID.projectContextMenu)
    expect(within(menu).getAllByRole('menuitem')[0].textContent).toBe('Open in file explorer')
    expect(within(menu).getAllByRole('separator')).toHaveLength(1)
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Open project tasks' }))
    expect(props.onSelectProject).toHaveBeenCalledWith('p2')
  })

  it('copies the project path from the project context menu', () => {
    const props = defaultProps()
    render(navigation({ ...props }))
    fireEvent.contextMenu(screen.getByTestId(testIdFor.projectSelect('p2')))
    const menu = screen.getByTestId(TEST_ID.projectContextMenu)
    expect(within(menu).getAllByRole('menuitem')[1].textContent).toBe('Copy project path')
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Copy project path' }))
    expect(props.onCopyProjectPath).toHaveBeenCalledWith('p2')
    expect(screen.queryByTestId(TEST_ID.projectContextMenu)).toBeNull()
  })

  it('highlights only the active project and identifies each expanded session list', () => {
    const props = {
      ...defaultProps(),
      expandedProjectIds: new Set(['p1', 'p2']),
      selectedProjectId: 'p1',
      chatsByProject: {
        p1: [{ id: 't1', projectId: 'p1', name: 'Chat 1' }],
        p2: [{ id: 't2', projectId: 'p2', name: 'Chat 2' }],
      },
    }
    const view = render(navigation({ ...props }))

    expect(screen.getByTestId(testIdFor.projectToggle('p1')).getAttribute('aria-current')).toBe(
      'true',
    )
    expect(screen.getByTestId(testIdFor.projectToggle('p2')).hasAttribute('aria-current')).toBe(
      false,
    )
    expect(
      within(screen.getByRole('list', { name: 'NEKODE sessions' })).getByText('Chat 1'),
    ).toBeTruthy()
    expect(
      within(screen.getByRole('list', { name: 'AGENT-HARNESS sessions' })).getByText('Chat 2'),
    ).toBeTruthy()
    expect(screen.queryByText('Recent sessions')).toBeNull()

    view.rerender(navigation({ ...props, expandedProjectIds: new Set(['p2']) }))
    expect(screen.queryByRole('list', { name: 'NEKODE sessions' })).toBeNull()
    expect(screen.getByRole('list', { name: 'AGENT-HARNESS sessions' })).toBeTruthy()
    expect(screen.getByTestId(testIdFor.projectToggle('p1')).getAttribute('aria-current')).toBe(
      'true',
    )
  })

  it('shows the Midnight empty message and creates sessions from the single row action', () => {
    const props = defaultProps()
    const view = render(navigation(props))
    const sessions = screen.getByTestId(testIdFor.projectChats('p1'))
    expect(within(sessions).queryByRole('list')).toBeNull()
    expect(within(sessions).getByText('No open sessions')).toBeTruthy()
    expect(screen.queryByText('Recent sessions')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'New session in NEKODE' }))
    expect(props.onCreateChat).toHaveBeenCalledWith('p1')

    view.rerender(
      navigation({
        ...props,
        chatsByProject: { p1: [{ id: 't1', projectId: 'p1', name: 'First session' }] },
      }),
    )
    expect(screen.queryByText('Recent sessions')).toBeNull()
    expect(within(sessions).queryByText('No open sessions')).toBeNull()
    expect(within(sessions).getByRole('list')).toBeTruthy()
    expect(within(sessions).getByText('First session')).toBeTruthy()

    view.rerender(navigation(props))
    expect(within(sessions).getByText('No open sessions')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /^Sessions/ }))
    expect(screen.getByText('No open sessions')).toBeTruthy()
  })

  it('dims stale progress and exposes its error in the title and accessible label', () => {
    const props = {
      ...defaultProps(),
      chatsByProject: {
        p1: [
          {
            id: 'n74',
            projectId: 'p1',
            name: 'NEKODE-74',
          },
        ],
      },
      taskSnapshots: { p1: progressSnapshot('NEKODE-74', true) },
    }
    render(navigation({ ...props }))

    const badge = screen.getByTestId(testIdFor.chatTaskProgress('n74'))
    expect(badge).toBeTruthy()
    expect(badge.textContent).toBe('5/8')
    expect(badge.style.opacity).toBe('0.5')
    expect(badge.getAttribute('title')).toBe(
      'Out of date: Source unavailable. Task NEKODE-74: step 5 of 8',
    )
    expect(badge.getAttribute('aria-label')).toBe(
      'Out of date: Source unavailable. Step progress: step 5 of 8, Fixes',
    )
  })

  it('shows failed before every other state and clears it with the store', () => {
    const chatStore = createChatStore()
    chatStore.getState().setFailedChatIds(new Set(['c1']))
    render(
      navigation(
        {
          ...defaultProps(),
          chatsByProject: { p1: [{ id: 'c1', projectId: 'p1', name: 'Chat 1' }] },
          expandedProjectIds: new Set(['p1']),
          sessionStatuses: { c1: 'running' as const },
          attention: { c1: { message: 'Input required' } },
        },
        undefined,
        chatStore,
      ),
    )
    const status = () =>
      screen.getByTestId(testIdFor.chatStatusDot('c1')).getAttribute('data-status')
    expect(status()).toBe('failed')
    expect(screen.getByTestId(testIdFor.chatRow('c1')).getAttribute('aria-label')).toBe(
      'Chat 1, Terminal, did not start',
    )
    act(() => chatStore.getState().setFailedChatIds(new Set()))
    expect(status()).toBe('waiting')
  })

  it('counts running, waiting, failed and idle sessions with tile marks on every project row', () => {
    const chatStore = createChatStore()
    chatStore.getState().setFailedChatIds(new Set(['c3', 'c4']))
    const props = {
      ...defaultProps(),
      chatsByProject: {
        p1: ['c1', 'c2', 'c3', 'c4', 'c5'].map((id) => ({ id, projectId: 'p1', name: id })),
      },
      sessionStatuses: { c1: 'running' as const, c3: 'running' as const },
      attention: { c2: { message: null }, c4: { message: null } },
    }
    const counters = () =>
      Array.from(
        screen.getByTestId(testIdFor.projectToggle('p1')).querySelectorAll('.nk-project-count'),
        (counter) => [
          counter.querySelector('.nk-session-status')?.getAttribute('data-status'),
          counter.textContent,
        ],
      )
    const view = render(
      navigation({ ...props, expandedProjectIds: new Set() }, undefined, chatStore),
    )
    expect(counters()).toEqual([
      ['failed', '2'],
      ['waiting', '1'],
      ['running', '1'],
      ['idle', '1'],
    ])
    view.unmount()
    render(navigation(props, undefined, chatStore))
    expect(counters()).toEqual([
      ['failed', '2'],
      ['waiting', '1'],
      ['running', '1'],
      ['idle', '1'],
    ])
  })

  it('switches between Projects and Sessions view via segmented control (spec §3 & §5)', () => {
    const props = {
      ...defaultProps(),
      chatsByProject: {
        p1: [
          { id: 'c1', projectId: 'p1', name: 'Chat 1' },
          { id: 'c2', projectId: 'p1', name: 'Chat 2' },
        ],
        p2: [{ id: 'c3', projectId: 'p2', name: 'Chat 3' }],
      },
      sessionStatuses: { c2: 'running' as const },
      attention: { c1: { message: 'Input required' } }, // waiting
    }
    render(navigation({ ...props }))

    // Segmented control has role="group" and aria-label="Sidebar view"
    const group = screen.getByRole('group', { name: 'Sidebar view' })
    expect(group).toBeTruthy()

    const projectsBtn = within(group).getByRole('button', { name: 'Projects' })
    const sessionsBtn = within(group).getByRole('button', { name: /^Sessions/ })
    expect(projectsBtn.getAttribute('aria-pressed')).toBe('true')
    expect(sessionsBtn.getAttribute('aria-pressed')).toBe('false')

    // Shows total session count
    expect(sessionsBtn.textContent).toContain('3')

    // Add project button is visible in Projects view
    expect(screen.getByTestId(TEST_ID.addProjectButton)).toBeTruthy()

    // Switch to Sessions view
    fireEvent.click(sessionsBtn)
    expect(sessionsBtn.getAttribute('aria-pressed')).toBe('true')
    expect(projectsBtn.getAttribute('aria-pressed')).toBe('false')

    // Midnight keeps Add project in Sessions.
    expect(screen.getByTestId(TEST_ID.addProjectButton)).toBeTruthy()

    // Flat sessions keep their source order.
    const flatRows = screen.getAllByTestId(/^chat-row-/)
    expect(flatRows.length).toBe(3)
    expect(flatRows[0].textContent).toContain('Chat 1')
    expect(flatRows[1].textContent).toContain('Chat 2')
    expect(flatRows[2].textContent).toContain('Chat 3')

    const dot1 = screen.getByTestId(testIdFor.chatStatusDot('c1'))
    const dot2 = screen.getByTestId(testIdFor.chatStatusDot('c2'))
    const dot3 = screen.getByTestId(testIdFor.chatStatusDot('c3'))

    expect(dot1.getAttribute('data-status')).toBe('waiting')
    expect(dot2.getAttribute('data-status')).toBe('running')
    expect(dot3.getAttribute('data-status')).toBe('idle')

    // No fake SVG sparklines in flat session rows
    expect(flatRows[0].querySelector('svg')).toBeNull()
    expect(flatRows[1].querySelector('svg')).toBeNull()
    expect(flatRows[2].querySelector('svg')).toBeNull()

    // Clicking a flat session row selects it
    fireEvent.click(flatRows[0])
    expect(props.onSelectChat).toHaveBeenCalledWith('p1', 'c1')
  })

  it('lets Midnight add a project from Sessions without showing Collapse all there', () => {
    const onAddProject = vi.fn()
    render(navigation({ ...defaultProps(), onAddProject }))

    expect(screen.getByRole('button', { name: 'Collapse all projects' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /^Sessions/ }))
    expect(screen.queryByRole('button', { name: 'Collapse all projects' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Add project' }))
    expect(onAddProject).toHaveBeenCalledOnce()
  })

  it('keeps Add project in Projects in other themes', () => {
    const settings = createSettingsStore({ app: createAppApiStub(), reportError: vi.fn() })
    settings.setState({ theme: 'nekode-flat' })
    render(navigation(defaultProps(), undefined, undefined, settings))

    expect(screen.getByRole('button', { name: 'Add project' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /^Sessions/ }))
    expect(screen.queryByRole('button', { name: 'Add project' })).toBeNull()
  })

  it('keeps idle sessions in place when one is selected or has terminal activity', () => {
    const props = {
      ...defaultProps(),
      chatsByProject: {
        p1: [
          { id: 'c1', projectId: 'p1', name: 'Chat 1' },
          { id: 'c2', projectId: 'p1', name: 'Chat 2' },
          { id: 'c3', projectId: 'p1', name: 'Chat 3' },
        ],
      },
      sessionStatuses: { c1: 'running' as const },
    }
    const view = render(navigation({ ...props }))

    // Switch to Sessions view
    const group = screen.getByRole('group', { name: 'Sidebar view' })
    const sessionsBtn = within(group).getByRole('button', { name: /^Sessions/ })
    fireEvent.click(sessionsBtn)

    // c1 is running (first), c2 is idle (second), c3 is idle (third)
    let rows = screen.getAllByTestId(/^chat-row-/)
    expect(rows[0].textContent).toContain('Chat 1')
    expect(rows[1].textContent).toContain('Chat 2')
    expect(rows[2].textContent).toContain('Chat 3')

    // Selecting c3 and emitting activity on it (simulating terminal resize redraw on click)
    view.rerender(
      navigation({
        ...props,
        selectedChatId: 'c3',
        activity: new Set(['c3']),
      }),
    )

    // c3 remains idle and its position does not jump to the top
    rows = screen.getAllByTestId(/^chat-row-/)
    expect(rows[0].textContent).toContain('Chat 1')
    expect(rows[1].textContent).toContain('Chat 2')
    expect(rows[2].textContent).toContain('Chat 3')
  })

  it('keeps a waiting session in place when selecting it clears its attention badge', () => {
    const props = {
      ...defaultProps(),
      chatsByProject: {
        p1: [
          { id: 'c1', projectId: 'p1', name: 'Chat 1' },
          { id: 'c2', projectId: 'p1', name: 'Chat 2' },
        ],
      },
      sessionStatuses: { c2: 'running' as const },
      attention: { c1: { message: 'Input required' } },
    }
    const view = render(navigation({ ...props }))

    const group = screen.getByRole('group', { name: 'Sidebar view' })
    fireEvent.click(within(group).getByRole('button', { name: /^Sessions/ }))

    // The attention badge marks c1 waiting, and the source order keeps it first.
    let rows = screen.getAllByTestId(/^chat-row-/)
    expect(rows[0].textContent).toContain('Chat 1')
    expect(screen.getByTestId(testIdFor.chatStatusDot('c1')).getAttribute('data-status')).toBe(
      'waiting',
    )

    // Selecting c1 clears its attention (Behaviour 6), so its status falls to idle.
    view.rerender(navigation({ ...props, selectedChatId: 'c1', attention: {} }))

    expect(screen.getByTestId(testIdFor.chatStatusDot('c1')).getAttribute('data-status')).toBe(
      'idle',
    )
    rows = screen.getAllByTestId(/^chat-row-/)
    expect(rows[0].textContent).toContain('Chat 1')
    expect(rows[1].textContent).toContain('Chat 2')
  })

  it('new session agent menu renders in a portal with clamped positioning and block items', async () => {
    const props = {
      ...defaultProps(),
      loadAgentProfiles: vi.fn().mockResolvedValue({
        version: 1,
        profiles: [
          { id: 'p-1', name: 'Hermes Coder', executable: 'hermes', args: [] },
          { id: 'p-2', name: 'Hermes MiMo-v2.6-Pro', executable: 'hermes', args: [] },
        ],
      }),
    }
    render(navigation({ ...props }))

    const newChatBtn = screen.getAllByTestId(TEST_ID.newChatButton)[0]
    fireEvent.contextMenu(newChatBtn, { clientX: 9999, clientY: 9999 })

    const menu = await screen.findByTestId(TEST_ID.newChatAgentMenu)
    expect(menu.parentElement?.parentElement).toBe(document.body)
    expect(menu.parentElement?.classList.contains('no-drag')).toBe(true)

    const profileItem = await screen.findByTestId(testIdFor.newChatAgentProfile('p-1'))
    expect(profileItem.className).toContain('block')
    expect(profileItem.className).toContain('whitespace-nowrap')
    // Clamped coordinates should not be 9999
    expect(Number.parseInt(menu.style.left, 10)).toBeLessThan(9999)
    expect(Number.parseInt(menu.style.top, 10)).toBeLessThan(9999)
  })
})

describe('new session menu', () => {
  function openMenu(loadAgentProfiles: () => Promise<unknown>) {
    const props = { ...defaultProps(), onConfigureAgents: vi.fn(), loadAgentProfiles }
    render(navigation(props as never))
    const button = screen.getAllByTestId(TEST_ID.newChatButton)[0]
    button.focus()
    fireEvent.keyDown(button, { key: 'ContextMenu' })
    return { button, props }
  }

  it('gives every profile the mark of its program and an unknown program the robot', async () => {
    openMenu(
      vi.fn().mockResolvedValue({
        defaultId: null,
        profiles: [
          { id: 'a', name: 'Work', executable: 'C:\\Tools\\Claude.EXE', args: [] },
          { id: 'b', name: 'Other', executable: '/usr/bin/opencode', args: [] },
        ],
      }),
    )
    const known = await screen.findByTestId(testIdFor.newChatAgentProfile('a'))
    const unknown = screen.getByTestId(testIdFor.newChatAgentProfile('b'))
    expect(known.querySelector('[data-program]')?.getAttribute('data-program')).toBe('claude')
    expect(unknown.querySelector('[data-program]')?.getAttribute('data-program')).toBe('robot')
    expect(screen.getByRole('menuitem', { name: 'Work' })).toBe(known)
    expect(document.activeElement).toBe(known)
  })

  it('without profiles shows an inactive row and focuses Choose AI profiles', async () => {
    const { button, props } = openMenu(vi.fn().mockResolvedValue({ defaultId: null, profiles: [] }))
    const choose = await screen.findByRole('menuitem', { name: 'Choose AI profiles…' })
    const empty = screen.getByRole('menuitem', { name: 'No AI profiles selected' })
    expect((empty as HTMLButtonElement).disabled).toBe(true)
    expect(empty.compareDocumentPosition(choose) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(document.activeElement).toBe(choose)
    fireEvent.click(empty)
    expect(screen.getByTestId(TEST_ID.newChatAgentMenu)).toBeTruthy()
    expect(props.onConfigureAgents).not.toHaveBeenCalled()

    // Not back on New Chat, where a held Enter would open sessions.
    fireEvent.click(choose)
    expect(props.onConfigureAgents).toHaveBeenCalledOnce()
    expect(document.activeElement).not.toBe(button)
  })

  it('stays open when the Menu key that opened it goes up, and closes on the next press', async () => {
    openMenu(vi.fn().mockResolvedValue({ defaultId: null, profiles: [] }))
    const choose = await screen.findByRole('menuitem', { name: 'Choose AI profiles…' })
    // Windows: contextmenu comes with the key release, on the focused element.
    fireEvent.keyDown(choose, { key: 'ContextMenu', repeat: true })
    fireEvent.keyUp(choose, { key: 'ContextMenu' })
    fireEvent.contextMenu(choose)
    expect(screen.getByTestId(TEST_ID.newChatAgentMenu)).toBeTruthy()

    fireEvent.keyDown(choose, { key: 'ContextMenu' })
    fireEvent.contextMenu(choose)
    expect(screen.queryByTestId(TEST_ID.newChatAgentMenu)).toBeNull()
  })

  it('closes on a right click on a row', async () => {
    openMenu(vi.fn().mockResolvedValue({ defaultId: null, profiles: [] }))
    const choose = await screen.findByRole('menuitem', { name: 'Choose AI profiles…' })
    fireEvent.pointerDown(choose, { button: 2 })
    fireEvent.contextMenu(choose)
    expect(screen.queryByTestId(TEST_ID.newChatAgentMenu)).toBeNull()
  })

  it.each([
    ['ready', () => Promise.resolve({ defaultId: null, profiles: [] })],
    ['loading', () => new Promise(() => undefined)],
    ['failed', () => Promise.reject(new Error('read failed'))],
  ])('Escape in the %s menu returns focus to where it was', async (state, load) => {
    const { button } = openMenu(load)
    if (state === 'ready') await screen.findByRole('menuitem', { name: 'Choose AI profiles…' })
    if (state === 'failed') await screen.findByTestId(TEST_ID.newChatAgentMenuError)
    expect(document.activeElement).not.toBe(button)
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByTestId(TEST_ID.newChatAgentMenu)).toBeNull())
    expect(document.activeElement).toBe(button)
  })
})

describe('LeftNavigation approved design', () => {
  it('collapses all expanded projects and removes the control when none remain', () => {
    const store = createProjectStore()
    render(navigation({ ...defaultProps(), expandedProjectIds: new Set(['p1', 'p2']) }, store))
    fireEvent.click(screen.getByRole('button', { name: 'Collapse all projects' }))
    expect(store.getState().expandedProjectIds.size).toBe(0)
    expect(screen.queryByRole('button', { name: 'Collapse all projects' })).toBeNull()
  })

  it('uses the same tile in both views and keeps the source order across projects', () => {
    const props = {
      ...defaultProps(),
      chatsByProject: {
        p1: [
          { id: 'idle', projectId: 'p1', name: 'Idle' },
          { id: 'run', projectId: 'p1', name: 'Working', status: 'running' as const },
        ],
        p2: [{ id: 'wait', projectId: 'p2', name: 'Question', status: 'waiting' as const }],
      },
    }
    render(navigation(props))
    const projectTile = screen.getByTestId(testIdFor.chatRow('idle'))
    expect(projectTile.className).toBe('nk-session-tile')
    fireEvent.click(screen.getByRole('button', { name: /^Sessions/ }))
    const rows = screen.getAllByTestId(/^chat-row-/)
    expect(rows.map((row) => row.getAttribute('data-testid'))).toEqual([
      'chat-row-idle',
      'chat-row-run',
      'chat-row-wait',
    ])
    expect(rows.every((row) => row.className === projectTile.className)).toBe(true)
    expect(within(rows[0]).getByText('NEKODE')).toBeTruthy()
    fireEvent.click(rows[0])
    expect(props.onSelectChat).toHaveBeenCalledWith('p1', 'idle')
  })
})

describe('LeftNavigation Projects empty-area menu', () => {
  it.each([
    ['nekode-midnight', false],
    ['nekode-float', true],
    ['nekode-flat', true],
  ] as const)('handles Projects blank-area right-click in %s', (theme, opensMenu) => {
    const settings = createSettingsStore({ app: createAppApiStub(), reportError: vi.fn() })
    settings.setState({ theme })
    render(navigation(defaultProps(), undefined, undefined, settings))

    fireEvent.contextMenu(screen.getByTestId(TEST_ID.projectListArea), { clientX: 10, clientY: 10 })

    expect(screen.queryByRole('menuitem', { name: 'Add Project' }) !== null).toBe(opensMenu)
  })

  it.each([{ key: 'ContextMenu' }, { key: 'F10', shiftKey: true }])(
    'keeps Projects blank-area Add Project available in Midnight with $key',
    (gesture) => {
      const props = defaultProps()
      render(navigation(props))
      const list = screen.getByTestId(TEST_ID.projectListArea)
      list.focus()
      fireEvent.keyDown(list, gesture)
      fireEvent.click(screen.getByRole('menuitem', { name: 'Add Project' }))

      expect(props.onAddProject).toHaveBeenCalledOnce()
    },
  )
})

describe('LeftNavigation session tile context menu', () => {
  function sessionsNavigation() {
    const props = {
      ...defaultProps(),
      chatsByProject: {
        p1: [{ id: 'c1', projectId: 'p1', name: 'Chat 1' }],
      },
      loadAgentProfiles: vi.fn().mockResolvedValue({
        version: 1,
        profiles: [{ id: 'p-1', name: 'Hermes Coder', executable: 'hermes', args: [] }],
      }),
    }
    render(navigation(props))
    fireEvent.click(screen.getByRole('button', { name: /^Sessions/ }))
    return props
  }

  it('offers no empty-area menu in the Sessions view', () => {
    sessionsNavigation()
    fireEvent.contextMenu(screen.getByTestId(TEST_ID.projectListArea), {
      clientX: 10,
      clientY: 10,
    })
    expect(screen.queryByRole('menu', { name: 'Projects' })).toBeNull()
    expect(screen.queryByRole('menuitem', { name: 'Add Project' })).toBeNull()
  })

  it.each(['Projects', 'Sessions'])(
    'offers only Rename session and Close session in %s and closes from the menu',
    async (viewName) => {
      const props = {
        ...defaultProps(),
        chatsByProject: { p1: [{ id: 'c1', projectId: 'p1', name: 'Chat 1' }] },
        onRenameChat: vi.fn().mockResolvedValue(undefined),
      }
      render(navigation(props))
      if (viewName === 'Sessions')
        fireEvent.click(screen.getByRole('button', { name: /^Sessions/ }))
      fireEvent.contextMenu(screen.getByTestId(testIdFor.chatRow('c1')))
      const menu = await screen.findByTestId(TEST_ID.sessionContextMenu)
      expect(
        within(menu)
          .getAllByRole('menuitem')
          .map((item) => item.textContent),
      ).toEqual(['Rename session', 'Close session'])
      expect(document.activeElement?.textContent).toBe('Rename session')
      expect(props.loadAgentProfiles).not.toHaveBeenCalled()
      fireEvent.click(within(menu).getByRole('menuitem', { name: 'Close session' }))
      expect(props.onRequestCloseChat).toHaveBeenCalledWith('c1')
      expect(screen.queryByTestId(TEST_ID.sessionContextMenu)).toBeNull()
    },
  )

  it('opens with the keyboard menu gesture and closes on Escape', async () => {
    sessionsNavigation()
    const row = screen.getByTestId(testIdFor.chatRow('c1'))
    fireEvent.keyDown(row, { key: 'ContextMenu' })
    const menu = await screen.findByTestId(TEST_ID.sessionContextMenu)
    fireEvent.keyDown(menu, { key: 'Escape' })
    expect(screen.queryByTestId(TEST_ID.sessionContextMenu)).toBeNull()
  })
})

describe('LeftNavigation session groups', () => {
  it('groups the tiles by project in source order, joins only two or more, and follows the setting', () => {
    const settingsStore = createSettingsStore({ app: createAppApiStub(), reportError: vi.fn() })
    const props = {
      ...defaultProps(),
      projects: [
        ...defaultProps().projects,
        { id: 'p3', name: 'empty', path: 'F:/projects/empty', runtimeLabel: null },
      ],
      projectColors: { p1: '#123456' },
      chatsByProject: {
        p1: [
          { id: 'a1', projectId: 'p1', name: 'a1' },
          { id: 'a2', projectId: 'p1', name: 'a2', status: 'waiting' as const },
        ],
        p2: [{ id: 'b1', projectId: 'p2', name: 'b1' }],
      },
    }
    const { container } = render(navigation(props, undefined, undefined, settingsStore))
    expect(container.querySelector('[data-groups]')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /^Sessions/ }))

    const list = container.querySelector<HTMLElement>('.nk-session-groups')
    const layout = () =>
      Array.from(container.querySelectorAll<HTMLElement>('.nk-session-group'), (group) => [
        group.dataset.joined,
        ...Array.from(
          group.querySelectorAll<HTMLElement>('.nk-session-item [data-chat-id]'),
          (tile) => tile.dataset.chatId,
        ),
      ])
    const expected = [
      ['true', 'a1', 'a2'],
      ['false', 'b1'],
    ]
    expect(list?.dataset.groups).toBe('line')
    expect(layout()).toEqual(expected)
    expect(
      container
        .querySelector<HTMLElement>('.nk-session-group')
        ?.style.getPropertyValue('--project-color'),
    ).toBe('#123456')

    act(() => settingsStore.getState().setSessionGroups('box'))
    expect(list?.dataset.groups).toBe('box')
    expect(layout()).toEqual(expected)
    localStorage.removeItem(SESSION_GROUPS_STORAGE_KEY)
  })
})

describe('LeftNavigation session keyboard', () => {
  const chats = {
    p1: ['a1', 'a2', 'a3'].map((id) => ({ id, projectId: 'p1', name: id })),
    p2: [{ id: 'b1', projectId: 'p2', name: 'b1' }],
  }
  function keyboardNavigation(view: 'Projects' | 'Sessions', chatsByProject = chats) {
    const props = {
      ...defaultProps(),
      chatsByProject,
      expandedProjectIds: new Set(['p1', 'p2']),
      selectedChatId: 'a2',
    }
    const chatStore = createChatStore()
    const result = render(navigation(props, createProjectStore(), chatStore))
    if (view === 'Sessions') fireEvent.click(screen.getByRole('button', { name: /^Sessions/ }))
    const close = (id: string) =>
      act(() =>
        chatStore.setState((state) => ({
          chatsByProject: Object.fromEntries(
            Object.entries(state.chatsByProject).map(([projectId, list]) => [
              projectId,
              list.filter((chat) => chat.id !== id),
            ]),
          ),
        })),
      )
    return { props, close, ...result }
  }
  const tileOf = (id: string) => screen.getByTestId(testIdFor.chatRow(id))
  const tabStops = () =>
    screen
      .getAllByTestId(/^chat-(row|close)-/)
      .filter((element) => element.tabIndex === 0)
      .map((element) => element.dataset.testid)

  it.each(['Projects', 'Sessions'] as const)('requests the close with Delete in %s', (view) => {
    const { props } = keyboardNavigation(view)
    fireEvent.keyDown(tileOf('a1'), { key: 'Delete', ctrlKey: true })
    expect(props.onRequestCloseChat).not.toHaveBeenCalled()
    fireEvent.keyDown(tileOf('a1'), { key: 'Delete' })
    expect(props.onRequestCloseChat).toHaveBeenCalledWith('a1')
  })

  it('moves focus to the next tile and after the last one to the previous across Sessions', () => {
    const { close } = keyboardNavigation('Sessions')
    act(() => tileOf('a3').focus())
    close('a3')
    expect(document.activeElement).toBe(tileOf('b1'))
    close('b1')
    expect(document.activeElement).toBe(tileOf('a2'))
  })

  it('stays inside the project in Projects and ends on its row', () => {
    const { close } = keyboardNavigation('Projects')
    act(() => tileOf('a3').focus())
    close('a3')
    expect(document.activeElement).toBe(tileOf('a2'))
    close('a2')
    close('a1')
    expect(document.activeElement).toBe(screen.getByTestId(testIdFor.projectToggle('p1')))
  })

  it('leaves focus elsewhere when a session without focus closes', () => {
    const { close } = keyboardNavigation('Sessions')
    act(() => tileOf('a1').focus())
    close('a2')
    expect(document.activeElement).toBe(tileOf('a1'))
    act(() => tileOf('a1').blur())
    close('a1')
    expect(document.activeElement).toBe(document.body)
  })

  it('makes Sessions one Tab stop moved by the arrows, Home and End', () => {
    const { close } = keyboardNavigation('Sessions')
    expect(tabStops()).toEqual(['chat-row-a2'])
    act(() => tileOf('a2').focus())
    for (const [key, id] of [
      ['ArrowDown', 'a3'],
      ['ArrowDown', 'b1'],
      ['ArrowDown', 'b1'],
      ['Home', 'a1'],
      ['ArrowUp', 'a1'],
      ['End', 'b1'],
      ['ArrowUp', 'a3'],
    ]) {
      fireEvent.keyDown(document.activeElement as Element, { key })
      expect(document.activeElement).toBe(tileOf(id))
      expect(tabStops()).toEqual([`chat-row-${id}`])
    }
    // A stop that disappears without focus returns to the open session.
    act(() => tileOf('a3').blur())
    close('a3')
    expect(tabStops()).toEqual(['chat-row-a2'])
    close('a2')
    expect(tabStops()).toEqual(['chat-row-a1'])
  })
})

// Spec left-panel, Project row, rules 36-38.
describe('LeftNavigation Projects keyboard', () => {
  const chat = (id: string, projectId: string): ChatInfo => ({ id, projectId, name: id })

  /** p1 (a1, a2) and p2 (b1), both working with the real expand and collapse state. */
  function projectsKeyboard({
    favorites = [],
    expanded = ['p1'],
    ...overrides
  }: { favorites?: string[]; expanded?: string[] } & Partial<NavigationFixture> = {}) {
    const projectStore = createProjectStore()
    const chatStore = createChatStore()
    projectStore.setState({ favoriteProjectIds: new Set(favorites) })
    const flip = <T,>(set: ReadonlySet<T>, member: T): ReadonlySet<T> => {
      const next = new Set(set)
      if (!next.delete(member)) next.add(member)
      return next
    }
    const props: NavigationFixture = {
      ...defaultProps(),
      chatsByProject: { p1: [chat('a1', 'p1'), chat('a2', 'p1')], p2: [chat('b1', 'p2')] },
      expandedProjectIds: new Set(expanded),
      selectedChatId: 'a2',
      onRenameChat: vi.fn(),
      onToggleProject: (id) =>
        projectStore.setState((state) => ({
          expandedProjectIds: flip(state.expandedProjectIds, id),
        })),
      onToggleProjectSection: (section) =>
        projectStore.setState((state) => ({
          collapsedProjectSections: flip(state.collapsedProjectSections, section),
        })),
      ...overrides,
    }
    const view = render(navigation(props, projectStore, chatStore))
    const update = (changed: Partial<NavigationFixture>) =>
      view.rerender(navigation({ ...props, ...changed }, projectStore, chatStore))
    return { projectStore, chatStore, update }
  }
  const at = (testId: string) => screen.getByTestId(testId)
  const list = () => at(TEST_ID.projectList)
  const NAMES: Record<string, string> = {
    'chat-row-a1': 'a1',
    'chat-row-a2': 'a2',
    'chat-row-b1': 'b1',
    'project-toggle-p1': 'p1',
    'project-toggle-p2': 'p2',
    'project-files-p1': 'files p1',
    'project-files-p2': 'files p2',
    'project-section-favorites': 'favorites',
    'project-section-other': 'other',
  }
  const nameOf = (element: Element | null): string => {
    const id = element?.getAttribute('data-testid') ?? ''
    if (id !== TEST_ID.newChatButton) return NAMES[id] ?? id
    return `new ${nameOf(element?.parentElement?.firstElementChild ?? null)}`
  }
  const focused = () => nameOf(document.activeElement)
  const stops = () =>
    Array.from(list().querySelectorAll<HTMLElement>('button'))
      .filter((button) => button.tabIndex === 0)
      .map(nameOf)
  const press = (key: string, init = {}) =>
    fireEvent.keyDown(document.activeElement as Element, { key, ...init })
  /** Presses keys one by one; every step gives the focused control, which is the only stop. */
  const walk = (steps: Array<[key: string, control: string]>) => {
    for (const [key, control] of steps) {
      press(key)
      expect([key, focused()]).toEqual([key, control])
      expect(stops()).toEqual([control])
    }
  }

  it('is one Tab stop: the open session, then the last used control', () => {
    projectsKeyboard({ expanded: ['p1', 'p2'] })
    expect(stops()).toEqual(['a2'])
    act(() => at(testIdFor.projectFiles('p2')).focus())
    expect(stops()).toEqual(['files p2'])
    // The X counts as its session, the row action becomes its own stop.
    act(() => at(testIdFor.chatClose('a1')).focus())
    expect(stops()).toEqual(['a1'])
    const newSession = screen.getByRole('button', {
      name: 'New session in AGENT-HARNESS',
    })
    act(() => newSession.focus())
    expect(stops()).toEqual(['new p2'])
  })

  it('gives the stop to the row that hides the open session, else to the first row', () => {
    const { projectStore, chatStore } = projectsKeyboard({ expanded: [] })
    expect(stops()).toEqual(['p1'])
    act(() =>
      projectStore.setState({
        favoriteProjectIds: new Set(['p2']),
        collapsedProjectSections: new Set(['other'] as const),
      }),
    )
    expect(stops()).toEqual(['other'])
    act(() => {
      chatStore.setState({ selectedChatId: null })
      projectStore.setState({ selectedProjectId: null })
    })
    expect(stops()).toEqual(['favorites'])
  })

  it('returns the stop to the open session when the last used control is gone', () => {
    const { chatStore } = projectsKeyboard({ expanded: ['p1', 'p2'] })
    act(() => at(testIdFor.chatRow('b1')).focus())
    act(() => at(testIdFor.chatRow('b1')).blur())
    act(() => chatStore.setState((state) => ({ chatsByProject: { p1: state.chatsByProject.p1 } })))
    expect(stops()).toEqual(['a2'])
  })

  it('moves between the visible rows with the vertical arrows, Home and End', () => {
    projectsKeyboard({ favorites: ['p2'] })
    act(() => at(testIdFor.chatRow('a2')).focus())
    walk([
      ['ArrowDown', 'a2'],
      ['ArrowUp', 'a1'],
      ['ArrowUp', 'p1'],
      ['ArrowUp', 'other'],
      ['ArrowUp', 'p2'],
      ['ArrowUp', 'favorites'],
      ['ArrowUp', 'favorites'],
      ['End', 'a2'],
      ['Home', 'favorites'],
    ])
    // From a button of a row the arrows count from that row.
    act(() => at(testIdFor.projectFiles('p1')).focus())
    walk([['ArrowDown', 'a1']])
  })

  it('expands to the right as far as File tree and goes back, collapses and climbs to the left', () => {
    const { projectStore } = projectsKeyboard({ favorites: ['p2'], expanded: [] })
    act(() => projectStore.setState({ collapsedProjectSections: new Set(['other'] as const) }))
    act(() => at(testIdFor.projectSection('other')).focus())
    walk([
      ['ArrowRight', 'other'],
      ['ArrowRight', 'p1'],
      ['ArrowRight', 'p1'],
    ])
    expect(at(testIdFor.projectToggle('p1')).getAttribute('aria-expanded')).toBe('true')
    walk([
      ['ArrowRight', 'new p1'],
      ['ArrowRight', 'files p1'],
      ['ArrowRight', 'files p1'],
      ['ArrowLeft', 'new p1'],
      ['ArrowLeft', 'p1'],
      ['ArrowDown', 'a1'],
      ['ArrowRight', 'a1'],
      ['ArrowLeft', 'p1'],
      ['ArrowLeft', 'p1'],
    ])
    expect(at(testIdFor.projectToggle('p1')).getAttribute('aria-expanded')).toBe('false')
    walk([
      ['ArrowLeft', 'other'],
      ['ArrowLeft', 'other'],
    ])
    expect(at(testIdFor.projectSection('other')).getAttribute('aria-expanded')).toBe('false')
    walk([['ArrowLeft', 'other']])
  })

  it('skips a disabled File tree', () => {
    projectsKeyboard({ fileTreeEnabled: false })
    act(() => at(testIdFor.projectToggle('p1')).focus())
    walk([
      ['ArrowRight', 'new p1'],
      ['ArrowRight', 'new p1'],
    ])
  })

  it('gives the stop of a File tree that becomes disabled to its project', () => {
    const { update } = projectsKeyboard()
    act(() => at(testIdFor.projectFiles('p1')).focus())
    expect(stops()).toEqual(['files p1'])
    update({ fileTreeEnabled: false })
    expect(stops()).toEqual(['p1'])
  })

  it('returns to the project from New session before collapsing its session list', () => {
    projectsKeyboard()
    const newSession = screen.getByRole('button', {
      name: 'New session in NEKODE',
    })
    act(() => newSession.focus())
    walk([
      ['ArrowLeft', 'p1'],
      ['ArrowLeft', 'p1'],
    ])
    expect(screen.queryByTestId(testIdFor.projectChats('p1'))).toBeNull()
  })

  it('leaves keys with a modifier and keys in the rename field alone', () => {
    projectsKeyboard()
    act(() => at(testIdFor.chatRow('a2')).focus())
    for (const modifier of ['ctrlKey', 'altKey', 'metaKey', 'shiftKey']) {
      expect(press('ArrowUp', { [modifier]: true })).toBe(true)
    }
    expect(focused()).toBe('a2')
    fireEvent.contextMenu(at(testIdFor.chatRow('a2')))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Rename session' }))
    const field = at(testIdFor.chatRenameInput('a2'))
    expect(document.activeElement).toBe(field)
    expect(press('ArrowLeft')).toBe(true)
    expect(press('Home')).toBe(true)
    expect(document.activeElement).toBe(field)
  })

  it('takes the stop along to the next session after closing with Delete', () => {
    const { chatStore } = projectsKeyboard()
    act(() => at(testIdFor.chatRow('a1')).focus())
    act(() => chatStore.setState({ chatsByProject: { p1: [chat('a2', 'p1')] } }))
    expect(focused()).toBe('a2')
    expect(stops()).toEqual(['a2'])
  })

  it('describes the keys to screen readers', () => {
    projectsKeyboard()
    const description = document.getElementById(list().getAttribute('aria-describedby') ?? '')
    expect(description?.textContent).toContain(
      'Right expands a project, then reaches its New session and File tree buttons.',
    )
  })
})

// Spec left-panel, Project row, rules 27-35.
describe('LeftNavigation project row', () => {
  const REPOSITORY = {
    folder: 'F:/projects/NeKode',
    worktrees: [
      { path: 'F:/projects/NeKode', branch: 'main' },
      { path: 'F:/projects/search', branch: 'feat/search' },
      { path: 'F:/projects/api', branch: 'docs/api' },
      { path: 'F:/projects/detached', branch: null },
    ],
  }
  const chats = (...names: string[]): ChatInfo[] =>
    names.map((name) => ({ id: name, projectId: 'p1', name }))

  /** Renders p1 with sessions in the given folders. */
  async function row({
    sessions = [],
    folders = {},
    repository = REPOSITORY,
    settings = {},
    ...overrides
  }: {
    sessions?: ChatInfo[]
    folders?: Record<string, string>
    repository?: GitBranches | Error
    settings?: { mainBranches?: string; projectMainBranches?: Record<string, string> }
  } & Partial<NavigationFixture> = {}) {
    const app = createAppApiStub()
    vi.mocked(app.git.branches).mockImplementation(async (id) => {
      if (repository instanceof Error) throw repository
      return id === 'p1' ? repository : { folder: null, worktrees: [] }
    })
    const settingsStore = createSettingsStore({ app, reportError: vi.fn() })
    settingsStore.setState(settings)
    const chatStore = createChatStore()
    chatStore.setState({ chatReportedCwds: folders })
    render(
      navigation(
        { ...defaultProps(), app, chatsByProject: { p1: sessions }, ...overrides },
        undefined,
        chatStore,
        settingsStore,
      ),
    )
    await act(async () => undefined)
    expect(app.git.branches).toHaveBeenCalledWith('p1')
    return { app, chatStore, settingsStore }
  }
  const toggle = () => screen.getByTestId(testIdFor.projectToggle('p1'))
  const line = () => screen.queryByTestId(testIdFor.projectBranch('p1'))
  /** Hover text, which also ends the accessible name. */
  const details = () => {
    const title = toggle().title
    expect(toggle().getAttribute('aria-label')).toBe(
      title === '' ? 'Collapse NEKODE' : `Collapse NEKODE, ${title}`,
    )
    return title
  }

  it('reads a collapsed WSL project only while a session of it runs', async () => {
    const path = '\\\\wsl.localhost\\Ubuntu\\home\\user\\Project'
    const wsl = { id: 'p1', name: 'NEKODE', path, runtimeLabel: null }
    const app = createAppApiStub()
    vi.mocked(app.git.branches).mockResolvedValue({
      folder: '/home/user/Project',
      worktrees: [{ path: '/home/user/Project', branch: 'feat/search' }],
    })
    const projectStore = createProjectStore()
    const chatStore = createChatStore()
    render(
      navigation(
        {
          ...defaultProps(),
          app,
          projects: [wsl, { ...wsl, id: 'p2', path: 'F:/projects/local' }],
          chatsByProject: { p1: chats('s1') },
          expandedProjectIds: new Set(),
        },
        projectStore,
        chatStore,
      ),
    )
    const read = () =>
      vi
        .mocked(app.git.branches)
        .mock.calls.splice(0)
        .map(([id]) => id)
    const change = (update: () => void) => act(async () => update())
    const focusWindow = () => change(() => window.dispatchEvent(new Event('focus')))
    await focusWindow()
    expect(new Set(read())).toEqual(new Set(['p2']))
    expect(line()).toBeNull()

    await change(() => chatStore.setState({ liveChatIds: new Set(['s1']) }))
    expect(read()).toEqual(['p1'])
    expect(line()?.textContent).toBe('feat/search')
    await change(() => chatStore.setState({ liveChatIds: new Set() }))
    expect(line()).toBeNull()

    await change(() => projectStore.setState({ expandedProjectIds: new Set(['p1']) }))
    expect(read()).toEqual(['p1'])
    expect(line()?.textContent).toBe('feat/search')
    await change(() => projectStore.setState({ expandedProjectIds: new Set() }))
    await focusWindow()
    expect(read()).toEqual(['p2'])
    expect(line()).toBeNull()
  })

  it('names the open sessions and their states with each reason to wait once', async () => {
    const { chatStore } = await row({
      sessions: [
        ...chats('s1', 's2', 's3', 's4', 's5'),
        { id: 's6', projectId: 'p1', name: 's6', hidden: true },
      ],
      sessionStatuses: { s1: 'running', s5: 'waiting' },
      attention: {
        s2: { message: ' Needs approval ' },
        s3: { message: 'Plan ready' },
        s4: { message: 'Needs approval' },
        s6: { message: null },
      },
    })
    expect(details()).toBe(
      '6 open sessions, 5 waiting for input (Needs approval, Plan ready), 1 running',
    )
    // A counter with its own hover text would cover the text of the row.
    expect(toggle().querySelector('.nk-project-count[title]')).toBeNull()
    act(() => chatStore.setState({ failedChatIds: new Set(['s3']) }))
    expect(details()).toBe(
      '6 open sessions, 1 did not start, 4 waiting for input (Needs approval), 1 running',
    )
  })

  it('has no parentheses without a visible signal and no text without sessions', async () => {
    const { chatStore } = await row({
      sessions: chats('s1'),
      sessionStatuses: { s1: 'waiting' },
      attention: { s1: { message: 'Needs approval' } },
      attentionBadgeEnabled: false,
    })
    expect(details()).toBe('1 open session, 1 waiting for input')
    act(() => chatStore.setState({ chatsByProject: {} }))
    expect(details()).toBe('')
    expect(toggle().hasAttribute('title')).toBe(false)
  })

  it('has no branch line while every session works on a main branch', async () => {
    await row({ sessions: chats('s1') })
    expect(line()).toBeNull()
    expect(details()).toBe('1 open session, 1 idle')
    expect(toggle().querySelector('[data-status="idle"]')?.textContent).toBe('1')
  })

  it('shows the branch of a session outside the main ones', async () => {
    const { app } = await row({
      sessions: chats('s1', 's2'),
      folders: { s2: '/F:/projects/search/src' },
    })
    expect(line()?.textContent).toBe('feat/search')
    expect(details()).toBe('2 open sessions, 2 idle, branch feat/search')
    expect(app.git.getStatus).not.toHaveBeenCalled()
  })

  it('counts the project folder only without sessions', async () => {
    const repository = {
      ...REPOSITORY,
      worktrees: [{ path: 'F:/projects/NeKode', branch: 'feat/a' }, ...REPOSITORY.worktrees],
    }
    const { chatStore } = await row({ repository })
    expect(line()?.textContent).toBe('feat/a')
    expect(details()).toBe('branch feat/a')
    act(() =>
      chatStore.setState({
        chatsByProject: { p1: chats('s1', 's2') },
        chatReportedCwds: { s1: '/F:/projects/detached', s2: '/F:/elsewhere' },
      }),
    )
    expect(line()).toBeNull()
  })

  it('shows one of several branches, the one of the open session first', async () => {
    const { chatStore } = await row({
      sessions: chats('Search plan', 'API description', 'Search tests'),
      folders: {
        'Search plan': 'F:/projects/search',
        'API description': 'F:/projects/api',
        'Search tests': 'F:/projects/search',
      },
    })
    expect(line()?.textContent).toBe('feat/search+1')
    expect(details()).toBe(
      '3 open sessions, 3 idle, branches feat/search (Search plan, Search tests), docs/api (API description)',
    )
    act(() => chatStore.setState({ selectedChatId: 'API description' }))
    expect(line()?.textContent).toBe('docs/api+1')
  })

  it('follows both lists of main branches at once, with case', async () => {
    const { settingsStore } = await row({
      sessions: chats('s1'),
      settings: { mainBranches: 'Main' },
    })
    expect(line()?.textContent).toBe('main')
    act(() => settingsStore.setState({ projectMainBranches: { p1: 'main' } }))
    expect(line()).toBeNull()
    act(() => settingsStore.setState({ projectMainBranches: { p1: '' } }))
    expect(line()?.textContent).toBe('main')
    act(() => settingsStore.setState({ mainBranches: 'main, master, develop' }))
    expect(line()).toBeNull()
  })

  it('works without a branch line when Git fails', async () => {
    await row({
      sessions: chats('s1'),
      folders: { s1: 'F:/projects/search' },
      repository: new Error('failed'),
    })
    expect(line()).toBeNull()
    expect(details()).toBe('1 open session, 1 idle')
    expect(screen.queryByText('Git unavailable')).toBeNull()
  })

  it('reads no branches for a collapsed section or in the Sessions view', async () => {
    const app = createAppApiStub()
    const projectStore = createProjectStore()
    projectStore.setState({
      favoriteProjectIds: new Set(['p2']),
      collapsedProjectSections: new Set(['other'] as const),
    })
    render(navigation({ ...defaultProps(), app }, projectStore))
    await act(async () => undefined)
    expect(vi.mocked(app.git.branches).mock.calls).toEqual([['p2']])
    fireEvent.click(screen.getByRole('button', { name: /^Sessions/ }))
    await act(async () => window.dispatchEvent(new Event('focus')))
    expect(app.git.branches).toHaveBeenCalledTimes(1)
  })

  it('reserves the branch line without showing its old name on return from Sessions', async () => {
    const { app } = await row({
      repository: {
        ...REPOSITORY,
        worktrees: [{ path: REPOSITORY.folder, branch: 'feat/old' }],
      },
    })
    const projectRow = () => screen.getByTestId(testIdFor.projectRow('p1'))
    expect(projectRow().dataset.branch).toBe('true')
    expect(line()?.textContent).toBe('feat/old')

    let finish: (value: GitBranches) => void = () => undefined
    vi.mocked(app.git.branches).mockImplementation((id) =>
      id === 'p1'
        ? new Promise((resolve) => {
            finish = resolve
          })
        : Promise.resolve({ folder: null, worktrees: [] }),
    )
    fireEvent.click(screen.getByRole('button', { name: /^Sessions/ }))
    fireEvent.click(screen.getByRole('button', { name: /^Projects/ }))

    expect(projectRow().dataset.branch).toBe('true')
    expect(line()).toBeNull()
    expect(toggle().getAttribute('aria-label')).not.toContain('feat/old')
    await act(async () => finish(REPOSITORY))
    expect(projectRow().dataset.branch).toBe('false')
    expect(line()).toBeNull()
  })
})

// Session titles (docs/features/session-titles/spec.md): label priority,
// hover hints, the project-tree menu and the inline rename editor.
describe('LeftNavigation hidden sessions', () => {
  const tileOf = (id: string) => screen.getByTestId(testIdFor.chatRow(id))
  const heading = () => screen.getByTestId(TEST_ID.hiddenSessionsHeading)
  const order = () =>
    Array.from(document.querySelectorAll<HTMLElement>('[data-chat-id]')).map(
      (tile) => tile.dataset.chatId,
    )

  /** Projects p1 (a1, a2, a3) and p2 (b1); main answers after the menu closed. */
  function hiddenNavigation(
    hiddenIds: string[],
    {
      view = 'Sessions',
      selectedChatId = 'a2',
      ...overrides
    }: { view?: string; selectedChatId?: string } & Partial<NavigationFixture> = {},
  ) {
    const chat = (id: string, projectId: string): ChatInfo => ({
      id,
      projectId,
      name: id,
      ...(hiddenIds.includes(id) ? { hidden: true } : {}),
    })
    const chatStore = createChatStore()
    const updateChats = (update: (chats: ChatInfo[]) => ChatInfo[]) =>
      act(() =>
        chatStore.setState((state) => ({
          chatsByProject: Object.fromEntries(
            Object.entries(state.chatsByProject).map(([id, list]) => [id, update(list)]),
          ),
        })),
      )
    const onSetChatHidden = vi.fn()
    const props = {
      ...defaultProps(),
      chatsByProject: {
        p1: [chat('a1', 'p1'), chat('a2', 'p1'), chat('a3', 'p1')],
        p2: [chat('b1', 'p2')],
      },
      expandedProjectIds: new Set(['p1', 'p2']),
      selectedChatId,
      onSetChatHidden,
      onRenameChat: vi.fn(),
      ...overrides,
    }
    render(navigation(props, createProjectStore(), chatStore))
    if (view === 'Sessions') fireEvent.click(screen.getByRole('button', { name: /^Sessions/ }))
    const choose = (id: string, item: string) => {
      act(() => tileOf(id).focus())
      fireEvent.contextMenu(tileOf(id))
      fireEvent.click(screen.getByRole('menuitem', { name: item }))
      const hidden = item === 'Hide session'
      expect(onSetChatHidden).toHaveBeenLastCalledWith(id, hidden)
      updateChats((list) =>
        list.map((chat) =>
          chat.id === id ? { ...chat, hidden: hidden ? true : undefined } : chat,
        ),
      )
    }
    const close = (id: string) => updateChats((list) => list.filter((item) => item.id !== id))
    return { choose, close }
  }

  it('lists hidden sessions by project under a collapsed heading and leaves them out of the count', () => {
    hiddenNavigation(['a1', 'b1'])
    expect(order()).toEqual(['a2', 'a3'])
    expect(screen.getByRole('button', { name: /^Sessions/ }).textContent).toBe('Sessions2')
    expect(heading().getAttribute('aria-expanded')).toBe('false')
    expect(heading().getAttribute('aria-label')).toMatch(/^Hidden, 2 sessions/)

    fireEvent.click(heading())
    expect(order()).toEqual(['a2', 'a3', 'a1', 'b1'])
    const list = screen.getByRole('list', { name: 'Hidden sessions' })
    expect(list.querySelectorAll('.nk-session-group')).toHaveLength(2)
    fireEvent.click(heading())
    expect(order()).toEqual(['a2', 'a3'])
  })

  it('has no heading without hidden sessions and starts collapsed again after the last one', () => {
    const { choose } = hiddenNavigation(['a1'])
    fireEvent.click(heading())
    choose('a1', 'Show session')
    expect(screen.queryByTestId(TEST_ID.hiddenSessionsHeading)).toBeNull()
    expect(document.activeElement).toBe(tileOf('a1'))
    choose('a3', 'Hide session')
    expect(heading().getAttribute('aria-expanded')).toBe('false')
  })

  it('shows the count and the states of the hidden sessions in the heading', () => {
    hiddenNavigation(['a1', 'a3', 'b1'], {
      sessionStatuses: { a1: 'running', a2: 'running', a3: 'waiting' },
    })
    expect(heading().getAttribute('aria-label')).toBe(
      'Hidden, 3 sessions, 1 waiting for input, 1 running, 1 idle',
    )
    expect(heading().querySelector('.nk-project-group-count')?.textContent).toBe('3')
    expect(
      Array.from(heading().querySelectorAll('.nk-project-count')).map((item) =>
        item.getAttribute('title'),
      ),
    ).toEqual(['1 waiting for input', '1 running', '1 idle'])
  })

  it('does not mark the heading while another tab than the terminal is active', () => {
    hiddenNavigation(['a2'], { terminalTabActive: false })
    expect(heading().dataset.holdsOpen).toBe('false')
    expect(heading().getAttribute('aria-label')).toBe('Hidden, 1 session, 1 idle')
    expect(heading().tabIndex).toBe(0)
  })

  it('scrolls to the sessions on expanding', () => {
    const scrollIntoView = vi.fn()
    const original = Element.prototype.scrollIntoView
    Element.prototype.scrollIntoView = scrollIntoView
    try {
      hiddenNavigation(['a1'])
      expect(scrollIntoView).not.toHaveBeenCalled()
      fireEvent.click(heading())
      expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' })
    } finally {
      Element.prototype.scrollIntoView = original
    }
  })

  it('lets a terminal take focus after hiding', () => {
    const { choose } = hiddenNavigation([])
    const terminal = document.createElement('div')
    terminal.className = 'nk-terminal-canvas'
    terminal.tabIndex = -1
    document.body.append(terminal)
    try {
      choose('a1', 'Hide session')
      expect(document.activeElement).toBe(tileOf('a2'))
      act(() => terminal.focus())
      expect(document.activeElement).toBe(terminal)
    } finally {
      terminal.remove()
    }
  })

  it('offers hiding between renaming and closing', () => {
    hiddenNavigation([])
    fireEvent.contextMenu(tileOf('a1'))
    expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual([
      'Rename session',
      'Hide session',
      'Close session',
    ])
  })

  it('moves focus from a hidden tile to the next, the previous, then the heading', () => {
    const { choose } = hiddenNavigation([])
    choose('a3', 'Hide session')
    expect(document.activeElement).toBe(tileOf('b1'))
    choose('b1', 'Hide session')
    expect(document.activeElement).toBe(tileOf('a2'))
    choose('a2', 'Hide session')
    expect(document.activeElement).toBe(tileOf('a1'))
    choose('a1', 'Hide session')
    expect(document.activeElement).toBe(heading())
    expect(screen.getByText('All sessions are hidden')).toBeTruthy()
  })

  it('keeps focus on the tile with the section expanded and after showing', () => {
    const { choose } = hiddenNavigation(['a1'])
    fireEvent.click(heading())
    choose('a2', 'Hide session')
    expect(order()).toEqual(['a3', 'b1', 'a1', 'a2'])
    expect(document.activeElement).toBe(tileOf('a2'))
    choose('a1', 'Show session')
    expect(order()).toEqual(['a1', 'a3', 'b1', 'a2'])
    expect(document.activeElement).toBe(tileOf('a1'))
  })

  it('moves focus after closing past the collapsed section', () => {
    const { close } = hiddenNavigation(['b1'])
    act(() => tileOf('a3').focus())
    close('a3')
    expect(document.activeElement).toBe(tileOf('a2'))
    close('a2')
    close('a1')
    expect(document.activeElement).toBe(heading())
  })

  it('reaches the section with the arrow keys', () => {
    hiddenNavigation(['a1', 'b1'])
    const press = (key: string) => fireEvent.keyDown(document.activeElement as Element, { key })
    act(() => tileOf('a2').focus())
    press('End')
    expect(document.activeElement).toBe(heading())
    press('ArrowRight')
    expect(order()).toEqual(['a2', 'a3', 'a1', 'b1'])
    expect(document.activeElement).toBe(heading())
    press('ArrowRight')
    expect(document.activeElement).toBe(tileOf('a1'))
    press('ArrowLeft')
    expect(document.activeElement).toBe(heading())
    press('ArrowLeft')
    expect(order()).toEqual(['a2', 'a3'])
    press('ArrowUp')
    expect(document.activeElement).toBe(tileOf('a3'))
    press('ArrowRight')
    expect(document.activeElement).toBe(tileOf('a3'))
  })

  it('marks the heading that hides the open session and gives it the only Tab stop', () => {
    hiddenNavigation(['a2'])
    expect(heading().getAttribute('aria-label')).toMatch(/, has the open session$/)
    expect(heading().dataset.holdsOpen).toBe('true')
    expect(heading().tabIndex).toBe(0)
    expect(['a1', 'a3', 'b1'].map((id) => tileOf(id).tabIndex)).toEqual([-1, -1, -1])
    fireEvent.click(heading())
    expect(heading().dataset.holdsOpen).toBe('false')
    expect(heading().tabIndex).toBe(-1)
    expect(tileOf('a2').tabIndex).toBe(0)
  })

  it('scrolls to the sessions instead of collapsing while the heading is held at the edge', () => {
    hiddenNavigation(['a1'])
    fireEvent.click(heading())
    const body = screen.getByRole('list', { name: 'Hidden sessions' }).parentElement as HTMLElement
    const scrollIntoView = vi.fn()
    body.scrollIntoView = scrollIntoView
    const top = vi.spyOn(body, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 200, 10, 50))
    fireEvent.click(heading())
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' })
    expect(heading().getAttribute('aria-expanded')).toBe('true')
    top.mockReturnValue(new DOMRect(0, 0, 10, 50))
    fireEvent.click(heading())
    expect(heading().getAttribute('aria-expanded')).toBe('false')
  })

  it('keeps the place under the project with an icon and the word hidden', () => {
    const { choose } = hiddenNavigation(['a1'], { view: 'Projects' })
    expect(order()).toEqual(['a1', 'a2', 'a3', 'b1'])
    expect(tileOf('a1').getAttribute('aria-label')).toMatch(/, hidden$/)
    expect(tileOf('a1').querySelector('.nk-session-hidden-icon')).not.toBeNull()
    expect(tileOf('a2').getAttribute('aria-label')).not.toMatch(/hidden/)
    choose('a2', 'Hide session')
    expect(order()).toEqual(['a1', 'a2', 'a3', 'b1'])
    expect(document.activeElement).toBe(tileOf('a2'))
  })
})

describe('LeftNavigation session titles', () => {
  function titled(
    chats: ChatInfo[],
    terminalTitles: Record<string, string> = {},
    overrides: Partial<React.ComponentProps<typeof LeftNavigation>> = {},
  ) {
    const props = {
      ...defaultProps(),
      chatsByProject: { p1: chats },
      onRenameChat: vi.fn().mockResolvedValue(undefined),
      ...overrides,
    }
    const chatStore = createChatStore()
    chatStore.setState({ chatTerminalTitles: terminalTitles })
    render(navigation(props, createProjectStore(), chatStore))
    return { props, chatStore }
  }

  it('shows the terminal title for a plain shell and hints it under a Kanban ref', () => {
    titled(
      [
        { id: 'shell', projectId: 'p1', name: '[bash]' },
        { id: 'task', projectId: 'p1', name: '[bash] Claude', taskRef: 'NEKODE-42' },
      ],
      { shell: 'user@host: ~/src', task: 'Fix login bug' },
    )
    const shell = screen.getByTestId(testIdFor.chatRow('shell'))
    expect(within(shell).getByText('user@host: ~/src')).toBeTruthy()
    const task = screen.getByTestId(testIdFor.chatRow('task'))
    expect(within(task).getByText('NEKODE-42')).toBeTruthy()
    expect(task.getAttribute('title')).toContain('Terminal title: Fix login bug')
  })

  it('puts a manual name above the Kanban ref and keeps the ref in the accessible name', () => {
    titled(
      [
        {
          id: 'task',
          projectId: 'p1',
          name: '[bash] Claude',
          taskRef: 'NEKODE-42',
          agentName: 'Claude',
          customName: 'Login work',
        },
      ],
      { task: 'Fix login bug' },
    )
    const row = screen.getByTestId(testIdFor.chatRow('task'))
    expect(within(row).getByText('Login work')).toBeTruthy()
    expect(row.getAttribute('aria-label')).toBe('Login work, Task NEKODE-42, Claude, idle')
    expect(row.getAttribute('title')).toBe(
      'Login work, Task NEKODE-42, Claude, idle. Terminal title: Fix login bug',
    )
  })

  it('renames from the project-tree menu and saves a trimmed name', async () => {
    const { props } = titled([
      { id: 'task', projectId: 'p1', name: '[bash] Claude', taskRef: 'NEKODE-42' },
    ])
    fireEvent.contextMenu(screen.getByTestId(testIdFor.chatRow('task')))
    const menu = await screen.findByTestId(TEST_ID.sessionContextMenu)
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Rename session' }))

    const input = screen.getByTestId(testIdFor.chatRenameInput('task')) as HTMLInputElement
    expect(input.value).toBe('NEKODE-42')
    expect(document.activeElement).toBe(input)
    // Delete edits the text here; on a tile it asks to close the session.
    expect(fireEvent.keyDown(input, { key: 'Delete' })).toBe(true)
    fireEvent.change(input, { target: { value: '  Login work  ' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(props.onRenameChat).toHaveBeenCalledWith('task', 'Login work')
    expect(props.onRequestCloseChat).not.toHaveBeenCalled()
    await waitFor(() => expect(screen.queryByTestId(testIdFor.chatRenameInput('task'))).toBeNull())
  })

  it('clears with an empty value, writes nothing when unchanged, and cancels on Escape', () => {
    const { props } = titled([{ id: 'c1', projectId: 'p1', name: '[bash]', customName: 'Build' }])
    const open = () => {
      fireEvent.contextMenu(screen.getByTestId(testIdFor.chatRow('c1')))
      fireEvent.click(screen.getByRole('menuitem', { name: 'Rename session' }))
      return screen.getByTestId(testIdFor.chatRenameInput('c1')) as HTMLInputElement
    }

    let input = open()
    expect(input.value).toBe('Build')
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(screen.queryByTestId(testIdFor.chatRenameInput('c1'))).toBeNull()

    input = open()
    fireEvent.blur(input)
    expect(screen.queryByTestId(testIdFor.chatRenameInput('c1'))).toBeNull()
    expect(props.onRenameChat).not.toHaveBeenCalled()

    input = open()
    fireEvent.change(input, { target: { value: '   ' } })
    fireEvent.blur(input)
    expect(props.onRenameChat).toHaveBeenCalledWith('c1', null)
  })

  it('keeps the editor open with the error and the old label after a rejected rename', async () => {
    const rejection = {
      nekodeAppError: true,
      code: 'validation',
      kind: 'user',
      message: 'Session name must be at most 120 characters.',
    }
    titled(
      [{ id: 'c1', projectId: 'p1', name: '[bash]' }],
      {},
      {
        onRenameChat: vi.fn().mockRejectedValue(rejection),
      },
    )
    fireEvent.contextMenu(screen.getByTestId(testIdFor.chatRow('c1')))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Rename session' }))
    const input = screen.getByTestId(testIdFor.chatRenameInput('c1'))
    fireEvent.change(input, { target: { value: 'x'.repeat(121) } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect((await screen.findByRole('alert')).textContent).toBe(
      'Session name must be at most 120 characters.',
    )
    expect(screen.getByTestId(testIdFor.chatRenameInput('c1'))).toBeTruthy()
  })

  // Behaviour 8 focus rules: back to the tile after save or cancel, back to
  // the field after a failed save, never taken from where the user moved it.
  function openRename(chatId: string): HTMLInputElement {
    fireEvent.contextMenu(screen.getByTestId(testIdFor.chatRow(chatId)))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Rename session' }))
    return screen.getByTestId(testIdFor.chatRenameInput(chatId)) as HTMLInputElement
  }

  function deferred() {
    let resolve!: () => void
    let reject!: (error: unknown) => void
    const promise = new Promise<void>((res, rej) => {
      resolve = res
      reject = rej
    })
    return { promise, resolve, reject }
  }

  const validationError = {
    nekodeAppError: true,
    code: 'validation',
    kind: 'user',
    message: 'Session name is invalid.',
  }

  it('returns focus to the tile after save and after cancel', async () => {
    titled([{ id: 'c1', projectId: 'p1', name: '[bash]' }])
    let input = openRename('c1')
    fireEvent.change(input, { target: { value: 'Build' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByTestId(testIdFor.chatRow('c1'))),
    )

    input = openRename('c1')
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(document.activeElement).toBe(screen.getByTestId(testIdFor.chatRow('c1')))
  })

  it('returns focus to the field after a failed save', async () => {
    const save = deferred()
    titled(
      [{ id: 'c1', projectId: 'p1', name: '[bash]' }],
      {},
      { onRenameChat: vi.fn().mockReturnValueOnce(save.promise) },
    )
    const input = openRename('c1')
    fireEvent.change(input, { target: { value: 'Build' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    // A browser drops focus from the disabled field; jsdom keeps it there and
    // ignores blur() on it, so focus moves to a temporary element and back
    // to nothing.
    expect(input.disabled).toBe(true)
    const temporary = document.createElement('button')
    document.body.appendChild(temporary)
    act(() => temporary.focus())
    temporary.remove()
    expect(document.activeElement).toBe(document.body)
    await act(async () => save.reject(validationError))
    await screen.findByRole('alert')
    expect(document.activeElement).toBe(input)
  })

  it('leaves focus on the element the user moved to after an unchanged blur-save', () => {
    const { props } = titled([{ id: 'c1', projectId: 'p1', name: '[bash]', customName: 'Build' }])
    const outside = document.createElement('button')
    document.body.appendChild(outside)
    try {
      const input = openRename('c1')
      // Chromium closes the editor inside this focusout, before focus lands
      // on the clicked element; the unmounted field leaves activeElement on
      // body, as it is in that moment.
      fireEvent.focusOut(input, { relatedTarget: outside })
      expect(screen.queryByTestId(testIdFor.chatRenameInput('c1'))).toBeNull()
      expect(props.onRenameChat).not.toHaveBeenCalled()
      expect(document.activeElement).not.toBe(screen.getByTestId(testIdFor.chatRow('c1')))
    } finally {
      outside.remove()
    }
  })

  it('returns focus to the tile when the user comes back to the field after a failed blur-save', async () => {
    const onRenameChat = vi
      .fn()
      .mockRejectedValueOnce(validationError)
      .mockResolvedValueOnce(undefined)
    titled([{ id: 'c1', projectId: 'p1', name: '[bash]' }], {}, { onRenameChat })
    const outside = document.createElement('button')
    document.body.appendChild(outside)
    try {
      const input = openRename('c1')
      fireEvent.change(input, { target: { value: 'Build' } })
      act(() => outside.focus())
      await screen.findByRole('alert')
      expect(document.activeElement).toBe(outside)

      act(() => input.focus())
      fireEvent.keyDown(input, { key: 'Enter' })
      await waitFor(() =>
        expect(document.activeElement).toBe(screen.getByTestId(testIdFor.chatRow('c1'))),
      )
    } finally {
      outside.remove()
    }
  })

  it('leaves focus where the user moved it after a blur-save, whether it succeeds or fails', async () => {
    const saves = [deferred(), deferred()]
    const onRenameChat = vi
      .fn()
      .mockReturnValueOnce(saves[0].promise)
      .mockReturnValueOnce(saves[1].promise)
    titled([{ id: 'c1', projectId: 'p1', name: '[bash]' }], {}, { onRenameChat })
    const outside = document.createElement('button')
    document.body.appendChild(outside)
    try {
      let input = openRename('c1')
      fireEvent.change(input, { target: { value: 'Build' } })
      act(() => outside.focus())
      expect(onRenameChat).toHaveBeenCalledWith('c1', 'Build')
      await act(async () => saves[0].resolve())
      expect(screen.queryByTestId(testIdFor.chatRenameInput('c1'))).toBeNull()
      expect(document.activeElement).toBe(outside)

      input = openRename('c1')
      fireEvent.change(input, { target: { value: 'Deploy' } })
      act(() => outside.focus())
      await act(async () => saves[1].reject(validationError))
      expect((await screen.findByRole('alert')).textContent).toBe('Session name is invalid.')
      expect(document.activeElement).toBe(outside)
    } finally {
      outside.remove()
    }
  })

  it('ignores a late result from a save whose editor was replaced', async () => {
    const first = deferred()
    const onRenameChat = vi.fn().mockReturnValueOnce(first.promise)
    titled(
      [
        { id: 'c1', projectId: 'p1', name: '[bash]' },
        { id: 'c2', projectId: 'p1', name: '[zsh]' },
      ],
      {},
      { onRenameChat },
    )
    const input = openRename('c1')
    fireEvent.change(input, { target: { value: 'Build' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onRenameChat).toHaveBeenCalledWith('c1', 'Build')

    // While the write is in flight, another tile's editor replaces this one,
    // then the user reopens this tile's editor.
    fireEvent.keyDown(openRename('c2'), { key: 'Escape' })
    const reopened = openRename('c1')
    await act(async () => first.reject(validationError))
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByTestId(testIdFor.chatRenameInput('c1'))).toBe(reopened)
    expect(reopened.disabled).toBe(false)

    const second = deferred()
    onRenameChat.mockReturnValueOnce(second.promise)
    fireEvent.change(reopened, { target: { value: 'Deploy' } })
    fireEvent.keyDown(reopened, { key: 'Enter' })
    await act(async () => second.resolve())
    expect(screen.queryByTestId(testIdFor.chatRenameInput('c1'))).toBeNull()
  })

  it('closes the editor when the chat no longer exists', async () => {
    titled(
      [{ id: 'c1', projectId: 'p1', name: '[bash]' }],
      {},
      {
        onRenameChat: vi.fn().mockRejectedValue({
          nekodeAppError: true,
          code: 'not_found',
          kind: 'user',
          message: 'Chat not found.',
        }),
      },
    )
    fireEvent.contextMenu(screen.getByTestId(testIdFor.chatRow('c1')))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Rename session' }))
    const input = screen.getByTestId(testIdFor.chatRenameInput('c1'))
    fireEvent.change(input, { target: { value: 'New' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    await waitFor(() => expect(screen.queryByTestId(testIdFor.chatRenameInput('c1'))).toBeNull())
    expect(screen.queryByRole('alert')).toBeNull()
  })
})

describe('LeftNavigation favorite projects (NEKODE-228)', () => {
  function rowOrder(): string[] {
    return screen
      .getAllByTestId(/^project-row-/)
      .map((row) => row.getAttribute('data-testid') ?? '')
  }

  it('shows no section headings without favorites', () => {
    render(navigation(defaultProps()))
    expect(screen.queryByTestId(testIdFor.projectSection('favorites'))).toBeNull()
    expect(screen.queryByTestId(testIdFor.projectSection('other'))).toBeNull()
    expect(rowOrder()).toEqual([testIdFor.projectRow('p1'), testIdFor.projectRow('p2')])
  })

  it('lists favorites first under Favorites and the rest under Other projects', () => {
    const projectStore = createProjectStore()
    projectStore.setState({ favoriteProjectIds: new Set(['p2']) })
    render(navigation(defaultProps(), projectStore))
    expect(screen.getByTestId(testIdFor.projectSection('favorites')).textContent).toBe('Favorites1')
    expect(screen.getByTestId(testIdFor.projectSection('other')).textContent).toBe(
      'Other projects1',
    )
    expect(rowOrder()).toEqual([testIdFor.projectRow('p2'), testIdFor.projectRow('p1')])
  })

  it('omits the Other projects heading when every project is a favorite', () => {
    const projectStore = createProjectStore()
    projectStore.setState({ favoriteProjectIds: new Set(['p1', 'p2']) })
    render(navigation(defaultProps(), projectStore))
    expect(screen.getByTestId(testIdFor.projectSection('favorites'))).toBeTruthy()
    expect(screen.queryByTestId(testIdFor.projectSection('other'))).toBeNull()
    expect(rowOrder()).toEqual([testIdFor.projectRow('p1'), testIdFor.projectRow('p2')])
  })

  it('hides the projects of a collapsed section and reports heading toggles', () => {
    const projectStore = createProjectStore()
    projectStore.setState({
      favoriteProjectIds: new Set(['p2']),
      collapsedProjectSections: new Set(['other'] as const),
    })
    const onToggleProjectSection = vi.fn()
    render(navigation({ ...defaultProps(), onToggleProjectSection }, projectStore))
    const other = screen.getByTestId(testIdFor.projectSection('other'))
    expect(other.getAttribute('aria-expanded')).toBe('false')
    expect(
      screen.getByTestId(testIdFor.projectSection('favorites')).getAttribute('aria-expanded'),
    ).toBe('true')
    expect(rowOrder()).toEqual([testIdFor.projectRow('p2')])
    fireEvent.click(other)
    expect(onToggleProjectSection).toHaveBeenCalledWith('other')
  })

  it('toggles a favorite from the project context menu', () => {
    const projectStore = createProjectStore()
    projectStore.setState({ favoriteProjectIds: new Set(['p2']) })
    const onToggleFavoriteProject = vi.fn()
    render(navigation({ ...defaultProps(), onToggleFavoriteProject }, projectStore))
    fireEvent.contextMenu(screen.getByTestId(testIdFor.projectRow('p1')))
    let item = screen.getByTestId(testIdFor.toggleFavoriteProject('p1'))
    expect(item.textContent).toBe('Add to favorites')
    fireEvent.click(item)
    expect(onToggleFavoriteProject).toHaveBeenCalledWith('p1')
    expect(screen.queryByTestId(TEST_ID.projectContextMenu)).toBeNull()

    fireEvent.contextMenu(screen.getByTestId(testIdFor.projectRow('p2')))
    item = screen.getByTestId(testIdFor.toggleFavoriteProject('p2'))
    expect(item.textContent).toBe('Remove from favorites')
  })
})
