import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { basename, isAbsolute, join } from 'node:path'
import type { KanbanConfigField } from '@shared/contracts/kanban-contract'
import {
  PLUGIN_API_VERSIONS,
  PLUGIN_CAPABILITIES,
  PLUGIN_CONFIG_KEY_PATTERN,
  PLUGIN_ID_PATTERN,
  PLUGIN_SLOTS,
  type PluginCapability,
  type PluginConfigField,
  type PluginConfigFieldType,
  type PluginKanbanSection,
  type PluginSlot,
  type PluginSource,
  type PluginTaskProgressSection,
} from '@shared/contracts/plugins-contract'
import type {
  TaskProgressConfigField,
  TaskProgressEnvironment,
} from '@shared/contracts/task-progress-contract'
import { detectLegacyAdapterManifest, legacyAdapterMigrationMessage } from './legacy-adapters'

/** Plugins shipped with NeKode (spec rule 1); `plugins/<name>` in the repository. */
export const BUNDLED_PLUGINS = [
  'docker',
  'quick-notes',
  'task-progress-nekode-work-record',
  'task-progress-agent-harness',
  'plane',
]

export const PLUGIN_MANIFEST_FILE = 'plugin.json'
const MAX_MANIFEST_BYTES = 64 * 1024

export interface PluginManifest {
  id: string
  name: string
  version: string
  apiVersion: number
  description?: string
  invocation: { command: string; args: string[] }
  slots: PluginSlot[]
  defaultSlots: PluginSlot[]
  capabilities: PluginCapability[]
  configSchema: PluginConfigField[]
  projectScoped: boolean
  /** API 3 domain section, only with capability `task-progress` (spec rule 7). */
  taskProgress?: PluginTaskProgressSection
  /** API 3 domain section, only with capability `kanban` (spec rule 8). */
  kanban?: PluginKanbanSection
}

/** One discovered plugin directory. `manifest` is null when it cannot start. */
export interface DiscoveredPlugin {
  /**
   * Manifest id of a plugin that can start. A plugin that cannot start gets
   * `<source>:<directory name>` so it never collides with a running plugin's id.
   */
  id: string
  directory: string
  source: PluginSource
  manifest: PluginManifest | null
  /** Display name and version even for a manifest that cannot start. */
  name: string
  version: string
  status: 'ok' | 'invalid' | 'incompatible' | 'duplicate'
  error: string | null
  /**
   * Known capabilities the raw manifest lists when it cannot start (`invalid`
   * or `incompatible`), so a domain service can name it in its notices.
   */
  declaredCapabilities?: PluginCapability[]
  /** Resolved spawn command and args (bundled `node` uses the NeKode executable). */
  command: string
  args: string[]
  bundled: boolean
}

export class ManifestError extends Error {}

/**
 * Shipped plugin directories: `<resources>/plugins/<name>` in a packaged app
 * (electron-builder.yml extraResources), `<appPath>/plugins/<name>` unpackaged.
 */
export function bundledPluginDirectories(
  packaged: boolean,
  appPath: string,
  resourcesPath: string,
): string[] {
  const root = packaged ? join(resourcesPath, 'plugins') : join(appPath, 'plugins')
  return BUNDLED_PLUGINS.map((name) => join(root, name))
}

const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/
const MANIFEST_KEYS = new Set([
  'id',
  'name',
  'version',
  'apiVersion',
  'description',
  'invocation',
  'slots',
  'defaultSlots',
  'configSchema',
  'projectScoped',
])
const MANIFEST_KEYS_V3 = new Set([...MANIFEST_KEYS, 'capabilities', 'taskProgress', 'kanban'])
const TASK_PROGRESS_KEYS = new Set(['environments', 'configSchema'])
const KANBAN_KEYS = new Set(['configSchema', 'agentSkill', 'requiresProjectDirectory'])
const DOMAIN_FIELD_KEYS = new Set(['key', 'label', 'type', 'required', 'options', 'default'])
const TASK_PROGRESS_FIELD_TYPES: readonly TaskProgressConfigField['type'][] = [
  'string',
  'select',
  'boolean',
]
const KANBAN_FIELD_TYPES: readonly KanbanConfigField['type'][] = [
  'string',
  'secret',
  'select',
  'boolean',
]
const TASK_PROGRESS_ENVIRONMENTS: readonly TaskProgressEnvironment[] = ['local', 'wsl']
const FIELD_KEYS = new Set([
  'key',
  'label',
  'type',
  'description',
  'default',
  'required',
  'projectOverridable',
  'maxLength',
  'min',
  'max',
  'step',
  'choices',
])
const FIELD_TYPES: PluginConfigFieldType[] = [
  'text',
  'secret',
  'boolean',
  'number',
  'choice',
  'environment',
]
const FIELD_TYPES_V3: PluginConfigFieldType[] = [...FIELD_TYPES, 'file']
/** Type-specific field properties; any other one is an unknown field for that type. */
const TYPE_KEYS: Record<PluginConfigFieldType, string[]> = {
  text: ['maxLength'],
  secret: [],
  boolean: [],
  number: ['min', 'max', 'step'],
  choice: ['choices'],
  environment: [],
  file: [],
}

