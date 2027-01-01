import type { AppApi, ChatInfo, ProjectInfo } from '@shared/ipc-contract'
import type React from 'react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { type UseDictationReturn, useDictation } from '../../hooks/useDictation'
import type { AttentionSettings } from '../../lib/attention-settings'
import { createChatActivity } from '../../lib/chat-activity'
import {
  type ChatAttention,
  clearAttention,
  markAttention,
  pruneAttention,
} from '../../lib/chat-attention'
import { playAttentionChime } from '../../lib/chime'
import { resolveChatLabel } from '../../lib/session-title'
import type { TerminalFontFamilies } from '../../lib/terminal-font'
import { TEST_ID, testIdFor } from '../../lib/test-ids'
import { EMPTY_HELD_LAUNCHES, type HeldLaunch } from '../kanban/held-launch'
import { ChatTerminal } from '../terminal/ChatTerminal'
import type { PromptInjection } from '../terminal/PromptActions'
import { StartNewChatSurface } from './StartNewChatSurface'
import { WelcomeSurface } from './WelcomeSurface'

// Chat workspace (UX-UI §17): the primary terminal filling the center
// surface. This component is the session host:
// every chat terminal view that ever mounted stays mounted (hidden) while the
// user works elsewhere, so PTY processes and xterm scrollback survive chat and
// project switches (spec Behaviour 6-7, A4). Views for removed chats (project
// deletion cascade) are evicted; their PTYs are terminated in main
// (projects:remove), never here.
//
// Terminal exit closes the chat (spec Behaviour 11): the terminal view is
// disposed here and the host is asked to remove the chat from the tree and
// the database and to continue on the next chat. There is no "session ended"
// state in this slice; only spawn failures surface an overlay (with Retry).

/** Name shown on a recovered dictation transcript. A removed chat keeps its id. */
function recoveredTranscriptLabel(
  chatId: string,
  chatsByProject: Record<string, ChatInfo[]>,
  projects: readonly ProjectInfo[],
  terminalTitle: string | undefined,
): string {
  for (const [projectId, chats] of Object.entries(chatsByProject)) {
    const chat = chats.find((item) => item.id === chatId)
    if (chat === undefined) continue
    // Same label as the session tile (spec session-titles Behaviour 11).
    const name = resolveChatLabel(chat, terminalTitle).label
    const projectName = projects.find((project) => project.id === projectId)?.name.trim() ?? ''
    return projectName.length > 0 ? `${name} in ${projectName}` : name
  }
  return chatId
}

interface SessionRecord {
  projectId: string
  /** Bumped when a failed session is replaced by a fresh one (remount key). */
  generation: number
  status: 'running' | 'error'
  errorMessage: string | null
  /** Project directory captured at spawn time (the PTY cwd). */
  cwd: string
}

