import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { clampMenuPosition } from '../../lib/menu-position'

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

export function useTaskProgressDisclosure(identity?: string) {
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
      if (target instanceof Node && !button.contains(target) && !panel.contains(target)) {
        close()
      }
    }

    const closeOnEscape = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      close()
      button.focus()
    }

    document.addEventListener('click', closeOutside, true)
    window.addEventListener('keydown', closeOnEscape, true)
    return () => {
      document.removeEventListener('click', closeOutside, true)
      window.removeEventListener('keydown', closeOnEscape, true)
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

export function useTaskProgressPanel() {
  const disclosure = useTaskProgressDisclosure()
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