function fail(message: string): never {
  throw new ManifestError(message)
}

function object(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    fail(`${label} must be an object`)
  return value as Record<string, unknown>
}

function rejectUnknown(value: Record<string, unknown>, allowed: Set<string>, label: string): void {
  for (const key of Object.keys(value))
    if (!allowed.has(key)) fail(`${label} has unknown field "${key}"`)
}

function text(value: unknown, label: string, max: number, min = 1): string {
  if (typeof value !== 'string' || value.length < min || value.length > max || value.includes('\0'))
    fail(`${label} must be a string of ${min}-${max} characters`)
  return value
}

function finite(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) fail(`${label} must be a number`)
  return value
}

function slotList(value: unknown, label: string, allowEmpty: boolean): PluginSlot[] {
  if (!Array.isArray(value) || (!allowEmpty && value.length === 0))
    fail(`${label} must be a${allowEmpty ? 'n' : ' non-empty'} array of slots`)
  if (value.some((slot) => !(PLUGIN_SLOTS as readonly unknown[]).includes(slot)))
    fail(`${label} contains an unknown slot`)
  if (new Set(value).size !== value.length) fail(`${label} contains a duplicate slot`)
  return value as PluginSlot[]
}

function capabilityList(value: unknown, label: string): PluginCapability[] {
  if (!Array.isArray(value)) fail(`${label} must be an array of capabilities`)
  if (value.some((cap) => !(PLUGIN_CAPABILITIES as readonly unknown[]).includes(cap)))
    fail(`${label} contains an unknown capability`)
  if (new Set(value).size !== value.length) fail(`${label} contains a duplicate capability`)
  return value as PluginCapability[]
}

/**
 * One field of a domain section `configSchema` (`taskProgress`, `kanban`): the
 * rules of the former one-shot adapter manifests.
 */
function parseDomainField<T extends string>(
  raw: unknown,
  at: string,
  types: readonly T[],
): {
  key: string
  label: string
  type: T
  required: boolean
  options?: string[]
  default?: string | boolean
} {
  const f = object(raw, at)
  rejectUnknown(f, DOMAIN_FIELD_KEYS, at)
  if (typeof f.key !== 'string' || !/^[A-Za-z0-9_]+$/.test(f.key))
    fail(`${at}.key must be a non-empty alphanumeric/underscore string`)
  if (typeof f.label !== 'string' || f.label.trim().length === 0)
    fail(`${at}.label must be a non-empty string`)
  const type = f.type as T
  if (!types.includes(type)) fail(`${at}.type must be one of ${types.join('|')}`)
  if (f.required !== undefined && typeof f.required !== 'boolean')
    fail(`${at}.required must be a boolean`)
  if (type === 'select') {
    if (
      !Array.isArray(f.options) ||
      f.options.length === 0 ||
      f.options.some((option) => typeof option !== 'string')
    )
      fail(`${at}.options must be a non-empty array of strings`)
  } else if (f.options !== undefined) {
    fail(`${at}.options is only valid for select fields`)
  }
  if (f.default !== undefined) {
    if (type === 'boolean') {
      if (typeof f.default !== 'boolean') fail(`${at}.default must be a boolean`)
    } else if (typeof f.default !== 'string') {
      fail(`${at}.default must be a string`)
    } else if (type === 'select' && !(f.options as string[]).includes(f.default)) {
      fail(`${at}.default must be one of the options`)
    }
  }
  const field: {
    key: string
    label: string
    type: T
    required: boolean
    options?: string[]
    default?: string | boolean
  } = { key: f.key, label: f.label, type, required: f.required === true }
  if (type === 'select') field.options = f.options as string[]
  if (f.default !== undefined) field.default = f.default as string | boolean
  return field
}

