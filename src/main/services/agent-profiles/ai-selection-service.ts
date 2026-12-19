import type {
  AgentProfilesLibrary,
  AiConsumer,
  AiConsumerState,
  AiProfileResolution,
  AiSelection,
  AiSelectionInput,
} from '@shared/ipc-contract'
import {
  AI_CONSUMERS,
  AI_HEADLESS_ERROR,
  AI_SELECTION_KEY,
  aiSelectionError,
  EMPTY_AI_SELECTION,
  PROJECT_AI_SELECTION_PREFIX,
  projectAiSelectionKey,
  resolveAiProfile,
} from '@shared/ipc-contract'
import { AppError } from '@shared/ipc-error'

export interface AiSelectionStateStore {
  get(key: string): string | null
  set(key: string, value: string): void
  delete(key: string): void
  listPrefix(prefix: string): Array<{ key: string; value: string }>
  transaction<T>(operation: () => T): T
}

export interface AiSelectionServiceDeps {
  profiles: { libraryGet(): AgentProfilesLibrary }
  projects: { get(projectId: string): { name?: string } | null }
  state: AiSelectionStateStore
  /** Registered app-feature consumers; tests inject their own ids. */
  consumers?: readonly AiConsumer[]
}

/**
 * One place that references an AI profile, named for the refusal message of
 * spec ai-profiles rule 18. Plugin `aiProfile` field values are another
 * source, added through `addReferenceSource`.
 */
export type AiProfileReferenceSource = (profileId: string, channel: string) => string[]

/**
 * App and project AI profile selections (spec ai-profiles rules 12-18, 22).
 * Documents are validated on every read: a dangling reference is an explicit
 * error, never a silent reset.
 */
export class AiSelectionService {
  readonly #profiles: AiSelectionServiceDeps['profiles']
  readonly #projects: AiSelectionServiceDeps['projects']
  readonly #state: AiSelectionStateStore
  readonly #consumers: readonly AiConsumer[]
  readonly #referenceSources: AiProfileReferenceSource[] = []

