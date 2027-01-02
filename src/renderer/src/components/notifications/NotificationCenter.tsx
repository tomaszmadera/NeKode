import type { NotificationKind } from '@shared/contracts/notifications-contract'
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { cn } from '../../lib/cn'
import { Icon } from '../../lib/icons'
import { TEST_ID } from '../../lib/test-ids'
import { TaskIcon } from '../kanban/TaskIcon'
import { NOTIFICATION_KIND_ICON } from './NotificationToasts'
import { useFocusHandover } from './useFocusHandover'
import { type NotificationsWithActions, withNote } from './useNotificationActions'
import './notifications.css'

const KIND_LABEL: Record<NotificationKind, string> = {
  info: 'Info',
  success: 'Success',
  error: 'Error',
}

/** Rule 11: the badge shows at most `99+`. */
export function unreadBadge(count: number): string {
  return count > 99 ? '99+' : String(count)
}

/**
 * Rule notification-center.older: today shows only the time, yesterday is
 * named, an earlier day has its date and another year its year.
 */
export function entryTime(createdAt: string, now = new Date()): string {
  const at = new Date(createdAt)
  const time = at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  if (at >= midnight) return time
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1)
  if (at >= yesterday) return `Yesterday, ${time}`
  const date = at.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: at.getFullYear() === now.getFullYear() ? undefined : 'numeric',
  })
  return `${date}, ${time}`
}

/**
 * Status-bar bell and session notification center popover (notifications
 * spec rules 11-13). Opening it marks every notification read and closes the
 * toasts; one that arrives while it is open is read at once. A dismissed
 * notification with a button stays as a row with `Undo` until the center closes.
 */
