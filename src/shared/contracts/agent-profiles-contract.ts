import type { AgentProjectSelectionInput } from './agent-profiles-schema'

// Validated payload types are inferred from their schemas (one source of truth).
export type { AgentProfilePut, AgentProjectSelectionInput } from './agent-profiles-schema'

/**
 * The one argv element a profile reserves for the launch prompt. The saved
 * prompt replaces this whole element later; it is never concatenated into
 * another argument. Stage 2 only stores the literal.
 */
export const AGENT_PROMPT_PLACEHOLDER = '{prompt}'

/** One global agent launch definition. `id` is minted in main. */
export interface AgentProfile {
  id: string
  name: string
  executable: string
  args: string[]
  /** Complete argv for New Chat; absent keeps legacy prompt removal, [] means no arguments. */
  interactiveArgs?: string[]
  /**
   * Complete argv of a headless run with exactly one whole `{prompt}`
   * element (spec ai-profiles rule 2). Absent means no headless mode.
   */
  headlessArgs?: string[]
  originProjectName?: string
}

/** What a removal check asks about: the whole profile or only its headless mode. */
export const AGENT_PROFILE_REMOVALS = ['delete', 'headless'] as const
export type AgentProfileRemoval = (typeof AGENT_PROFILE_REMOVALS)[number]

export interface AgentProfilesLibrary {
  version: 1
  profiles: AgentProfile[]
}

export interface AgentProfileTemplate {
  id: string
  name: string
  command: string
  /** New Chat argv when removing `{prompt}` alone would leave a dangling prompt flag. */
  interactiveArgs?: string[]
  /** Headless argv, proposed only after it was verified against the real CLI. */
  headlessArgs?: string[]
}

/** Result of a successful `Test headless` run: the CLI's whole stdout. */
export interface AgentHeadlessTestResult {
  text: string
}

/**
 * `AppError.detail` sub-reasons of a headless run (spec ai-profiles "Failure
 * and edge behavior"). Each failure keeps its own detail so the renderer and
 * later consumers tell them apart without matching message text.
 */
export const AI_HEADLESS_ERROR = {
  profileNotFound: 'AI_PROFILE_NOT_FOUND',
  projectNotFound: 'AI_PROJECT_NOT_FOUND',
  notConfigured: 'AI_HEADLESS_NOT_CONFIGURED',
  promptTooLong: 'AI_HEADLESS_PROMPT_TOO_LONG',
  batchUnsupported: 'AI_HEADLESS_BATCH_UNSUPPORTED',
  executableNotFound: 'AI_HEADLESS_EXECUTABLE_NOT_FOUND',
  spawnFailed: 'AI_HEADLESS_SPAWN_FAILED',
  exit: 'AI_HEADLESS_EXIT',
  timeout: 'AI_HEADLESS_TIMEOUT',
  outputOverflow: 'AI_HEADLESS_OUTPUT_OVERFLOW',
  cancelled: 'AI_HEADLESS_CANCELLED',
  /** The consumer id is not registered (spec ai-profiles rule 12). */
  consumerNotFound: 'AI_CONSUMER_NOT_FOUND',
  /** Rule 15 step 5: no profile applies, so the consumer is disabled. */
  noEffectiveProfile: 'AI_NO_EFFECTIVE_PROFILE',
  /** Rule 18: a selection still references the profile or its headless mode. */
  profileReferenced: 'AI_PROFILE_REFERENCED',
  /** Rule 22: a stored selection document is invalid or references a missing profile. */
  selectionInvalid: 'AI_SELECTION_INVALID',
  /** Rule 21: a plugin already has an `ai/run` in flight; the request is never queued. */
  pluginBusy: 'AI_PLUGIN_BUSY',
} as const

export type AiHeadlessErrorDetail = (typeof AI_HEADLESS_ERROR)[keyof typeof AI_HEADLESS_ERROR]

export interface AgentProjectSelection extends AgentProjectSelectionInput {
  version: 1
}

/** Effective project profiles returned for launching, never stored as definitions. */
export interface AgentProfilesDocument {
  defaultId: string | null
  profiles: AgentProfile[]
}

export const AGENT_PROFILES_LIBRARY_KEY = 'agents.library'

export function projectAgentSelectionKey(projectId: string): string {
  return `project.agentSelection:${projectId}`
}

/** Per-project agent profiles document (kanban task launch amendment). */
export function projectAgentProfilesKey(projectId: string): string {
  return `project.agentProfiles:${projectId}`
}

/** Optional complete interactive argv; null means the value may be saved. */
export function agentInteractiveArgsError(value: unknown): string | null {
  if (value === undefined) return null
  if (!Array.isArray(value) || [...value].some((arg) => typeof arg !== 'string')) {
    return 'Interactive arguments must be a list of strings.'
  }
  if (value.some((arg: string) => arg.includes('\u0000'))) {
    return 'Interactive arguments must not contain NUL characters.'
  }
  if (value.some((arg: string) => arg.includes(AGENT_PROMPT_PLACEHOLDER))) {
    return 'Interactive arguments must not include {prompt}.'
  }
  return null
}

/**
 * Optional headless argv; null means the value may be saved. Present means a
 * list of strings without NUL and with exactly one whole `{prompt}` element.
 */
export function agentHeadlessArgsError(value: unknown): string | null {
  if (value === undefined) return null
  if (!Array.isArray(value) || [...value].some((arg) => typeof arg !== 'string')) {
    return 'Headless arguments must be a list of strings.'
  }
  if (value.some((arg: string) => arg.includes('\u0000'))) {
    return 'Headless arguments must not contain NUL characters.'
  }
  const placeholders = value.filter((arg: string) => arg === AGENT_PROMPT_PLACEHOLDER).length
  const hasSubstring = value.some(
    (arg: string) => arg !== AGENT_PROMPT_PLACEHOLDER && arg.includes(AGENT_PROMPT_PLACEHOLDER),
  )
  if (placeholders !== 1 || hasSubstring) {
    return 'Headless arguments must include {prompt} exactly once.'
  }
  return null
}

/**
 * Shared profile field rules. Null means the fields may be saved. Empty name,
 * empty executable, or any `{prompt}` count other than one is a validation
 * error. The placeholder must be its own argv element, not a substring.
 */
export function agentProfileFieldError(input: {
  name: string
  executable: string
  args: readonly string[]
  interactiveArgs?: readonly string[]
  headlessArgs?: readonly string[]
}): string | null {
  if (typeof input.name !== 'string' || input.name.trim().length === 0) {
    return 'Name is required.'
  }
  if (typeof input.executable !== 'string' || input.executable.trim().length === 0) {
    return 'Executable is required.'
  }
  if (!Array.isArray(input.args) || input.args.some((arg) => typeof arg !== 'string')) {
    return 'Arguments must be a list of strings.'
  }
  if ([input.name, input.executable, ...input.args].some((value) => value.includes('\u0000'))) {
    return 'Profile fields must not contain NUL characters.'
  }
  const placeholders = input.args.filter((arg) => arg === AGENT_PROMPT_PLACEHOLDER).length
  const hasSubstring = input.args.some(
    (arg) => arg !== AGENT_PROMPT_PLACEHOLDER && arg.includes(AGENT_PROMPT_PLACEHOLDER),
  )
  if (placeholders !== 1 || hasSubstring) {
    return 'Arguments must include {prompt} exactly once.'
  }
  return (
    agentInteractiveArgsError(input.interactiveArgs) ?? agentHeadlessArgsError(input.headlessArgs)
  )
}
