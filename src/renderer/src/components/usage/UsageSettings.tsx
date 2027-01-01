import type {
  UsageSettings as Settings,
  UsageAdapter,
  UsageConnection,
  UsageSnapshot,
} from '@shared/contracts/usage-contract'
import { SUBSCRIPTION_FIELD } from '@shared/contracts/usage-quota-provider'
import type { AppApi } from '@shared/ipc-contract'
import { formatErrorMessage } from '@shared/ipc-error'
import { type ReactNode, useContext, useEffect, useState } from 'react'
import { cn } from '../../lib/cn'
import { Icon } from '../../lib/icons'
import { MidnightSettings, SettingsIcon } from '../settings/SettingsIcon'
import {
  GroupBox,
  GroupFooter,
  monoClass,
  PageIntro,
  primaryClass,
  quietClass,
  SaveStatus,
  SettingsGroup,
  SettingsSwitch,
  StackedRow,
  secondaryClass,
} from '../settings/settings-ui'
import { UsageAccountEditor } from './UsageAccountEditor'
import { UsageSourcePicker } from './UsageSourcePicker'

type View =
  | { kind: 'list' }
  | { kind: 'pick' }
  | { kind: 'edit'; connection: UsageConnection; isNew: boolean }

/** Where an adapter comes from (spec rule 26). */
function origin(adapter: UsageAdapter): string {
  return adapter.bundled ? 'Shipped' : 'Added by you'
}

function age(ms: number): string {
  const minutes = Math.floor(Math.max(0, ms) / 60_000)
  return minutes < 60 ? `${minutes}m ago` : `${Math.floor(minutes / 60)}h ${minutes % 60}m ago`
}

function limitCount(c: UsageConnection, snapshot: UsageSnapshot | null): string {
  const subscription = snapshot?.connections.find((s) => s.connection.id === c.id)?.subscription
  if (!subscription) return 'No limits yet'
  const count = subscription.metrics.length
  return `${count} ${count === 1 ? 'limit' : 'limits'}`
}

/** Textual source status for the list (spec rule 21). */
function status(c: UsageConnection, snapshot: UsageSnapshot | null, now: number): string {
  if (!c.enabled) return 'Disabled'
  const source = snapshot?.connections.find((s) => s.connection.id === c.id)
  if (source?.error) return source.error.message
  const metrics = source?.subscription?.metrics ?? []
  if (metrics.length === 0) return 'No reading yet'
  const observed = metrics
    .map((m) => (m.observedAt ? Date.parse(m.observedAt) : null))
    .filter((t): t is number => t !== null)
  return observed.length
    ? `Last reading ${age(now - Math.max(...observed))}`
    : 'Last reading, age unknown'
}

