// In-app notifications (docs/features/notifications/spec.md). Main owns the
// session history; the renderer shows toasts and the notification center.
import { AppError } from '../ipc-error'

type Unsubscribe = () => void

export type NotificationKind = 'info' | 'success' | 'error'

export const NOTIFICATION_KINDS: readonly NotificationKind[] = ['info', 'success', 'error']

/** Rule 2: title length bounds. */
export const NOTIFICATION_TITLE_MAX = 80
/** Rule 3: message length bound after trimming. */
export const NOTIFICATION_MESSAGE_MAX = 300
/** Rule 4: session history bound; the oldest notification is dropped first. */
export const NOTIFICATION_HISTORY_MAX = 100

export type NotificationSource = { type: 'app' } | { type: 'plugin'; pluginId: string }

export interface AppNotification {
  /** Assigned by main. */
  id: string
  kind: NotificationKind
  title: string
  message: string
  /** ISO-8601 creation time assigned by main. */
  createdAt: string
  source: NotificationSource
  read: boolean
}

/** `notifications:show` input from application code (rule 2-3). */
export interface AppNotificationInput {
  kind: NotificationKind
  title: string
  message: string
}

/** `notifications:list` result and `notifications:changed` payload (rule 5). */
export interface NotificationsSnapshot {
  /** Session history, oldest first. */
  notifications: AppNotification[]
  unreadCount: number
}

export interface NotificationsApi {
  /** Rejects with a typed AppError when the input is invalid (rule 3). */
  show(input: AppNotificationInput): Promise<AppNotification>
  list(): Promise<NotificationsSnapshot>
  dismiss(id: string): Promise<void>
  clear(): Promise<void>
  markAllRead(): Promise<void>
  onChanged(callback: (snapshot: NotificationsSnapshot) => void): Unsubscribe
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function isNotificationKind(value: unknown): value is NotificationKind {
  return typeof value === 'string' && (NOTIFICATION_KINDS as readonly string[]).includes(value)
}

function invalid(message: string): never {
  throw new AppError('validation', message)
}

function boundedText(value: unknown, max: number, label: string): string {
  if (typeof value !== 'string') invalid(`Notification ${label} must be a string.`)
  const text = value.trim()
  if (text.length === 0 || text.length > max)
    invalid(`Notification ${label} must contain 1 to ${max} characters.`)
  return text
}

/**
 * Strict parser for an application notification (rules 2-3): exactly
 * `{kind, title, message}`, a known kind, a 1-80 character title and a 1-300
 * character message after trimming. A longer app message is rejected, never cut.
 */
export function parseAppNotificationInput(value: unknown): AppNotificationInput {
  if (!isRecord(value)) invalid('Notification must be an object.')
  if (Object.keys(value).some((key) => key !== 'kind' && key !== 'title' && key !== 'message'))
    invalid('Notification has unknown fields.')
  if (!isNotificationKind(value.kind)) invalid('Notification kind must be info, success or error.')
  return {
    kind: value.kind,
    title: boundedText(value.title, NOTIFICATION_TITLE_MAX, 'title'),
    message: boundedText(value.message, NOTIFICATION_MESSAGE_MAX, 'message'),
  }
}

function isNotificationSource(value: unknown): value is NotificationSource {
  if (!isRecord(value)) return false
  if (value.type === 'app') return true
  return value.type === 'plugin' && typeof value.pluginId === 'string'
}

function isAppNotification(value: unknown): value is AppNotification {
  return (
    isRecord(value) &&
    typeof value.id === 'string' &&
    isNotificationKind(value.kind) &&
    typeof value.title === 'string' &&
    typeof value.message === 'string' &&
    typeof value.createdAt === 'string' &&
    isNotificationSource(value.source) &&
    typeof value.read === 'boolean'
  )
}

/** Preload filter for `notifications:changed` (spec Failure and edge behavior). */
export function isNotificationsSnapshot(value: unknown): value is NotificationsSnapshot {
  return (
    isRecord(value) &&
    Array.isArray(value.notifications) &&
    value.notifications.every(isAppNotification) &&
    typeof value.unreadCount === 'number' &&
    Number.isSafeInteger(value.unreadCount) &&
    value.unreadCount >= 0
  )
}
