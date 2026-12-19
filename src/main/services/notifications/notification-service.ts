import { randomUUID } from 'node:crypto'
import {
  type AppNotification,
  type AppNotificationInput,
  isNotificationKind,
  NOTIFICATION_HISTORY_MAX,
  NOTIFICATION_MESSAGE_MAX,
  NOTIFICATION_TITLE_MAX,
  type NotificationKind,
  type NotificationSource,
  type NotificationsSnapshot,
  parseAppNotificationInput,
} from '@shared/contracts/notifications-contract'
import { AppError } from '@shared/ipc-error'

type Listener = (snapshot: NotificationsSnapshot) => void

export interface NotificationServiceOptions {
  /** Clock for creation times; injectable for tests. */
  now?: () => Date
  /** Id source; injectable for tests. */
  createId?: () => string
}

/** A plugin notification after the host checked its protocol message. */
export interface PluginNotificationInput {
  pluginId: string
  /** The plugin's manifest `name` (rule 2); the plugin never chooses it. */
  title: string
  kind: NotificationKind
  message: string
}

/**
 * Main-owned session history of in-app notifications (notifications spec
 * rules 1-6). It lives for one app run, keeps at most 100 entries and pushes
 * the full snapshot to its listeners after every change.
 */
export class NotificationService {
  private history: AppNotification[] = []
  private readonly listeners = new Set<Listener>()
  private readonly now: () => Date
  private readonly createId: () => string

  constructor(options: NotificationServiceOptions = {}) {
    this.now = options.now ?? (() => new Date())
    this.createId = options.createId ?? randomUUID
  }

  /** Application notification; invalid input rejects with a typed error (rule 3). */
  show(input: AppNotificationInput): AppNotification {
    const { kind, title, message } = parseAppNotificationInput(input)
    return this.add(kind, title, message, { type: 'app' })
  }

  /**
   * Plugin notification (rules 2-3): the title is the plugin name and a
   * message over 300 characters is cut to 299 characters plus an ellipsis.
   */
  showFromPlugin(input: PluginNotificationInput): AppNotification {
    if (!isNotificationKind(input.kind))
      throw new AppError('validation', 'Notification kind must be info, success or error.')
    const title = input.title.trim()
    if (title.length === 0 || title.length > NOTIFICATION_TITLE_MAX)
      throw new AppError('validation', 'Plugin notification title must be 1 to 80 characters.')
    const trimmed = input.message.trim()
    if (trimmed.length === 0)
      throw new AppError('validation', 'Plugin notification message must not be empty.')
    const message =
      trimmed.length > NOTIFICATION_MESSAGE_MAX
        ? `${trimmed.slice(0, NOTIFICATION_MESSAGE_MAX - 1)}…`
        : trimmed
    return this.add(input.kind, title, message, { type: 'plugin', pluginId: input.pluginId })
  }

  list(): NotificationsSnapshot {
    return {
      notifications: this.history.map((notification) => ({
        ...notification,
        source: { ...notification.source },
      })),
      unreadCount: this.history.filter((notification) => !notification.read).length,
    }
  }

  /** Removes one notification; an id that is no longer in the history changes nothing. */
  dismiss(id: string): void {
    const next = this.history.filter((notification) => notification.id !== id)
    if (next.length === this.history.length) return
    this.history = next
    this.emit()
  }

  clear(): void {
    if (this.history.length === 0) return
    this.history = []
    this.emit()
  }

  markAllRead(): void {
    if (this.history.every((notification) => notification.read)) return
    this.history = this.history.map((notification) => ({ ...notification, read: true }))
    this.emit()
  }

  onChanged(listener: Listener): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  private add(
    kind: NotificationKind,
    title: string,
    message: string,
    source: NotificationSource,
  ): AppNotification {
    const notification: AppNotification = {
      id: this.createId(),
      kind,
      title,
      message,
      createdAt: this.now().toISOString(),
      source,
      read: false,
    }
    this.history = [...this.history, notification].slice(-NOTIFICATION_HISTORY_MAX)
    this.emit()
    return { ...notification, source: { ...source } }
  }

  private emit(): void {
    const snapshot = this.list()
    for (const listener of this.listeners) listener(snapshot)
  }
}
