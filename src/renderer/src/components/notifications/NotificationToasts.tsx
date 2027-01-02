import type { AppNotification, NotificationKind } from '@shared/contracts/notifications-contract'
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Icon, type LucideIcon } from '../../lib/icons'
import { TaskIcon } from '../kanban/TaskIcon'
import { useFocusHandover } from './useFocusHandover'
import { type NotificationAction, withNote } from './useNotificationActions'
import { useToastStack } from './useToastStack'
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
 * `order` keeps the stack in arrival order across both groups. Closing a toast
 * that has focus by keyboard goes on to the next toast; otherwise the focus
 * returns to where it was before the toasts, or to the bell when that is gone.
 */
export function NotificationToasts({
  toasts,
  actionOf,
  onAction,
  onClose,
}: {
  toasts: AppNotification[]
  /** Button of a notification; undefined without one. */
  actionOf?: (id: string) => NotificationAction | undefined
  onAction?: (id: string) => void
  onClose: (id: string) => void
}): React.JSX.Element {
  const { stack, moves } = useToastStack(toasts)
  const cameFrom = useRef<HTMLElement | null>(null)
  const closedByMouse = useRef(false)
  const focus = useFocusHandover(
    toasts.map((toast) => toast.id),
    (index) => {
      const next = closedByMouse.current ? undefined : toasts[Math.min(index, toasts.length - 1)]
      if (next) {
        stack
          .querySelector<HTMLElement>(`[data-toast="${CSS.escape(next.id)}"] .notification-close`)
          ?.focus()
        return
      }
      cameFrom.current?.focus()
      if (cameFrom.current === null || document.activeElement !== cameFrom.current)
        document.querySelector<HTMLElement>('.notification-bell')?.focus()
    },
  )
  const ordered = toasts.map((toast, order) => ({ toast, order }))
  const region = (errors: boolean) =>
    ordered
      .filter(({ toast }) => (toast.kind === 'error') === errors)
      .map(({ toast, order }) => (
        <NotificationToast
          key={toast.id}
          notification={toast}
          order={order}
          moves={moves}
          action={actionOf?.(toast.id)}
          onAction={onAction}
          onClose={onClose}
          onDismiss={(byMouse) => {
            closedByMouse.current = byMouse
            onClose(toast.id)
          }}
          onFocusIn={(from) => {
            if (from instanceof HTMLElement && !stack.contains(from)) cameFrom.current = from
            closedByMouse.current = false
            focus.focused(toast.id)
          }}
          onFocusOut={focus.blurred}
        />
      ))
  return createPortal(
    <>
      <div role="status" aria-live="polite" aria-atomic="false" className="notification-region">
        {region(false)}
      </div>
      <div className="notification-region">{region(true)}</div>
    </>,
    stack,
  )
}

function NotificationToast({
  notification,
  order,
  moves,
  action,
  onAction,
  onClose,
  onDismiss,
  onFocusIn,
  onFocusOut,
}: {
  notification: AppNotification
  order: number
  /** Changes when the stack has moved to another host. */
  moves: number
  action?: NotificationAction
  onAction?: (id: string) => void
  /** The timer closes the toast; it never has focus then. */
  onClose: (id: string) => void
  onDismiss: (byMouse: boolean) => void
  onFocusIn: (from: EventTarget | null) => void
  onFocusOut: () => void
}): React.JSX.Element {
  const [hovered, setHovered] = useState(false)
  const [focused, setFocused] = useState(false)
  const element = useRef<HTMLDivElement>(null)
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

  // biome-ignore lint/correctness/useExhaustiveDependencies: checks the focus only after a move of the stack.
  useEffect(() => {
    if (!focused || element.current?.contains(document.activeElement)) return
    setFocused(false)
    onFocusOut()
  }, [moves])

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: an info or success toast sits in the status live region and an error toast is an alert; hover and focus pause its timer and Escape closes it, while its controls are real buttons.
    <div
      ref={element}
      role={kind === 'error' ? 'alert' : undefined}
      className={`notification-toast notification-kind-${kind}`}
      data-toast={id}
      style={{ order }}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocus={(event) => {
        setFocused(true)
        onFocusIn(event.relatedTarget)
      }}
      onBlur={(event) => {
        if (event.currentTarget.contains(event.relatedTarget as Node | null)) return
        // The window lost the focus, not the toast: it is still the active element.
        if (event.currentTarget.contains(document.activeElement)) return
        setFocused(false)
        onFocusOut()
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          onDismiss(false)
        }
      }}
    >
      <TaskIcon icon={KindIcon} size={14} className="notification-kind-icon" />
      <div className="notification-text">
        <p className="notification-title">{notification.title}</p>
        <p className="notification-message">{withNote(notification.message, action)}</p>
        {action !== undefined ? (
          <button type="button" className="notification-action" onClick={() => onAction?.(id)}>
            {action.label}
          </button>
        ) : null}
      </div>
      <button
        type="button"
        className="notification-close"
        aria-label="Dismiss notification"
        // The mouse leaves the focus where it is. A click by Enter or Space has detail 0.
        onMouseDown={(event) => event.preventDefault()}
        onClick={(event) => onDismiss(event.detail > 0)}
      >
        <TaskIcon icon={Icon.close} size={14} />
      </button>
    </div>
  )
}
