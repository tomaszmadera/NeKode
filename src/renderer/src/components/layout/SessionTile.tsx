import type { ChatInfo, SessionStatus, SessionTaskProgress } from '@shared/ipc-contract'
import { type ProjectEnvironment, sshEnvironmentTarget } from '@shared/project-environment'
import type React from 'react'
import { useEffect, useLayoutEffect, useRef } from 'react'
import { formatAgentBadgeLabel, getAgentColor } from '../../lib/agent-colors'
import { contextLevel, describeContextTokens, formatContextTokens } from '../../lib/context-meter'
import { Icon } from '../../lib/icons'
import {
  DEFAULT_SSH_TILE_TEMPLATE,
  renderSshTileTemplate,
  usesReportedCwd,
} from '../../lib/ssh-tile-template'
import { testIdFor } from '../../lib/test-ids'

const ENVIRONMENT_SHELL_PREFIXES = new Set(['ssh', 'wsl'])

export function getChatShellLabel(
  chat: Pick<ChatInfo, 'name' | 'agentName'>,
  environment?: ProjectEnvironment,
): string | null {
  if (chat.agentName) return null
  if (environment?.kind === 'ssh') return null
  const match = /^\[([^\]]+)\]/.exec(chat.name)
  if (match === null) return null
  const label = match[1].trim().toLowerCase()
  if (label.length === 0 || ENVIRONMENT_SHELL_PREFIXES.has(label)) return null
  return label
}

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

export const SESSION_STATUS_CONFIG: Record<SessionStatus, { label: string; color: string }> = {
  running: { label: 'running', color: 'var(--color-success)' },
  waiting: { label: 'waiting for input', color: 'var(--color-warning)' },
  idle: { label: 'idle', color: 'var(--color-ink-muted)' },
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
  folderName: string
  projectColor: string
  initials: string
  environment?: ProjectEnvironment
  /** Second-line template for SSH projects in the flat view (spec ssh-session-tile-format). */
  sshTileTemplate?: string
  /** Working directory the chat's shell reported through OSC 7 (spec ssh-session-cwd). */
  reportedCwd?: string
  status: SessionStatus
  active: boolean
  flat?: boolean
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
  onSelect: () => void
  onClose?: () => void
  /** Opens the session menu; the parent view decides whether a tile has one. */
  onOpenContextMenu?: (x: number, y: number) => void
}