/** A domain section `configSchema`: at most 50 fields with unique keys. */
function parseDomainSchema<T extends string>(
  raw: unknown,
  section: string,
  types: readonly T[],
): ReturnType<typeof parseDomainField<T>>[] {
  if (raw === undefined) return []
  if (!Array.isArray(raw) || raw.length > 50)
    fail(`${section}.configSchema must be an array of at most 50 fields`)
  const keys = new Set<string>()
  return raw.map((entry, index) => {
    const at = `${section}.configSchema[${index}]`
    const field = parseDomainField(entry, at, types)
    if (keys.has(field.key)) fail(`${at}.key duplicates "${field.key}"`)
    keys.add(field.key)
    return field
  })
}

/** The API 3 `taskProgress` section (task-progress-adapters spec Behaviour 2). */
function parseTaskProgressSection(raw: unknown): PluginTaskProgressSection {
  const section = object(raw, 'taskProgress')
  rejectUnknown(section, TASK_PROGRESS_KEYS, 'taskProgress')
  let environments: TaskProgressEnvironment[] = ['local']
  if (section.environments !== undefined) {
    const value = section.environments
    if (
      !Array.isArray(value) ||
      value.length === 0 ||
      value.some((entry) => !TASK_PROGRESS_ENVIRONMENTS.includes(entry)) ||
      new Set(value).size !== value.length
    )
      fail('taskProgress.environments must be a non-empty list of unique "local" | "wsl"')
    environments = value as TaskProgressEnvironment[]
  }
  const configSchema: TaskProgressConfigField[] = parseDomainSchema(
    section.configSchema,
    'taskProgress',
    TASK_PROGRESS_FIELD_TYPES,
  )
  return { environments, configSchema }
}

/**
 * Optional `kanban.agentSkill` (NEKODE-169): a relative POSIX path inside the
 * plugin directory, without a leading `/`, a drive letter, a backslash, or an
 * empty, `.` or `..` segment.
 */
function parseAgentSkillPath(value: unknown): string {
  const rule = 'kanban.agentSkill must be a relative path inside the plugin folder'
  if (typeof value !== 'string' || value.length === 0) fail(rule)
  if (value.startsWith('/') || value.includes('\\') || /^[A-Za-z]:/.test(value)) fail(rule)
  for (const segment of value.split('/'))
    if (segment === '' || segment === '.' || segment === '..') fail(rule)
  return value
}

/** The API 3 `kanban` section (kanban-adapter-interface spec, NEKODE-210 Behaviour 1). */
function parseKanbanSection(raw: unknown): PluginKanbanSection {
  const section = object(raw, 'kanban')
  rejectUnknown(section, KANBAN_KEYS, 'kanban')
  const configSchema: KanbanConfigField[] = parseDomainSchema(
    section.configSchema,
    'kanban',
    KANBAN_FIELD_TYPES,
  )
  if (
    section.requiresProjectDirectory !== undefined &&
    typeof section.requiresProjectDirectory !== 'boolean'
  )
    fail('kanban.requiresProjectDirectory must be a boolean')
  return {
    configSchema,
    ...(section.agentSkill === undefined
      ? {}
      : { agentSkill: parseAgentSkillPath(section.agentSkill) }),
    ...(section.requiresProjectDirectory === true
      ? { requiresProjectDirectory: true as const }
      : {}),
  }
}

