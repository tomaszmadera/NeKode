import { useCallback, useState } from 'react'
import type { ActionDrafts, SettingsTabId } from '../../components/actions/ActionSettings'
import {
  createProjectSetupDrafts,
  type ProjectSetupDrafts,
} from '../../components/settings/project-setup-drafts'
import type { SetNotice } from './useWorkspaceRuntime'

/** Project Settings dialog: open state, target project and the tab it opens on. */
export function useProjectSettingsDialog(
  setNotice: SetNotice,
  refreshKanbanBindings: () => Promise<void>,
) {
  const [open, setOpen] = useState(false)
  const [projectId, setProjectId] = useState<string | null>(null)
  // Tab the Project Settings dialog opens on. Only the board's Configure
  // button sets 'kanban'; every other opener names its own tab (the dialog
  // remounts per open, so the initial value is read fresh).
  const [tab, setTab] = useState<SettingsTabId>('shell')

  // Changed action forms outlive the dialog, one per project
  // (center-layout-tabs-actions spec, `project-actions.draft`).
  const [actionDrafts] = useState<ActionDrafts>(() => new Map())
  // The same for the Work items, Work record and Step progress pages.
  const [setupDrafts] = useState<ProjectSetupDrafts>(createProjectSetupDrafts)

  const openProjectSettings = useCallback(
    (targetProjectId: string | null, targetTab: SettingsTabId): void => {
      setProjectId(targetProjectId)
      setTab(targetTab)
      setOpen(true)
    },
    [],
  )

  // Project Settings on the Agents tab. Start and Resume share this opener.
  const openAgentsSettings = useCallback(
    (targetProjectId: string): void => {
      setNotice(null)
      openProjectSettings(targetProjectId, 'agents')
    },
    [openProjectSettings, setNotice],
  )

  // Closing Project Settings re-reads the task-source bindings (project-home
  // spec Behaviour 2): a bind/unbind saved in the dialog then switches the
  // home tab between the list and the welcome without a restart.
  const closeProjectSettings = useCallback((): void => {
    setOpen(false)
    void refreshKanbanBindings()
  }, [refreshKanbanBindings])

  return {
    open,
    projectId,
    tab,
    actionDrafts,
    setupDrafts,
    openProjectSettings,
    openAgentsSettings,
    closeProjectSettings,
  }
}

type AppSettingsTab = 'general' | 'usage' | 'agents' | 'resume' | 'update'

/** App Settings dialog: open state, the page it opens on and the agent-library refresh key. */
export function useAppSettingsDialog() {
  const [open, setOpen] = useState(false)
  const [initialTab, setInitialTab] = useState<AppSettingsTab>('general')
  // Bumped on close so Project Settings re-reads the global agent library.
  const [agentLibraryRefreshKey, setAgentLibraryRefreshKey] = useState(0)

  function openAt(tab: AppSettingsTab): void {
    setInitialTab(tab)
    setOpen(true)
  }

  function closeAppSettings(): void {
    setOpen(false)
    setInitialTab('general')
    setAgentLibraryRefreshKey((current) => current + 1)
  }

  return {
    open,
    initialTab,
    agentLibraryRefreshKey,
    openAppSettings: (options?: { update?: boolean }): void =>
      openAt(options?.update === true ? 'update' : 'general'),
    openUsageSettings: (): void => openAt('usage'),
    openAgentSettings: (): void => openAt('agents'),
    openWorkRecordSources: (): void => openAt('resume'),
    closeAppSettings,
  }
}
