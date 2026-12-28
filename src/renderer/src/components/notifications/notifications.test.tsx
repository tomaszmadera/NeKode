import type {
  AppNotification,
  NotificationKind,
  NotificationsApi,
  NotificationsSnapshot,
} from '@shared/contracts/notifications-contract'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { useEffect, useRef } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { entryTime, NotificationCenter } from './NotificationCenter'
import { NotificationToasts, TOAST_TIMEOUT_MS } from './NotificationToasts'
import { type NotificationAction, useNotificationActions } from './useNotificationActions'
import { useNotifications } from './useNotifications'
import { toastLift } from './useToastStack'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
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
    show: vi.fn(async (input) => {
      const entry = { ...note(input.kind, input.message), title: input.title }
      push([...history, entry])
      return entry
    }),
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

let showNotification: ReturnType<typeof useNotificationActions>['show']

function Harness({ api }: { api: NotificationsApi }): React.JSX.Element {
  const notifications = useNotificationActions(api, useNotifications(api))
  showNotification = notifications.show
  return (
    <>
      <button type="button">Outside</button>
      <NotificationCenter notifications={notifications} />
      <NotificationToasts
        toasts={notifications.toasts}
        actionOf={(id) => notifications.actions.get(id)}
        onAction={(id) => void notifications.runAction(id)}
        onClose={notifications.closeToast}
      />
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
  it('labels the bell with the badge text, at most 99+ (notification-center.bell)', async () => {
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
    expect(screen.getByRole('button', { name: 'Notifications, 99+ unread' }).textContent).toBe(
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
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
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
    expect(within(dialog).getByRole('alert').textContent).toBe('Cannot load notifications.')
    expect(within(dialog).queryByText('No notifications')).toBeNull()
    fake.add(note('info', 'arrived'))
    expect(within(dialog).queryByRole('alert')).toBeNull()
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
    expect(within(dialog).queryByRole('alert')).toBeNull()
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

describe('notification center rules of the designs prototype', () => {
  it.each([
    ['2026-12-28T00:00:00', /^\d/],
    ['2026-12-27T23:59:00', /^Yesterday, \d/],
    ['2026-12-27T00:00:00', /^Yesterday, \d/],
    ['2026-12-26T23:59:00', /^Dec 26, \d{1,2}\D/],
    ['2025-12-22T23:45:00', /^Dec 22, 2025, \d/],
  ])('dates %s seen on Dec 28, 2026 (notification-center.older)', (at, expected) => {
    expect(entryTime(new Date(at).toISOString(), new Date('2026-12-28T10:00:00'))).toMatch(expected)
  })

  it('moves focus to the next Dismiss and keeps it in the center after the last (notification-center.dismiss)', async () => {
    await renderHarness([note('info', 'oldest'), note('info', 'middle'), note('info', 'newest')])
    fireEvent.click(screen.getByRole('button', { name: /^Notifications/ }))
    await act(async () => undefined)
    const dialog = screen.getByRole('dialog', { name: 'Notifications' })
    const dismiss = async (): Promise<string | null | undefined> => {
      await act(async () => fireEvent.click(document.activeElement as HTMLElement))
      return document.activeElement?.closest('li')?.querySelector('.notification-message')
        ?.textContent
    }
    const middle = within(dialog).getByText('middle').closest('li') as HTMLElement
    within(middle).getByRole('button', { name: 'Dismiss' }).focus()
    expect(await dismiss()).toBe('oldest')
    expect(await dismiss()).toBe('newest')
    await dismiss()
    expect(document.activeElement).toBe(dialog)
  })

  it('reads a failed history again with Try again (notification-center.error, retry)', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const fake = fakeApi([earlier(note('info', 'kept'))])
    vi.mocked(fake.api.list).mockRejectedValueOnce(new Error('raw reason'))
    vi.mocked(fake.api.markAllRead).mockResolvedValue(undefined)
    render(<Harness api={fake.api} />)
    await act(async () => undefined)
    fireEvent.click(screen.getByRole('button', { name: 'Notifications' }))
    const dialog = screen.getByRole('dialog', { name: 'Notifications' })
    expect(within(dialog).getByRole('alert').textContent).toBe('Cannot load notifications.')
    const history = await fake.api.list()
    let answer: (snapshot: NotificationsSnapshot) => void = () => undefined
    vi.mocked(fake.api.list).mockReturnValueOnce(
      new Promise((resolve) => {
        answer = resolve
      }),
    )
    fireEvent.click(within(dialog).getByRole('button', { name: 'Try again' }))
    expect(document.activeElement).toBe(dialog)
    expect(within(dialog).getByText('Loading notifications…')).toBeTruthy()
    expect(within(dialog).queryByRole('alert')).toBeNull()
    expect(within(dialog).queryByText('No notifications')).toBeNull()
    await act(async () => answer(history))
    expect(within(dialog).getByText('kept')).toBeTruthy()
    expect(within(dialog).queryByText('Loading notifications…')).toBeNull()
  })

  it('lists a new notification first and read, without a toast or a focus change (notification-center.new-while-open)', async () => {
    const fake = await renderHarness([note('info', 'before')])
    fireEvent.click(screen.getByRole('button', { name: /^Notifications/ }))
    await act(async () => undefined)
    const dialog = screen.getByRole('dialog', { name: 'Notifications' })
    const dismiss = within(dialog).getByRole('button', { name: 'Dismiss' })
    dismiss.focus()
    fake.add(note('error', 'while open'))
    await act(async () => undefined)
    expect(dialog.querySelector('.notification-message')?.textContent).toBe('while open')
    expect(toasts()).toHaveLength(0)
    expect(fake.api.markAllRead).toHaveBeenCalledTimes(2)
    expect(within(dialog).getByText('Error: Quick notes. while open')).toBeTruthy()
    expect(document.activeElement).toBe(dismiss)
    fireEvent.keyDown(dialog, { key: 'Escape' })
    expect(screen.getByRole('button', { name: 'Notifications' })).toBeTruthy()
    fake.add(note('info', 'after closing'))
    expect(toasts()).toHaveLength(1)
  })

  it('closes every toast when the center opens (notification-popup.open-center)', async () => {
    const fake = await renderHarness()
    fake.add(note('error', 'a'), note('info', 'b'))
    expect(toasts()).toHaveLength(2)
    fireEvent.click(screen.getByRole('button', { name: /^Notifications/ }))
    expect(toasts()).toHaveLength(0)
    expect(document.querySelectorAll('.notification-list li')).toHaveLength(2)
  })
})

describe('toast focus return (notification-popup.focus-return)', () => {
  const closeButton = (index: number) =>
    within(toasts()[index]).getByRole('button', { name: 'Dismiss notification' })

  it('goes to the next toast by keyboard and back to the start after the last', async () => {
    const fake = await renderHarness()
    fake.add(note('error', 'a'), note('error', 'b'), note('error', 'c'))
    const outside = screen.getByRole('button', { name: 'Outside' })
    outside.focus()
    act(() => closeButton(1).focus())
    fireEvent.keyDown(closeButton(1), { key: 'Escape' })
    expect(toasts()).toHaveLength(2)
    expect(document.activeElement).toBe(closeButton(1))
    fireEvent.click(closeButton(1), { detail: 0 })
    expect(document.activeElement).toBe(closeButton(0))
    fireEvent.click(closeButton(0), { detail: 0 })
    expect(document.activeElement).toBe(outside)
  })

  it('leaves the focus where it was when closed by mouse, also from inside a toast', async () => {
    const fake = await renderHarness()
    fake.add(note('error', 'a'), note('error', 'b'), note('error', 'c'))
    const outside = screen.getByRole('button', { name: 'Outside' })
    outside.focus()
    expect(fireEvent.mouseDown(closeButton(0))).toBe(false)
    fireEvent.click(closeButton(0), { detail: 1 })
    expect(document.activeElement).toBe(outside)
    act(() => closeButton(0).focus())
    fireEvent.click(closeButton(0), { detail: 1 })
    expect(toasts()).toHaveLength(1)
    expect(document.activeElement).toBe(outside)
  })

  it('keeps a focused toast while another application has the focus', async () => {
    const fake = await renderHarness()
    vi.useFakeTimers()
    fake.add(note('success', 'a'))
    const close = closeButton(0)
    act(() => close.focus())
    // A window that loses the focus blurs its element, which stays the active one.
    fireEvent.blur(close)
    act(() => vi.advanceTimersByTime(TOAST_TIMEOUT_MS * 2))
    expect(document.activeElement).toBe(close)
    act(() => screen.getByRole('button', { name: 'Outside' }).focus())
    act(() => vi.advanceTimersByTime(TOAST_TIMEOUT_MS))
    expect(toasts()).toHaveLength(0)
  })

  it('goes to the bell when the earlier element is gone', async () => {
    const fake = await renderHarness()
    fake.add(note('error', 'a'))
    const gone = document.body.appendChild(document.createElement('button'))
    gone.focus()
    act(() => closeButton(0).focus())
    gone.remove()
    fireEvent.keyDown(closeButton(0), { key: 'Escape' })
    expect(document.activeElement).toBe(screen.getByRole('button', { name: /^Notifications/ }))
  })
})

describe('toast placement', () => {
  const box = (left: number, top: number, width: number, height: number) => ({
    left,
    top,
    right: left + width,
    bottom: top + height,
  })
  // A 360 by 100 stack in the corner of a 1000 by 800 window.
  const corner = box(628, 664, 360, 100)

  it.each([
    ['a covered button', box(700, 700, 80, 30), false, 72],
    ['a covered field', box(700, 700, 80, 30), true, 72],
    ['an element beside the stack', box(100, 700, 80, 30), false, 0],
    ['an element above the stack', box(700, 600, 80, 30), false, 0],
    ['a taller element, partly visible', box(0, 100, 1000, 690), false, 0],
    ['a taller field', box(600, 500, 400, 290), true, 272],
    ['a field taller than the window: up to the top edge', box(600, 0, 400, 800), true, 656],
  ])('lifts for %s (notification-popup.make-room)', (_, target, isField, expected) => {
    expect(toastLift(corner, target, isField)).toBe(expected)
  })

  /** Places `element`; the stack reports its corner minus the current lift. */
  function layOut(boxes: Map<Element, ReturnType<typeof box>>): void {
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: Element,
    ) {
      if (!this.matches('.notification-toasts'))
        return (boxes.get(this) ?? box(0, 0, 0, 0)) as DOMRect
      const { left, top } = corner
      return box(left, top - lift(), 360, 100) as DOMRect
    })
  }
  const lift = () =>
    Number.parseFloat(
      document
        .querySelector<HTMLElement>('.notification-toasts')
        ?.style.getPropertyValue('--toast-lift') || '0',
    )

  it('moves for keyboard focus only and returns to the corner (notification-popup.make-room)', async () => {
    const fake = await renderHarness()
    const outside = screen.getByRole('button', { name: 'Outside' })
    const bell = screen.getByRole('button', { name: 'Notifications' })
    layOut(new Map([[outside, box(700, 700, 80, 30)]]))
    fireEvent.pointerDown(outside)
    outside.focus()
    fake.add(note('error', 'a'))
    expect(lift()).toBe(0)
    bell.focus()
    fireEvent.keyDown(bell, { key: 'Tab' })
    outside.focus()
    expect(lift()).toBe(72)
    fake.add(note('error', 'b'))
    expect(lift()).toBe(72)
    bell.focus()
    expect(lift()).toBe(0)
  })

  it('ignores an earlier key press when the mouse sets the focus', async () => {
    const fake = await renderHarness()
    const outside = screen.getByRole('button', { name: 'Outside' })
    layOut(new Map([[outside, box(700, 700, 80, 30)]]))
    fake.add(note('error', 'a'))
    fireEvent.keyDown(document.body, { key: 'Tab' })
    fireEvent.pointerDown(outside)
    outside.focus()
    expect(lift()).toBe(0)
  })

  it('makes room when a toast appears over an element that already has keyboard focus', async () => {
    const fake = await renderHarness()
    const outside = screen.getByRole('button', { name: 'Outside' })
    layOut(new Map([[outside, box(700, 700, 80, 30)]]))
    fireEvent.keyDown(document.body, { key: 'Tab' })
    outside.focus()
    expect(lift()).toBe(0)
    fake.add(note('error', 'a'))
    expect(lift()).toBe(72)
  })

  it('follows a field that grows while typing, also one clicked by mouse (notification-popup.field-grows)', async () => {
    const fake = await renderHarness()
    const field = document.body.appendChild(document.createElement('textarea'))
    const boxes = new Map([[field as Element, box(700, 740, 200, 24)]])
    layOut(boxes)
    fireEvent.pointerDown(field)
    field.focus()
    fake.add(note('error', 'a'))
    expect(lift()).toBe(0)
    fireEvent.keyDown(field, { key: 'x' })
    fireEvent.input(field)
    expect(lift()).toBe(32)
    boxes.set(field, box(700, 700, 200, 64))
    fireEvent.input(field)
    expect(lift()).toBe(72)
    field.remove()
  })

  it('counts the whole cursor row of a terminal when the user types there', async () => {
    const fake = await renderHarness()
    const terminal = document.body.appendChild(document.createElement('div'))
    terminal.className = 'xterm'
    const input = terminal.appendChild(document.createElement('textarea'))
    input.className = 'xterm-helper-textarea'
    // The cursor stands far left of the toasts; its row runs under them.
    layOut(
      new Map<Element, ReturnType<typeof box>>([
        [terminal, box(250, 100, 740, 660)],
        [input, box(260, 720, 8, 16)],
      ]),
    )
    fireEvent.pointerDown(terminal)
    input.focus()
    fake.add(note('error', 'a'))
    fireEvent.keyDown(input, { key: 'Control' })
    expect(lift()).toBe(0)
    fireEvent.keyDown(input, { key: 'x' })
    expect(lift()).toBe(52)
    terminal.remove()
  })

  it('closes a success toast after the dialog it had focus in unmounts', async () => {
    function Modal(): React.JSX.Element {
      const dialog = useRef<HTMLDialogElement>(null)
      useEffect(() => dialog.current?.showModal(), [])
      return <dialog ref={dialog} />
    }
    const fake = fakeApi()
    const view = render(
      <>
        <Harness api={fake.api} />
        <Modal />
      </>,
    )
    await act(async () => undefined)
    vi.useFakeTimers()
    fake.add(note('success', 'a'))
    expect(toasts()[0].closest('dialog')).not.toBeNull()
    act(() => within(toasts()[0]).getByRole('button').focus())
    await act(async () => view.rerender(<Harness api={fake.api} />))
    expect(toasts()[0].closest('dialog')).toBeNull()
    act(() => vi.advanceTimersByTime(TOAST_TIMEOUT_MS))
    expect(toasts()).toHaveLength(0)
  })

  it('stands in the newest native modal dialog and survives its removal (notification-popup.over-window)', async () => {
    const fake = await renderHarness()
    fake.add(note('error', 'a'))
    const [toast] = toasts()
    const open = async () => {
      const dialog = document.body.appendChild(document.createElement('dialog'))
      await act(async () => dialog.showModal())
      return dialog
    }
    const first = await open()
    const second = await open()
    expect(toast.closest('dialog')).toBe(second)
    await act(async () => second.remove())
    expect(toast.closest('dialog')).toBe(first)
    await act(async () => first.close())
    expect(toast.isConnected).toBe(true)
    expect(toast.closest('dialog')).toBeNull()
    first.remove()
  })
})

// Expected results: spec kanban-ai-dictation, Task from the toolbar microphone, rule 7.
describe('notification with a button', () => {
  const failed = { kind: 'error', title: 'Task not added in Demo', message: 'No answer.' } as const
  const bell = () => screen.getByRole('button', { name: /^Notifications/ })
  const center = () => within(screen.getByRole('dialog'))
  const openButton = () => screen.getByRole('button', { name: 'Open in New task' })

  async function showFailed(run: NotificationAction['run'] = vi.fn(async () => true)) {
    await act(() =>
      showNotification(failed, { label: 'Open in New task', note: 'Words kept.', run }),
    )
    return run
  }

  it('works once in a toast, which then goes away with its notification', async () => {
    const fake = await renderHarness()
    const run = await showFailed()
    const button = openButton()
    await act(async () => {
      fireEvent.click(button)
      fireEvent.click(button)
    })
    expect(run).toHaveBeenCalledOnce()
    expect(toasts()).toHaveLength(0)
    expect(fake.api.dismiss).toHaveBeenCalledOnce()
    fireEvent.click(bell())
    expect(center().getByText('No notifications')).toBeTruthy()
  })

  it('stays with its button when the job could not be done', async () => {
    const fake = await renderHarness()
    const run = await showFailed(vi.fn(async () => false))
    await act(async () => fireEvent.click(openButton()))
    expect(toasts()).toHaveLength(1)
    await act(async () => fireEvent.click(openButton()))
    expect(run).toHaveBeenCalledTimes(2)
    expect(fake.api.dismiss).not.toHaveBeenCalled()
  })

  it('works in the center too, which then closes', async () => {
    await renderHarness()
    const run = await showFailed()
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss notification' }))
    fireEvent.click(bell())
    await act(async () => fireEvent.click(openButton()))
    expect(run).toHaveBeenCalledOnce()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('becomes a Dismissed row with Undo, announced, until the center closes', async () => {
    const fake = await renderHarness()
    await showFailed()
    await act(async () => fireEvent.click(bell()))
    await act(async () => fireEvent.click(center().getByRole('button', { name: 'Dismiss' })))
    expect(toasts()).toHaveLength(0)
    expect(center().getByText('Dismissed: Task not added in Demo')).toBeTruthy()
    expect(center().getByRole('status').textContent).toBe(
      'Dismissed: Task not added in Demo. Undo is available.',
    )
    expect(fake.api.dismiss).not.toHaveBeenCalled()

    const undo = () =>
      center().getByRole('button', { name: 'Undo dismissing Task not added in Demo' })
    await act(async () => fireEvent.click(undo()))
    expect(openButton()).toBeTruthy()
    expect(document.activeElement).toBe(center().getByRole('button', { name: 'Dismiss' }))
    expect(center().getByRole('status').textContent).toBe('')

    await act(async () => fireEvent.click(center().getByRole('button', { name: 'Dismiss' })))
    await act(async () => fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' }))
    expect(fake.api.dismiss).toHaveBeenCalledOnce()
    fireEvent.click(bell())
    expect(center().getByText('No notifications')).toBeTruthy()
  })

  it('announces a second Dismiss with the same title again', async () => {
    await renderHarness()
    await showFailed()
    await showFailed()
    await act(async () => fireEvent.click(bell()))
    const status = center().getByRole('status')
    const dismiss = () =>
      act(async () => fireEvent.click(center().getAllByRole('button', { name: 'Dismiss' })[0]))
    await dismiss()
    const first = status.firstElementChild
    const text = status.textContent
    await dismiss()
    expect(status.textContent).toBe(text)
    expect(status.firstElementChild).not.toBe(first)
  })

  it('is skipped as a Dismissed row when the focus goes to the next Dismiss', async () => {
    await renderHarness([note('info', 'c'), note('info', 'b'), note('info', 'a')])
    await showFailed()
    await act(async () => fireEvent.click(bell()))
    const dismissOf = (text: string) =>
      within(center().getByText(text).closest('li') as HTMLElement).getByRole('button', {
        name: 'Dismiss',
      })
    await act(async () => fireEvent.click(dismissOf('No answer. Words kept.')))
    act(() => dismissOf('a').focus())
    await act(async () => fireEvent.click(dismissOf('a')))
    expect(document.activeElement).toBe(dismissOf('b'))
  })

  it('Clear all removes the others and leaves its row with Undo', async () => {
    const fake = await renderHarness([note('info', 'Plain')])
    await showFailed()
    await act(async () => fireEvent.click(bell()))
    const clearAll = center().getByRole<HTMLButtonElement>('button', { name: 'Clear all' })
    await act(async () => fireEvent.click(clearAll))
    expect(fake.api.clear).not.toHaveBeenCalled()
    expect(center().queryByText('Plain')).toBeNull()
    expect(center().getByText('Dismissed: Task not added in Demo')).toBeTruthy()
    expect(clearAll.disabled).toBe(true)
  })

  it('loses the button and its note after a reload', async () => {
    const fake = await renderHarness()
    await showFailed()
    expect(toasts()[0].textContent).toContain('No answer. Words kept.')
    fireEvent.click(bell())
    expect(center().getByText('No answer. Words kept.')).toBeTruthy()
    cleanup()
    render(<Harness api={fake.api} />)
    await act(async () => undefined)
    fireEvent.click(bell())
    expect(center().getByText('Task not added in Demo')).toBeTruthy()
    expect(center().getByText('No answer.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Open in New task' })).toBeNull()
  })
})
