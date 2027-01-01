import type {
  PluginConfigField,
  PluginConfigInput,
  PluginEnvironmentOption,
  PluginInfo,
  PluginProjectEnablement,
  PluginProjectOverride,
  PluginsApi,
} from '@shared/contracts/plugins-contract'
import { formatErrorMessage, parseAppErrorPayload } from '@shared/ipc-error'
import { useCallback, useContext, useEffect, useState } from 'react'
import { cn } from '../../lib/cn'
import {
  AiProfileSelect,
  type AiProfilesApi,
  aiProfileName,
  useAiProfileChoices,
} from '../settings/AiProfileSelect'
import { MidnightSettings } from '../settings/SettingsIcon'
import {
  FieldRow,
  GroupBox,
  GroupFooter,
  MaskedKeyControl,
  PageIntro,
  primaryClass,
  SaveStatus,
  SectionLabel,
  SettingsGroup,
  SettingsSelect,
  secondaryClass,
  textClass,
} from '../settings/settings-ui'

/** Plugins that offer per-project overrides (spec rule 23). */
export function projectScopedPlugins(plugins: PluginInfo[]): PluginInfo[] {
  return plugins.filter(
    (plugin) =>
      plugin.projectScoped && !['invalid', 'incompatible', 'duplicate'].includes(plugin.status),
  )
}

const INHERIT: PluginProjectOverride = { enabled: 'inherit', config: {}, secretsSet: [] }

/**
 * Project settings `Plugins` page (spec rule 23): per `projectScoped`
 * plugin, enablement `Inherit`, `On` or `Off` and overrides of its
 * `projectOverridable` fields. A cleared override inherits the global value.
 */
export function ProjectPluginsSettings({
  api,
  ai,
  projectId,
  plugins,
}: {
  api: PluginsApi
  /** Lists AI profiles for host API 5 `aiProfile` fields. */
  ai?: AiProfilesApi
  projectId: string
  /** Live plugin list from App (`usePlugins`). */
  plugins: PluginInfo[]
}): React.JSX.Element {
  const midnight = useContext(MidnightSettings)
  const [overrides, setOverrides] = useState<Record<string, PluginProjectOverride> | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [savedId, setSavedId] = useState<string | null>(null)

  const load = useCallback(async (): Promise<void> => {
    try {
      setOverrides(await api.projectOverrides(projectId))
      setLoadError(null)
    } catch (reason) {
      setLoadError(formatErrorMessage(reason, 'Cannot read the project plugin settings.'))
    }
  }, [api, projectId])

  useEffect(() => {
    void load()
  }, [load])

  const scoped = projectScopedPlugins(plugins)
  return (
    <div className="flex max-w-[660px] flex-col gap-7">
      <PageIntro
        title="Plugins"
        description={`Turn plugins on or off for this project and override their project settings. Cleared values use the ${midnight ? 'App Settings' : 'App settings'} value.`}
      />
      {loadError ? (
        <p role="alert" className="text-xs text-error">
          {loadError}
        </p>
      ) : null}
      {scoped.length === 0 ? (
        <p className="text-[13px] text-ink-muted">No plugin offers project settings.</p>
      ) : overrides === null ? null : (
        scoped.map((plugin) => (
          <ProjectPluginForm
            key={`${plugin.id}:${JSON.stringify(overrides[plugin.id] ?? INHERIT)}`}
            api={api}
            ai={ai}
            projectId={projectId}
            plugin={plugin}
            override={overrides[plugin.id] ?? INHERIT}
            saved={savedId === plugin.id}
            onDirty={() => setSavedId((current) => (current === plugin.id ? null : current))}
            onSaved={async () => {
              setSavedId(plugin.id)
              await load()
            }}
          />
        ))
      )}
    </div>
  )
}

type Draft = Record<string, string>

function globalValue(plugin: PluginInfo, field: PluginConfigField): string {
  if (field.type === 'secret') return plugin.secretsSet.includes(field.key) ? 'set' : 'not set'
  const value = plugin.config[field.key] ?? field.default
  if (value === undefined || value === '') return 'not set'
  if (field.type === 'boolean') return value === true ? 'On' : 'Off'
  return String(value)
}