function parseField(
  raw: unknown,
  index: number,
  projectScoped: boolean,
  allowFileField: boolean,
): PluginConfigField {
  const label = `configSchema[${index}]`
  const f = object(raw, label)
  rejectUnknown(f, FIELD_KEYS, label)
  if (typeof f.key !== 'string' || !PLUGIN_CONFIG_KEY_PATTERN.test(f.key))
    fail(`${label}.key must match [a-zA-Z][a-zA-Z0-9_]{0,63}`)
  const at = `configSchema.${f.key}`
  const allowedTypes = allowFileField ? FIELD_TYPES_V3 : FIELD_TYPES
  if (!allowedTypes.includes(f.type as PluginConfigFieldType))
    fail(`${at}.type must be one of ${allowedTypes.join(', ')}`)
  const type = f.type as PluginConfigFieldType
  for (const key of ['maxLength', 'min', 'max', 'step', 'choices'])
    if (key in f && !TYPE_KEYS[type].includes(key)) fail(`${at} has unknown field "${key}"`)
  const field: PluginConfigField = { key: f.key, label: text(f.label, `${at}.label`, 80), type }
  if (f.description !== undefined) field.description = text(f.description, `${at}.description`, 500)
  for (const key of ['required', 'projectOverridable'] as const) {
    if (f[key] === undefined) continue
    if (typeof f[key] !== 'boolean') fail(`${at}.${key} must be a boolean`)
    field[key] = f[key] as boolean
  }
  if (field.projectOverridable && !projectScoped)
    fail(`${at}.projectOverridable requires a projectScoped manifest`)
  if (type === 'text' && f.maxLength !== undefined) {
    const max = finite(f.maxLength, `${at}.maxLength`)
    if (!Number.isInteger(max) || max < 1 || max > 10_000)
      fail(`${at}.maxLength must be an integer from 1 to 10000`)
    field.maxLength = max
  }
  if (type === 'number') {
    field.min = finite(f.min, `${at}.min`)
    field.max = finite(f.max, `${at}.max`)
    if (field.min > field.max) fail(`${at}.min must not exceed max`)
    if (f.step !== undefined) {
      field.step = finite(f.step, `${at}.step`)
      if (field.step <= 0) fail(`${at}.step must be positive`)
    }
  }
  if (type === 'choice') {
    if (
      !Array.isArray(f.choices) ||
      f.choices.length === 0 ||
      f.choices.length > 100 ||
      f.choices.some((c) => typeof c !== 'string' || c.length === 0 || c.length > 200) ||
      new Set(f.choices).size !== f.choices.length
    )
      fail(`${at}.choices must be 1-100 unique non-empty strings`)
    field.choices = f.choices as string[]
  }
  if (f.default !== undefined) {
    if (type === 'secret') fail(`${at}.default is not allowed for secret fields`)
    const problem = configValueProblem(field, f.default)
    if (problem) fail(`${at}.default ${problem}`)
    field.default = f.default as string | number | boolean
  }
  return field
}

/**
 * Problem with one value for a field, or null when it is valid. Shared by the
 * manifest default check and by settings validation (spec rule 24).
 */
export function configValueProblem(field: PluginConfigField, value: unknown): string | null {
  switch (field.type) {
    case 'boolean':
      return typeof value === 'boolean' ? null : 'must be true or false'
    case 'number': {
      if (typeof value !== 'number' || !Number.isFinite(value)) return 'must be a number'
      if (value < (field.min as number) || value > (field.max as number))
        return `must be from ${field.min} to ${field.max}`
      if (field.step !== undefined) {
        const steps = (value - (field.min as number)) / field.step
        if (Math.abs(steps - Math.round(steps)) > 1e-9) return `must be a multiple of ${field.step}`
      }
      return null
    }
    case 'choice':
      return typeof value === 'string' && (field.choices ?? []).includes(value)
        ? null
        : 'must be one of the listed choices'
    case 'environment':
      return typeof value === 'string' && isEnvironmentValue(value)
        ? null
        : 'must be "local" or "wsl:<distribution>"'
    case 'file':
      if (typeof value !== 'string' || value.includes('\0')) return 'must be a file path'
      return value.length > 4096 ? 'must be at most 4096 characters' : null
    default: {
      if (typeof value !== 'string' || value.includes('\0')) return 'must be text'
      const max = field.type === 'text' ? (field.maxLength ?? 10_000) : 10_000
      return value.length > max ? `must be at most ${max} characters` : null
    }
  }
}

