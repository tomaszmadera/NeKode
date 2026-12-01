// Per-project tab-strip session state (center-layout-tabs-actions spec
// Behaviour 3–5): the terminal-chat tab, the project home tab (kind
// `kanban`, a project view present for every selected project, project-home
// spec Behaviour 1) plus the open file tabs in open order, the active tab and the
// previously active tab (close fallback). The session lives for the app
// session only — never persisted across restarts. Held by the tabs store
// (stores/useTabsStore.ts); components stay presentational. The reducers
// here are pure so the tab contract (order, focus-without-reorder, close
// fallback) is testable in isolation. Plugin tabs (plugin-system spec rule
// 21, slot `tab`) open one tab per plugin and close like file tabs.

export type TabId =
  | { kind: 'terminal' }
  | { kind: 'file'; path: string }
  | { kind: 'kanban' }
  | { kind: 'plugin'; pluginId: string }

export const TERMINAL_TAB: TabId = { kind: 'terminal' }

/** The per-project home tab (project-home spec Behaviour 1); the kind keeps its `kanban` id. */
export const KANBAN_TAB: TabId = { kind: 'kanban' }

function fileTab(path: string): TabId {
  return { kind: 'file', path }
}

export interface ProjectTabsSession {
  /** Open file tabs in open order (relative paths, '/'-separated). */
  openFiles: string[]
  /** Open plugin tabs in open order (plugin ids). */
  openPlugins: string[]
  active: TabId
  /** The tab that was active before `active` (close fallback; null when none). */
  previous: TabId | null
}

export function emptyTabsSession(): ProjectTabsSession {
  return { openFiles: [], openPlugins: [], active: TERMINAL_TAB, previous: null }
}

function tabKey(tab: TabId): string {
  if (tab.kind === 'terminal') {
    return 'terminal'
  }
  if (tab.kind === 'kanban') {
    return 'kanban'
  }
  if (tab.kind === 'plugin') {
    return `plugin:${tab.pluginId}`
  }
  return `file:${tab.path}`
}

function sameTab(a: TabId | null, b: TabId | null): boolean {
  return a !== null && b !== null && tabKey(a) === tabKey(b)
}

function tabIsOpen(
  tab: TabId,
  session: Pick<ProjectTabsSession, 'openFiles' | 'openPlugins'>,
): boolean {
  // The terminal-chat and Kanban tabs are always open (Kanban is a project
  // view, never a document); file and plugin tabs live in their open lists.
  if (tab.kind === 'terminal' || tab.kind === 'kanban') {
    return true
  }
  if (tab.kind === 'plugin') {
    return session.openPlugins.includes(tab.pluginId)
  }
  return session.openFiles.includes(tab.path)
}

/**
 * Removes one tab from the open lists. Closing the active tab selects the
 * previously active tab when it is still open, otherwise the terminal-chat
 * tab; closing another tab keeps the selection and drops a stale `previous`.
 */
function closeTab(
  session: ProjectTabsSession,
  closed: TabId,
  lists: Pick<ProjectTabsSession, 'openFiles' | 'openPlugins'>,
): ProjectTabsSession {
  if (sameTab(session.active, closed)) {
    const fallback =
      session.previous !== null && tabIsOpen(session.previous, lists)
        ? session.previous
        : TERMINAL_TAB
    return { ...lists, active: fallback, previous: null }
  }
  return {
    ...lists,
    active: session.active,
    previous: sameTab(session.previous, closed) ? null : session.previous,
  }
}

/** Activate a tab, remembering the previously active tab (Behaviour 4). */
export function activateTab(session: ProjectTabsSession, tab: TabId): ProjectTabsSession {
  if (sameTab(session.active, tab)) {
    return session
  }
  return { ...session, active: tab, previous: session.active }
}

/**
 * Open a file tab (appended in open order) or focus the already open one —
 * a file never has two tabs and focusing never reorders the strip
 * (Behaviour 3).
 */
export function openFileTab(session: ProjectTabsSession, path: string): ProjectTabsSession {
  const openFiles = session.openFiles.includes(path)
    ? session.openFiles
    : [...session.openFiles, path]
  return activateTab({ ...session, openFiles }, fileTab(path))
}

/**
 * Close a file tab without confirmation (Behaviour 4). Closing the active tab
 * selects the previously active tab when it is still open, otherwise the
 * terminal-chat tab. Closing a non-active tab keeps the selection (and drops a
 * stale `previous` pointing at the closed tab).
 */
export function closeFileTab(session: ProjectTabsSession, path: string): ProjectTabsSession {
  if (!session.openFiles.includes(path)) {
    return session
  }
  const openFiles = session.openFiles.filter((item) => item !== path)
  return closeTab(session, fileTab(path), { openFiles, openPlugins: session.openPlugins })
}

/** Open a plugin's tab or focus the open one: one tab per plugin (plugin-system rule 21). */
export function openPluginTab(session: ProjectTabsSession, pluginId: string): ProjectTabsSession {
  const openPlugins = session.openPlugins.includes(pluginId)
    ? session.openPlugins
    : [...session.openPlugins, pluginId]
  return activateTab({ ...session, openPlugins }, { kind: 'plugin', pluginId })
}

/** Close a plugin tab with the same fallback as a file tab. */
export function closePluginTab(session: ProjectTabsSession, pluginId: string): ProjectTabsSession {
  if (!session.openPlugins.includes(pluginId)) {
    return session
  }
  const openPlugins = session.openPlugins.filter((item) => item !== pluginId)
  return closeTab(
    session,
    { kind: 'plugin', pluginId },
    { openFiles: session.openFiles, openPlugins },
  )
}

/**
 * Leaves the active tab when it is this plugin's tab, with the close
 * fallback, and keeps the tab open: a project `Off` override hides plugin
 * tabs without closing them (plugin-system spec rules 21, 23).
 */
export function leavePluginTab(session: ProjectTabsSession, pluginId: string): ProjectTabsSession {
  const tab: TabId = { kind: 'plugin', pluginId }
  if (!sameTab(session.active, tab)) {
    return session
  }
  return closeTab(session, tab, { openFiles: session.openFiles, openPlugins: session.openPlugins })
}

/**
 * Closes the tabs of plugins that are no longer shown in the `tab` slot
 * (disabled, or `Display in` changed). Returns the same session when every
 * open plugin tab stays.
 */
export function retainPluginTabs(
  session: ProjectTabsSession,
  pluginIds: readonly string[],
): ProjectTabsSession {
  return session.openPlugins.filter((id) => !pluginIds.includes(id)).reduce(closePluginTab, session)
}
