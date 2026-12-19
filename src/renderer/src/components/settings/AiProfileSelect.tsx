import type { AgentProfile, AgentProfilesLibrary, AiSelection, AppApi } from '@shared/ipc-contract'
import {
  AI_CONSUMERS,
  applyAiSelectionChange,
  headlessProfiles,
  resolveAiProfile,
} from '@shared/ipc-contract'
import { parseAppErrorPayload } from '@shared/ipc-error'
import type React from 'react'
import { useEffect, useState } from 'react'
import { useMutationGuard } from '../../hooks/useMutationGuard'
import { TEST_ID } from '../../lib/test-ids'
import { FieldRow, SettingsSelect } from './settings-ui'

/** Name of a profile id for a `Use default (...)` label; `none` when nothing applies. */
export function aiProfileName(profiles: readonly AgentProfile[], id: string | null): string {
  if (id === null) return 'none'
  return profiles.find((entry) => entry.id === id)?.name ?? 'none'
}

/**
 * A select of one AI profile selection (spec ai-profiles rules 13-16). The
 * empty value inherits and is labelled by the caller (`Use default (...)`,
 * or `None` for the app default); only profiles with headless mode are
 * offered.
 */
export function AiProfileSelect({
  id,
  value,
  profiles,
  emptyLabel,
  disabled = false,
  invalid = false,
  testId,
  onChange,
}: {
  id: string
  value: string | null
  profiles: readonly AgentProfile[]
  emptyLabel: string
  disabled?: boolean
  invalid?: boolean
  testId?: string
  onChange: (value: string | null) => void
}): React.JSX.Element {
  return (
    <SettingsSelect
      id={id}
      value={value ?? ''}
      disabled={disabled}
      invalid={invalid}
      testId={testId}
      onChange={(next) => onChange(next === '' ? null : next)}
    >
      <option value="">{emptyLabel}</option>
      {headlessProfiles(profiles).map((profile) => (
        <option key={profile.id} value={profile.id}>
          {profile.name}
        </option>
      ))}
    </SettingsSelect>
  )
}

/** The app API parts that list AI profiles and read their selections. */
export type AiProfilesApi = Pick<AppApi, 'agentProfiles' | 'ai'>

/** Profiles and the stored selections that label `Use default (...)`. */
export interface AiProfileChoices {
  profiles: AgentProfile[]
  app: AiSelection
  /** The project's selection, null for app-wide settings. */
  project: AiSelection | null
}

/**
 * Loads the profile library and the app (and project) AI selection for a
 * form with an AI profile field, such as a plugin's host API 5 `aiProfile`
 * field. Nothing loads while `needed` is false.
 */
export function useAiProfileChoices(
  api: AiProfilesApi | undefined,
  needed: boolean,
  projectId: string | null,
): { choices: AiProfileChoices | null; error: string | null } {
  const [choices, setChoices] = useState<AiProfileChoices | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    setChoices(null)
    setError(null)
    if (!needed) return
    if (api === undefined) {
      setError('AI profiles are unavailable.')
      return
    }
    let alive = true
    Promise.all([
      api.agentProfiles.libraryGet(),
      api.ai.selectionGet(),
      projectId === null ? Promise.resolve(null) : api.ai.projectSelectionGet(projectId),
    ])
      .then(([library, app, project]) => {
        if (alive) setChoices({ profiles: library.profiles, app, project })
      })
      .catch((cause: unknown) => {
        if (alive)
          setError(parseAppErrorPayload(cause)?.message ?? 'Failed to load the AI profiles.')
      })
    return () => {
      alive = false
    }
  }, [api, needed, projectId])
  return { choices, error }
}

/**
 * `AI profile` of one app-feature consumer, for that feature's own settings
 * page (spec ai-profiles rule 13). Saves the app selection of the consumer;
 * an empty value uses the app `Default AI profile`.
 */
export function ConsumerAiProfileSetting({
  app,
  consumerId,
  divided = false,
}: {
  app: AppApi
  consumerId: string
  divided?: boolean
}): React.JSX.Element {
  const [library, setLibrary] = useState<AgentProfilesLibrary | null>(null)
  const [selection, setSelection] = useState<AiSelection | null>(null)
  const [error, setError] = useState<string | null>(null)
  const guard = useMutationGuard()
  const consumer = AI_CONSUMERS.find((entry) => entry.id === consumerId)

  useEffect(() => {
    let alive = true
    Promise.all([app.agentProfiles.libraryGet(), app.ai.selectionGet()])
      .then(([nextLibrary, nextSelection]) => {
        if (!alive) return
        setLibrary(nextLibrary)
        setSelection(nextSelection)
      })
      .catch((cause: unknown) => {
        if (alive)
          setError(parseAppErrorPayload(cause)?.message ?? 'Failed to load the AI profiles.')
      })
    return () => {
      alive = false
    }
  }, [app])

  async function change(profileId: string | null): Promise<void> {
    if (selection === null) return
    await guard.run(async () => {
      setError(null)
      try {
        // Read the stored document now: a copy from page load would overwrite
        // a selection saved elsewhere in the meantime.
        const current = await app.ai.selectionGet()
        setSelection(
          await app.ai.selectionSet(
            applyAiSelectionChange(current, { kind: 'consumer', consumerId, profileId }),
          ),
        )
      } catch (cause) {
        setError(parseAppErrorPayload(cause)?.message ?? 'Failed to save the AI profile.')
      }
    })
  }

  const profiles = library?.profiles ?? []
  const effective =
    selection === null ? null : resolveAiProfile(consumerId, selection, null).profileId
  return (
    <FieldRow label="AI profile" htmlFor={`ai-profile-${consumerId}`} divided={divided}>
      <div className="flex flex-col gap-1">
        <AiProfileSelect
          id={`ai-profile-${consumerId}`}
          value={selection?.consumers[consumerId] ?? null}
          profiles={profiles}
          emptyLabel={`Use default (${aiProfileName(profiles, selection?.defaultProfileId ?? null)})`}
          disabled={selection === null || guard.busy}
          testId={TEST_ID.settingsAiConsumerSelect}
          onChange={(next) => void change(next)}
        />
        {selection !== null && effective === null ? (
          <p className="text-xs text-ink-muted">
            No AI profile applies, so {consumer?.label ?? 'this feature'} is off. Choose a profile
            here or set Default AI profile in App Settings &gt; AI profiles.
          </p>
        ) : null}
        {error !== null ? (
          <p role="alert" className="text-xs text-error">
            {error}
          </p>
        ) : null}
      </div>
    </FieldRow>
  )
}
