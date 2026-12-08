import { isSurfaceDestination } from '@shared/contracts/dictation-contract'
import { useEffect, useRef, useState } from 'react'
import type { DesktopDictationControl } from '../../hooks/useDesktopDictation'
import type { UseDictationReturn } from '../../hooks/useDictation'

// Dictation into the Kanban new-task form (spec dictation-hotkey Behaviour
// 5-8). The take belongs to the form instance that started it: unmounting the
// form cancels it, and only that instance inserts its transcript.

export type KanbanDictationField = 'title' | 'description'

export interface KanbanTaskDictationOptions {
  dictation?: UseDictationReturn
  desktopDictation?: DesktopDictationControl
  /** True while the form creates the item. */
  creating: boolean
  /** Focuses a field with the caret at the end; false when it cannot. */
  focusField: (field: KanbanDictationField) => boolean
  /** Appends a successful transcript to the field. */
  append: (field: KanbanDictationField, text: string) => void
}

export interface KanbanTaskDictation {
  /** Whether the desktop (OpenWhispr) shortcut is the method in use. */
  desktop: boolean
  /** This form's own take is preparing, recording, or transcribing. */
  ownBusy: boolean
  recording: boolean
  disabled: boolean
  label: string
  title: string
  error: string | null
  warning: string | null
  /** Remembers the last focused text field (Behaviour 6). */
  noteFocus: (field: KanbanDictationField) => void
  /** What a click on the Dictation button does now. */
  activate: () => void
  /** Cancels this form's busy take; false when it has none. */
  cancelOwn: () => boolean
  subscribeLevel?: UseDictationReturn['subscribeLevel']
}

/** Appends with one separating space unless the field is empty or ends in whitespace. */
export function appendTranscript(current: string, text: string): string {
  if (current === '' || /\s$/.test(current)) return current + text
  return `${current} ${text}`
}

export function useKanbanTaskDictation({
  dictation,
  desktopDictation,
  creating,
  focusField,
  append,
}: KanbanTaskDictationOptions): KanbanTaskDictation {
  const [lastField, setLastField] = useState<KanbanDictationField>('title')
  /** This form's last own result, by identity (failed starts share sessionId ''). */
  const [ownResultObject, setOwnResultObject] = useState<UseDictationReturn['result']>(null)
  /** Field remembered when this form started its take; null without a take. */
  const ownTake = useRef<KanbanDictationField | null>(null)
  /** The result object shown when this form started its take: never its own.
      Identity, not sessionId: failed starts all carry an empty sessionId. */
  const priorResult = useRef<UseDictationReturn['result']>(null)
  /** The controller was busy with a kanban-task take since this form started one. */
  const sawBusy = useRef(false)
  const appendRef = useRef(append)
  appendRef.current = append

  // An unknown method choice (null) fails closed onto the desktop path, as
  // the chat prompt does.
  const desktop =
    desktopDictation !== undefined &&
    (desktopDictation.selected === true ||
      desktopDictation.selected === null ||
      dictation === undefined)

  const kanbanBusy = dictation?.isBusy === true && dictation.destination?.kind === 'kanban-task'
  const ownBusy = !desktop && kanbanBusy && ownTake.current !== null
  const otherBusy = !desktop && dictation?.isBusy === true && !ownBusy

  useEffect(() => {
    if (ownTake.current === null || !dictation) return
    if (dictation.isBusy) {
      if (dictation.destination?.kind === 'kanban-task') sawBusy.current = true
      return
    }
    const result = dictation.result
    const fresh = result !== priorResult.current
    if (!fresh || result?.destination?.kind !== 'kanban-task') {
      // The controller settled without a result for this take (a start that
      // returned no session, also from a null result): release ownership so a
      // later take from another form is never mistaken for this one.
      if (sawBusy.current || fresh) ownTake.current = null
      return
    }
    const field = ownTake.current
    ownTake.current = null
    setOwnResultObject(result)
    if (result.outcome !== 'success' || result.text === '') return
    if (dictation?.isInserted?.(result.sessionId)) return
    dictation?.markInserted?.(result.sessionId)
    appendRef.current(field, result.text)
  }, [dictation?.result, dictation])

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

  let disabled: boolean
  let title: string
  if (desktop) {
    disabled =
      creating ||
      !desktopDictation ||
      desktopDictation.disabledReason !== null ||
      desktopDictation.busy
    title =
      desktopDictation?.disabledReason ??
      'Send Ctrl + Super / Tap to OpenWhispr (F8). It pastes into the focused field.'
  } else if (!dictation) {
    disabled = true
    title = 'Dictation is not available.'
  } else if (otherBusy) {
    disabled = true
    title = isSurfaceDestination(dictation.destination)
      ? dictation.destination.kind === 'quick-notes'
        ? 'Dictation is active in Quick notes.'
        : 'Dictation is active in another new task.'
      : 'Dictation is active in a chat.'
  } else {
    disabled = creating || (ownBusy && !dictation.isRecording)
    title = ownBusy
      ? 'Click or press F8 to stop recording (or press Esc to cancel).'
      : 'Click or press F8 to dictate.'
  }

  let label = 'Dictation'
  if (desktop) {
    if (desktopDictation?.busy) label = 'Sending shortcut...'
  } else if (ownBusy && dictation) {
    if (dictation.isRecording) {
      label =
        (dictation.durationSeconds ?? 0) > 0
          ? `Recording (${dictation.durationSeconds}s)...`
          : 'Recording...'
    } else if (dictation.state === 'post_processing') label = 'Processing...'
    else if (dictation.isTranscribing) label = 'Transcribing...'
  }

  const ownResult =
    dictation?.result !== null &&
    dictation?.result !== undefined &&
    dictation.result === ownResultObject

  return {
    desktop,
    ownBusy,
    recording: ownBusy && dictation?.isRecording === true,
    disabled,
    label,
    title,
    error: desktop ? (desktopDictation?.error ?? null) : ownResult ? dictation.error : null,
    warning:
      !desktop && ownResult && dictation.warning
        ? dictation.warning === 'post-processing-rejected'
          ? 'Safety guardrails preserved original transcript.'
          : dictation.warning
        : null,
    noteFocus: setLastField,
    activate() {
      if (disabled) return
      if (desktop) {
        if (!desktopDictation || !focusField(lastField)) return
        void desktopDictation.activate()
        return
      }
      if (!dictation) return
      if (ownBusy) {
        if (dictation.isRecording) void dictation.stop()
        return
      }
      if (
        dictation.state !== 'idle' &&
        dictation.state !== 'error' &&
        dictation.state !== 'cancelled'
      )
        return
      ownTake.current = lastField
      priorResult.current = dictation.result
      sawBusy.current = false
      setOwnResultObject(null)
      void dictation.start({ kind: 'kanban-task' })
    },
    cancelOwn() {
      if (!ownBusy || !dictation) return false
      void dictation.cancel()
      return true
    },
    subscribeLevel: dictation?.subscribeLevel,
  }
}
