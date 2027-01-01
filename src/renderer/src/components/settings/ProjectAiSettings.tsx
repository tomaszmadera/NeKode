import type {
  AgentProfilesLibrary,
  AiConsumerState,
  AiProfileSource,
  AiSelection,
  AiSelectionChange,
  AppApi,
} from '@shared/ipc-contract'
import { applyAiSelectionChange, resolveAiProfile } from '@shared/ipc-contract'
import { parseAppErrorPayload } from '@shared/ipc-error'
import type React from 'react'
import { useEffect, useRef, useState } from 'react'
import { useMutationGuard } from '../../hooks/useMutationGuard'
import { TEST_ID } from '../../lib/test-ids'
import { AiProfileSelect, aiProfileName } from './AiProfileSelect'
import { FieldRow, GroupBox, SectionLabel, SettingsGroup } from './settings-ui'

interface Loaded {
  projectId: string
  library: AgentProfilesLibrary
  app: AiSelection
  project: AiSelection
  consumers: AiConsumerState[]
}

const SOURCE_LABEL: Record<AiProfileSource, string> = {
  'project-consumer': 'this project',
  'app-consumer': 'App Settings',
  'project-default': "this project's default",
  'app-default': 'the app default',
  none: '',
}

/**
 * Project Settings headless overrides (spec ai-profiles rules 14-16): overrides of
 * the default AI profile and of each registered app-feature consumer. An
 * empty override inherits the app value.
 */
export function ProjectAiSettings({
  app,
  projectId,
}: {
  app: AppApi
  projectId: string | null
}): React.JSX.Element {
  const [loaded, setLoaded] = useState<Loaded | null>(null)
  const [error, setError] = useState<string | null>(null)
  const guard = useMutationGuard()
  const projectRef = useRef(projectId)
  projectRef.current = projectId

  useEffect(() => {
    let alive = true
    setLoaded(null)
    setError(null)
    if (projectId === null) return
    Promise.all([
      app.agentProfiles.libraryGet(),
      app.ai.selectionGet(),
      app.ai.projectSelectionGet(projectId),
      app.ai.consumersList(projectId),
    ])
      .then(([library, appSelection, project, consumers]) => {
        if (alive) setLoaded({ projectId, library, app: appSelection, project, consumers })
      })
      .catch((cause: unknown) => {
        if (alive)
          setError(parseAppErrorPayload(cause)?.message ?? 'Failed to load the AI settings.')
      })
    return () => {
      alive = false
    }
  }, [app, projectId])

  async function save(change: AiSelectionChange): Promise<void> {
    if (loaded === null) return
    const savedFor = loaded.projectId
    await guard.run(
      async () => {
        setError(null)
        try {
          // Read the stored document now so a concurrent save of another field is kept.
          const stored = await app.ai.projectSelectionGet(savedFor)
          const project = await app.ai.projectSelectionSet(
            savedFor,
            applyAiSelectionChange(stored, change),
          )
          const consumers = await app.ai.consumersList(savedFor)
          if (projectRef.current !== savedFor) return
          setLoaded((current) =>
            current === null || current.projectId !== savedFor
              ? current
              : { ...current, project, consumers },
          )
        } catch (cause) {
          if (projectRef.current === savedFor)
            setError(parseAppErrorPayload(cause)?.message ?? 'Failed to save the AI settings.')
        }
      },
      () => projectRef.current === savedFor,
    )
  }

  const profiles = loaded?.library.profiles ?? []
  return (
    <div data-testid={TEST_ID.settingsAiPanel} className="nk-headless-profiles flex flex-col gap-3">
      <div className="nk-headless-intro flex flex-col gap-1">
        <SectionLabel title="Headless overrides" />
        <p className="text-xs text-ink-muted">Changes here apply at once, without Save.</p>
      </div>
      {error !== null ? (
        <p role="alert" className="text-xs text-error">
          {error}
        </p>
      ) : null}
      {loaded === null ? (
        error === null && projectId !== null ? (
          <p className="text-xs text-ink-muted">Loading AI settings...</p>
        ) : null
      ) : (
        <>
          <SettingsGroup label="Default AI profile">
            <GroupBox>
              <FieldRow
                label="Default headless AI profile"
                htmlFor="project-ai-default"
                description="Used by features and plugins without their own AI profile in this project."
              >
                <AiProfileSelect
                  id="project-ai-default"
                  value={loaded.project.defaultProfileId}
                  profiles={profiles}
                  emptyLabel={`Use app default (${aiProfileName(profiles, loaded.app.defaultProfileId)})`}
                  disabled={guard.busy}
                  testId={TEST_ID.settingsAiProjectDefault}
                  onChange={(profileId) => void save({ kind: 'default', profileId })}
                />
              </FieldRow>
            </GroupBox>
          </SettingsGroup>
          {loaded.consumers.length > 0 ? (
            <SettingsGroup label="AI features">
              <GroupBox>
                {loaded.consumers.map((state, index) => {
                  const { consumer } = state
                  const { [consumer.id]: _own, ...others } = loaded.project.consumers
                  const inherited = resolveAiProfile(consumer.id, loaded.app, {
                    ...loaded.project,
                    consumers: others,
                  }).profileId
                  return (
                    <FieldRow
                      key={consumer.id}
                      label={consumer.label}
                      htmlFor={`project-ai-${consumer.id}`}
                      description={consumer.description}
                      divided={index > 0}
                    >
                      <div className="flex flex-col gap-1">
                        <AiProfileSelect
                          id={`project-ai-${consumer.id}`}
                          value={loaded.project.consumers[consumer.id] ?? null}
                          profiles={profiles}
                          emptyLabel={`Use default (${aiProfileName(profiles, inherited)})`}
                          disabled={guard.busy}
                          onChange={(profileId) =>
                            void save({ kind: 'consumer', consumerId: consumer.id, profileId })
                          }
                        />
                        <p
                          className="text-xs text-ink-muted"
                          data-testid={TEST_ID.settingsAiEffective}
                        >
                          {state.profileName === null
                            ? 'Off: no AI profile applies. Choose one here or set Default AI profile in App Settings > AI profiles.'
                            : `Uses ${state.profileName} (from ${SOURCE_LABEL[state.source]}).`}
                        </p>
                      </div>
                    </FieldRow>
                  )
                })}
              </GroupBox>
            </SettingsGroup>
          ) : null}
        </>
      )}
    </div>
  )
}
