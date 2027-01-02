import type { ChatInfo, SessionStatus, SessionTaskProgress } from '@shared/ipc-contract'
import { type ProjectEnvironment, sshEnvironmentTarget } from '@shared/project-environment'
import { type SshTarget, sshDestination, sshTargetName } from '@shared/ssh-target'
import type React from 'react'
import { Fragment, useEffect, useLayoutEffect, useRef } from 'react'
import { getSessionAppName } from '../../lib/agent-colors'
import { contextLevel, describeContextTokens, formatContextTokens } from '../../lib/context-meter'
import { Icon } from '../../lib/icons'
import { projectColorCss } from '../../lib/project-avatar'
import {
  DEFAULT_SSH_TILE_TEMPLATE,
  renderSshTileTemplate,
  usesReportedCwd,
} from '../../lib/ssh-tile-template'
import { testIdFor } from '../../lib/test-ids'

function getEnvironmentBadge(
  environment: ProjectEnvironment | undefined,
): { label: 'SSH' | 'WSL'; title: string } | null {
  if (environment === undefined) return null
  if (environment.kind === 'ssh') {
    return { label: 'SSH', title: `SSH: ${sshEnvironmentTarget(environment.target)}` }
  }
  if (environment.kind === 'wsl') {
    return { label: 'WSL', title: `WSL: ${environment.distribution}` }
  }
  return null
}

/**
 * Registration names a project after the last segment of its path, but one
 * opened in the home folder `[user@]host`. A folder named like its host
 * therefore proves no home project.
 */
function isSshHomeProject(projectName: string, target: SshTarget): boolean {
  return projectName === sshDestination(target) && projectName !== sshTargetName(target)
}

/** Connection and project of a Sessions view tile, in the order the tile shows them. */
function describePlace(
  projectName: string,
  environment: ProjectEnvironment | undefined,
  sshHome: boolean,
): string[] {
  if (environment?.kind === 'ssh') {
    const connection = `SSH ${sshDestination(environment.target)}`
    // A home project carries the name of its connection.
    return sshHome ? [connection] : [connection, projectName]
  }
  return environment?.kind === 'wsl' ? ['WSL', projectName] : [projectName]
}

function openFolder(environment: ProjectEnvironment | undefined, sshHome: boolean): string | null {
  if (environment?.kind === 'ssh') return sshHome ? '~' : environment.target.path
  return environment?.kind === 'wsl' ? environment.linuxPath : null
}

export function hasModifier(event: React.KeyboardEvent): boolean {
  return event.ctrlKey || event.altKey || event.metaKey || event.shiftKey
}

/** State shown on a tile. `failed` (no terminal started) exists only in the renderer. */
export type SessionTileStatus = SessionStatus | 'failed'

export const SESSION_STATUS_CONFIG: Record<SessionTileStatus, { label: string; color: string }> = {
  running: { label: 'running', color: 'var(--color-success)' },
  waiting: { label: 'waiting for input', color: 'var(--color-warning)' },
  idle: { label: 'idle', color: 'var(--color-ink-muted)' },
  failed: { label: 'did not start', color: 'var(--color-error)' },
}

/** State mark: the shape follows `data-status`, the color comes from the state. */
export function SessionStateMark({
  status,
  testId,
}: {
  status: SessionTileStatus
  testId?: string
}): React.JSX.Element {
  return (
    <span
      aria-hidden="true"
      className="nk-session-status"
      data-testid={testId}
      data-status={status}
      style={
        { '--session-status-color': SESSION_STATUS_CONFIG[status].color } as React.CSSProperties
      }
    />
  )
}

/**
 * Whether focus can be restored inside `container` without taking it from
 * where the user moved it (spec session-titles Behaviour 8): focus is on
 * nothing (the disabled or unmounted field dropped it) or already inside.
 */
function focusIsFreeFor(container: HTMLElement | null): boolean {
  const active = document.activeElement
  return active === null || active === document.body || (container?.contains(active) ?? false)
}

/** Inline rename editor state for one tile (spec session-titles Behaviour 8). */
export interface SessionTileRename {
  initialValue: string
  error: string | null
  busy: boolean
  onSubmit: (value: string) => void
  onCancel: () => void
}