function UsageDisclosure({
  id,
  label,
  status,
  children,
}: {
  id: string
  label: string
  status?: ReactNode
  children: ReactNode
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  return (
    <SettingsGroup label={label}>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        aria-labelledby={`${id}-label`}
        aria-describedby={status ? `${id}-status` : undefined}
        className="flex min-h-8 w-full flex-wrap items-center gap-x-2 gap-y-1 text-left"
        onClick={() => setOpen(!open)}
      >
        <SettingsIcon
          icon={Icon.chevronRight}
          size={14}
          className={cn('shrink-0 text-ink-muted transition-transform', open && 'rotate-90')}
        />
        <span
          id={`${id}-label`}
          className="text-xs font-semibold tracking-[0.08em] text-ink-muted uppercase"
        >
          {label}
        </span>
        {status ? (
          <span id={`${id}-status`} className="flex flex-wrap gap-2">
            {status}
          </span>
        ) : null}
      </button>
      <div id={id} hidden={!open}>
        {open ? children : null}
      </div>
    </SettingsGroup>
  )
}

export function UsageSettings({
  app,
  onSaved,
  onOpenPlugins,
}: {
  app: AppApi
  onSaved?(): void
  onOpenPlugins(): void
}): React.JSX.Element {
  const midnight = useContext(MidnightSettings)
  const [settings, setSettings] = useState<Settings | null>(null),
    [adapters, setAdapters] = useState<UsageAdapter[]>([]),
    [snapshot, setSnapshot] = useState<UsageSnapshot | null>(null),
    [enabled, setEnabled] = useState(false),
    [view, setView] = useState<View>({ kind: 'list' }),
    [removing, setRemoving] = useState<string | null>(null),
    [exportDraft, setExportDraft] = useState<Settings['export'] | null>(null),
    [exportSaved, setExportSaved] = useState(false),
    [exportError, setExportError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false),
    [error, setError] = useState<string | null>(null),
    [notice, setNotice] = useState<string | null>(null)
  useEffect(() => {
    let alive = true
    void Promise.all([
      app.usage.getSettings(),
      app.usage.listAdapters(),
      app.usage.getEnabled(),
      app.usage.read(),
    ])
      .then(([s, a, on, snap]) => {
        if (alive) {
          setEnabled(on)
          setSettings(s)
          setExportDraft(s.export)
          setAdapters(a)
          setSnapshot(snap)
        }
      })
      .catch((e) => {
        if (alive) setError(formatErrorMessage(e))
      })
    return () => {
      alive = false
    }
  }, [app])
  function clearFeedback(): void {
    setError(null)
    setNotice(null)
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
  function changeExport(next: Settings['export']): void {
    setExportDraft(next)
    setExportSaved(false)
    setExportError(null)
  }
  async function saveExport(current: Settings, next: Settings['export']): Promise<void> {
    setExportSaved(false)
    setExportError(null)
    await action(async () => {
      try {
        const saved = await store({ ...current, export: next })
        setExportDraft(saved.export)
        setExportSaved(true)
      } catch (e) {
        setExportError(formatErrorMessage(e))
      }
    })
  }
  /** Store a whole settings value built from the stored one (spec rules 23, 27). */
  async function store(next: Settings, message: string | null = null): Promise<Settings> {
    const saved = await app.usage.saveSettings(next)
    setSettings(saved)
    setAdapters(await app.usage.listAdapters())
    setSnapshot(await app.usage.read())
    setNotice(message)
    onSaved?.()
    return saved
  }
  if (!settings || !exportDraft)
    return <p role={error ? 'alert' : 'status'}>{error ?? 'Loading usage settings...'}</p>
  const s = settings
  const usable = adapters.filter((a) => !a.error)
  const byOrigin = [...adapters.filter((a) => a.bundled), ...adapters.filter((a) => !a.bundled)]
  const now = Date.now()

  let sources: React.JSX.Element | null
  if (view.kind === 'edit') {
    const adapter = usable.find((a) => a.id === view.connection.adapterId)
    sources = (
      <UsageAccountEditor
        app={app}
        adapter={adapter}
        initial={view.connection}
        isNew={view.isNew}
        switchOn={enabled}
        onCancel={() => setView({ kind: 'list' })}
        onBack={view.isNew ? () => setView({ kind: 'pick' }) : undefined}
        onSave={async (c) => {
          const connections = view.isNew
            ? [...s.connections, c]
            : s.connections.map((x) => (x.id === c.id ? c : x))
          const saved = await app.usage.saveSettings({ ...s, connections })
          setSettings(saved)
          try {
            setSnapshot(await app.usage.read())
          } catch (e) {
            setSnapshot(
              (previous) =>
                previous && {
                  ...previous,
                  connections: previous.connections.filter(
                    (source) => source.connection.id !== c.id,
                  ),
                },
            )
            setError(formatErrorMessage(e))
          }
          setView({ kind: 'list' })
          setNotice(`Source saved: ${c.label}`)
          onSaved?.()
        }}
      />
    )
  } else if (view.kind === 'pick') {
    sources = (
      <UsageSourcePicker
        adapters={usable}
        onCancel={() => setView({ kind: 'list' })}
        onPick={({ adapter, label, subscription }) =>
          setView({
            kind: 'edit',
            isNew: true,
            connection: {
              id: crypto.randomUUID(),
              label,
              serviceId: '',
              adapterId: adapter.id,
              enabled: true,
              config: subscription ? { [SUBSCRIPTION_FIELD]: subscription } : {},
            },
          })
        }
      />
    )
  } else {
    sources =
      s.connections.length > 0 ? (
        <ul
          className="overflow-hidden rounded-[10px] border border-edge bg-group"
          aria-label="Sources"
        >
          {s.connections.map((c) => {
            const sourceStatus = status(c, snapshot, now)
            const fresh = sourceStatus.startsWith('Last reading')
            return (
              <li
                key={c.id}
                className="flex items-center gap-3 border-t border-edge px-4 py-3 first:border-t-0"
              >
                <span
                  aria-hidden
                  className="flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-[6px] bg-button font-mono text-[10px] font-bold text-ink"
                >
                  {c.label.slice(0, 1).toUpperCase()}
                </span>
                <span
                  aria-hidden
                  className={cn(
                    'h-2 w-2 shrink-0 rounded-full',
                    fresh
                      ? 'bg-success'
                      : sourceStatus === 'No reading yet' || sourceStatus === 'Disabled'
                        ? 'bg-ink-muted'
                        : 'bg-error',
                  )}
                />
                <span className="min-w-0 flex-1">
                  <span className="block text-[13px] font-medium text-ink">{c.label}</span>
                  <span className="block text-xs text-ink-secondary">
                    {adapters.find((a) => a.id === c.adapterId)?.name ?? c.adapterId}
                  </span>
                  <span className="text-xs text-ink-secondary">{limitCount(c, snapshot)}</span>
                  <span className="ml-2 text-xs text-ink-muted">{sourceStatus}</span>
                </span>
                <span className="flex gap-1">
                  {removing === c.id ? (
                    <>
                      <button
                        type="button"
                        disabled={busy}
                        className={cn(quietClass, 'text-error')}
                        onClick={() =>
                          void action(async () => {
                            await store(
                              { ...s, connections: s.connections.filter((x) => x.id !== c.id) },
                              `Source removed: ${c.label}`,
                            )
                            setRemoving(null)
                          })
                        }
                      >
                        Confirm remove {c.label}
                      </button>
                      <button
                        type="button"
                        className={quietClass}
                        onClick={() => setRemoving(null)}
                      >
                        Keep
                      </button>
                    </>
                  ) : (
                    <>
                      <button
                        type="button"
                        aria-label={`Edit ${c.label}`}
                        disabled={busy}
                        className={quietClass}
                        onClick={() => {
                          clearFeedback()
                          setRemoving(null)
                          setView({ kind: 'edit', isNew: false, connection: c })
                        }}
                      >
                        <SettingsIcon icon={Icon.edit} size={13} />
                        Edit
                      </button>
                      <button
                        type="button"
                        aria-label={`Remove ${c.label}`}
                        className={cn(quietClass, 'text-error')}
                        onClick={() => {
                          clearFeedback()
                          setRemoving(c.id)
                        }}
                      >
                        <SettingsIcon icon={Icon.trash} size={13} />
                        Remove
                      </button>
                    </>
                  )}
                </span>
              </li>
            )
          })}
        </ul>
      ) : null
  }

  const writeOn = exportDraft.enabled
  const exportWriteError = s.export.enabled ? snapshot?.exportError : null
  return (
    <div className="nk-usage-page flex max-w-[660px] flex-col gap-7 text-sm">
      <PageIntro
        title="Usage"
        description="Quota in the title bar, the sources that feed it, and an optional JSON export."
      />
      <SettingsGroup label="Quota">
        <h3 className="nk-settings-help nk-quota-title hidden text-xs font-semibold uppercase">
          Quota
        </h3>
        <GroupBox>
          <SettingsSwitch
            id="usage-show-quota"
            label="Show usage quota"
            description="Off hides the title-bar button and stops every usage read, adapter process and export. Sources, the pin and cached values are kept."
            checked={enabled}
            disabled={busy}
            onChange={(next) => {
              void action(async () => {
                setEnabled(await app.usage.setEnabled(next))
                onSaved?.()
                setSnapshot(await app.usage.read())
              })
            }}
          />
        </GroupBox>
      </SettingsGroup>
      <section className="flex flex-col gap-2.5" aria-labelledby="usage-sources">
        <div className="flex items-center gap-3">
          <h3
            id="usage-sources"
            className="nk-settings-help m-0 flex-1 text-xs font-semibold tracking-[0.08em] text-ink-muted uppercase"
          >
            Sources
          </h3>
          {view.kind === 'list' ? (
            <button
              type="button"
              disabled={busy || usable.length === 0}
              className={cn(secondaryClass, 'gap-1.5')}
              onClick={() => {
                clearFeedback()
                setRemoving(null)
                setView({ kind: 'pick' })
              }}
            >
              <SettingsIcon icon={Icon.plus} size={14} />
              Add source
            </button>
          ) : null}
        </div>
        <p className="nk-usage-description text-[13px] text-ink-muted">
          Each source reads quota limits through an adapter and shows them in the title bar. One
          source can report one account or, like a hub, several subscriptions.
        </p>
        {sources}
        {view.kind === 'list' && s.connections.length === 0 && usable.length > 0 ? (
          <p className="nk-usage-empty hidden text-xs text-ink-muted">No sources yet.</p>
        ) : null}
        {view.kind === 'list' && usable.length === 0 ? (
          <p className="text-xs text-ink-muted">No usage adapters available.</p>
        ) : null}
        {error ? (
          <p role="alert" className="text-xs text-error">
            {error}
          </p>
        ) : null}
        {notice ? (
          <p role="status" className="text-xs text-success">
            {notice}
          </p>
        ) : null}
      </section>
      {view.kind === 'list' ? (
        <>
          <UsageDisclosure
            id="usage-export"
            label="JSON export"
            status={
              <>
                <span className="text-xs text-ink-secondary">
                  {s.export.enabled ? 'On' : 'Off'}
                </span>
                {exportError || exportWriteError ? (
                  <span className="text-xs text-error">
                    {exportError ? 'Save failed' : 'Write failed'}
                  </span>
                ) : null}
              </>
            }
          >
            <p className="mb-2.5 text-xs text-ink-muted">
              NeKode writes usage limits to a local JSON file that other programs, such as
              dashboards or sync scripts, can read. It contains no secrets. Use a separate file from
              every input. Turning this off keeps the last file.
            </p>
            <GroupBox>
              <SettingsSwitch
                id="usage-export-write"
                label="Write usage to a JSON file"
                checked={writeOn}
                disabled={busy}
                onChange={(next) => changeExport({ ...exportDraft, enabled: next })}
              />
              <StackedRow
                label="Output file"
                htmlFor="usage-export-path"
                divided
                dimmed={!writeOn && !midnight}
              >
                <div className="flex gap-2">
                  <input
                    id="usage-export-path"
                    aria-label="Usage export output file"
                    aria-describedby={exportError ? 'usage-export-path-error' : undefined}
                    aria-invalid={exportError !== null}
                    disabled={!writeOn || busy}
                    className={cn(monoClass, exportError !== null && 'border-error')}
                    value={exportDraft.path ?? ''}
                    onChange={(e) => changeExport({ ...exportDraft, path: e.target.value || null })}
                  />
                  <button
                    type="button"
                    disabled={busy}
                    aria-label="Choose output file"
                    className={secondaryClass}
                    onClick={() =>
                      void action(async () => {
                        const path = await app.usage.pickFile(true)
                        if (path) changeExport({ ...exportDraft, path })
                      })
                    }
                  >
                    Choose
                  </button>
                </div>
                {exportError ? (
                  <p id="usage-export-path-error" role="alert" className="mt-1 text-xs text-error">
                    {exportError}
                  </p>
                ) : null}
              </StackedRow>
              <SettingsSwitch
                id="usage-export-replace"
                label="Replace an existing file at the selected output"
                checked={exportDraft.replaceExisting === true}
                disabled={!writeOn || busy}
                divided
                onChange={(next) => changeExport({ ...exportDraft, replaceExisting: next })}
              />
              <GroupFooter status={<SaveStatus saved={exportSaved} error={null} />}>
                <button
                  type="button"
                  disabled={busy}
                  aria-label="Save export settings"
                  className={primaryClass}
                  onClick={() => void saveExport(s, exportDraft)}
                >
                  Save
                </button>
              </GroupFooter>
            </GroupBox>
            {exportWriteError ? (
              <p role="alert" className="mt-2 text-xs text-error">
                {exportWriteError}
              </p>
            ) : null}
          </UsageDisclosure>
          <UsageDisclosure id="usage-adapters" label="Adapters">
            <GroupBox>
              <p className="px-4 py-3 text-xs text-ink-muted">
                Adapters are usage plugins. Enable a plugin before its sources can read. Plugins are
                trusted executables that run with your permissions. To add your own, install a
                plugin that declares the usage capability. A plugin with a shipped plugin's id
                replaces it. Reopen settings to list it.
              </p>
              {byOrigin.length ? (
                <ul className="border-t border-edge" aria-label="Usage adapters">
                  {byOrigin.map((a) => (
                    <li
                      key={`${a.id}:${a.directory ?? ''}`}
                      className="flex flex-col gap-1.5 border-t border-edge px-4 py-3 text-xs first:border-t-0"
                    >
                      <span className="flex flex-wrap items-center gap-2">
                        <span className="text-[13px] font-medium text-ink">{a.name}</span>
                        <span className="rounded-[5px] border border-edge bg-button px-1.5 font-mono text-[11px]">
                          {a.id}
                        </span>
                        <span>{origin(a)}</span>
                        <span>{a.enabled ? 'Enabled' : 'Disabled'}</span>
                        <span>{a.running ? 'Running' : 'Not running'}</span>
                      </span>
                      <span>
                        {a.sourceKind}; {a.capabilities.join(', ')}
                      </span>
                      <span className="break-all font-mono">
                        Executable: {a.invocation.command} {a.invocation.args.join(' ')}
                      </span>
                      {a.directory ? <span className="block break-all">{a.directory}</span> : null}
                      {a.error ? <span className="block text-error">{a.error}</span> : null}
                    </li>
                  ))}
                </ul>
              ) : null}
              <GroupFooter>
                <button
                  type="button"
                  className={secondaryClass}
                  onClick={onOpenPlugins}
                  disabled={busy}
                >
                  Open Plugins settings
                </button>
              </GroupFooter>
            </GroupBox>
          </UsageDisclosure>
        </>
      ) : null}
    </div>
  )
}
