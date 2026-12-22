import type { DictationDestination } from '@shared/contracts/dictation-contract'
import { useEffect, useRef, useState } from 'react'
import type { UseDictationReturn } from '../../hooks/useDictation'

// Ownership of one dictation take by a new-task form (spec dictation-hotkey
// Behaviour 7). The take belongs to the form instance that started it:
// unmounting the form cancels it, and only that instance gets its transcript.

export type KanbanDictationField = 'title' | 'description'

/** Why both dictation buttons are disabled while the form creates the item. */
export const TASK_CREATING_REASON = 'The task is being created.'

export interface OwnDictationTake {
  /** This form's take is preparing, recording, or transcribing. */
  busy: boolean
  recording: boolean
  /** The controller's result is the one of this form's last take. */
  showsResult: boolean
  /** Starts a take and remembers the field; false when the controller is not ready. */
  start: (field: KanbanDictationField) => boolean
  stop: () => void
  /** Cancels this form's busy take; false when it has none. */
  cancel: () => boolean
}

export function useOwnDictationTake(
  dictation: UseDictationReturn | undefined,
  kind: Extract<DictationDestination['kind'], 'kanban-task' | 'kanban-task-ai'>,
  /** Gets a successful, non-empty transcript once. */
  onTranscript: (field: KanbanDictationField, text: string) => void,
): OwnDictationTake {
  /** This form's last own result, by identity (failed starts share sessionId ''). */
  const [ownResult, setOwnResult] = useState<UseDictationReturn['result']>(null)
  /** Field remembered when this form started its take; null without a take. */
  const ownTake = useRef<KanbanDictationField | null>(null)
  /** The result object shown when this form started its take: never its own.
      Identity, not sessionId: failed starts all carry an empty sessionId. */
  const priorResult = useRef<UseDictationReturn['result']>(null)
  /** The controller was busy with a take of this kind since this form started one. */
  const sawBusy = useRef(false)
  const onTranscriptRef = useRef(onTranscript)
  onTranscriptRef.current = onTranscript

  const busy =
    dictation?.isBusy === true && dictation.destination?.kind === kind && ownTake.current !== null

  useEffect(() => {
    if (ownTake.current === null || !dictation) return
    if (dictation.isBusy) {
      if (dictation.destination?.kind === kind) sawBusy.current = true
      return
    }
    const result = dictation.result
    const fresh = result !== priorResult.current
    if (!fresh || result?.destination?.kind !== kind) {
      // The controller settled without a result for this take (a start that
      // returned no session, also from a null result): release ownership so a
      // later take from another form is never mistaken for this one.
      if (sawBusy.current || fresh) ownTake.current = null
      return
    }
    const field = ownTake.current
    ownTake.current = null
    setOwnResult(result)
    if (result.outcome !== 'success' || result.text === '') return
    if (dictation.isInserted?.(result.sessionId)) return
    dictation.markInserted?.(result.sessionId)
    onTranscriptRef.current(field, result.text)
  }, [dictation, kind])

  // Unmounting the form cancels its own take (Behaviour 7).
  const dictationRef = useRef(dictation)
  dictationRef.current = dictation
  useEffect(
    () => () => {
      const control = dictationRef.current
      if (ownTake.current !== null && control?.isBusy) void control.cancel()
      ownTake.current = null
    },
    [],
  )

  return {
    busy,
    recording: busy && dictation?.isRecording === true,
    showsResult: dictation?.result != null && dictation.result === ownResult,
    start(field) {
      if (
        !dictation ||
        (dictation.state !== 'idle' &&
          dictation.state !== 'error' &&
          dictation.state !== 'cancelled')
      )
        return false
      ownTake.current = field
      priorResult.current = dictation.result
      sawBusy.current = false
      setOwnResult(null)
      void dictation.start({ kind })
      return true
    },
    stop() {
      if (busy && dictation?.isRecording) void dictation.stop()
    },
    cancel() {
      if (!busy || !dictation) return false
      void dictation.cancel()
      return true
    },
  }
}

/** Button text of a busy take. */
export function ownTakeLabel(dictation: UseDictationReturn, idle: string): string {
  if (dictation.isRecording)
    return (dictation.durationSeconds ?? 0) > 0
      ? `Recording (${dictation.durationSeconds}s)...`
      : 'Recording...'
  if (dictation.state === 'post_processing') return 'Processing...'
  return dictation.isTranscribing ? 'Transcribing...' : idle
}

/** Why another surface's take, or this form's take of the other kind, keeps the button disabled. */
export function otherTakeReason(destination: DictationDestination | null): string {
  switch (destination?.kind) {
    case 'quick-notes':
      return 'Dictation is active in Quick notes.'
    case 'kanban-task':
      return 'Dictation is active in a new task.'
    case 'kanban-task-ai':
      return 'AI Dictation is active in a new task.'
    default:
      return 'Dictation is active in a chat.'
  }
}

/** Warning text of a take's result. */
export function takeWarning(warning: string | null): string | null {
  return warning === 'post-processing-rejected'
    ? 'Safety guardrails preserved original transcript.'
    : warning
}
