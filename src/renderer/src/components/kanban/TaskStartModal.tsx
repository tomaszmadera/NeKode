import type {
  AgentProfile,
  AppApi,
  KanbanLaunchResult,
  KanbanLaunchTaskInput,
  WorkItem,
} from '@shared/ipc-contract'
import { parseAppErrorPayload } from '@shared/ipc-error'
import type React from 'react'
import { useEffect, useRef, useState } from 'react'
import { useDialogFocusTrap } from '../../hooks/useDialogFocusTrap'
import { cn } from '../../lib/cn'
import { Icon } from '../../lib/icons'
import { TEST_ID, testIdFor } from '../../lib/test-ids'
import { ProgramMark } from '../layout/ProgramMark'
import { NoAiProfiles } from './NoAiProfiles'
import { TaskIcon, useMidnightTasks } from './TaskIcon'

interface TaskStartModalProps {
  app: AppApi
  projectId: string
  item: WorkItem
  onCancel: () => void
  /** Open sessions of this task; Start still opens another one (rule task-launch.running). */
  openSessionCount?: number
  /** Closes the window and selects the latest open session of the task. */
  onOpenSession?: () => void
  /** Project Settings on the Agents tab. Creates no chat. */
  onConfigureAgents: () => void
  onLaunched: (result: KanbanLaunchResult & { input: KanbanLaunchTaskInput }) => void
  /** Start without sending (NEKODE-99): main returns the prompt instead of passing it. */
  draft?: boolean
}

function errorMessage(error: unknown, fallback: string): string {
  return parseAppErrorPayload(error)?.message ?? fallback
}

const MAX_AUTO_RETRY_DELAY = 5_000

/**
 * Start confirmation (kanban task launch amendment). The host renders this
 * outside the board so a hidden Kanban session cannot hide the dialog.
 * Cancel, Escape, and the backdrop create no chat when idle. While a launch
 * is in flight its dismiss controls are locked, so a confirmed launch always
 * reaches onLaunched; a result arriving after a real unmount is dropped.
 */
