import type {
  AgentProfile,
  AppApi,
  KanbanLaunchResult,
  KanbanLaunchTaskInput,
  ResumeDiscoveryCandidate,
  TaskProgressSnapshot,
} from '@shared/ipc-contract'
import { parseAppErrorPayload } from '@shared/ipc-error'
import type React from 'react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useDialogFocusTrap } from '../../hooks/useDialogFocusTrap'
import { Icon } from '../../lib/icons'
import { blockedRecordText } from '../../lib/task-progress'
import { TEST_ID } from '../../lib/test-ids'
import { dateTimeText } from '../kanban/kanban-board-logic'
import { TaskIcon } from '../kanban/TaskIcon'
import { focusRing, primaryClass, secondaryClass } from '../settings/settings-ui'

// Resume picker (spec handoff-resume-flow Behaviour 4-5, NEKODE-142): the list
// loads lazily at open from the project's configured work record source.
// Selecting a candidate validates the selection fingerprint and asks main to
// compose the prompt, then delivers it through the existing paste/auto-send path.

interface HandoffPickerProps {
  autoSend?: boolean
  onLaunched?: (result: KanbanLaunchResult & { input: KanbanLaunchTaskInput }) => void
  app: AppApi
  /** Active tab project; the picker opens only with a project bound. */
  projectId: string
  /** Project root: relative display paths and Resume commands against it. */
  projectPath: string | null
  /** Task progress of the project: the reason a record is blocked. */
  taskSnapshot?: TaskProgressSnapshot
  /** Delivers the composed Resume command (paste or auto-send upstream). */
  onPick: (text: string) => void
  /** Opens Project Settings for this project (unconfigured state). */
  onConfigure: () => void
  onClose: () => void
}

function errorMessage(error: unknown, fallback: string): string {
  return parseAppErrorPayload(error)?.message ?? fallback
}

/** Newest change first; a date that does not parse is last, in the order of the source. */
function newestFirst(candidates: ResumeDiscoveryCandidate[]): ResumeDiscoveryCandidate[] {
  const time = ({ modifiedAt }: ResumeDiscoveryCandidate): number => Date.parse(modifiedAt) || 0
  return [...candidates].sort((a, b) => time(b) - time(a))
}

/** The ref from Task progress of the same record, else the id the source reports. */
function recordRef({ id }: ResumeDiscoveryCandidate, snapshot?: TaskProgressSnapshot): string {
  return snapshot?.tasks.find((task) => task.id.toLowerCase() === id.toLowerCase())?.ref ?? id
}

