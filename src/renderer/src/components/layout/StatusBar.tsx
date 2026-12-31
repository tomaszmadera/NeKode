import { shortenHomePath } from '@shared/home-path'
import type { AppApi, GitStatus, GitWorktreeStatus, ProjectInfo } from '@shared/ipc-contract'
import { emptyGitWorktree } from '@shared/ipc-contract'
import { parseAppErrorPayload } from '@shared/ipc-error'
import { projectEnvironment } from '@shared/project-environment'
import type React from 'react'
import { useEffect, useRef, useState } from 'react'
import { cn } from '../../lib/cn'
import { Icon } from '../../lib/icons'
import { TEST_ID } from '../../lib/test-ids'
import { BASE_THEME_ID, nextThemeId, THEMES, type ThemeId } from '../../lib/theme'
import './StatusBar.css'

// Status bar at the very bottom of the window (UX-UI §14): the project
// context relocated from the removed center context header — project name,
// visually truncated path (full on hover), runtime badges with `+N` collapse
// (UX-UI §15) and Git branch + worktree status in the §16 forms with hover
// details. With no active project the project section is empty and the bar
// itself stays. A git failure degrades to "no git" (no branch, neutral
// status) instead of failing the workspace (spec Errors / Edge cases).

/** Git status polling for a project on this machine. */
export const STATUS_BAR_GIT_LOCAL_REFRESH_INTERVAL_MS = 3_000
/** Git status polling for an SSH or WSL project, where each read costs a remote round trip. */
export const STATUS_BAR_GIT_REMOTE_REFRESH_INTERVAL_MS = 10_000

/** Polling interval for a project path: local paths poll faster than SSH and WSL ones. */
export function gitRefreshIntervalMs(projectPath: string): number {
  return projectEnvironment(projectPath).kind === 'local'
    ? STATUS_BAR_GIT_LOCAL_REFRESH_INTERVAL_MS
    : STATUS_BAR_GIT_REMOTE_REFRESH_INTERVAL_MS
}

export interface StatusBarProps {
  app: AppApi
  /** The active workspace project (Files-mode project, else the selected one). */
  project: ProjectInfo | null
  /** Optional external refresh trigger / version nonce. */
  refreshTrigger?: unknown
  /** Active theme ID. */
  theme?: ThemeId
  /** Whether the quick theme switcher in the status bar is enabled. */
  quickThemeSwitch?: boolean
  /** Callback when the user switches theme from the status bar. */
  onThemeChange?: (theme: ThemeId) => void
  /** Whether the bottom panel (terminal) is currently open. */
  bottomOpen?: boolean
  /** Callback to toggle opening and closing the bottom terminal. */
  /** `byMouse` is false when the button is pressed from the keyboard. */
  onToggleBottom?: (byMouse: boolean) => void
  /** Whether the left panel is shown. */
  leftOpen?: boolean
  /** Whether the right panel is shown. */
  rightOpen?: boolean
  /** Whether the right-panel toggle accepts input. */
  rightToggleEnabled?: boolean
  /** Shows or hides the left panel without changing the layout mode. */
  onToggleLeft?: () => void
  /** Shows or hides the right panel. */
  onToggleRight?: () => void
  /**
   * Screenshot failure notice (window-screenshot-terminal-clipboard Errors).
   * Without it the Screenshot button is not shown.
   */
  onScreenshotError?: (message: string) => void
  /**
   * Notification bell (with its popover) rendered last in the right-side
   * icon row, after Screenshot, the terminal toggle and the panel toggles.
   * Without it the icon row may still render for the other icons.
   */
  notificationCenter?: React.ReactNode
}

/** How long the Screenshot button shows `Copied` after a capture (spec Behaviour 3). */
export const SCREENSHOT_CONFIRM_MS = 1_500

const NEWLINE = String.fromCharCode(10)

/** Runtime badges show at most three labels; the rest collapse to `+N` (§15). */
export const MAX_RUNTIME_BADGES = 3

/** The stored runtime label is a comma-separated label list (UX-UI §15). */
export function runtimeLabels(runtimeLabel: string | null): string[] {
  if (runtimeLabel === null) {
    return []
  }
  return runtimeLabel
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item.length > 0)
}

function changeCountText(changes: number): string {
  return changes === 1 ? '1 change' : `${changes} changes`
}

