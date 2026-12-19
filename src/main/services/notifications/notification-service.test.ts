import type { NotificationsSnapshot } from '@shared/contracts/notifications-contract'
import { describe, expect, it } from 'vitest'
import { NotificationService } from './notification-service'

function service() {
  let sequence = 0
  let clock = Date.parse('2026-12-19T10:00:00.000Z')
  const store = new NotificationService({
    createId: () => {
      sequence += 1
      return `n${sequence}`
    },
    now: () => {
      clock += 1000
      return new Date(clock)
    },
  })
  const pushes: NotificationsSnapshot[] = []
  store.onChanged((snapshot) => pushes.push(snapshot))
  return { store, pushes }
}

const copied = { kind: 'success', title: 'Quick notes', message: 'Note copied' } as const

describe('NotificationService', () => {
  it('assigns id, creation time, app source and unread state, then pushes the snapshot', () => {
    const { store, pushes } = service()
    const created = store.show({ ...copied, message: '  Note copied  ' })
    expect(created).toEqual({
      id: 'n1',
      kind: 'success',
      title: 'Quick notes',
      message: 'Note copied',
      createdAt: '2026-12-19T10:00:01.000Z',
      source: { type: 'app' },
      read: false,
    })
    expect(pushes).toEqual([{ notifications: [created], unreadCount: 1 }])
    expect(store.list()).toEqual(pushes[0])
  })

  it('keeps at most 100 notifications and drops the oldest first (rule 4)', () => {
    const { store } = service()
    for (let index = 1; index <= 101; index += 1) store.show({ ...copied, message: `m${index}` })
    const { notifications, unreadCount } = store.list()
    expect(notifications).toHaveLength(100)
    expect(notifications[0].message).toBe('m2')
    expect(notifications[99].message).toBe('m101')
    expect(unreadCount).toBe(100)
  })

  it('marks every notification read once and pushes only on a change (rule 6)', () => {
    const { store, pushes } = service()
    store.show(copied)
    store.show({ ...copied, kind: 'error', message: 'Copy failed' })
    store.markAllRead()
    expect(store.list().unreadCount).toBe(0)
    expect(store.list().notifications.every((notification) => notification.read)).toBe(true)
    expect(pushes).toHaveLength(3)
    store.markAllRead()
    expect(pushes).toHaveLength(3)
    store.show(copied)
    expect(store.list().unreadCount).toBe(1)
  })

  it('removes one notification with dismiss and all with clear (rule 6)', () => {
    const { store, pushes } = service()
    store.show({ ...copied, message: 'first' })
    store.show({ ...copied, message: 'second' })
    store.dismiss('n1')
    expect(store.list().notifications.map((notification) => notification.id)).toEqual(['n2'])
    expect(pushes.at(-1)?.unreadCount).toBe(1)
    const before = pushes.length
    store.dismiss('n1')
    expect(pushes).toHaveLength(before)
    store.clear()
    expect(store.list()).toEqual({ notifications: [], unreadCount: 0 })
    expect(pushes.at(-1)).toEqual({ notifications: [], unreadCount: 0 })
  })

  it.each([
    ['a non-object', 'Note copied'],
    ['unknown fields', { ...copied, extra: true }],
    ['an unknown kind', { ...copied, kind: 'warning' }],
    ['an empty title', { ...copied, title: '   ' }],
    ['a title over 80 characters', { ...copied, title: 'x'.repeat(81) }],
    ['an empty message', { ...copied, message: ' \n ' }],
    ['an app message over 300 characters', { ...copied, message: 'x'.repeat(301) }],
    ['a non-string message', { ...copied, message: 5 }],
  ])('rejects %s with a typed validation error and stores nothing (rules 2-3)', (_, input) => {
    const { store, pushes } = service()
    expect(() => store.show(input as never)).toThrow(
      expect.objectContaining({ nekodeAppError: true, code: 'validation' }),
    )
    expect(store.list().notifications).toEqual([])
    expect(pushes).toEqual([])
  })

  it('accepts the bounds: an 80-character title and a 300-character app message', () => {
    const { store } = service()
    const created = store.show({ ...copied, title: 't'.repeat(80), message: 'm'.repeat(300) })
    expect(created.title).toHaveLength(80)
    expect(created.message).toHaveLength(300)
  })

  it('cuts a long plugin message to 299 characters plus an ellipsis and keeps the plugin source', () => {
    const { store } = service()
    const created = store.showFromPlugin({
      pluginId: 'docker',
      title: 'Docker',
      kind: 'info',
      message: `  ${'a'.repeat(299)}bcd  `,
    })
    expect(created.message).toBe(`${'a'.repeat(299)}…`)
    expect(created.message).toHaveLength(300)
    expect(created.source).toEqual({ type: 'plugin', pluginId: 'docker' })
    expect(created.title).toBe('Docker')
    const exact = store.showFromPlugin({
      pluginId: 'docker',
      title: 'Docker',
      kind: 'error',
      message: 'b'.repeat(300),
    })
    expect(exact.message).toBe('b'.repeat(300))
  })

  it('rejects an empty plugin message', () => {
    const { store } = service()
    expect(() =>
      store.showFromPlugin({ pluginId: 'docker', title: 'Docker', kind: 'info', message: '  ' }),
    ).toThrow(expect.objectContaining({ code: 'validation' }))
    expect(store.list().notifications).toEqual([])
  })

  it('returns copies so callers cannot change the stored history', () => {
    const { store } = service()
    store.show(copied)
    const snapshot = store.list()
    snapshot.notifications[0].read = true
    expect(store.list().unreadCount).toBe(1)
  })
})
