import {
  PLUGIN_STATUS_LABEL,
  type PluginAction,
  type PluginInfo,
  type PluginsApi,
} from '@shared/contracts/plugins-contract'
import { formatErrorMessage } from '@shared/ipc-error'
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { Icon, type LucideIcon } from '../../lib/icons'
import { TaskIcon } from '../kanban/TaskIcon'
import './plugins.css'

/** An error or a warning: the icon stands on the first line of the text. */
function AlertText({
  text,
  icon = Icon.fail,
}: {
  text: string
  icon?: LucideIcon
}): React.JSX.Element {
  return (
    <span className="plugin-alert">
      <TaskIcon icon={icon} size={14} />
      <span>{text}</span>
    </span>
  )
}

/** Spec rule 20: an action error stays next to its target for 10 s. */
export const ACTION_ERROR_MS = 10_000

const ACTION_ICON = {
  play: Icon.run,
  stop: Icon.stop,
  restart: Icon.retry,
  open: Icon.external,
} as const

function actionKey(pluginId: string, targetId: string, actionId: string): string {
  return `${pluginId}\u0000${targetId}\u0000${actionId}`
}

function targetKey(pluginId: string, targetId: string): string {
  return `${pluginId}\u0000${targetId}`
}

// Shared action state across all mounted slots of a plugin (plugin-view.shared,
// plugin-view.closed): survives popover close or panel collapse.
const inFlightActions = new Set<string>()
const targetErrors = new Map<string, string>()
const errorTimers = new Map<string, ReturnType<typeof setTimeout>>()
const storeListeners = new Set<() => void>()
let storeVersion = 0

function notifyStore(): void {
  storeVersion += 1
  for (const listener of storeListeners) listener()
}

function subscribeStore(listener: () => void): () => void {
  storeListeners.add(listener)
  return () => {
    storeListeners.delete(listener)
  }
}

function getStoreVersion(): number {
  return storeVersion
}

function setTargetError(pluginId: string, targetId: string, message: string | null): void {
  const key = targetKey(pluginId, targetId)
  const previous = errorTimers.get(key)
  if (previous) clearTimeout(previous)
  errorTimers.delete(key)
  if (message === null) targetErrors.delete(key)
  else {
    targetErrors.set(key, message)
    errorTimers.set(
      key,
      setTimeout(() => {
        setTargetError(pluginId, targetId, null)
      }, ACTION_ERROR_MS),
    )
  }
  notifyStore()
}

function hasBusyTarget(pluginId: string, targetId: string): boolean {
  const prefix = `${pluginId}\u0000${targetId}\u0000`
  for (const key of inFlightActions) if (key.startsWith(prefix)) return true
  return false
}

/** Clears shared in-flight actions, errors and timers (for test isolation). */
export function resetPluginViewActionState(): void {
  for (const timer of errorTimers.values()) clearTimeout(timer)
  errorTimers.clear()
  inFlightActions.clear()
  targetErrors.clear()
  notifyStore()
}

interface FocusedAction {
  sectionId: string
  targetId: string
  actionId: string
}

