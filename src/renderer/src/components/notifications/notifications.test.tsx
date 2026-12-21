import type {
  AppNotification,
  NotificationKind,
  NotificationsApi,
  NotificationsSnapshot,
} from '@shared/contracts/notifications-contract'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { NotificationCenter } from './NotificationCenter'
import { NotificationToasts, TOAST_TIMEOUT_MS } from './NotificationToasts'
import { useNotifications } from './useNotifications'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

let sequence = 0
/** A notification main creates now (by the real or the fake clock). */
function note(kind: NotificationKind, message: string, read = false): AppNotification {
  sequence += 1
  return {
    id: `n${sequence}`,
    kind,
    title: 'Quick notes',
    message,
    createdAt: new Date().toISOString(),
    source: { type: 'app' },
    read,
  }
}

/** The same notification created a minute before the renderer subscribed. */
function earlier(entry: AppNotification): AppNotification {
  return { ...entry, createdAt: new Date(Date.now() - 60_000).toISOString() }
}

/** In-memory stand-in for the preload bridge; `push` plays a main-side change. */
function fakeApi(initial: AppNotification[] = []) {
  let history = initial
  const listeners = new Set<(snapshot: NotificationsSnapshot) => void>()
  const snapshot = (): NotificationsSnapshot => ({
    notifications: history,
    unreadCount: history.filter((entry) => !entry.read).length,
  })
  const push = (next: AppNotification[]) => {
    history = next
    for (const listener of listeners) listener(snapshot())
  }
  const api: NotificationsApi = {
    show: vi.fn(),
    list: vi.fn(async () => snapshot()),
    dismiss: vi.fn(async (id: string) => push(history.filter((entry) => entry.id !== id))),
    clear: vi.fn(async () => push([])),
    markAllRead: vi.fn(async () => push(history.map((entry) => ({ ...entry, read: true })))),
    onChanged: (callback) => {
      listeners.add(callback)
      return () => listeners.delete(callback)
    },
  }
  return {
    api,
    add: (...entries: AppNotification[]) => act(() => push([...history, ...entries])),
  }
}

function Harness({ api }: { api: NotificationsApi }): React.JSX.Element {
  const notifications = useNotifications(api)
  return (
    <>
      <button type="button">Outside</button>
      <NotificationCenter notifications={notifications} />
      <NotificationToasts toasts={notifications.toasts} onClose={notifications.closeToast} />
    </>
  )
}

async function renderHarness(initial: AppNotification[] = []) {
  const fake = fakeApi(initial.map(earlier))
  render(<Harness api={fake.api} />)
  await act(async () => undefined)
  return fake
}

/** Toasts in visual order: the live regions add no box and CSS `order` stacks them. */
function toasts(): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>('.notification-toast')].sort(
    (a, b) => Number(a.style.order) - Number(b.style.order),
  )
}

