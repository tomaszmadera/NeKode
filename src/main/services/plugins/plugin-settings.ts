import { PROJECT_PLUGINS_KEY_PREFIX } from '@shared/contracts/app-state-contract'
import {
  PLUGIN_PROJECT_ENABLEMENTS,
  PLUGIN_SLOTS,
  type PluginConfigField,
  type PluginConfigInput,
  type PluginConfigValue,
  type PluginProjectEnablement,
  type PluginSlot,
} from '@shared/contracts/plugins-contract'
import { AppError } from '@shared/ipc-error'
import type { SafeStorageLike } from '../kanban/kanban-service'
import { configValueProblem, type DiscoveredPlugin } from './manifest'

export { PLUGINS_STATE_KEY, PROJECT_PLUGINS_KEY_PREFIX } from '@shared/contracts/app-state-contract'

export interface StoredPluginSettings {
  enabled?: boolean
  slots?: PluginSlot[]
  /** Saved values; secrets as `encrypted:<base64>`. */
  config?: Record<string, PluginConfigValue>
  /** Canonical local folder recorded by install or update for the version check (rules 26a-26d). */
  sourceDir?: string
}

export type StoredPluginsState = Record<string, StoredPluginSettings>

/** One plugin's overrides for one project (spec rule 23). */
export interface StoredProjectOverride {
  enabled?: PluginProjectEnablement
  /** Override values of `projectOverridable` fields; secrets as `encrypted:<base64>`. */
  config?: Record<string, PluginConfigValue>
}

/** `project.plugins:<projectId>`, keyed like `plugins.state` (`settingsKey`). */
export type StoredProjectOverrides = Record<string, StoredProjectOverride>

export function projectPluginsKey(projectId: string): string {
  return `${PROJECT_PLUGINS_KEY_PREFIX}${projectId}`
}

const ENCRYPTED = 'encrypted:'

/**
 * Storage key of one plugin's settings. A user plugin is stored apart from a
 * bundled plugin with its id, so removing a user override brings the bundled
 * plugin back with its own settings (spec rule 26).
 */
export function settingsKey(plugin: Pick<DiscoveredPlugin, 'id' | 'source'>): string {
  return plugin.source === 'bundled' ? plugin.id : `user:${plugin.id}`
}

/** Parses the stored JSON; a corrupt value is reported, never silently replaced. */
export function parseStoredState(raw: string | null): StoredPluginsState {
  return parseStoredObject(raw, 'plugins.state') as StoredPluginsState
}

/** Parses `project.plugins:<projectId>`; a corrupt value is reported like `plugins.state`. */
export function parseProjectOverrides(raw: string | null): StoredProjectOverrides {
  return parseStoredObject(raw, 'project.plugins') as StoredProjectOverrides
}

function parseStoredObject(raw: string | null, label: string): Record<string, unknown> {
  if (raw === null || raw === '') return {}
  const parsed: unknown = JSON.parse(raw)
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed))
    throw new Error(`${label} is not a JSON object`)
  return parsed as Record<string, unknown>
}

/** Stored per-project enablement; anything unknown inherits. */
export function overrideEnablement(
  stored: StoredProjectOverride | undefined,
): PluginProjectEnablement {
  return (PLUGIN_PROJECT_ENABLEMENTS as readonly unknown[]).includes(stored?.enabled)
    ? (stored?.enabled as PluginProjectEnablement)
    : 'inherit'
}

/** Fields a project may override; a cleared override inherits, so none is required. */
export function overridableSchema(schema: PluginConfigField[]): PluginConfigField[] {
  return schema
    .filter((field) => field.projectOverridable === true)
    .map(({ required: _required, ...field }) => field)
}

/**
 * Stored config of one project merged over the global stored config: an
 * override replaces the global value of a `projectOverridable` field only.
 */
export function mergeProjectConfig(
  schema: PluginConfigField[],
  global: Record<string, PluginConfigValue>,
  override: Record<string, PluginConfigValue> | undefined,
): Record<string, PluginConfigValue> {
  const merged = { ...global }
  if (!override) return merged
  for (const field of overridableSchema(schema))
    if (override[field.key] !== undefined) merged[field.key] = override[field.key]
  return merged
}

export function storedSlots(
  stored: StoredPluginSettings | undefined,
  plugin: DiscoveredPlugin,
): PluginSlot[] {
  const offered = plugin.manifest?.slots ?? []
  const slots = Array.isArray(stored?.slots)
    ? stored.slots.filter(
        (slot) => (PLUGIN_SLOTS as readonly unknown[]).includes(slot) && offered.includes(slot),
      )
    : (plugin.manifest?.defaultSlots ?? [])
  return [...new Set(slots)]
}