interface ChatWorkspaceProps {
  onFileLinkError?: (message: string) => void
  dictation?: import('../../hooks/useDesktopDictation').DesktopDictationControl
  dictationControl?: UseDictationReturn
  app: AppApi
  projects: ProjectInfo[]
  chatsByProject: Record<string, ChatInfo[]>
  /**
   * Whether the selected project's chat list finished loading. The
   * "Start new chat" empty state renders only then: an empty (missing) entry
   * before the load settles means "not loaded yet", never "no chats".
   */
  chatsLoaded: boolean
  selectedProjectId: string | null
  selectedChatId: string | null
  /**
   * Incremented on every explicit chat selection (chat row click / new chat),
   * so re-selecting a failed session retries it even when the id did not
   * change (spec Edge cases).
   */
  selectionNonce: number
  /**
   * Terminal-exit close flow (spec Behaviour 11): the host removes the chat
   * from the tree and the database and continues on the next chat of the
   * project. Never called for teardown caused by application quit.
   */
  onChatClosed: (chatId: string) => boolean | undefined | Promise<boolean | undefined>
  /**
   * "Start new chat" empty state: create a chat immediately (no naming form,
   * spec Behaviour 3).
   */
  onStartNewChat: () => void
  /**
   * Welcome surface's contextual primary action (Add project): the host's
   * existing add-project flow, forwarded so the button never duplicates it.
   */
  onAddProject: () => void
  /** Added project whose opening failed (spec mvp-core-shell `empty-screen.unopened`). */
  unopenedProjectName?: string
  onOpenUnopened?: () => void
  /**
   * Files-mode divergence: no active chat belongs to the tab-strip project,
   * so the terminal surface shows the Behaviour 2 "Start new chat" empty
   * state regardless of the chat lists (spec Behaviour 2).
   */
  forceStartNewChat?: boolean
  terminalCwds?: Record<string, string>
  /** Terminal font size (App Settings); remounts nothing — see ChatTerminal. */
  terminalFontFamilies?: TerminalFontFamilies
  terminalFontSize?: number
  terminalCtrlVPaste?: boolean
  terminalCopyAllNormalBuffer?: boolean
  terminalActionsVisible?: boolean
  terminalKeypadVisible?: boolean
  onSessionStatus?: (chatId: string, live: boolean) => void
  onSessionReady?: (chatId: string) => void
  /**
   * Pending console paste from the action row (Handoff/Resume paste,
   * spec handoff-resume-flow Behaviour 3/7): delivered only to the addressed
   * chat's terminal, dropped when the selection moved elsewhere.
   */
  promptInjection?: {
    chatId: string
    text: string
    nonce: number
    afterStartup?: boolean
  } | null
  /** Reports consumption (with the injection nonce) to the host. */
  onPromptInjected?: (nonce: number) => void
  /**
   * Chats currently showing the attention badge (chat attention badge spec),
   * owned by the host: the badges render in the left navigation, while the
   * terminals that detect the signals and the writes that clear them live in
   * this subtree.
   */
  attention: Record<string, ChatAttention>
  /** Reports attention-state changes so the host can render the badges. */
  onAttentionChange: (attention: Record<string, ChatAttention>) => void
  /** Cleaned OSC title per chat terminal; empty clears (spec session-titles). */
  onTerminalTitleChange?: (chatId: string, title: string) => void
  /** Current cleaned terminal title of a chat, read when a label is built. */
  terminalTitle?: (chatId: string) => string | undefined
  /** OSC 7 working directory per chat terminal; empty clears (spec ssh-session-cwd). */
  onReportedCwdChange?: (chatId: string, path: string) => void
  onActivityChange?: (active: ReadonlySet<string>) => void
  /**
   * Reports the chats whose terminal did not start: a spawn error or a held
   * launch. A retry or an evicted chat leaves the set. Only real changes.
   */
  onFailedChatsChange?: (failed: ReadonlySet<string>) => void
  /**
   * Attention alert settings (attention-alert-settings spec): the chime
   * toggles gate the sound at this signal entry point; the active-indicator
   * toggle gates whether the SELECTED chat's signals set state at all. The
   * background badge toggle does not live here — it gates rendering in the
   * left navigation, so the state survives toggle flips and a re-enabled
   * badge re-renders without a new signal (spec AC2/AC8).
   */
  attentionSettings: AttentionSettings
  /**
   * Task launches whose argv was not delivered. Those chats show the spawn
   * error and must not start the project shell. Clearing an entry remounts
   * the view so it can attach to the profile process.
   */
  heldLaunches?: Readonly<Record<string, HeldLaunch>>
  /** Retry of a held launch. Uses the original attempt id. */
  onRetryHeldLaunch?: (chatId: string) => void
  /** Chat whose held retry is in flight. Its Retry control stays disabled. */
  retryingLaunchChatId?: string | null
}

function freshRecord(cwd: string, projectId: string): SessionRecord {
  return { generation: 0, status: 'running', errorMessage: null, cwd, projectId }
}

