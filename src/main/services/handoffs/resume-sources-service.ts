import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import {
  DEFAULT_RESUME_INSTRUCTION,
  type ResumeMigrationNotice,
} from '@shared/contracts/action-instructions-contract'
import { APP_STATE_KEY } from '@shared/contracts/app-state-contract'
import {
  formatResumePrompt,
  HARNESS_RESUME_SOURCE,
  isLocalProgressResumeSource,
  LOCAL_PROGRESS_RESUME_SOURCE_ID,
  localProgressResumeTemplate,
  matchesResumeCandidateRef,
  projectResumeTemplateKey,
  RESUME_SOURCES_STATE_KEY,
  type ResumeDiscoveryCandidate,
  type ResumeSourceAvailability,
  type ResumeSourceBinding,
  type ResumeSourceCandidate,
  type ResumeSourceDiscovery,
  type ResumeSourceLibrary,
  type ResumeSourcePreview,
  type ResumeSourcePut,
  type ResumeSourcesChanged,
  type ResumeSourceTemplate,
  type ResumeSourceUsage,
} from '@shared/contracts/resume-sources-contract'
import {
  resumeSourcePutSchema,
  storedResumeSourceSchema,
} from '@shared/contracts/resume-sources-schema'
import { WORK_RECORD_SKILL_FILE_PATH, type WorkRecordSkillPreview } from '@shared/ipc-contract'
import { AppError } from '@shared/ipc-error'
import {
  AgentSkillFile,
  buildWorkRecordSkill,
  type WorkRecordSkillSource,
} from '../agent-skill-file'
import { discoverResumeCommand, type runResumeCommand } from './resume-source-command'
import { checkResumeCancelled, discoverResumeFiles } from './resume-source-files'

export const RESUME_DISCOVERY_TIMEOUT_MS = 30000
const RESUME_SELECTION_TTL_MS = 15 * 60 * 1000

interface ResumeSelectionRecord {
  candidate: ResumeSourceCandidate
  fingerprint: string
  consumed: boolean
  attemptId?: string
  authorized?: boolean
}

interface ResumeSourcesDeps {
  state: { get(key: string): string | null; set(key: string, value: string): void }
  projects: {
    get(id: string): { path: string } | null
    list?(): Array<{ id: string; name: string }>
  }
  timeoutMs?: number
  runCommand?: typeof runResumeCommand
  readLegacyTemplate?: () => Promise<string | null>
  /** Effective application-level Resume instruction (NEKODE-187), read per composition. */
  resumeInstruction?: () => string
  /** Shared skill-file writer; defaults to the work record skill path. */
  skillFile?: AgentSkillFile
  /**
   * Local-only boundary for the skill surfaces. The composition injects it so
   * an SSH project rejects with `unsupported` before any path is derived.
   */
  requireLocalProject?: (projectId: string, channel: string) => void
}

function skillSourceFor(template: ResumeSourceTemplate): WorkRecordSkillSource {
  if (isLocalProgressResumeSource(template.source)) return { kind: 'local-progress' }
  if (template.source.kind === 'command') {
    return template.source.protocol === 'agent-harness'
      ? { kind: 'agent-harness' }
      : { kind: 'command-source', name: template.name }
  }
  return {
    kind: 'file-source',
    name: template.name,
    directory: template.source.directory,
    pattern: template.source.pattern,
    recursive: template.source.recursive,
    identity: template.source.identity,
  }
}

