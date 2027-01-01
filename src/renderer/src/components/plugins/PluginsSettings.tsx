import {
  type LegacyUserAdapterNotice,
  PLUGIN_CAPABILITY_LABEL,
  PLUGIN_SLOT_LABEL,
  PLUGIN_SLOTS,
  PLUGIN_SOURCE_LABEL,
  PLUGIN_STATUS_LABEL,
  type PluginConfigField,
  type PluginConfigInput,
  type PluginEnvironmentOption,
  type PluginInfo,
  type PluginInstallPreview,
  type PluginSlot,
  type PluginStatus,
  type PluginsApi,
  type PluginUpdateInfo,
  type PluginUpdatePreview,
} from '@shared/contracts/plugins-contract'
import { formatErrorMessage, parseAppErrorPayload } from '@shared/ipc-error'
import { useEffect, useRef, useState } from 'react'
import { cn } from '../../lib/cn'
import { Icon } from '../../lib/icons'
import { ConfirmDialog } from '../layout/ConfirmDialog'
import {
  AiProfileSelect,
  type AiProfilesApi,
  aiProfileName,
  useAiProfileChoices,
} from '../settings/AiProfileSelect'
import { SettingsIcon } from '../settings/SettingsIcon'
import {
  FieldRow,
  GroupBox,
  MaskedKeyControl,
  monoClass,
  PageIntro,
  primaryClass,
  SaveStatus,
  SectionLabel,
  SettingsGroup,
  SettingsSelect,
  SettingsSwitch,
  SwitchControl,
  secondaryClass,
  textClass,
} from '../settings/settings-ui'
import { usePlugins } from './usePlugins'

const RUNNABLE: PluginStatus[] = ['disabled', 'starting', 'running', 'error', 'crashed']

function statusClass(status: PluginStatus): string {
  if (status === 'running') return 'text-success'
  if (status === 'starting' || status === 'disabled') return 'text-ink-muted'
  return 'text-error'
}

function updateStatusText(plugin: PluginInfo, update: PluginUpdateInfo): string {
  switch (update.status) {
    case 'not-recorded':
      return 'Source folder not recorded. Install the plugin again with Install plugin… to enable update checks.'
    case 'up-to-date':
      return `Up to date (${update.sourceVersion}).`
    case 'available':
      return `Update available: installed ${plugin.version}, source ${update.sourceVersion}.`
    case 'source-older':
      return `Source version ${update.sourceVersion} is older than installed ${plugin.version}.`
    case 'source-missing':
      return 'Source folder is not available.'
    case 'source-invalid':
      return `Cannot read source plugin: ${update.error}`
  }
}

/**
 * App settings `Plugins` page (spec rule 22). `ai` lists AI profiles for host
 * API 5 `aiProfile` fields.
 */