describe('notification toasts', () => {
  it('toasts only notifications created after load, with status and alert roles (rules 7, 10)', async () => {
    const fake = await renderHarness([note('info', 'Earlier')])
    expect(toasts()).toHaveLength(0)
    fake.add(note('success', 'Note copied'), note('error', 'Copy failed'))
    expect(screen.getByRole('status').textContent).toContain('Note copied')
    expect(screen.getByRole('alert').textContent).toContain('Copy failed')
    expect(toasts().map((toast) => toast.textContent)).toEqual([
      expect.stringContaining('Note copied'),
      expect.stringContaining('Copy failed'),
    ])
  })

  it('keeps an empty polite status region mounted and makes each error toast an alert (rule 10)', async () => {
    const fake = await renderHarness()
    const status = screen.getByRole('status')
    expect(status.getAttribute('aria-live')).toBe('polite')
    expect(status.childElementCount).toBe(0)
    expect(screen.queryByRole('alert')).toBeNull()
    fake.add(note('info', 'Saved'), note('error', 'Failed'))
    expect(screen.getByRole('status')).toBe(status)
    expect(status.textContent).toContain('Saved')
    expect(status.textContent).not.toContain('Failed')
    const alert = screen.getByRole('alert')
    expect(alert.classList.contains('notification-toast')).toBe(true)
    expect(alert.textContent).toContain('Failed')
  })

  it('stacks toasts of both regions in arrival order, newest at the bottom (rule 7)', async () => {
    const fake = await renderHarness()
    fake.add(note('error', 'first'), note('info', 'second'), note('success', 'third'))
    expect(
      toasts().map((toast) => toast.querySelector('.notification-message')?.textContent),
    ).toEqual(['first', 'second', 'third'])
  })

  it('renders title and message as plain text', async () => {
    const fake = await renderHarness()
    fake.add({ ...note('info', '<b>bold</b> **md**'), title: '<i>x</i>' })
    const [toast] = toasts()
    expect(toast.textContent).toContain('<b>bold</b> **md**')
    expect(toast.textContent).toContain('<i>x</i>')
    expect(toast.querySelector('b, i, strong')).toBeNull()
  })

  it('closes info and success toasts after 5 s and keeps error toasts (rule 8)', async () => {
    vi.useFakeTimers()
    const fake = await renderHarness()
    fake.add(note('success', 'Note copied'), note('error', 'Copy failed'))
    act(() => vi.advanceTimersByTime(TOAST_TIMEOUT_MS - 1))
    expect(toasts()).toHaveLength(2)
    act(() => vi.advanceTimersByTime(1))
    expect(screen.getByRole('status').childElementCount).toBe(0)
    act(() => vi.advanceTimersByTime(60_000))
    expect(screen.getByRole('alert').textContent).toContain('Copy failed')
    expect(fake.api.dismiss).not.toHaveBeenCalled()
  })

  it('pauses on hover and restarts the full 5 s after the pointer leaves (rule 8)', async () => {
    vi.useFakeTimers()
    const fake = await renderHarness()
    fake.add(note('info', 'Hover me'))
    act(() => vi.advanceTimersByTime(4000))
    fireEvent.mouseEnter(toasts()[0])
    act(() => vi.advanceTimersByTime(30_000))
    expect(toasts()).toHaveLength(1)
    fireEvent.mouseLeave(toasts()[0])
    act(() => vi.advanceTimersByTime(TOAST_TIMEOUT_MS - 1))
    expect(toasts()).toHaveLength(1)
    act(() => vi.advanceTimersByTime(1))
    expect(toasts()).toHaveLength(0)
  })

  it('pauses while keyboard focus is inside and restarts after it leaves (rule 8)', async () => {
    vi.useFakeTimers()
    const fake = await renderHarness()
    fake.add(note('success', 'Focus me'))
    const close = screen.getByRole('button', { name: 'Dismiss notification' })
    act(() => close.focus())
    act(() => vi.advanceTimersByTime(30_000))
    expect(toasts()).toHaveLength(1)
    act(() => screen.getByRole('button', { name: 'Outside' }).focus())
    act(() => vi.advanceTimersByTime(TOAST_TIMEOUT_MS - 1))
    expect(toasts()).toHaveLength(1)
    act(() => vi.advanceTimersByTime(1))
    expect(toasts()).toHaveLength(0)
  })

  it('shows at most 3 toasts; a fourth removes the oldest and the history keeps it (rule 7)', async () => {
    const fake = await renderHarness()
    fake.add(note('error', 'one'), note('error', 'two'), note('error', 'three'))
    fake.add(note('error', 'four'))
    expect(
      toasts().map((toast) => toast.querySelector('.notification-message')?.textContent),
    ).toEqual(['two', 'three', 'four'])
    fireEvent.click(screen.getByRole('button', { name: /^Notifications/ }))
    const dialog = screen.getByRole('dialog', { name: 'Notifications' })
    expect(within(dialog).getByText('one')).toBeTruthy()
  })

  it('closes with the labelled button or Escape without removing history and never takes focus (rule 9)', async () => {
    const fake = await renderHarness()
    const outside = screen.getByRole('button', { name: 'Outside' })
    outside.focus()
    fake.add(note('error', 'first'), note('error', 'second'))
    expect(document.activeElement).toBe(outside)
    const [first, second] = screen.getAllByRole('button', { name: 'Dismiss notification' })
    fireEvent.click(first)
    expect(screen.queryByText('first')).toBeNull()
    second.focus()
    fireEvent.keyDown(second, { key: 'Escape' })
    expect(toasts()).toHaveLength(0)
    expect(fake.api.dismiss).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Notifications, 2 unread' })).toBeTruthy()
  })

  it('toasts a notification pushed before the history read answers, but not older ones', async () => {
    const old = earlier(note('info', 'Earlier'))
    const fake = fakeApi([old])
    let answer: (snapshot: NotificationsSnapshot) => void = () => undefined
    vi.mocked(fake.api.list).mockReturnValueOnce(
      new Promise((resolve) => {
        answer = resolve
      }),
    )
    render(<Harness api={fake.api} />)
    const pushed = note('success', 'Pushed first')
    fake.add(pushed)
    expect(toasts().map((toast) => toast.textContent)).toEqual([
      expect.stringContaining('Pushed first'),
    ])
    // Main answered `list` after creating the notification, so the reply has it.
    await act(async () => answer({ notifications: [old, pushed], unreadCount: 2 }))
    expect(toasts().map((toast) => toast.textContent)).toEqual([
      expect.stringContaining('Pushed first'),
    ])
  })

  it('toasts a notification created after subscribing that only the list reply carries', async () => {
    const old = earlier(note('info', 'Earlier'))
    const fake = fakeApi([old])
    let answer: (snapshot: NotificationsSnapshot) => void = () => undefined
    vi.mocked(fake.api.list).mockReturnValueOnce(
      new Promise((resolve) => {
        answer = resolve
      }),
    )
    render(<Harness api={fake.api} />)
    const created = note('success', 'Created during the read')
    await act(async () => answer({ notifications: [old, created], unreadCount: 2 }))
    expect(toasts().map((toast) => toast.textContent)).toEqual([
      expect.stringContaining('Created during the read'),
    ])
  })

  it('drops a toast whose notification left the history', async () => {
    const fake = await renderHarness()
    const entry = note('error', 'gone')
    fake.add(entry)
    await act(async () => fake.api.dismiss(entry.id))
    expect(toasts()).toHaveLength(0)
  })
})

