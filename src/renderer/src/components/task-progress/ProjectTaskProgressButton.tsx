import type {
  AppApi,
  TaskProgressError,
  TaskProgressItem,
  TaskProgressSnapshot,
} from '@shared/ipc-contract'
import type React from 'react'
import { useContext, useEffect, useRef, useState } from 'react'
import { createPortal, flushSync } from 'react-dom'
import { errorMessage } from '../../lib/app-error-message'
import { Icon } from '../../lib/icons'
import { useChatStore } from '../../stores/useChatStore'
import { TaskIcon, useMidnightTasks } from '../kanban/TaskIcon'
import { RecordPath } from './RecordPath'
import {
  TaskProgressArchivedBadge,
  TaskProgressDetails,
  TaskProgressHeader,
  TaskProgressStatus,
  TaskProgressTitle,
} from './TaskProgressDetails'
import { InlineCodeText } from './TaskProgressText'
import { TaskProgressSlot, useTaskProgressPanel } from './useTaskProgressPanel'
import './TaskProgressButton.css'

interface Props {
  taskProgress: AppApi['taskProgress']
  projectId: string
  bindingRevision: number
  readError?: string
  /** Requests one snapshot read; false when the project is not read. */
  onRefresh: () => Promise<boolean>
  /** Opens the file of a record in Code at its first line. */
  onOpenFile: (relativePath: string) => void
  onNotice: (message: string) => void
  onOpenSettings: () => void
}

type BindingResult =
  | { kind: 'ready'; adapterId: string | null }
  | { kind: 'error'; message: string }

const recordFallbacks = {
  invalid: 'The task record is invalid.',
  unsupported: 'The record format is unsupported.',
} as const

/** `Try again` in progress, or the reason why it requested no read. */
interface Retry {
  /** Snapshot at the start; another one is the result of a read. */
  from: TaskProgressSnapshot | undefined
  failure?: string
}

function snapshotErrorHeading(error: TaskProgressError | undefined): string {
  switch (error?.code) {
    case 'environment_unsupported':
      return 'Project environment is unsupported.'
    case 'unsupported_source':
      return 'Task record source is unsupported.'
    default:
      return 'Task progress could not be read.'
  }
}

function currentStep(task: TaskProgressItem): string | null {
  if (task.state === 'completed') return null
  if (task.currentStepId !== null) return task.currentStepId
  for (const phase of task.phases) {
    const pending = phase.steps.find((step) => !step.done)
    if (pending) return pending.id
  }
  return null
}

/** Why a record shows no steps; an invalid one also names the file to correct. */
function RecordProblem({
  task,
  fallback,
  onOpenFile,
  onNotice,
}: {
  task: TaskProgressItem
  fallback: string
  onOpenFile: (relativePath: string) => void
  onNotice: (message: string) => void
}): React.JSX.Element {
  const errors = task.errors.length === 0 ? [fallback] : [...new Set(task.errors)]
  // The messages and the file to correct read as one text, so each one ends as a sentence.
  const sentences = errors.map((message) => (/[.!?]$/.test(message) ? message : `${message}.`))
  return (
    <p className="nk-progress-quiet px-4 pb-3 text-ink-secondary [overflow-wrap:anywhere]">
      <InlineCodeText>{sentences.join(' ')}</InlineCodeText>
      {task.recordState === 'invalid' && task.path !== null ? (
        <>
          {' '}
          Correct <RecordPath path={task.path} onOpen={onOpenFile} onNotice={onNotice} /> to see its
          steps.
        </>
      ) : null}
    </p>
  )
}

function RecordDetails({
  task,
  listed,
  articleRef,
  onDetailsShown,
  onOpenFile,
  onNotice,
}: {
  task: TaskProgressItem
  /** The list has a row with the state of this record. */
  listed: boolean
  articleRef: React.Ref<HTMLElement>
  onDetailsShown: () => void
  onOpenFile: (relativePath: string) => void
  onNotice: (message: string) => void
}): React.JSX.Element {
  const archived = task.location === 'archived'
  const heading = (
    <h3>
      <TaskProgressTitle identifier={task.ref ?? task.id} title={task.title} inline />
    </h3>
  )
  const badges = (
    <div
      className="task-progress-record-badges flex flex-wrap items-center gap-1.5"
      data-archived={archived ? true : undefined}
      data-unlisted={listed ? undefined : true}
    >
      <span className="task-progress-record-state">
        <TaskProgressStatus state={task.state} recordState={task.recordState} />
      </span>
      {archived ? <TaskProgressArchivedBadge /> : null}
    </div>
  )
  return (
    <article ref={articleRef} className="task-progress-project-details min-w-0">
      {task.recordState !== 'valid' ? (
        <>
          <TaskProgressHeader heading={heading}>{badges}</TaskProgressHeader>
          <RecordProblem
            task={task}
            fallback={recordFallbacks[task.recordState]}
            onOpenFile={onOpenFile}
            onNotice={onNotice}
          />
        </>
      ) : (
        <TaskProgressDetails
          key={task.id}
          heading={heading}
          badges={badges}
          onDetailsShown={onDetailsShown}
          phases={task.phases}
          currentStepId={currentStep(task)}
          blockers={task.blockers}
          nextAction={task.nextAction}
          activity={task.activity}
          createdAt={task.createdAt}
          updatedAt={task.updatedAt}
          completedAt={task.completedAt}
          checkpoints={task.checkpoints}
          timing={task.timing}
          phaseHeading="h4"
          reviews={task.reviews}
          corrections={task.corrections}
        />
      )}
    </article>
  )
}

