import {
  AGENT_SKILL_FILE_PATH,
  KANBAN_PRIORITIES,
  type KanbanAdapterInfo,
  type KanbanBoard,
  type KanbanComment,
  type KanbanCreateInput,
  type KanbanItemWriteResult,
  type KanbanPriority,
  type KanbanProjectConfig,
  type KanbanSkillOrigin,
  type KanbanSkillPreview,
  type KanbanUpdatePatch,
  LOCAL_FILE_ADAPTER_ID,
  LOCAL_FILE_ADAPTER_NAME,
  projectKanbanAdapterKey,
  projectKanbanConfigKey,
  type WorkItem,
} from '@shared/ipc-contract'
import { AppError } from '@shared/ipc-error'
import { projectEnvironment } from '@shared/project-environment'
import { AgentSkillFile, buildAgentSkill, readAdapterSkillBody } from '../agent-skill-file'
import {
  type LaunchItem,
  normalizeComments,
  normalizeItem,
  normalizeItems,
  normalizeLaunchItem,
  normalizeStates,
} from './adapter-protocol'
import { LocalTaskFile } from './local-task-file'
import {
  type KanbanAction,
  type KanbanPluginSource,
  type KanbanSources,
  normalizationError,
} from './plugin-client'

// KanbanService (spec kanban-adapter-interface Behaviour 4–11): the single
// main-process facade behind the kanban:* channels. Binding and config live
// in the flat app_state store under per-project keys; secret values are
// write-only through getConfig. Every backend call goes to a running plugin
// with the `kanban` capability (NEKODE-210); errors map to typed codes, never
// silent fallbacks (spec Errors). The built-in `local-file` source
// (project-home spec Behaviour 7-10) is served in main by LocalTaskFile: it
// never reaches the plugin system or the stored adapter config and secrets.

const CHANNEL = {
  adaptersList: 'kanban:adaptersList',
  getConfig: 'kanban:getConfig',
  setConfig: 'kanban:setConfig',
  test: 'kanban:test',
  listBoard: 'kanban:listBoard',
  createItem: 'kanban:createItem',
  updateItem: 'kanban:updateItem',
  getItem: 'kanban:getItem',
  getComments: 'kanban:getComments',
  bindLocalFile: 'kanban:bindLocalFile',
  skillPreview: 'kanban:skillPreview',
  writeSkill: 'kanban:writeSkill',
} as const

/** Discovery entry of the built-in source; it has no config fields. */
const LOCAL_FILE_ADAPTER_INFO: KanbanAdapterInfo = {
  id: LOCAL_FILE_ADAPTER_ID,
  name: LOCAL_FILE_ADAPTER_NAME,
  configSchema: [],
}

/** Minimal project lookup (the ProjectService surface this service needs). */
export interface KanbanProjectLookup {
  get(projectId: string): { path: string } | null
}

/** Minimal setting read/write/delete (the AppStateService surface). */
export interface KanbanStateStore {
  get(key: string): string | null
  set(key: string, value: string): void
  delete(key: string): void
}

/** Minimal Electron safeStorage interface for encryption at rest. */
export interface SafeStorageLike {
  isEncryptionAvailable(): boolean
  encryptString(plainText: string): Buffer
  decryptString(encrypted: Buffer): string
}

export interface KanbanServiceDeps {
  projects: KanbanProjectLookup
  state: KanbanStateStore
  /** Kanban plugins (KanbanPluginClient in the app). */
  sources: KanbanSources
  safeStorage?: SafeStorageLike
  localFile?: LocalTaskFile
  skillFile?: AgentSkillFile
}

export interface KanbanSetConfigInput {
  adapterId: string | null
  values: Record<string, string>
}

export interface KanbanStoredConfig {
  values: Record<string, string>
}

export const DEFAULT_KANBAN_STORED_CONFIG: KanbanStoredConfig = {
  values: {},
}

