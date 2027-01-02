import {
  PLUGIN_STATUS_LABEL,
  type PluginInfo,
  type PluginSlot,
  type PluginStatus,
  type PluginsApi,
  type PluginTone,
} from '@shared/contracts/plugins-contract'
import { useId, useState } from 'react'
import { Icon } from '../../lib/icons'
import { TaskIcon } from '../kanban/TaskIcon'
import { PluginViewBody } from './PluginView'
import './plugins.css'

/**
 * Plugins shown for the active project whose `Display in` includes `slot`
 * (spec rules 21, 23): main sets `shown` from global enablement and the
 * active project's override.
 */
export function pluginsInSlot(plugins: PluginInfo[], slot: PluginSlot): PluginInfo[] {
  return plugins.filter((plugin) => plugin.shown && plugin.displaySlots.includes(slot))
}

/** Statuses of plugins that never run: their tabs close (spec rule 21). */
const PLUGIN_NEVER_RUNS: ReadonlySet<PluginStatus> = new Set([
  'invalid',
  'incompatible',
  'duplicate',
])

/**
 * A plugin's tab in one project (spec rules 21, 23): `closed` outside the
 * `tab` slot or when the plugin cannot run in that project (never runs, or
 * globally disabled without `On` there); `hidden` while that project turns
 * it `Off`; otherwise `shown`. Decided per project, so switching the active
 * project closes nothing.
 */
export function pluginTabState(
  plugin: PluginInfo,
  projectId: string,
): 'closed' | 'hidden' | 'shown' {
  const enablement = plugin.projectEnablement[projectId]
  if (
    !plugin.displaySlots.includes('tab') ||
    PLUGIN_NEVER_RUNS.has(plugin.status) ||
    (!plugin.enabled && enablement !== 'on')
  )
    return 'closed'
  return enablement === 'off' ? 'hidden' : 'shown'
}

export function pluginSummaryTone(plugin: PluginInfo): PluginTone {
  const summary = plugin.view?.editor ? undefined : plugin.view?.summary
  return (
    summary?.tone ??
    (plugin.status === 'error' || plugin.status === 'crashed' ? 'error' : 'neutral')
  )
}

/** True when a plugin summary carries a warning tooltip (plugin-docker.unhealthy). */
export function pluginHasWarningMark(plugin: PluginInfo): boolean {
  const summary = plugin.view?.editor ? undefined : plugin.view?.summary
  return summary?.tone === 'warning' && Boolean(summary.tooltip)
}

/** Status dot or warning icon for a plugin trigger or panel header. */
export function PluginSummaryMark({ plugin }: { plugin: PluginInfo }): React.JSX.Element {
  const tone = pluginSummaryTone(plugin)
  if (pluginHasWarningMark(plugin))
    return (
      <TaskIcon icon={Icon.warning} size={12} className={`plugin-warning plugin-tone-${tone}`} />
    )
  return <span className={`plugin-dot plugin-tone-${tone}`} aria-hidden="true" />
}

/** Short state shown in side-panel headers (plugin-docker.window). */
export function pluginHeaderState(plugin: PluginInfo): string {
  const summary = plugin.view?.editor ? undefined : plugin.view?.summary
  return summary?.short ?? summary?.text ?? PLUGIN_STATUS_LABEL[plugin.status]
}

/** Short state shown in the title-bar popover header (plugin-docker.window). */
export function pluginDialogHeaderState(plugin: PluginInfo): string {
  const summary = plugin.view?.editor ? undefined : plugin.view?.summary
  return summary?.short ?? PLUGIN_STATUS_LABEL[plugin.status]
}

/** Accessible name of a title-bar trigger (plugin-docker.unhealthy). */
export function pluginTriggerLabel(plugin: PluginInfo): string {
  const summary = plugin.view?.editor ? undefined : plugin.view?.summary
  const base = summary?.text
    ? summary.text.toLowerCase().startsWith(plugin.name.toLowerCase())
      ? summary.text
      : `${plugin.name}: ${summary.text}`
    : `${plugin.name}: ${PLUGIN_STATUS_LABEL[plugin.status]}`
  return pluginHasWarningMark(plugin) && summary?.tooltip ? `${base} (${summary.tooltip})` : base
}