export function ChatWorkspace({
  onFileLinkError,
  dictation,
  dictationControl: externalDictationControl,
  app,
  projects,
  chatsByProject,
  chatsLoaded,
  selectedProjectId,
  selectedChatId,
  selectionNonce,
  onChatClosed,
  onStartNewChat,
  onAddProject,
  unopenedProjectName,
  onOpenUnopened,
  forceStartNewChat = false,
  terminalCwds = {},
  terminalFontFamilies,
  terminalFontSize,
  terminalCtrlVPaste,
  terminalCopyAllNormalBuffer,
  terminalActionsVisible,
  terminalKeypadVisible,
  onSessionStatus,
  onSessionReady,
  promptInjection = null,
  onPromptInjected,
  attention,
  onAttentionChange,
  onTerminalTitleChange,
  terminalTitle,
  onReportedCwdChange,
  onActivityChange,
  onFailedChatsChange,
  attentionSettings,
  heldLaunches = EMPTY_HELD_LAUNCHES,
  onRetryHeldLaunch,
  retryingLaunchChatId = null,
}: ChatWorkspaceProps): React.JSX.Element {
  const [sessions, setSessions] = useState<Record<string, SessionRecord>>({})
  // One dictation controller for every chat prompt (AC-013): closing or
  // switching a chat tab must not dispose an in-flight transcription. A
  // result for a chat that is no longer selected becomes a recovered
  // transcript shown in the selected chat's prompt.
  const fallbackDictationControl = useDictation({
    api: app.dictation,
    chatId: selectedChatId ?? undefined,
    enabled: !externalDictationControl,
  })
  const dictationControl = externalDictationControl ?? fallbackDictationControl
  const dictationControlRef = useRef(dictationControl)
  dictationControlRef.current = dictationControl
  const dictationTargetMounted = selectedChatId !== null && sessions[selectedChatId] !== undefined
  useEffect(() => {
    dictationControlRef.current.setActiveChatId(selectedChatId)
    dictationControlRef.current.setTargetMounted(dictationTargetMounted)
  }, [selectedChatId, dictationTargetMounted])
  const onActivityChangeRef = useRef(onActivityChange)
  onActivityChangeRef.current = onActivityChange
  const [activity] = useState(() =>
    createChatActivity((active) => onActivityChangeRef.current?.(active)),
  )
  useEffect(() => () => activity.dispose(), [activity])
  useEffect(() => {
    for (const [chatId, session] of Object.entries(sessions)) {
      if (session.status === 'error') activity.remove(chatId)
    }
  }, [activity, sessions])
  const reportedFailedRef = useRef<ReadonlySet<string>>(new Set())
  useEffect(() => {
    const failed = new Set(
      Object.keys(sessions).filter((chatId) => sessions[chatId].status === 'error'),
    )
    const reported = reportedFailedRef.current
    if (failed.size === reported.size && [...failed].every((chatId) => reported.has(chatId))) {
      return
    }
    reportedFailedRef.current = failed
    onFailedChatsChange?.(failed)
  }, [sessions, onFailedChatsChange])
  // Chats whose exit already started the close flow (guards duplicate exits).
  const closingChatIdsRef = useRef<Set<string>>(new Set())

  // Several terminals can signal before the host renders the next snapshot.
  // Make each change visible to the next callback immediately.
  const attentionRef = useRef(attention)
  attentionRef.current = attention
  const publishAttention = useCallback(
    (next: Record<string, ChatAttention>) => {
      if (next === attentionRef.current) return
      attentionRef.current = next
      onAttentionChange(next)
    },
    [onAttentionChange],
  )
  const selectedChatIdRef = useRef(selectedChatId)
  selectedChatIdRef.current = selectedChatId
  // Latest attention settings without re-subscribing the signal path.
  const attentionSettingsRef = useRef(attentionSettings)
  attentionSettingsRef.current = attentionSettings
  const heldLaunchesRef = useRef(heldLaunches)
  heldLaunchesRef.current = heldLaunches
  const previousHeldRef = useRef(heldLaunches)

  /** A signal from one of this workspace's terminals. A hidden chat's signal
   * always marks the chat; the SELECTED chat's signal marks it too, but only
   * while the active-indicator toggle is on — the user asked for a visible
   * indicator there (attention-alert-settings spec Behaviour 3); with the
   * toggle off the old suppression applies (the user is already looking at
   * the chat). Both chime toggles fire here, at the signal entry point.
   * Everything keys by chat id, so one chat's signal never touches another
   * chat's state (AC9). */
  const handleAttention = useCallback(
    (chatId: string, message: string | null): void => {
      const isActiveChat = selectedChatIdRef.current === chatId
      if (isActiveChat) {
        if (attentionSettingsRef.current.activeIndicator) {
          publishAttention(markAttention(attentionRef.current, chatId, message))
        }
        if (attentionSettingsRef.current.activeChime) {
          playAttentionChime()
        }
        return
      }
      if (attentionSettingsRef.current.chime) {
        playAttentionChime()
      }
      publishAttention(markAttention(attentionRef.current, chatId, message))
    },
    [publishAttention],
  )

  /** Clearing: on chat selection (AC5) and on any delivered input (AC6).
   * Reports only real changes — an unchanged state is not a report. */
  const clearChatAttention = useCallback(
    (chatId: string): void => {
      publishAttention(clearAttention(attentionRef.current, chatId))
    },
    [publishAttention],
  )

  const selectedProject = projects.find((project) => project.id === selectedProjectId) ?? null

  // Empty-state contract (spec Behaviour 11): a selected project without any
  // chats shows the "Start new chat" affordance instead of the welcome page —
  // but only once its chat list actually loaded (before that "no chats" is
  // unknown, and the neutral welcome surface is shown). The Files-mode
  // divergence forces the Behaviour 2 empty state outright: no active chat
  // belongs to the tab-strip project (spec Behaviour 2).
  const selectedProjectChats =
    selectedProject === null ? [] : (chatsByProject[selectedProject.id] ?? [])
  const showStartNewChat =
    forceStartNewChat ||
    (selectedProject !== null &&
      selectedChatId === null &&
      chatsLoaded &&
      selectedProjectChats.length === 0)

  // Latest lookup data for the selection effect (below): read through a ref
  // so projects/chats reloads — which swap object identities on every
  // refresh — can never re-trigger session spawning.
  const lookupRef = useRef({ selectedProjectId, projects, chatsByProject, terminalCwds })
  lookupRef.current = { selectedProjectId, projects, chatsByProject, terminalCwds }

  const onSessionStatusRef = useRef(onSessionStatus)
  const onSessionReadyRef = useRef(onSessionReady)
  onSessionStatusRef.current = onSessionStatus
  onSessionReadyRef.current = onSessionReady

  const onChatClosedRef = useRef(onChatClosed)
  onChatClosedRef.current = onChatClosed

  // Selection opens (or re-opens) the chat's session view. A live session is
  // never touched here — switching back keeps the same session (A4).
  // Respawn is gated strictly on explicit selection (chat id + selection
  // nonce): a projects/chats reload must never replace a failed session with
  // a fresh PTY (spec Edge cases: a fresh session appears only when the user
  // selects the chat again).
  // biome-ignore lint/correctness/useExhaustiveDependencies: selectionNonce is a deliberate trigger — an explicit re-selection of the same chat id must re-run this effect to retry failed sessions (spec Edge cases); the project/chat lookup is read through a ref so data refreshes never re-trigger it.
  useEffect(() => {
    if (selectedChatId === null) {
      return
    }
    const lookup = lookupRef.current
    const project = lookup.projects.find((item) => item.id === lookup.selectedProjectId) ?? null
    if (project === null || findChat(lookup.chatsByProject, project.id, selectedChatId) === null) {
      return
    }
    const cwd = lookup.terminalCwds[selectedChatId] ?? project.path
    // Opening (or keeping) a session means this chat is not closing: a stale
    // close guard left behind by an earlier failed close (the host keeps the
    // chat when chats.remove rejects) must not swallow this session's exit —
    // a fresh session always ends in a fresh close flow.
    closingChatIdsRef.current.delete(selectedChatId)
    const held = heldLaunchesRef.current[selectedChatId]
    setSessions((previous) => {
      const existing = previous[selectedChatId]
      if (existing === undefined) {
        const created = freshRecord(cwd, project.id)
        if (held !== undefined) {
          return {
            ...previous,
            [selectedChatId]: { ...created, status: 'error', errorMessage: held.message },
          }
        }
        return { ...previous, [selectedChatId]: created }
      }
      if (existing.status === 'running') {
        return previous
      }
      // A held launch keeps this chat. Re-selecting it must not start the
      // project shell; Retry goes through the original attempt.
      if (heldLaunchesRef.current[selectedChatId] !== undefined) {
        return previous
      }
      // Failed session re-selected: replace it with a fresh process (and view).
      return {
        ...previous,
        [selectedChatId]: { ...freshRecord(cwd, project.id), generation: existing.generation + 1 },
      }
    })
  }, [selectedChatId, selectionNonce])

  // Evict session views for removed chats (project deletion cascade or the
  // terminal-exit close flow): unmounting the view disposes its xterm instance
  // and unsubscribes from the bridge (ChatTerminal cleanup). PTYs of removed
  // projects are terminated in main — the renderer never owns OS capabilities.
  useEffect(() => {
    setSessions((previous) => {
      let evicted = false
      const kept: Record<string, SessionRecord> = {}
      for (const [chatId, record] of Object.entries(previous)) {
        if (chatExists(chatsByProject, chatId)) {
          kept[chatId] = record
        } else {
          evicted = true
          closingChatIdsRef.current.delete(chatId)
        }
      }
      return evicted ? kept : previous
    })
    // Closing the chat removes its attention state with it (Behaviour 7).
    const pruned = pruneAttention(attentionRef.current, (chatId) =>
      Object.values(chatsByProject).some((chats) => chats.some((chat) => chat.id === chatId)),
    )
    // Report only real changes: identity means nothing was pruned.
    publishAttention(pruned)
  }, [chatsByProject, publishAttention])

  // A cleared hold remounts that chat so the view can attach to the profile
  // process. A new hold marks an existing session failed without spawning.
  useEffect(() => {
    const previousHeld = previousHeldRef.current
    previousHeldRef.current = heldLaunches
    if (previousHeld === heldLaunches) {
      return
    }
    setSessions((previous) => {
      let changed = false
      const next = { ...previous }
      for (const chatId of Object.keys(previousHeld)) {
        if (heldLaunches[chatId] !== undefined) {
          continue
        }
        const record = next[chatId]
        if (record === undefined) {
          continue
        }
        next[chatId] = {
          ...freshRecord(record.cwd, record.projectId),
          generation: record.generation + 1,
        }
        changed = true
      }
      for (const [chatId, held] of Object.entries(heldLaunches)) {
        const record = next[chatId]
        if (record === undefined) {
          continue
        }
        if (record.status === 'error' && record.errorMessage === held.message) {
          continue
        }
        next[chatId] = { ...record, status: 'error', errorMessage: held.message }
        changed = true
      }
      return changed ? next : previous
    })
  }, [heldLaunches])

  // Selecting a chat clears its attention badge (Behaviour 6 / AC5): the user
  // is looking at it, so the badge has nothing left to say. The clearing rides
  // the selection change itself — no extra flag, no race with a signal that
  // arrives before the selection lands (a post-clear signal re-marks through
  // the handleAttention guard, which reads the fresh selectedChatIdRef).
  useEffect(() => {
    if (selectedChatId === null) {
      return
    }
    clearChatAttention(selectedChatId)
  }, [selectedChatId, clearChatAttention])

  // Terminal exit closes the chat (spec Behaviour 11): dispose the terminal
  // view (dropping the session record unmounts it) and hand the close flow to
  // the host — chat removal from the tree/database plus next-chat selection.
  // If the host reports that chat removal failed, restore a fresh session
  // record for the surviving chat and clear the close guard.
  const handleExit = useCallback((chatId: string): void => {
    if (closingChatIdsRef.current.has(chatId)) {
      return
    }
    closingChatIdsRef.current.add(chatId)
    onSessionStatusRef.current?.(chatId, false)
    let evictedRecord: SessionRecord | undefined
    setSessions((previous) => {
      const existing = previous[chatId]
      if (existing === undefined) {
        return previous
      }
      evictedRecord = existing
      const next = { ...previous }
      delete next[chatId]
      return next
    })
    const restoreSession = (): void => {
      closingChatIdsRef.current.delete(chatId)
      setSessions((previous) => {
        if (previous[chatId] !== undefined) {
          return previous
        }
        const lookup = lookupRef.current
        const info = findChatProject(lookup.projects, lookup.chatsByProject, chatId)
        if (info === null) {
          return previous
        }
        const cwd = lookup.terminalCwds[chatId] ?? evictedRecord?.cwd ?? info.project.path
        const generation = (evictedRecord?.generation ?? 0) + 1
        return {
          ...previous,
          [chatId]: { ...freshRecord(cwd, info.project.id), generation },
        }
      })
    }
    void Promise.resolve(onChatClosedRef.current(chatId))
      .then((outcome) => {
        if (outcome === false) {
          restoreSession()
        }
      })
      .catch(() => {
        restoreSession()
      })
  }, [])

  const handleSpawnError = useCallback((chatId: string, message: string): void => {
    onSessionStatusRef.current?.(chatId, false)
    setSessions((previous) => {
      const existing = previous[chatId]
      if (existing === undefined) {
        return previous
      }
      return { ...previous, [chatId]: { ...existing, status: 'error', errorMessage: message } }
    })
  }, [])

  // Retry from the spawn-error state: remount the view (which lazily spawns a
  // fresh PTY). Spawn errors never close the chat (spec Edge cases).
  const handleRetry = useCallback((chatId: string): void => {
    setSessions((previous) => {
      const existing = previous[chatId]
      if (existing === undefined) {
        return previous
      }
      return {
        ...previous,
        [chatId]: {
          ...freshRecord(existing.cwd, existing.projectId),
          generation: existing.generation + 1,
        },
      }
    })
  }, [])

  return (
    <div
      className="flex min-h-0 flex-1 flex-col"
      data-testid={selectedChatId !== null ? TEST_ID.chatWorkspace : undefined}
    >
      {/* The chat name lives in the terminal-chat tab label (tab model): no
          title bar above the terminal. */}
      <div className="relative min-h-0 flex-1" data-testid={TEST_ID.terminalHost}>
        {Object.entries(sessions).map(([chatId, record]) => {
          // Only the addressed chat sees the fill (Behaviour 7): hidden
          // terminals must not consume another chat's injection.
          // A failed view has no process and is replaced on a successful retry
          // (NEKODE-99 held draft launch): it must not consume the fill meant
          // for the remounted view.
          const addressed =
            promptInjection !== null &&
            promptInjection.chatId === chatId &&
            record.status !== 'error'
          const injectionNonce = addressed ? promptInjection.nonce : null
          const injection: PromptInjection | null = addressed
            ? {
                text: promptInjection.text,
                nonce: promptInjection.nonce,
                ...(promptInjection.afterStartup ? { afterStartup: true } : {}),
              }
            : null
          return (
            <div
              key={`${chatId}:${record.generation}`}
              className="absolute inset-0"
              style={{ display: chatId === selectedChatId ? 'block' : 'none' }}
              data-testid={testIdFor.terminalView(chatId)}
            >
              <ChatTerminal
                dictation={dictation}
                dictationControl={dictationControl}
                chatLabel={(id) =>
                  recoveredTranscriptLabel(id, chatsByProject, projects, terminalTitle?.(id))
                }
                app={app}
                chatId={chatId}
                projectId={record.projectId}
                onFileLinkError={onFileLinkError}
                cwd={record.cwd}
                visible={chatId === selectedChatId}
                focused={chatId === selectedChatId}
                terminalFontSize={terminalFontSize}
                terminalFontFamilies={terminalFontFamilies}
                terminalCtrlVPaste={terminalCtrlVPaste}
                terminalCopyAllNormalBuffer={terminalCopyAllNormalBuffer}
                terminalActionsVisible={terminalActionsVisible}
                terminalKeypadVisible={terminalKeypadVisible}
                suppressSpawn={heldLaunches[chatId] !== undefined}
                registerActivity={activity.register}
                onExit={() => handleExit(chatId)}
                onClose={() => handleExit(chatId)}
                onSpawnError={(message) => handleSpawnError(chatId, message)}
                onAttention={(signal) => handleAttention(chatId, signal.message)}
                onInputDelivered={() => clearChatAttention(chatId)}
                onTitleChange={
                  onTerminalTitleChange
                    ? (title) => onTerminalTitleChange(chatId, title)
                    : undefined
                }
                onCwdChange={
                  onReportedCwdChange ? (path) => onReportedCwdChange(chatId, path) : undefined
                }
                onReady={() => onSessionStatusRef.current?.(chatId, true)}
                onShellReady={() => onSessionReadyRef.current?.(chatId)}
                injected={injection}
                onInjected={
                  injection !== null && injectionNonce !== null && onPromptInjected
                    ? () => onPromptInjected(injectionNonce)
                    : undefined
                }
              />
              {record.status === 'error' && chatId === selectedChatId ? (
                <SpawnErrorOverlay
                  message={heldLaunches[chatId]?.message ?? record.errorMessage}
                  disabled={retryingLaunchChatId === chatId}
                  onRetry={() => {
                    if (heldLaunches[chatId] !== undefined) {
                      onRetryHeldLaunch?.(chatId)
                      return
                    }
                    handleRetry(chatId)
                  }}
                />
              ) : null}
            </div>
          )
        })}
        {showStartNewChat ? (
          <StartNewChatSurface
            onStartNewChat={onStartNewChat}
            projectName={selectedProject?.name}
          />
        ) : null}
        {selectedChatId === null && !showStartNewChat ? (
          <WelcomeSurface
            onAddProject={onAddProject}
            projectName={selectedProject?.name}
            onNewChat={onStartNewChat}
            unopenedProjectName={unopenedProjectName}
            onOpenUnopened={onOpenUnopened}
          />
        ) : null}
      </div>
    </div>
  )
}