export function PluginsSettings({
  api,
  ai,
  usage,
}: {
  api: PluginsApi
  ai?: AiProfilesApi
  usage?: { enabled: boolean; configure(): void; save(enabled: boolean): Promise<void> }
}): React.JSX.Element {
  const { plugins, error } = usePlugins(api)
  const [expanded, setExpanded] = useState<string | null>(null)
  const [rowError, setRowError] = useState<{ id: string; message: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null)
  const [installing, setInstalling] = useState<Extract<
    PluginInstallPreview,
    { status: 'confirm' }
  > | null>(null)
  const [updating, setUpdating] = useState<PluginUpdatePreview | null>(null)
  const [removing, setRemoving] = useState<PluginInfo | null>(null)
  const [legacyAdapters, setLegacyAdapters] = useState<LegacyUserAdapterNotice[]>([])

  useEffect(() => {
    let alive = true
    api.legacyAdapters().then(
      (items) => {
        if (alive) setLegacyAdapters(items)
      },
      () => undefined,
    )
    return () => {
      alive = false
    }
  }, [api])

  /** Install plugin, Reload plugins and Remove (spec rules 25-26); one at a time. */
  async function manage(call: () => Promise<string | null>, failure: string): Promise<void> {
    if (busy) return
    setBusy(true)
    setNotice(null)
    try {
      const done = await call()
      if (done) setNotice({ tone: 'ok', text: done })
    } catch (reason) {
      setNotice({ tone: 'error', text: formatErrorMessage(reason, failure) })
    } finally {
      setBusy(false)
    }
  }

  function startInstall(): void {
    void manage(async () => {
      const preview = await api.install()
      if (preview.status === 'confirm') setInstalling(preview)
      return null
    }, 'Cannot install the plugin.')
  }

  function confirmInstall(preview: Extract<PluginInstallPreview, { status: 'confirm' }>): void {
    setInstalling(null)
    void manage(async () => {
      await api.confirmInstall(preview.token)
      return `Installed ${preview.name}. Enable it to start it.`
    }, 'Cannot install the plugin.')
  }

  function startUpdate(pluginId: string): void {
    void manage(async () => {
      const preview = await api.prepareUpdate(pluginId)
      setUpdating(preview)
      return null
    }, 'Cannot prepare the update.')
  }

  function confirmUpdate(preview: PluginUpdatePreview): void {
    setUpdating(null)
    void manage(async () => {
      await api.confirmUpdate(preview.token)
      return `Updated ${preview.name} to ${preview.version}.`
    }, 'Cannot update the plugin.')
  }

  function confirmRemove(plugin: PluginInfo): void {
    setRemoving(null)
    void manage(async () => {
      await api.remove(plugin.id)
      if (expanded === plugin.id) setExpanded(null)
      return `Removed ${plugin.name}.`
    }, 'Cannot remove the plugin.')
  }

  async function run(pluginId: string, call: () => Promise<void>): Promise<void> {
    setRowError(null)
    try {
      await call()
    } catch (reason) {
      setRowError({
        id: pluginId,
        message: formatErrorMessage(reason, 'The plugin request failed.'),
      })
    }
  }

  const adapters = usage ? plugins.filter((p) => p.capabilities.includes('usage')) : []
  const installed = plugins.filter((p) => !adapters.includes(p))
  const rows = (items: PluginInfo[]) =>
    items.map((plugin, index) => {
      const runnable = RUNNABLE.includes(plugin.status)
      const open = expanded === plugin.id
      const panelId = `plugin-panel-${plugin.id.replace(/[^a-z0-9-]/gi, '-')}`
      return (
        <div key={plugin.id} className={cn(index > 0 && 'border-t border-edge')}>
          <div className="nk-plugin-row grid min-h-11 grid-cols-[auto_minmax(0,1fr)_auto_auto] items-center gap-3 px-4 py-2">
            <button
              type="button"
              aria-expanded={open}
              aria-controls={panelId}
              aria-label={`${open ? 'Collapse' : 'Expand'} ${plugin.name}`}
              onClick={() => setExpanded(open ? null : plugin.id)}
              className={secondaryClass}
            >
              {open ? (
                <SettingsIcon icon={Icon.chevronDown} size={14} />
              ) : (
                <SettingsIcon icon={Icon.chevronRight} size={14} />
              )}
            </button>
            <div className="flex min-w-0 flex-col gap-0.5">
              <span className="nk-plugin-title text-[13px] font-medium text-ink">
                <span className="nk-plugin-name">{plugin.name}</span>{' '}
                <span className="font-normal text-ink-muted">
                  {plugin.version} - {PLUGIN_SOURCE_LABEL[plugin.source]}
                  {plugin.capabilities.length > 0
                    ? ` - ${plugin.capabilities.map((cap) => PLUGIN_CAPABILITY_LABEL[cap]).join(', ')}`
                    : ''}
                </span>
              </span>
              <span
                data-status={plugin.status}
                className={cn('nk-plugin-status text-xs', statusClass(plugin.status))}
              >
                {PLUGIN_STATUS_LABEL[plugin.status]}
              </span>
              {plugin.update?.status === 'available' ? (
                <span className="text-xs text-warning">
                  Update available: {plugin.update.sourceVersion}
                </span>
              ) : null}
            </div>
            <button
              type="button"
              className={cn(secondaryClass, 'nk-plugin-restart')}
              aria-label={`Restart ${plugin.name}`}
              disabled={!runnable || !plugin.enabled}
              onClick={() => void run(plugin.id, () => api.restart(plugin.id))}
            >
              <SettingsIcon icon={Icon.update} size={16} className="hidden" />
              <span>Restart</span>
            </button>
            <SwitchControl
              checked={plugin.enabled}
              disabled={!runnable}
              label={`Enable ${plugin.name}${plugin.capabilities.includes('usage') ? ' adapter' : ''}`}
              onChange={(next) => void run(plugin.id, () => api.setEnabled(plugin.id, next))}
            />
          </div>
          {rowError?.id === plugin.id ? (
            <p role="alert" className="px-4 pb-2 text-xs text-error">
              {rowError.message}
            </p>
          ) : null}
          {open ? (
            <div id={panelId} className="flex flex-col gap-3 border-t border-edge px-4 py-3">
              {plugin.description ? (
                <p className="text-xs text-ink-secondary">{plugin.description}</p>
              ) : null}
              {runnable && plugin.configSchema.length > 0 ? (
                <PluginConfigForm plugin={plugin} api={api} ai={ai} />
              ) : null}
              {runnable && plugin.slots.length > 0 ? (
                <PluginDisplayIn plugin={plugin} api={api} />
              ) : null}
              <div className="flex flex-col gap-1">
                <span className="text-xs font-medium text-ink">Last error</span>
                <span className={cn('text-xs', plugin.error ? 'text-error' : 'text-ink-muted')}>
                  {plugin.error ?? 'None'}
                </span>
              </div>
              <div className="flex flex-col gap-1">
                <span className="text-xs font-medium text-ink">Plugin output</span>
                {plugin.stderrTail ? (
                  <pre className={cn(monoClass, 'max-h-40 overflow-auto whitespace-pre-wrap')}>
                    {plugin.stderrTail}
                  </pre>
                ) : (
                  <span className="text-xs text-ink-muted">None</span>
                )}
              </div>
              {plugin.source !== 'bundled' && plugin.update ? (
                <div className="flex flex-col gap-1">
                  <span className="text-xs font-medium text-ink">Updates</span>
                  <span
                    className={cn(
                      'text-xs',
                      plugin.update.status === 'available'
                        ? 'text-warning'
                        : plugin.update.status === 'source-invalid' ||
                            plugin.update.status === 'source-missing'
                          ? 'text-error'
                          : 'text-ink-secondary',
                    )}
                  >
                    {updateStatusText(plugin, plugin.update)}
                  </span>
                  {'sourceDir' in plugin.update ? (
                    <span className={cn(monoClass, 'break-all text-xs text-ink-muted')}>
                      Source folder: {plugin.update.sourceDir}
                    </span>
                  ) : null}
                  {plugin.update.status === 'available' ? (
                    <div>
                      <button
                        type="button"
                        className={secondaryClass}
                        aria-label={`Update ${plugin.name}`}
                        disabled={busy}
                        onClick={() => startUpdate(plugin.id)}
                      >
                        Update
                      </button>
                    </div>
                  ) : null}
                </div>
              ) : null}
              {plugin.source === 'bundled' ? null : (
                <div>
                  <button
                    type="button"
                    className={secondaryClass}
                    aria-label={`Remove ${plugin.name}`}
                    disabled={busy}
                    onClick={() => setRemoving(plugin)}
                  >
                    Remove
                  </button>
                </div>
              )}
            </div>
          ) : null}
        </div>
      )
    })
  const [savingUsage, setSavingUsage] = useState(false)
  const [usageError, setUsageError] = useState<string | null>(null)

  async function toggleUsage(next: boolean): Promise<void> {
    if (!usage) return
    setSavingUsage(true)
    setUsageError(null)
    try {
      await usage.save(next)
    } catch (reason) {
      setUsageError(formatErrorMessage(reason, 'Cannot save Usage Quota settings.'))
    } finally {
      setSavingUsage(false)
    }
  }

  return (
    <div className="flex max-w-[660px] flex-col gap-7">
      <PageIntro
        title="Plugins"
        description="Plugins show information from outside NeKode and act on it. Each one runs as its own process."
      />
      {error ? (
        <p role="alert" className="text-xs text-error">
          {error}
        </p>
      ) : null}
      {usage ? (
        <SettingsGroup label="Usage Quota">
          <SectionLabel
            title="Usage Quota"
            action={
              usage.enabled ? (
                <button type="button" className={secondaryClass} onClick={usage.configure}>
                  Configure
                </button>
              ) : undefined
            }
          />
          <GroupBox>
            <SettingsSwitch
              id="usage-module"
              label="Usage Quota"
              description="Show Usage in the toolbar and settings. Turning it off pauses all reads and exports and keeps your sources and pin."
              checked={usage.enabled}
              disabled={savingUsage}
              onChange={(next) => void toggleUsage(next)}
            />
            {usageError ? (
              <p role="alert" className="px-4 pb-2 text-xs text-error">
                {usageError}
              </p>
            ) : null}
          </GroupBox>
          {adapters.length ? (
            <>
              <SectionLabel title="Usage adapters" />
              <GroupBox>{rows(adapters)}</GroupBox>
            </>
          ) : null}
        </SettingsGroup>
      ) : null}
      <SettingsGroup label="Installed plugins">
        <SectionLabel
          title="Installed plugins"
          action={
            <div className="nk-plugin-actions flex gap-2">
              <button
                type="button"
                className={secondaryClass}
                disabled={busy}
                onClick={() =>
                  void manage(async () => {
                    await api.checkUpdates()
                    return 'Checked for updates.'
                  }, 'Cannot check for updates.')
                }
              >
                Check for updates
              </button>
              <button
                type="button"
                className={secondaryClass}
                disabled={busy}
                onClick={() =>
                  void manage(async () => {
                    await api.reload()
                    setLegacyAdapters(await api.legacyAdapters().catch(() => []))
                    return 'Plugins reloaded.'
                  }, 'Cannot reload plugins.')
                }
              >
                Reload plugins
              </button>
              <button
                type="button"
                className={secondaryClass}
                disabled={busy}
                onClick={startInstall}
              >
                Install plugin…
              </button>
            </div>
          }
        />
        {notice ? (
          <p
            role={notice.tone === 'error' ? 'alert' : 'status'}
            className={cn('text-xs', notice.tone === 'error' ? 'text-error' : 'text-success')}
          >
            {notice.text}
          </p>
        ) : null}
        <GroupBox>
          {installed.length === 0 ? (
            <p className="px-4 py-3 text-[13px] text-ink-muted">
              No plugins found. Use Install plugin… to add one.
            </p>
          ) : (
            rows(installed)
          )}
        </GroupBox>
      </SettingsGroup>
      {legacyAdapters.length > 0 ? (
        <SettingsGroup label="Legacy adapters">
          <SectionLabel title="Legacy adapters" />
          <GroupBox>
            {legacyAdapters.map((adapter, index) => (
              <div
                key={`${adapter.domain}:${adapter.directory}`}
                className={cn('flex flex-col gap-1 px-4 py-3', index > 0 && 'border-t border-edge')}
              >
                <span className="text-[13px] font-medium text-ink">
                  {adapter.name}{' '}
                  <span className="font-normal text-ink-muted">
                    {PLUGIN_CAPABILITY_LABEL[adapter.domain]} - {adapter.manifestFile}
                  </span>
                </span>
                <p className="text-xs text-ink-secondary">{adapter.message}</p>
              </div>
            ))}
          </GroupBox>
        </SettingsGroup>
      ) : null}
      {installing ? (
        <ConfirmDialog
          title={`Install ${installing.name} ${installing.version}?`}
          body={`${installing.name} runs as its own process with your user permissions and can read and change your files. Install only plugins you trust.`}
          confirmLabel={installing.replaces ? 'Replace' : 'Install'}
          onConfirm={() => confirmInstall(installing)}
          onCancel={() => setInstalling(null)}
        >
          {installing.replaces ? (
            <p className="mt-2 text-sm text-ink-secondary">
              It replaces the installed {installing.replaces.name} {installing.replaces.version}.
              NeKode stops that plugin first.
            </p>
          ) : null}
          {installing.overridesBundled ? (
            <p className="mt-2 text-sm text-ink-secondary">
              It overrides the bundled plugin with the id "{installing.id}".
            </p>
          ) : null}
          <p className="mt-2 text-sm text-ink-secondary">The plugin starts disabled.</p>
        </ConfirmDialog>
      ) : null}
      {updating ? (
        <ConfirmDialog
          title={`Update ${updating.name} ${updating.version}?`}
          body={`${updating.name} runs as its own process with your user permissions and can read and change your files. Update only plugins you trust.`}
          confirmLabel="Update"
          onConfirm={() => confirmUpdate(updating)}
          onCancel={() => setUpdating(null)}
        >
          <p className="mt-2 text-sm text-ink-secondary">
            It replaces the installed version {updating.installedVersion} with {updating.version}.
          </p>
          <p className="mt-2 break-all text-sm text-ink-secondary">
            Source folder: {updating.sourceDir}
          </p>
          <p className="mt-2 text-sm text-ink-secondary">
            Its settings, project overrides and enabled state stay unchanged.
          </p>
        </ConfirmDialog>
      ) : null}
      {removing ? (
        <ConfirmDialog
          title={`Remove ${removing.name}?`}
          body={`NeKode stops ${removing.name} and deletes its folder and its settings.`}
          confirmLabel="Remove"
          destructive
          onConfirm={() => confirmRemove(removing)}
          onCancel={() => setRemoving(null)}
        >
          {removing.source === 'overridesBundled' ? (
            <p className="mt-2 text-sm text-ink-secondary">
              The bundled plugin it overrides comes back with its own settings.
            </p>
          ) : null}
        </ConfirmDialog>
      ) : null}
    </div>
  )
}

