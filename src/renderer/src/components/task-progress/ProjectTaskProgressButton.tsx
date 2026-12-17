import type {
  AppApi,
  TaskProgressError,
  TaskProgressItem,
  TaskProgressSnapshot,
} from '@shared/ipc-contract'
import type React from 'react'
import { useEffect, useState } from 'react'
import { errorMessage } from '../../lib/app-error-message'
import { Icon } from '../../lib/icons'
import { useChatStore } from '../../stores/useChatStore'
import {
  TaskProgressArchivedBadge,
  TaskProgressDetails,
  TaskProgressStatus,
  TaskProgressTitle,
} from './TaskProgressDetails'
import { useTaskProgressPanel } from './useTaskProgressPanel'
import './TaskProgressButton.css'

interface Props {
  taskProgress: AppApi['taskProgress']
  projectId: string
  bindingRevision: number
  readError?: string
  onOpenSettings: () => void
}

type BindingResult =
  | { kind: 'ready'; adapterId: string | null }
  | { kind: 'error'; message: string }

const recordDiagnostics = {
  invalid: { label: 'Invalid record', fallback: 'The task record is invalid.' },
  unsupported: { label: 'Unsupported record', fallback: 'The record format is unsupported.' },
} as const

function snapshotErrorHeading(error: TaskProgressError | undefined): string {
  switch (error?.code) {
    case 'environment_unsupported':
      return 'Project environment is unsupported'
    case 'unsupported_source':
      return 'Task record source is unsupported'
    default:
      return 'Could not read task progress'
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

function RecordDetails({ task }: { task: TaskProgressItem }): React.JSX.Element {
  const diagnostic = task.recordState === 'valid' ? null : recordDiagnostics[task.recordState]
  return (
    <article className="task-progress-project-details min-w-0">
      <header className="flex items-start justify-between gap-3 border-b border-divider px-4 py-3">
        <h3 className="min-w-0 [overflow-wrap:anywhere]">
          <TaskProgressTitle identifier={task.ref ?? task.id} title={task.title} />
        </h3>
        <div className="flex shrink-0 items-center gap-1.5">
          {task.location === 'archived' ? <TaskProgressArchivedBadge /> : null}
          <TaskProgressStatus state={task.state} />
        </div>
      </header>
      {diagnostic ? (
        <div className="space-y-1 px-4 py-3">
          <p className="font-medium text-warning">{diagnostic.label}</p>
          <ul className="space-y-1 text-ink-secondary [overflow-wrap:anywhere]">
            {[...new Set(task.errors.length === 0 ? [diagnostic.fallback] : task.errors)].map(
              (message) => (
                <li key={message}>{message}</li>
              ),
            )}
          </ul>
        </div>
      ) : (
        <TaskProgressDetails
          key={task.id}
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
          showCurrentPhase
          reviews={task.reviews}
          corrections={task.corrections}
        />
      )}
    </article>
  )
}

function ProjectRecords({ snapshot }: { snapshot: TaskProgressSnapshot }): React.JSX.Element {
  const [showCompleted, setShowCompleted] = useState(false)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [selectionRemoved, setSelectionRemoved] = useState(false)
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

  return (
    <>
      {selectionRemoved ? (
        <p role="status" className="border-b border-divider px-4 py-2 text-sm text-ink-secondary">
          The selected task record is no longer available.
        </p>
      ) : null}
      <div className={selected === undefined ? undefined : 'task-progress-project-columns'}>
        <div className="min-w-0">
          <label className="flex cursor-pointer items-center gap-2 border-b border-divider px-4 py-2 text-sm">
            <input
              type="checkbox"
              checked={showCompleted}
              onChange={(event) => setShowCompleted(event.currentTarget.checked)}
            />
            Show completed
          </label>
          {visible.length === 0 ? (
            <p className="px-4 py-3 text-sm text-ink-secondary">
              {tasks.length === 0 ? 'No task records.' : 'No records match the filter.'}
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
                    className="flex w-full items-start justify-between gap-2 rounded-md p-2 text-left hover:bg-highlight focus-visible:outline focus-visible:outline-accent aria-pressed:bg-highlight"
                    onClick={() => {
                      setSelectedId(task.id)
                      setSelectionRemoved(false)
                    }}
                  >
                    <span className="min-w-0 [overflow-wrap:anywhere]">
                      <TaskProgressTitle identifier={task.ref ?? task.id} title={task.title} />
                    </span>{' '}
                    <span className="flex shrink-0 flex-col items-end gap-1">
                      <TaskProgressStatus state={task.state} />
                      {task.recordState !== 'valid' ? (
                        <span className="text-xs text-warning">
                          {recordDiagnostics[task.recordState].label}
                        </span>
                      ) : null}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
        {selected ? <RecordDetails task={selected} /> : null}
      </div>
    </>
  )
}

export function ProjectTaskProgressButton({
  taskProgress,
  projectId,
  bindingRevision,
  readError,
  onOpenSettings,
}: Props): React.JSX.Element {
  const panel = useTaskProgressPanel()
  const observedSnapshot = useChatStore((state) => state.taskSnapshots[projectId])
  const observedAdapterId = observedSnapshot?.adapterId
  const [bindingRead, setBindingRead] = useState<{
    revision: number
    observedAdapterId: string | undefined
    result: BindingResult
  }>()

  useEffect(() => {
    let active = true
    const settle = (result: BindingResult): void => {
      if (active) setBindingRead({ revision: bindingRevision, observedAdapterId, result })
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
  }, [taskProgress, projectId, bindingRevision, observedAdapterId])

  const binding =
    bindingRead?.revision === bindingRevision && bindingRead.observedAdapterId === observedAdapterId
      ? bindingRead.result
      : undefined
  const unconfigured = binding?.kind === 'ready' && binding.adapterId === null
  const snapshot =
    binding?.kind === 'ready' && binding.adapterId !== observedAdapterId
      ? undefined
      : observedSnapshot
  const successfulSnapshot = snapshot && snapshot.receivedAt !== null ? snapshot : undefined
  const error =
    snapshot?.error?.message ?? (binding?.kind === 'error' ? binding.message : readError)
  const stale = snapshot?.status === 'stale' && successfulSnapshot !== undefined

  return (
    <>
      <button
        ref={panel.buttonRef}
        type="button"
        className="nk-tb inline-flex shrink-0 items-center gap-2"
        onClick={panel.toggle}
        aria-expanded={panel.isOpen}
        aria-controls={panel.isOpen ? panel.panelId : undefined}
      >
        <Icon.activity size={15} aria-hidden="true" />
        Task progress
        <Icon.chevronDown
          aria-hidden="true"
          size={14}
          className={panel.isOpen ? 'rotate-180' : undefined}
        />
      </button>
      {panel.isOpen ? (
        <section
          ref={panel.panelRef}
          id={panel.panelId}
          className="task-progress-panel task-progress-project-panel no-drag fixed z-30 overflow-y-auto overscroll-contain rounded-lg border border-edge bg-panel text-sm text-ink shadow-lg"
          // biome-ignore lint/a11y/noNoninteractiveTabindex: Keyboard users need to focus the scrollable region.
          tabIndex={0}
          aria-labelledby={panel.headingId}
        >
          <header className="flex items-center justify-between gap-3 border-b border-divider px-4 py-2">
            <h2 id={panel.headingId} className="font-semibold">
              Task progress
            </h2>
            <button
              type="button"
              className="nk-tb !p-1"
              aria-label="Close task progress"
              onClick={panel.close}
            >
              <Icon.close size={16} aria-hidden="true" />
            </button>
          </header>
          {unconfigured ? (
            <div className="space-y-2 px-4 py-3">
              <p>No task progress adapter is configured.</p>
              <button
                type="button"
                className="nk-tb"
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
              {error !== undefined || stale ? (
                <div
                  role="status"
                  className="border-b border-divider bg-highlight px-4 py-2 text-xs"
                >
                  <p className="font-medium text-warning">
                    {stale ? 'Out of date' : snapshotErrorHeading(snapshot?.error)}
                  </p>
                  {stale &&
                  (snapshot?.error?.code === 'environment_unsupported' ||
                    snapshot?.error?.code === 'unsupported_source') ? (
                    <p className="font-medium text-ink-secondary">
                      {snapshotErrorHeading(snapshot.error)}
                    </p>
                  ) : null}
                  {error !== undefined ? (
                    <p className="text-ink-secondary [overflow-wrap:anywhere]">{error}</p>
                  ) : null}
                </div>
              ) : null}
              {successfulSnapshot ? (
                <ProjectRecords
                  key={JSON.stringify([bindingRevision, successfulSnapshot.adapterId])}
                  snapshot={successfulSnapshot}
                />
              ) : error === undefined ? (
                <p role="status" className="px-4 py-3 text-sm text-ink-secondary">
                  {binding === undefined
                    ? 'Loading task progress settings…'
                    : 'Waiting for task progress…'}
                </p>
              ) : null}
            </>
          )}
        </section>
      ) : null}
    </>
  )
}