/** `local` or `wsl:<distribution>` (spec rule 27); distribution names have no path characters. */
export function isEnvironmentValue(value: string): boolean {
  return value === 'local' || /^wsl:[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(value)
}

/** Parses manifest JSON text. Throws ManifestError naming the field. */
export function parsePluginManifest(source: string): PluginManifest {
  let parsed: unknown
  try {
    parsed = JSON.parse(source)
  } catch {
    fail('plugin.json is not valid JSON')
  }
  const m = object(parsed, 'plugin.json')
  if (typeof m.apiVersion !== 'number' || !Number.isInteger(m.apiVersion))
    fail('apiVersion must be an integer')
  const isApi3 = m.apiVersion >= 3
  rejectUnknown(m, isApi3 ? MANIFEST_KEYS_V3 : MANIFEST_KEYS, 'plugin.json')
  if (typeof m.id !== 'string' || !PLUGIN_ID_PATTERN.test(m.id))
    fail('id must match [a-z][a-z0-9-]{0,63}')
  const name = text(m.name, 'name', 80)
  if (typeof m.version !== 'string' || !SEMVER.test(m.version))
    fail('version must be a semantic version')
  const description =
    m.description === undefined ? undefined : text(m.description, 'description', 500)
  const inv = object(m.invocation, 'invocation')
  rejectUnknown(inv, new Set(['command', 'args']), 'invocation')
  const command = text(inv.command, 'invocation.command', 4096)
  if (
    !Array.isArray(inv.args) ||
    inv.args.length > 50 ||
    inv.args.some((a) => typeof a !== 'string' || a.length > 4096 || a.includes('\0'))
  )
    fail('invocation.args must be an array of at most 50 strings')
  const capabilities =
    isApi3 && m.capabilities !== undefined ? capabilityList(m.capabilities, 'capabilities') : []
  const hasCapabilities = capabilities.length > 0
  const slots =
    hasCapabilities && m.slots === undefined ? [] : slotList(m.slots, 'slots', hasCapabilities)
  const defaultSlots =
    hasCapabilities && m.defaultSlots === undefined
      ? []
      : slotList(m.defaultSlots, 'defaultSlots', true)
  if (defaultSlots.some((slot) => !slots.includes(slot)))
    fail('defaultSlots must be a subset of slots')
  if (m.projectScoped !== undefined && typeof m.projectScoped !== 'boolean')
    fail('projectScoped must be a boolean')
  const projectScoped = m.projectScoped === true
  if (!Array.isArray(m.configSchema) || m.configSchema.length > 50)
    fail('configSchema must be an array of at most 50 fields')
  const configSchema = m.configSchema.map((raw, index) =>
    parseField(raw, index, projectScoped, isApi3),
  )
  const keys = new Set<string>()
  for (const field of configSchema) {
    if (keys.has(field.key)) fail(`configSchema has a duplicate key "${field.key}"`)
    keys.add(field.key)
  }
  let taskProgress: PluginTaskProgressSection | undefined
  if (m.taskProgress !== undefined) {
    if (!capabilities.includes('task-progress'))
      fail('taskProgress requires the "task-progress" capability')
    taskProgress = parseTaskProgressSection(m.taskProgress)
  }
  let kanban: PluginKanbanSection | undefined
  if (m.kanban !== undefined) {
    if (!capabilities.includes('kanban')) fail('kanban requires the "kanban" capability')
    kanban = parseKanbanSection(m.kanban)
  }
  return {
    id: m.id,
    name,
    version: m.version,
    apiVersion: m.apiVersion,
    ...(description === undefined ? {} : { description }),
    invocation: { command, args: inv.args as string[] },
    slots,
    defaultSlots,
    capabilities,
    configSchema,
    projectScoped,
    ...(taskProgress === undefined ? {} : { taskProgress }),
    ...(kanban === undefined ? {} : { kanban }),
  }
}

/** Known capability names in a raw manifest that cannot start (for domain notices). */
function rawCapabilities(raw: Record<string, unknown>): PluginCapability[] {
  if (!Array.isArray(raw.capabilities)) return []
  return [
    ...new Set(
      raw.capabilities.filter((value): value is PluginCapability =>
        (PLUGIN_CAPABILITIES as readonly unknown[]).includes(value),
      ),
    ),
  ]
}

/** A relative path argument (`./x`, `dist/x.cjs`) resolves against the plugin directory. */
function resolveArg(directory: string, arg: string): string {
  if (isAbsolute(arg) || arg.startsWith('-')) return arg
  const candidate = join(directory, arg)
  return existsSync(candidate) ? candidate : arg
}

/** Reads and validates one plugin directory; never throws (status and error say why). */
export function readPluginDirectory(
  directory: string,
  source: PluginSource,
  bundled: boolean,
): DiscoveredPlugin {
  const fallbackName = basename(directory)
  const base = {
    directory,
    source,
    bundled,
    command: '',
    args: [] as string[],
    manifest: null,
  }
  let raw: Record<string, unknown> = {}
  try {
    const file = readFileSync(join(directory, PLUGIN_MANIFEST_FILE))
    if (file.length > MAX_MANIFEST_BYTES) fail('plugin.json exceeds 64 KiB')
    const textSource = file.toString('utf8')
    try {
      const value = JSON.parse(textSource)
      if (typeof value === 'object' && value !== null) raw = value as Record<string, unknown>
    } catch {
      // parsePluginManifest reports the JSON error below.
    }
    // Spec rule 4: an unsupported apiVersion is `Incompatible` before any other check.
    if (
      typeof raw.apiVersion === 'number' &&
      Number.isInteger(raw.apiVersion) &&
      !PLUGIN_API_VERSIONS.includes(raw.apiVersion)
    ) {
      return {
        ...base,
        id: `${source}:${fallbackName}`,
        name: displayName(raw.name, fallbackName),
        version: typeof raw.version === 'string' ? raw.version.slice(0, 64) : '',
        status: 'incompatible',
        error: `Requires plugin API ${raw.apiVersion}; NeKode supports ${PLUGIN_API_VERSIONS.join(', ')}`,
        declaredCapabilities: rawCapabilities(raw),
      }
    }
    const manifest = parsePluginManifest(textSource)
    const command =
      bundled && manifest.invocation.command === 'node'
        ? // Bundled plugins run on NeKode's own Node runtime (ELECTRON_RUN_AS_NODE, set by
          // the host); this needs the RunAsNode Electron fuse, kept enabled in packaging.
          process.execPath
        : manifest.invocation.command
    return {
      ...base,
      id: manifest.id,
      name: manifest.name,
      version: manifest.version,
      manifest,
      status: 'ok',
      error: null,
      command,
      args: manifest.invocation.args.map((arg) => resolveArg(directory, arg)),
    }
  } catch (error) {
    const message =
      error instanceof ManifestError
        ? error.message
        : `Cannot read ${PLUGIN_MANIFEST_FILE}: ${(error as NodeJS.ErrnoException).code ?? 'read failed'}`
    return {
      ...base,
      id: `${source}:${fallbackName}`,
      name: displayName(raw.name, fallbackName),
      version: typeof raw.version === 'string' ? raw.version.slice(0, 64) : '',
      status: 'invalid',
      error: `Invalid plugin.json: ${message}`,
      declaredCapabilities: rawCapabilities(raw),
    }
  }
}

function displayName(value: unknown, fallback: string): string {
  return typeof value === 'string' && value.length > 0 ? value.slice(0, 80) : fallback
}

/**
 * Bundled plugins, then user plugins one level under `userDirectory` (spec
 * rules 1-2), skipping dot directories. A valid user plugin replaces the bundled one with its id; an
 * invalid user manifest never hides a bundled plugin; user plugins sharing an
 * id are all marked duplicates.
 */
export function discoverPlugins(
  userDirectory: string,
  bundledDirectories: readonly string[],
): DiscoveredPlugin[] {
  const bundled = bundledDirectories
    .filter((dir) => existsSync(join(dir, PLUGIN_MANIFEST_FILE)))
    .map((dir) => readPluginDirectory(dir, 'bundled', true))
  const user = existsSync(userDirectory)
    ? readdirSync(userDirectory, { withFileTypes: true })
        // A dot directory is an install in progress (PluginService.confirmInstall).
        .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
        .sort((a, b) => a.name.localeCompare(b.name))
        .slice(0, 100)
        .flatMap((entry): DiscoveredPlugin[] => {
          const dir = join(userDirectory, entry.name)
          if (existsSync(join(dir, PLUGIN_MANIFEST_FILE)))
            return [readPluginDirectory(dir, 'user', false)]
          const legacy = detectLegacyAdapterManifest(dir)
          if (legacy) {
            return [
              {
                id: `user:${entry.name}`,
                directory: dir,
                source: 'user',
                manifest: null,
                name: entry.name,
                version: '',
                status: 'incompatible',
                error: legacyAdapterMigrationMessage(legacy),
                command: '',
                args: [],
                bundled: false,
              },
            ]
          }
          return []
        })
    : []
  const userCounts = new Map<string, number>()
  for (const plugin of user)
    if (plugin.status === 'ok') userCounts.set(plugin.id, (userCounts.get(plugin.id) ?? 0) + 1)
  const marked = user.map((plugin): DiscoveredPlugin => {
    if (plugin.status === 'ok' && (userCounts.get(plugin.id) ?? 0) > 1)
      return {
        ...plugin,
        id: `user:${basename(plugin.directory)}`,
        status: 'duplicate',
        manifest: null,
        error: `Duplicate plugin id "${plugin.id}". Give each user plugin a unique id.`,
      }
    if (plugin.status === 'ok' && bundled.some((b) => b.id === plugin.id))
      return { ...plugin, source: 'overridesBundled' }
    return plugin
  })
  // Only a single valid user plugin replaces the bundled one; duplicates do not.
  const overriding = new Set(
    marked.filter((plugin) => plugin.source === 'overridesBundled').map((plugin) => plugin.id),
  )
  return [...bundled.filter((plugin) => !overriding.has(plugin.id)), ...marked]
}
