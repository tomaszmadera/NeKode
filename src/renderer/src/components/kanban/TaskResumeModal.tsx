import { matchesResumeCandidateRef } from '@shared/contracts/resume-sources-contract'
import type {
  AgentProfile,
  AppApi,
  KanbanLaunchResult,
  KanbanLaunchTaskInput,
  ResumeSourceDiscovery,
  TaskProgressSnapshot,
  WorkItem,
} from '@shared/ipc-contract'
import { parseAppErrorPayload } from '@shared/ipc-error'
import type React from 'react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useDialogFocusTrap } from '../../hooks/useDialogFocusTrap'
import { blockedRecordText } from '../../lib/task-progress'
import { TEST_ID, testIdFor } from '../../lib/test-ids'
import { NoAiProfiles } from './NoAiProfiles'

interface TaskResumeModalProps {
  app: AppApi
  projectId: string
  item: WorkItem
  /** Task progress of the project: the reason a record is blocked. */
  taskSnapshot?: TaskProgressSnapshot
  /** Resume without sending: the prompt is pasted into the chat, not sent. */
  draft?: boolean
  onCancel: () => void
  /** Project Settings on the tab that owns the Resume template configuration. */
  onConfigureHandoffs: () => void
  /** Project Settings on the Agents tab (no profiles configured). */
  onConfigureAgents?: () => void
  onLaunched?: (result: KanbanLaunchResult & { input: KanbanLaunchTaskInput }) => void
}

function errorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message) {
    return error.message
  }
  return parseAppErrorPayload(error)?.message ?? fallback
}

/**
 * Resume confirmation (Task and file Resume sources, NEKODE-142). The scan
 * runs on open and on Refresh only, never on hover and never on a poll.
 * Without a template selected, offers Configure Resume. A read failure is its own
 * visible state; rejected files/items are named warnings beside valid candidates.
 * Confirm is enabled only after discovery finishes and the user has an agent
 * profile plus exactly one matching context. Multiple matches are an explicit
 * ambiguity, never a selection. Before chat creation, main revalidates
 * the template binding and candidate fingerprint via prepare.
 * Resume without sending (user decision 2026-11-12) keeps the same checks and
 * launches with `resume-draft`: main returns the prompt for console paste.
 */
