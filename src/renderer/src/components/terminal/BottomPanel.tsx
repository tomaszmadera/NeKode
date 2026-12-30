import type { AppApi } from '@shared/ipc-contract'
import type React from 'react'
import { useCallback, useEffect, useLayoutEffect, useRef } from 'react'
import { BOTTOM_REGION_SIZE } from '../../hooks/useResizableRegion'
import { cn } from '../../lib/cn'
import { Icon } from '../../lib/icons'
import type { TerminalFontFamilies } from '../../lib/terminal-font'
import { TEST_ID, testIdFor } from '../../lib/test-ids'
import { ResizeHandle } from '../layout/ResizeHandle'
import { tabRevealDelta } from '../tabs/TabStrip'
import { type BottomTab, bottomTabName } from './bottom-tabs'
import { ChatTerminal } from './ChatTerminal'

// Full-width auxiliary terminal above the status bar (spec Behaviour 1).
// Every tab view stays mounted while hidden (panel hide, tab switch, project
// switch) so the PTY and xterm scrollback survive. The host owns the tab list.

interface BottomPanelProps {
  onFileLinkError?: (message: string) => void
  app: AppApi
  open: boolean
  height: number
  /** Upper limit in the current window (spec Behaviour 13). */
  maxHeight: number
  activeProjectId: string | null
  tabs: readonly BottomTab[]
  activeTabId: string | null
  onNewTerminal: () => void
  onSelectTab: (tabId: string) => void
  /** X-button close passes no options; a Ctrl+D close passes `viaShortcut`. */
  onCloseTab: (tabId: string, options?: { viaShortcut?: boolean }) => void
  onExit: (tabId: string) => void
  onSpawnError: (tabId: string, message: string) => void
  onRetry: (tabId: string) => void
  /** Opens the Shell page of the active project's settings. */
  onOpenSettings: () => void
  /** Bottom-terminal delivery: the tab's session exists and its shell can take input. */
  onSessionReady: (tabId: string) => void
  onLineStarted: (tabId: string) => void
  onLineSubmitted: (tabId: string, command: string) => void
  onResizeStart: (event: React.PointerEvent<HTMLElement>) => void
  onResizeNudge: (delta: number) => void
  onResizeReset: () => void
  /** Terminal font size (App Settings), applied live to every bottom view. */
  terminalFontFamilies?: TerminalFontFamilies
  terminalFontSize?: number
  terminalCtrlVPaste?: boolean
  terminalCopyAllNormalBuffer?: boolean
}