/** Worktree status form (UX-UI §16): `✓ clean`, `● N changes`, `! N conflicts`. */
export function gitStatusText(worktree: GitWorktreeStatus): string {
  if (worktree.conflicts > 0) {
    return worktree.conflicts === 1 ? '! 1 conflict' : `! ${worktree.conflicts} conflicts`
  }
  const changes = worktree.modified + worktree.added + worktree.deleted + worktree.untracked
  return changes > 0 ? `● ${changeCountText(changes)}` : '✓ clean'
}

/** Hover details table (UX-UI §16): one `Label value` row per category. */
export function gitHoverDetails(worktree: GitWorktreeStatus): string {
  const rows: Array<[string, number]> = [
    ['Modified', worktree.modified],
    ['Added', worktree.added],
    ['Deleted', worktree.deleted],
    ['Untracked', worktree.untracked],
    ['Conflicts', worktree.conflicts],
    ['Ahead', worktree.ahead],
    ['Behind', worktree.behind],
  ]
  return rows.map(([label, value]) => `${label.padEnd(12)}${value}`).join(NEWLINE)
}

export function StatusBar({
  app,
  project,
  refreshTrigger,
  theme,
  quickThemeSwitch = false,
  onThemeChange,
  bottomOpen = false,
  onToggleBottom,
  leftOpen = true,
  rightOpen = true,
  rightToggleEnabled = true,
  onToggleLeft,
  onToggleRight,
  onScreenshotError,
  notificationCenter,
}: StatusBarProps): React.JSX.Element {
  const [gitStatus, setGitStatus] = useState<GitStatus | null>(null)
  const [gitRefreshing, setGitRefreshing] = useState(false)
  const requestGitRefresh = useRef<((source: 'manual' | 'external') => void) | null>(null)

  const projectId = project?.id ?? null
  const refreshIntervalMs =
    project === null
      ? STATUS_BAR_GIT_REMOTE_REFRESH_INTERVAL_MS
      : gitRefreshIntervalMs(project.path)
  const previousRefresh = useRef({ projectId, refreshTrigger })

  useEffect(() => {
    if (projectId === null) {
      setGitStatus(null)
      return
    }
    let cancelled = false
    let inFlight = false
    let externalRefreshPending = false

    const fetchStatus = (source: 'automatic' | 'manual' | 'external' = 'automatic') => {
      if (source === 'manual') {
        setGitRefreshing(true)
      }
      if (inFlight) {
        // A file refresh needs a fresh read even if the current read predates it.
        if (source === 'external') {
          externalRefreshPending = true
        }
        return
      }
      inFlight = true
      void app.git
        .getStatus(projectId)
        .then((status) => {
          if (!cancelled) {
            setGitStatus(status)
          }
        })
        .catch(() => {
          // Spec Errors: a git failure degrades to the "no git" state.
          if (!cancelled) {
            setGitStatus({ branch: null, dirty: false, worktree: emptyGitWorktree() })
          }
        })
        .finally(() => {
          if (cancelled) {
            return
          }
          inFlight = false
          setGitRefreshing(false)
          if (externalRefreshPending) {
            externalRefreshPending = false
            fetchStatus()
          }
        })
    }

    requestGitRefresh.current = fetchStatus
    fetchStatus()

    const onFocus = () => {
      fetchStatus()
    }
    window.addEventListener('focus', onFocus)

    const interval = setInterval(() => {
      if (typeof document === 'undefined' || document.visibilityState === 'visible') {
        fetchStatus()
      }
    }, refreshIntervalMs)

    return () => {
      cancelled = true
      requestGitRefresh.current = null
      setGitRefreshing(false)
      window.removeEventListener('focus', onFocus)
      clearInterval(interval)
    }
  }, [app, projectId, refreshIntervalMs])

  useEffect(() => {
    const previous = previousRefresh.current
    previousRefresh.current = { projectId, refreshTrigger }
    if (previous.projectId === projectId && !Object.is(previous.refreshTrigger, refreshTrigger)) {
      requestGitRefresh.current?.('external')
    }
  }, [projectId, refreshTrigger])

  const screenshotShown = onScreenshotError !== undefined
  const themeShown = Boolean(quickThemeSwitch && onThemeChange && theme)
  const panelTogglesShown = onToggleLeft !== undefined && onToggleRight !== undefined
  const labels = runtimeLabels(project?.runtimeLabel ?? null)
  const visibleLabels = labels.slice(0, MAX_RUNTIME_BADGES)
  const hiddenLabels = labels.slice(MAX_RUNTIME_BADGES)

  return (
    <footer
      className="nk-status-bar flex h-7 shrink-0 items-center gap-3 border-t border-edge bg-panel px-3 text-xs"
      data-testid={TEST_ID.statusBar}
      data-slide-state={project !== null ? 'open' : 'closed'}
      data-panel-visible={project !== null ? 'true' : 'false'}
    >
      {project !== null ? (
        <>
          <span
            className="nk-status-project shrink-0 font-medium text-ink"
            data-testid={TEST_ID.statusProjectName}
          >
            {project.name}
          </span>
          <span
            className="nk-status-path status-bar-section min-w-0 truncate font-mono text-ink-muted"
            data-testid={TEST_ID.statusProjectPath}
            title={project.path}
          >
            {shortenHomePath(project.path, app.homeDir, app.platform)}
          </span>
          {visibleLabels.length > 0 ? (
            <span
              className="status-bar-section flex shrink-0 items-center gap-1"
              data-testid={TEST_ID.statusRuntimes}
            >
              {visibleLabels.map((label) => (
                <span key={label} className="rounded bg-highlight px-1.5 py-0.5 text-ink-secondary">
                  {label}
                </span>
              ))}
              {hiddenLabels.length > 0 ? (
                <span
                  className="rounded bg-highlight px-1.5 py-0.5 text-ink-muted"
                  data-testid={TEST_ID.statusRuntimeMore}
                  title={hiddenLabels.join(', ')}
                >
                  {`+${hiddenLabels.length}`}
                </span>
              ) : null}
            </span>
          ) : null}
          <GitSection
            midnight={theme === 'nekode-midnight'}
            status={gitStatus}
            refreshing={gitRefreshing}
            onRefresh={() => requestGitRefresh.current?.('manual')}
          />
        </>
      ) : null}
      {quickThemeSwitch && onThemeChange && theme ? (
        <ThemeSwitchSection theme={theme} onThemeChange={onThemeChange} />
      ) : null}
      {/* One contiguous icon row on the right; Screenshot leads it (user
          decision 2026-12-12), so it sits flush with the toggles. The
          notification bell closes the row. */}
      {screenshotShown || panelTogglesShown || onToggleBottom || notificationCenter ? (
        <div
          className={cn('nk-status-tools flex shrink-0 items-center', !themeShown && 'ml-auto')}
          data-testid={TEST_ID.statusIconRow}
        >
          {screenshotShown ? <ScreenshotButton app={app} onError={onScreenshotError} /> : null}
          {onToggleBottom ? (
            <TerminalToggleSection
              open={bottomOpen}
              onToggle={onToggleBottom}
              hasLeadingRightItem
            />
          ) : null}
          {panelTogglesShown ? (
            <>
              <PanelToggleButton
                open={leftOpen}
                enabled
                testId={TEST_ID.statusLeftToggle}
                icon={Icon.panelLeft}
                showLabel="Show left panel"
                hideLabel="Hide left panel"
                shortcut="Ctrl+B"
                onToggle={onToggleLeft}
              />
              <PanelToggleButton
                open={rightOpen}
                enabled={rightToggleEnabled}
                testId={TEST_ID.statusRightToggle}
                icon={Icon.panelRight}
                showLabel="Show right panel"
                hideLabel="Hide right panel"
                shortcut="Ctrl+Alt+B"
                onToggle={onToggleRight}
              />
            </>
          ) : null}
          {notificationCenter}
        </div>
      ) : null}
    </footer>
  )
}

