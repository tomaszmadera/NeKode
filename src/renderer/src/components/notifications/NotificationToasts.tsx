import type { AppNotification, NotificationKind } from '@shared/contracts/notifications-contract'
import { useEffect, useState } from 'react'
import { Icon, type LucideIcon } from '../../lib/icons'
import './notifications.css'

/** Rule 8: `info` and `success` toasts close after 5 s; `error` toasts stay. */
export const TOAST_TIMEOUT_MS = 5000

export const NOTIFICATION_KIND_ICON: Record<NotificationKind, LucideIcon> = {
  info: Icon.info,
  success: Icon.check,
  error: Icon.fail,
}

/**
 * Toast stack in the bottom-right corner above the status bar (notifications
 * spec rules 7-10). Text renders as plain text only. The polite `status`
 * live region stays mounted, even when empty, so assistive technology
 * announces each inserted info or success toast. Each error toast is its own
 * `role="alert"`, which is announced when it is inserted, so no empty alert
 * stays on screen. Neither group generates a box, and each toast's CSS
 * `order` keeps the stack in arrival order across both groups.
 */
export function NotificationToasts({
  toasts,
  onClose,
}: {
  toasts: AppNotification[]
  onClose: (id: string) => void
}): React.JSX.Element {
  const ordered = toasts.map((toast, order) => ({ toast, order }))
  const region = (errors: boolean) =>
    ordered
      .filter(({ toast }) => (toast.kind === 'error') === errors)
      .map(({ toast, order }) => (
        <NotificationToast key={toast.id} notification={toast} order={order} onClose={onClose} />
      ))
  return (
    <div className="notification-toasts no-drag">
      <div role="status" aria-live="polite" aria-atomic="false" className="notification-region">
        {region(false)}
      </div>
      <div className="notification-region">{region(true)}</div>
    </div>
  )
}

function NotificationToast({
  notification,
  order,
  onClose,
}: {
  notification: AppNotification
  order: number
  onClose: (id: string) => void
}): React.JSX.Element {
  const [hovered, setHovered] = useState(false)
  const [focused, setFocused] = useState(false)
  const paused = hovered || focused
  const { id, kind } = notification
  const KindIcon = NOTIFICATION_KIND_ICON[kind]

  // Each pause restarts the full timeout once the pointer and focus leave
  // (rule 8). Unmounting, including removal by rule 7, cancels the timer.
  useEffect(() => {
    if (kind === 'error' || paused) return
    const timer = window.setTimeout(() => onClose(id), TOAST_TIMEOUT_MS)
    return () => window.clearTimeout(timer)
  }, [id, kind, paused, onClose])

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: an info or success toast sits in the status live region and an error toast is an alert; hover and focus pause its timer and Escape closes it, while its only control is a real button.
    <div
      role={kind === 'error' ? 'alert' : undefined}
      className={`notification-toast notification-kind-${kind}`}
      style={{ order }}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocus={() => setFocused(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setFocused(false)
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          onClose(id)
        }
      }}
    >
      <KindIcon size={14} className="notification-kind-icon" aria-hidden />
      <div className="notification-text">
        <p className="notification-title">{notification.title}</p>
        <p className="notification-message">{notification.message}</p>
      </div>
      <button
        type="button"
        className="notification-close"
        aria-label="Dismiss notification"
        onClick={() => onClose(id)}
      >
        <Icon.close size={14} aria-hidden />
      </button>
    </div>
  )
}