async function computeFileFingerprint(path: string, signal: AbortSignal): Promise<string> {
  checkResumeCancelled(signal)
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK)
  try {
    checkResumeCancelled(signal)
    const stat = await file.stat({ bigint: true })
    if (!stat.isFile()) throw new AppError('config', 'Expected a regular readable file.')
    if (stat.size > 1024 * 1024) throw new AppError('config', 'File exceeds the 1 MiB limit.')
    const bytes = Buffer.alloc(1024 * 1024 + 1)
    let size = 0
    while (size < bytes.length) {
      checkResumeCancelled(signal)
      const result = await file.read(bytes, size, bytes.length - size)
      if (result.bytesRead === 0) break
      size += result.bytesRead
    }
    if (size > 1024 * 1024) throw new AppError('config', 'File exceeds the 1 MiB limit.')
    try {
      new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, size))
    } catch {
      throw new AppError('config', 'File is not valid UTF-8.')
    }
    const digest = createHash('sha256').update(bytes.subarray(0, size)).digest('hex')
    return `${stat.dev}:${stat.ino}:${digest}`
  } finally {
    await file.close()
  }
}

async function abortableFiles(
  projectPath: string,
  source: import('@shared/contracts/resume-sources-contract').ResumeFileSource,
  signal: AbortSignal,
) {
  let abort!: () => void
  const cancelled = new Promise<never>((_resolve, reject) => {
    abort = () => reject(signal.reason)
    signal.addEventListener('abort', abort, { once: true })
    if (signal.aborted) abort()
  })
  try {
    return await Promise.race([discoverResumeFiles(projectPath, source, signal), cancelled])
  } finally {
    signal.removeEventListener('abort', abort)
  }
}

export class ResumeSourcesService {
  readonly #deps: ResumeSourcesDeps
  readonly #skillFile: AgentSkillFile
  readonly #listeners = new Set<(event: ResumeSourcesChanged) => void>()
  #stopping = false
  /** The last deleted row and its place, in memory only (NEKODE-269). */
  #deleted: { row: ResumeSourceTemplate; index: number } | null = null
  readonly #requests = new Map<
    string,
    { controller: AbortController; templateId: string; projectId: string; completed: Promise<void> }
  >()
  readonly #bindingRevisions = new Map<string, number>()
  readonly #selections = new Map<
    string,
    {
      projectId: string
      templateId: string
      templateRevision: number
      bindingRevision: number
      projectPath: string
      expiry: ReturnType<typeof setTimeout>
      closed: boolean
      records: Map<string, ResumeSelectionRecord>
    }
  >()

  constructor(deps: ResumeSourcesDeps) {
    this.#deps = deps
    this.#skillFile =
      deps.skillFile ??
      new AgentSkillFile({ projects: deps.projects, path: WORK_RECORD_SKILL_FILE_PATH })
  }

  bind(projectId: string, templateId: string | null): ResumeSourceBinding {
    const project = this.#deps.projects.get(projectId)
    if (project === null) throw new AppError('not_found', 'Project not found.')
    if (templateId !== null) {
      const template = this.list().templates.find((row) => row.id === templateId)
      if (template === undefined) throw new AppError('not_found', 'Resume template not found.')
    }
    const previous = this.binding(projectId).templateId
    // Read before the write. None must keep working with an unreadable library.
    const revision = templateId === null ? this.#revisionOrFirst() : this.list().revision
    const currentRev = this.#bindingRevisions.get(projectId) ?? 0
    this.#bindingRevisions.set(projectId, currentRev + 1)
    this.#deps.state.set(projectResumeTemplateKey(projectId), templateId ?? '')
    // An open board rereads which tasks have a work record. None names the source it left.
    const affected = templateId ?? previous
    if (affected !== null) this.#notify(affected, revision)
    return { projectId, templateId }
  }

  binding(projectId: string): ResumeSourceBinding {
    const project = this.#deps.projects.get(projectId)
    if (project === null) throw new AppError('not_found', 'Project not found.')
    const raw = this.#deps.state.get(projectResumeTemplateKey(projectId))
    const templateId = raw === null || raw.trim().length === 0 ? null : raw.trim()
    return { projectId, templateId }
  }

