// In-memory bottom terminal tabs for one application run (spec Behaviour 6).
// Not chats, not persisted. One list per project, in creation order.

export interface BottomTab {
  id: string
  projectId: string
  /** The action's title, or the shell's name; see `bottomTabName`. */
  label: string
  cwd: string
  generation: number
  status: 'running' | 'error'
  errorMessage: string | null
  /** Action whose command this tab was created for; null for a plain terminal. */
  actionId: string | null
  /** The action's command counts as running (spec Behaviour 19). */
  commandActive: boolean
  /** Command typed into the shell that runs now (spec Behaviour 20). */
  command: string | null
  /** Grows with every request to focus this tab's terminal. */
  focusRequest: number
}

interface ProjectBottomTabs {
  tabs: BottomTab[]
  activeId: string | null
}

export interface BottomTabsState {
  byProject: Record<string, ProjectBottomTabs>
}

export function emptyBottomTabs(): BottomTabsState {
  return { byProject: {} }
}

export function allBottomTabs(state: BottomTabsState): BottomTab[] {
  return Object.values(state.byProject).flatMap((session) => session.tabs)
}

export function addBottomTab(state: BottomTabsState, tab: BottomTab): BottomTabsState {
  const session = state.byProject[tab.projectId] ?? { tabs: [], activeId: null }
  return {
    byProject: {
      ...state.byProject,
      [tab.projectId]: { tabs: [...session.tabs, tab], activeId: tab.id },
    },
  }
}

export function selectBottomTab(
  state: BottomTabsState,
  projectId: string,
  tabId: string,
): BottomTabsState {
  const session = state.byProject[projectId]
  if (session === undefined || !session.tabs.some((tab) => tab.id === tabId)) {
    return state
  }
  if (session.activeId === tabId) {
    return state
  }
  return {
    byProject: { ...state.byProject, [projectId]: { ...session, activeId: tabId } },
  }
}

/** Selects a tab and asks its terminal for focus, also when it is already selected. */
export function revealBottomTab(
  state: BottomTabsState,
  projectId: string,
  tabId: string,
): BottomTabsState {
  return mapTab(selectBottomTab(state, projectId, tabId), tabId, (tab) => ({
    ...tab,
    focusRequest: tab.focusRequest + 1,
  }))
}

/** The shell is idle again, or the action's command was never delivered. */
export function endBottomTabCommand(state: BottomTabsState, tabId: string): BottomTabsState {
  return mapTab(state, tabId, (tab) => ({ ...tab, commandActive: false, command: null }))
}

/** A command typed into the tab's shell runs. */
export function startBottomTabCommand(
  state: BottomTabsState,
  tabId: string,
  command: string,
): BottomTabsState {
  return mapTab(state, tabId, (tab) => ({ ...tab, command }))
}

/** Name of a tab: its action, else the running command, else the shell (spec Behaviour 20). */
export function bottomTabName(tab: BottomTab): string {
  return tab.actionId === null && tab.status === 'running' ? (tab.command ?? tab.label) : tab.label
}

/** The tab's action or a typed command counts as running. */
export function runsCommand(tab: BottomTab): boolean {
  return tab.status === 'running' && (tab.commandActive || tab.command !== null)
}

export function findBottomTab(state: BottomTabsState, tabId: string): BottomTab | undefined {
  return allBottomTabs(state).find((tab) => tab.id === tabId)
}

/** Tab id by action id, for the actions whose command runs in this project's tabs. */
export function runningActionTabs(
  state: BottomTabsState,
  projectId: string | null,
): ReadonlyMap<string, string> {
  const running = new Map<string, string>()
  if (projectId === null) return running
  for (const tab of state.byProject[projectId]?.tabs ?? []) {
    if (tab.actionId !== null && tab.commandActive && tab.status === 'running')
      running.set(tab.actionId, tab.id)
  }
  return running
}

/**
 * Removes one tab. When it was active, the next tab in creation order becomes
 * active, or the previous one when the closed tab was last (spec Behaviour 9).
 */
export function closeBottomTab(state: BottomTabsState, tabId: string): BottomTabsState {
  const projectId = projectIdOf(state, tabId)
  if (projectId === null) {
    return state
  }
  const session = state.byProject[projectId]
  if (session === undefined) {
    return state
  }
  const index = session.tabs.findIndex((tab) => tab.id === tabId)
  const tabs = session.tabs.filter((tab) => tab.id !== tabId)
  let activeId = session.activeId
  if (activeId === tabId) {
    activeId = (tabs[index] ?? tabs[index - 1])?.id ?? null
  }
  return {
    byProject: { ...state.byProject, [projectId]: { tabs, activeId } },
  }
}

export function markBottomTabError(
  state: BottomTabsState,
  tabId: string,
  message: string,
): BottomTabsState {
  return mapTab(state, tabId, (tab) => ({
    ...tab,
    status: 'error',
    errorMessage: message,
    command: null,
  }))
}

export function retryBottomTab(state: BottomTabsState, tabId: string): BottomTabsState {
  return mapTab(state, tabId, (tab) => ({
    ...tab,
    generation: tab.generation + 1,
    status: 'running',
    errorMessage: null,
  }))
}

export function dropBottomProject(state: BottomTabsState, projectId: string): BottomTabsState {
  if (!(projectId in state.byProject)) {
    return state
  }
  const byProject = { ...state.byProject }
  delete byProject[projectId]
  return { byProject }
}

function projectIdOf(state: BottomTabsState, tabId: string): string | null {
  for (const [projectId, session] of Object.entries(state.byProject)) {
    if (session.tabs.some((tab) => tab.id === tabId)) {
      return projectId
    }
  }
  return null
}

function mapTab(
  state: BottomTabsState,
  tabId: string,
  mapper: (tab: BottomTab) => BottomTab,
): BottomTabsState {
  const projectId = projectIdOf(state, tabId)
  if (projectId === null) {
    return state
  }
  const session = state.byProject[projectId]
  if (session === undefined) {
    return state
  }
  return {
    byProject: {
      ...state.byProject,
      [projectId]: {
        ...session,
        tabs: session.tabs.map((tab) => (tab.id === tabId ? mapper(tab) : tab)),
      },
    },
  }
}