interface SessionTileProps {
  chat: ChatInfo
  label: string
  /**
   * Label sources that are not the label itself (spec session-titles
   * Behaviour 2): the task hint joins the accessible name and hover text,
   * the terminal-title hint joins the hover text.
   */
  taskHint?: string
  terminalHint?: string
  /** Present while the tile shows the rename editor instead of its button. */
  rename?: SessionTileRename
  projectName: string
  projectColor: string
  environment?: ProjectEnvironment
  /** Second-line template for SSH projects in the Sessions view (spec ssh-session-tile-format). */
  sshTileTemplate?: string
  /** Working directory the chat's shell reported through OSC 7 (spec ssh-session-cwd). */
  reportedCwd?: string
  status: SessionTileStatus
  active: boolean
  /** Sessions view tile: names its project and connection. */
  flat?: boolean
  midnight?: boolean
  /** Set where the list is one Tab stop; the X then leaves the Tab order. */
  rovingTabIndex?: 0 | -1
  task?: SessionTaskProgress
  /**
   * Context tokens in use, read from this chat's own agent transcript. Absent
   * when the transcript is unavailable (shell chats, other agents), which
   * hides the meter instead of showing a guess.
   */
  contextTokens?: number
  attentionMessage?: string | null
  attentionVisible: boolean
  recentOutput: boolean
  menuOpen?: boolean
  onSelect: () => void
  onClose?: () => void
  /** Opens the session menu; the parent view decides whether a tile has one. */
  onOpenContextMenu?: (x: number, y: number) => void
}

function SessionRenameEditor({
  chatId,
  active,
  label,
  rename,
  mark,
  details,
  onFocusLeftChange,
}: {
  chatId: string
  active: boolean
  label: string
  rename: SessionTileRename
  mark: React.ReactNode
  details: React.ReactNode
  /** Whether focus last moved from the field to an element outside it. */
  onFocusLeftChange: (left: boolean) => void
}): React.JSX.Element {
  const inputRef = useRef<HTMLInputElement>(null)
  // Escape and Enter finish the edit before the blur that unmounting causes.
  const finishedRef = useRef(false)

  useLayoutEffect(() => {
    inputRef.current?.focus()
    inputRef.current?.select()
  }, [])

  // Disabling the field while saving drops its focus; a failed save gives it
  // back so Enter and Escape keep working (spec Behaviour 8, Errors), unless
  // the user moved focus elsewhere (a blur-save into the terminal).
  useEffect(() => {
    if (rename.busy || rename.error === null) return
    const input = inputRef.current
    if (input !== null && focusIsFreeFor(input.parentElement)) input.focus()
  }, [rename.busy, rename.error])

  function submit(value: string): void {
    if (rename.busy) return
    rename.onSubmit(value)
  }

  return (
    <div
      aria-current={active ? 'true' : 'false'}
      className="nk-session-tile nk-session-rename"
      data-testid={testIdFor.chatRow(chatId)}
    >
      {mark}
      <div className="nk-session-body">
        <input
          ref={inputRef}
          type="text"
          className="nk-session-rename-input"
          aria-label={`Rename session ${label}`}
          aria-invalid={rename.error !== null}
          aria-describedby={rename.error !== null ? `${chatId}-rename-error` : undefined}
          defaultValue={rename.initialValue}
          disabled={rename.busy}
          data-testid={testIdFor.chatRenameInput(chatId)}
          onKeyDown={(event) => {
            event.stopPropagation()
            if (event.key === 'Enter') {
              event.preventDefault()
              submit(event.currentTarget.value)
            } else if (event.key === 'Escape') {
              event.preventDefault()
              finishedRef.current = true
              rename.onCancel()
            }
          }}
          onFocus={() => onFocusLeftChange(false)}
          onBlur={(event) => {
            if (finishedRef.current) return
            // Reported before submitting: an unchanged value closes the editor,
            // and React commits that close right after this handler, before the
            // browser moves focus (document.activeElement is still body), so
            // the tile must already know not to take focus.
            const next = event.relatedTarget
            if (next instanceof Node && !event.currentTarget.parentElement?.contains(next)) {
              onFocusLeftChange(true)
            }
            submit(event.currentTarget.value)
          }}
        />
        {rename.error !== null ? (
          <span id={`${chatId}-rename-error`} role="alert" className="nk-session-rename-error">
            {rename.error}
          </span>
        ) : null}
        {details}
      </div>
    </div>
  )
}