function SessionRenameEditor({
  chatId,
  label,
  rename,
  onFocusLeftChange,
}: {
  chatId: string
  label: string
  rename: SessionTileRename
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
    <div className="nk-session-tile nk-session-rename" data-testid={testIdFor.chatRow(chatId)}>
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
  folderName,
  projectColor,
  initials,
  environment,
  sshTileTemplate = DEFAULT_SSH_TILE_TEMPLATE,
  reportedCwd,
  status,
  active,
  flat = false,
  task,
  contextTokens,
  attentionMessage,
  attentionVisible,
  recentOutput,
  onSelect,
  onClose,
  onOpenContextMenu,
}: SessionTileProps): React.JSX.Element {
  const config = SESSION_STATUS_CONFIG[status]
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
  const shellLabel = getChatShellLabel(chat, environment)
  const environmentBadge = flat ? getEnvironmentBadge(environment) : null
  // An SSH line that renders to nothing keeps its height with one blank text
  // segment (spec ssh-session-tile-format Edge cases).
  const renderedSsh =
    flat && environment?.kind === 'ssh'
      ? renderSshTileTemplate(sshTileTemplate, environment.target, reportedCwd)
      : null
  // The full reported path as hover text of the template's text (spec
  // ssh-session-cwd Invariant 9); the accessible name stays unchanged.
  const cwdTitle =
    renderedSsh !== null && reportedCwd !== undefined && usesReportedCwd(sshTileTemplate)
      ? reportedCwd
      : undefined
  const sshSegments =
    renderedSsh !== null && renderedSsh.length === 0
      ? [{ kind: 'text' as const, text: '\u00a0' }]
      : renderedSsh
  const labelWithTask = taskHint === undefined ? label : `${label}, ${taskHint}`
  const identity = chat.agentName ? `${labelWithTask}, ${chat.agentName}` : labelWithTask
  const accessibleName = `${identity}, ${projectName}, ${config.label}`
  const hoverText =
    terminalHint === undefined ? accessibleName : `${accessibleName}. ${terminalHint}`
  const style = {
    '--session-status-color': config.color,
    '--project-color': projectColor,
    ...(chat.agentName ? { '--agent-color': getAgentColor(chat.agentName) } : {}),
  } as React.CSSProperties

  if (rename !== undefined) {
    return (
      <div ref={wrapperRef} className="nk-session-wrapper" style={style}>
        <SessionRenameEditor
          chatId={chat.id}
          label={label}
          rename={rename}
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
    <div ref={wrapperRef} className="nk-session-wrapper" style={style}>
      <button
        ref={buttonRef}
        type="button"
        aria-current={active ? 'true' : 'false'}
        aria-label={accessibleName}
        title={hoverText}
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
        onKeyDown={
          onOpenContextMenu === undefined
            ? undefined
            : (event) => {
                if (event.key !== 'ContextMenu' && !(event.key === 'F10' && event.shiftKey)) {
                  return
                }
                event.preventDefault()
                event.stopPropagation()
                const rect = event.currentTarget.getBoundingClientRect()
                onOpenContextMenu(rect.left, rect.bottom)
              }
        }
      >
        <span className="nk-session-line">
          <span className="nk-session-leading" aria-hidden="true">
            {flat ? <span className="nk-session-avatar">{initials}</span> : null}
            <span
              className={flat ? 'nk-session-status nk-session-status-badge' : 'nk-session-status'}
              data-testid={testIdFor.chatStatusDot(chat.id)}
              data-status={status}
            />
          </span>
          <span className="nk-session-name">{label}</span>
          {chat.agentName ? (
            <span className="nk-agent-badge">{formatAgentBadgeLabel(chat.agentName)}</span>
          ) : shellLabel !== null ? (
            <span className="nk-session-shell">{shellLabel}</span>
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
        {flat ? (
          <span className="nk-session-line nk-session-meta">
            {sshSegments !== null && environmentBadge !== null ? (
              sshSegments.map((segment, index) =>
                segment.kind === 'badge' ? (
                  // biome-ignore lint/suspicious/noArrayIndexKey: segments are positional and static per template
                  <span key={index} className="nk-session-env-badge" title={environmentBadge.title}>
                    {environmentBadge.label}
                  </span>
                ) : (
                  // biome-ignore lint/suspicious/noArrayIndexKey: segments are positional and static per template
                  <span key={index} className="nk-session-folder" title={cwdTitle}>
                    {segment.text}
                  </span>
                ),
              )
            ) : (
              <>
                <span className="nk-session-folder">{folderName}</span>
                {environmentBadge !== null ? (
                  <span className="nk-session-env-badge" title={environmentBadge.title}>
                    {environmentBadge.label}
                  </span>
                ) : null}
              </>
            )}
          </span>
        ) : null}
        {attentionVisible ? (
          <span
            role="img"
            className="sr-only"
            data-testid={testIdFor.chatAttentionBadge(chat.id)}
            title={attentionMessage ?? 'Needs attention'}
            aria-label={`${identity} needs attention`}
          />
        ) : null}
        {recentOutput && !attentionVisible ? (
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
          data-testid={testIdFor.chatClose(chat.id)}
          aria-label={`Close chat ${identity}`}
          onClick={onClose}
        >
          <Icon.close size={12} aria-hidden strokeWidth={1.8} />
        </button>
      ) : null}
    </div>
  )
}