describe('notification center', () => {
  it('labels the bell with the unread count and caps the badge at 99+ (rule 11)', async () => {
    const fake = await renderHarness()
    const bell = screen.getByRole('button', { name: 'Notifications' })
    expect(bell).toBeTruthy()
    // Same 20 by 20 button and 13 px icon as the other status-bar icons.
    expect(bell.className).toContain('h-5')
    expect(bell.className).toContain('w-5')
    expect(bell.querySelector('svg')?.getAttribute('width')).toBe('13')
    expect(bell.getAttribute('title')).toBe('Notifications')
    expect(document.querySelector('.notification-badge')).toBeNull()
    fake.add(note('info', 'a'), note('info', 'b'))
    expect(screen.getByRole('button', { name: 'Notifications, 2 unread' }).textContent).toBe('2')
    fake.add(...Array.from({ length: 98 }, (_, index) => note('info', `m${index}`)))
    expect(screen.getByRole('button', { name: 'Notifications, 100 unread' }).textContent).toBe(
      '99+',
    )
  })

  it('opens with focus inside, marks all read and lists newest first (rules 6, 12, 13)', async () => {
    const fake = await renderHarness([note('info', 'older'), note('error', 'newer')])
    const bell = screen.getByRole('button', { name: 'Notifications, 2 unread' })
    fireEvent.click(bell)
    const dialog = screen.getByRole('dialog', { name: 'Notifications' })
    expect(dialog.contains(document.activeElement)).toBe(true)
    expect(fake.api.markAllRead).toHaveBeenCalledTimes(1)
    await act(async () => undefined)
    expect(screen.getByRole('button', { name: 'Notifications' })).toBe(bell)
    const messages = [...dialog.querySelectorAll('.notification-message')].map(
      (element) => element.textContent,
    )
    expect(messages).toEqual(['newer', 'older'])
    expect(dialog.querySelectorAll('time')).toHaveLength(2)
  })

  it('removes entries with Dismiss and Clear all, then shows No notifications (rule 12)', async () => {
    const fake = await renderHarness([note('info', 'keep'), note('info', 'drop')])
    fireEvent.click(screen.getByRole('button', { name: /^Notifications/ }))
    const dialog = screen.getByRole('dialog', { name: 'Notifications' })
    const dropRow = within(dialog).getByText('drop').closest('li') as HTMLElement
    await act(async () => fireEvent.click(within(dropRow).getByRole('button', { name: 'Dismiss' })))
    expect(fake.api.dismiss).toHaveBeenCalledWith(expect.stringMatching(/^n\d+$/))
    expect(within(dialog).queryByText('drop')).toBeNull()
    expect(dialog.contains(document.activeElement)).toBe(true)
    await act(async () =>
      fireEvent.click(within(dialog).getByRole('button', { name: 'Clear all' })),
    )
    expect(fake.api.clear).toHaveBeenCalledTimes(1)
    expect(within(dialog).getByText('No notifications')).toBeTruthy()
  })

  it.each([
    ['Escape', () => fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })],
    [
      'the close control',
      () => fireEvent.click(screen.getByRole('button', { name: 'Close notifications' })),
    ],
    [
      'an outside click',
      () => fireEvent.mouseDown(document.querySelector('.notification-backdrop') as HTMLElement),
    ],
  ])('closes with %s and returns focus to the bell (rule 13)', async (_, closeIt) => {
    await renderHarness()
    const bell = screen.getByRole('button', { name: 'Notifications' })
    fireEvent.click(bell)
    expect(screen.getByRole('dialog')).toBeTruthy()
    closeIt()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(bell)
  })

  it('keeps a failed history read visible in the center until a push replaces the history', async () => {
    const fake = fakeApi()
    vi.mocked(fake.api.list).mockRejectedValueOnce({
      nekodeAppError: true,
      code: 'unknown',
      message: 'History unavailable.',
    })
    vi.mocked(fake.api.markAllRead).mockResolvedValueOnce(undefined)
    render(<Harness api={fake.api} />)
    await act(async () => undefined)
    fireEvent.click(screen.getByRole('button', { name: 'Notifications' }))
    await act(async () => undefined)
    expect(fake.api.markAllRead).toHaveBeenCalledTimes(1)
    const dialog = screen.getByRole('dialog', { name: 'Notifications' })
    expect(within(dialog).getByRole('alert').textContent).toBe('History unavailable.')
    expect(within(dialog).queryByText('No notifications')).toBeNull()
    fake.add(note('info', 'arrived'))
    expect(within(dialog).queryByText('History unavailable.')).toBeNull()
    expect(within(dialog).getByText('arrived')).toBeTruthy()
  })

  it('ignores a failed history read that answers after a push replaced the history', async () => {
    const fake = fakeApi()
    let fail: (reason: unknown) => void = () => undefined
    vi.mocked(fake.api.list).mockReturnValueOnce(
      new Promise((_, reject) => {
        fail = reject
      }),
    )
    // Opening the center must not push a fresh history that would hide the error.
    vi.mocked(fake.api.markAllRead).mockResolvedValueOnce(undefined)
    render(<Harness api={fake.api} />)
    fake.add(note('info', 'pushed first'))
    await act(async () =>
      fail({ nekodeAppError: true, code: 'unknown', message: 'History unavailable.' }),
    )
    fireEvent.click(screen.getByRole('button', { name: /^Notifications/ }))
    const dialog = screen.getByRole('dialog', { name: 'Notifications' })
    expect(within(dialog).queryByText('History unavailable.')).toBeNull()
    expect(within(dialog).getByText('pushed first')).toBeTruthy()
  })

  it('shows a failed notification call inside the center', async () => {
    const fake = await renderHarness([note('info', 'entry', true)])
    vi.mocked(fake.api.clear).mockRejectedValueOnce({
      nekodeAppError: true,
      code: 'unknown',
      message: 'Unexpected error.',
    })
    fireEvent.click(screen.getByRole('button', { name: 'Notifications' }))
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Clear all' })))
    const dialog = screen.getByRole('dialog', { name: 'Notifications' })
    expect(within(dialog).getByRole('alert').textContent).toBe('Unexpected error.')
  })
})
