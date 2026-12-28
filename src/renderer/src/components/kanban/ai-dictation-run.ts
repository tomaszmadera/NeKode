import type { AiDictationAnswer, AiDictationInput, AppApi } from '@shared/ipc-contract'
import {
  APP_STATE_KEY,
  buildAiDictationPrompt,
  KANBAN_AI_DICTATION_CONSUMER_ID,
  parseAiDictationAnswer,
  resolveAiDictationInstruction,
} from '@shared/ipc-contract'
import { parseAppErrorPayload } from '@shared/ipc-error'
import { useCallback, useEffect, useRef, useState } from 'react'

// One AI run of the `kanban-ai-dictation` consumer, shared by the New task form
// and the toolbar microphone (spec kanban-ai-dictation).

export interface AiDictationProfile {
  /** Why no AI profile applies; null when one does. */
  reason: string | null
  /** Reads the effective profile again, for a change made in settings. */
  refresh: () => void
}

/** Whether an AI profile applies to AI Dictation in the project; no project reads nothing. */
export function useAiDictationProfile(
  app: Pick<AppApi, 'ai'>,
  projectId: string | null,
): AiDictationProfile {
  const [reason, setReason] = useState<string | null>('Checking AI profiles...')
  const lastRequest = useRef(0)
  const refresh = useCallback((): void => {
    if (projectId === null) return
    const request = ++lastRequest.current
    app.ai
      .consumersList(projectId)
      .then((consumers) => {
        if (request !== lastRequest.current) return
        const state = consumers.find(
          (entry) => entry.consumer.id === KANBAN_AI_DICTATION_CONSUMER_ID,
        )
        setReason(
          state === undefined || state.profileId === null
            ? 'No AI profile is selected. Choose one in App Settings > Dictation.'
            : null,
        )
      })
      .catch((cause: unknown) => {
        if (request === lastRequest.current)
          setReason(parseAppErrorPayload(cause)?.message ?? 'Failed to load AI profiles.')
      })
  }, [app, projectId])

  useEffect(() => {
    refresh()
    return () => {
      lastRequest.current += 1
    }
  }, [refresh])

  return { reason, refresh }
}

/**
 * Runs the AI on a transcript; null when the answer is not valid (rule 7) or
 * when `isCurrent` turned false before the run started.
 */
export async function runAiDictation(
  app: Pick<AppApi, 'ai' | 'state'>,
  projectId: string,
  data: AiDictationInput,
  requestId: string,
  isCurrent: () => boolean,
): Promise<AiDictationAnswer | null> {
  const instruction = resolveAiDictationInstruction(
    await app.state.get(APP_STATE_KEY.aiDictationInstruction),
  )
  if (!isCurrent()) return null
  const { text } = await app.ai.run(
    KANBAN_AI_DICTATION_CONSUMER_ID,
    projectId,
    buildAiDictationPrompt(instruction, data),
    requestId,
  )
  return parseAiDictationAnswer(text)
}
