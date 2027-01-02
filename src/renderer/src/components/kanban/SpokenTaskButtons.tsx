import type React from 'react'
import { useEffect, useLayoutEffect, useRef } from 'react'
import type { UseDictationReturn } from '../../hooks/useDictation'
import { cn } from '../../lib/cn'
import { Icon } from '../../lib/icons'
import { TEST_ID } from '../../lib/test-ids'
import { TaskIcon } from './TaskIcon'

// The microphone beside New task (spec kanban-ai-dictation, Task from the
// toolbar microphone, NEKODE-277). useSpokenTask owns the dictation.

export type SpokenTaskPhase = 'idle' | 'recording' | 'writing' | 'adding'

export interface SpokenTaskControl {
  /** `adding`: the tracker has the request, so it cannot be withdrawn. */
  phase: SpokenTaskPhase
  seconds: number
  /** Why the microphone is inactive; null when it works. */
  off: string | null
  /** Live 0..1 microphone level while recording, delivered without a render. */
  subscribeLevel?: UseDictationReturn['subscribeLevel']
  /** Starts a recording, or stops the running one. */
  toggle: () => void
  cancel: () => void
}

const DIVIDER = <span aria-hidden="true" className="nk-btn-divider h-4 w-px bg-edge" />

export const TASK_ALREADY_ADDED = 'The task is already being added.'

const STATUS: Record<SpokenTaskPhase, string> = {
  idle: '',
  recording: 'Recording.',
  writing: 'Adding task.',
  adding: 'Adding task.',
}

/** Group of New task and the microphone. */
export function AddTaskGroup({
  newTask,
  control,
}: {
  /** The New task button; null while it is not shown, as over the details of a task. */
  newTask: React.ReactNode
  control: SpokenTaskControl
}): React.JSX.Element | null {
  const { phase, seconds, off, subscribeLevel, toggle, cancel } = control
  const voiceRef = useRef<HTMLButtonElement>(null)
  const levelMeterRef = useRef<HTMLSpanElement | null>(null)
  const focused = useRef(false)
  const idle = phase === 'idle'
  const recording = phase === 'recording'
  // A running dictation can always be stopped, also without New task.
  const visible = newTask !== null || !idle

  // Live microphone meter updates one CSS variable per worklet message so it
  // never re-renders the toolbar (NEKODE-327).
  useEffect(() => {
    if (!recording || !subscribeLevel) return
    return subscribeLevel((next) => {
      const level = Number.isFinite(next) ? Math.min(1, Math.max(0, next)) : 0
      levelMeterRef.current?.style.setProperty('--dictation-level', level.toFixed(3))
    })
  }, [recording, subscribeLevel])

  // The end of a dictation removes Cancel, and over the details of a task both
  // buttons: the focus goes to the microphone, else to Back.
  useLayoutEffect(() => {
    if (!idle || !focused.current || document.activeElement !== document.body) return
    focused.current = false
    const back = document.querySelector<HTMLElement>(
      `.nk-action-row [data-testid="${TEST_ID.kanbanReviewBack}"]`,
    )
    ;(visible ? voiceRef.current : back)?.focus()
  }, [idle, visible])

  if (!visible) return null
  const working = phase === 'writing' || phase === 'adding'
  const time = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
  const track = {
    onFocus: () => {
      focused.current = true
    },
    onBlur: () => {
      focused.current = false
    },
    onKeyDown: (event: React.KeyboardEvent) => {
      if (event.key !== 'Escape' || idle) return
      event.preventDefault()
      event.stopPropagation()
      cancel()
    },
    // An open panel leaves Escape to the running dictation.
    'data-takes-escape': idle ? undefined : '',
  }
  return (
    // biome-ignore lint/a11y/useSemanticElements: a toolbar group, not a form fieldset.
    <div className="nk-btn-group shrink-0" role="group" aria-label="Add a task">
      {newTask}
      {newTask === null ? null : DIVIDER}
      <button
        ref={voiceRef}
        type="button"
        className={cn(
          'nk-tb !px-2',
          !idle && 'w-24 justify-center tabular-nums',
          // The base style of buttons sets a pointer that only `!` overrides.
          working && '!cursor-progress',
          idle && 'aria-disabled:!cursor-not-allowed aria-disabled:text-ink-disabled',
          phase === 'recording' ? '!text-error' : 'text-ink-secondary',
        )}
        data-testid={TEST_ID.kanbanSpokenTask}
        data-phase={phase}
        aria-label={
          idle ? 'Dictate new task' : phase === 'recording' ? 'Stop and add task' : 'Adding task…'
        }
        title={
          idle
            ? (off ?? 'Dictate a new task. AI writes it and adds it to Todo.')
            : phase === 'recording'
              ? 'Stop and add the task (Esc cancels)'
              : undefined
        }
        aria-disabled={working || (idle && off !== null) || undefined}
        onClick={toggle}
        {...track}
      >
        {idle ? (
          <>
            <TaskIcon icon={Icon.dictation} size={15} />
            <TaskIcon icon={Icon.sparkles} size={12} className="nk-task-voice-ai -ml-1" />
          </>
        ) : phase === 'recording' ? (
          <>
            <span
              ref={levelMeterRef}
              className="nk-dictation-level"
              data-testid={TEST_ID.kanbanSpokenTaskLevel}
              aria-hidden="true"
            >
              <span />
              <span />
              <span />
              <span />
            </span>
            <span aria-hidden="true">{time}</span>
          </>
        ) : (
          <>
            <Icon.running size={14} aria-hidden className="animate-spin" />
            <span aria-hidden="true">Adding…</span>
          </>
        )}
      </button>
      {idle ? null : (
        <>
          {DIVIDER}
          <button
            type="button"
            className="nk-tb !px-2 text-ink-secondary aria-disabled:!cursor-not-allowed aria-disabled:text-ink-disabled"
            data-testid={TEST_ID.kanbanSpokenTaskCancel}
            aria-label="Cancel dictation"
            title={phase === 'adding' ? TASK_ALREADY_ADDED : 'Cancel (Esc)'}
            aria-disabled={phase === 'adding' || undefined}
            onClick={cancel}
            {...track}
          >
            <TaskIcon icon={Icon.close} size={15} />
          </button>
        </>
      )}
    </div>
  )
}

/** Stays mounted, so screen readers get each change of a dictation. */
export function SpokenTaskStatus({ phase }: { phase: SpokenTaskPhase }): React.JSX.Element {
  return (
    <p
      className="sr-only"
      role="status"
      aria-label="Task dictation"
      data-testid={TEST_ID.kanbanSpokenTaskStatus}
    >
      {STATUS[phase]}
    </p>
  )
}