function ProjectRecords({
  snapshot,
  showCompleted,
  panelRef,
  onOpenFile,
  onNotice,
}: {
  snapshot: TaskProgressSnapshot
  showCompleted: boolean
  panelRef: React.RefObject<HTMLElement | null>
  onOpenFile: (relativePath: string) => void
  onNotice: (message: string) => void
}): React.JSX.Element {
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [selectionRemoved, setSelectionRemoved] = useState(false)
  const columnsRef = useRef<HTMLDivElement>(null)
  const recordRef = useRef<HTMLElement>(null)
  const { tasks } = snapshot
  const selected = tasks.find((task) => task.id === selectedId)
  if (
    selectedId !== null &&
    selected === undefined &&
    !snapshot.error &&
    snapshot.status === 'ok'
  ) {
    // The observer omits a missing record only after the confirming read.
    setSelectedId(null)
    setSelectionRemoved(true)
  }
  const visible = showCompleted
    ? tasks
    : tasks.filter((task) => task.recordState !== 'valid' || task.state !== 'completed')

  // In one column the record is under the list. The container query in
  // TaskProgressButton.css owns the switch to a grid, so ask the layout.
  const scrollToRecord = (): void => {
    const panel = panelRef.current
    const columns = columnsRef.current
    const record = recordRef.current
    if (panel === null || columns === null || record === null) return
    if (getComputedStyle(columns).display === 'grid') return
    panel.scrollTop += record.getBoundingClientRect().top - panel.getBoundingClientRect().top
  }

  return (
    <>
      {selectionRemoved ? (
        <p
          role="status"
          className="nk-progress-quiet border-b border-divider px-4 py-2 text-sm text-ink-secondary"
        >
          The selected task record is no longer available.
        </p>
      ) : null}
      <div
        ref={columnsRef}
        className={
          selected === undefined && visible.length === 0
            ? undefined
            : 'task-progress-project-columns'
        }
      >
        <div className="min-w-0">
          {visible.length === 0 ? (
            <p className="nk-progress-quiet px-4 py-3 text-sm text-ink-secondary">
              {tasks.length === 0
                ? 'No work records yet. A record appears here when an agent starts a task.'
                : 'No records match the filter.'}
            </p>
          ) : (
            <ul
              aria-label="Task records"
              className="task-progress-project-list overflow-y-auto p-2"
            >
              {visible.map((task) => (
                <li key={task.id}>
                  <button
                    type="button"
                    aria-pressed={selectedId === task.id}
                    className="nk-progress-item flex w-full items-start justify-between gap-2 rounded-md p-2 text-left hover:bg-highlight focus-visible:outline focus-visible:outline-accent aria-pressed:bg-highlight"
                    onClick={() => {
                      flushSync(() => {
                        setSelectedId(task.id)
                        setSelectionRemoved(false)
                      })
                      scrollToRecord()
                    }}
                  >
                    <span className="nk-progress-item-title min-w-0 [overflow-wrap:anywhere]">
                      <TaskProgressTitle identifier={task.ref ?? task.id} title={task.title} />
                    </span>{' '}
                    <TaskProgressStatus state={task.state} recordState={task.recordState} />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
        {selected ? (
          <RecordDetails
            task={selected}
            listed={visible.includes(selected)}
            articleRef={recordRef}
            onDetailsShown={scrollToRecord}
            onOpenFile={onOpenFile}
            onNotice={onNotice}
          />
        ) : visible.length > 0 ? (
          <p className="nk-progress-quiet task-progress-project-details px-4 py-3 text-ink-secondary">
            Choose a task to see its steps.
          </p>
        ) : null}
      </div>
    </>
  )
}

export function ProjectTaskProgressButton({
  taskProgress,
  projectId,
  bindingRevision,
  readError,
  onRefresh,
  onOpenFile,
  onNotice,
  onOpenSettings,
}: Props): React.JSX.Element {
  const slot = useContext(TaskProgressSlot)
  // In NeKode Midnight the panel stands above the board; in other themes it floats at the button.
  const pushesBoard = useMidnightTasks() && slot !== null
  // A panel that closed on a click in the board would move the board under the pointer.
  const panel = useTaskProgressPanel(pushesBoard)
  /** Records whose completed ones are shown; other records start without them. */
  const [completedFor, setCompletedFor] = useState<string | null>(null)
  if (!panel.isOpen && completedFor !== null) setCompletedFor(null)
  const observedSnapshot = useChatStore((state) => state.taskSnapshots[projectId])
  const observedAdapterId = observedSnapshot?.adapterId
  const [bindingRead, setBindingRead] = useState<{
    revision: number
    attempt: number
    observedAdapterId: string | undefined
    result: BindingResult
  }>()
  // `Try again` reads the binding once more.
  const [bindingAttempt, setBindingAttempt] = useState(0)
  const [retry, setRetry] = useState<Retry | null>(null)

  useEffect(() => {
    let active = true
    const settle = (result: BindingResult): void => {
      if (active) {
        setBindingRead({
          revision: bindingRevision,
          attempt: bindingAttempt,
          observedAdapterId,
          result,
        })
      }
    }
    taskProgress.getBinding(projectId).then(
      ({ adapterId }) => settle({ kind: 'ready', adapterId }),
      (error: unknown) =>
        settle({
          kind: 'error',
          message: errorMessage(error, 'Could not read the task progress settings.'),
        }),
    )
    return () => {
      active = false
    }
  }, [taskProgress, projectId, bindingRevision, bindingAttempt, observedAdapterId])

  const binding =
    bindingRead?.revision === bindingRevision &&
    bindingRead.attempt === bindingAttempt &&
    bindingRead.observedAdapterId === observedAdapterId
      ? bindingRead.result
      : undefined
  const unconfigured = binding?.kind === 'ready' && binding.adapterId === null
  const snapshot =
    binding?.kind === 'ready' && binding.adapterId !== observedAdapterId
      ? undefined
      : observedSnapshot
  const successfulSnapshot = snapshot && snapshot.receivedAt !== null ? snapshot : undefined
  const recordsKey = JSON.stringify([bindingRevision, successfulSnapshot?.adapterId])
  const showCompleted = completedFor === recordsKey
  const waiting = retry !== null && retry.from === observedSnapshot && !unconfigured
  const retryFailure = waiting ? retry.failure : undefined
  const reading =
    retry !== null &&
    !unconfigured &&
    (binding === undefined || (waiting && retryFailure === undefined))
  const bindingError = binding?.kind === 'error' ? binding.message : undefined
  const error =
    retryFailure === undefined
      ? (snapshot?.error?.message ?? bindingError ?? readError)
      : (bindingError ?? retryFailure)
  const stale = snapshot?.status === 'stale' && successfulSnapshot !== undefined

  const tryAgain = (): void => {
    if (reading) return
    // The button goes away; the focus goes on to the result, unless it is moved.
    panel.panelRef.current?.focus({ preventScroll: true })
    const started: Retry = { from: observedSnapshot }
    const fail = (failure: string): void =>
      setRetry((current) => (current === started ? { ...started, failure } : current))
    setRetry(started)
    setBindingAttempt((attempt) => attempt + 1)
    onRefresh().then(
      (requested) => {
        if (!requested) fail('NeKode does not read the task progress of this project.')
      },
      (reason: unknown) => fail(errorMessage(reason, 'Failed to load task progress.')),
    )
  }

  const wasReadingRef = useRef(false)
  useEffect(() => {
    const finished = wasReadingRef.current && !reading
    wasReadingRef.current = reading
    const element = panel.panelRef.current
    if (finished && retryFailure === undefined) setRetry(null)
    if (!finished || element === null || document.activeElement !== element) return
    const target =
      element.querySelector<HTMLElement>('.task-progress-project-list button') ??
      // `Show completed` is in the header, before Close.
      element.querySelector<HTMLElement>('header input, .task-progress-project-content button')
    target?.focus()
  }, [reading, retryFailure, panel.panelRef])

  const openFile = (relativePath: string): void => {
    panel.close()
    onOpenFile(relativePath)
  }

  const content = panel.isOpen ? (
    <section
      ref={panel.panelRef}
      id={panel.panelId}
      className="task-progress-panel task-progress-project-panel no-drag fixed z-30 overflow-y-auto overscroll-contain rounded-lg border border-edge bg-panel text-sm text-ink shadow-lg"
      // biome-ignore lint/a11y/noNoninteractiveTabindex: Keyboard users need to focus the scrollable region.
      tabIndex={0}
      aria-labelledby={panel.headingId}
    >
      <header className="nk-progress-head flex items-center justify-between gap-3 border-b border-divider px-4 py-2">
        <h2 id={panel.headingId} className="font-semibold">
          Task progress
        </h2>
        <div className="flex items-center gap-1">
          {!unconfigured && successfulSnapshot && successfulSnapshot.tasks.length > 0 ? (
            <label className="nk-progress-completed flex cursor-pointer items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={showCompleted}
                onChange={(event) =>
                  setCompletedFor(event.currentTarget.checked ? recordsKey : null)
                }
              />
              Show completed
            </label>
          ) : null}
          <button
            type="button"
            className="nk-tb nk-progress-close !p-1"
            aria-label="Close task progress"
            onClick={panel.close}
          >
            <TaskIcon icon={Icon.close} size={16} />
          </button>
        </div>
      </header>
      <div className="task-progress-project-content">
        {unconfigured ? (
          <div className="nk-progress-problem space-y-2 px-4 py-3">
            <p>Task progress is not set up for this project.</p>
            <button
              type="button"
              className="nk-tb nk-task-button nk-task-button-outline"
              onClick={() => {
                panel.close()
                onOpenSettings()
              }}
            >
              Open Step progress settings
            </button>
          </div>
        ) : (
          <>
            {reading ? (
              <p
                role="status"
                className="nk-progress-quiet flex items-center gap-2 border-b border-divider px-4 py-3 text-sm text-ink-secondary"
              >
                <Icon.running size={14} aria-hidden="true" className="motion-safe:animate-spin" />
                Reading task progress…
              </p>
            ) : error !== undefined || stale ? (
              <div className="nk-progress-problem space-y-2 border-b border-divider bg-highlight px-4 py-2 text-xs">
                <div role="status">
                  {stale ? (
                    <>
                      <p className="nk-progress-error font-medium text-warning">Out of date</p>
                      {snapshot?.error?.code === 'environment_unsupported' ||
                      snapshot?.error?.code === 'unsupported_source' ? (
                        <p className="font-medium text-ink-secondary">
                          {snapshotErrorHeading(snapshot.error)}
                        </p>
                      ) : null}
                      {error !== undefined ? (
                        <p className="text-ink-secondary [overflow-wrap:anywhere]">{error}</p>
                      ) : null}
                    </>
                  ) : (
                    <p className="nk-progress-error flex items-start gap-2 font-medium text-warning">
                      <TaskIcon icon={Icon.fail} size={16} className="shrink-0" />
                      <span className="min-w-0 [overflow-wrap:anywhere]">
                        {snapshotErrorHeading(snapshot?.error)}{' '}
                        <span className="nk-progress-reason font-normal text-ink-secondary">
                          {error}
                        </span>
                      </span>
                    </p>
                  )}
                </div>
                <button
                  type="button"
                  className="nk-tb nk-task-button nk-task-button-outline"
                  onClick={tryAgain}
                >
                  Try again
                </button>
              </div>
            ) : null}
            {successfulSnapshot ? (
              <ProjectRecords
                key={recordsKey}
                snapshot={successfulSnapshot}
                showCompleted={showCompleted}
                panelRef={panel.panelRef}
                onOpenFile={openFile}
                onNotice={onNotice}
              />
            ) : error === undefined && !reading ? (
              <p role="status" className="nk-progress-quiet px-4 py-3 text-sm text-ink-secondary">
                {binding === undefined
                  ? 'Loading task progress settings…'
                  : 'Waiting for task progress…'}
              </p>
            ) : null}
          </>
        )}
      </div>
    </section>
  ) : null

  return (
    <>
      <button
        ref={panel.buttonRef}
        type="button"
        className="nk-tb nk-progress-toggle inline-flex shrink-0 items-center gap-2"
        onClick={panel.toggle}
        aria-expanded={panel.isOpen}
        aria-controls={panel.isOpen ? panel.panelId : undefined}
      >
        <TaskIcon icon={Icon.activity} size={15} />
        Task progress
        <TaskIcon
          icon={Icon.chevronDown}
          size={14}
          className={panel.isOpen ? 'rotate-180' : undefined}
        />
      </button>
      {pushesBoard ? createPortal(content, slot) : content}
    </>
  )
}
