import type { AgentProfile } from './agent-profiles-contract'
import { KANBAN_AI_DICTATION_CONSUMER_ID } from './kanban-ai-dictation-contract'

// Selection of AI profiles by consumers (spec ai-profiles rules 12-18, 22).
// A consumer is a stable id for a place in NeKode that needs a headless run.
// App features declare their consumers here; plugins become consumers through
// their own settings (host API 5).

/** One app-feature consumer of headless AI. */
export interface AiConsumer {
  /** Stable id stored in the selection documents. */
  id: string
  /** English label shown in settings. */
  label: string
  description: string
}

/** App-feature consumers, in display order. */
export const AI_CONSUMERS: readonly AiConsumer[] = [
  {
    id: KANBAN_AI_DICTATION_CONSUMER_ID,
    label: 'AI Dictation',
    description: 'Fills in the title and description of a new Kanban task from your speech.',
  },
]

/** The app or project selection document (spec ai-profiles rule 22). */
export interface AiSelection {
  version: 1
  /** Default AI profile; null selects none (app) or inherits the app value (project). */
  defaultProfileId: string | null
  /** Profile id per consumer id; a missing key inherits. */
  consumers: Record<string, string>
}

export type AiSelectionInput = Omit<AiSelection, 'version'>

export const AI_SELECTION_KEY = 'ai.selection'

/** Prefix of the per-project override documents. */
export const PROJECT_AI_SELECTION_PREFIX = 'project.aiSelection:'

export function projectAiSelectionKey(projectId: string): string {
  return `${PROJECT_AI_SELECTION_PREFIX}${projectId}`
}

export const EMPTY_AI_SELECTION: AiSelection = {
  version: 1,
  defaultProfileId: null,
  consumers: {},
}

/** One field of a selection document changed by a settings control; null clears it. */
export type AiSelectionChange =
  | { kind: 'default'; profileId: string | null }
  | { kind: 'consumer'; consumerId: string; profileId: string | null }

/**
 * The save input that applies one field change to the stored document. Callers
 * read the document right before saving, so a concurrent change of another
 * field is kept instead of being overwritten by a stale copy.
 */
export function applyAiSelectionChange(
  selection: AiSelection,
  change: AiSelectionChange,
): AiSelectionInput {
  if (change.kind === 'default')
    return { defaultProfileId: change.profileId, consumers: { ...selection.consumers } }
  const consumers = { ...selection.consumers }
  if (change.profileId === null) delete consumers[change.consumerId]
  else consumers[change.consumerId] = change.profileId
  return { defaultProfileId: selection.defaultProfileId, consumers }
}

/** Which step of rule 15 produced the effective profile. */
export type AiProfileSource =
  | 'project-consumer'
  | 'app-consumer'
  | 'project-default'
  | 'app-default'
  | 'none'

export interface AiProfileResolution {
  profileId: string | null
  source: AiProfileSource
}

/** One consumer with its effective profile in a project or app-wide. */
export interface AiConsumerState {
  consumer: AiConsumer
  profileId: string | null
  /** Name of the effective profile, null when none. */
  profileName: string | null
  source: AiProfileSource
}

/** Result of a headless run for a consumer: the CLI's whole stdout. */
export interface AiRunResult {
  text: string
}

/**
 * Effective profile of a consumer, first match wins (spec ai-profiles rule
 * 15): the project's override for the consumer, the app selection for the
 * consumer, the project's default override, the app default, then none.
 * Without a project, steps 1 and 3 are skipped.
 */
export function resolveAiProfile(
  consumerId: string,
  app: AiSelection,
  project: AiSelection | null,
): AiProfileResolution {
  const projectConsumer = project?.consumers[consumerId]
  if (projectConsumer !== undefined)
    return { profileId: projectConsumer, source: 'project-consumer' }
  const appConsumer = app.consumers[consumerId]
  if (appConsumer !== undefined) return { profileId: appConsumer, source: 'app-consumer' }
  if (project !== null && project.defaultProfileId !== null)
    return { profileId: project.defaultProfileId, source: 'project-default' }
  if (app.defaultProfileId !== null)
    return { profileId: app.defaultProfileId, source: 'app-default' }
  return { profileId: null, source: 'none' }
}

/** Profiles a consumer may select: only those with headless mode (rule 16). */
export function headlessProfiles(profiles: readonly AgentProfile[]): AgentProfile[] {
  return profiles.filter((profile) => profile.headlessArgs !== undefined)
}

/**
 * Structural and reference problem of a selection document, or null when it
 * is valid. Every referenced profile must exist and have headless mode.
 * Consumer ids are not checked against the registry here: a stored id of a
 * consumer that a later version removed has no effect.
 */
export function aiSelectionError(value: unknown, profiles: readonly AgentProfile[]): string | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    return 'The AI selection must be an object.'
  const input = value as Record<string, unknown>
  const keys = Object.keys(input).sort()
  if (keys.join(',') !== 'consumers,defaultProfileId,version' || input.version !== 1)
    return 'Unsupported AI selection format.'
  const references: string[] = []
  if (input.defaultProfileId !== null) {
    if (typeof input.defaultProfileId !== 'string') return 'The default AI profile id is invalid.'
    references.push(input.defaultProfileId)
  }
  const consumers = input.consumers
  if (typeof consumers !== 'object' || consumers === null || Array.isArray(consumers))
    return 'The consumer selections must be an object.'
  for (const [consumerId, profileId] of Object.entries(consumers)) {
    if (consumerId === '' || consumerId.includes('\u0000') || typeof profileId !== 'string')
      return 'A consumer selection is invalid.'
    references.push(profileId)
  }
  for (const id of references) {
    const profile = profiles.find((entry) => entry.id === id)
    if (profile === undefined) return `The selected AI profile "${id}" no longer exists.`
    if (profile.headlessArgs === undefined)
      return `The selected AI profile "${profile.name}" has no headless mode.`
  }
  return null
}