function SpawnErrorOverlay({
  message,
  onRetry,
  disabled = false,
}: {
  message: string | null
  onRetry: () => void
  disabled?: boolean
}): React.JSX.Element {
  return (
    <div
      className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-app/80 px-6 text-center"
      data-testid={TEST_ID.terminalSpawnError}
      role="alert"
    >
      <p className="text-sm text-error">
        {message ?? 'Failed to start the terminal for this chat.'}
      </p>
      <button
        type="button"
        className="h-control rounded-md bg-button px-4 text-xs text-ink hover:bg-button-hover disabled:opacity-50"
        data-testid={TEST_ID.terminalRetry}
        disabled={disabled}
        onClick={onRetry}
      >
        Retry
      </button>
    </div>
  )
}

/**
 * Chats live under projects (chatsByProject); the selection pairs a project
 * id with a chat id, so lookup stays scoped to the selected project.
 */
function findChat(
  chatsByProject: Record<string, ChatInfo[]>,
  projectId: string,
  chatId: string | null,
): ChatInfo | null {
  if (chatId === null) {
    return null
  }
  return chatsByProject[projectId]?.find((chat) => chat.id === chatId) ?? null
}

/** Whether a chat id still exists in any project's chat list. */
function chatExists(chatsByProject: Record<string, ChatInfo[]>, chatId: string): boolean {
  return Object.values(chatsByProject).some((chats) => chats.some((chat) => chat.id === chatId))
}

/** Finds the project and chat info for a chat id across all loaded projects. */
function findChatProject(
  projects: ProjectInfo[],
  chatsByProject: Record<string, ChatInfo[]>,
  chatId: string,
): { project: ProjectInfo; chat: ChatInfo } | null {
  for (const [projectId, chats] of Object.entries(chatsByProject)) {
    const chat = chats.find((item) => item.id === chatId)
    if (chat !== undefined) {
      const project = projects.find((item) => item.id === projectId)
      if (project !== undefined) {
        return { project, chat }
      }
    }
  }
  return null
}
