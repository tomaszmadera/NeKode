import { createContext, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { clampMenuPosition } from '../../lib/menu-position'
import { isBoardEscape } from '../kanban/kanban-board-logic'

/** Place under the action row for a panel that pushes the board down. */
export const TaskProgressSlot = createContext<HTMLElement | null>(null)

/** Open menu of the panel; it lives in the body and handles its own keys and clicks. */
const PANEL_MENU = '[data-task-progress-menu]'

/** What takes Escape while it is open. The scrim is in the page only with an open left drawer. */
const ESCAPE_OWNERS = '[role="menu"], [role="dialog"], dialog[open], .nk-left-drawer-overlay'

/** An open menu, dialog or drawer takes Escape before the panel and the task details. */
export function escapeHasOwner(): boolean {
  return [...document.querySelectorAll(ESCAPE_OWNERS)].some(
    // Other tabs and projects stay mounted without a box.
    (element) => !('checkVisibility' in element) || element.checkVisibility(),
  )
}

/** Least room below the title that stays on top: one step (2rem) above the faded edge (3rem). */
const LEAST_ROOM_REM = 5

/** The title stays on top of the scrolled session panel, unless it would cover the rest in a low one. */
function placeTitle(panel: HTMLElement): void {
  const title = panel.querySelector<HTMLElement>(':scope > .task-progress-header')
  if (title === null) return
  const rem = Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16
  const height = title.offsetHeight
  panel.toggleAttribute('data-title-on-top', panel.clientHeight - height >= LEAST_ROOM_REM * rem)
  panel.style.setProperty('--task-progress-title-height', `${height}px`)
}

function positionPanel(button: HTMLButtonElement, panel: HTMLElement): void {
  const gap = 8
  const anchor = button.getBoundingClientRect()
  const { innerHeight } = window
  const { left } = clampMenuPosition(anchor.left, gap, {
    menuWidth: panel.getBoundingClientRect().width,
    padding: gap,
  })

  const belowTop = Math.max(gap, anchor.bottom + gap)
  const aboveBottom = Math.max(gap, innerHeight - anchor.top + gap)
  const spaceBelow = Math.max(0, innerHeight - belowTop - gap)
  const spaceAbove = Math.max(0, innerHeight - aboveBottom - gap)
  // Leave room for the heading and a step, or the whole panel if it is shorter.
  const contentHeight = panel.scrollHeight + (panel.offsetHeight - panel.clientHeight)
  const minimumReadableHeight = Math.min(120, contentHeight)
  const openAbove = spaceBelow < minimumReadableHeight && spaceAbove > spaceBelow

  panel.style.left = `${left}px`
  panel.style.top = openAbove ? 'auto' : `${belowTop}px`
  panel.style.bottom = openAbove ? `${aboveBottom}px` : 'auto'
  panel.style.setProperty(
    '--task-progress-available-height',
    `${openAbove ? spaceAbove : spaceBelow}px`,
  )
}

/** Marks the sides where the steps go on outside the visible part of the timeline. */
function markTimelineEdges(panel: HTMLElement): void {
  const timeline = panel.querySelector<HTMLElement>('.task-progress-timeline')
  const frame = timeline?.parentElement
  if (!timeline || !frame) return
  const rest = timeline.scrollWidth - timeline.clientWidth
  frame.toggleAttribute('data-more-left', rest > 2 && timeline.scrollLeft > 2)
  frame.toggleAttribute('data-more-right', rest > 2 && timeline.scrollLeft < rest - 2)
}

/** `staysOpen`: a click outside leaves the panel open, so it is open beside other controls. */
export function useTaskProgressDisclosure(identity?: string, staysOpen = false) {
  const [disclosure, setDisclosure] = useState({ identity, isOpen: false })
  const isOpen = disclosure.identity === identity && disclosure.isOpen
  if (disclosure.identity !== identity) setDisclosure({ identity, isOpen: false })

  const buttonRef = useRef<HTMLButtonElement>(null)
  const panelRef = useRef<HTMLElement>(null)
  const panelId = useId()

  useEffect(() => {
    const button = buttonRef.current
    const panel = panelRef.current
    if (!isOpen || !button || !panel) return

    const close = (): void => {
      setDisclosure((previous) => ({ ...previous, isOpen: false }))
    }
    const closeOutside = (event: MouseEvent): void => {
      const target = event.target
      if (target instanceof Element && target.closest(PANEL_MENU) !== null) return
      if (target instanceof Node && !button.contains(target) && !panel.contains(target)) {
        close()
      }
    }

    const closeOnEscape = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || document.querySelector(PANEL_MENU) !== null) return
      const { target } = event
      // An open menu closes first (NEKODE-277 rule 3).
      if (target instanceof Element && target.closest('[role="menu"]') !== null) return
      // On its buttons a running task dictation is cancelled first.
      if (target instanceof Element && target.closest('[data-takes-escape]') !== null) return
      // A panel that stays open takes the key only in it and in the board below:
      // windows, menus, fields and all other surfaces keep their own Escape.
      const inside = target instanceof Node && (panel.contains(target) || button.contains(target))
      if (staysOpen && (escapeHasOwner() || !(inside || isBoardEscape(target)))) return
      event.preventDefault()
      event.stopPropagation()
      close()
      // From the details of a task the focus stays there, and the next Escape
      // goes back (NEKODE-277 rule 3).
      if (target instanceof Element && target.closest('[data-task-details]') !== null) return
      button.focus()
    }

    if (!staysOpen) document.addEventListener('click', closeOutside, true)
    window.addEventListener('keydown', closeOnEscape, true)
    return () => {
      document.removeEventListener('click', closeOutside, true)
      window.removeEventListener('keydown', closeOnEscape, true)
    }
  }, [isOpen, staysOpen])

  // Marks the panel and the list of records in it when their content goes on
  // below the visible part: the faded edge with an arrow in TaskProgressButton.css.
  useEffect(() => {
    const panel = panelRef.current
    if (!isOpen || !panel) return
    const update = (): void => {
      placeTitle(panel)
      markTimelineEdges(panel)
      for (const box of [panel, panel.querySelector('.task-progress-project-list')]) {
        if (box === null) continue
        const below = box.scrollHeight - box.clientHeight - box.scrollTop
        box.toggleAttribute('data-more-below', below > 2)
      }
    }
    update()
    const content = new MutationObserver(update)
    content.observe(panel, { childList: true, characterData: true, subtree: true })
    const size = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update)
    size?.observe(panel)
    // Scroll events do not bubble; the capture phase also gets those of the list and the timeline.
    panel.addEventListener('scroll', update, { capture: true, passive: true })
    window.addEventListener('resize', update)
    return () => {
      content.disconnect()
      size?.disconnect()
      panel.removeEventListener('scroll', update, true)
      window.removeEventListener('resize', update)
    }
  }, [isOpen])

  return {
    buttonRef,
    panelRef,
    isOpen,
    panelId,
    headingId: `${panelId}-heading`,
    toggle: () => setDisclosure((previous) => ({ ...previous, isOpen: !previous.isOpen })),
    close: () => {
      setDisclosure((previous) => ({ ...previous, isOpen: false }))
      buttonRef.current?.focus()
    },
  }
}

export function useTaskProgressPanel(staysOpen: boolean) {
  const disclosure = useTaskProgressDisclosure(undefined, staysOpen)
  const { buttonRef, panelRef, isOpen } = disclosure

  useLayoutEffect(() => {
    const button = buttonRef.current
    const panel = panelRef.current
    // The trigger and panel can change dimensions when a fresh snapshot arrives.
    if (button && panel) positionPanel(button, panel)
  })

  useEffect(() => {
    const button = buttonRef.current
    const panel = panelRef.current
    if (!isOpen || !button || !panel) return

    const reposition = (event: Event): void => {
      if (event.target !== panel) positionPanel(button, panel)
    }

    const sizeObserver =
      typeof ResizeObserver === 'undefined'
        ? null
        : new ResizeObserver(() => positionPanel(button, panel))
    sizeObserver?.observe(panel)
    window.addEventListener('resize', reposition)
    window.addEventListener('scroll', reposition, { capture: true, passive: true })
    return () => {
      sizeObserver?.disconnect()
      window.removeEventListener('resize', reposition)
      window.removeEventListener('scroll', reposition, true)
    }
  }, [buttonRef, isOpen, panelRef])

  return disclosure
}