  constructor(deps: AiSelectionServiceDeps) {
    this.#profiles = deps.profiles
    this.#projects = deps.projects
    this.#state = deps.state
    this.#consumers = deps.consumers ?? AI_CONSUMERS
    this.#referenceSources.push((profileId, channel) =>
      this.#selectionReferences(profileId, channel),
    )
  }

  consumers(): readonly AiConsumer[] {
    return this.#consumers
  }

  appGet(): AiSelection {
    const channel = 'ai:selectionGet'
    return this.#read(AI_SELECTION_KEY, this.#library(channel), channel, 'the app')
  }

  appSet(input: AiSelectionInput): AiSelection {
    return this.#write(AI_SELECTION_KEY, input, 'ai:selectionSet')
  }

  projectGet(projectId: string): AiSelection {
    const channel = 'ai:projectSelectionGet'
    this.#requireProject(projectId, channel)
    return this.#read(
      projectAiSelectionKey(projectId),
      this.#library(channel),
      channel,
      this.#projectLabel(projectId),
    )
  }

  projectSet(projectId: string, input: AiSelectionInput): AiSelection {
    const channel = 'ai:projectSelectionSet'
    this.#requireProject(projectId, channel)
    return this.#write(projectAiSelectionKey(projectId), input, channel)
  }

  /** Effective profile of one consumer (rule 15), read fresh from the stored documents. */
  resolve(consumerId: string, projectId: string | null, channel: string): AiProfileResolution {
    if (!this.#consumers.some((entry) => entry.id === consumerId)) {
      throw new AppError(
        'not_found',
        'This AI feature is not registered.',
        channel,
        undefined,
        AI_HEADLESS_ERROR.consumerNotFound,
      )
    }
    const library = this.#library(channel)
    const app = this.#read(AI_SELECTION_KEY, library, channel, 'the app')
    const project = projectId === null ? null : this.#projectSelection(projectId, library, channel)
    return resolveAiProfile(consumerId, app, project)
  }

  /**
   * Rule 15 from step 3, for a consumer without an own selection such as a
   * plugin whose `aiProfile` field is empty (rule 20): the project's default
   * override, then the app default, then none.
   */
  defaultProfile(projectId: string | null, channel: string): AiProfileResolution {
    const library = this.#library(channel)
    const app = this.#read(AI_SELECTION_KEY, library, channel, 'the app')
    const project = projectId === null ? null : this.#projectSelection(projectId, library, channel)
    if (project !== null && project.defaultProfileId !== null)
      return { profileId: project.defaultProfileId, source: 'project-default' }
    if (app.defaultProfileId !== null)
      return { profileId: app.defaultProfileId, source: 'app-default' }
    return { profileId: null, source: 'none' }
  }

  /** Every registered consumer with its effective profile, app-wide or in one project. */
  list(projectId: string | null): AiConsumerState[] {
    const channel = 'ai:consumersList'
    const library = this.#library(channel)
    const app = this.#read(AI_SELECTION_KEY, library, channel, 'the app')
    const project = projectId === null ? null : this.#projectSelection(projectId, library, channel)
    return this.#consumers.map((consumer) => {
      const resolution = resolveAiProfile(consumer.id, app, project)
      const profile = library.profiles.find((entry) => entry.id === resolution.profileId)
      return {
        consumer: { ...consumer },
        profileId: resolution.profileId,
        profileName: profile?.name ?? null,
        source: resolution.source,
      }
    })
  }

  /** Adds a reference source for rule 18, such as plugin `aiProfile` field values. */
  addReferenceSource(source: AiProfileReferenceSource): void {
    this.#referenceSources.push(source)
  }

  /** Every place that selects the profile, named for the rule 18 refusal. */
  references(profileId: string, channel: string): string[] {
    return this.#referenceSources.flatMap((source) => source(profileId, channel))
  }

  /**
   * Refuses deleting a profile or removing its headless mode while any
   * selection references it (rule 18), naming each place.
   */
  assertUnreferenced(profileId: string, action: string, channel: string): void {
    const places = this.references(profileId, channel)
    if (places.length === 0) return
    throw new AppError(
      'conflict',
      `Cannot ${action} while it is selected in: ${places.join('; ')}. Change these selections first.`,
      channel,
      undefined,
      AI_HEADLESS_ERROR.profileReferenced,
    )
  }

  /** Deleting a project deletes its AI overrides (rule 18). */
  cleanupProject(projectId: string): void {
    this.#persistence('projects:remove', () => {
      this.#state.delete(projectAiSelectionKey(projectId))
    })
  }

  #selectionReferences(profileId: string, channel: string): string[] {
    const places: string[] = []
    const library = this.#library(channel)
    const describe = (selection: AiSelection, owner: string): void => {
      if (selection.defaultProfileId === profileId) places.push(`${owner}: Default AI profile`)
      for (const [consumerId, id] of Object.entries(selection.consumers)) {
        if (id !== profileId) continue
        const label = this.#consumers.find((entry) => entry.id === consumerId)?.label ?? consumerId
        places.push(`${owner}: ${label}`)
      }
    }
    describe(this.#read(AI_SELECTION_KEY, library, channel, 'the app'), 'App Settings')
    const stored = this.#persistence(channel, () =>
      this.#state.listPrefix(PROJECT_AI_SELECTION_PREFIX),
    )
    for (const { key } of stored) {
      const projectId = key.slice(PROJECT_AI_SELECTION_PREFIX.length)
      // A document left behind by a failed project removal has no owner and
      // no settings page, so it never blocks a profile change; it is
      // deleted here instead of being reported.
      if (this.#projects.get(projectId) === null) {
        this.#persistence(channel, () => this.#state.delete(key))
        continue
      }
      const label = this.#projectLabel(projectId)
      describe(this.#read(key, library, channel, label), `Project "${label}"`)
    }
    return places
  }

  #projectSelection(projectId: string, library: AgentProfilesLibrary, channel: string) {
    if (this.#projects.get(projectId) === null) {
      throw new AppError(
        'not_found',
        'Project not found.',
        channel,
        undefined,
        AI_HEADLESS_ERROR.projectNotFound,
      )
    }
    return this.#read(
      projectAiSelectionKey(projectId),
      library,
      channel,
      this.#projectLabel(projectId),
    )
  }

  #read(key: string, library: AgentProfilesLibrary, channel: string, owner: string): AiSelection {
    const raw = this.#persistence(channel, () => this.#state.get(key))
    if (raw === null) return { ...EMPTY_AI_SELECTION, consumers: {} }
    let value: unknown
    let problem: string | null
    try {
      value = JSON.parse(raw)
      problem = aiSelectionError(value, library.profiles)
    } catch {
      problem = 'The document is not valid JSON.'
    }
    if (problem !== null) {
      throw new AppError(
        'validation',
        `The stored AI profile selection of ${owner} is invalid: ${problem} Original data has been preserved.`,
        channel,
        undefined,
        AI_HEADLESS_ERROR.selectionInvalid,
      )
    }
    const selection = value as AiSelection
    return {
      version: 1,
      defaultProfileId: selection.defaultProfileId,
      consumers: { ...selection.consumers },
    }
  }

  #write(key: string, input: AiSelectionInput, channel: string): AiSelection {
    const library = this.#library(channel)
    const unknown = Object.keys(input.consumers).find(
      (consumerId) => !this.#consumers.some((entry) => entry.id === consumerId),
    )
    if (unknown !== undefined) {
      throw new AppError(
        'validation',
        `AI feature "${unknown}" is not registered.`,
        channel,
        undefined,
        AI_HEADLESS_ERROR.consumerNotFound,
      )
    }
    const next: AiSelection = {
      version: 1,
      defaultProfileId: input.defaultProfileId,
      consumers: { ...input.consumers },
    }
    const problem = aiSelectionError(next, library.profiles)
    if (problem !== null) throw new AppError('validation', problem, channel)
    return this.#persistence(channel, () =>
      this.#state.transaction(() => {
        this.#state.set(key, JSON.stringify(next))
        return next
      }),
    )
  }

  #library(channel: string): AgentProfilesLibrary {
    try {
      return this.#profiles.libraryGet()
    } catch (error) {
      if (error instanceof AppError) throw new AppError(error.code, error.message, channel)
      throw error
    }
  }

  #projectLabel(projectId: string): string {
    return this.#projects.get(projectId)?.name ?? projectId
  }

  #requireProject(projectId: string, channel: string): void {
    if (this.#projects.get(projectId) === null)
      throw new AppError('not_found', 'Project not found.', channel)
  }

  #persistence<T>(channel: string, operation: () => T): T {
    try {
      return operation()
    } catch (error) {
      if (error instanceof AppError) throw error
      // Do not log stored values.
      throw new AppError('sqlite', 'Failed to read or save the AI profile selection.', channel)
    }
  }
}
