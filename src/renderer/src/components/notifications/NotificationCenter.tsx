import { useEffect, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Icon } from '../../lib/icons'
import { NOTIFICATION_KIND_ICON } from './NotificationToasts'
import type { UseNotificationsReturn } from './useNotifications'
import './notifications.css'

/** Rule 11: the badge shows at most `99+`. */
export function unreadBadge(count: number): string {
  return count > 99 ? '99+' : String(count)
}

function localTime(createdAt: string): string {
  return new Date(createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
}

/**
 * Title-bar bell and session notification center popover (notifications
 * spec rules 11-13). Opening it marks every notification read.
 */
export function NotificationCenter({
  notifications,
}: {
  notifications: UseNotificationsReturn
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const [position, setPosition] = useState({ left: 12, top: 46 })
  const trigger = useRef<HTMLButtonElement>(null)
  const dialog = useRef<HTMLElement>(null)
  const titleId = useId()
  const { snapshot, loadError, error } = notifications
  const unread = snapshot.unreadCount
  const entries = [...snapshot.notifications].reverse()

  useEffect(() => {
    if (!open) return
    const rect = trigger.current?.getBoundingClientRect()
    if (rect)
      setPosition({
        left: Math.max(12, Math.min(rect.right - 400, window.innerWidth - 412)),
        top: rect.bottom + 6,
      })
    dialog.current?.focus()
  }, [open])

  function toggle(): void {
    if (open) {
      setOpen(false)
      return
    }
    setOpen(true)
    notifications.markAllRead()
  }

  function close(): void {
    setOpen(false)
    trigger.current?.focus()
  }

  return (
    <>
      <button
        ref={trigger}
        type="button"
        className="notification-bell no-drag"
        aria-label={unread > 0 ? `Notifications, ${unread} unread` : 'Notifications'}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={toggle}
      >
        <Icon.bell size={14} aria-hidden />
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
                    disabled={entries.length === 0}
                    onClick={() => {
                      notifications.clear()
                      dialog.current?.focus()
                    }}
                  >
                    Clear all
                  </button>
                  <button
                    type="button"
                    className="notification-center-close"
                    aria-label="Close notifications"
                    onClick={close}
                  >
                    <Icon.close size={14} aria-hidden />
                  </button>
                </header>
                {loadError && (
                  <p className="notification-center-error" role="alert">
                    {loadError}
                  </p>
                )}
                {error && (
                  <p className="notification-center-error" role="alert">
                    {error}
                  </p>
                )}
                {entries.length === 0 ? (
                  !loadError && <p className="notification-empty">No notifications</p>
                ) : (
                  <ul className="notification-list">
                    {entries.map((entry) => {
                      const KindIcon = NOTIFICATION_KIND_ICON[entry.kind]
                      return (
                        <li key={entry.id} className={`notification-kind-${entry.kind}`}>
                          <KindIcon size={14} className="notification-kind-icon" aria-hidden />
                          <div className="notification-text">
                            <p className="notification-title">
                              {entry.title}
                              <time dateTime={entry.createdAt}>{localTime(entry.createdAt)}</time>
                            </p>
                            <p className="notification-message">{entry.message}</p>
                          </div>
                          <button
                            type="button"
                            onClick={() => {
                              notifications.dismiss(entry.id)
                              dialog.current?.focus()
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
