import type { ChatInfo, ProjectInfo, TaskProgressSnapshot } from '@shared/ipc-contract'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type React from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TEST_ID, testIdFor } from '../../lib/test-ids'
import { ChatStoreContext, createChatStore } from '../../stores/useChatStore'
import { createProjectStore, ProjectStoreContext } from '../../stores/useProjectStore'
import { createSettingsStore, SettingsStoreContext } from '../../stores/useSettingsStore'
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
    projectNamesUppercase: true,
    showProjectIcons: true,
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

  it('shows the Kanban ref with an agent badge and uses its identity for selection and closing', () => {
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
    expect(within(row).getByText('codex')).toBeTruthy()
    expect(row.textContent).not.toContain('[PS7]')
    expect(row.textContent).not.toContain('Analysis')
    expect(row.getAttribute('aria-label')).toBe('NEKODE-42, Codex, NEKODE, idle')
    expect(row.getAttribute('title')).toContain('NEKODE-42')
    fireEvent.click(row)
    expect(props.onSelectChat).toHaveBeenCalledWith('p1', 'task')
    fireEvent.mouseEnter(row)
    fireEvent.click(screen.getByRole('button', { name: 'Close chat NEKODE-42, Codex' }))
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
    expect(within(agent).getByText('claude')).toBeTruthy()
    expect(
      within(screen.getByTestId(testIdFor.chatRow('shell'))).getByText('Terminal'),
    ).toBeTruthy()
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

  it('shows no environment badge for a Local project', () => {
    render(navigation({ ...defaultProps() }))
    const project = screen.getByTestId(testIdFor.projectSelect('p1'))
    expect(within(project).queryByText('SSH')).toBeNull()
    expect(within(project).queryByText('WSL')).toBeNull()
    expect(screen.queryByTestId(testIdFor.projectEnvironmentBadge('p1'))).toBeNull()
  })

  it('renders every session status and includes project identity in its accessible name', () => {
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
        `${label}, NEKODE, ${status}`,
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

  it('updates status immediately and hides unavailable time and context telemetry', () => {
    const props = {
      ...defaultProps(),
      chatsByProject: { p1: [{ id: 't1', projectId: 'p1', name: 'Agent', agentName: 'Codex' }] },
    }
    const view = render(navigation(props))
    view.rerender(navigation({ ...props, sessionStatuses: { t1: 'running' } }))
    expect(screen.getByTestId(testIdFor.chatStatusDot('t1')).getAttribute('data-status')).toBe(
      'running',
    )
    view.rerender(navigation({ ...props, attention: { t1: { message: 'Confirm?' } } }))
    expect(screen.getByTestId(testIdFor.chatStatusDot('t1')).getAttribute('data-status')).toBe(
      'waiting',
    )
    expect(screen.queryByTestId(testIdFor.chatTime('t1'))).toBeNull()
    expect(screen.queryByTitle(/^Context:/)).toBeNull()
    expect(screen.getByTestId(testIdFor.chatRow('t1')).textContent).not.toContain('now')
  })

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
      'Agent, Claude, NEKODE, idle',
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
    const close = screen.getByRole('button', { name: 'Close chat Chat 1' })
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
    // jsdom normalizes hex colors to rgb(...)
    expect(avatar1.style.color).toBe('rgb(139, 124, 246)') // #8B7CF6

    const avatar2 = screen.getByTestId(testIdFor.projectAvatar('p2'))
    expect(avatar2).toBeTruthy()
    expect(avatar2.textContent).toBe('AH')
    expect(avatar2.getAttribute('aria-hidden')).toBe('true')
    expect(avatar2.style.color).toBe('rgb(90, 169, 255)') // #5AA9FF
  })

  it('uses custom project color when provided in projectColors', () => {
    const props = defaultProps()
    props.projectColors = { p1: '#F472B6' }
    render(navigation({ ...props }))

    const avatar1 = screen.getByTestId(testIdFor.projectAvatar('p1'))
    expect(avatar1.style.color).toBe('rgb(244, 114, 182)') // #F472B6
    expect(avatar1.style.backgroundColor).toContain('244, 114, 182')
  })

  it('does not render avatars in DOM when showProjectIcons is false', () => {
    const props = defaultProps()
    props.showProjectIcons = false
    render(navigation({ ...props }))

    expect(screen.queryByTestId(testIdFor.projectAvatar('p1'))).toBeNull()
    expect(screen.queryByTestId(testIdFor.projectAvatar('p2'))).toBeNull()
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

  it('applies bold font to expanded or active projects and regular to collapsed projects', () => {
    const props = defaultProps()
    // p1 is expanded and selected; p2 is neither
    props.expandedProjectIds = new Set(['p1'])
    props.selectedProjectId = 'p1'
    render(navigation({ ...props }))

    const btn1 = screen.getByTestId(testIdFor.projectSelect('p1'))
    expect(btn1.style.fontWeight).toBe('700')

    const btn2 = screen.getByTestId(testIdFor.projectSelect('p2'))
    expect(btn2.style.fontWeight).toBe('500')
  })

  it('applies lighter font color on hover to collapsed projects matching active project color', () => {
    const props = defaultProps()
    // p1 is expanded and selected; p2 is collapsed and unselected
    props.expandedProjectIds = new Set(['p1'])
    props.selectedProjectId = 'p1'
    render(navigation({ ...props }))

    const btn1 = screen.getByTestId(testIdFor.projectSelect('p1'))
    expect(btn1.className).toContain('text-project-title')

    const btn2 = screen.getByTestId(testIdFor.projectSelect('p2'))
    expect(btn2.className).toContain('text-project-title-collapsed')
    expect(btn2.className).toContain('hover:text-project-title')
    expect(btn2.className).toContain('transition-colors')
  })

  it('highlights only the active project and labels its open session list', () => {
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

    const active = screen.getByTestId(testIdFor.projectRow('p1'))
    const inactive = screen.getByTestId(testIdFor.projectRow('p2'))
    expect(active.style.backgroundColor).toContain('12%')
    expect(inactive.className).not.toContain('bg-selected')
    expect(screen.getAllByText('Recent sessions')).toHaveLength(2)
    expect(active.closest('li')?.textContent).toContain('Recent sessions')
    expect(inactive.closest('li')?.textContent).toContain('Recent sessions')

    // Folding the selected project hides its heading. The other open
    // project keeps the heading because it still has sessions.
    view.rerender(navigation({ ...props, expandedProjectIds: new Set(['p2']) }))
    expect(screen.getAllByText('Recent sessions')).toHaveLength(1)
    expect(screen.getByTestId(testIdFor.projectRow('p1')).closest('li')?.textContent).not.toContain(
      'Recent sessions',
    )
    expect(screen.getByTestId(testIdFor.projectRow('p2')).closest('li')?.textContent).toContain(
      'Recent sessions',
    )
    expect(screen.getByTestId(testIdFor.projectRow('p1')).style.backgroundColor).toContain('12%')
  })

  it('shows only the create action for an empty expanded project, then labels its first session', () => {
    const props = defaultProps()
    const view = render(navigation(props))
    const sessions = screen.getByTestId(testIdFor.projectChats('p1'))
    expect(within(sessions).queryByRole('list')).toBeNull()
    expect(screen.queryByText('No active sessions')).toBeNull()
    expect(screen.queryByText('Recent sessions')).toBeNull()
    fireEvent.click(within(sessions).getByRole('button', { name: 'New session in NEKODE' }))
    expect(props.onCreateChat).toHaveBeenCalledWith('p1')

    view.rerender(
      navigation({
        ...props,
        chatsByProject: { p1: [{ id: 't1', projectId: 'p1', name: 'First session' }] },
      }),
    )
    expect(screen.getByText('Recent sessions')).toBeTruthy()
    expect(within(sessions).getByRole('list')).toBeTruthy()
    expect(within(sessions).getByText('First session')).toBeTruthy()

    view.rerender(navigation(props))
    expect(screen.queryByText('Recent sessions')).toBeNull()
    expect(screen.queryByText('No active sessions')).toBeNull()
    expect(within(sessions).getByRole('button', { name: 'New session in NEKODE' })).toBeTruthy()
  })

  it('renders 34px project row with 32x32 action buttons (spec §4.1)', () => {
    const props = defaultProps()
    render(navigation({ ...props }))

    const row = screen.getByTestId(testIdFor.projectRow('p1'))
    expect(row.style.height).toBe('34px')

    const newChatBtn = within(row).getByTestId(TEST_ID.newChatButton)
    expect(newChatBtn.style.width).toBe('32px')
    expect(newChatBtn.style.height).toBe('32px')
    const newChatIcon = newChatBtn.querySelector('svg')
    expect(newChatIcon?.getAttribute('width')).toBe('16')
    expect(newChatIcon?.getAttribute('height')).toBe('16')

    const projectFilesBtn = screen.getByTestId(testIdFor.projectFiles('p1'))
    expect(projectFilesBtn.style.width).toBe('32px')
    expect(projectFilesBtn.style.height).toBe('32px')
    const projectFilesIcon = projectFilesBtn.querySelector('svg')
    expect(projectFilesIcon?.getAttribute('width')).toBe('16')
    expect(projectFilesIcon?.getAttribute('height')).toBe('16')
  })

  it('groups project sessions and their create action under the shared layout', () => {
    const props = {
      ...defaultProps(),
      kanbanProjectIds: new Set(['p1']),
      chatsByProject: {
        p1: [{ id: 't1', projectId: 'p1', name: 'Chat 1' }],
      },
    }
    render(navigation({ ...props }))

    const container = screen.getByTestId(testIdFor.projectChats('p1'))
    expect(container.className).toBe('nk-project-sessions')
    const dot = screen.getByTestId(testIdFor.chatStatusDot('t1'))
    expect(dot.className).toContain('nk-session-status')

    expect(screen.queryByTestId(testIdFor.chatTime('t1'))).toBeNull()

    const closeBtn = screen.getByTestId(testIdFor.chatClose('t1'))
    expect(closeBtn.className).toContain('nk-chat-close')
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

    // Add project button is hidden in Sessions view
    expect(screen.queryByTestId(TEST_ID.addProjectButton)).toBeNull()

    // Flat sessions keep their source order.
    const flatRows = screen.getAllByTestId(/^chat-row-/)
    expect(flatRows.length).toBe(3)
    expect(flatRows[0].textContent).toContain('Chat 1')
    expect(flatRows[1].textContent).toContain('Chat 2')
    expect(flatRows[2].textContent).toContain('Chat 3')

    // Flat list of sessions renders status dots in the bottom-right corner of project initials icon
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
          { id: 'p-1', name: 'Hermes Coder' },
          { id: 'p-2', name: 'Hermes MiMo-v2.6-Pro' },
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

  it('does not render git branch info on the project row', () => {
    const props = defaultProps()
    render(navigation({ ...props }))

    const projectRow = screen.getByTestId(testIdFor.projectRow('p1'))
    expect(projectRow.textContent).toContain('NEKODE')
    expect(projectRow.textContent).not.toContain('main')
    expect(projectRow.textContent).not.toContain('master')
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
    expect(within(rows[0]).getByText('NeKode')).toBeTruthy()
    fireEvent.click(rows[0])
    expect(props.onSelectChat).toHaveBeenCalledWith('p1', 'idle')
  })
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
        profiles: [{ id: 'p-1', name: 'Hermes Coder' }],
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

  it('opens the project root and session starters from a session tile', async () => {
    const props = sessionsNavigation()
    const row = screen.getByTestId(testIdFor.chatRow('c1'))

    fireEvent.contextMenu(row, { clientX: 40, clientY: 60 })
    const menu = await screen.findByTestId(TEST_ID.sessionContextMenu)
    await within(menu).findByRole('menuitem', { name: 'Hermes Coder' })
    expect(
      within(menu)
        .getAllByRole('menuitem')
        .map((item) => item.textContent),
    ).toEqual(['Open in file explorer', 'Shell', 'Hermes Coder'])
    expect(within(menu).getAllByRole('separator')).toHaveLength(1)

    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Open in file explorer' }))
    expect(props.onOpenInFileExplorer).toHaveBeenCalledWith('p1')
    expect(screen.queryByTestId(TEST_ID.sessionContextMenu)).toBeNull()

    fireEvent.contextMenu(row)
    const shellMenu = await screen.findByTestId(TEST_ID.sessionContextMenu)
    fireEvent.click(within(shellMenu).getByRole('menuitem', { name: 'Shell' }))
    expect(props.onCreateChat).toHaveBeenCalledWith('p1')

    fireEvent.contextMenu(row)
    const agentMenu = await screen.findByTestId(TEST_ID.sessionContextMenu)
    fireEvent.click(await within(agentMenu).findByRole('menuitem', { name: 'Hermes Coder' }))
    expect(props.onCreateAgentChat).toHaveBeenCalledWith('p1', 'p-1')
  })

  it('opens with the keyboard menu gesture and closes on Escape', async () => {
    sessionsNavigation()
    const row = screen.getByTestId(testIdFor.chatRow('c1'))
    fireEvent.keyDown(row, { key: 'ContextMenu' })
    const menu = await screen.findByTestId(TEST_ID.sessionContextMenu)
    fireEvent.keyDown(menu, { key: 'Escape' })
    expect(screen.queryByTestId(TEST_ID.sessionContextMenu)).toBeNull()
  })

  it('does not attach the session menu to the Projects view tiles', () => {
    const props = {
      ...defaultProps(),
      chatsByProject: {
        p1: [{ id: 'c1', projectId: 'p1', name: 'Chat 1' }],
      },
    }
    render(navigation(props))
    fireEvent.contextMenu(screen.getByTestId(testIdFor.chatRow('c1')))
    expect(screen.queryByTestId(TEST_ID.sessionContextMenu)).toBeNull()
  })

  it('shows SSH environment badge without pwsh in Sessions view', () => {
    const props = defaultProps()
    props.projects[1] = {
      id: 'p2',
      name: 'tomek',
      path: 'ssh://tomek@minipc/home/tomek',
      runtimeLabel: null,
    }
    render(
      navigation({
        ...props,
        chatsByProject: {
          p1: [{ id: 'c-local', projectId: 'p1', name: '[PS7]' }],
          p2: [{ id: 'c-ssh', projectId: 'p2', name: '[SSH]' }],
        },
      }),
    )
    fireEvent.click(screen.getByRole('button', { name: /^Sessions/ }))
    const localRow = screen.getByTestId(testIdFor.chatRow('c-local'))
    expect(within(localRow).getByText('ps7')).toBeTruthy()
    expect(localRow.querySelector('.nk-session-env-badge')).toBeNull()

    const sshRow = screen.getByTestId(testIdFor.chatRow('c-ssh'))
    expect(sshRow.textContent).not.toContain('pwsh')
    const sshBadge = within(sshRow).getByText('SSH')
    expect(sshBadge.getAttribute('title')).toBe('SSH: tomek@minipc')
  })
})

// Session titles (docs/features/session-titles/spec.md): label priority,
// hover hints, the project-tree menu and the inline rename editor.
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
    expect(row.getAttribute('aria-label')).toBe('Login work, Task NEKODE-42, Claude, NEKODE, idle')
    expect(row.getAttribute('title')).toBe(
      'Login work, Task NEKODE-42, Claude, NEKODE, idle. Terminal title: Fix login bug',
    )
  })

  it('opens a Rename-only menu on project-tree tiles and saves a trimmed name', async () => {
    const { props } = titled([
      { id: 'task', projectId: 'p1', name: '[bash] Claude', taskRef: 'NEKODE-42' },
    ])
    fireEvent.contextMenu(screen.getByTestId(testIdFor.chatRow('task')))
    const menu = await screen.findByTestId(TEST_ID.sessionContextMenu)
    expect(
      within(menu)
        .getAllByRole('menuitem')
        .map((item) => item.textContent),
    ).toEqual(['Rename session'])
    expect(props.loadAgentProfiles).not.toHaveBeenCalled()
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Rename session' }))

    const input = screen.getByTestId(testIdFor.chatRenameInput('task')) as HTMLInputElement
    expect(input.value).toBe('NEKODE-42')
    expect(document.activeElement).toBe(input)
    fireEvent.change(input, { target: { value: '  Login work  ' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(props.onRenameChat).toHaveBeenCalledWith('task', 'Login work')
    await waitFor(() => expect(screen.queryByTestId(testIdFor.chatRenameInput('task'))).toBeNull())
  })

  it('adds Rename above the project actions in the Sessions view', async () => {
    titled([{ id: 'c1', projectId: 'p1', name: '[bash]' }])
    fireEvent.click(screen.getByRole('button', { name: /^Sessions/ }))
    fireEvent.contextMenu(screen.getByTestId(testIdFor.chatRow('c1')))
    const menu = await screen.findByTestId(TEST_ID.sessionContextMenu)
    await waitFor(() =>
      expect(
        within(menu)
          .getAllByRole('menuitem')
          .map((item) => item.textContent),
      ).toEqual(['Rename session', 'Open in file explorer', 'Shell']),
    )
    expect(document.activeElement?.textContent).toBe('Rename session')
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
