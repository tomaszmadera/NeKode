import { createBottomTabId } from '@shared/bottom-tab-id'
import { NOTIFICATION_MESSAGE_MAX } from '@shared/contracts/notifications-contract'
import type { ActionControl, ActionExecution, TerminalCommandState } from '@shared/ipc-contract'
import { APP_STATE_KEY } from '@shared/ipc-contract'
import { useCallback, useEffect, useRef, useState } from 'react'
import { isBottomPanelChord } from '../../components/terminal/bottom-panel-chord'
import {
  addBottomTab,
  type BottomTab,
  type BottomTabsState,
  bottomTabName,
  closeBottomTab,
  dropBottomProject,
  emptyBottomTabs,
  endBottomTabCommand,
  findBottomTab,
  markBottomTabError,
  retryBottomTab,
  revealBottomTab,
  runsCommand,
  selectBottomTab,
  startBottomTabCommand,
} from '../../components/terminal/bottom-tabs'
import { errorMessage } from '../../lib/app-error-message'
import type { WorkspaceRuntime } from './useWorkspaceRuntime'

/**
 * Pause before each check of an action's command. The first one waits as long,
 * because a shell that still reads its startup files looks idle while the
 * command waits in its input. On Windows every check starts a helper process.
 */
const COMMAND_CHECK_INTERVAL_MS = 5000
/** A typed command that still runs after this pause names its tab (spec Behaviour 20). */
const TYPED_COMMAND_CHECK_MS = 1000
/** Longest wait for the check before a tab with a running command closes (spec Behaviour 9). */
const CLOSE_CHECK_LIMIT_MS = 1000

const STOPPED_SUFFIX = ' stopped: its terminal was closed.'

function stoppedMessage(name: string): string {
  const room = NOTIFICATION_MESSAGE_MAX - STOPPED_SUFFIX.length
  return `${name.length > room ? `${name.slice(0, room - 1)}…` : name}${STOPPED_SUFFIX}`
}

// True when the element can take focus. `display: none` on an ancestor (a
// chat switch, or the chat surface under a file tab) leaves the node
// connected, but focus() does not make it document.activeElement.
function isRenderedElement(element: HTMLElement): boolean {
  if (!element.isConnected) {
    return false
  }
  let current: HTMLElement | null = element
  while (current !== null) {
    if (current.hidden) {
      return false
    }
    const style = window.getComputedStyle(current)
    if (
      style.display === 'none' ||
      style.visibility === 'hidden' ||
      style.visibility === 'collapse'
    ) {
      return false
    }
    current = current.parentElement
  }
  return true
}