/**
 * `Display in` (spec rule 21): one checkbox per slot the manifest offers.
 * Each change saves at once; the plugin moves without a restart.
 */
function PluginDisplayIn({
  plugin,
  api,
}: {
  plugin: PluginInfo
  api: PluginsApi
}): React.JSX.Element {
  const [error, setError] = useState<string | null>(null)
  // Slots chosen but not yet confirmed by main. Toggles build on this, not on
  // props, so quick toggles before a re-render keep each other (finding R3-6).
  const [pendingSlots, setPendingSlots] = useState<PluginSlot[] | null>(null)
  const pending = useRef<PluginSlot[] | null>(null)
  const inFlight = useRef(0)
  const saves = useRef<Promise<void>>(Promise.resolve())
  const displayed = pendingSlots ?? plugin.displaySlots

  function toggle(slot: PluginSlot, checked: boolean): void {
    const base = pending.current ?? plugin.displaySlots
    const next = PLUGIN_SLOTS.filter((item) => (item === slot ? checked : base.includes(item)))
    pending.current = next
    setPendingSlots(next)
    setError(null)
    async function save(): Promise<void> {
      try {
        await api.saveSlots(plugin.id, next)
      } catch (reason) {
        setError(formatErrorMessage(reason, 'Cannot save the display places.'))
      } finally {
        inFlight.current--
        if (inFlight.current === 0) {
          pending.current = null
          setPendingSlots(null)
        }
      }
    }
    inFlight.current++
    // Saves run in order, so the last choice is the one main keeps.
    saves.current = inFlight.current === 1 ? save() : saves.current.then(save)
  }

  return (
    <fieldset className="flex flex-col gap-1.5" aria-label={`${plugin.name} display places`}>
      <legend className="pb-1 text-xs font-medium text-ink">Display in</legend>
      <div className="flex flex-wrap gap-x-4 gap-y-1">
        {PLUGIN_SLOTS.filter((slot) => plugin.slots.includes(slot)).map((slot) => (
          <label key={slot} className="flex items-center gap-2 text-xs text-ink-secondary">
            <input
              type="checkbox"
              checked={displayed.includes(slot)}
              disabled={pendingSlots !== null}
              onChange={(event) => toggle(slot, event.target.checked)}
            />
            {PLUGIN_SLOT_LABEL[slot]}
          </label>
        ))}
      </div>
      {error ? (
        <p role="alert" className="text-xs text-error">
          {error}
        </p>
      ) : null}
    </fieldset>
  )
}

