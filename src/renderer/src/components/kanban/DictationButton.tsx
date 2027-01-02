import type { LucideIcon } from 'lucide-react'
import type React from 'react'
import { useEffect, useRef } from 'react'
import type { UseDictationReturn } from '../../hooks/useDictation'
import { Icon } from '../../lib/icons'
import { TaskIcon } from './TaskIcon'

/** A dictation control of the new-task form: level meter while recording, spinner while busy. */
export function DictationButton({
  icon: Glyph,
  label,
  title,
  disabled,
  refused = false,
  busy,
  recording,
  subscribeLevel,
  testId,
  onClick,
  ref,
}: {
  icon: LucideIcon
  label: string
  title: string
  disabled: boolean
  /** Looks inactive, but a click says why. */
  refused?: boolean
  busy: boolean
  recording: boolean
  subscribeLevel?: UseDictationReturn['subscribeLevel']
  testId: string
  onClick: () => void
  ref?: React.Ref<HTMLButtonElement>
}): React.JSX.Element {
  const levelMeterRef = useRef<HTMLSpanElement | null>(null)
  useEffect(() => {
    if (!recording || !subscribeLevel) return
    return subscribeLevel((next) => {
      const level = Number.isFinite(next) ? Math.min(1, Math.max(0, next)) : 0
      levelMeterRef.current?.style.setProperty('--dictation-level', level.toFixed(3))
    })
  }, [recording, subscribeLevel])
  return (
    <button
      ref={ref}
      type="button"
      className="nk-task-button flex h-control items-center gap-1.5 rounded-md px-4 text-ink-secondary hover:bg-highlight hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink disabled:opacity-50 aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
      data-testid={testId}
      title={title}
      disabled={disabled}
      aria-disabled={refused || undefined}
      aria-busy={busy}
      onClick={onClick}
    >
      {recording ? (
        <span ref={levelMeterRef} className="nk-dictation-level" aria-hidden="true">
          <span />
          <span />
          <span />
          <span />
        </span>
      ) : busy ? (
        <Icon.running size={14} className="animate-spin" aria-hidden />
      ) : (
        <TaskIcon icon={Glyph} size={14} />
      )}
      {label}
    </button>
  )
}