/**
 * Renders one plugin view (spec rules 17-20): notice, sections, items,
 * status, badge links and actions. All plugin text renders as plain text.
 * Slot containers (title bar popover, right panel, left navigation, tab) reuse it.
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
  const actionVersion = useSyncExternalStore(subscribeStore, getStoreVersion)
  const [linkError, setLinkError] = useState<string | null>(null)
  const [announcement, setAnnouncement] = useState('')
  const rootRef = useRef<HTMLDivElement>(null)
  const mountedRef = useRef(true)
  const focusedActionRef = useRef<FocusedAction | null>(null)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  // Restore focus when a focused action button disappears after a view update
  // (plugin-view.focus): first action of the same item, or else first action of its group.
  // biome-ignore lint/correctness/useExhaustiveDependencies: actionVersion re-checks after actions settle.
  useLayoutEffect(() => {
    const tracked = focusedActionRef.current
    const root = rootRef.current
    if (!tracked || !root) return
    const active = document.activeElement
    if (active && root.contains(active)) return
    if (active && active !== document.body && active !== document.documentElement) {
      focusedActionRef.current = null
      return
    }
    const buttons = Array.from(root.querySelectorAll<HTMLButtonElement>('.plugin-action'))
    const next =
      buttons.find(
        (button) =>
          button.dataset.target === tracked.targetId && button.dataset.action === tracked.actionId,
      ) ??
      buttons.find((button) => button.dataset.target === tracked.targetId) ??
      buttons.find(
        (button) =>
          button.dataset.section === tracked.sectionId &&
          button.dataset.target === tracked.sectionId,
      )
    if (next) {
      next.focus({ preventScroll: true })
      focusedActionRef.current = {
        sectionId: next.dataset.section ?? tracked.sectionId,
        targetId: next.dataset.target ?? tracked.targetId,
        actionId: next.dataset.action ?? '',
      }
    } else {
      focusedActionRef.current = null
    }
  }, [plugin.view, actionVersion])

  async function invoke(
    action: PluginAction,
    targetId: string,
    targetTitle: string,
  ): Promise<void> {
    const key = actionKey(plugin.id, targetId, action.id)
    // Repeated activation of the same action and target is ignored while it runs.
    if (inFlightActions.has(key)) return
    // An identical result must still change the live region, so clear it before the new text.
    if (mountedRef.current) setAnnouncement('')
    inFlightActions.add(key)
    notifyStore()
    try {
      await api.invokeAction(plugin.id, action.id, targetId)
      setTargetError(plugin.id, targetId, null)
      if (mountedRef.current) setAnnouncement(`${action.label} ${targetTitle} finished.`)
    } catch (error) {
      const message = formatErrorMessage(error, 'The action failed.').slice(0, 200)
      setTargetError(plugin.id, targetId, message)
      if (mountedRef.current) setAnnouncement(`${action.label} ${targetTitle} failed. ${message}`)
    } finally {
      inFlightActions.delete(key)
      notifyStore()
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
    sectionId: string,
    targetId: string,
    targetTitle: string,
    waits = false,
  ) {
    if (!actions?.length) return null
    return (
      <span className="plugin-actions">
        {actions.map((action) => {
          const Glyph = action.icon ? ACTION_ICON[action.icon] : null
          const running = inFlightActions.has(actionKey(plugin.id, targetId, action.id))
          const disabled = running || waits
          return (
            <button
              key={action.id}
              type="button"
              className="plugin-action"
              data-section={sectionId}
              data-target={targetId}
              data-action={action.id}
              aria-label={`${action.label} ${targetTitle}`}
              aria-busy={running || undefined}
              disabled={disabled}
              onClick={() => void invoke(action, targetId, targetTitle)}
            >
              {running ? (
                <Icon.running size={12} aria-hidden className="animate-spin" />
              ) : Glyph ? (
                <TaskIcon icon={Glyph} size={12} />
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
      <p
        className={plugin.error ? 'plugin-notice plugin-tone-error' : 'plugin-placeholder'}
        role="status"
      >
        {plugin.error ? (
          <AlertText text={plugin.error} />
        ) : (
          `${PLUGIN_STATUS_LABEL[plugin.status]}…`
        )}
      </p>
    )
  const itemCount = view.sections.reduce((total, section) => total + section.items.length, 0)
  return (
    <div
      ref={rootRef}
      className="plugin-view"
      onFocusCapture={(event) => {
        const button = (event.target as HTMLElement | null)?.closest<HTMLButtonElement>(
          '.plugin-action',
        )
        if (button?.dataset.section && button.dataset.target && button.dataset.action) {
          focusedActionRef.current = {
            sectionId: button.dataset.section,
            targetId: button.dataset.target,
            actionId: button.dataset.action,
          }
        } else {
          focusedActionRef.current = null
        }
      }}
      onBlurCapture={(event) => {
        const next = event.relatedTarget as Node | null
        if (next && !rootRef.current?.contains(next)) focusedActionRef.current = null
      }}
    >
      {view.notice ? (
        <p className={`plugin-notice plugin-tone-${view.notice.tone}`} role="status">
          {view.notice.tone === 'neutral' ? (
            view.notice.text
          ) : (
            <AlertText
              text={view.notice.text}
              icon={view.notice.tone === 'warning' ? Icon.warning : Icon.fail}
            />
          )}
        </p>
      ) : null}
      {linkError ? (
        <p className="plugin-error" role="alert">
          <AlertText text={linkError} />
        </p>
      ) : null}
      {view.sections.map((section) => {
        const groupBusy = hasBusyTarget(plugin.id, section.id)
        const anyItemBusy = section.items.some(
          (entry) => entry.busy === true || hasBusyTarget(plugin.id, entry.id),
        )
        const sectionError = targetErrors.get(targetKey(plugin.id, section.id))
        return (
          <section key={section.id} className="plugin-section" aria-label={section.title}>
            <header className="plugin-section-head">
              <h3 title={section.title}>{section.title}</h3>
              {actionButtons(
                section.actions,
                section.id,
                section.id,
                section.title,
                groupBusy || anyItemBusy,
              )}
            </header>
            {sectionError ? (
              <p className="plugin-error" role="alert">
                <AlertText text={sectionError} />
              </p>
            ) : null}
            <ul>
              {section.items.map((item) => {
                const itemBusy = item.busy === true || hasBusyTarget(plugin.id, item.id)
                const itemError = targetErrors.get(targetKey(plugin.id, item.id))
                return (
                  <li key={item.id} className="plugin-item" aria-busy={itemBusy || undefined}>
                    <div className="plugin-item-main">
                      <span className="plugin-item-title">{item.title}</span>
                      {item.status ? (
                        <span className={`plugin-status plugin-tone-${item.status.tone}`}>
                          <span className="plugin-dot" aria-hidden="true" />
                          <span>{item.status.label}</span>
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
                    {actionButtons(
                      item.actions,
                      section.id,
                      item.id,
                      item.title,
                      groupBusy || itemBusy,
                    )}
                    {itemError ? (
                      <p className="plugin-error" role="alert">
                        <AlertText text={itemError} />
                      </p>
                    ) : null}
                  </li>
                )
              })}
            </ul>
          </section>
        )
      })}
      {itemCount === 0 && (!editor || view.emptyText !== undefined) ? (
        <p className="plugin-placeholder">{view.emptyText ?? 'Nothing to show.'}</p>
      ) : null}
      {editor}
      <p className="sr-only" role="status" aria-live="polite">
        {announcement}
      </p>
    </div>
  )
}
