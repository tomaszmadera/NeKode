// ---------------------------------------------------------------------------
// Plugin system (docs/features/plugin-system/spec.md). Plugins are long-lived
// child processes speaking JSON-RPC 2.0 with main. Main validates manifests,
// views and configuration; the renderer receives only validated data.
// ---------------------------------------------------------------------------

import type { Unsubscribe } from '../ipc-contract'
import type { KanbanConfigField } from './kanban-contract'
import type { QuickNotesAction, QuickNotesResult } from './quick-notes-contract'
import type { TaskProgressConfigField, TaskProgressEnvironment } from './task-progress-contract'
import type { UsageAdapter } from './usage-contract'

/** Host API versions this NeKode supports (spec rule 4). */
export const PLUGIN_API_VERSIONS: readonly number[] = [1, 2, 3, 4, 5]

/** Domain capabilities available in host API 3 (NEKODE-208). */
export const PLUGIN_CAPABILITIES = ['usage', 'kanban', 'task-progress'] as const
export type PluginCapability = (typeof PLUGIN_CAPABILITIES)[number]

export const PLUGIN_CAPABILITY_LABEL: Record<PluginCapability, string> = {
  usage: 'Usage',
  kanban: 'Kanban',
  'task-progress': 'Task progress',
}

export const PLUGIN_EDITOR_MAX_BYTES = 16 * 1024
export const QUICK_NOTES_PLUGIN_ID = 'quick-notes'
export const QUICK_NOTES_DIRECTORY_ENV = 'NEKODE_QUICK_NOTES_DIRECTORY'

export function isPluginEditorText(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= PLUGIN_EDITOR_MAX_BYTES &&
    new TextEncoder().encode(value).length <= PLUGIN_EDITOR_MAX_BYTES
  )
}