type Draft = Record<string, string | boolean>

function initialDraft(plugin: PluginInfo): Draft {
  const draft: Draft = {}
  for (const field of plugin.configSchema) {
    if (field.type === 'secret') continue
    const value = plugin.config[field.key] ?? field.default
    draft[field.key] =
      field.type === 'boolean' ? value === true : value === undefined ? '' : String(value)
  }
  return draft
}

function environmentLabel(value: string, options: PluginEnvironmentOption[]): string {
  const known = options.find((option) => option.value === value)
  if (known) return known.label
  const name = value.startsWith('wsl:') ? `WSL: ${value.slice(4)}` : value
  return `${name} (Not installed)`
}

/**
 * Settings form generated from the plugin's `configSchema` (spec rules 5, 24,
 * 27). Main validates on save; a field error shows on that field and nothing
 * is saved.
 */
export function PluginConfigForm({
  plugin,
  api,
  ai,
}: {
  plugin: PluginInfo
  api: PluginsApi
  ai?: AiProfilesApi
}): React.JSX.Element {
  const [draft, setDraft] = useState<Draft>(() => initialDraft(plugin))
  const [secrets, setSecrets] = useState<Record<string, string | null>>({})
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({})
  const [formError, setFormError] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)
  const [saving, setSaving] = useState(false)
  const [environments, setEnvironments] = useState<PluginEnvironmentOption[] | null>(null)
  const [environmentError, setEnvironmentError] = useState<string | null>(null)
  const formRef = useRef<HTMLFormElement>(null)
  const needsEnvironments = plugin.configSchema.some((field) => field.type === 'environment')
  // Host API 5: an empty `aiProfile` uses the app Default AI profile (ai-profiles rule 20).
  const aiChoices = useAiProfileChoices(
    ai,
    plugin.configSchema.some((field) => field.type === 'aiProfile'),
    null,
  )

  useEffect(() => {
    if (!needsEnvironments) return
    let alive = true
    api.environmentOptions().then(
      (options) => {
        if (alive) setEnvironments(options)
      },
      (reason: unknown) => {
        if (!alive) return
        setEnvironments([])
        setEnvironmentError(formatErrorMessage(reason, 'Cannot list environments.'))
      },
    )
    return () => {
      alive = false
    }
  }, [api, needsEnvironments])

  function input(): PluginConfigInput {
    const config: PluginConfigInput = {}
    for (const field of plugin.configSchema) {
      if (field.type === 'secret') {
        if (field.key in secrets) config[field.key] = secrets[field.key] || null
        continue
      }
      const value = draft[field.key]
      if (field.type === 'boolean') config[field.key] = value === true
      else if (value === '' || value === undefined) config[field.key] = null
      else if (field.type === 'number') config[field.key] = Number(value)
      else config[field.key] = value as string
    }
    return config
  }

  async function save(): Promise<void> {
    setFieldErrors({})
    setFormError(null)
    setSaved(false)
    setSaving(true)
    try {
      await api.saveConfig(plugin.id, input())
      setSecrets({})
      setSaved(true)
    } catch (reason) {
      const payload = parseAppErrorPayload(reason)
      const message = formatErrorMessage(reason, 'Cannot save the settings.')
      const nextErrors: Record<string, string> = {}
      if (payload?.data) {
        for (const field of plugin.configSchema) {
          const entry = payload.data[field.key]
          if (entry) nextErrors[field.key] = entry
        }
      }
      if (
        Object.keys(nextErrors).length === 0 &&
        payload?.detail &&
        plugin.configSchema.some((field) => field.key === payload.detail)
      ) {
        nextErrors[payload.detail] = message
      }
      if (Object.keys(nextErrors).length > 0) {
        setFieldErrors(nextErrors)
        const firstField = plugin.configSchema.find((field) => field.key in nextErrors)
        if (firstField) {
          const direct = document.getElementById(`plugin-${plugin.id}-${firstField.key}`)
          const row = Array.from(
            formRef.current?.querySelectorAll<HTMLElement>('[data-field-key]') ?? [],
          ).find((element) => element.dataset.fieldKey === firstField.key)
          const fallback = row?.querySelector<HTMLElement>('input, select, button')
          ;(direct ?? fallback)?.focus()
        }
      } else {
        setFormError(message)
      }
    } finally {
      setSaving(false)
    }
  }

  function changeSecrets(
    update: (current: Record<string, string | null>) => Record<string, string | null>,
  ): void {
    setSaved(false)
    setSecrets(update)
  }

  const set = (key: string, value: string | boolean) => {
    setSaved(false)
    setDraft((current) => ({ ...current, [key]: value }))
  }

  function control(field: PluginConfigField, id: string, invalid: boolean): React.ReactNode {
    const value = draft[field.key]
    switch (field.type) {
      case 'boolean':
        return (
          <SwitchControl
            checked={value === true}
            label={field.label}
            onChange={(next) => set(field.key, next)}
          />
        )
      case 'secret': {
        const editing = field.key in secrets
        const stored = plugin.secretsSet.includes(field.key)
        return (
          <MaskedKeyControl
            masked={!editing ? (stored ? 'set' : 'not set') : null}
            value={secrets[field.key] ?? ''}
            inputId={id}
            invalid={invalid}
            tone="stored"
            onValueChange={(next) =>
              changeSecrets((current) => ({ ...current, [field.key]: next }))
            }
            onEdit={() => changeSecrets((current) => ({ ...current, [field.key]: '' }))}
            onClear={
              stored
                ? () => changeSecrets((current) => ({ ...current, [field.key]: null }))
                : undefined
            }
            onCancel={() =>
              changeSecrets((current) => {
                const next = { ...current }
                delete next[field.key]
                return next
              })
            }
          />
        )
      }
      case 'choice':
        return (
          <SettingsSelect
            id={id}
            value={String(value ?? '')}
            invalid={invalid}
            onChange={(next) => set(field.key, next)}
          >
            {field.required ? null : <option value="">Not set</option>}
            {(field.choices ?? []).map((choice) => (
              <option key={choice} value={choice}>
                {choice}
              </option>
            ))}
          </SettingsSelect>
        )
      case 'environment': {
        const options = environments ?? []
        const current = String(value ?? '')
        const missing = current !== '' && !options.some((option) => option.value === current)
        return (
          <SettingsSelect
            id={id}
            value={current}
            invalid={invalid}
            disabled={environments === null}
            onChange={(next) => set(field.key, next)}
          >
            {current === '' ? <option value="">Not set</option> : null}
            {options.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
            {missing ? <option value={current}>{environmentLabel(current, options)}</option> : null}
          </SettingsSelect>
        )
      }
      case 'aiProfile': {
        const profiles = aiChoices.choices?.profiles ?? []
        return (
          <AiProfileSelect
            id={id}
            value={value === '' || value === undefined ? null : String(value)}
            profiles={profiles}
            emptyLabel={`Use default (project default, else ${aiProfileName(profiles, aiChoices.choices?.app.defaultProfileId ?? null)})`}
            disabled={aiChoices.choices === null}
            invalid={invalid}
            onChange={(next) => set(field.key, next ?? '')}
          />
        )
      }
      case 'file':
        return (
          <div className="flex w-full items-center gap-2">
            <input
              id={id}
              type="text"
              maxLength={4096}
              value={String(value ?? '')}
              aria-invalid={invalid || undefined}
              onChange={(event) => set(field.key, event.target.value)}
              className={cn(textClass, 'min-w-0 flex-1', invalid && 'border-error')}
            />
            <button
              type="button"
              aria-label={`Browse ${field.label}`}
              className={secondaryClass}
              onClick={() => {
                void api
                  .pickFile()
                  .then((picked) => {
                    if (picked !== null) {
                      set(field.key, picked)
                      setFieldErrors((current) => {
                        if (!(field.key in current)) return current
                        const next = { ...current }
                        delete next[field.key]
                        return next
                      })
                    }
                  })
                  .catch((reason: unknown) => {
                    setFieldErrors((current) => ({
                      ...current,
                      [field.key]: formatErrorMessage(reason, 'Cannot choose a file.'),
                    }))
                  })
              }}
            >
              Browse…
            </button>
          </div>
        )
      case 'number':
        return (
          <input
            id={id}
            type="number"
            min={field.min}
            max={field.max}
            step={field.step ?? 'any'}
            value={String(value ?? '')}
            aria-invalid={invalid || undefined}
            onChange={(event) => set(field.key, event.target.value)}
            className={cn(textClass, invalid && 'border-error')}
          />
        )
      default:
        return (
          <input
            id={id}
            type="text"
            maxLength={field.maxLength}
            value={String(value ?? '')}
            aria-invalid={invalid || undefined}
            onChange={(event) => set(field.key, event.target.value)}
            className={cn(textClass, invalid && 'border-error')}
          />
        )
    }
  }

  return (
    <form
      ref={formRef}
      className="flex flex-col gap-2"
      aria-label={`${plugin.name} settings`}
      // Main validates against configSchema and names the field (spec rule 24).
      noValidate
      onSubmit={(event) => {
        event.preventDefault()
        void save()
      }}
    >
      <div className="overflow-hidden rounded-[8px] border border-edge">
        {plugin.configSchema.map((field, index) => {
          const id = `plugin-${plugin.id}-${field.key}`
          const fieldError = fieldErrors[field.key]
          return (
            <div key={field.key} data-field-key={field.key}>
              <FieldRow
                label={`${field.label}${field.required ? ' *' : ''}`}
                htmlFor={field.type === 'boolean' ? undefined : id}
                description={field.description}
                divided={index > 0}
              >
                {control(field, id, fieldError !== undefined)}
              </FieldRow>
              {fieldError ? (
                <p role="alert" className="px-4 pb-2 text-xs text-error">
                  {fieldError}
                </p>
              ) : null}
              {field.type === 'environment' && environmentError ? (
                <p role="alert" className="px-4 pb-2 text-xs text-error">
                  {environmentError}
                </p>
              ) : null}
              {field.type === 'aiProfile' && aiChoices.error ? (
                <p role="alert" className="px-4 pb-2 text-xs text-error">
                  {aiChoices.error}
                </p>
              ) : null}
            </div>
          )
        })}
      </div>
      <div className="flex items-center gap-3">
        <button type="submit" className={primaryClass} disabled={saving}>
          Save settings
        </button>
        <span className="text-xs">
          {saved && !formError && plugin.status === 'error' && plugin.error ? (
            <span role="status" className="text-ink-secondary">
              Saved. <span className="text-error">{plugin.error}</span>
            </span>
          ) : (
            <SaveStatus saved={saved} error={formError} />
          )}
        </span>
      </div>
    </form>
  )
}