export function parseKanbanStoredConfig(raw: string | null): KanbanStoredConfig {
  if (raw === null || raw.trim().length === 0) {
    return { values: {} }
  }
  try {
    const parsed = JSON.parse(raw) as unknown
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return { values: {} }
    }
    const record = parsed as Record<string, unknown>
    const source =
      typeof record.values === 'object' && record.values !== null && !Array.isArray(record.values)
        ? (record.values as Record<string, unknown>)
        : record

    const values: Record<string, string> = {}
    for (const [key, value] of Object.entries(source)) {
      if (typeof value === 'string') {
        values[key] = value
      }
    }
    return { values }
  } catch {
    // A corrupt stored object degrades to unconfigured values; the binding
    // stays intact so the settings tab can surface and fix it.
    return { values: {} }
  }
}

export function serializeKanbanStoredConfig(config: KanbanStoredConfig): string {
  return JSON.stringify(config.values)
}

export class KanbanService {
  readonly #projects: KanbanProjectLookup
  readonly #state: KanbanStateStore
  readonly #sources: KanbanSources
  readonly #safeStorage: SafeStorageLike | undefined
  readonly #localFile: LocalTaskFile
  readonly #skillFile: AgentSkillFile
  /**
   * Secrets entered while safeStorage cannot encrypt (Linux without a
   * keyring). They live only for this app session, keyed by project + field,
   * and are never persisted in plain text.
   */
  readonly #sessionSecrets = new Map<string, string>()
  /**
   * Set when safeStorage reported encryption as available but encryptString
   * threw (e.g. a locked or broken keyring): the session then behaves as if
   * no keyring existed instead of writing plain text.
   */
  #encryptionFailed = false

  constructor(deps: KanbanServiceDeps) {
    this.#projects = deps.projects
    this.#state = deps.state
    this.#sources = deps.sources
    this.#safeStorage = deps.safeStorage
    this.#localFile = deps.localFile ?? new LocalTaskFile({ projects: deps.projects })
    this.#skillFile = deps.skillFile ?? new AgentSkillFile({ projects: deps.projects })
  }

  /** True when the project's stored binding is the built-in `local-file` source. */
  private boundToLocalFile(projectId: string): boolean {
    this.assertProject(projectId)
    return this.#state.get(projectKanbanAdapterKey(projectId)) === LOCAL_FILE_ADAPTER_ID
  }

  /**
   * A provided safeStorage that cannot encrypt means secrets must not reach
   * disk. Without any safeStorage (unit harnesses) the legacy storage applies.
   */
  private sessionOnlySecrets(): boolean {
    return (
      this.#safeStorage !== undefined &&
      (this.#encryptionFailed || !this.#safeStorage.isEncryptionAvailable())
    )
  }

  private sessionSecretsFor(projectId: string): Record<string, string> {
    const prefix = `${projectId}\u0000`
    const values: Record<string, string> = {}
    for (const [key, value] of this.#sessionSecrets) {
      if (key.startsWith(prefix)) values[key.slice(prefix.length)] = value
    }
    return values
  }

  /**
   * Encrypted form of a secret, the value itself when no safeStorage is wired
   * (unit harnesses) or it is unavailable, or null when encryptString threw.
   * Null never falls back to plain text: callers keep the secret in memory.
   */
  private encryptSecret(value: string): string | null {
    if (value.startsWith('enc:v1:')) {
      return value
    }
    if (!this.#safeStorage?.isEncryptionAvailable()) {
      return value
    }
    try {
      const buffer = this.#safeStorage.encryptString(value)
      return `enc:v1:${buffer.toString('base64')}`
    } catch (error) {
      console.warn('[kanban] Failed to encrypt secret; keeping it for this session only:', error)
      this.#encryptionFailed = true
      return null
    }
  }

  private decryptSecret(value: string): string {
    if (!value.startsWith('enc:v1:')) {
      return value
    }
    if (!this.#safeStorage?.isEncryptionAvailable()) {
      console.warn('[kanban] Cannot decrypt secret: safeStorage is unavailable')
      return ''
    }
    try {
      const buffer = Buffer.from(value.slice('enc:v1:'.length), 'base64')
      return this.#safeStorage.decryptString(buffer)
    } catch (error) {
      console.warn('[kanban] Failed to decrypt secret:', error)
      return ''
    }
  }

  private readStoredConfig(projectId: string, adapterId?: string | null): KanbanStoredConfig {
    const raw = this.#state.get(projectKanbanConfigKey(projectId))
    const stored = parseKanbanStoredConfig(raw)
    const resolvedAdapterId =
      adapterId !== undefined ? adapterId : this.#state.get(projectKanbanAdapterKey(projectId))
    const schema = this.schemaFor(resolvedAdapterId)

    if (this.#safeStorage?.isEncryptionAvailable() && schema.length > 0) {
      let migrated = false
      const updatedValues = { ...stored.values }
      for (const field of schema) {
        if (field.type === 'secret') {
          const val = updatedValues[field.key]
          if (typeof val === 'string' && val.length > 0 && !val.startsWith('enc:v1:')) {
            // A failed migration leaves the existing legacy value untouched.
            updatedValues[field.key] = this.encryptSecret(val) ?? val
            migrated = true
          }
        }
      }
      if (migrated) {
        this.#state.set(
          projectKanbanConfigKey(projectId),
          serializeKanbanStoredConfig({ values: updatedValues }),
        )
        stored.values = updatedValues
      }
    }

    return stored
  }

