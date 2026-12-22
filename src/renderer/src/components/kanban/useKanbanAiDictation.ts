import type { AppApi } from '@shared/ipc-contract'
import {
  APP_STATE_KEY,
  buildAiDictationPrompt,
  KANBAN_AI_DICTATION_CONSUMER_ID,
  parseAiDictationAnswer,
  resolveAiDictationInstruction,
} from '@shared/ipc-contract'
import { parseAppErrorPayload } from '@shared/ipc-error'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { DesktopDictationControl } from '../../hooks/useDesktopDictation'
import type { UseDictationReturn } from '../../hooks/useDictation'
import {
  type KanbanDictationField,
  otherTakeReason,
  ownTakeLabel,
  TASK_CREATING_REASON,
  takeWarning,
  useOwnDictationTake,
} from './useOwnDictationTake'

// AI Dictation of the Kanban new-task form (spec kanban-ai-dictation): one
// take, then one headless run of the selected AI profile that replaces the
// title and the description. The take and the run belong to this form.

export interface TaskText {
  title: string
  description: string
}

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
  replace: (text: TaskText) => void
  append: (field: KanbanDictationField, text: string) => void
}

export interface KanbanAiDictation {
  /** The own take is preparing, recording, or transcribing. */
  takeBusy: boolean
  recording: boolean
  /** The AI works: the text fields and Create are locked (rule 8). */
  running: boolean
  disabled: boolean
  label: string
  title: string
  error: string | null
  warning: string | null
  activate: () => void
  /** Esc: cancels the own take or the AI run; false when neither is active. */
  cancelOwn: () => boolean
  /** Restores the text from before the AI replaced it; null when not offered. */
  undo: (() => void) | null
  /** Appends the transcript of a run without a result; null when not offered. */
  insertTranscript: (() => void) | null
  /** Drops `Undo`, `Insert transcript` and the error when another take starts. */
  clear: () => void
  /** Reads the effective profile again, for a change made in settings. */
  refreshProfile: () => void
}

interface PendingTranscript {
  field: KanbanDictationField
  text: string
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
  append,
}: KanbanAiDictationOptions): KanbanAiDictation {
  /** Why no AI profile applies; null when one does. */
  const [profileReason, setProfileReason] = useState<string | null>('Checking AI profiles...')
  const [running, setRunning] = useState(false)
  const [runError, setRunError] = useState<string | null>(null)
  const [previous, setPrevious] = useState<TaskText | null>(null)
  const [transcript, setTranscript] = useState<PendingTranscript | null>(null)
  /** The run in flight. A response for any other id is late and discarded. */
  const activeRun = useRef<{ requestId: string; transcript: PendingTranscript } | null>(null)
  const profileRequest = useRef(0)
  const form = useRef({ read, replace })
  form.current = { read, replace }

  const refreshProfile = useCallback((): void => {
    const request = ++profileRequest.current
    app.ai
      .consumersList(projectId)
      .then((consumers) => {
        if (request !== profileRequest.current) return
        const state = consumers.find(
          (entry) => entry.consumer.id === KANBAN_AI_DICTATION_CONSUMER_ID,
        )
        setProfileReason(
          state === undefined || state.profileId === null
            ? 'No AI profile is selected. Choose one in App Settings > Dictation.'
            : null,
        )
      })
      .catch((cause: unknown) => {
        if (request === profileRequest.current)
          setProfileReason(parseAppErrorPayload(cause)?.message ?? 'Failed to load AI profiles.')
      })
  }, [app, projectId])

  useEffect(() => {
    refreshProfile()
    return () => {
      profileRequest.current += 1
    }
  }, [refreshProfile])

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

  async function run(pending: PendingTranscript): Promise<void> {
    const requestId = crypto.randomUUID()
    const before = form.current.read()
    activeRun.current = { requestId, transcript: pending }
    setRunning(true)
    let failure: string
    try {
      const instruction = resolveAiDictationInstruction(
        await app.state.get(APP_STATE_KEY.aiDictationInstruction),
      )
      if (activeRun.current?.requestId !== requestId) return
      const { text } = await app.ai.run(
        KANBAN_AI_DICTATION_CONSUMER_ID,
        projectId,
        buildAiDictationPrompt(instruction, { ...before, transcript: pending.text }),
        requestId,
      )
      if (activeRun.current?.requestId !== requestId) return
      const answer = parseAiDictationAnswer(text)
      if (answer !== null) {
        activeRun.current = null
        setRunning(false)
        form.current.replace(answer)
        setPrevious(before)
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
    setTranscript(pending)
  }

  const take = useOwnDictationTake(dictation, 'kanban-task-ai', (field, text) => {
    if (text.trim() !== '') void run({ field, text })
  })

  function clear(): void {
    setPrevious(null)
    setTranscript(null)
    setRunError(null)
  }

  let reason: string | null = null
  if (desktopDictation?.selected === true)
    reason =
      'AI Dictation does not work with the OpenWhispr desktop shortcut. Choose another provider in App Settings > Dictation.'
  else if (desktopDictation?.selected === null)
    reason = desktopDictation.disabledReason ?? 'Checking dictation settings...'
  else if (!dictation) reason = 'Dictation is not available.'
  else if (dictation.isBusy) reason = otherTakeReason(dictation.destination)
  else reason = profileReason ?? (creating ? TASK_CREATING_REASON : null)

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
    title = reason ?? 'Speak, and AI fills in the title and description.'
  }

  return {
    takeBusy: take.busy,
    recording: take.recording,
    running,
    disabled,
    label,
    title,
    error: runError ?? (take.showsResult ? (dictation?.error ?? null) : null),
    warning: take.showsResult ? takeWarning(dictation?.warning ?? null) : null,
    activate() {
      if (disabled) return
      if (take.busy) take.stop()
      else if (take.start(lastField)) clear()
    },
    cancelOwn() {
      const pending = abandonRun()
      if (pending === null) return take.cancel()
      setRunning(false)
      setTranscript(pending)
      return true
    },
    undo:
      previous === null
        ? null
        : () => {
            form.current.replace(previous)
            setPrevious(null)
          },
    insertTranscript:
      transcript === null
        ? null
        : () => {
            append(transcript.field, transcript.text)
            setTranscript(null)
            setRunError(null)
          },
    clear,
    refreshProfile,
  }
}
