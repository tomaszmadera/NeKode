import {
  USAGE_REMOVED_ADAPTER_IDS,
  USAGE_REMOVED_ADAPTER_MESSAGE,
  type UsageAdapter,
  type UsageConnection,
} from '@shared/contracts/usage-contract'
import {
  GO_KEY_FIELD,
  GO_SUBSCRIPTION,
  SUBSCRIPTION_FIELD,
} from '@shared/contracts/usage-quota-provider'
import type { AppApi } from '@shared/ipc-contract'
import { formatErrorMessage } from '@shared/ipc-error'
import { useCallback, useState } from 'react'
import { cn } from '../../lib/cn'
import {
  focusRing,
  primaryClass,
  quietClass,
  secondaryClass,
  selectClass,
  textClass,
} from '../settings/settings-ui'
import { bundledServices } from './UsageSourcePicker'

/** One source with one adapter (usage-quota spec rule 23). */
export function UsageAccountEditor({
  app,
  adapter,
  initial,
  isNew,
  switchOn,
  onSave,
  onCancel,
  onBack,
}: {
  app: AppApi
  adapter: UsageAdapter | undefined
  initial: UsageConnection
  isNew: boolean
  switchOn: boolean
  onSave(connection: UsageConnection): Promise<void>
  onCancel(): void
  onBack?(): void
}): React.JSX.Element {
  const [c, setC] = useState<UsageConnection>(initial)
  const [busy, setBusy] = useState(false),
    [error, setError] = useState<string | null>(null),
    [notice, setNotice] = useState<string | null>(null)
  const [choosingSubscription, setChoosingSubscription] = useState(false)
  const focusName = useCallback((input: HTMLInputElement | null) => input?.focus(), [])
  const services = bundledServices(adapter)
  const selected = services.find((service) => service.subscription === c.config[SUBSCRIPTION_FIELD])
  const go = selected?.subscription === GO_SUBSCRIPTION
  const storedGoKey =
    initial.config[SUBSCRIPTION_FIELD] === GO_SUBSCRIPTION &&
    initial.secretKeys?.includes(GO_KEY_FIELD)
  const goKeyAvailable =
    c.config[GO_KEY_FIELD] === undefined ? storedGoKey : !!c.config[GO_KEY_FIELD]
  const canSave = !busy && (!services.length || !!selected)
  /** Default source name when Name is left blank (settings-usage.name). */
  function defaultSourceName(): string {
    if (selected) return selected.subscription
    if (adapter) {
      const rawSubs = c.config.subscriptions
      if (typeof rawSubs === 'string') {
        const items = rawSubs
          .split(',')
          .map((item) => item.trim())
          .filter(Boolean)
        if (items.length === 1) return items[0]
      }
      return adapter.name
    }
    return initial.label
  }
  const testHint = !switchOn
    ? 'Turn on Usage Quota in Plugins to test sources.'
    : !adapter?.enabled || !c.enabled || !initial.enabled
      ? 'Enable the adapter and save the enabled source before testing.'
      : go && !goKeyAvailable
        ? 'Enter an OpenCode Go API key to test this source.'
        : services.length && !selected
          ? 'Choose a subscription to test this source.'
          : null

  function clearFeedback(): void {
    setError(null)
    setNotice(null)
  }
  function config(key: string, value: string | boolean | undefined): void {
    setC((x) => {
      const next = { ...x.config }
      if (value === undefined) delete next[key]
      else next[key] = value
      return { ...x, config: next }
    })
    clearFeedback()
  }
  function selectSubscription(value: string): void {
    setC((previous) => {
      const next: UsageConnection['config'] = { ...previous.config, [SUBSCRIPTION_FIELD]: value }
      if (value !== GO_SUBSCRIPTION && next[GO_KEY_FIELD] !== '') delete next[GO_KEY_FIELD]
      return { ...previous, config: next }
    })
    clearFeedback()
  }
  function sourceForOperation(): UsageConnection {
    const label = c.label.trim() || defaultSourceName()
    if (!services.length || go) return { ...c, label }
    const config = { ...c.config }
    delete config[GO_KEY_FIELD]
    const secretKeys = c.secretKeys?.filter((key) => key !== GO_KEY_FIELD)
    return { ...c, label, config, secretKeys }
  }
  async function action(operation: () => Promise<void>): Promise<void> {
    setBusy(true)
    clearFeedback()
    try {
      await operation()
    } catch (e) {
      setError(formatErrorMessage(e))
    } finally {
      setBusy(false)
    }
  }
  if (!adapter)
    return (
      <div className="space-y-2 rounded border border-edge p-3">
        <p role="alert" className="text-error">
          {USAGE_REMOVED_ADAPTER_IDS.includes(initial.adapterId)
            ? USAGE_REMOVED_ADAPTER_MESSAGE
            : `The adapter of this source (${initial.adapterId}) is unavailable. Remove the source or restore its adapter.`}
        </p>
        <button type="button" className={secondaryClass} onClick={onCancel}>
          Back
        </button>
      </div>
    )
  return (
    <form
      className="space-y-3 rounded-[10px] border border-edge bg-group p-4"
      aria-label={`${isNew ? 'New' : 'Edit'} ${selected?.label ?? adapter.name} source`}
      onSubmit={(e) => {
        e.preventDefault()
        if (canSave) void action(() => onSave(sourceForOperation()))
      }}
    >
      <div>
        <h3 className="font-semibold">
          {isNew ? `New ${selected?.label ?? adapter.name} source` : `Edit ${initial.label}`}
        </h3>
        <p className="text-xs text-ink-secondary">
          {selected ? `${selected.method} · ${adapter.name}` : `Connection method: ${adapter.name}`}
        </p>
      </div>
      {services.length && !isNew ? (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-xs text-ink-secondary">
              Subscription: {selected?.label ?? 'Choose a supported subscription'}
            </p>
            <button
              type="button"
              className={quietClass}
              aria-expanded={choosingSubscription || !selected}
              aria-controls="usage-subscription-options"
              disabled={busy || !selected}
              onClick={() => setChoosingSubscription(!choosingSubscription)}
            >
              Change subscription
            </button>
          </div>
          <fieldset id="usage-subscription-options" hidden={!choosingSubscription && !!selected}>
            <legend className="sr-only">Subscription</legend>
            <div className="flex flex-wrap gap-2">
              {services.map((service) => (
                <label key={service.id} className="cursor-pointer">
                  <input
                    type="radio"
                    name="usage-subscription"
                    className="peer sr-only"
                    checked={selected?.id === service.id}
                    disabled={busy}
                    onChange={() => selectSubscription(service.subscription)}
                  />
                  <span className="block rounded-[8px] border border-edge bg-button px-3 py-2 text-ink hover:bg-highlight peer-checked:border-accent peer-checked:bg-highlight peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-accent">
                    {service.label}
                  </span>
                </label>
              ))}
            </div>
          </fieldset>
        </div>
      ) : null}
      <label className="block space-y-1">
        <span className="text-[13px] font-medium">Name</span>
        <input
          ref={focusName}
          className={textClass}
          placeholder={defaultSourceName()}
          value={c.label}
          disabled={busy}
          onChange={(e) => {
            setC({ ...c, label: e.target.value })
            clearFeedback()
          }}
        />
      </label>
      {adapter.enabled ? null : (
        // usage-quota spec NEKODE-211 P3: the source can be saved; reads wait for the plugin.
        <p className="text-xs text-ink-secondary">Enable it in Settings &gt; Plugins.</p>
      )}
      {selected ? (
        <div className="space-y-1 text-xs text-ink-secondary">
          <p>{selected.setup}</p>
          <p>{selected.warning}</p>
        </div>
      ) : !services.length && adapter.description ? (
        <p className="text-xs text-ink-secondary">{adapter.description}</p>
      ) : null}
      {!services.length && adapter.experimental ? (
        <p className="text-xs text-ink-secondary">
          This connection method is experimental and may change.
        </p>
      ) : null}
      {storedGoKey && !go ? (
        <p className="text-xs text-ink-secondary">
          Saving this subscription will remove the stored OpenCode Go key.
        </p>
      ) : null}
      {adapter.configSchema
        .filter((f) => !services.length || (go && f.key === GO_KEY_FIELD))
        .map((f) => {
          const id = `usage-field-${f.key}`,
            help = f.description ? `${id}-help` : undefined
          const stored =
            initial.secretKeys?.includes(f.key) &&
            (f.key !== GO_KEY_FIELD || !services.length || storedGoKey)
          const clearing = stored && c.config[f.key] === ''
          return (
            <div key={f.key} className="space-y-1">
              <label className="block text-[13px] font-medium" htmlFor={id}>
                {f.label}
              </label>
              {f.type === 'boolean' ? (
                <input
                  id={id}
                  type="checkbox"
                  className={cn('accent-accent', focusRing)}
                  disabled={busy}
                  aria-describedby={help}
                  checked={c.config[f.key] === true}
                  onChange={(e) => config(f.key, e.target.checked)}
                />
              ) : f.type === 'choice' ? (
                <select
                  id={id}
                  aria-describedby={help}
                  className={cn(selectClass, 'appearance-auto pr-2 scheme-dark')}
                  disabled={busy}
                  value={String(c.config[f.key] ?? '')}
                  onChange={(e) => config(f.key, e.target.value)}
                >
                  <option value="">Choose</option>
                  {f.choices?.map((choice) => (
                    <option className="bg-button text-ink" key={choice}>
                      {choice}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  id={id}
                  type={f.type === 'secret' ? 'password' : 'text'}
                  aria-describedby={help}
                  autoComplete="off"
                  disabled={busy}
                  className={textClass}
                  placeholder={
                    stored && !clearing ? 'Secret stored. Leave blank to keep.' : undefined
                  }
                  value={String(c.config[f.key] ?? '')}
                  onChange={(e) =>
                    config(
                      f.key,
                      e.target.value || f.type !== 'secret' ? e.target.value : undefined,
                    )
                  }
                />
              )}
              {f.description ? (
                <p id={help} className="text-xs text-ink-muted">
                  {services.length && f.key === GO_KEY_FIELD
                    ? 'The key is stored with this source.'
                    : f.description}
                </p>
              ) : null}
              {f.type === 'file' ? (
                <button
                  type="button"
                  disabled={busy}
                  className={secondaryClass}
                  onClick={() =>
                    void action(async () => {
                      const path = await app.usage.pickFile(false)
                      if (path) config(f.key, path)
                    })
                  }
                >
                  Choose JSON file
                </button>
              ) : null}
              {f.type === 'secret' && stored && !clearing ? (
                <button
                  type="button"
                  className={quietClass}
                  disabled={busy}
                  onClick={() => config(f.key, '')}
                >
                  Clear stored {f.label}
                </button>
              ) : null}
              {clearing ? (
                <p role="status" className="text-xs text-ink-secondary">
                  The stored key will be removed when you save.
                </p>
              ) : null}
            </div>
          )
        })}
      <label className="flex items-center gap-2">
        <input
          type="checkbox"
          className={cn('accent-accent', focusRing)}
          checked={c.enabled}
          disabled={busy}
          onChange={(e) => {
            setC({ ...c, enabled: e.target.checked })
            clearFeedback()
          }}
        />
        Enabled
      </label>
      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          disabled={busy || !!testHint}
          className={secondaryClass}
          aria-describedby={testHint ? 'usage-test-hint' : undefined}
          onClick={() =>
            void action(async () => {
              const target = sourceForOperation()
              await app.usage.test(target)
              setNotice(`Test succeeded: ${target.label}`)
            })
          }
        >
          Test
        </button>
        <button type="submit" disabled={!canSave} className={primaryClass}>
          {busy ? 'Working...' : 'Save'}
        </button>
        <button type="button" disabled={busy} className={secondaryClass} onClick={onCancel}>
          Cancel
        </button>
        {onBack ? (
          <button type="button" disabled={busy} className={quietClass} onClick={onBack}>
            Back to services
          </button>
        ) : null}
      </div>
      {testHint ? (
        <p id="usage-test-hint" className="text-xs text-ink-secondary">
          {testHint}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="text-error">
          {error}
        </p>
      ) : null}
      {notice ? <p role="status">{notice}</p> : null}
    </form>
  )
}