export function HandoffPicker({
  autoSend,
  onLaunched,
  app,
  projectId,
  taskSnapshot,
  onPick,
  onConfigure,
  onClose,
}: HandoffPickerProps): React.JSX.Element {
  const [phase, setPhase] = useState<'loading' | 'unconfigured' | 'ready' | 'error'>('loading')
  const [candidates, setCandidates] = useState<ResumeDiscoveryCandidate[]>([])
  const [error, setError] = useState<string | null>(null)
  const [pending, setPending] = useState(false)
  const [destination, setDestination] = useState<ResumeDiscoveryCandidate | null>(null)
  const [profiles, setProfiles] = useState<AgentProfile[]>([])
  const [profileId, setProfileId] = useState('')
  const requestRef = useRef<object | null>(null)
  const launching = useRef(false)
  const discoveryIdRef = useRef<string | null>(null)
  const containerRef = useRef<HTMLElement>(null)
  const onPickRef = useRef(onPick)
  // An in-flight reply must use the current chat's live-session delivery guard.
  onPickRef.current = onPick

  function close(): void {
    if (launching.current) return
    requestRef.current = null
    onClose()
  }

  useDialogFocusTrap({
    containerRef,
    onEscape: close,
  })

  const load = useCallback(async (): Promise<void> => {
    requestRef.current = null
    setPending(false)
    setError(null)
    setPhase('loading')
    setCandidates([])
    setDestination(null)
    const requestId = crypto.randomUUID()
    const previous = discoveryIdRef.current
    discoveryIdRef.current = requestId
    if (previous !== null) void app.resumeSources.cancel(previous).catch(() => undefined)
    try {
      const binding = await app.resumeSources.binding(projectId)
      if (discoveryIdRef.current !== requestId) return
      if (binding.templateId === null) {
        setPhase('unconfigured')
        return
      }
      const discovery = await app.resumeSources.discover(projectId, requestId)
      if (discoveryIdRef.current !== requestId) return
      setCandidates(newestFirst(discovery.candidates))
      setPhase('ready')
    } catch (cause) {
      if (discoveryIdRef.current !== requestId) return
      setError(errorMessage(cause, 'Failed to discover Resume candidates.'))
      setPhase('error')
    }
  }, [app, projectId])

  useEffect(() => {
    void load()
    return () => {
      const pendingReq = discoveryIdRef.current
      discoveryIdRef.current = null
      requestRef.current = null
      if (pendingReq !== null) {
        void app.resumeSources.cancel(pendingReq).catch(() => undefined)
      }
    }
  }, [app, load])

  function pick(text: string): void {
    onPickRef.current(text)
    onClose()
  }

  async function pickCandidate(candidate: ResumeDiscoveryCandidate): Promise<void> {
    if (requestRef.current !== null) return
    const request = {}
    requestRef.current = request
    setPending(true)
    setError(null)
    try {
      if (candidate.worktree?.linked && destination !== candidate) {
        const loaded = await app.agentProfiles.get(projectId)
        if (requestRef.current !== request) return
        setDestination(candidate)
        setProfiles(loaded.profiles)
        setProfileId((current) =>
          loaded.profiles.some((profile) => profile.id === current)
            ? current
            : (loaded.profiles.find((p) => p.id === loaded.defaultId)?.id ??
              loaded.profiles[0]?.id ??
              ''),
        )
        return
      }
      const text = await app.resumeSources.prepare(projectId, candidate.token, crypto.randomUUID())
      if (requestRef.current !== request) return
      if (candidate.worktree?.linked) {
        const input: KanbanLaunchTaskInput = {
          projectId,
          profileId,
          itemId: candidate.id,
          ref: candidate.id,
          attemptId: crypto.randomUUID(),
          mode: autoSend ? 'resume' : 'resume-draft',
          prompt: text,
          selection: { origin: 'picker', token: candidate.token },
        }
        launching.current = true
        const result = await app.kanban.launchTask(input)
        if (requestRef.current !== request) return
        onLaunched?.({ ...result, input })
        onClose()
        return
      }
      pick(text)
    } catch (cause) {
      if (requestRef.current === request) {
        setError(errorMessage(cause, 'Failed to prepare the Resume prompt.'))
      }
    } finally {
      launching.current = false
      if (requestRef.current === request) {
        requestRef.current = null
        setPending(false)
      }
    }
  }

  return (
    <>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: backdrop dismiss on mouse down outside dialog */}
      <div
        className="nk-task-dialog-backdrop fixed inset-0 z-50 flex items-center justify-center bg-black/60"
        role="presentation"
        onMouseDown={(event) => {
          if (event.target === event.currentTarget) {
            close()
          }
        }}
      >
        <section
          ref={containerRef}
          role="dialog"
          aria-modal="true"
          aria-label="Resume task"
          className="nk-task-dialog nk-task-records flex max-h-[85vh] w-[min(40rem,calc(100%-48px))] flex-col overflow-hidden rounded-[12px] border border-edge bg-dialog text-ink shadow-xl"
          data-testid={TEST_ID.handoffPicker}
        >
          <div className="nk-task-records-head flex h-[52px] shrink-0 items-center justify-between border-b border-edge pr-2.5 pl-5">
            <h2 className="nk-task-dialog-title text-[15px] font-semibold text-project-title">
              Resume task
            </h2>
            <button
              type="button"
              aria-label="Close handoff picker"
              title="Close handoff picker"
              className={`nk-task-records-close flex h-8 w-8 items-center justify-center rounded-[8px] text-ink-secondary hover:bg-highlight hover:text-ink ${focusRing}`}
              onClick={close}
            >
              <TaskIcon icon={Icon.close} size={16} />
            </button>
          </div>
          {destination === null ? (
            <p className="nk-task-dialog-line nk-task-quiet px-7 pt-4 text-xs text-ink-secondary">
              Choose the work to continue in this session.
            </p>
          ) : null}
          <div className="nk-task-records-body min-h-0 overflow-y-auto px-7 pt-6 pb-8">
            {phase === 'loading' ? (
              <p
                className="nk-task-quiet mt-4 text-xs text-ink-secondary"
                data-testid={TEST_ID.handoffPickerLoading}
              >
                Loading Resume candidates...
              </p>
            ) : null}
            {phase === 'unconfigured' ? (
              <div
                className="nk-task-problem mt-4 text-xs"
                data-testid={TEST_ID.handoffPickerUnconfigured}
              >
                <p className="nk-task-quiet text-ink-secondary">
                  No work record source is configured for this project. Choose one to resume tasks
                  here.
                </p>
                <div className="mt-3 flex gap-2">
                  <button
                    type="button"
                    className={`nk-task-button nk-task-button-outline ${primaryClass}`}
                    data-testid={TEST_ID.handoffPickerConfigure}
                    onClick={onConfigure}
                  >
                    Configure Resume
                  </button>
                </div>
              </div>
            ) : null}
            {error !== null ? (
              <div className="nk-task-problem mt-4 flex flex-col gap-2">
                <p
                  className="text-xs text-error"
                  role="alert"
                  data-testid={TEST_ID.handoffPickerError}
                >
                  {error}
                </p>
                <button
                  type="button"
                  className={`nk-task-button nk-task-button-outline ${secondaryClass} self-start text-xs`}
                  onClick={() => void load()}
                >
                  Try again
                </button>
              </div>
            ) : null}
            {destination && (
              <div className="nk-task-destination grid gap-3 text-sm">
                <p className="break-all">
                  New session for {destination.id} in {destination.worktree?.directory}
                </p>
                {profiles.length ? (
                  <label>
                    AI profile
                    <select
                      className="nk-task-field ml-2 bg-group"
                      disabled={pending}
                      value={profileId}
                      onChange={(event) => setProfileId(event.target.value)}
                    >
                      {profiles.map((profile) => (
                        <option key={profile.id} value={profile.id}>
                          {profile.name}
                        </option>
                      ))}
                    </select>
                  </label>
                ) : (
                  <p>Configure an agent profile in Project Settings to start a new session.</p>
                )}
                <div className="flex gap-2">
                  <button
                    type="button"
                    className={`nk-task-button ${secondaryClass}`}
                    disabled={pending}
                    onClick={() => setDestination(null)}
                  >
                    Back
                  </button>
                  <button
                    type="button"
                    className={`nk-task-button nk-task-button-primary ${primaryClass}`}
                    disabled={pending || !profileId}
                    onClick={() => void pickCandidate(destination)}
                  >
                    {autoSend ? 'Start and send' : 'Start with draft'}
                  </button>
                </div>
              </div>
            )}
            {phase === 'ready' && !destination ? (
              candidates.length === 0 ? (
                <div
                  className="nk-task-problem mt-4 flex flex-col gap-2 text-xs text-ink-secondary"
                  data-testid={TEST_ID.handoffPickerEmpty}
                >
                  <p>No unfinished work records in this project.</p>
                  <button
                    type="button"
                    className={`nk-task-button nk-task-button-outline ${secondaryClass} self-start text-xs`}
                    onClick={() => void load()}
                  >
                    Check again
                  </button>
                </div>
              ) : (
                <ul
                  className="nk-task-records-list overflow-hidden rounded-[10px] border border-edge bg-group"
                  data-testid={TEST_ID.handoffPickerList}
                >
                  {candidates.map((candidate) => {
                    const blocked = blockedRecordText(candidate, taskSnapshot)
                    return (
                      <li key={candidate.token} className="border-edge not-first:border-t">
                        <button
                          type="button"
                          className={`nk-task-records-item grid w-full min-w-0 gap-y-1 px-4 py-3 text-left hover:bg-highlight disabled:opacity-50 ${focusRing}`}
                          title={candidate.displayPath}
                          data-testid={TEST_ID.handoffPickerEntry}
                          disabled={pending}
                          onClick={() => {
                            void pickCandidate(candidate)
                          }}
                        >
                          <span className="nk-task-records-name min-w-0 truncate text-[13px] font-medium text-ink">
                            <span className="nk-task-id">{recordRef(candidate, taskSnapshot)}</span>{' '}
                            {candidate.title}
                          </span>
                          {candidate.worktree && (
                            <span className="break-all text-xs">
                              {candidate.id} · {candidate.worktree.branch}{' '}
                              {candidate.worktree.directory}
                            </span>
                          )}
                          {blocked !== null ? (
                            <span
                              className="nk-task-records-more nk-task-blocked min-w-0 whitespace-pre-wrap break-words text-xs text-warning"
                              data-testid={TEST_ID.handoffPickerBlocked}
                            >
                              {blocked}
                            </span>
                          ) : null}
                          {candidate.next_action ? (
                            <span className="nk-task-records-more min-w-0 break-words text-xs text-ink-secondary">
                              Next: {candidate.next_action}
                            </span>
                          ) : null}
                          <span className="nk-task-records-more min-w-0 break-words text-xs text-ink-muted">
                            Updated {dateTimeText(candidate.modifiedAt)}{' '}
                            <span className="nk-task-path ml-3">{candidate.displayPath}</span>
                          </span>
                        </button>
                      </li>
                    )
                  })}
                </ul>
              )
            ) : null}
          </div>
        </section>
      </div>
    </>
  )
}