export function isPluginEditorRevision(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

export interface PluginEditorValue {
  text: string
  revision: number
}

export interface PluginEditor extends PluginEditorValue {
  id: string
  label: string
  saveActionId: string
}

export type PluginEditorAction =
  | ({ kind: 'save'; instanceId: string } & PluginEditorValue)
  | { kind: 'read'; instanceId: string }

export const PLUGIN_SLOTS = ['titleBar', 'rightPanel', 'leftNavigation', 'tab'] as const
export type PluginSlot = (typeof PLUGIN_SLOTS)[number]

/** `Display in` labels (spec rule 21). */
export const PLUGIN_SLOT_LABEL: Record<PluginSlot, string> = {
  titleBar: 'Title bar',
  rightPanel: 'Right panel',
  leftNavigation: 'Left navigation',
  tab: 'Tab',
}

export const PLUGIN_ID_PATTERN = /^[a-z][a-z0-9-]{0,63}$/
export const PLUGIN_CONFIG_KEY_PATTERN = /^[a-zA-Z][a-zA-Z0-9_]{0,63}$/
/** View item, section and action ids (spec rule 17). */
export const PLUGIN_VIEW_ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/

export const PLUGIN_TONES = ['neutral', 'ok', 'warning', 'error'] as const
export type PluginTone = (typeof PLUGIN_TONES)[number]

export const PLUGIN_ACTION_ICONS = ['play', 'stop', 'restart', 'open'] as const
export type PluginActionIcon = (typeof PLUGIN_ACTION_ICONS)[number]

export type PluginConfigFieldType =
  | 'text'
  | 'secret'
  | 'boolean'
  | 'number'
  | 'choice'
  | 'environment'
  | 'file'
  | 'aiProfile'

/**
 * Host API 5 plugin-to-host request `ai/run` (ai-profiles spec rules 19-21).
 * A failed run answers this JSON-RPC error code; `data.code` names the typed
 * error (an `AI_*` code of `AI_HEADLESS_ERROR`, or the AppError code of an
 * SSH or WSL failure).
 */
export const PLUGIN_AI_RUN_METHOD = 'ai/run'
export const PLUGIN_AI_RUN_ERROR_CODE = -32002

/**
 * API 3 `taskProgress` manifest section (task-progress-adapters spec Behaviour
 * 2): per-project configuration owned by the task-progress domain service. It
 * is not part of the App settings > Plugins form.
 */
export interface PluginTaskProgressSection {
  /** Defaults to `["local"]`. */
  environments: TaskProgressEnvironment[]
  /** Defaults to `[]`. */
  configSchema: TaskProgressConfigField[]
}

/**
 * API 3 `kanban` manifest section (kanban-adapter-interface spec, NEKODE-210
 * Behaviour 1): per-project configuration owned by the Kanban service. It is
 * not part of the App settings > Plugins form.
 */
export interface PluginKanbanSection {
  /** Defaults to `[]`. */
  configSchema: KanbanConfigField[]
  /** Relative POSIX path inside the plugin directory (NEKODE-169). */
  agentSkill?: string
  /** Present only when the manifest declares `true` (NEKODE-198). */
  requiresProjectDirectory?: true
  /** Present only when the manifest declares `true` (NEKODE-212). */
  subtasks?: true
  /** Supports the smaller `kanban/getLaunchItem` response for Start. */
  launchItem?: true
}

/**
 * API 3 `usage` manifest section (usage-quota spec, NEKODE-211 P1): per-account
 * configuration owned by the usage service. It is not part of the App settings >
 * Plugins form. Every key keeps the rules of the former usage adapter manifest.
 */
export type PluginUsageSection = Pick<
  UsageAdapter,
  | 'sourceKind'
  | 'capabilities'
  | 'minimumRefreshSeconds'
  | 'configSchema'
  | 'serviceId'
  | 'summary'
  | 'experimental'
  | 'refreshOptions'
  | 'errorActions'
  | 'errorReasons'
>

export interface PluginConfigField {
  key: string
  label: string
  type: PluginConfigFieldType
  description?: string
  default?: string | number | boolean
  required?: boolean
  projectOverridable?: boolean
  /** `text` only. */
  maxLength?: number
  /** `number` only. */
  min?: number
  max?: number
  step?: number
  /** `choice` only. */
  choices?: string[]
}

/** Stored and effective config value. Secrets never reach the renderer. */
export type PluginConfigValue = string | number | boolean

export interface PluginBadge {
  label: string
  href?: string
}

export interface PluginAction {
  id: string
  label: string
  icon?: PluginActionIcon
}

export interface PluginItem {
  id: string
  title: string
  subtitle?: string
  status?: { label: string; tone: PluginTone }
  badges?: PluginBadge[]
  actions?: PluginAction[]
  busy?: boolean
}

export interface PluginSection {
  id: string
  title: string
  actions?: PluginAction[]
  items: PluginItem[]
}

export interface PluginView {
  summary?: { text: string; tone: PluginTone; tooltip?: string; short?: string }
  notice?: { text: string; tone: PluginTone }
  sections: PluginSection[]
  emptyText?: string
  editor?: PluginEditor
}

export type PluginSource = 'bundled' | 'user' | 'overridesBundled'

export type PluginStatus =
  | 'disabled'
  | 'starting'
  | 'running'
  | 'error'
  | 'crashed'
  | 'invalid'
  | 'incompatible'
  | 'duplicate'

/** Display labels for statuses and sources (spec rule 22). */
export const PLUGIN_STATUS_LABEL: Record<PluginStatus, string> = {
  disabled: 'Disabled',
  starting: 'Starting',
  running: 'Running',
  error: 'Error',
  crashed: 'Crashed',
  invalid: 'Invalid',
  incompatible: 'Incompatible',
  duplicate: 'Duplicate',
}

export const PLUGIN_SOURCE_LABEL: Record<PluginSource, string> = {
  bundled: 'Bundled',
  user: 'User',
  overridesBundled: 'Overrides bundled',
}

/** Local source update state of one non-bundled plugin (spec rules 26a-26b). */
export type PluginUpdateInfo =
  | { status: 'not-recorded' }
  | { status: 'up-to-date'; sourceDir: string; sourceVersion: string }
  | { status: 'available'; sourceDir: string; sourceVersion: string }
  | { status: 'source-older'; sourceDir: string; sourceVersion: string }
  | { status: 'source-missing'; sourceDir: string }
  | { status: 'source-invalid'; sourceDir: string; sourceVersion?: string; error: string }

/** One discovered plugin as the renderer sees it. */
export interface PluginInfo {
  id: string
  /** Host-issued identity of the running process that published the editor. */
  editorInstanceId?: string
  /** Host-issued identity of the running bundled Quick notes process. */
  quickNotesInstanceId?: string
  name: string
  version: string
  description: string | null
  source: PluginSource
  status: PluginStatus
  /** Validation, protocol, crash, view or plugin-reported error; null when none. */
  error: string | null
  /** Last 8 KiB of plugin stderr (plugin output, never an IPC error message). */
  stderrTail: string
  enabled: boolean
  /** Slots the manifest offers. */
  slots: PluginSlot[]
  /** Slots chosen in settings (`Display in`); initially `defaultSlots`. */
  displaySlots: PluginSlot[]
  /** Domain capabilities declared by API 3+ manifests; empty for pure UI plugins. */
  capabilities: PluginCapability[]
  configSchema: PluginConfigField[]
  /** Saved non-secret values; fields without a saved value are absent. */
  config: Record<string, PluginConfigValue>
  /** Secret field keys that have a stored value (shown as `set`). */
  secretsSet: string[]
  /** Manifest `projectScoped`: the plugin offers per-project overrides (spec rule 23). */
  projectScoped: boolean
  /**
   * Whether the plugin's views show while the active project is selected:
   * enabled globally or `On` for that project, and not `Off` for it (rule 23).
   */
  shown: boolean
  /**
   * Project ids with an `On` or `Off` override (rule 23); other projects
   * inherit `enabled`. Plugin tabs close per project from this (rule 21). A
   * corrupt stored project value counts as `Off`: the plugin's views are
   * hidden in that project and a project `On` does not apply.
   */
  projectEnablement: Record<string, 'on' | 'off'>
  /** Last valid view; null before the first valid `view/update`, when stopped or hidden. */
  view: PluginView | null
  /** Local source update state for a runnable non-bundled plugin; null for bundled or invalid plugins. */
  update: PluginUpdateInfo | null
}

/** Per-project enablement (spec rule 23). */
export const PLUGIN_PROJECT_ENABLEMENTS = ['inherit', 'on', 'off'] as const
export type PluginProjectEnablement = (typeof PLUGIN_PROJECT_ENABLEMENTS)[number]

/** One plugin's overrides for one project as the renderer sees them. */
export interface PluginProjectOverride {
  enabled: PluginProjectEnablement
  /** Saved non-secret override values; absent keys inherit the global value. */
  config: Record<string, PluginConfigValue>
  /** Secret override keys that have a stored value. */
  secretsSet: string[]
}

/**
 * `plugins:saveProjectOverrides` input. `config` holds only `projectOverridable`
 * fields: null or omitted clears the override (inherit); for a secret,
 * omitted keeps the stored override and null clears it.
 */
export interface PluginProjectOverrideInput {
  enabled: PluginProjectEnablement
  config: PluginConfigInput
}

/**
 * `plugins:install` answer (spec rule 25). Main picked and validated the
 * folder; nothing is copied until `confirmInstall(token)`.
 */
export type PluginInstallPreview =
  | { status: 'canceled' }
  | {
      status: 'confirm'
      token: string
      id: string
      name: string
      version: string
      /** The installed user plugin with this id that the install replaces. */
      replaces: { name: string; version: string } | null
      /** A bundled plugin has this id; the user plugin will override it. */
      overridesBundled: boolean
    }

/** `plugins:prepareUpdate` answer: a valid newer local source waiting for trust confirmation. */
export interface PluginUpdatePreview {
  token: string
  id: string
  name: string
  version: string
  installedVersion: string
  sourceDir: string
}

/**
 * `plugins:saveConfig` input. Secret fields: omitted keeps the stored value,
 * null clears it, a string replaces it. Other fields: omitted or null clears
 * the saved value so the manifest default applies.
 */
export type PluginConfigInput = Record<string, PluginConfigValue | null>

export interface PluginEnvironmentOption {
  value: string
  label: string
}

/** One user-installed legacy adapter detected in `<userData>/*-adapters` (NEKODE-208). */
export interface LegacyUserAdapterNotice {
  domain: PluginCapability
  id: string
  name: string
  directory: string
  manifestFile: 'usage-adapter.json' | 'adapter.json'
  message: string
}

export interface PluginsChangedEvent {
  plugins: PluginInfo[]
}

export interface PluginsApi {
  list(): Promise<PluginInfo[]>
  setEnabled(pluginId: string, enabled: boolean): Promise<void>
  restart(pluginId: string): Promise<void>
  /** Validates against `configSchema`; a field error rejects with `detail` = the field key. */
  saveConfig(pluginId: string, config: PluginConfigInput): Promise<void>
  /** `Display in` (spec rule 21): a subset of the manifest `slots`; empty shows the plugin nowhere. */
  saveSlots(pluginId: string, slots: PluginSlot[]): Promise<void>
  /** Resolves when the plugin answered; rejects with the plugin's error message. */
  invokeAction(
    pluginId: string,
    actionId: string,
    targetId: string,
    editor?: PluginEditorAction,
  ): Promise<PluginEditorValue | undefined>
  quickNotes(instanceId: string, action: QuickNotesAction): Promise<QuickNotesResult>
  setQuickNotesQuitWarning(atRisk: boolean): Promise<void>
  /** Opens a badge link of the plugin's current view in the default browser. */
  openLink(pluginId: string, href: string): Promise<void>
  /** Opens a native file picker in main for `file` config fields (API 3). */
  pickFile(): Promise<string | null>
  /** User-installed legacy adapters detected under `<userData>/*-adapters`. */
  legacyAdapters(): Promise<LegacyUserAdapterNotice[]>
  environmentOptions(): Promise<PluginEnvironmentOption[]>
  /** Opens the folder picker in main and validates the chosen plugin (spec rule 25). */
  install(): Promise<PluginInstallPreview>
  /** Copies the previewed plugin after the trust confirmation; it appears disabled. */
  confirmInstall(token: string): Promise<void>
  /** Re-reads recorded local update sources and pushes the refreshed plugin list (rules 26a-26d). */
  checkUpdates(): Promise<void>
  /** Validates the recorded source folder and returns a trust-confirmation preview for an update. */
  prepareUpdate(pluginId: string): Promise<PluginUpdatePreview>
  /** Replaces a user plugin from the previewed source, preserving settings, overrides and enablement. */
  confirmUpdate(token: string): Promise<void>
  /** Removes a user plugin: stops it, deletes its directory and settings (spec rule 26). */
  remove(pluginId: string): Promise<void>
  /** `Reload plugins`: rescans bundled and user plugin directories (spec rule 26). */
  reload(): Promise<void>
  /** The project whose overrides apply to views and effective configuration (rule 23). */
  setActiveProject(projectId: string | null): Promise<void>
  /** Overrides of every `projectScoped` plugin for one project, keyed by plugin id. */
  projectOverrides(projectId: string): Promise<Record<string, PluginProjectOverride>>
  saveProjectOverrides(
    projectId: string,
    pluginId: string,
    input: PluginProjectOverrideInput,
  ): Promise<void>
  onChanged(callback: (event: PluginsChangedEvent) => void): Unsubscribe
}

export function isPluginsChangedEvent(value: unknown): value is PluginsChangedEvent {
  if (typeof value !== 'object' || value === null) return false
  const plugins = (value as Record<string, unknown>).plugins
  return (
    Array.isArray(plugins) &&
    plugins.every(
      (plugin) =>
        typeof plugin === 'object' &&
        plugin !== null &&
        typeof (plugin as Record<string, unknown>).id === 'string' &&
        typeof (plugin as Record<string, unknown>).status === 'string',
    )
  )
}