export function BottomPanel({
  onFileLinkError,
  app,
  open,
  height,
  maxHeight,
  activeProjectId,
  tabs,
  activeTabId,
  onNewTerminal,
  onSelectTab,
  onCloseTab,
  onExit,
  onSpawnError,
  onRetry,
  onOpenSettings,
  onSessionReady,
  onLineStarted,
  onLineSubmitted,
  onResizeStart,
  onResizeNudge,
  onResizeReset,
  terminalFontFamilies,
  terminalFontSize,
  terminalCtrlVPaste,
  terminalCopyAllNormalBuffer,
}: BottomPanelProps): React.JSX.Element {
  const visibleTabs =
    activeProjectId === null ? [] : tabs.filter((tab) => tab.projectId === activeProjectId)

  // The list follows the selected tab (spec Behaviour 21).
  const tabListRef = useRef<HTMLDivElement | null>(null)
  const revealSelectedTab = useCallback((): void => {
    const list = tabListRef.current
    const selected = list?.querySelector('[data-selected="true"]')
    if (list && selected) {
      list.scrollLeft += tabRevealDelta(
        list.getBoundingClientRect(),
        selected.getBoundingClientRect(),
        0,
      )
    }
  }, [])
  const tabsKey = JSON.stringify([open, activeTabId, visibleTabs.map(bottomTabName)])
  // biome-ignore lint/correctness/useExhaustiveDependencies: tabsKey marks when the selected tab can move.
  useLayoutEffect(revealSelectedTab, [tabsKey, revealSelectedTab])
  const hasTabs = visibleTabs.length > 0
  useEffect(() => {
    const list = tabListRef.current
    if (!hasTabs || list === null || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(revealSelectedTab)
    observer.observe(list)
    return () => observer.disconnect()
  }, [hasTabs, revealSelectedTab])

  return (
    <section
      className="flex shrink-0 flex-col border-t border-edge bg-app"
      data-testid={TEST_ID.bottomRegion}
      style={{ display: open ? 'flex' : 'none', height }}
    >
      <ResizeHandle
        axis="y"
        size={height}
        minSize={BOTTOM_REGION_SIZE.min}
        maxSize={maxHeight}
        onResizeStart={onResizeStart}
        onResizeNudge={onResizeNudge}
        onResizeReset={onResizeReset}
        testId={TEST_ID.bottomResizeHandle}
      />
      {/* border-b is the tabs' bottom edge (user decision 2026-10-06). */}
      {hasTabs ? (
        <div className="flex h-8 shrink-0 items-stretch border-b border-edge bg-app px-1 pt-1">
          <div
            ref={tabListRef}
            className="nk-bottom-tabs flex min-w-0 items-stretch overflow-x-auto"
            data-testid={TEST_ID.bottomTabList}
            onWheel={(event) => {
              // A plain mouse wheel moves the list too, as in the tab strip.
              if (event.deltaX === 0 && !event.shiftKey) {
                event.currentTarget.scrollLeft += event.deltaY
              }
            }}
          >
            {visibleTabs.map((tab) => {
              const selected = tab.id === activeTabId
              const name = bottomTabName(tab)
              return (
                <div
                  key={tab.id}
                  className={cn(
                    'flex shrink-0 items-stretch rounded-t-md border-x border-t border-edge transition-colors duration-fast ease-standard',
                    selected ? 'bg-button' : 'bg-tab-inactive',
                  )}
                  data-testid={testIdFor.bottomTab(tab.id)}
                  data-selected={selected ? 'true' : 'false'}
                >
                  <button
                    type="button"
                    className={cn(
                      'max-w-48 truncate px-3 text-xs transition-colors duration-fast ease-standard',
                      selected ? 'text-ink' : 'text-ink-secondary',
                    )}
                    data-selected={selected ? 'true' : 'false'}
                    title={name}
                    onClick={() => onSelectTab(tab.id)}
                  >
                    {name}
                  </button>
                  <button
                    type="button"
                    className="flex items-center px-2 text-ink-muted"
                    aria-label={`Close ${name}`}
                    data-testid={testIdFor.bottomTabClose(tab.id)}
                    onClick={() => onCloseTab(tab.id)}
                  >
                    <Icon.close size={12} aria-hidden />
                  </button>
                </div>
              )
            })}
          </div>
          <button
            type="button"
            className="flex shrink-0 items-center gap-1.5 rounded-t-md px-3 text-xs text-ink-secondary hover:text-ink transition-colors duration-fast ease-standard"
            data-testid={TEST_ID.bottomNewTerminal}
            onClick={onNewTerminal}
          >
            <Icon.terminal size={14} aria-hidden />
            New terminal
          </button>
        </div>
      ) : null}
      <div className="relative min-h-0 flex-1">
        {tabs.map((tab) => {
          const visible = open && tab.id === activeTabId
          return (
            <div
              key={`${tab.id}:${tab.generation}`}
              className="absolute inset-0"
              style={{ display: visible ? 'block' : 'none' }}
              data-testid={testIdFor.bottomTerminal(tab.id)}
            >
              <ChatTerminal
                app={app}
                chatId={tab.id}
                projectId={tab.projectId}
                onFileLinkError={onFileLinkError}
                cwd={tab.cwd}
                visible={visible}
                focused={visible}
                focusRequest={tab.focusRequest}
                terminalFontSize={terminalFontSize}
                terminalFontFamilies={terminalFontFamilies}
                terminalCtrlVPaste={terminalCtrlVPaste}
                terminalCopyAllNormalBuffer={terminalCopyAllNormalBuffer}
                showPrompt={false}
                onExit={() => onExit(tab.id)}
                onClose={(options) => onCloseTab(tab.id, options)}
                onSpawnError={(message) => onSpawnError(tab.id, message)}
                onShellReady={() => onSessionReady(tab.id)}
                onLineStarted={() => onLineStarted(tab.id)}
                onLineSubmitted={(command) => onLineSubmitted(tab.id, command)}
              />
              {tab.status === 'error' && visible ? (
                <div
                  className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-app/80 px-6 text-center"
                  data-testid={TEST_ID.bottomTerminalError}
                  role="alert"
                >
                  <p className="text-sm text-error">
                    {tab.errorMessage ?? 'Failed to start the terminal.'}
                  </p>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      className="h-control rounded-md bg-button px-4 text-xs text-ink hover:bg-button-hover"
                      data-testid={TEST_ID.bottomTerminalRetry}
                      onClick={() => onRetry(tab.id)}
                    >
                      Retry
                    </button>
                    <button
                      type="button"
                      className="h-control rounded-md px-4 text-xs text-ink-secondary hover:bg-highlight hover:text-ink"
                      data-testid={TEST_ID.bottomTerminalSettings}
                      onClick={onOpenSettings}
                    >
                      Project Settings
                    </button>
                  </div>
                </div>
              ) : null}
            </div>
          )
        })}
        {visibleTabs.length === 0 ? (
          <div
            className="flex h-full items-center justify-center"
            data-testid={TEST_ID.bottomEmpty}
          >
            <button
              type="button"
              className="flex h-control items-center gap-1.5 rounded-md bg-button px-4 text-xs text-ink hover:bg-button-hover"
              data-testid={TEST_ID.bottomNewTerminal}
              onClick={onNewTerminal}
            >
              <Icon.terminal size={14} aria-hidden />
              New terminal
            </button>
          </div>
        ) : null}
      </div>
    </section>
  )
}