/**
 * Copies an image of the window to the clipboard (window-screenshot-terminal-
 * clipboard Behaviour 1-3): one capture at a time, a short `Copied`
 * confirmation, failures through the shell notice.
 */
function ScreenshotButton({
  app,
  onError,
}: {
  app: AppApi
  onError: (message: string) => void
}): React.JSX.Element {
  const [phase, setPhase] = useState<'idle' | 'busy' | 'copied'>('idle')
  const busyRef = useRef(false)
  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])
  useEffect(() => {
    if (phase !== 'copied') return
    const timer = window.setTimeout(() => setPhase('idle'), SCREENSHOT_CONFIRM_MS)
    return () => window.clearTimeout(timer)
  }, [phase])

  function capture(): void {
    if (busyRef.current) return
    busyRef.current = true
    setPhase('busy')
    app.window
      .copyScreenshot()
      .then(
        () => {
          if (mountedRef.current) setPhase('copied')
        },
        (error: unknown) => {
          if (!mountedRef.current) return
          setPhase('idle')
          onError(parseAppErrorPayload(error)?.message ?? 'Failed to copy the window screenshot.')
        },
      )
      .finally(() => {
        busyRef.current = false
      })
  }

  const copied = phase === 'copied'
  return (
    <button
      type="button"
      className={cn(
        'flex h-5 min-w-5 shrink-0 cursor-pointer select-none items-center justify-center gap-1 rounded transition-colors focus-visible:outline focus-visible:outline-info',
        copied && 'px-1',
        copied ? 'text-ink' : 'text-ink-muted hover:bg-highlight hover:text-ink',
      )}
      data-testid={TEST_ID.statusScreenshot}
      aria-label="Copy window screenshot"
      aria-busy={phase === 'busy'}
      title="Copy window screenshot"
      onClick={capture}
    >
      <Icon.screenshot size={13} aria-hidden />
      {copied ? (
        <span role="status" className="text-xs">
          Copied
        </span>
      ) : null}
    </button>
  )
}

