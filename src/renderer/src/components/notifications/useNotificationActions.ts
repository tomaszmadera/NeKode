import type {
  AppNotificationInput,
  NotificationsApi,
} from '@shared/contracts/notifications-contract'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { UseNotificationsReturn } from './useNotifications'

// Buttons of notifications (spec kanban-ai-dictation, Task from the toolbar
// microphone, rule 7). A button lives in renderer memory by the id of its
// notification, so after a reload the notification stays without it.

export interface NotificationAction {
  label: string
  /** Added to the message while the button exists; not stored, so a reload removes it. */
  note?: string
  /** Does the job once; false when it could not, and the notification stays. */
  run: () => Promise<boolean>
}

/** Text of a notification, with the note of its button. */
export function withNote(message: string, action: NotificationAction | undefined): string {
  return action?.note === undefined ? message : `${message} ${action.note}`
}

export interface NotificationsWithActions extends UseNotificationsReturn {
  actions: ReadonlyMap<string, NotificationAction>
  /** Dismissed notifications with a button: `Undo` brings them back. */
  dismissed: ReadonlySet<string>
  /** Rejects when main does not store the notification. */
  show(input: AppNotificationInput, action?: NotificationAction): Promise<void>
  /** Runs the button and removes its notification; false when it stays. */
  runAction(id: string): Promise<boolean>
  /** Dismisses one notification; true when it stays for `Undo`. */
  dismissKeeping(id: string): boolean
  /** Dismisses every notification; returns the titles that stay for `Undo`. */
  clearKeeping(): string[]
  undoDismiss(id: string): void
  /** The center closed: the dismissed notifications go away for good. */
  dropDismissed(): void
}

const NO_ACTIONS: ReadonlyMap<string, NotificationAction> = new Map()
const NONE: ReadonlySet<string> = new Set()

export function useNotificationActions(
  api: NotificationsApi,
  base: UseNotificationsReturn,
): NotificationsWithActions {
  const [actions, setActions] = useState(NO_ACTIONS)
  const [dismissed, setDismissed] = useState(NONE)
  // The center can close after an action it waited for, with a newer selection.
  const dismissedRef = useRef(dismissed)
  dismissedRef.current = dismissed
  const running = useRef(new Set<string>())
  const { snapshot, dismiss, clear, closeToast } = base

  // The history dropped a notification: its transcript goes too.
  useEffect(() => {
    const present = new Set(snapshot.notifications.map(({ id }) => id))
    setActions((current) => {
      const kept = [...current].filter(([id]) => present.has(id))
      return kept.length === current.size ? current : new Map(kept)
    })
    setDismissed((current) => {
      const kept = [...current].filter((id) => present.has(id))
      return kept.length === current.size ? current : new Set(kept)
    })
  }, [snapshot])

  const show = useCallback(
    async (input: AppNotificationInput, action?: NotificationAction): Promise<void> => {
      const { id } = await api.show(input)
      if (action !== undefined) setActions((current) => new Map(current).set(id, action))
    },
    [api],
  )

  function keep(ids: readonly string[]): void {
    for (const id of ids) closeToast(id)
    setDismissed((current) => new Set([...current, ...ids]))
  }

  return {
    ...base,
    actions,
    dismissed,
    show,
    async runAction(id) {
      const action = actions.get(id)
      if (action === undefined || running.current.has(id)) return false
      running.current.add(id)
      try {
        if (!(await action.run())) return false
      } finally {
        running.current.delete(id)
      }
      setActions((current) => {
        const next = new Map(current)
        next.delete(id)
        return next
      })
      closeToast(id)
      dismiss(id)
      return true
    },
    dismissKeeping(id) {
      if (!actions.has(id)) {
        dismiss(id)
        return false
      }
      keep([id])
      return true
    },
    clearKeeping() {
      const shown = snapshot.notifications.filter(({ id }) => !dismissed.has(id))
      const kept = shown.filter(({ id }) => actions.has(id))
      if (kept.length === 0 && dismissed.size === 0) clear()
      else for (const { id } of shown) if (!actions.has(id)) dismiss(id)
      keep(kept.map(({ id }) => id))
      return kept.map(({ title }) => title)
    },
    undoDismiss(id) {
      setDismissed((current) => new Set([...current].filter((entry) => entry !== id)))
    },
    dropDismissed() {
      for (const id of dismissedRef.current) dismiss(id)
      setDismissed(NONE)
    },
  }
}