export function TaskStartModal({
  app,
  projectId,
  item,
  openSessionCount = 0,
  onOpenSession,
  onCancel,
  onConfigureAgents,
  onLaunched,
  draft = false,
}: TaskStartModalProps): React.JSX.Element {
  const midnight = useMidnightTasks()
  const cancelRef = useRef<HTMLButtonElement>(null)
  const dialogRef = useRef<HTMLElement>(null)
  const openRef = useRef(true)
  const busyRef = useRef(false)
  const retryTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [profiles, setProfiles] = useState<AgentProfile[]>([])
  const [defaultId, setDefaultId] = useState<string | null>(null)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [phase, setPhase] = useState<'loading' | 'ready' | 'error'>('loading')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [retryMessage, setRetryMessage] = useState<string | null>(null)

  useEffect(() => {
    openRef.current = true
    return () => {
      openRef.current = false
      if (retryTimer.current !== null) clearTimeout(retryTimer.current)
      retryTimer.current = null
    }
  }, [])

  useEffect(() => {
    let active = true
    void app.agentProfiles
      .get(projectId)
      .then((loaded) => {
        if (!active || !openRef.current) {
          return
        }
        setProfiles(loaded.profiles)
        setDefaultId(loaded.defaultId)
        const preferred =
          loaded.profiles.find((profile) => profile.id === loaded.defaultId) ?? loaded.profiles[0]
        setSelectedId(preferred?.id ?? null)
        setPhase('ready')
      })
      .catch((loadError: unknown) => {
        if (!active || !openRef.current) {
          return
        }
        setPhase('error')
        setError(errorMessage(loadError, 'Failed to load agent profiles.'))
      })
    return () => {
      active = false
    }
  }, [app, projectId])

  function requestCancel(): void {
    if (busyRef.current) {
      return
    }
    if (retryTimer.current !== null) {
      clearTimeout(retryTimer.current)
      retryTimer.current = null
      setRetryMessage(null)
    }
    onCancel()
  }

  const { onKeyDown: handleKeyDown } = useDialogFocusTrap({
    containerRef: dialogRef,
    initialFocusRef: cancelRef,
    onEscape: requestCancel,
  })

  function handleConfirm(): void {
    if (
      busyRef.current ||
      retryTimer.current !== null ||
      selectedId === null ||
      phase !== 'ready'
    ) {
      return
    }
    launch(
      {
        projectId,
        itemId: item.id,
        ref: item.ref,
        profileId: selectedId,
        attemptId: crypto.randomUUID(),
        mode: draft ? 'draft' : 'start',
      },
      true,
    )
  }

  function launch(input: KanbanLaunchTaskInput, mayRetry: boolean): void {
    busyRef.current = true
    setBusy(true)
    setError(null)
    setRetryMessage(null)
    void app.kanban
      .launchTask(input)
      .then((result) => {
        if (!openRef.current) {
          return
        }
        onLaunched({ ...result, input })
      })
      .catch((launchError: unknown) => {
        if (!openRef.current) {
          return
        }
        busyRef.current = false
        setBusy(false)
        const failure = parseAppErrorPayload(launchError)
        if (failure?.code !== 'rate_limited') {
          setError(failure?.message ?? 'Failed to start the task.')
          return
        }
        const retryAt = Number(failure.data?.retryAt) * 1000
        const delay = retryAt - Date.now()
        const hasReset = Number.isSafeInteger(retryAt) && retryAt <= 8.64e15 && delay > 0
        if (mayRetry && hasReset && delay <= MAX_AUTO_RETRY_DELAY) {
          setRetryMessage(
            `Plane's API request limit was reached. Retrying in ${Math.ceil(delay / 1000)} s.`,
          )
          retryTimer.current = setTimeout(() => {
            retryTimer.current = null
            if (openRef.current) launch(input, false)
          }, delay)
          return
        }
        setError(
          hasReset
            ? `Plane's API request limit was reached. Try again after ${new Date(retryAt).toLocaleTimeString()}.`
            : "Plane's API request limit was reached. Try again shortly.",
        )
      })
  }

  const ready = phase === 'ready'
  const empty = ready && profiles.length === 0

  return (
    <>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: the backdrop hosts the dismiss gesture; the dialog controls are real buttons and it closes on Escape. */}
      <div
        className="fixed inset-0 z-50 flex items-center justify-center bg-black/70"
        role="presentation"
        onMouseDown={(event) => {
          if (event.target === event.currentTarget) {
            requestCancel()
          }
        }}
      >
        <section
          ref={dialogRef}
          role="dialog"
          aria-modal="true"
          aria-labelledby="kanban-start-title"
          aria-describedby={cn(
            'kanban-start-task',
            draft && 'kanban-start-draft-hint',
            openSessionCount > 0 && 'kanban-start-running',
          )}
          aria-busy={busy}
          onKeyDown={handleKeyDown}
          className="nk-task-dialog w-[min(28rem,92vw)] rounded-lg border border-edge bg-panel p-5 shadow-xl"
          data-testid={TEST_ID.kanbanStartDialog}
        >
          <h2
            id="kanban-start-title"
            className="nk-task-dialog-title text-[14.7px] font-semibold text-ink"
          >
            {draft ? 'Start task without sending' : 'Start task'}
          </h2>
          <p
            id="kanban-start-task"
            className="nk-task-dialog-line mt-2 whitespace-pre-wrap break-words text-[12.6px] text-ink"
            data-testid={TEST_ID.kanbanStartTask}
          >
            <span className="nk-task-id">{item.ref}</span> {item.title}
          </p>
          {draft ? (
            <p
              id="kanban-start-draft-hint"
              className="nk-task-dialog-line mt-2 text-[12.6px] text-ink-secondary"
            >
              The instruction waits in the message field of the new session until you send it.
            </p>
          ) : null}
          {openSessionCount > 0 ? (
            <div
              className="nk-task-dialog-block mt-3 text-[12.6px]"
              data-testid={TEST_ID.kanbanStartRunning}
            >
              <p
                id="kanban-start-running"
                className="nk-task-warning flex items-start gap-2 text-warning"
              >
                <TaskIcon icon={Icon.warning} size={14} className="mt-0.5 shrink-0" />
                <span>
                  {openSessionCount === 1
                    ? 'This task already has an open session.'
                    : `This task already has ${openSessionCount} open sessions.`}{' '}
                  Start opens another one.
                </span>
              </p>
              <button
                type="button"
                disabled={busy}
                className="nk-task-button nk-task-button-outline mt-2 h-control rounded-md bg-button px-4 text-ink hover:bg-button-hover focus-visible:outline focus-visible:outline-info disabled:opacity-50"
                data-testid={TEST_ID.kanbanStartOpenSession}
                onClick={onOpenSession}
              >
                {openSessionCount === 1 ? 'Go to the open session' : 'Go to the latest session'}
              </button>
            </div>
          ) : null}
          {phase === 'loading' ? (
            <p
              className="nk-task-dialog-block mt-3 text-[12.6px] text-ink-secondary"
              data-testid={TEST_ID.kanbanStartLoading}
            >
              Loading AI profiles…
            </p>
          ) : null}
          {empty ? (
            <NoAiProfiles
              textTestId={TEST_ID.kanbanStartEmpty}
              buttonTestId={TEST_ID.kanbanStartConfigure}
              onChoose={onConfigureAgents}
            />
          ) : null}
          {ready && profiles.length > 0 ? (
            <fieldset
              className="nk-task-dialog-block nk-task-profiles mt-3 min-w-0 border-0 p-0"
              disabled={busy || retryMessage !== null}
            >
              <legend className="text-[12.6px] font-semibold text-ink">AI profile</legend>
              <div className="nk-task-profile-list mt-2 flex flex-col gap-1">
                {profiles.map((profile) => (
                  <label
                    key={profile.id}
                    className="nk-task-profile flex items-center gap-2 text-[12.6px] text-ink"
                    data-testid={testIdFor.kanbanStartProfile(profile.id)}
                  >
                    <input
                      type="radio"
                      name="task-start-profile"
                      value={profile.id}
                      checked={selectedId === profile.id}
                      onChange={() => {
                        setSelectedId(profile.id)
                      }}
                    />
                    <ProgramMark executable={profile.executable} midnight={midnight} />
                    <span className="truncate">{profile.name}</span>
                    {profile.id === defaultId ? (
                      <span className="nk-task-profile-default ml-auto shrink-0 text-ink-secondary">
                        Default
                      </span>
                    ) : null}
                  </label>
                ))}
              </div>
            </fieldset>
          ) : null}
          {retryMessage !== null ? (
            <p className="nk-task-dialog-block mt-3 text-[12.6px] text-ink-secondary" role="status">
              {retryMessage}
            </p>
          ) : null}
          {error !== null ? (
            <p
              className="nk-task-dialog-block mt-3 text-[12.6px] text-error"
              role="alert"
              data-testid={TEST_ID.kanbanStartError}
            >
              {error}
            </p>
          ) : null}
          <div className="nk-task-dialog-actions mt-4 flex justify-end gap-2">
            <button
              ref={cancelRef}
              type="button"
              disabled={busy}
              className="nk-task-button h-control rounded-md px-4 text-[12.6px] text-ink-secondary hover:bg-highlight hover:text-ink focus-visible:outline focus-visible:outline-info disabled:opacity-50"
              data-testid={TEST_ID.kanbanStartCancel}
              onClick={requestCancel}
            >
              Cancel
            </button>
            <button
              type="button"
              className="nk-task-button nk-task-button-primary h-control rounded-md bg-button px-4 text-[12.6px] text-ink hover:bg-button-hover focus-visible:outline focus-visible:outline-info disabled:opacity-50"
              data-testid={TEST_ID.kanbanStartConfirm}
              disabled={!ready || selectedId === null || busy || retryMessage !== null}
              onClick={handleConfirm}
            >
              {draft ? 'Start without sending' : 'Start'}
            </button>
          </div>
        </section>
      </div>
    </>
  )
}
