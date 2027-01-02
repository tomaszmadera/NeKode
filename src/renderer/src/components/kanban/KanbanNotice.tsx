import type React from 'react'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { cn } from '../../lib/cn'
import { TEST_ID } from '../../lib/test-ids'

// Short message at the bottom of the board (spec kanban-adapter-interface,
// Task board prototype amendment rules 6, 8 and 13): one at a time, for a kept
// or discarded draft and for a confirmation. It lasts 10 s, stays while it has
// the pointer or the focus, and stands above notification toasts that it would
// overlap. The app shell has one too, above any open window, for the dictation;
// it stands at the bottom on the board and below the action row and an open Task
// progress panel elsewhere, and lets clicks through, so it blocks nothing (spec
// kanban-ai-dictation, Task from the toolbar microphone).

export const KANBAN_NOTICE_MS = 10_000
/** Free space between the message and a notification toast. */
const TOAST_GAP = 8
/** Free space below a shell message that a high panel pushes down. */
const WINDOW_GAP = 16
/** What a shell message stands below, except on the board. */
const BARS = '.nk-action-row, .task-progress-panel, .task-progress-session-panel'

/** What a message is about, for `clear` when it is no longer true. */
export type KanbanNoticeTopic = 'kept' | 'discarded' | 'info'

export interface KanbanNoticeMessage {
  id: number
  text: string
  topic: KanbanNoticeTopic
  undo?: () => void
}

export interface KanbanNoticeControl {
  notice: KanbanNoticeMessage | null
  notify: (text: string, options?: { topic?: KanbanNoticeTopic; undo?: () => void }) => void
  /** Removes the message when it has one of the topics; any message without topics. */
  clear: (...topics: KanbanNoticeTopic[]) => void
}

export function useKanbanNotice(): KanbanNoticeControl {
  const [notice, setNotice] = useState<KanbanNoticeMessage | null>(null)
  const nextId = useRef(0)
  const notify = useCallback<KanbanNoticeControl['notify']>((text, options = {}) => {
    nextId.current += 1
    setNotice({ id: nextId.current, text, topic: options.topic ?? 'info', undo: options.undo })
  }, [])
  const clear = useCallback<KanbanNoticeControl['clear']>((...topics) => {
    setNotice((current) =>
      current === null || (topics.length > 0 && !topics.includes(current.topic)) ? current : null,
    )
  }, [])
  return { notice, notify, clear }
}

type Edges = Pick<DOMRect, 'top' | 'right' | 'bottom' | 'left'>

/**
 * How far up the message moves to stand above the toasts it would overlap.
 * `box` is its place without a lift. It never moves back down from `lift`, so
 * `Undo` does not move from under the pointer when a toast closes.
 */
export function noticeLift(box: Edges, toasts: readonly Edges[], lift: number): number {
  const beside = toasts.filter((toast) => toast.left < box.right && toast.right > box.left)
  const covered = beside.some(
    (toast) => toast.top < box.bottom - lift && toast.bottom > box.top - lift,
  )
  if (!covered) return lift
  const above = box.bottom - Math.min(...beside.map((toast) => toast.top)) + TOAST_GAP
  // A stack as high as the window leaves no room above it.
  return Math.max(lift, Math.min(above, box.top - TOAST_GAP))
}

