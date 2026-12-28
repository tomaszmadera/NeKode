import type {
  AppNotification,
  NotificationsApi,
  NotificationsSnapshot,
} from '@shared/contracts/notifications-contract'
import { formatErrorMessage } from '@shared/ipc-error'
import { useCallback, useEffect, useRef, useState } from 'react'

/** Rule 7: at most three toasts are visible. */
export const MAX_VISIBLE_TOASTS = 3

const MARK_READ_FAILED = 'Cannot mark notifications as read.'

const EMPTY: NotificationsSnapshot = { notifications: [], unreadCount: 0 }

export interface UseNotificationsReturn {
  snapshot: NotificationsSnapshot
  /** Visible toasts, oldest first (the newest renders at the bottom). */
  toasts: AppNotification[]
  /**
   * State of the history read. `failed` stays until a later `list` reply or
   * push replaces the history; `retrying` is a repeated read after a failure.
   */
  load: 'ok' | 'failed' | 'retrying'
  /** Last failure of a center action, shown in the notification center. */
  error: string | null
  centerOpen: boolean
  /** The last notification that arrived while the center was open. */
  arrived: AppNotification | null
  closeToast(id: string): void
  /** Marks every notification read and closes every toast. */
  openCenter(): void
  closeCenter(): void
  /** Reads the history again after a failed read. */
  retryLoad(): void
  dismiss(id: string): void
  clear(): void
}

/**
 * Session notifications (notifications spec rules 5-7): the main-owned
 * history from `notifications:list` and every `notifications:changed` push.
 * Only notifications created at or after the subscription become toasts, even
 * when the `list` reply already contains them; a renderer reload shows the
 * kept history without replaying toasts. While the notification center is
 * open, a new notification is marked read and does not become a toast.
 */
export function useNotifications(api: NotificationsApi): UseNotificationsReturn {
  const [snapshot, setSnapshot] = useState<NotificationsSnapshot>(EMPTY)
  const [toasts, setToasts] = useState<AppNotification[]>([])
  const [load, setLoad] = useState<UseNotificationsReturn['load']>('ok')
  const [error, setError] = useState<string | null>(null)
  const [centerOpen, setCenterOpen] = useState(false)
  const [arrived, setArrived] = useState<AppNotification | null>(null)
  const centerOpenRef = useRef(false)
  const readHistory = useRef<() => void>(() => undefined)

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
      setLoad('ok')
      setSnapshot(next)
      if (centerOpenRef.current) {
        const newest = fresh.at(-1)
        if (newest) setArrived(newest)
        if (next.unreadCount > 0)
          api
            .markAllRead()
            .catch((reason: unknown) => setError(formatErrorMessage(reason, MARK_READ_FAILED)))
        return
      }
      setToasts((current) =>
        [...current.filter((toast) => present.has(toast.id)), ...fresh].slice(-MAX_VISIBLE_TOASTS),
      )
    }

    const unsubscribe = api.onChanged((next) => {
      if (!alive) return
      pushed = true
      apply(next)
    })
    function read(): void {
      api.list().then(
        (listed) => {
          // A push carries the full history and is newer than this reply.
          if (!alive || pushed) return
          apply(listed)
        },
        (reason: unknown) => {
          // A push already applied the full history, so the failed read is stale.
          if (!alive || pushed) return
          console.error('[notifications] Cannot load the history:', reason)
          setLoad('failed')
        },
      )
    }
    readHistory.current = read
    read()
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
    load,
    error,
    centerOpen,
    arrived,
    closeToast: useCallback(
      (id: string) => setToasts((current) => current.filter((toast) => toast.id !== id)),
      [],
    ),
    openCenter: useCallback(() => {
      centerOpenRef.current = true
      setCenterOpen(true)
      setArrived(null)
      setToasts([])
      run(() => api.markAllRead(), MARK_READ_FAILED)
    }, [api, run]),
    closeCenter: useCallback(() => {
      centerOpenRef.current = false
      setCenterOpen(false)
    }, []),
    retryLoad: useCallback(() => {
      setLoad('retrying')
      readHistory.current()
    }, []),
    dismiss: useCallback(
      (id: string) => run(() => api.dismiss(id), 'Cannot dismiss the notification.'),
      [api, run],
    ),
    clear: useCallback(() => run(() => api.clear(), 'Cannot clear notifications.'), [api, run]),
  }
}