export function TaskResumeModal({
  app,
  projectId,
  item,
  taskSnapshot,
  draft = false,
  onCancel,
  onConfigureHandoffs,
  onConfigureAgents,
  onLaunched,
}: TaskResumeModalProps): React.JSX.Element {
  const cancelRef = useRef<HTMLButtonElement>(null)
  const dialogRef = useRef<HTMLElement>(null)
  const openRef = useRef(true)
  const busyRef = useRef(false)
  const generation = useRef(0)
  const discoveryId = useRef<string | null>(null)
  const [phase, setPhase] = useState<'loading' | 'ready' | 'error' | 'not-configured'>('loading')
  const [result, setResult] = useState<ResumeSourceDiscovery | null>(null)
  const resultRef = useRef<ResumeSourceDiscovery | null>(null)
  resultRef.current = result
  const [error, setError] = useState<string | null>(null)
  const [scanning, setScanning] = useState(false)
  const [busy, setBusy] = useState(false)
  const [profiles, setProfiles] = useState<AgentProfile[]>([])
  const [defaultProfileId, setDefaultProfileId] = useState<string | null>(null)
  const [profilePhase, setProfilePhase] = useState<'loading' | 'ready' | 'error'>('loading')
  const [profileError, setProfileError] = useState<string | null>(null)
  const [selectedProfileId, setSelectedProfileId] = useState<string | null>(null)

  const [ownerToken, setOwnerToken] = useState('')
  const runScan = useCallback(async (): Promise<void> => {
    setOwnerToken('')
    const requestGeneration = ++generation.current
    const previous = discoveryId.current
    discoveryId.current = null
    if (previous !== null) void app.resumeSources.cancel(previous).catch(() => undefined)
    setError(null)
    setScanning(true)
    if (resultRef.current === null) {
      setPhase('loading')
    }
    try {
      const binding = await app.resumeSources.binding(projectId)
      if (requestGeneration !== generation.current || !openRef.current) {
        return
      }
      if (!binding.templateId) {
        setResult(null)
        setPhase('not-configured')
        return
      }
      const requestId = `resume-modal-${Date.now()}-${Math.random().toString(36).slice(2)}`
      discoveryId.current = requestId
      const next = await app.resumeSources.discover(projectId, requestId)
      if (requestGeneration !== generation.current || !openRef.current) {
        return
      }
      setResult(next)
      setPhase('ready')
    } catch (cause) {
      if (requestGeneration !== generation.current || !openRef.current) {
        return
      }
      setResult(null)
      setError(errorMessage(cause, 'Failed to discover work records.'))
      setPhase('error')
    } finally {
      if (requestGeneration === generation.current) {
        setScanning(false)
      }
    }
  }, [app, projectId])

  useEffect(() => {
    openRef.current = true
    return () => {
      openRef.current = false
      generation.current += 1
    }
  }, [])

  useEffect(() => {
    void runScan()
    return () => {
      generation.current += 1
      const requestId = discoveryId.current
      discoveryId.current = null
      if (requestId !== null) void app.resumeSources.cancel(requestId).catch(() => undefined)
    }
  }, [app, runScan])

  useEffect(() => {
    let active = true
    void app.agentProfiles
      .get(projectId)
      .then((loaded) => {
        if (!active || !openRef.current) {
          return
        }
        setProfiles(loaded.profiles)
        setDefaultProfileId(loaded.defaultId)
        const preferred =
          loaded.profiles.find((profile) => profile.id === loaded.defaultId) ?? loaded.profiles[0]
        setSelectedProfileId(preferred?.id ?? null)
        setProfilePhase('ready')
      })
      .catch((loadError: unknown) => {
        if (!active || !openRef.current) {
          return
        }
        setProfilePhase('error')
        setProfileError(errorMessage(loadError, 'Failed to load agent profiles.'))
      })
    return () => {
      active = false
    }
  }, [app, projectId])

  function requestCancel(): void {
    if (busyRef.current) {
      return
    }
    onCancel()
  }

  const { onKeyDown: handleKeyDown } = useDialogFocusTrap({
    containerRef: dialogRef,
    initialFocusRef: cancelRef,
    onEscape: requestCancel,
  })

  async function handleConfirm(): Promise<void> {
    if (!canConfirm || busyRef.current || chosen === null || selectedProfileId === null) {
      return
    }
    busyRef.current = true
    setBusy(true)
    setError(null)
    try {
      const requestId = `resume-prep-${Date.now()}-${Math.random().toString(36).slice(2)}`
      const prompt = await app.resumeSources.prepare(projectId, chosen.token, requestId)
      if (!openRef.current) return
      const input: KanbanLaunchTaskInput = {
        selection: { origin: 'kanban', token: chosen.token },
        projectId,
        itemId: item.id,
        ref: item.ref,
        profileId: selectedProfileId,
        attemptId: crypto.randomUUID(),
        mode: draft ? 'resume-draft' : 'resume',
        prompt,
      }
      const launchResult = await app.kanban.launchTask(input)
      if (!openRef.current) {
        return
      }
      onLaunched?.({ ...launchResult, input })
    } catch (launchError: unknown) {
      if (!openRef.current) {
        return
      }
      busyRef.current = false
      setBusy(false)
      setError(errorMessage(launchError, 'Failed to resume the task.'))
    }
  }

  const options =
    result === null
      ? []
      : result.candidates.filter((candidate) => matchesResumeCandidateRef(item.ref, candidate.id))
  const copies =
    options.length > 1 &&
    options.every(
      (option) => option.worktree && option.id.toLowerCase() === options[0].id.toLowerCase(),
    ) &&
    new Set(options.map((option) => option.worktree?.directory)).size === options.length
  const chosen =
    options.length === 1
      ? options[0]
      : copies
        ? (options.find((o) => o.token === ownerToken) ?? null)
        : null
  const blocked = chosen === null ? null : blockedRecordText(chosen, taskSnapshot)
  const canConfirm =
    phase === 'ready' &&
    !busy &&
    !scanning &&
    chosen !== null &&
    profilePhase === 'ready' &&
    selectedProfileId !== null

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
          aria-labelledby="kanban-resume-title"
          aria-describedby={
            draft ? 'kanban-resume-task kanban-resume-draft-hint' : 'kanban-resume-task'
          }
          aria-busy={busy}
          onKeyDown={handleKeyDown}
          className="w-[min(28rem,92vw)] rounded-lg border border-edge bg-panel p-5 shadow-xl"
          data-testid={TEST_ID.kanbanResumeDialog}
        >
          <h2 id="kanban-resume-title" className="text-[14.7px] font-semibold text-ink">
            {draft ? 'Resume task without sending' : 'Resume task'}
          </h2>
          <p
            id="kanban-resume-task"
            className="mt-2 whitespace-pre-wrap break-words text-[12.6px] text-ink"
            data-testid={TEST_ID.kanbanResumeTask}
          >
            {item.ref}: {item.title}
          </p>
          {draft ? (
            <p
              id="kanban-resume-draft-hint"
              className="mt-2 text-[12.6px] text-ink-secondary"
              data-testid={TEST_ID.kanbanResumeDraftHint}
            >
              The resume instruction is pasted into the console without sending.
            </p>
          ) : null}

          {phase === 'loading' ? (
            <p
              className="mt-3 text-[12.6px] text-ink-secondary"
              data-testid={TEST_ID.kanbanResumeLoading}
            >
              Reading work records...
            </p>
          ) : null}

          {phase === 'not-configured' ? (
            <div className="mt-3 text-[12.6px]">
              <p className="text-ink-secondary">
                No work record source is configured for this project.
              </p>
              <button
                type="button"
                className="mt-2 h-control rounded-md bg-button px-4 text-ink hover:bg-button-hover focus-visible:outline focus-visible:outline-info"
                data-testid={TEST_ID.kanbanResumeConfigure}
                onClick={onConfigureHandoffs}
              >
                Configure Resume
              </button>
            </div>
          ) : null}

          {phase === 'ready' && result !== null ? (
            <>
              {result.rejections.length > 0 ? (
                <ul
                  className="mt-3 list-none space-y-1 text-[12.6px] text-warning"
                  data-testid={TEST_ID.kanbanResumeWarnings}
                >
                  {result.rejections.map((rejection) => {
                    const label =
                      'name' in rejection && typeof rejection.name === 'string'
                        ? rejection.name
                        : rejection.path
                    return (
                      <li key={rejection.path}>
                        {label}: {rejection.reason}
                      </li>
                    )
                  })}
                </ul>
              ) : null}
              {copies && (
                <label className="mt-3 block text-sm">
                  Worktree
                  <select
                    className="mt-1 w-full bg-group"
                    value={ownerToken}
                    disabled={scanning || busy}
                    onChange={(event) => setOwnerToken(event.target.value)}
                  >
                    <option value="">Choose a worktree</option>
                    {options.map((option) => (
                      <option key={option.token} value={option.token}>
                        {option.worktree?.branch} {option.worktree?.directory}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {options.length === 0 ? (
                <p
                  className="mt-3 text-[12.6px] text-ink-secondary"
                  data-testid={TEST_ID.kanbanResumeEmpty}
                >
                  No work record found for this work item.
                </p>
              ) : chosen !== null ? (
                <div
                  className="mt-3 min-w-0 break-words text-[12.6px] text-ink-secondary"
                  data-testid={TEST_ID.kanbanResumeContext}
                >
                  <p>Work record: {chosen.id}</p>
                  {chosen.worktree && (
                    <p>
                      {chosen.worktree.branch} {chosen.worktree.directory}
                    </p>
                  )}
                  <p className="whitespace-pre-wrap">{chosen.displayPath}</p>
                  {blocked !== null ? (
                    <p
                      className="max-h-48 overflow-y-auto whitespace-pre-wrap text-warning"
                      data-testid={TEST_ID.kanbanResumeBlocked}
                    >
                      {blocked}
                    </p>
                  ) : null}
                  <p>Updated {new Date(chosen.modifiedAt).toLocaleString()}</p>
                </div>
              ) : copies ? null : (
                <div
                  className="mt-3 min-w-0 break-words text-[12.6px] text-warning"
                  role="alert"
                  data-testid={TEST_ID.kanbanResumeAmbiguous}
                >
                  <p>Multiple work records match this work item.</p>
                  <ul className="mt-2 max-h-48 list-none space-y-2 overflow-y-auto">
                    {options.map((option) => (
                      <li key={option.token}>
                        <p>{option.id}</p>
                        <p className="whitespace-pre-wrap">{option.displayPath}</p>
                      </li>
                    ))}
                  </ul>
                  <p className="mt-2">
                    Correct the work records or work record source, then refresh.
                  </p>
                </div>
              )}
            </>
          ) : null}

          {profilePhase === 'loading' ? (
            <p className="mt-3 text-[12.6px] text-ink-secondary">Loading agent profiles…</p>
          ) : null}
          {profilePhase === 'error' ? (
            <p
              className="mt-3 text-[12.6px] text-error"
              role="alert"
              data-testid={TEST_ID.kanbanResumeProfileError}
            >
              {profileError}
            </p>
          ) : null}
          {profilePhase === 'ready' && profiles.length === 0 ? (
            <NoAiProfiles
              textTestId={TEST_ID.kanbanResumeProfilesEmpty}
              buttonTestId={TEST_ID.kanbanResumeConfigureAgents}
              onChoose={onConfigureAgents}
            />
          ) : null}
          {profilePhase === 'ready' && profiles.length > 0 ? (
            <fieldset className="mt-3 min-w-0 border-0 p-0" disabled={busy}>
              <legend className="text-[12.6px] font-semibold text-ink">Agent profile</legend>
              <div className="mt-2 flex flex-col gap-1">
                {profiles.map((profile) => (
                  <label
                    key={profile.id}
                    className="flex items-center gap-2 text-[12.6px] text-ink"
                    data-testid={testIdFor.kanbanResumeProfile(profile.id)}
                  >
                    <input
                      type="radio"
                      name="kanban-resume-profile"
                      value={profile.id}
                      checked={selectedProfileId === profile.id}
                      onChange={() => {
                        setSelectedProfileId(profile.id)
                      }}
                    />
                    <span className="truncate">{profile.name}</span>
                    {profile.id === defaultProfileId ? (
                      <span className="ml-auto shrink-0 text-ink-secondary">Default</span>
                    ) : null}
                  </label>
                ))}
              </div>
            </fieldset>
          ) : null}

          {error !== null ? (
            <p
              className="mt-3 text-[12.6px] text-error"
              role="alert"
              data-testid={TEST_ID.kanbanResumeError}
            >
              {error}
            </p>
          ) : null}

          <div className="mt-4 flex justify-end gap-2">
            <button
              ref={cancelRef}
              type="button"
              disabled={busy}
              className="h-control rounded-md px-4 text-[12.6px] text-ink-secondary hover:bg-highlight hover:text-ink focus-visible:outline focus-visible:outline-info disabled:opacity-50"
              data-testid={TEST_ID.kanbanResumeCancel}
              onClick={requestCancel}
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={busy || scanning}
              className="h-control rounded-md px-4 text-[12.6px] text-ink-secondary hover:bg-highlight hover:text-ink focus-visible:outline focus-visible:outline-info disabled:opacity-50"
              data-testid={TEST_ID.kanbanResumeRefresh}
              onClick={() => {
                void runScan()
              }}
            >
              Refresh
            </button>
            <button
              type="button"
              className="h-control rounded-md bg-button px-4 text-[12.6px] text-ink hover:bg-button-hover focus-visible:outline focus-visible:outline-info disabled:opacity-50"
              data-testid={TEST_ID.kanbanResumeConfirm}
              disabled={!canConfirm}
              onClick={() => {
                void handleConfirm()
              }}
            >
              {draft ? 'Resume without sending' : 'Resume'}
            </button>
          </div>
        </section>
      </div>
    </>
  )
}