  /** The bound source and the skill text kind, or a typed error. */
  #boundSkillSource(
    projectId: string,
    channel: string,
  ): { template: ResumeSourceTemplate; source: WorkRecordSkillSource } {
    const project = this.#deps.projects.get(projectId)
    if (project === null) throw new AppError('not_found', 'Project not found.', channel)
    const { templateId } = this.binding(projectId)
    if (templateId === null) {
      throw new AppError(
        'validation_error',
        'Bind a work record source before teaching agents.',
        channel,
      )
    }
    const template = this.list().templates.find((row) => row.id === templateId)
    if (template === undefined) {
      throw new AppError(
        'validation_error',
        'The bound work record source no longer exists. Bind another source before teaching agents.',
        channel,
      )
    }
    return { template, source: skillSourceFor(template) }
  }

  /**
   * `Teach agents` preview in Project Settings, Work record (separation spec):
   * the exact text for the bound work record source, the current
   * `.agents/skills/nekode-work-record/SKILL.md`, and the write token.
   */
  async skillPreview(projectId: string): Promise<WorkRecordSkillPreview> {
    const channel = 'resumeSources:skillPreview'
    this.#deps.requireLocalProject?.(projectId, channel)
    const { template, source } = this.#boundSkillSource(projectId, channel)
    const text = buildWorkRecordSkill(source)
    const disk = await this.#skillFile.preview(projectId, text, channel)
    return {
      path: WORK_RECORD_SKILL_FILE_PATH,
      origin: source.kind,
      sourceName: template.name,
      exists: disk.exists,
      current: disk.current,
      text,
      token: disk.token,
    }
  }

  /**
   * `Teach agents` confirm: rebuilds the text from the stored binding and the
   * disk, and writes only when its token still equals the confirmed one.
   */
  async writeSkill(projectId: string, token: string): Promise<void> {
    const channel = 'resumeSources:writeSkill'
    this.#deps.requireLocalProject?.(projectId, channel)
    const { source } = this.#boundSkillSource(projectId, channel)
    await this.#skillFile.write(projectId, buildWorkRecordSkill(source), token, channel)
  }

  /**
   * Registered projects that bind this template, sorted by name. Read-only:
   * no binding, inventory or revision changes (spec NEKODE-172).
   */
  usage(templateId: string): ResumeSourceUsage {
    const template = this.list().templates.find((row) => row.id === templateId)
    if (template === undefined) throw new AppError('not_found', 'Resume template not found.')
    const projects = this.#deps.projects.list?.() ?? []
    return {
      templateId,
      projects: projects
        .filter(
          (project) => this.#deps.state.get(projectResumeTemplateKey(project.id)) === templateId,
        )
        .map((project) => ({ id: project.id, name: project.name }))
        .sort(
          (left, right) => left.name.localeCompare(right.name) || left.id.localeCompare(right.id),
        ),
    }
  }

  list(): ResumeSourceLibrary {
    const library = this.#library()
    if (this.#deleted === null) return library
    const { id, name } = this.#deleted.row
    return { ...library, restorable: { id, name } }
  }

  #library(): ResumeSourceLibrary {
    const stored = this.#stored()
    if (stored === null)
      return {
        revision: 1,
        templates: [
          {
            id: 'agent-harness',
            revision: 1,
            name: 'Agent Harness',
            source: structuredClone(HARNESS_RESUME_SOURCE),
          },
          localProgressResumeTemplate(1),
        ],
      }
    return {
      revision: stored.revision,
      templates: stored.templates.map(({ id, revision, name, source }) => ({
        id,
        revision,
        name,
        source,
      })),
    }
  }

  /**
   * One-time NEKODE-187 migration of template prompts into the application
   * Resume instruction. Runs only while `instructions.resume` is absent. An
   * identical prompt set is kept; differing prompts give the default plus a
   * notice. The notice is written before the marker key so a failed write
   * leaves the migration to run again. Stored rows are not rewritten.
   */
  migrateResumeInstruction(): void {
    const state = this.#deps.state
    if (state.get(APP_STATE_KEY.resumeInstruction) !== null) return
    const stored = this.#stored()
    if (stored === null) return
    const projects = this.#deps.projects.list?.() ?? []
    const bound = new Set(
      projects
        .map((project) => state.get(projectResumeTemplateKey(project.id)))
        .filter((id): id is string => id !== null && id.trim().length > 0),
    )
    const boundRows = stored.templates.filter((row) => bound.has(row.id))
    const rows = (boundRows.length > 0 ? boundRows : stored.templates).filter(
      (row): row is typeof row & { prompt: string } => typeof row.prompt === 'string',
    )
    const distinct = new Map<string, string[]>()
    for (const row of rows)
      distinct.set(row.prompt, [...(distinct.get(row.prompt) ?? []), row.name])
    if (distinct.size === 1) {
      state.set(APP_STATE_KEY.resumeInstruction, [...distinct.keys()][0])
      return
    }
    if (distinct.size > 1) {
      const notice: ResumeMigrationNotice = {
        prompts: [...distinct].map(([prompt, templates]) => ({ prompt, templates })),
      }
      state.set(APP_STATE_KEY.resumeMigration, JSON.stringify(notice))
    }
    state.set(APP_STATE_KEY.resumeInstruction, DEFAULT_RESUME_INSTRUCTION)
  }

  /**
   * Seeds the ready `Local work record` source once (local-task-workflow spec).
   * A fresh library already contains it; a stored library written before the
   * preset gets one ordinary row. The marker makes a later delete durable.
   * A failed save leaves the marker unset so the next start retries.
   */
  seedLocalPreset(): void {
    const state = this.#deps.state
    const marker = APP_STATE_KEY.resumeSourcesLocalPresetSeeded
    if (state.get(marker) !== null) return
    const stored = this.#stored()
    if (stored === null) {
      state.set(marker, '1')
      return
    }
    const present = stored.templates.some(
      (row) =>
        row.id === LOCAL_PROGRESS_RESUME_SOURCE_ID || isLocalProgressResumeSource(row.source),
    )
    if (!present) {
      const revision = stored.revision + 1
      this.#save(
        { revision, templates: [...stored.templates, localProgressResumeTemplate(revision)] },
        LOCAL_PROGRESS_RESUME_SOURCE_ID,
      )
    }
    state.set(marker, '1')
  }

  #stored(): {
    revision: number
    templates: Array<ResumeSourceLibrary['templates'][number] & { prompt?: string }>
  } | null {
    const raw = this.#deps.state.get(RESUME_SOURCES_STATE_KEY)
    if (raw === null) return null
    try {
      const document = JSON.parse(raw) as {
        revision: number
        templates: Array<ResumeSourceLibrary['templates'][number] & { prompt?: string }>
      }
      if (
        !Number.isSafeInteger(document.revision) ||
        document.revision < 1 ||
        !Array.isArray(document.templates)
      )
        throw new Error()
      const ids = new Set<string>()
      for (const row of document.templates) {
        const valid = storedResumeSourceSchema.safeParse(row)
        if (
          !valid.success ||
          row.id === null ||
          row.revision === null ||
          row.revision > document.revision ||
          ids.has(row.id)
        )
          throw new Error()
        ids.add(row.id)
      }
      return document
    } catch {
      throw new AppError(
        'config',
        'Saved Resume templates are invalid. Repair the Resume template library before saving changes.',
      )
    }
  }

  put(input: ResumeSourcePut): ResumeSourceLibrary {
    const parsed = resumeSourcePutSchema.safeParse(input)
    if (!parsed.success) throw new AppError('validation', parsed.error.issues[0].message)
    const library = this.list()
    if (input.id !== null && input.revision !== null)
      this.#template(library, input.id, input.revision)
    const id = input.id ?? randomUUID()
    const next = { ...input, id, revision: library.revision + 1 }
    return this.#save(
      {
        revision: next.revision,
        templates: [...this.#storedRows(library).filter((row) => row.id !== id), next],
      },
      id,
    )
  }

  duplicate(id: string, revision: number): ResumeSourceLibrary {
    const template = this.#template(this.list(), id, revision)
    return this.put({
      ...template,
      id: null,
      revision: null,
      name: `${template.name.slice(0, 190)} copy`,
    })
  }

  delete(id: string, revision: number): ResumeSourceLibrary {
    const library = this.list()
    this.#template(library, id, revision)
    const count = this.usage(id).projects.length
    if (count > 0) {
      throw new AppError(
        'conflict',
        `This source is used by ${count === 1 ? '1 project. Choose another source in its' : `${count} projects. Choose another source in their`} Project Settings first.`,
      )
    }
    const rows = this.#storedRows(library)
    const index = rows.findIndex((row) => row.id === id)
    this.#save(
      { revision: library.revision + 1, templates: rows.filter((row) => row.id !== id) },
      id,
    )
    this.#deleted = { row: rows[index], index }
    return this.list()
  }

  /**
   * Puts the last deleted source back at its place with a new revision. A
   * failed save keeps it, so the user can retry (NEKODE-269).
   */
  restore(id: string): ResumeSourceLibrary {
    const deleted = this.#deleted
    if (deleted === null || deleted.row.id !== id)
      throw new AppError('not_found', 'This source can no longer be restored.')
    const library = this.list()
    const revision = library.revision + 1
    const templates = [...this.#storedRows(library)]
    templates.splice(deleted.index, 0, { ...deleted.row, revision })
    this.#save({ revision, templates }, id)
    this.#deleted = null
    return this.list()
  }

  /**
   * Rows to persist unchanged: the stored rows, so an untouched row keeps a
   * legacy prompt until that row itself is saved (NEKODE-187); the built-in
   * library when nothing is stored yet.
   */
  #storedRows(library: ResumeSourceLibrary): ResumeSourceLibrary['templates'] {
    return this.#stored()?.templates ?? library.templates
  }

  #save(library: ResumeSourceLibrary, templateId: string): ResumeSourceLibrary {
    this.#deps.state.set(RESUME_SOURCES_STATE_KEY, JSON.stringify(library))
    for (const request of this.#requests.values())
      if (request.templateId === templateId)
        request.controller.abort(
          new AppError('conflict', 'The Resume template changed. Test the saved version again.'),
        )
    this.#notify(templateId, library.revision)
    // Stored rows may keep a legacy prompt; callers get the prompt-free contract shape.
    return this.list()
  }

  #template(library: ResumeSourceLibrary, id: string, revision: number) {
    const template = library.templates.find((row) => row.id === id)
    if (template === undefined) throw new AppError('not_found', 'Resume template not found.')
    if (template.revision !== revision)
      throw new AppError('conflict', 'The Resume template changed. Reload it and retry.')
    return template
  }

  async test(
    templateId: string,
    projectId: string,
    revision: number,
    requestId: string,
  ): Promise<ResumeSourcePreview> {
    if (this.#stopping) throw new AppError('conflict', 'Resume discovery is shutting down.')
    const template = this.#template(this.list(), templateId, revision)
    const project = this.#deps.projects.get(projectId)
    if (project === null) throw new AppError('not_found', 'Project not found.')
    if (this.#requests.has(requestId))
      throw new AppError('conflict', 'This Resume Test request is already running.')
    const controller = new AbortController()
    let finish!: () => void
    const completed = new Promise<void>((resolve) => {
      finish = resolve
    })
    this.#requests.set(requestId, { controller, templateId, projectId, completed })
    const timeout = setTimeout(
      () =>
        controller.abort(
          new AppError(
            'timeout',
            'Resume discovery exceeded 30 seconds. Narrow the source or fix its command.',
          ),
        ),
      this.#deps.timeoutMs ?? RESUME_DISCOVERY_TIMEOUT_MS,
    )
    try {
      const inventory =
        template.source.kind === 'files'
          ? await abortableFiles(project.path, template.source, controller.signal)
          : {
              candidates: await discoverResumeCommand(
                project.path,
                template.source,
                controller.signal,
                this.#deps.runCommand,
              ),
              rejections: [],
            }
      checkResumeCancelled(controller.signal)
      if (this.#deps.projects.get(projectId)?.path !== project.path)
        throw new AppError('conflict', 'Project changed. Test again.')
      this.#template(this.list(), templateId, revision)
      return { projectId, templateId, revision, ...inventory }
    } finally {
      clearTimeout(timeout)
      this.#requests.delete(requestId)
      finish()
    }
  }

  async availability(projectId: string, requestId: string): Promise<ResumeSourceAvailability> {
    const { templateId } = this.binding(projectId)
    const template = this.list().templates.find((row) => row.id === templateId)
    if (!template) throw new AppError('not_found', 'No Resume template is configured.')
    const revision = this.#bindingRevisions.get(projectId)
    const { candidates, rejections } = await this.test(
      template.id,
      projectId,
      template.revision,
      requestId,
    )
    if (
      revision !== this.#bindingRevisions.get(projectId) ||
      this.binding(projectId).templateId !== template.id
    )
      throw new AppError('conflict', 'Project Resume configuration has changed.')
    return { candidates: candidates.map(({ id }) => ({ id })), rejections }
  }

  async discover(projectId: string, requestId: string): Promise<ResumeSourceDiscovery> {
    if (this.#stopping) throw new AppError('conflict', 'Resume discovery is shutting down.')
    const project = this.#deps.projects.get(projectId)
    if (project === null) throw new AppError('not_found', 'Project not found.')
    const { templateId } = this.binding(projectId)
    if (templateId === null)
      throw new AppError('not_found', 'No Resume template is configured for this project.')
    const template = this.list().templates.find((row) => row.id === templateId)
    if (template === undefined) throw new AppError('not_found', 'Resume template not found.')
    if (this.#requests.has(requestId) || this.#selections.has(requestId))
      throw new AppError('conflict', 'This Resume discovery request is already running.')
    const bindingRevision = this.#bindingRevisions.get(projectId) ?? 0
    const controller = new AbortController()
    let finish!: () => void
    const completed = new Promise<void>((resolve) => {
      finish = resolve
    })
    this.#requests.set(requestId, { controller, templateId: template.id, projectId, completed })
    const timeout = setTimeout(
      () =>
        controller.abort(
          new AppError(
            'timeout',
            'Resume discovery exceeded 30 seconds. Narrow the source or fix its command.',
          ),
        ),
      this.#deps.timeoutMs ?? RESUME_DISCOVERY_TIMEOUT_MS,
    )
    try {
      const inventory =
        template.source.kind === 'files'
          ? await abortableFiles(project.path, template.source, controller.signal)
          : {
              candidates: await discoverResumeCommand(
                project.path,
                template.source,
                controller.signal,
                this.#deps.runCommand,
              ),
              rejections: [],
            }
      checkResumeCancelled(controller.signal)
      if (this.#deps.projects.get(projectId)?.path !== project.path)
        throw new AppError('conflict', 'Project changed. Test again.')
      const currentTemplate = this.#template(this.list(), template.id, template.revision)
      const records = new Map<string, ResumeSelectionRecord>()
      const candidates: ResumeDiscoveryCandidate[] = []
      for (const candidate of inventory.candidates) {
        checkResumeCancelled(controller.signal)
        const token = randomUUID()
        const fingerprint = await computeFileFingerprint(candidate.path, controller.signal)
        records.set(token, {
          candidate,
          fingerprint,
          consumed: false,
        })
        candidates.push({
          token,
          id: candidate.id,
          title: candidate.title,
          displayPath: candidate.displayPath,
          worktree: candidate.worktree,
          modifiedAt: candidate.modifiedAt,
          status: candidate.status,
          current_phase: candidate.current_phase,
          current_step: candidate.current_step,
          next_action: candidate.next_action,
          awaiting_resumption: candidate.awaiting_resumption,
        })
      }
      checkResumeCancelled(controller.signal)
      if (
        bindingRevision !== (this.#bindingRevisions.get(projectId) ?? 0) ||
        this.binding(projectId).templateId !== template.id ||
        this.#deps.projects.get(projectId)?.path !== project.path
      )
        throw new AppError('conflict', 'Project Resume configuration has changed. Refresh Resume.')
      this.#template(this.list(), template.id, template.revision)
      const expiry = setTimeout(() => this.#releaseSelection(requestId), RESUME_SELECTION_TTL_MS)
      expiry.unref()
      this.#selections.set(requestId, {
        projectId,
        templateId: currentTemplate.id,
        templateRevision: currentTemplate.revision,
        bindingRevision,
        projectPath: project.path,
        expiry,
        closed: false,
        records,
      })
      return {
        projectId,
        templateId: currentTemplate.id,
        revision: currentTemplate.revision,
        candidates,
        rejections: inventory.rejections,
      }
    } finally {
      clearTimeout(timeout)
      this.#requests.delete(requestId)
      finish()
    }
  }

  async prepare(projectId: string, token: string, requestId: string): Promise<string> {
    const candidate = await this.#validateSelection(projectId, token, requestId)
    return formatResumePrompt(this.#resumeInstruction(), candidate.displayPath)
  }

  #findSelection(projectId: string, token: string, attemptId?: string) {
    for (const [id, inventory] of this.#selections) {
      if (inventory.projectId !== projectId) continue
      const record = inventory.records.get(token)
      if (record && (!inventory.closed || (record.authorized && record.attemptId === attemptId)))
        return { id, inventory, record }
    }
    throw new AppError('conflict', 'Invalid or expired Resume selection. Refresh the Resume list.')
  }

  async launchDirectory(
    projectId: string,
    token: string,
    attemptId: string,
    ref: string,
    picker: boolean,
    prompt: string,
  ) {
    const { inventory, record } = this.#findSelection(projectId, token, attemptId)
    const candidate = record.candidate
    if (
      !record.consumed ||
      (picker
        ? !candidate.worktree?.linked || candidate.id !== ref
        : !matchesResumeCandidateRef(ref, candidate.id)) ||
      prompt !== formatResumePrompt(this.#resumeInstruction(), candidate.displayPath)
    ) {
      throw new AppError('conflict', 'Invalid Resume destination. Refresh the list.')
    }
    if (record.attemptId && record.attemptId !== attemptId)
      throw new AppError('conflict', 'This Resume selection was already launched.')
    record.attemptId = attemptId
    await this.#validateSelection(projectId, token, randomUUID(), attemptId)
    record.authorized = true
    return candidate.ownerPath ?? inventory.projectPath
  }

  async #validateSelection(
    projectId: string,
    token: string,
    requestId: string,
    attemptId?: string,
  ): Promise<ResumeSourceCandidate> {
    if (this.#stopping) throw new AppError('conflict', 'Resume discovery is shutting down.')
    const project = this.#deps.projects.get(projectId)
    if (project === null) throw new AppError('not_found', 'Project not found.')
    const { templateId } = this.binding(projectId)
    if (templateId === null)
      throw new AppError(
        'conflict',
        'No Resume template is bound to this project. Refresh the Resume list.',
      )
    const { id, inventory, record } = this.#findSelection(projectId, token, attemptId)
    const currentBindingRev = this.#bindingRevisions.get(projectId) ?? 0
    if (
      inventory.bindingRevision !== currentBindingRev ||
      inventory.templateId !== templateId ||
      inventory.projectPath !== project.path
    ) {
      throw new AppError(
        'conflict',
        'Project Resume configuration has changed. Refresh the Resume list.',
      )
    }
    if (record.consumed && !attemptId) {
      throw new AppError(
        'conflict',
        'This Resume selection has already been used. Refresh the Resume list.',
      )
    }
    const template = this.#template(this.list(), inventory.templateId, inventory.templateRevision)
    const { candidates: rows } = await this.test(
      template.id,
      projectId,
      template.revision,
      requestId,
    )
    if (
      !rows.some(
        (row) =>
          row.id === record.candidate.id &&
          row.path === record.candidate.path &&
          row.ownerPath === record.candidate.ownerPath &&
          row.worktree?.branch === record.candidate.worktree?.branch &&
          row.worktree?.linked === record.candidate.worktree?.linked,
      )
    )
      throw new AppError(
        'conflict',
        'The selected record changed or is no longer available. Refresh Resume.',
      )
    const controller = new AbortController()
    let fingerprint: string
    try {
      fingerprint = await computeFileFingerprint(record.candidate.path, controller.signal)
    } catch {
      throw new AppError(
        'conflict',
        'The selected candidate has changed or is no longer available. Refresh the Resume list.',
      )
    }
    if (
      fingerprint !== record.fingerprint ||
      this.#selections.get(id) !== inventory ||
      inventory.records.get(token) !== record ||
      (record.consumed && !attemptId) ||
      this.#deps.projects.get(projectId)?.path !== project.path ||
      inventory.bindingRevision !== (this.#bindingRevisions.get(projectId) ?? 0)
    ) {
      throw new AppError('conflict', 'The selected candidate has changed. Refresh the Resume list.')
    }
    this.#template(this.list(), inventory.templateId, inventory.templateRevision)
    record.consumed = true
    return record.candidate
  }

  #resumeInstruction(): string {
    return this.#deps.resumeInstruction?.() ?? DEFAULT_RESUME_INSTRUCTION
  }

  async importLegacy(): Promise<string | null> {
    if (this.#deps.readLegacyTemplate) {
      return this.#deps.readLegacyTemplate()
    }
    return null
  }

  cancel(requestId: string): void {
    const selection = this.#selections.get(requestId)
    if (selection) {
      selection.closed = true
      // An existing chat can retry its confirmed launch after the picker closes.
      for (const [token, record] of selection.records)
        if (!record.authorized) selection.records.delete(token)
      if (selection.records.size === 0) this.#releaseSelection(requestId)
    }
    this.#requests
      .get(requestId)
      ?.controller.abort(new AppError('conflict', 'Resume discovery was cancelled.'))
  }
  #releaseSelection(requestId: string): void {
    const selection = this.#selections.get(requestId)
    if (!selection) return
    clearTimeout(selection.expiry)
    this.#selections.delete(requestId)
  }

  dropProject(projectId: string): void {
    for (const [id, request] of this.#requests) if (request.projectId === projectId) this.cancel(id)
    for (const [id, selection] of this.#selections)
      if (selection.projectId === projectId) this.#releaseSelection(id)
    this.#bindingRevisions.delete(projectId)
  }
  async shutdown(): Promise<void> {
    this.#stopping = true
    const requests = [...this.#requests.values()]
    for (const id of this.#requests.keys()) this.cancel(id)
    for (const id of this.#selections.keys()) this.#releaseSelection(id)
    await Promise.all(requests.map((request) => request.completed))
  }
  #revisionOrFirst(): number {
    try {
      return this.list().revision
    } catch (cause) {
      if (cause instanceof AppError && cause.code === 'config') return 1
      throw cause
    }
  }
  #notify(templateId: string, revision: number): void {
    for (const listener of this.#listeners) listener({ revision, templateId })
  }
  onChanged(callback: (event: ResumeSourcesChanged) => void): () => void {
    this.#listeners.add(callback)
    return () => this.#listeners.delete(callback)
  }
}