function ProjectPluginForm({
  api,
  ai,
  projectId,
  plugin,
  override,
  saved,
  onDirty,
  onSaved,
}: {
  api: PluginsApi
  ai?: AiProfilesApi
  projectId: string
  plugin: PluginInfo
  override: PluginProjectOverride
  saved: boolean
  /** Any edit or new save attempt: the last `Saved` no longer applies. */
  onDirty: () => void
  onSaved: () => Promise<void>
}): React.JSX.Element {
  const fields = plugin.configSchema.filter((field) => field.projectOverridable === true)
  const midnight = useContext(MidnightSettings)
  const [enabled, setEnabled] = useState<PluginProjectEnablement>(override.enabled)
  const [draft, setDraft] = useState<Draft>(() => {
    const initial: Draft = {}
    for (const field of fields) {
      if (field.type === 'secret') continue
      const value = override.config[field.key]
      initial[field.key] =
        value === undefined ? '' : field.type === 'boolean' ? (value ? 'on' : 'off') : String(value)
    }
    return initial
  })
  const [secrets, setSecrets] = useState<Record<string, string | null>>({})
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({})
  const [formError, setFormError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [environments, setEnvironments] = useState<PluginEnvironmentOption[]>([])
  const needsEnvironments = fields.some((field) => field.type === 'environment')
  const aiChoices = useAiProfileChoices(
    ai,
    fields.some((field) => field.type === 'aiProfile'),
    projectId,
  )

  useEffect(() => {
    if (!needsEnvironments) return
    let alive = true
    api.environmentOptions().then(
      (options) => {
        if (alive) setEnvironments(options)
      },
      (reason: unknown) => {
        if (alive) setFormError(formatErrorMessage(reason, 'Cannot list environments.'))
      },
    )
    return () => {
      alive = false
    }
  }, [api, needsEnvironments])

  function input(): PluginConfigInput {
    const config: PluginConfigInput = {}
    for (const field of fields) {
      if (field.type === 'secret') {
        if (field.key in secrets) config[field.key] = secrets[field.key] || null
        continue
      }
      const value = draft[field.key] ?? ''
      if (value === '') config[field.key] = null
      else if (field.type === 'boolean') config[field.key] = value === 'on'
      else if (field.type === 'number') config[field.key] = Number(value)
      else config[field.key] = value
    }
    return config
  }

  async function save(): Promise<void> {
    setSaving(true)
    onDirty()
    setFieldErrors({})
    setFormError(null)
    try {
      await api.saveProjectOverrides(projectId, plugin.id, { enabled, config: input() })
      // Reloading remounts this form with the saved values.
      await onSaved()
    } catch (reason) {
      const payload = parseAppErrorPayload(reason)
      const message = formatErrorMessage(reason, 'Cannot save the project plugin settings.')
      const nextErrors: Record<string, string> = {}
      if (payload?.data) {
        for (const field of fields) {
          const entry = payload.data[field.key]
          if (entry) nextErrors[field.key] = entry
        }
      }
      if (
        Object.keys(nextErrors).length === 0 &&
        payload?.detail &&
        fields.some((field) => field.key === payload.detail)
      ) {
        nextErrors[payload.detail] = message
      }
      if (Object.keys(nextErrors).length > 0) {
        setFieldErrors(nextErrors)
        const firstField = fields.find((field) => field.key in nextErrors)
        if (firstField)
          document.getElementById(`plugin-project-${plugin.id}-${firstField.key}`)?.focus()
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
    onDirty()
    setSecrets(update)
  }

  const set = (key: string, value: string) => {
    onDirty()
    setDraft((current) => ({ ...current, [key]: value }))
  }
  const inherit = (field: PluginConfigField) => `Inherit (${globalValue(plugin, field)})`

  function control(field: PluginConfigField, id: string, invalid: boolean): React.ReactNode {
    const value = draft[field.key] ?? ''
    switch (field.type) {
      case 'secret': {
        const editing = field.key in secrets
        const stored = override.secretsSet.includes(field.key)
        return (
          <MaskedKeyControl
            masked={!editing ? (stored ? 'set' : inherit(field)) : null}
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
      case 'aiProfile': {
        // An empty override uses the global value, then rule 15 from step 3
        // (ai-profiles rule 20): the project default, then the app default.
        const choices = aiChoices.choices
        const profiles = choices?.profiles ?? []
        const global = plugin.config[field.key]
        const inherited =
          typeof global === 'string' && global !== ''
            ? global
            : (choices?.project?.defaultProfileId ?? choices?.app.defaultProfileId ?? null)
        return (
          <AiProfileSelect
            id={id}
            value={value === '' ? null : value}
            profiles={profiles}
            emptyLabel={`Use default (${aiProfileName(profiles, inherited)})`}
            disabled={choices === null}
            invalid={invalid}
            onChange={(next) => set(field.key, next ?? '')}
          />
        )
      }
      case 'boolean':
      case 'choice':
      case 'environment': {
        const options: Array<{ value: string; label: string }> =
          field.type === 'boolean'
            ? [
                { value: 'on', label: 'On' },
                { value: 'off', label: 'Off' },
              ]
            : field.type === 'choice'
              ? (field.choices ?? []).map((choice) => ({ value: choice, label: choice }))
              : environments
        const missing = value !== '' && !options.some((option) => option.value === value)
        return (
          <SettingsSelect
            id={id}
            value={value}
            invalid={invalid}
            onChange={(next) => set(field.key, next)}
          >
            <option value="">{inherit(field)}</option>
            {options.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
            {missing ? <option value={value}>{`${value} (Not installed)`}</option> : null}
          </SettingsSelect>
        )
      }
      case 'file':
        return (
          <div className="flex w-full items-center gap-2">
            <input
              id={id}
              type="text"
              maxLength={4096}
              value={value}
              placeholder={inherit(field)}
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
      default:
        return (
          <input
            id={id}
            type={field.type === 'number' ? 'number' : 'text'}
            min={field.min}
            max={field.max}
            step={field.type === 'number' ? (field.step ?? 'any') : undefined}
            maxLength={field.maxLength}
            value={value}
            placeholder={inherit(field)}
            aria-invalid={invalid || undefined}
            onChange={(event) => set(field.key, event.target.value)}
            className={cn(textClass, invalid && 'border-error')}
          />
        )
    }
  }

  const enabledId = `plugin-project-${plugin.id}-enabled`
  const submit = (
    <button type="submit" className={primaryClass} disabled={saving}>
      Save project settings
    </button>
  )
  const status = <SaveStatus saved={saved} error={formError} />
  return (
    <SettingsGroup label={plugin.name}>
      <SectionLabel title={plugin.name} />
      <form
        aria-label={`${plugin.name} project settings`}
        data-plugin-id={plugin.id}
        className="flex flex-col gap-2"
        noValidate
        onSubmit={(event) => {
          event.preventDefault()
          void save()
        }}
      >
        <GroupBox>
          <FieldRow
            label="Enabled in this project"
            htmlFor={enabledId}
            description="Off hides the plugin's views while this project is selected. The plugin keeps running."
          >
            <SettingsSelect
              id={enabledId}
              value={enabled}
              onChange={(next) => {
                onDirty()
                setEnabled(next as PluginProjectEnablement)
              }}
            >
              <option value="inherit">{`Inherit (${plugin.enabled ? 'On' : 'Off'})`}</option>
              <option value="on">On</option>
              <option value="off">Off</option>
            </SettingsSelect>
          </FieldRow>
          {fields.map((field) => {
            const id = `plugin-project-${plugin.id}-${field.key}`
            const fieldError = fieldErrors[field.key]
            return (
              <div key={field.key}>
                <FieldRow label={field.label} htmlFor={id} description={field.description} divided>
                  {control(field, id, fieldError !== undefined)}
                </FieldRow>
                {fieldError ? (
                  <p role="alert" className="px-4 pb-2 text-xs text-error">
                    {fieldError}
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
          {midnight && <GroupFooter status={status}>{submit}</GroupFooter>}
        </GroupBox>
        {!midnight && (
          <div className="flex items-center gap-3">
            {submit}
            <span className="text-xs">{status}</span>
          </div>
        )}
      </form>
    </SettingsGroup>
  )
}
