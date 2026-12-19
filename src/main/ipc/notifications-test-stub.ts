import { vi } from 'vitest'
import type { AppServices } from './service-registry'

export function notificationsTestStub(): AppServices['notifications'] {
  return {
    show: vi.fn((input) => ({
      ...input,
      id: 'n1',
      createdAt: '2026-12-19T10:00:00.000Z',
      source: { type: 'app' as const },
      read: false,
    })),
    list: vi.fn(() => ({ notifications: [], unreadCount: 0 })),
    dismiss: vi.fn(),
    clear: vi.fn(),
    markAllRead: vi.fn(),
    onChanged: vi.fn(() => () => undefined),
  }
}