/** Global enablement is opt-in for every plugin (spec rule 22). */
export function storedEnabled(stored: StoredPluginSettings | undefined): boolean {
  return stored?.enabled === true
}

/**
 * Validates `input` against the schema and returns the new stored config
 * (spec rule 24). Fields the manifest no longer declares are dropped. Throws
 * an AppError whose `detail` is the first failing field key and whose `data`
 * maps every failing field key to its validation message.
 */
export function buildStoredConfig(
  schema: PluginConfigField[],
  input: PluginConfigInput,
  previous: Record<string, PluginConfigValue>,
  safeStorage: SafeStorageLike | undefined,
  channel: string,
): Record<string, PluginConfigValue> {
  const known = new Set(schema.map((field) => field.key))
  for (const key of Object.keys(input))
    if (!known.has(key))
      throw new AppError('validation', `Unknown plugin setting "${key}".`, channel, undefined, key)
  const next: Record<string, PluginConfigValue> = {}
  const errors: Record<string, string> = {}
  const encryptionFailed = new Set<string>()
  let configError: AppError | null = null
  for (const field of schema) {
    const recordError = (message: string) => {
      if (!(field.key in errors)) errors[field.key] = `${field.label} ${message}.`
    }
    const value = input[field.key]
    if (field.type === 'secret') {
      if (value === undefined) {
        if (typeof previous[field.key] === 'string') next[field.key] = previous[field.key]
      } else if (value !== null && value !== '') {
        const problem = configValueProblem(field, value)
        if (problem) {
          recordError(problem)
        } else if (!safeStorage?.isEncryptionAvailable()) {
          encryptionFailed.add(field.key)
          configError ??= new AppError(
            'config',
            'Secret encryption is unavailable. The setting was not saved.',
            channel,
            undefined,
            field.key,
          )
        } else {
          next[field.key] =
            `${ENCRYPTED}${safeStorage.encryptString(value as string).toString('base64')}`
        }
      }
    } else if (value !== undefined && value !== null) {
      const problem = configValueProblem(field, value)
      if (problem) recordError(problem)
      else next[field.key] = value
    }
    const effective = next[field.key] ?? field.default
    if (
      field.required &&
      !(field.key in errors) &&
      !encryptionFailed.has(field.key) &&
      (effective === undefined || effective === '')
    )
      recordError('is required')
  }
  const firstEntry = Object.entries(errors)[0]
  if (firstEntry) {
    const [firstKey, firstMessage] = firstEntry
    throw new AppError('validation', firstMessage, channel, undefined, firstKey, errors)
  }
  if (configError) throw configError
  return next
}

/**
 * Effective configuration sent to the plugin: saved values over manifest
 * defaults, secrets decrypted (spec rules 11, 24).
 */
export function effectiveConfig(
  schema: PluginConfigField[],
  stored: Record<string, PluginConfigValue>,
  safeStorage: SafeStorageLike | undefined,
): Record<string, PluginConfigValue> {
  const config: Record<string, PluginConfigValue> = {}
  for (const field of schema) {
    const value = stored[field.key]
    if (field.type === 'secret') {
      if (typeof value !== 'string' || !value.startsWith(ENCRYPTED)) continue
      if (!safeStorage?.isEncryptionAvailable())
        throw new Error(`Cannot decrypt the stored secret "${field.label}". Save it again.`)
      config[field.key] = safeStorage.decryptString(
        Buffer.from(value.slice(ENCRYPTED.length), 'base64'),
      )
      continue
    }
    if (value !== undefined && configValueProblem(field, value) === null) config[field.key] = value
    else if (field.default !== undefined) config[field.key] = field.default
  }
  return config
}

/** Renderer view of saved values: non-secret values plus the keys of stored secrets. */
export function rendererConfig(
  schema: PluginConfigField[],
  stored: Record<string, PluginConfigValue>,
): { config: Record<string, PluginConfigValue>; secretsSet: string[] } {
  const config: Record<string, PluginConfigValue> = {}
  const secretsSet: string[] = []
  for (const field of schema) {
    const value = stored[field.key]
    if (value === undefined) continue
    if (field.type === 'secret') secretsSet.push(field.key)
    else config[field.key] = value
  }
  return { config, secretsSet }
}
