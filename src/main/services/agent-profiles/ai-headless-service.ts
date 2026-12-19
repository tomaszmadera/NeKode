import type {
  AgentHeadlessTestResult,
  AgentProfile,
  AgentProfilesLibrary,
  AiProfileResolution,
  AiRunResult,
} from '@shared/ipc-contract'
import { AI_HEADLESS_ERROR, IPC_CHANNEL } from '@shared/ipc-contract'
import { AppError } from '@shared/ipc-error'
import type { HeadlessRunRequest } from './headless-runner'

/** The fixed short prompt of `Test headless` (spec ai-profiles rule 4). */
export const AI_HEADLESS_TEST_PROMPT = 'Reply with the single word OK.'

/**
 * The renderer request that owns a run: the sending webContents and its
 * request id. Only the same sender can cancel it.
 */
export interface AiRequestOwner {
  senderId: number
  requestId: string
}

export interface AiHeadlessServiceDeps {
  profiles: { libraryGet(): AgentProfilesLibrary }
  projects: { get(projectId: string): { path: string } | null }
  runner: { run(request: HeadlessRunRequest): Promise<string> }
  /** Working directory of a run without a project. */
  homeDir: string
  /** Effective consumer selection (spec ai-profiles rule 15). */
  selection?: {
    resolve(consumerId: string, projectId: string | null, channel: string): AiProfileResolution
  }
  /**
   * Effective terminal shell choice of a project, so a Local project with a
   * WSL shell runs inside that distribution (rule 8).
   */
  shellChoice?: (projectId: string) => string | null
}

/**
 * Headless runs of AI profiles. Main re-reads the profile definition at run
 * time, so the renderer never supplies argv. App shutdown cancels every run
 * in flight, which kills its process tree.
 */
export class AiHeadlessService {
  readonly #profiles: AiHeadlessServiceDeps['profiles']
  readonly #projects: AiHeadlessServiceDeps['projects']
  readonly #runner: AiHeadlessServiceDeps['runner']
  readonly #homeDir: string
  readonly #selection: AiHeadlessServiceDeps['selection']
  readonly #shellChoice: AiHeadlessServiceDeps['shellChoice']
  readonly #running = new Set<AbortController>()
  /** Renderer requests in flight, keyed by sender and request id. */
  readonly #requests = new Map<string, AbortController>()

  constructor(deps: AiHeadlessServiceDeps) {
    this.#profiles = deps.profiles
    this.#projects = deps.projects
    this.#runner = deps.runner
    this.#homeDir = deps.homeDir
    this.#selection = deps.selection
    this.#shellChoice = deps.shellChoice
  }

  /** `Test headless`: the fixed prompt, locally, in the user's home directory. */
  async test(profileId: string, owner?: AiRequestOwner): Promise<AgentHeadlessTestResult> {
    const channel = IPC_CHANNEL.agentProfilesTestHeadless
    const profile = this.#profile(profileId, channel)
    const text = await this.#owned(owner, channel, (signal) =>
      this.run(null, profile, AI_HEADLESS_TEST_PROMPT, channel, signal),
    )
    return { text }
  }

  /**
   * One run for a registered consumer (spec ai-profiles rule 17): main
   * resolves the effective profile from the consumer and project ids and
   * re-reads its definition now. No effective profile refuses the run.
   */
  async runForConsumer(
    consumerId: string,
    projectId: string | null,
    prompt: string,
    owner?: AiRequestOwner,
  ): Promise<AiRunResult> {
    const channel = IPC_CHANNEL.aiRun
    if (this.#selection === undefined) {
      throw new AppError('unknown', 'AI profile selection is unavailable.', channel)
    }
    const resolution = this.#selection.resolve(consumerId, projectId, channel)
    if (resolution.profileId === null) {
      throw new AppError(
        'validation',
        'No AI profile is selected for this feature. Choose one in its settings or set a Default AI profile in App Settings > AI profiles.',
        channel,
        undefined,
        AI_HEADLESS_ERROR.noEffectiveProfile,
      )
    }
    const profile = this.#headlessProfile(resolution.profileId, channel)
    const text = await this.#owned(owner, channel, (signal) =>
      this.run(projectId, profile, prompt, channel, signal),
    )
    return { text }
  }

  /**
   * One run of a profile that main already resolved, such as a plugin's
   * `ai/run` (spec ai-profiles rule 20). The definition is re-read now.
   */
  runProfile(
    profileId: string,
    projectId: string | null,
    prompt: string,
    channel: string,
    signal: AbortSignal,
  ): Promise<string> {
    const profile = this.#headlessProfile(profileId, channel)
    return this.run(projectId, profile, prompt, channel, signal)
  }

  /**
   * Cancels a renderer request of the same sender. An unknown or finished
   * request, or one of another window, is left alone.
   */
  cancel(owner: AiRequestOwner): void {
    this.#requests.get(requestKey(owner))?.abort()
  }

  /**
   * One run of a resolved profile in a project's environment (Local, WSL or
   * SSH), or locally in the home directory when `projectId` is null.
   */
  async run(
    projectId: string | null,
    profile: AgentProfile,
    prompt: string,
    channel: string,
    signal?: AbortSignal,
  ): Promise<string> {
    let cwd = this.#homeDir
    let shellChoice: string | null = null
    if (projectId !== null) {
      const project = this.#projects.get(projectId)
      if (project === null) {
        throw new AppError(
          'not_found',
          'Project not found.',
          channel,
          undefined,
          AI_HEADLESS_ERROR.projectNotFound,
        )
      }
      cwd = project.path
      shellChoice = this.#shellChoice?.(projectId) ?? null
    }
    const controller = new AbortController()
    this.#running.add(controller)
    try {
      return await this.#runner.run({
        profile,
        prompt,
        cwd,
        channel,
        shellChoice,
        signal:
          signal === undefined ? controller.signal : AbortSignal.any([signal, controller.signal]),
      })
    } finally {
      this.#running.delete(controller)
    }
  }

  /** App quit: cancel every run so no headless process outlives NeKode. */
  shutdown(): void {
    for (const controller of this.#running) controller.abort()
  }

  #profile(profileId: string, channel: string): AgentProfile {
    const profile = this.#profiles.libraryGet().profiles.find((entry) => entry.id === profileId)
    if (profile === undefined) {
      throw new AppError(
        'not_found',
        'AI profile not found.',
        channel,
        undefined,
        AI_HEADLESS_ERROR.profileNotFound,
      )
    }
    return profile
  }

  #headlessProfile(profileId: string, channel: string): AgentProfile {
    const profile = this.#profile(profileId, channel)
    if (profile.headlessArgs === undefined) {
      throw new AppError(
        'validation',
        `AI profile "${profile.name}" has no headless mode.`,
        channel,
        undefined,
        AI_HEADLESS_ERROR.notConfigured,
      )
    }
    return profile
  }

  async #owned<T>(
    owner: AiRequestOwner | undefined,
    channel: string,
    operation: (signal?: AbortSignal) => Promise<T>,
  ): Promise<T> {
    if (owner === undefined) return operation()
    const key = requestKey(owner)
    if (this.#requests.has(key)) {
      throw new AppError('conflict', 'This AI request is already running.', channel)
    }
    const controller = new AbortController()
    this.#requests.set(key, controller)
    try {
      return await operation(controller.signal)
    } finally {
      this.#requests.delete(key)
    }
  }
}

function requestKey(owner: AiRequestOwner): string {
  return `${owner.senderId}\u0000${owner.requestId}`
}
