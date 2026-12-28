import type { AppApi } from '@shared/ipc-contract'
import { parseAppErrorPayload } from '@shared/ipc-error'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { DesktopDictationControl } from '../../hooks/useDesktopDictation'
import type { UseDictationReturn } from '../../hooks/useDictation'
import { dictationBusyReason, dictationPlace } from '../../lib/dictation/place'
import { runAiDictation, useAiDictationProfile } from './ai-dictation-run'
import type { PendingTranscript, TaskText } from './kanban-board-logic'
import { appendTranscript } from './useKanbanTaskDictation'
import {
  type KanbanDictationField,
  ownTakeLabel,
  TASK_CREATING_REASON,
  takeWarning,
  useOwnDictationTake,
} from './useOwnDictationTake'

// AI Dictation of the Kanban new-task form (spec kanban-ai-dictation): one
// take, then one headless run of the selected AI profile that replaces the
// title and the description. The take and the run belong to this form. The
// texts for `Undo` and the waiting transcript belong to its draft, so a kept
// draft keeps them (NEKODE-277).

export interface KanbanAiDictationOptions {
  app: Pick<AppApi, 'ai' | 'state'>
  projectId: string
  dictation?: UseDictationReturn
  desktopDictation?: DesktopDictationControl
  /** True while the form creates the item. */
  creating: boolean
  /** The last focused text field: the target of `Insert transcript`. */
  lastField: KanbanDictationField
  /** The form's current title and description. */
  read: () => TaskText
  /** Puts the AI text in the form; `before` becomes the next text of `Undo`. */
  replace: (text: TaskText, before: TaskText) => void
  /** The transcript that waits for `Insert transcript`. */
  readTranscript: () => PendingTranscript | undefined
  keepTranscript: (transcript: PendingTranscript) => void
}

export interface KanbanAiDictation {
  /** The own take is preparing, recording, or transcribing. */
  takeBusy: boolean
  recording: boolean
  /** The AI works: the text fields and Create are locked (rule 8). */
  running: boolean
  disabled: boolean
  /** Another dictation runs: a click says where instead of starting one. */
  refusal: string | null
  label: string
  title: string
  error: string | null
  warning: string | null
  activate: () => void
  /** Esc: cancels the own take or the AI run; false when neither is active. */
  cancelOwn: () => boolean
  /** Drops the error of the last run: another take started or its transcript was used. */
  clearError: () => void
  /** Reads the effective profile again, for a change made in settings. */
  refreshProfile: () => void
}

export function useKanbanAiDictation({
  app,
  projectId,
  dictation,
  desktopDictation,
  creating,
  lastField,
  read,
  replace,
  readTranscript,
  keepTranscript,
}: KanbanAiDictationOptions): KanbanAiDictation {
  const profile = useAiDictationProfile(app, projectId)
  const [running, setRunning] = useState(false)
  const [runError, setRunError] = useState<string | null>(null)
  /** The run in flight. A response for any other id is late and discarded. */
  const activeRun = useRef<{ requestId: string; transcript: PendingTranscript } | null>(null)
  const form = useRef({ read, replace, readTranscript, keepTranscript })
  form.current = { read, replace, readTranscript, keepTranscript }

  // Other dictations wait for the AI run too (NEKODE-277, one at a time).
  const hold = dictation?.hold
  useEffect(() => (running ? hold?.('new-task') : undefined), [running, hold])

  const appRef = useRef(app)
  appRef.current = app
  // A failed cancel leaves the run to its own time limit in main; its answer
  // is discarded either way.
  const abandonRun = useCallback((): PendingTranscript | null => {
    const run = activeRun.current
    if (run === null) return null
    activeRun.current = null
    void appRef.current.ai.cancel(run.requestId).catch(() => undefined)
    return run.transcript
  }, [])

  // Closing the form cancels its run (rule 11).
  useEffect(
    () => () => {
      abandonRun()
    },
    [abandonRun],
  )

  /** A transcript without a result waits in the draft, after one that waits already. */
  function keep(pending: PendingTranscript): void {
    const waiting = form.current.readTranscript()
    form.current.keepTranscript(
      waiting === undefined
        ? pending
        : { field: waiting.field, text: appendTranscript(waiting.text, pending.text) },
    )
  }

  async function run(pending: PendingTranscript): Promise<void> {
    const requestId = crypto.randomUUID()
    const before = form.current.read()
    activeRun.current = { requestId, transcript: pending }
    setRunning(true)
    let failure: string
    try {
      const answer = await runAiDictation(
        app,
        projectId,
        { ...before, transcript: pending.text },
        requestId,
        () => activeRun.current?.requestId === requestId,
      )
      if (activeRun.current?.requestId !== requestId) return
      if (answer !== null) {
        activeRun.current = null
        setRunning(false)
        form.current.replace(answer, before)
        return
      }
      failure = 'The AI answer has an unexpected format. The fields were not changed.'
    } catch (cause) {
      if (activeRun.current?.requestId !== requestId) return
      failure = parseAppErrorPayload(cause)?.message ?? 'AI Dictation failed.'
    }
    activeRun.current = null
    setRunning(false)
    setRunError(failure)
    keep(pending)
  }

  const take = useOwnDictationTake(dictation, 'kanban-task-ai', (field, text) => {
    if (text.trim() !== '') void run({ field, text })
  })

  function clearError(): void {
    setRunError(null)
  }

  const place = dictation && !take.busy && !running ? dictationPlace(dictation) : null
  const refusal = place === null ? null : dictationBusyReason(place)
  let reason: string | null = null
  if (desktopDictation?.selected === true)
    reason =
      'AI Dictation does not work with the OpenWhispr desktop shortcut. Choose another provider in App Settings > Dictation.'
  else if (desktopDictation?.selected === null)
    reason = desktopDictation.disabledReason ?? 'Checking dictation settings...'
  else if (!dictation) reason = 'Dictation is not available.'
  else reason = creating ? TASK_CREATING_REASON : refusal === null ? profile.reason : null

  let disabled: boolean
  let title: string
  let label = 'AI Dictation'
  if (running) {
    disabled = true
    label = 'AI is writing...'
    title = 'Press Esc to cancel.'
  } else if (take.busy && dictation) {
    disabled = !take.recording
    label = ownTakeLabel(dictation, label)
    title = 'Click to stop recording (or press Esc to cancel).'
  } else {
    disabled = reason !== null
    title = reason ?? refusal ?? 'Speak, and AI fills in the title and description.'
  }

  return {
    takeBusy: take.busy,
    recording: take.recording,
    running,
    disabled,
    refusal: reason === null ? refusal : null,
    label,
    title,
    error: runError ?? (take.showsResult ? (dictation?.error ?? null) : null),
    warning: take.showsResult ? takeWarning(dictation?.warning ?? null) : null,
    activate() {
      if (disabled || refusal !== null) return
      if (take.busy) take.stop()
      else if (take.start(lastField)) clearError()
    },
    cancelOwn() {
      const pending = abandonRun()
      if (pending === null) return take.cancel()
      setRunning(false)
      keep(pending)
      return true
    },
    clearError,
    refreshProfile: profile.refresh,
  }
}
