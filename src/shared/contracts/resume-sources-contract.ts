export interface ResumeFileSource {
  kind: 'files'
  directory: string
  pattern: string
  recursive: boolean
  identity: 'stem' | 'parent'
}

export interface ResumeCommandSource {
  kind: 'command'
  protocol: 'generic' | 'agent-harness'
  executable: string
  args: string[]
}

export type ResumeSource = ResumeFileSource | ResumeCommandSource

/**
 * A reusable Resume source (NEKODE-187: formerly a Resume template). It owns
 * discovery only; the Resume instruction is application-level.
 */
export interface ResumeSourceTemplate {
  id: string
  revision: number
  name: string
  source: ResumeSource
}

export interface ResumeSourceLibrary {
  revision: number
  templates: ResumeSourceTemplate[]
  /** The last deleted source while `restore` can bring it back; never stored. */
  restorable?: { id: string; name: string }
}

/** A nonblank absolute directory, or a relative one that stays within the project. */
export function isAllowedResumeDirectory(value: string): boolean {
  if (!value.trim()) return false
  if (/^(?:[A-Za-z]:[\\/]|[\\/])/.test(value)) return true
  if (/^[A-Za-z]:/.test(value)) return false
  let depth = 0
  for (const part of value.split(/[\\/]/)) {
    if (part === '..') {
      if (--depth < 0) return false
    } else if (part !== '' && part !== '.') depth++
  }
  return true
}

export interface ResumeSourcePut {
  id: string | null
  revision: number | null
  name: string
  source: ResumeSource
}

export interface ResumeWorktree {
  directory: string
  branch?: string
  linked: boolean
}

export interface ResumeSourceCandidate {
  worktree?: ResumeWorktree
  ownerPath?: string
  id: string
  title: string
  path: string
  displayPath: string
  modifiedAt: string
  status?: string
  current_phase?: string
  current_step?: string
  next_action?: string
  awaiting_resumption?: boolean
}

export interface ResumeSourcePreview {
  projectId: string
  templateId: string
  revision: number
  candidates: ResumeSourceCandidate[]
  rejections: Array<{ path: string; reason: string }>
}

export interface ResumeSourcesChanged {
  revision: number
  templateId: string
}

/**
 * Registered projects that currently bind one Resume template
 * (spec handoff-resume-flow, NEKODE-172). Read-only: editing the template
 * prompt affects exactly these projects.
 */
export interface ResumeSourceUsage {
  templateId: string
  projects: Array<{ id: string; name: string }>
}

export function isResumeSourcesChanged(value: unknown): value is ResumeSourcesChanged {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const event = value as Record<string, unknown>
  return (
    typeof event.revision === 'number' &&
    Number.isSafeInteger(event.revision) &&
    event.revision > 0 &&
    typeof event.templateId === 'string' &&
    /^[a-zA-Z0-9_-]{1,128}$/.test(event.templateId)
  )
}

export const RESUME_SOURCES_STATE_KEY = 'resume.sources'

export function isResumeSourcesStateKey(key: string): boolean {
  return key === RESUME_SOURCES_STATE_KEY || key.startsWith('project.resumeTemplate:')
}

export interface ResumeSourceBinding {
  projectId: string
  templateId: string | null
}

export interface ResumeDiscoveryCandidate {
  worktree?: ResumeWorktree
  token: string
  id: string
  title: string
  displayPath: string
  modifiedAt: string
  status?: string
  current_phase?: string
  current_step?: string
  next_action?: string
  awaiting_resumption?: boolean
}

export interface ResumeSourceDiscovery {
  projectId: string
  templateId: string
  revision: number
  candidates: ResumeDiscoveryCandidate[]
  rejections: Array<{ path: string; reason: string }>
}

export interface ResumeSourceAvailability {
  candidates: Array<{ id: string }>
  rejections: ResumeSourceDiscovery['rejections']
}

/** Instructions use project-relative forward slashes; lists keep runtime display separators. */
export function formatResumePrompt(prompt: string, displayPath: string): string {
  const instructionPath = displayPath.replaceAll('\\', '/')
  return prompt.replaceAll(/\{(?:taskPath|handoffPath)\}/g, () => instructionPath)
}

export const projectResumeTemplateKey = (projectId: string): string =>
  `project.resumeTemplate:${projectId}`

export const HARNESS_RESUME_SOURCE: ResumeCommandSource = {
  kind: 'command',
  protocol: 'agent-harness',
  executable: 'python',
  args: ['.agents/scripts/taskctl', 'list', '--json'],
}

export const LOCAL_PROGRESS_RESUME_SOURCE_ID = 'local-progress'
export const LOCAL_PROGRESS_RESUME_NAME = 'Local work record'

/**
 * Ready Resume template for the no-Harness local task workflow
 * (local-task-workflow spec Behaviour 3-4): one progress file per card under
 * `work/<ref>/progress.md`, identified by its immediate parent directory.
 * It is a starting point only: selecting it creates and binds nothing.
 */
export const LOCAL_PROGRESS_RESUME_SOURCE: ResumeFileSource = {
  kind: 'files',
  directory: 'work',
  pattern: 'progress.md',
  recursive: true,
  identity: 'parent',
}

/** Ready saved source seeded once into the library (local-task-workflow spec). */
export function localProgressResumeTemplate(revision: number): ResumeSourceTemplate {
  return {
    id: LOCAL_PROGRESS_RESUME_SOURCE_ID,
    revision,
    name: LOCAL_PROGRESS_RESUME_NAME,
    source: { ...LOCAL_PROGRESS_RESUME_SOURCE },
  }
}

export function isLocalProgressResumeSource(source: ResumeSource): boolean {
  return (
    source.kind === 'files' &&
    source.directory === LOCAL_PROGRESS_RESUME_SOURCE.directory &&
    source.pattern === LOCAL_PROGRESS_RESUME_SOURCE.pattern &&
    source.recursive === LOCAL_PROGRESS_RESUME_SOURCE.recursive &&
    source.identity === LOCAL_PROGRESS_RESUME_SOURCE.identity
  )
}

/**
 * Full-ref match (local-task-workflow spec Behaviour 12): exact equality or
 * the ref followed by `-`. `T-1` matches `T-1` and `T-1-follow-up`, not
 * `T-10` or `old-T-1`.
 */
export function matchesResumeCandidateRef(ref: string, candidateId: string): boolean {
  const candidate = candidateId.trim().toLowerCase()
  const expected = ref.trim().toLowerCase()
  return candidate === expected || candidate.startsWith(`${expected}-`)
}