function PanelToggleButton({
  open,
  enabled,
  testId,
  icon: Glyph,
  showLabel,
  hideLabel,
  shortcut,
  onToggle,
}: {
  open: boolean
  enabled: boolean
  testId: string
  icon: typeof Icon.panelLeft
  showLabel: string
  hideLabel: string
  shortcut?: string
  onToggle: () => void
}): React.JSX.Element {
  const label = open ? hideLabel : showLabel
  const title = shortcut ? `${label} (${shortcut})` : label
  return (
    <button
      type="button"
      className={cn(
        'flex h-5 w-5 shrink-0 select-none items-center justify-center rounded transition-colors focus-visible:outline focus-visible:outline-info',
        enabled ? 'cursor-pointer' : 'cursor-default opacity-40',
        open ? 'bg-highlight text-ink' : 'text-ink-muted hover:bg-highlight hover:text-ink',
      )}
      data-testid={testId}
      aria-label={label}
      aria-pressed={open}
      title={title}
      disabled={!enabled}
      onClick={() => {
        if (enabled) {
          onToggle()
        }
      }}
    >
      <Glyph size={13} aria-hidden />
    </button>
  )
}

function TerminalToggleSection({
  open,
  onToggle,
  hasLeadingRightItem,
}: {
  open: boolean
  onToggle: (byMouse: boolean) => void
  hasLeadingRightItem: boolean
}): React.JSX.Element {
  return (
    <button
      type="button"
      className={cn(
        'status-bar-terminal-toggle flex h-5 w-5 shrink-0 cursor-pointer select-none items-center justify-center rounded transition-colors focus-visible:outline focus-visible:outline-info',
        !hasLeadingRightItem && 'ml-auto',
        open ? 'bg-highlight text-ink' : 'text-ink-muted hover:bg-highlight hover:text-ink',
      )}
      data-testid={TEST_ID.statusTerminalToggle}
      aria-label={open ? 'Close bottom terminal' : 'Open bottom terminal'}
      aria-pressed={open}
      title={open ? 'Close bottom terminal (Ctrl+`)' : 'Open bottom terminal (Ctrl+`)'}
      onClick={(event) => onToggle(event.detail > 0)}
    >
      <Icon.terminal size={13} aria-hidden />
    </button>
  )
}