function NoticeMessage({
  notice,
  avoid,
  shell,
  underBars,
  onClose,
}: {
  notice: KanbanNoticeMessage
  /** Selector of what the message must not cover. */
  avoid: string
  shell: boolean
  /** Stands below the action row and an open Task progress panel, not at the bottom. */
  underBars: boolean
  onClose: () => void
}): React.JSX.Element {
  const { text, undo } = notice
  const boxRef = useRef<HTMLDivElement>(null)
  const undoRef = useRef<HTMLButtonElement>(null)
  const originRef = useRef<HTMLElement | null>(null)
  const [hovered, setHovered] = useState(false)
  const [focused, setFocused] = useState(false)
  const paused = hovered || focused

  useEffect(() => {
    if (paused) return
    const timer = window.setTimeout(onClose, KANBAN_NOTICE_MS)
    return () => window.clearTimeout(timer)
  }, [paused, onClose])

  useLayoutEffect(() => {
    const box = boxRef.current
    if (box === null) return
    const region = box.parentElement
    let lift = 0
    const place = (from: number): void => {
      if (underBars && region !== null) {
        const bars = [...document.querySelectorAll(BARS)]
        const under = Math.max(0, ...bars.map((bar) => bar.getBoundingClientRect().bottom))
        const lowest = window.innerHeight - box.offsetHeight - WINDOW_GAP
        region.style.top = under > 0 ? `${Math.min(under + TOAST_GAP, lowest)}px` : ''
      }
      const { top, right, bottom, left } = box.getBoundingClientRect()
      const toasts = [...document.querySelectorAll(avoid)]
      const next = noticeLift(
        { top: top + lift, right, bottom: bottom + lift, left },
        toasts.map((toast) => toast.getBoundingClientRect()),
        from,
      )
      if (next === lift) return
      lift = next
      box.style.transform = `translateY(-${lift}px)`
    }
    place(0)
    const observer = new MutationObserver(() => place(lift))
    observer.observe(document.body, { childList: true, subtree: true })
    const onResize = (): void => place(0)
    window.addEventListener('resize', onResize)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', onResize)
      // The board shown or left under the message changes its place.
      region?.style.removeProperty('top')
      box.style.removeProperty('transform')
      // The message goes away under the focus: give it back.
      if (box.contains(document.activeElement)) originRef.current?.focus()
    }
  }, [avoid, underBars])

  // Tab goes from the control that had the focus to Undo, and from Undo to the
  // control after it, so the message is in reach before it goes away.
  useEffect(() => {
    if (undo === undefined) return
    const { activeElement } = document
    const origin =
      activeElement instanceof HTMLElement && activeElement !== document.body ? activeElement : null
    originRef.current = origin
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Tab' || origin === null) return
      if (event.target === undoRef.current) {
        if (event.shiftKey) event.preventDefault()
        origin.focus()
      } else if (event.target === origin && !event.shiftKey) {
        event.preventDefault()
        undoRef.current?.focus()
      }
    }
    document.addEventListener('keydown', onKeyDown, true)
    return () => document.removeEventListener('keydown', onKeyDown, true)
  }, [undo])

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: hover and focus pause the timer of a message in a live region; its only control is a real button.
    <div
      ref={boxRef}
      className={cn(
        'nk-task-message flex max-w-[min(90%,480px)] items-center gap-3 rounded-[8px] border border-edge bg-dialog px-3 py-2 text-[13px] text-ink shadow-lg',
        shell && undo === undefined ? 'pointer-events-none' : 'pointer-events-auto',
      )}
      data-testid={TEST_ID.kanbanNotice}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
    >
      <span className="min-w-0 break-words">{text}</span>
      {undo !== undefined ? (
        <button
          ref={undoRef}
          type="button"
          className="nk-task-message-undo shrink-0 rounded-sm px-1 font-semibold text-accent underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink"
          data-testid={TEST_ID.kanbanNoticeUndo}
          onClick={() => {
            onClose()
            undo()
          }}
          onKeyDown={(event) => {
            if (event.key !== 'Escape') return
            event.preventDefault()
            event.stopPropagation()
            onClose()
          }}
        >
          Undo
        </button>
      ) : null}
    </div>
  )
}

/** The live region stays mounted, so each new message is announced. */
export function KanbanNotice({
  notice,
  onClose,
  shell = false,
  onBoard = false,
}: {
  notice: KanbanNoticeMessage | null
  onClose: () => void
  /** The message of the app shell: above windows, toasts and the board's message. */
  shell?: boolean
  /** The board is shown, so the shell message stays at the bottom, clear of the search. */
  onBoard?: boolean
}): React.JSX.Element {
  const underBars = shell && !onBoard
  return (
    <div
      aria-live="polite"
      className={cn(
        'pointer-events-none inset-x-0 flex justify-center',
        shell ? 'fixed z-[110]' : 'nk-board-notice absolute z-20',
        underBars ? 'top-20' : 'bottom-10',
      )}
    >
      {notice !== null ? (
        <NoticeMessage
          key={notice.id}
          notice={notice}
          avoid={shell ? '.notification-toast, .nk-board-notice > *' : '.notification-toast'}
          shell={shell}
          underBars={underBars}
          onClose={onClose}
        />
      ) : null}
    </div>
  )
}