export function NotificationCenter({
  notifications,
  closeSignal,
}: {
  notifications: NotificationsWithActions
  /** A new value closes the center without giving the focus back to the bell. */
  closeSignal?: number
}): React.JSX.Element {
  // The bell sits at the bottom-right of the status bar, so the popover
  // opens upward, anchored by its bottom edge above the trigger.
  const [position, setPosition] = useState({ left: 12, bottom: 34 })
  const trigger = useRef<HTMLButtonElement>(null)
  const dialog = useRef<HTMLElement>(null)
  const titleId = useId()
  const { snapshot, load, error, centerOpen: open, arrived, actions, dismissed } = notifications
  /** What the last Dismiss or Clear all left for `Undo`, for screen readers. */
  const [news, setNews] = useState({ id: 0, text: '' })
  /** The entry restored by `Undo`: its Dismiss takes the focus. */
  const restored = useRef<string | null>(null)
  // An open center reads everything; main confirms it a moment later.
  const unread = open ? 0 : snapshot.unreadCount
  const entries = [...snapshot.notifications].reverse()
  const focus = useFocusHandover(
    // A `Dismissed` row has no Dismiss to give the focus to.
    entries.filter((entry) => !dismissed.has(entry.id)).map((entry) => entry.id),
    (index) => {
      const buttons = dialog.current?.querySelectorAll<HTMLElement>('.notification-dismiss')
      const next = buttons?.[Math.min(index, buttons.length - 1)] ?? dialog.current
      next?.focus()
    },
  )

  useEffect(() => {
    if (!open) return
    const rect = trigger.current?.getBoundingClientRect()
    if (rect)
      setPosition({
        left: Math.max(12, Math.min(rect.right - 400, window.innerWidth - 412)),
        bottom: window.innerHeight - rect.top + 6,
      })
    dialog.current?.focus()
  }, [open])

  useLayoutEffect(() => {
    if (restored.current === null || dismissed.has(restored.current)) return
    restored.current = null
    dialog.current?.querySelector<HTMLElement>('[data-restored]')?.focus()
  }, [dismissed])

  function say(text: string): void {
    setNews(({ id }) => ({ id: id + 1, text }))
  }

  function hide(): void {
    notifications.closeCenter()
    say('')
    restored.current = null
    notifications.dropDismissed()
  }

  // biome-ignore lint/correctness/useExhaustiveDependencies: closes on the signal only; `hide` is new on every render.
  useEffect(() => {
    if (open) hide()
  }, [closeSignal])

  function toggle(): void {
    if (open) hide()
    else notifications.openCenter()
  }

  function close(): void {
    hide()
    trigger.current?.focus()
  }

  function announce(kept: string[]): void {
    say(kept.length > 0 ? `Dismissed: ${kept.join(', ')}. Undo is available.` : '')
    dialog.current?.focus()
  }

  async function act(id: string): Promise<void> {
    // The form that the button opens takes the focus, not the bell.
    if (await notifications.runAction(id)) hide()
  }

  return (
    <>
      <button
        ref={trigger}
        type="button"
        className={cn(
          'notification-bell relative flex h-5 w-5 shrink-0 cursor-pointer select-none items-center justify-center rounded transition-colors focus-visible:outline focus-visible:outline-info',
          open ? 'bg-highlight text-ink' : 'text-ink-muted hover:bg-highlight hover:text-ink',
        )}
        data-testid={TEST_ID.statusNotifications}
        aria-label={unread > 0 ? `Notifications, ${unreadBadge(unread)} unread` : 'Notifications'}
        aria-haspopup="dialog"
        aria-expanded={open}
        title="Notifications"
        onClick={toggle}
      >
        <TaskIcon icon={Icon.bell} size={13} />
        {unread > 0 && (
          <span className="notification-badge" aria-hidden="true">
            {unreadBadge(unread)}
          </span>
        )}
      </button>
      {open
        ? createPortal(
            <>
              <div
                className="notification-backdrop no-drag"
                onMouseDown={close}
                aria-hidden="true"
              />
              <section
                ref={dialog}
                role="dialog"
                aria-modal="true"
                aria-labelledby={titleId}
                tabIndex={-1}
                className="notification-center no-drag"
                style={position}
                onKeyDown={(event) => {
                  if (event.key === 'Escape') {
                    event.preventDefault()
                    event.stopPropagation()
                    close()
                  }
                }}
              >
                <header>
                  <h2 id={titleId}>Notifications</h2>
                  <button
                    type="button"
                    className="notification-clear"
                    disabled={entries.every((entry) => dismissed.has(entry.id))}
                    onClick={() => announce(notifications.clearKeeping())}
                  >
                    Clear all
                  </button>
                  <button
                    type="button"
                    className="notification-center-close"
                    aria-label="Close notifications"
                    onClick={close}
                  >
                    <TaskIcon icon={Icon.close} size={14} />
                  </button>
                </header>
                <p className="sr-only" role="status" aria-atomic="false">
                  {arrived && (
                    <span key={`arrived-${arrived.id}`}>
                      {`${KIND_LABEL[arrived.kind]}: ${arrived.title}. ${arrived.message}`}
                    </span>
                  )}
                  {/* A new element each time: the same text again is announced too. */}
                  <span key={`news-${news.id}`}>{news.text}</span>
                </p>
                {load === 'failed' && (
                  <div className="notification-load-failed">
                    <p className="notification-center-error" role="alert">
                      <TaskIcon icon={Icon.fail} size={14} />
                      Cannot load notifications.
                    </p>
                    <button
                      type="button"
                      className="notification-retry"
                      onClick={() => {
                        dialog.current?.focus()
                        notifications.retryLoad()
                      }}
                    >
                      Try again
                    </button>
                  </div>
                )}
                {load === 'retrying' && (
                  <p className="notification-empty" role="status">
                    Loading notifications…
                  </p>
                )}
                {error && (
                  <p className="notification-center-error" role="alert">
                    {error}
                  </p>
                )}
                {entries.length === 0 ? (
                  load === 'ok' && <p className="notification-empty">No notifications</p>
                ) : (
                  <ul className="notification-list">
                    {entries.map((entry) => {
                      const KindIcon = NOTIFICATION_KIND_ICON[entry.kind]
                      const action = actions.get(entry.id)
                      if (dismissed.has(entry.id))
                        return (
                          <li key={entry.id} className="notification-removed">
                            <p className="notification-text">Dismissed: {entry.title}</p>
                            <button
                              type="button"
                              aria-label={`Undo dismissing ${entry.title}`}
                              onClick={() => {
                                restored.current = entry.id
                                say('')
                                notifications.undoDismiss(entry.id)
                              }}
                            >
                              Undo
                            </button>
                          </li>
                        )
                      return (
                        <li key={entry.id} className={`notification-kind-${entry.kind}`}>
                          <TaskIcon icon={KindIcon} size={14} className="notification-kind-icon" />
                          <div className="notification-text">
                            <p className="notification-title">
                              {entry.title}
                              <time dateTime={entry.createdAt}>{entryTime(entry.createdAt)}</time>
                            </p>
                            <p className="notification-message">
                              {withNote(entry.message, action)}
                            </p>
                            {action !== undefined ? (
                              <button
                                type="button"
                                className="notification-action"
                                onClick={() => void act(entry.id)}
                              >
                                {action.label}
                              </button>
                            ) : null}
                          </div>
                          <button
                            type="button"
                            className="notification-dismiss"
                            data-restored={restored.current === entry.id ? '' : undefined}
                            onFocus={() => focus.focused(entry.id)}
                            onBlur={focus.blurred}
                            onClick={() => {
                              // Without a row for `Undo` the next Dismiss takes the focus.
                              if (notifications.dismissKeeping(entry.id)) announce([entry.title])
                              else say('')
                            }}
                          >
                            Dismiss
                          </button>
                        </li>
                      )
                    })}
                  </ul>
                )}
              </section>
            </>,
            document.body,
          )
        : null}
    </>
  )
}