function ThemeSwitchSection({
  theme,
  onThemeChange,
}: {
  theme: ThemeId
  onThemeChange: (theme: ThemeId) => void
}): React.JSX.Element {
  const currentTheme = THEMES[theme] ?? THEMES[BASE_THEME_ID]
  const next = nextThemeId(theme)
  const nextLabel = THEMES[next]?.label ?? next
  // With one theme on offer the button only names it.
  const hasNext = next !== theme

  return (
    <button
      type="button"
      className={cn(
        'status-bar-theme-switcher ml-auto flex shrink-0 cursor-pointer select-none items-center gap-1.5 rounded border border-edge bg-button px-2 py-0.5 text-xs text-ink transition-colors hover:bg-button-hover hover:text-ink focus-visible:outline focus-visible:outline-info',
      )}
      data-testid={TEST_ID.statusThemeSwitcher}
      aria-label={
        hasNext
          ? `Current theme: ${currentTheme.label}. Click to switch to ${nextLabel}`
          : `Current theme: ${currentTheme.label}. No other themes yet`
      }
      title={
        hasNext
          ? `Current theme: ${currentTheme.label} (click to switch to ${nextLabel})`
          : `Current theme: ${currentTheme.label} (no other themes yet)`
      }
      onClick={() => {
        if (hasNext) onThemeChange(next)
      }}
    >
      <Icon.theme size={12} aria-hidden className="text-ink-secondary" />
      <span className="font-medium">{currentTheme.label}</span>
    </button>
  )
}

const GIT_REFRESH_HINT = 'Click to refresh'

/** The worktree status doubles as the manual Git refresh control. */
function GitRefreshButton({
  className,
  testId,
  label,
  title,
  refreshing,
  onRefresh,
  children,
}: {
  className: string
  testId: string
  label: string
  title: string
  refreshing: boolean
  onRefresh: () => void
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <button
      type="button"
      className={cn(
        'flex shrink-0 cursor-pointer select-none items-center gap-1 rounded transition-colors hover:bg-highlight focus-visible:outline focus-visible:outline-info',
        className,
      )}
      data-testid={testId}
      aria-label={label}
      aria-busy={refreshing}
      title={title}
      onClick={onRefresh}
    >
      {children}
      <Icon.retry
        size={10}
        aria-hidden
        className={cn('nk-git-refresh-icon text-ink-muted', refreshing && 'animate-spin')}
      />
    </button>
  )
}

function GitSection({
  midnight,
  status,
  refreshing,
  onRefresh,
}: {
  midnight: boolean
  status: GitStatus | null
  refreshing: boolean
  onRefresh: () => void
}): React.JSX.Element | null {
  if (status === null) {
    return null
  }
  if (status.branch === null) {
    // Degraded "no git" state (not a repository, git missing, any failure):
    // no branch, neutral status — never an error banner.
    // The section divider stays on a wrapper so the hover fill covers only
    // the button, not the divider padding.
    return (
      <span className="status-bar-section flex shrink-0 items-center">
        <GitRefreshButton
          className="px-1 text-ink-disabled"
          testId={TEST_ID.statusGitNone}
          label="No git. Refresh Git status"
          title={GIT_REFRESH_HINT}
          refreshing={refreshing}
          onRefresh={onRefresh}
        >
          no git
        </GitRefreshButton>
      </span>
    )
  }
  const { worktree } = status
  const changes = worktree.modified + worktree.added + worktree.deleted + worktree.untracked
  const hasConflicts = worktree.conflicts > 0
  const statusColor = hasConflicts ? 'text-error' : changes > 0 ? 'text-warning' : 'text-success'
  const statusText = gitStatusText(worktree)
  let content: React.ReactNode = statusText
  if (midnight && !hasConflicts) {
    content =
      changes > 0 ? (
        <>
          <span aria-hidden>●</span> {changeCountText(changes)}
        </>
      ) : (
        <>
          <Icon.checkSmall size={12} aria-hidden />
          clean
        </>
      )
  }
  return (
    <>
      <span
        className="nk-status-branch status-bar-section flex shrink-0 items-center gap-1 font-mono text-ink-secondary"
        data-testid={TEST_ID.statusGitBranch}
      >
        <Icon.git size={12} aria-hidden />
        {status.branch}
      </span>
      <GitRefreshButton
        className={cn('nk-git-status px-1', statusColor)}
        testId={TEST_ID.statusGitStatus}
        label={`${statusText}. Refresh Git status`}
        title={`${gitHoverDetails(status.worktree)}${NEWLINE}${NEWLINE}${GIT_REFRESH_HINT}`}
        refreshing={refreshing}
        onRefresh={onRefresh}
      >
        {content}
      </GitRefreshButton>
    </>
  )
}
