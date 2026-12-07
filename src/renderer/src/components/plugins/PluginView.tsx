import {
  PLUGIN_STATUS_LABEL,
  type PluginAction,
  type PluginInfo,
  type PluginsApi,
} from '@shared/contracts/plugins-contract'
import { formatErrorMessage } from '@shared/ipc-error'
import { useEffect, useRef, useState } from 'react'
import { Icon } from '../../lib/icons'
import './plugins.css'

/** Spec rule 20: an action error stays next to its target for 10 s. */
export const ACTION_ERROR_MS = 10_000

const ACTION_ICON = {
  play: Icon.run,
  stop: Icon.stop,
  restart: Icon.retry,
  open: Icon.external,
} as const

function actionKey(actionId: string, targetId: string): string {
  return `${actionId}\u0000${targetId}`
}

/**
 * Renders one plugin view (spec rules 17-20): notice, sections, items,
 * status, badge links and actions. All plugin text renders as plain text.
 * Slot containers (title bar popover now, more slots later) reuse it.
 */
export function PluginViewBody({
  plugin,
  api,
  editor,
}: {
  plugin: PluginInfo
  api: PluginsApi
  editor?: React.JSX.Element
}): React.JSX.Element {
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set())
  const [errors, setErrors] = useState<ReadonlyMap<string, string>>(new Map())
  const inFlight = useRef(new Set<string>())
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>())
  const [linkError, setLinkError] = useState<string | null>(null)

  useEffect(() => {
    const pending = timers.current
    return () => {
      for (const timer of pending.values()) clearTimeout(timer)
    }
  }, [])

  const setError = (targetId: string, message: string | null) => {
    const previous = timers.current.get(targetId)
    if (previous) clearTimeout(previous)
    timers.current.delete(targetId)
    setErrors((current) => {
      const next = new Map(current)
      if (message === null) next.delete(targetId)
      else next.set(targetId, message)
      return next
    })
    if (message !== null)
      timers.current.set(
        targetId,
        setTimeout(() => setError(targetId, null), ACTION_ERROR_MS),
      )
  }

  async function invoke(action: PluginAction, targetId: string): Promise<void> {
    const key = actionKey(action.id, targetId)
    // Repeated activation of the same action and target is ignored while it runs.
    if (inFlight.current.has(key)) return
    inFlight.current.add(key)
    setBusy(new Set(inFlight.current))
    try {
      await api.invokeAction(plugin.id, action.id, targetId)
      setError(targetId, null)
    } catch (error) {
      setError(targetId, formatErrorMessage(error, 'The action failed.').slice(0, 200))
    } finally {
      inFlight.current.delete(key)
      setBusy(new Set(inFlight.current))
    }
  }

  async function openLink(href: string): Promise<void> {
    try {
      setLinkError(null)
      await api.openLink(plugin.id, href)
    } catch (error) {
      setLinkError(formatErrorMessage(error, 'Cannot open the link.'))
    }
  }

  function actionButtons(
    actions: PluginAction[] | undefined,
    targetId: string,
    targetTitle: string,
    disabled = false,
  ) {
    if (!actions?.length) return null
    return (
      <span className="plugin-actions">
        {actions.map((action) => {
          const Glyph = action.icon ? ACTION_ICON[action.icon] : null
          const running = busy.has(actionKey(action.id, targetId))
          return (
            <button
              key={action.id}
              type="button"
              className="plugin-action"
              aria-label={`${action.label} ${targetTitle}`}
              aria-busy={running || undefined}
              disabled={running || disabled}
              onClick={() => void invoke(action, targetId)}
            >
              {running ? (
                <Icon.running size={12} aria-hidden className="animate-spin" />
              ) : Glyph ? (
                <Glyph size={12} aria-hidden />
              ) : null}
              <span>{action.label}</span>
            </button>
          )
        })}
      </span>
    )
  }

  const view = plugin.view
  if (!view)
    return (
      <p className="plugin-placeholder" role="status">
        {plugin.error ?? `${PLUGIN_STATUS_LABEL[plugin.status]}...`}
      </p>
    )
  const itemCount = view.sections.reduce((total, section) => total + section.items.length, 0)
  return (
    <div className="plugin-view">
      {view.notice ? (
        <p className={`plugin-notice plugin-tone-${view.notice.tone}`} role="status">
          {view.notice.text}
        </p>
      ) : null}
      {linkError ? (
        <p className="plugin-error" role="alert">
          {linkError}
        </p>
      ) : null}
      {view.sections.map((section) => (
        <section key={section.id} className="plugin-section" aria-label={section.title}>
          <header className="plugin-section-head">
            <h3 title={section.title}>{section.title}</h3>
            {actionButtons(section.actions, section.id, section.title)}
          </header>
          {errors.has(section.id) ? (
            <p className="plugin-error" role="alert">
              {errors.get(section.id)}
            </p>
          ) : null}
          <ul>
            {section.items.map((item) => (
              <li key={item.id} className="plugin-item" aria-busy={item.busy || undefined}>
                <div className="plugin-item-main">
                  <span className="plugin-item-title">{item.title}</span>
                  {item.status ? (
                    <span className={`plugin-status plugin-tone-${item.status.tone}`}>
                      {item.status.label}
                    </span>
                  ) : null}
                  {item.badges?.map((badge) =>
                    badge.href ? (
                      <button
                        key={`${badge.label}-${badge.href}`}
                        type="button"
                        className="plugin-badge plugin-badge-link"
                        title={badge.href}
                        aria-label={`Open ${badge.href}`}
                        onClick={() => void openLink(badge.href as string)}
                      >
                        {badge.label}
                      </button>
                    ) : (
                      <span key={badge.label} className="plugin-badge">
                        {badge.label}
                      </span>
                    ),
                  )}
                </div>
                {item.subtitle ? (
                  <span className="plugin-item-subtitle">{item.subtitle}</span>
                ) : null}
                {actionButtons(item.actions, item.id, item.title, item.busy === true)}
                {errors.has(item.id) ? (
                  <p className="plugin-error" role="alert">
                    {errors.get(item.id)}
                  </p>
                ) : null}
              </li>
            ))}
          </ul>
        </section>
      ))}
      {itemCount === 0 && (!editor || view.emptyText !== undefined) ? (
        <p className="plugin-placeholder">{view.emptyText ?? 'Nothing to show.'}</p>
      ) : null}
      {editor}
    </div>
  )
}
