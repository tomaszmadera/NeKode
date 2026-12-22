import {
  INSTRUCTION_MAX_LENGTH,
  validateInstruction,
} from '@shared/contracts/action-instructions-contract'
import type { AppApi } from '@shared/ipc-contract'
import {
  APP_STATE_KEY,
  DEFAULT_AI_DICTATION_INSTRUCTION,
  KANBAN_AI_DICTATION_CONSUMER_ID,
  resolveAiDictationInstruction,
} from '@shared/ipc-contract'
import { parseAppErrorPayload } from '@shared/ipc-error'
import type React from 'react'
import { useEffect, useState } from 'react'
import { useMutationGuard } from '../../hooks/useMutationGuard'
import { TEST_ID } from '../../lib/test-ids'
import { ConsumerAiProfileSetting } from './AiProfileSelect'
import {
  GroupBox,
  GroupFooter,
  primaryClass,
  quietClass,
  SectionLabel,
  SettingsGroup,
  StackedRow,
  textClass,
} from './settings-ui'

/** AI profile and instruction of AI Dictation (spec kanban-ai-dictation rules 2 and 10). */
export function AiDictationSettings({ app }: { app: AppApi }): React.JSX.Element {
  /** Null until the stored instruction is loaded. */
  const [draft, setDraft] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [status, setStatus] = useState<string | null>(null)
  const guard = useMutationGuard()

  useEffect(() => {
    let alive = true
    app.state
      .get(APP_STATE_KEY.aiDictationInstruction)
      .then((stored) => {
        if (alive) setDraft(resolveAiDictationInstruction(stored))
      })
      .catch((cause: unknown) => {
        if (alive)
          setError(parseAppErrorPayload(cause)?.message ?? 'Failed to load the instruction.')
      })
    return () => {
      alive = false
    }
  }, [app])

  async function store(value: string, shown: string, done: string): Promise<void> {
    await guard.run(async () => {
      setError(null)
      setStatus(null)
      try {
        await app.state.set(APP_STATE_KEY.aiDictationInstruction, value)
        setDraft(shown)
        setStatus(done)
      } catch (cause) {
        setError(parseAppErrorPayload(cause)?.message ?? 'Failed to save the instruction.')
      }
    })
  }

  function save(): void {
    if (draft === null) return
    const result = validateInstruction(draft)
    if (result.ok) void store(result.value, result.value, 'Saved')
    else {
      setStatus(null)
      setError(result.message)
    }
  }

  const locked = draft === null || guard.busy
  return (
    <SettingsGroup label="AI Dictation">
      <SectionLabel title="AI Dictation" />
      <GroupBox>
        <ConsumerAiProfileSetting app={app} consumerId={KANBAN_AI_DICTATION_CONSUMER_ID} />
        <StackedRow
          label="Instruction"
          htmlFor="ai-dictation-instruction"
          divided
          help="Tells the AI how to write the title and description of a new Kanban task. NeKode adds the current fields, the transcript and the answer format."
        >
          <textarea
            id="ai-dictation-instruction"
            data-testid={TEST_ID.settingsAiDictationInstruction}
            className={`${textClass} h-28 py-2`}
            value={draft ?? ''}
            maxLength={INSTRUCTION_MAX_LENGTH}
            disabled={locked}
            onChange={(event) => {
              setDraft(event.target.value)
              setError(null)
              setStatus(null)
            }}
          />
          {error !== null ? (
            <p role="alert" className="text-xs text-error">
              {error}
            </p>
          ) : null}
        </StackedRow>
        <GroupFooter
          status={
            status !== null ? (
              <span role="status" className="text-success">
                {status}
              </span>
            ) : null
          }
        >
          <button
            type="button"
            className={quietClass}
            data-testid={TEST_ID.settingsAiDictationReset}
            disabled={locked}
            onClick={() => void store('', DEFAULT_AI_DICTATION_INSTRUCTION, 'Default restored')}
          >
            Reset to default
          </button>
          <button
            type="button"
            className={primaryClass}
            data-testid={TEST_ID.settingsAiDictationSave}
            disabled={locked}
            onClick={save}
          >
            Save instruction
          </button>
        </GroupFooter>
      </GroupBox>
    </SettingsGroup>
  )
}