/** Accessible name of a panel section header (plugin-docker.unhealthy). */
function pluginSlotHeadLabel(plugin: PluginInfo): string {
  const state = pluginHeaderState(plugin)
  const tooltip = plugin.view?.summary?.tooltip
  const base = `${plugin.name}: ${state}`
  return pluginHasWarningMark(plugin) && tooltip ? `${base} (${tooltip})` : base
}

/**
 * One collapsible plugin section (right panel and left navigation slots).
 * The header always shows the plugin name and `summary` (or the status
 * without a summary); expanded, the body shows the notice and sections.
 */
function PluginSlotSection({
  plugin,
  api,
  defaultExpanded,
}: {
  plugin: PluginInfo
  api: PluginsApi
  defaultExpanded: boolean
}): React.JSX.Element {
  const [expanded, setExpanded] = useState(defaultExpanded)
  const bodyId = useId()
  const summary = plugin.view?.summary
  const state = pluginHeaderState(plugin)
  return (
    <section className="plugin-slot-section" data-plugin-id={plugin.id} aria-label={plugin.name}>
      <button
        type="button"
        className="plugin-slot-head"
        aria-expanded={expanded}
        aria-controls={bodyId}
        aria-label={pluginSlotHeadLabel(plugin)}
        title={summary?.tooltip ?? plugin.error ?? undefined}
        onClick={() => setExpanded((value) => !value)}
      >
        {expanded ? (
          <TaskIcon icon={Icon.chevronDown} size={12} className="nk-slot-chevron shrink-0" />
        ) : (
          <TaskIcon icon={Icon.chevronRight} size={12} className="nk-slot-chevron shrink-0" />
        )}
        <span className="plugin-slot-name">{plugin.name}</span>
        <PluginSummaryMark plugin={plugin} />
        <span className="plugin-slot-summary">{state}</span>
      </button>
      {expanded ? (
        <div id={bodyId} className="plugin-slot-body">
          <PluginViewBody plugin={plugin} api={api} />
        </div>
      ) : null}
    </section>
  )
}

/** Right panel slot: one collapsible section per plugin, expanded at first. */
export function PluginRightPanel({
  plugins,
  api,
}: {
  plugins: PluginInfo[]
  api: PluginsApi
}): React.JSX.Element | null {
  const shown = pluginsInSlot(plugins, 'rightPanel')
  if (shown.length === 0) return null
  return (
    <div className="plugin-slot plugin-slot-right-panel">
      {shown.map((plugin) => (
        <PluginSlotSection key={plugin.id} plugin={plugin} api={api} defaultExpanded />
      ))}
    </div>
  )
}

/**
 * Left navigation slot, above the panel footer: collapsed at first, showing
 * the plugin name and `summary`; expanded, the sections.
 */
export function PluginLeftNavigation({
  plugins,
  api,
}: {
  plugins: PluginInfo[]
  api: PluginsApi
}): React.JSX.Element | null {
  const shown = pluginsInSlot(plugins, 'leftNavigation')
  if (shown.length === 0) return null
  return (
    <div className="plugin-slot plugin-slot-left-navigation">
      {shown.map((plugin) => (
        <PluginSlotSection key={plugin.id} plugin={plugin} api={api} defaultExpanded={false} />
      ))}
    </div>
  )
}

/** Center tab slot: the content of one plugin's tab. */
export function PluginTabView({
  plugin,
  api,
}: {
  plugin: PluginInfo
  api: PluginsApi
}): React.JSX.Element {
  return (
    <section
      className="plugin-slot plugin-slot-tab"
      data-plugin-id={plugin.id}
      aria-label={plugin.name}
    >
      <header className="plugin-slot-tab-head">
        <h2>{plugin.name}</h2>
        <PluginSummaryMark plugin={plugin} />
        <span className="plugin-slot-summary">{pluginHeaderState(plugin)}</span>
      </header>
      <PluginViewBody plugin={plugin} api={api} />
    </section>
  )
}
