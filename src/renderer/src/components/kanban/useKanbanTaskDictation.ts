import type { DesktopDictationControl } from '../../hooks/useDesktopDictation'
import type { UseDictationReturn } from '../../hooks/useDictation'
import { dictationBusyReason, dictationPlace } from '../../lib/dictation/place'
import {
  type KanbanDictationField,
  ownTakeLabel,
  takeWarning,
  useOwnDictationTake,
} from './useOwnDictationTake'

// Dictation into the Kanban new-task form (spec dictation-hotkey Behaviour
// 5-8). useOwnDictationTake owns the take's lifetime.

export interface KanbanTaskDictationOptions {
  dictation?: UseDictationReturn
  desktopDictation?: DesktopDictationControl
  /** Why the form blocks dictation now (it creates the item, or AI rewrites it), or null. */
  lockedReason: string | null
  /** The last focused text field, Title before any focus (Behaviour 6). */
  lastField: KanbanDictationField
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
  /** Another dictation runs: a click says where instead of starting one. */
  refusal: string | null
  label: string
  title: string
  error: string | null
  warning: string | null
  /** What a click on the Dictation button does now. */
  activate: () => void
  /** Cancels this form's busy take; false when it has none. */
  cancelOwn: () => boolean
}

/** Appends with one separating space unless the field is empty or ends in whitespace. */
export function appendTranscript(current: string, text: string): string {
  if (current === '' || /\s$/.test(current)) return current + text
  return `${current} ${text}`
}

export function useKanbanTaskDictation({
  dictation,
  desktopDictation,
  lockedReason,
  lastField,
  focusField,
  append,
}: KanbanTaskDictationOptions): KanbanTaskDictation {
  const take = useOwnDictationTake(dictation, 'kanban-task', append)

  // An unknown method choice (null) fails closed onto the desktop path, as
  // the chat prompt does.
  const desktop =
    desktopDictation !== undefined &&
    (desktopDictation.selected === true ||
      desktopDictation.selected === null ||
      dictation === undefined)

  const ownBusy = !desktop && take.busy
  const place = desktop || ownBusy || !dictation ? null : dictationPlace(dictation)

  const locked = lockedReason !== null
  let disabled: boolean
  let title: string
  let refusal: string | null = null
  if (desktop) {
    disabled =
      locked ||
      !desktopDictation ||
      desktopDictation.disabledReason !== null ||
      desktopDictation.busy
    title =
      desktopDictation?.disabledReason ??
      lockedReason ??
      'Send Ctrl + Super / Tap to OpenWhispr (F8). It pastes into the focused field.'
  } else if (!dictation) {
    disabled = true
    title = 'Dictation is not available.'
  } else if (place !== null && !locked) {
    disabled = false
    refusal = dictationBusyReason(place)
    title = refusal
  } else {
    disabled = locked || (ownBusy && !dictation.isRecording)
    title = ownBusy
      ? 'Click or press F8 to stop recording (or press Esc to cancel).'
      : (lockedReason ?? 'Click or press F8 to dictate.')
  }

  let label = 'Dictation'
  if (desktop) {
    if (desktopDictation?.busy) label = 'Sending shortcut...'
  } else if (ownBusy && dictation) label = ownTakeLabel(dictation, label)

  const showsResult = !desktop && take.showsResult

  return {
    desktop,
    ownBusy,
    recording: ownBusy && take.recording,
    disabled,
    refusal,
    label,
    title,
    error: desktop
      ? (desktopDictation?.error ?? null)
      : showsResult
        ? (dictation?.error ?? null)
        : null,
    warning: showsResult ? takeWarning(dictation?.warning ?? null) : null,
    activate() {
      if (disabled || refusal !== null) return
      if (desktop) {
        if (!desktopDictation || !focusField(lastField)) return
        void desktopDictation.activate()
        return
      }
      if (ownBusy) take.stop()
      else take.start(lastField)
    },
    cancelOwn: () => ownBusy && take.cancel(),
  }
}