  /**
   * The built-in `local-file` source first, then the current `kanban` plugins
   * (NEKODE-210 Behaviour 2). The client skips a plugin claiming the built-in
   * id and logs its notices in main, never in the UI.
   */
  adaptersList(): KanbanAdapterInfo[] {
    return [LOCAL_FILE_ADAPTER_INFO, ...this.#sources.list().map((source) => source.info)]
  }

  /**
   * `Use a local task list` and the Tasks section's Save with `Local file`
   * (project-home spec Behaviour 7): creates the task file only when it is
   * absent, then binds `local-file`. A failed create leaves the binding
   * unchanged.
   */
  async bindLocalFile(projectId: string): Promise<void> {
    this.assertProject(projectId)
    await this.#localFile.ensure(projectId, CHANNEL.bindLocalFile)
    this.assertProject(projectId)
    this.#state.set(projectKanbanAdapterKey(projectId), LOCAL_FILE_ADAPTER_ID)
  }

  /**
   * `Teach agents` preview (project-home spec Behaviour 11, 13, NEKODE-169):
   * the exact text a write produces for the bound source, the current file,
   * and the token that binds a later write to both. It never runs the
   * adapter, reads its config, or copies task items.
   */
  async skillPreview(projectId: string): Promise<KanbanSkillPreview> {
    const source = await this.skillSource(projectId, CHANNEL.skillPreview)
    const disk = await this.#skillFile.preview(projectId, source.text, CHANNEL.skillPreview)
    return {
      path: AGENT_SKILL_FILE_PATH,
      origin: source.origin,
      sourceName: source.sourceName,
      exists: disk.exists,
      current: disk.current,
      text: source.text,
      token: disk.token,
    }
  }

  /**
   * `Teach agents` confirm (project-home spec Behaviour 11-13): rebuilds the
   * preview from the stored binding and the disk, and writes only when its
   * token still equals the confirmed one; otherwise `conflict`.
   */
  async writeSkill(projectId: string, token: string): Promise<void> {
    const source = await this.skillSource(projectId, CHANNEL.writeSkill)
    await this.#skillFile.write(projectId, source.text, token, CHANNEL.writeSkill)
  }

  /**
   * The skill text chosen by the bound source only: `local-file`, the bound
   * adapter's declared `agentSkill`, or the default text naming the adapter.
   * An unbound project is `validation_error`; a bound adapter that is not
   * installed is `not_found`, so no text is guessed for it.
   */
  private async skillSource(
    projectId: string,
    channel: string,
  ): Promise<{ origin: KanbanSkillOrigin; sourceName: string; text: string }> {
    this.assertProject(projectId)
    const adapterId = this.#state.get(projectKanbanAdapterKey(projectId))
    if (adapterId === null || adapterId.trim().length === 0) {
      throw new AppError(
        'validation_error',
        'Connect a task source before teaching agents.',
        channel,
      )
    }
    if (adapterId === LOCAL_FILE_ADAPTER_ID) {
      return {
        origin: 'local-file',
        sourceName: LOCAL_FILE_ADAPTER_NAME,
        text: buildAgentSkill({ kind: 'local-file' }),
      }
    }
    const adapter = this.#sources.find(adapterId)
    if (adapter === null) throw this.#sources.missingError(adapterId, channel)
    const sourceName = adapter.info.name
    if (adapter.agentSkill === undefined) {
      return {
        origin: 'default',
        sourceName,
        text: buildAgentSkill({ kind: 'default', adapterName: sourceName }),
      }
    }
    const body = await readAdapterSkillBody(
      { id: adapter.info.id, dir: adapter.directory },
      adapter.agentSkill,
      channel,
    )
    return { origin: 'adapter', sourceName, text: buildAgentSkill({ kind: 'adapter', body }) }
  }

  getConfig(projectId: string): KanbanProjectConfig {
    this.assertProject(projectId)
    const adapterId = this.#state.get(projectKanbanAdapterKey(projectId))
    const stored = this.readStoredConfig(projectId, adapterId)
    const schema = this.schemaFor(adapterId)
    const values: Record<string, string | null> = {}
    const secretKeys: string[] = []
    for (const field of schema) {
      const rawValue = stored.values[field.key]
      if (rawValue === undefined) {
        values[field.key] = null
        continue
      }
      if (field.type === 'secret') {
        const decrypted = this.decryptSecret(rawValue)
        if (decrypted.length > 0) {
          secretKeys.push(field.key)
        }
        values[field.key] = null
        continue
      }
      values[field.key] = rawValue
    }
    for (const field of schema) {
      if (field.type === 'secret' && this.#sessionSecrets.has(`${projectId}\u0000${field.key}`)) {
        if (!secretKeys.includes(field.key)) secretKeys.push(field.key)
        values[field.key] = null
      }
    }
    // Keys without a schema entry (adapter replaced/removed) still surface as
    // null values so the renderer form stays exhaustive.
    for (const key of Object.keys(stored.values)) {
      if (!(key in values)) {
        values[key] = null
      }
    }
    return {
      adapterId: adapterId === null || adapterId.trim().length === 0 ? null : adapterId,
      values,
      secretKeys,
      ...(this.sessionOnlySecrets() ? { sessionOnlySecrets: true } : {}),
    }
  }

  setConfig(projectId: string, input: KanbanSetConfigInput): void {
    this.assertProject(projectId)
    if (typeof input !== 'object' || input === null) {
      throw new AppError(
        'validation',
        'kanban:setConfig requires a config object',
        CHANNEL.setConfig,
      )
    }
    const adapterId = input.adapterId
    if (adapterId !== null && typeof adapterId !== 'string') {
      throw new AppError(
        'validation',
        'kanban:setConfig adapterId must be a string or null',
        CHANNEL.setConfig,
      )
    }
    if (typeof input.values !== 'object' || input.values === null || Array.isArray(input.values)) {
      throw new AppError(
        'validation',
        'kanban:setConfig values must be an object',
        CHANNEL.setConfig,
      )
    }
    for (const [key, value] of Object.entries(input.values)) {
      if (typeof value !== 'string') {
        throw new AppError(
          'validation',
          `kanban:setConfig values.${key} must be a string`,
          CHANNEL.setConfig,
        )
      }
    }

    if (adapterId === null) {
      // Deselect keeps stored values (spec Behaviour 7).
      this.#state.set(projectKanbanAdapterKey(projectId), '')
      return
    }

    const schema = this.schemaFor(adapterId)
    const stored = this.readStoredConfig(projectId, adapterId)
    const merged: Record<string, string> = { ...stored.values }
    // Effective view after the apply rules below: required-field validation
    // counts only values that will remain stored (spec Behaviour 7).
    const effective: Record<string, string> = {}
    for (const [key, val] of Object.entries(merged)) {
      effective[key] = this.decryptSecret(val)
    }
    Object.assign(effective, this.sessionSecretsFor(projectId))
    for (const [key, value] of Object.entries(input.values)) {
      const isSecret = schema.find((field) => field.key === key)?.type === 'secret'
      if (value === '' && !isSecret) {
        // Empty non-secret clears; empty secret keeps the stored value
        // (the masked form re-submits nothing) — spec Behaviour 7, AC5.
        delete effective[key]
      } else if (value !== '') {
        effective[key] = value
      }
    }
    for (const field of schema) {
      if (
        field.required &&
        (effective[field.key] === undefined || effective[field.key].trim().length === 0)
      ) {
        throw new AppError('validation', `Field "${field.label}" is required.`, CHANNEL.setConfig)
      }
    }
    // Apply (same rules as the effective view).
    for (const [key, value] of Object.entries(input.values)) {
      const isSecret = schema.find((field) => field.key === key)?.type === 'secret'
      if (value === '' && !isSecret) {
        delete merged[key]
      } else if (value !== '' && !isSecret) {
        merged[key] = value
      } else if (value !== '') {
        const encrypted = this.sessionOnlySecrets() ? null : this.encryptSecret(value)
        if (encrypted === null) {
          // No (working) keyring: keep the secret in memory for this session
          // only and drop any older on-disk copy instead of writing plain text.
          this.#sessionSecrets.set(`${projectId}\u0000${key}`, value)
          delete merged[key]
        } else {
          merged[key] = encrypted
        }
      }
    }
    for (const field of schema) {
      if (
        field.type === 'secret' &&
        merged[field.key] !== undefined &&
        merged[field.key].length > 0
      ) {
        merged[field.key] = this.encryptSecret(merged[field.key]) ?? merged[field.key]
      }
    }
    this.#state.set(projectKanbanAdapterKey(projectId), adapterId)
    const nextConfig = serializeKanbanStoredConfig({ values: merged })
    this.#state.set(projectKanbanConfigKey(projectId), nextConfig)
  }

  async test(projectId: string, values?: Record<string, string>): Promise<void> {
    if (this.boundToLocalFile(projectId)) {
      // Test parses the file (project-home spec Behaviour 10); no config fields.
      await this.#localFile.read(projectId, CHANNEL.test)
      return
    }
    await this.invoke(projectId, 'test', values, {}, () => undefined)
  }

  async listBoard(projectId: string): Promise<KanbanBoard> {
    if (this.boundToLocalFile(projectId)) {
      return await this.#localFile.listBoard(projectId, CHANNEL.listBoard)
    }
    // Both requests go to the plugin at the same time (NEKODE-210 Behaviour 6).
    const [states, items] = await Promise.all([
      this.invoke(projectId, 'listStates', undefined, {}, normalizeStates),
      this.invoke(projectId, 'listItems', undefined, {}, (data, adapter) =>
        normalizeItems(data, adapter.info.subtasks === true),
      ),
    ])
    return { states, items }
  }

  /** `revision` applies to `local-file` only; process adapters never receive it. */
  async createItem(
    projectId: string,
    input: KanbanCreateInput,
    revision?: number,
  ): Promise<KanbanItemWriteResult> {
    if (input.parentId !== undefined) this.assertSubtasks(projectId, CHANNEL.createItem)
    if (this.boundToLocalFile(projectId)) {
      return await this.#localFile.createItem(projectId, input, revision, CHANNEL.createItem)
    }
    return await this.invoke(
      projectId,
      'createItem',
      undefined,
      {
        title: input.title,
        ...(input.description !== undefined ? { description: input.description } : {}),
        ...(input.stateRef !== undefined ? { stateRef: input.stateRef } : {}),
        ...(input.priority !== undefined ? { priority: input.priority } : {}),
        ...(input.parentId !== undefined ? { parentId: input.parentId } : {}),
      },
      (data, adapter) => normalizeItem(data, 'createItem data', adapter.info.subtasks === true),
    )
  }

  async updateItem(
    projectId: string,
    ref: string,
    patch: KanbanUpdatePatch,
    revision?: number,
  ): Promise<KanbanItemWriteResult> {
    if (typeof ref !== 'string' || ref.trim().length === 0) {
      throw new AppError(
        'validation',
        'kanban:updateItem ref must be a non-empty string',
        CHANNEL.updateItem,
      )
    }
    const patchRecord: Record<string, unknown> = {}
    if (patch.title !== undefined) {
      patchRecord.title = patch.title
    }
    if (patch.description !== undefined) {
      patchRecord.description = patch.description
    }
    if (patch.stateRef !== undefined) {
      patchRecord.stateRef = patch.stateRef
    }
    if (patch.priority !== undefined) {
      patchRecord.priority = patch.priority
    }
    if (patch.parentId !== undefined) {
      patchRecord.parentId = patch.parentId
    }
    if (Object.keys(patchRecord).length === 0) {
      throw new AppError(
        'validation',
        'kanban:updateItem patch must change at least one field',
        CHANNEL.updateItem,
      )
    }
    if (patch.parentId !== undefined) this.assertSubtasks(projectId, CHANNEL.updateItem)
    if (this.boundToLocalFile(projectId)) {
      return await this.#localFile.updateItem(projectId, ref, patch, revision, CHANNEL.updateItem)
    }
    if (typeof patch.parentId === 'string') {
      // Main knows the item by ref only; its id comes from the live item. A
      // failed read is this update's failure (rule 7): same code and message
      // on the update channel.
      let target: WorkItem
      try {
        target = await this.getItem(projectId, ref)
      } catch (error) {
        if (!(error instanceof AppError)) throw error
        throw new AppError(
          error.code,
          error.message,
          CHANNEL.updateItem,
          error.kind,
          error.detail,
          error.data,
        )
      }
      if (target.id === patch.parentId) {
        throw new AppError('validation', 'A task cannot be its own parent.', CHANNEL.updateItem)
      }
    }
    return await this.invoke(
      projectId,
      'updateItem',
      undefined,
      { ref, ...patchRecord },
      (data, adapter) => normalizeItem(data, 'updateItem data', adapter.info.subtasks === true),
    )
  }

  /** Live item for task launch. Adapter action `getItem` with `{ ref }`. */
  async getItem(projectId: string, ref: string): Promise<WorkItem> {
    if (typeof ref !== 'string' || ref.trim().length === 0) {
      throw new AppError(
        'validation',
        'kanban:getItem ref must be a non-empty string',
        CHANNEL.getItem,
      )
    }
    if (this.boundToLocalFile(projectId)) {
      // Task launch refetches the live item (Start and Resume stay the
      // adapter spec's); for the local file that is the document on disk.
      return await this.#localFile.getItem(projectId, ref, CHANNEL.getItem)
    }
    return await this.invoke(projectId, 'getItem', undefined, { ref }, (data, adapter) =>
      normalizeItem(data, 'getItem data', adapter.info.subtasks === true),
    )
  }

  async getLaunchItem(projectId: string, ref: string): Promise<LaunchItem> {
    if (this.boundToLocalFile(projectId)) return await this.getItem(projectId, ref)
    return await this.invoke(projectId, 'getLaunchItem', undefined, { ref }, (data, adapter) =>
      adapter.launchItem === true
        ? normalizeLaunchItem(data)
        : normalizeItem(data, 'getItem data', adapter.info.subtasks === true),
    )
  }

  /** Comments for one work item. Adapter action `listComments` with `{ ref }`. */
  async getComments(projectId: string, ref: string): Promise<KanbanComment[]> {
    if (typeof ref !== 'string' || ref.trim().length === 0) {
      throw new AppError(
        'validation',
        'kanban:getComments ref must be a non-empty string',
        CHANNEL.getComments,
      )
    }
    if (this.boundToLocalFile(projectId)) {
      // Local items have no comments; the item itself must still exist.
      await this.#localFile.getItem(projectId, ref, CHANNEL.getComments)
      return []
    }
    return await this.invoke(projectId, 'listComments', undefined, { ref }, (data) =>
      normalizeComments(data, 'listComments data'),
    )
  }

  /**
   * Cascade cleanup on projects:remove (spec Behaviour 11): the binding keys
   * only. A `local-file` task document stays on disk (project-home spec
   * Behaviour 9, AC9).
   */
  cleanupProject(projectId: string): void {
    this.#state.delete(projectKanbanAdapterKey(projectId))
    this.#state.delete(projectKanbanConfigKey(projectId))
  }

  private assertProject(projectId: string): { path: string } {
    const project = this.#projects.get(projectId)
    if (project === null) {
      throw new AppError('not_found', `Project "${projectId}" not found.`, 'kanban')
    }
    return project
  }

  /** Config fields of a source; none for `local-file` or a missing plugin. */
  private schemaFor(adapterId: string | null) {
    if (adapterId === null || adapterId === LOCAL_FILE_ADAPTER_ID) {
      return []
    }
    return this.#sources.find(adapterId)?.info.configSchema ?? []
  }

  /**
   * A `parentId` in a write needs a bound source that declares `subtasks`
   * (NEKODE-212 rule 7). Checked before any adapter request or file write.
   */
  private assertSubtasks(projectId: string, channel: string): void {
    let sourceName = LOCAL_FILE_ADAPTER_NAME
    if (!this.boundToLocalFile(projectId)) {
      const adapter = this.boundAdapter(projectId, channel)
      if (adapter.info.subtasks === true) return
      sourceName = adapter.info.name
    }
    throw new AppError(
      'unsupported',
      `The "${sourceName}" task source does not support subtasks.`,
      channel,
    )
  }

  private boundAdapter(projectId: string, channel: string): KanbanPluginSource {
    const adapterId = this.#state.get(projectKanbanAdapterKey(projectId))
    if (adapterId === null || adapterId.trim().length === 0) {
      throw new AppError(
        'validation',
        `No Kanban adapter is configured for project "${projectId}".`,
        'kanban',
      )
    }
    const found = this.#sources.find(adapterId)
    if (found === null) throw this.#sources.missingError(adapterId, channel)
    return found
  }

  private effectiveConfig(
    projectId: string,
    override?: Record<string, string>,
  ): Record<string, string> {
    const stored = this.readStoredConfig(projectId)
    const decryptedStored: Record<string, string> = {}
    for (const [key, val] of Object.entries(stored.values)) {
      decryptedStored[key] = this.decryptSecret(val)
    }
    Object.assign(decryptedStored, this.sessionSecretsFor(projectId))
    if (override !== undefined) {
      // Test-with-unsaved-edits (spec Behaviour 8): explicit values win,
      // absent keys fall back to stored ones.
      return { ...decryptedStored, ...override }
    }
    return decryptedStored
  }

  /**
   * One `kanban/<action>` request to the bound plugin; `normalize` turns its
   * result into the contract shape, and a result outside it is `protocol`
   * naming the plugin and the action (NEKODE-210 Behaviour 4-10).
   */
  private async invoke<T>(
    projectId: string,
    action: KanbanAction,
    valuesOverride: Record<string, string> | undefined,
    params: Record<string, unknown>,
    normalize: (data: unknown, adapter: KanbanPluginSource) => T,
  ): Promise<T> {
    const project = this.assertProject(projectId)
    const adapter = this.boundAdapter(projectId, `kanban:${action}`)
    const method = action === 'getLaunchItem' && adapter.launchItem !== true ? 'getItem' : action
    const channel = `kanban:${method}`
    if (
      adapter.requiresProjectDirectory === true &&
      projectEnvironment(project.path).kind === 'ssh'
    ) {
      // NEKODE-198, spec ssh-projects Non-goals: the adapter runs locally and
      // needs the project directory, which an SSH project does not have here.
      throw new AppError(
        'unsupported',
        `The "${adapter.info.name}" task source needs the project directory, which is not available for SSH projects. Manage the board through the agent or the Kanban CLI in the SSH terminal.`,
        channel,
      )
    }
    const config = this.effectiveConfig(projectId, valuesOverride)
    const data = await this.#sources.invoke(adapter.info.id, method, {
      config,
      project: { root: project.path },
      params,
    })
    try {
      return normalize(data, adapter)
    } catch (error) {
      throw normalizationError(adapter.info.id, method, error)
    }
  }
}

/** Exported for tests: the priority allowlist check used in normalization. */
export function isKanbanPriority(value: unknown): value is KanbanPriority {
  return typeof value === 'string' && KANBAN_PRIORITIES.includes(value as KanbanPriority)
}
