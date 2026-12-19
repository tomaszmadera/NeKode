import type {
  AppNotification,
  NotificationsApi,
  NotificationsSnapshot,
} from '@shared/contracts/notifications-contract'
import { formatErrorMessage } from '@shared/ipc-error'
import { useCallback, useEffect, useState } from 'react'

/** Rule 7: at most three toasts are visible. */
export const MAX_VISIBLE_TOASTS = 3

const EMPTY: NotificationsSnapshot = { notifications: [], unreadCount: 0 }

export interface UseNotificationsReturn {
  snapshot: NotificationsSnapshot
  /** Visible toasts, oldest first (the newest renders at the bottom). */
  toasts: AppNotification[]
  /**
   * Failure of the initial history read, shown in the notification center
   * until a later `list` reply or push replaces the history.
   */
  loadError: string | null
  /** Last failure of a center action, shown in the notification center. */
  error: string | null
  closeToast(id: string): void
  markAllRead(): void
  dismiss(id: string): void
  clear(): void
}

/**
 * Session notifications (notifications spec rules 5-7): the main-owned
 * history from `notifications:list` and every `notifications:changed` push.
 * Only notifications created at or after the subscription become toasts, even
 * when the `list` reply already contains them; a renderer reload shows the
 * kept history without replaying toasts.
 */
export function useNotifications(api: NotificationsApi): UseNotificationsReturn {
  const [snapshot, setSnapshot] = useState<NotificationsSnapshot>(EMPTY)
  const [toasts, setToasts] = useState<AppNotification[]>([])
  const [loadError, setLoadError] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let alive = true
    let pushed = false
    const seen = new Set<string>()
    // Main and the renderer share the system clock: a notification whose
    // main-assigned creation time is at or after this moment is new to this
    // renderer, whichever of the push or the `list` reply carries it first.
    const subscribedAt = Date.now()

    function apply(next: NotificationsSnapshot): void {
      const fresh = next.notifications.filter(
        (notification) =>
          !seen.has(notification.id) && Date.parse(notification.createdAt) >= subscribedAt,
      )
      for (const notification of next.notifications) seen.add(notification.id)
      const present = new Set(next.notifications.map((notification) => notification.id))
      setLoadError(null)
      setSnapshot(next)
      setToasts((current) =>
        [...current.filter((toast) => present.has(toast.id)), ...fresh].slice(-MAX_VISIBLE_TOASTS),
      )
    }

    const unsubscribe = api.onChanged((next) => {
      if (!alive) return
      pushed = true
      apply(next)
    })
    api.list().then(
      (listed) => {
        // A push carries the full history and is newer than this reply.
        if (!alive || pushed) return
        apply(listed)
      },
      (reason: unknown) => {
        // A push already applied the full history, so the failed read is stale.
        if (!alive || pushed) return
        setLoadError(formatErrorMessage(reason, 'Cannot load notifications.'))
      },
    )
    return () => {
      alive = false
      unsubscribe()
    }
  }, [api])

  const run = useCallback((call: () => Promise<void>, fallback: string) => {
    setError(null)
    call().catch((reason: unknown) => setError(formatErrorMessage(reason, fallback)))
  }, [])

  return {
    snapshot,
    toasts,
    loadError,
    error,
    closeToast: useCallback(
      (id: string) => setToasts((current) => current.filter((toast) => toast.id !== id)),
      [],
    ),
    markAllRead: useCallback(
      () => run(() => api.markAllRead(), 'Cannot mark notifications as read.'),
      [api, run],
    ),
    dismiss: useCallback(
      (id: string) => run(() => api.dismiss(id), 'Cannot dismiss the notification.'),
      [api, run],
    ),
    clear: useCallback(() => run(() => api.clear(), 'Cannot clear notifications.'), [api, run]),
  }
}