/** Bottom auxiliary terminal panel: visibility, per-project tabs and action delivery. */
export function useBottomTerminals(runtime: WorkspaceRuntime) {
  const {
    app,
    setNotice,
    removedProjectIdsRef,
    projectsRef,
    tabProjectIdRef,
    pendingBottomCommandsRef,
    cancelPendingSubmit,
    submitLine,
  } = runtime
  const [bottomOpen, setBottomOpen] = useState(false)
  const [bottomTabs, setBottomTabs] = useState<BottomTabsState>(emptyBottomTabs)
  const bottomOpenRef = useRef(bottomOpen)
  bottomOpenRef.current = bottomOpen
  const bottomOpenTouchedRef = useRef(false)
  const bottomTabsRef = useRef(bottomTabs)
  bottomTabsRef.current = bottomTabs
  const focusBeforeOpenRef = useRef<HTMLElement | null>(null)
  const centerSurfaceRef = useRef<HTMLElement | null>(null)

  // One pending check per tab, for an action's or a typed command.
  const commandChecksRef = useRef(new Map<string, number>())
  useEffect(() => {
    const checks = commandChecksRef.current
    return () => {
      for (const timer of checks.values()) window.clearTimeout(timer)
      checks.clear()
    }
  }, [])

  const readCommandState = useCallback(
    (tabId: string): Promise<TerminalCommandState> =>
      app.terminals.commandState(tabId).catch(() => 'unknown' as const),
    [app],
  )

  /** Asks for the tab's state after a pause; a newer check replaces a pending one. */
  const scheduleCheck = useCallback(
    (
      tabId: string,
      delay: number,
      wanted: () => boolean,
      onState: (state: TerminalCommandState) => void,
    ): void => {
      const checks = commandChecksRef.current
      window.clearTimeout(checks.get(tabId))
      const timer = window.setTimeout(() => {
        if (!wanted()) {
          checks.delete(tabId)
          return
        }
        void readCommandState(tabId).then((state) => {
          // Unmounted, or a newer check owns this tab.
          if (checks.get(tabId) !== timer) return
          checks.delete(tabId)
          onState(state)
        })
      }, delay)
      checks.set(tabId, timer)
    },
    [readCommandState],
  )

  const cancelCheck = useCallback((tabId: string): void => {
    const checks = commandChecksRef.current
    const timer = checks.get(tabId)
    if (timer === undefined) return
    window.clearTimeout(timer)
    checks.delete(tabId)
  }, [])

  // Tabs whose shell was seen idle. A shell behind a wrapper process never is,
  // so its `running` says nothing about a typed command (spec Behaviour 20).
  const idleSeenRef = useRef(new Set<string>())
  /**
   * State of the shell when typing of the current line began.
   * `settled` is true once that read has finished, so Enter can tell a result
   * that arrived before the key from one that can already see the new command.
   */
  const lineStartsRef = useRef(
    new Map<string, { state: Promise<TerminalCommandState>; settled: boolean }>(),
  )

  // Follows a command until its shell is idle again (spec Behaviours 19 and
  // 20). `unknown` and a failed check keep it running; a closed or failed tab
  // ends the checks.
  const watchCommand = useCallback(
    (tabId: string): void => {
      scheduleCheck(
        tabId,
        COMMAND_CHECK_INTERVAL_MS,
        () => {
          const tab = findBottomTab(bottomTabsRef.current, tabId)
          return tab !== undefined && runsCommand(tab)
        },
        (state) => {
          if (state !== 'idle') {
            watchCommand(tabId)
            return
          }
          idleSeenRef.current.add(tabId)
          setBottomTabs((previous) => endBottomTabCommand(previous, tabId))
        },
      )
    },
    [scheduleCheck],
  )

  // First input on a line. A program can have started since the last check
  // (Start-Sleep 3; python), so every line reads the shell now: after Enter
  // the new command would answer too.
  const handleLineStarted = useCallback(
    (tabId: string): void => {
      lineStartsRef.current.delete(tabId)
      const tab = findBottomTab(bottomTabsRef.current, tabId)
      if (tab === undefined || tab.commandActive) return
      const pending: { state: Promise<TerminalCommandState>; settled: boolean } = {
        state: Promise.resolve<TerminalCommandState>('unknown'),
        settled: false,
      }
      // Mark the raw read, not the catch chain. A resolved check finishes on
      // the next microtask; the catch wrapper would be one microtask later
      // and Enter would treat a finished read as still in flight.
      const read = app.terminals.commandState(tabId)
      void read.then(
        () => {
          pending.settled = true
        },
        () => {
          pending.settled = true
        },
      )
      pending.state = read.catch(() => 'unknown' as const)
      lineStartsRef.current.set(tabId, pending)
    },
    [app],
  )

  const checkTypedCommand = useCallback(
    (tabId: string, command: string): void => {
      scheduleCheck(
        tabId,
        TYPED_COMMAND_CHECK_MS,
        () => findBottomTab(bottomTabsRef.current, tabId) !== undefined,
        (state) => {
          if (state === 'idle') idleSeenRef.current.add(tabId)
          if (state !== 'running' || !idleSeenRef.current.has(tabId)) return
          setBottomTabs((previous) => startBottomTabCommand(previous, tabId, command))
          watchCommand(tabId)
        },
      )
    },
    [scheduleCheck, watchCommand],
  )

  // Enter on a typed line: the command names the tab once a check finds it
  // running. A line begun while another command ran is input for that command.
  const handleLineSubmitted = useCallback(
    (tabId: string, command: string): void => {
      const tab = findBottomTab(bottomTabsRef.current, tabId)
      if (tab === undefined || tab.commandActive) return
      const lineStart = lineStartsRef.current.get(tabId)
      lineStartsRef.current.delete(tabId)
      if (lineStart === undefined) {
        checkTypedCommand(tabId, command)
        return
      }
      // One microtask lets an already finished read mark itself settled.
      // A read that is still running can answer only after Enter, so its
      // `running` may be the command just submitted.
      void Promise.resolve().then(() => {
        const finishedBeforeEnter = lineStart.settled
        void lineStart.state.then((state) => {
          if (state !== 'idle') {
            if (!finishedBeforeEnter) {
              const current = findBottomTab(bottomTabsRef.current, tabId)
              if (current !== undefined && current.command === null && !current.commandActive) {
                cancelCheck(tabId)
              }
            }
            return
          }
          idleSeenRef.current.add(tabId)
          setBottomTabs((previous) => endBottomTabCommand(previous, tabId))
          checkTypedCommand(tabId, command)
        })
      })
    },
    [cancelCheck, checkTypedCommand],
  )

  const persistBottomOpen = useCallback(
    (open: boolean): void => {
      void app.state
        .set(APP_STATE_KEY.bottomRegionOpen, open ? '1' : '0')
        .catch((error: unknown) => {
          setNotice(errorMessage(error, 'Failed to save the bottom panel.'))
        })
    },
    [app, setNotice],
  )

  // Startup hydration: a toggle that landed before hydration wins. Missing or
  // invalid open flag stays hidden (spec Behaviour 2). Tabs are not restored.
  const restoreBottomOpen = useCallback((savedBottomOpen: string | null): void => {
    if (!bottomOpenTouchedRef.current) {
      const open = savedBottomOpen === '1'
      bottomOpenRef.current = open
      setBottomOpen(open)
    }
  }, [])

  // Ready callback for bottom-tab terminals: same delivery contract as chat
  // sessions — the command, then one CR (0x0D) after the submit gap.
  const handleBottomSessionReady = useCallback(
    (tabId: string): void => {
      const command = pendingBottomCommandsRef.current[tabId]
      if (command === undefined) {
        void readCommandState(tabId).then((state) => {
          if (state === 'idle') idleSeenRef.current.add(tabId)
        })
        return
      }
      delete pendingBottomCommandsRef.current[tabId]
      submitLine(tabId, command, 'Failed to write the action command.', () =>
        setBottomTabs((previous) => endBottomTabCommand(previous, tabId)),
      )
      watchCommand(tabId)
    },
    [pendingBottomCommandsRef, readCommandState, submitLine, watchCommand],
  )

  const createBottomTab = useCallback(
    async (
      projectId: string,
      options?: { tabId: string; cwd: string; action: ActionControl },
    ): Promise<void> => {
      const tabId = options?.tabId
      const dropStagedCommand = (): void => {
        // An aborted creation leaves a staged bottom-terminal command that can
        // never be delivered (review:4 follow-up); a completed creation keeps
        // it — the tab's ready event consumes it.
        if (tabId !== undefined) {
          delete pendingBottomCommandsRef.current[tabId]
          cancelPendingSubmit(tabId)
        }
      }
      if (removedProjectIdsRef.current.has(projectId)) {
        dropStagedCommand()
        return
      }
      const project = projectsRef.current.find((item) => item.id === projectId)
      if (project === undefined) {
        dropStagedCommand()
        setNotice('Select or add a project before starting a terminal.')
        return
      }
      let label: string
      try {
        // A tab of an action has the action's title (spec Behaviour 16).
        // Otherwise the label resolves the project's stored shell choice (spec
        // project-shell-selection): e.g. "WSL: Ubuntu-24.04" for a WSL-bound
        // project, the platform default name otherwise.
        label = (options?.action.title ?? (await app.terminals.shellName(projectId))).trim()
      } catch (error) {
        if (removedProjectIdsRef.current.has(projectId)) {
          dropStagedCommand()
          return
        }
        dropStagedCommand()
        setNotice(errorMessage(error, 'Failed to start the terminal.'))
        return
      }
      if (removedProjectIdsRef.current.has(projectId)) {
        dropStagedCommand()
        return
      }
      if (label.length === 0) {
        dropStagedCommand()
        setNotice('Failed to start the terminal.')
        return
      }
      const tab: BottomTab = {
        id: options?.tabId ?? createBottomTabId(projectId),
        projectId,
        label,
        cwd: options?.cwd ?? project.path,
        generation: 0,
        status: 'running',
        errorMessage: null,
        actionId: options?.action.id ?? null,
        commandActive: options !== undefined,
        command: null,
        focusRequest: 0,
      }
      setBottomTabs((previous) => {
        if (removedProjectIdsRef.current.has(projectId)) {
          // The tombstone check drops the tab here; its staged command (if a
          // bottom-terminal action staged one) must not survive either.
          if (tabId !== undefined) {
            delete pendingBottomCommandsRef.current[tabId]
            cancelPendingSubmit(tabId)
          }
          return previous
        }
        return addBottomTab(previous, tab)
      })
    },
    [
      app,
      cancelPendingSubmit,
      pendingBottomCommandsRef,
      projectsRef,
      removedProjectIdsRef,
      setNotice,
    ],
  )

  const handleNewBottomTerminal = useCallback((): void => {
    const projectId = tabProjectIdRef.current
    if (projectId === null) {
      setNotice('Select or add a project before starting a terminal.')
      return
    }
    setNotice(null)
    void createBottomTab(projectId)
  }, [createBottomTab, setNotice, tabProjectIdRef])

  // `keepFocus`: a mouse click on the status bar button leaves focus on it
  // (Behaviour 4).
  const hideBottomPanel = useCallback(
    (keepFocus = false): void => {
      bottomOpenTouchedRef.current = true
      bottomOpenRef.current = false
      setBottomOpen(false)
      persistBottomOpen(false)
      const previous = focusBeforeOpenRef.current
      focusBeforeOpenRef.current = null
      if (keepFocus) return
      queueMicrotask(() => {
        if (previous?.isConnected) {
          previous.focus()
        }
        if (
          previous === null ||
          !previous.isConnected ||
          !isRenderedElement(previous) ||
          document.activeElement !== previous
        ) {
          centerSurfaceRef.current?.focus()
        }
      })
    },
    [persistBottomOpen],
  )

  // Opening remembers what held focus, so a later hide restores focus there
  // instead of falling back to the center surface (Behaviour 4).
  const openBottomPanel = useCallback((): void => {
    const active = document.activeElement
    focusBeforeOpenRef.current =
      active instanceof HTMLElement && active !== document.body ? active : null
    bottomOpenTouchedRef.current = true
    bottomOpenRef.current = true
    setBottomOpen(true)
    persistBottomOpen(true)
  }, [persistBottomOpen])

  const showBottomPanel = useCallback((): void => {
    openBottomPanel()
    const projectId = tabProjectIdRef.current
    if (projectId === null) {
      return
    }
    const session = bottomTabsRef.current.byProject[projectId]
    if (session !== undefined && session.tabs.length > 0) {
      return
    }
    void createBottomTab(projectId)
  }, [createBottomTab, openBottomPanel, tabProjectIdRef])

  const showBottomRef = useRef(showBottomPanel)
  const hideBottomRef = useRef(hideBottomPanel)
  showBottomRef.current = showBottomPanel
  hideBottomRef.current = hideBottomPanel

  /** Name of the command that closing this tab stops; null when none runs (spec Behaviour 9). */
  const commandToStop = useCallback(
    async (tabId: string): Promise<string | null> => {
      const tab = findBottomTab(bottomTabsRef.current, tabId)
      if (
        tab === undefined ||
        !runsCommand(tab) ||
        pendingBottomCommandsRef.current[tabId] !== undefined
      ) {
        return null
      }
      const state = await Promise.race([
        readCommandState(tabId),
        new Promise<TerminalCommandState>((resolve) => {
          window.setTimeout(() => resolve('unknown'), CLOSE_CHECK_LIMIT_MS)
        }),
      ])
      return state === 'idle' ? null : bottomTabName(tab)
    },
    [pendingBottomCommandsRef, readCommandState],
  )

  const closingTabsRef = useRef(new Set<string>())
  const handleCloseBottomTab = useCallback(
    (tabId: string, options?: { viaShortcut?: boolean }): void => {
      // A second click while the first one still checks the command.
      if (closingTabsRef.current.has(tabId)) return
      closingTabsRef.current.add(tabId)
      void (async () => {
        const stopped = await commandToStop(tabId)
        // The shell exited by itself during the check.
        if (findBottomTab(bottomTabsRef.current, tabId) === undefined) return
        try {
          await app.terminals.terminate(tabId)
        } catch (error) {
          setNotice(errorMessage(error, 'Failed to close the terminal.'))
          return
        }
        if (stopped !== null) {
          app.notifications
            .show({ kind: 'info', title: 'Bottom terminal', message: stoppedMessage(stopped) })
            .catch((error: unknown) => {
              setNotice(errorMessage(error, 'Failed to show a notification.'))
            })
        }
        // A Ctrl+D close hides the panel when its project has no tabs left to
        // show (spec Behaviour 9, NEKODE-19). The visibleTabs rule of
        // BottomPanel (null project -> no tabs) applies too, so a shortcut
        // close without an active project also hides instead of emptying.
        // Hide runs after the removal below: it closes over the pre-removal
        // tabs, mirrors of the same tick. X-button and shell exits keep
        // Behaviour 9: the panel stays open and empty.
        const viaShortcut = options?.viaShortcut === true
        const projectOfRemoved = Object.entries(bottomTabsRef.current.byProject).find(([, s]) =>
          s.tabs.some((tab) => tab.id === tabId),
        )
        delete pendingBottomCommandsRef.current[tabId]
        cancelPendingSubmit(tabId)
        setBottomTabs((previous) => closeBottomTab(previous, tabId))
        if (viaShortcut) {
          const activeProjectId = tabProjectIdRef.current
          const remainingVisible =
            activeProjectId === null
              ? []
              : (projectOfRemoved?.[1].tabs ?? []).filter(
                  (tab) => tab.projectId === activeProjectId,
                )
          if (remainingVisible.length <= 1) {
            hideBottomRef.current()
          }
        }
      })().finally(() => closingTabsRef.current.delete(tabId))
    },
    [app, cancelPendingSubmit, commandToStop, pendingBottomCommandsRef, setNotice, tabProjectIdRef],
  )

  const handleBottomExit = useCallback(
    (tabId: string): void => {
      // The tab is gone: its staged bottom-terminal command must not linger
      // (review:4 follow-up). A spawn failure keeps the entry — the retry
      // remount fires a fresh ready event that must still deliver it.
      delete pendingBottomCommandsRef.current[tabId]
      cancelPendingSubmit(tabId)
      setBottomTabs((previous) => closeBottomTab(previous, tabId))
      void app.terminals.terminate(tabId).catch(() => undefined)
    },
    [app, cancelPendingSubmit, pendingBottomCommandsRef],
  )

  const handleToggleBottom = useCallback(
    (byMouse: boolean): void => {
      if (bottomOpenRef.current) {
        hideBottomPanel(byMouse)
      } else {
        showBottomPanel()
      }
    },
    [hideBottomPanel, showBottomPanel],
  )

  // Ctrl+` shows or hides the panel, capture phase so it wins over a focused
  // terminal; an open modal dialog swallows the chord.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.repeat || !isBottomPanelChord(event)) {
        return
      }
      event.preventDefault()
      event.stopPropagation()
      if (document.querySelector('[aria-modal="true"]') !== null) {
        return
      }
      if (bottomOpenRef.current) {
        hideBottomRef.current()
      } else {
        showBottomRef.current()
      }
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => {
      window.removeEventListener('keydown', onKeyDown, true)
    }
  }, [])

  // Bottom-terminal delivery (bottom-auxiliary-terminal spec Behaviour 16–18):
  // the execution addresses a brand-new bottom tab id. The panel opens if
  // hidden (plain open: no chord auto-tab, so exactly one new tab lands per
  // execution), the tab is added to the tab-strip project (never a chat,
  // never a selection change), and the command plus CR (0x0D) is written once
  // that tab's shell is ready to take input (handleBottomSessionReady).
  const handleBottomTerminalAction = useCallback(
    (execution: ActionExecution, projectId: string, action: ActionControl): void => {
      const tabId = execution.bottomTabId
      const command = execution.terminalCommand
      const cwd = execution.terminalCwd
      if (tabId === undefined || command === undefined || cwd === undefined) return
      pendingBottomCommandsRef.current[tabId] = command
      if (!bottomOpenRef.current) {
        openBottomPanel()
      }
      void createBottomTab(projectId, { tabId, cwd, action })
    },
    [createBottomTab, openBottomPanel, pendingBottomCommandsRef],
  )

  /** Shows the tab of a running action instead of starting it again (spec Behaviour 19). */
  const revealTab = useCallback(
    (projectId: string, tabId: string): void => {
      if (!bottomOpenRef.current) openBottomPanel()
      setBottomTabs((previous) => revealBottomTab(previous, projectId, tabId))
    },
    [openBottomPanel],
  )

  const selectTab = useCallback((projectId: string, tabId: string): void => {
    setBottomTabs((previous) => selectBottomTab(previous, projectId, tabId))
  }, [])
  const markSpawnError = useCallback((tabId: string, message: string): void => {
    setBottomTabs((previous) => markBottomTabError(previous, tabId, message))
  }, [])
  const retryTab = useCallback((tabId: string): void => {
    setBottomTabs((previous) => retryBottomTab(previous, tabId))
  }, [])

  /** Bottom tab ids of a project, read before its removal awaits. */
  const bottomTabIdsOf = useCallback(
    (projectId: string): string[] =>
      bottomTabsRef.current.byProject[projectId]?.tabs.map((tab) => tab.id) ?? [],
    [],
  )

  // The project removal succeeded: those tabs are gone and their staged
  // bottom-terminal commands can never be delivered (review follow-up: same
  // leak class as the close/exit paths).
  const dropProjectBottomTabs = useCallback(
    (projectId: string, tabIds: readonly string[]): void => {
      for (const tabId of tabIds) {
        delete pendingBottomCommandsRef.current[tabId]
        cancelPendingSubmit(tabId)
      }
      setBottomTabs((previous) => dropBottomProject(previous, projectId))
    },
    [cancelPendingSubmit, pendingBottomCommandsRef],
  )

  return {
    bottomOpen,
    bottomTabs,
    centerSurfaceRef,
    restoreBottomOpen,
    handleBottomSessionReady,
    handleLineStarted,
    handleLineSubmitted,
    handleNewBottomTerminal,
    handleCloseBottomTab,
    handleBottomExit,
    handleToggleBottom,
    handleBottomTerminalAction,
    revealTab,
    selectTab,
    markSpawnError,
    retryTab,
    bottomTabIdsOf,
    dropProjectBottomTabs,
  }
}