export function SessionTile({
  chat,
  label,
  taskHint,
  terminalHint,
  rename,
  projectName,
  projectColor,
  environment,
  sshTileTemplate = DEFAULT_SSH_TILE_TEMPLATE,
  reportedCwd,
  status,
  active,
  flat = false,
  midnight = false,
  rovingTabIndex,
  task,
  contextTokens,
  attentionMessage,
  attentionVisible,
  recentOutput,
  menuOpen,
  onSelect,
  onClose,
  onOpenContextMenu,
}: SessionTileProps): React.JSX.Element {
  const buttonRef = useRef<HTMLButtonElement>(null)
  const wrapperRef = useRef<HTMLDivElement>(null)
  const wasRenamingRef = useRef(false)
  // Set when the editor's blur moves focus outside the tile.
  const focusLeftRef = useRef(false)
  // Leaving the editor (save or cancel) returns focus to the tile, unless the
  // user moved focus elsewhere: by the blur itself or meanwhile.
  useEffect(() => {
    const renamingNow = rename !== undefined
    if (renamingNow && !wasRenamingRef.current) focusLeftRef.current = false
    if (
      wasRenamingRef.current &&
      !renamingNow &&
      !focusLeftRef.current &&
      focusIsFreeFor(wrapperRef.current)
    ) {
      buttonRef.current?.focus()
    }
    wasRenamingRef.current = renamingNow
  }, [rename])
  const app = getSessionAppName(chat.agentName)
  const environmentBadge = flat ? getEnvironmentBadge(environment) : null
  const sshTarget = flat && environment?.kind === 'ssh' ? environment.target : null
  const sshHome = sshTarget !== null && isSshHomeProject(projectName, sshTarget)
  // The default template has the tile's own layout; any other keeps the
  // rendering of its segments. A line that renders to nothing keeps its height
  // with one blank text segment (spec ssh-session-tile-format Edge cases).
  const customSegments =
    sshTarget !== null && sshTileTemplate !== DEFAULT_SSH_TILE_TEMPLATE
      ? renderSshTileTemplate(sshTileTemplate, sshTarget, {
          project: projectName,
          app,
          reportedCwd,
        })
      : null
  if (customSegments?.length === 0) customSegments.push({ kind: 'text', text: '\u00a0' })
  // The full reported path as hover text of the template's text (spec
  // ssh-session-cwd Invariant 9); the accessible name stays unchanged.
  const cwdTitle =
    customSegments !== null && reportedCwd !== undefined && usesReportedCwd(sshTileTemplate)
      ? reportedCwd
      : undefined
  const labelWithTask = taskHint === undefined ? label : `${label}, ${taskHint}`
  const identity = chat.agentName ? `${labelWithTask}, ${chat.agentName}` : labelWithTask
  // Failed outranks every other state, so it also hides their hidden texts.
  const showAttention = attentionVisible && status !== 'failed'
  const stateText =
    (status === 'waiting' && showAttention && attentionMessage?.trim()) ||
    SESSION_STATUS_CONFIG[status].label
  // The Sessions view has its own section for hidden sessions, so only a tile
  // under its project needs the sign.
  const showHidden = chat.hidden === true && !flat
  const accessibleName = [
    labelWithTask,
    ...(flat ? describePlace(projectName, environment, sshHome) : []),
    app,
    stateText,
    flat ? openFolder(environment, sshHome) : null,
    showHidden ? 'hidden' : null,
  ]
    .filter(Boolean)
    .join(', ')
  const hoverText =
    terminalHint === undefined ? accessibleName : `${accessibleName}. ${terminalHint}`
  const style = { '--project-color': projectColorCss(projectColor) } as React.CSSProperties

  const mark = (
    <span className="nk-session-leading" aria-hidden="true">
      <SessionStateMark status={status} testId={testIdFor.chatStatusDot(chat.id)} />
    </span>
  )
  const tag =
    environmentBadge !== null ? (
      <span
        className="nk-session-env-badge"
        data-kind={environmentBadge.label}
        title={environmentBadge.title}
      >
        {environmentBadge.label}
      </span>
    ) : null
  const details =
    customSegments !== null ? (
      <span className="nk-session-line nk-session-meta">
        {customSegments.map((segment, index) =>
          segment.kind === 'badge' ? (
            // biome-ignore lint/suspicious/noArrayIndexKey: segments are positional and static per template
            <Fragment key={index}>{tag}</Fragment>
          ) : (
            // biome-ignore lint/suspicious/noArrayIndexKey: segments are positional and static per template
            <span key={index} className="nk-session-folder" title={cwdTitle}>
              {segment.text}
            </span>
          ),
        )}
      </span>
    ) : (
      <>
        <span
          className="nk-session-line nk-session-where"
          style={{ '--session-app-chars': app.length } as React.CSSProperties}
        >
          {tag}
          {flat ? <span className="nk-session-project">{projectName}</span> : null}
          <span className="nk-session-app">{midnight && flat ? <span>{app}</span> : app}</span>
        </span>
        {sshHome ? <span className="nk-session-path">~</span> : null}
      </>
    )

  if (rename !== undefined) {
    return (
      <div ref={wrapperRef} className="nk-session-wrapper" style={style}>
        <SessionRenameEditor
          chatId={chat.id}
          active={active}
          label={label}
          rename={rename}
          mark={mark}
          details={details}
          onFocusLeftChange={(left) => {
            focusLeftRef.current = left
          }}
        />
      </div>
    )
  }

  // TODO(NEKODE-160): ChatInfo has no real last-activity timestamp.
  // The time stays hidden until the session API supplies real telemetry.
  return (
    <div ref={wrapperRef} className="nk-session-wrapper" data-menu-open={menuOpen} style={style}>
      <button
        ref={buttonRef}
        type="button"
        aria-current={active ? 'true' : 'false'}
        aria-label={accessibleName}
        aria-keyshortcuts={onClose === undefined ? undefined : 'Delete'}
        title={hoverText}
        tabIndex={rovingTabIndex}
        data-chat-id={chat.id}
        data-testid={testIdFor.chatRow(chat.id)}
        data-selected={active ? 'true' : 'false'}
        className="nk-session-tile"
        onClick={onSelect}
        onContextMenu={
          onOpenContextMenu === undefined
            ? undefined
            : (event) => {
                event.preventDefault()
                event.stopPropagation()
                onOpenContextMenu(event.clientX, event.clientY)
              }
        }
        onKeyDown={(event) => {
          if (event.key === 'Delete' && onClose !== undefined && !hasModifier(event)) {
            event.preventDefault()
            event.stopPropagation()
            onClose()
            return
          }
          if (
            onOpenContextMenu === undefined ||
            (event.key !== 'ContextMenu' && !(event.key === 'F10' && event.shiftKey))
          ) {
            return
          }
          event.preventDefault()
          event.stopPropagation()
          const rect = event.currentTarget.getBoundingClientRect()
          onOpenContextMenu(rect.left + (midnight ? 24 : 0), rect.bottom + (midnight ? 4 : 0))
        }}
      >
        {mark}
        <span className="nk-session-body">
          <span className="nk-session-line">
            <span className="nk-session-name">{label}</span>
            {showHidden && midnight ? (
              <svg
                width="12"
                height="12"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
                className="nk-session-hidden-icon"
              >
                <path d="M10.7 5.1a10.75 10.75 0 0 1 11.2 6.6 1 1 0 0 1 0 .7 10.75 10.75 0 0 1-1.4 2.5M14.1 14.2a3 3 0 0 1-4.3-4.3M17.5 17.5a10.75 10.75 0 0 1-15.4-5.2 1 1 0 0 1 0-.7 10.75 10.75 0 0 1 4.4-5.1M2 2l20 20" />
              </svg>
            ) : showHidden ? (
              <Icon.hidden size={12} aria-hidden className="nk-session-hidden-icon" />
            ) : null}
            <span className="nk-session-spacer" />
            {task !== undefined ? (
              <span
                role="img"
                data-testid={testIdFor.chatTaskProgress(chat.id)}
                title={`${task.stale ? `Out of date: ${task.staleReason}. ` : ''}Task ${task.taskId}: step ${task.step} of ${task.totalSteps}`}
                aria-label={task.ariaLabel}
                className="nk-session-progress"
                style={{ opacity: task.stale ? 0.5 : undefined }}
              >
                {task.step}/{task.totalSteps}
              </span>
            ) : null}
            {contextTokens !== undefined ? (
              <span
                role="img"
                className="nk-session-context"
                data-level={contextLevel(contextTokens)}
                data-testid={testIdFor.chatContext(chat.id)}
                title={`Context in use: ${describeContextTokens(contextTokens)}. Warning from 160,000, critical from 180,000.`}
                aria-label={`${identity}, context ${describeContextTokens(contextTokens)} in use`}
              >
                {formatContextTokens(contextTokens)}
              </span>
            ) : null}
          </span>
          {details}
        </span>
        {showAttention ? (
          <span
            role="img"
            className="sr-only"
            data-testid={testIdFor.chatAttentionBadge(chat.id)}
            title={attentionMessage ?? 'Needs attention'}
            aria-label={`${identity} needs attention`}
          />
        ) : null}
        {recentOutput && !showAttention && status !== 'failed' ? (
          <span
            role="img"
            className="sr-only"
            data-testid={testIdFor.chatActivity(chat.id)}
            aria-label={`${identity}: recent terminal output`}
            title="Recent terminal output. This is not agent status; silence does not mean completion."
          />
        ) : null}
      </button>
      {onClose ? (
        <button
          type="button"
          className="nk-chat-close nk-icon-btn"
          title="Close session (Delete)"
          tabIndex={rovingTabIndex === undefined ? undefined : -1}
          data-testid={testIdFor.chatClose(chat.id)}
          aria-label={`Close session ${identity}`}
          onClick={onClose}
        >
          {midnight ? (
            <svg width="12" height="12" viewBox="0 0 24 24" aria-hidden="true">
              <path
                d="M5 5l14 14M19 5L5 19"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.4"
                strokeLinecap="round"
              />
            </svg>
          ) : (
            <Icon.close size={12} aria-hidden strokeWidth={1.8} />
          )}
        </button>
      ) : null}
    </div>
  )
}
