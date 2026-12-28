import type React from 'react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'

/** Row width (px) under which `More actions` takes the configurable actions (spec Behaviour 9). */
export const MORE_ACTIONS_BELOW = 576

/** Widest row (px) of a task board that leaves out actions without a terminal. */
export const SMALL_BOARD_UP_TO = 640

/** Versions of the task progress button, longest first (TaskProgressButton.css). */
const PROGRESS_FITS = ['full', 'narrow', 'none'] as const
type ProgressFit = (typeof PROGRESS_FITS)[number]

/** The longest version among those that give the lowest row (spec Behaviour 11). */
export function pickProgressFit(heights: readonly number[]): ProgressFit {
  return PROGRESS_FITS[heights.indexOf(Math.min(...heights))] ?? 'full'
}

function fitProgress(row: HTMLElement): void {
  if (row.querySelector('.task-progress-bars') === null) return
  const heights = PROGRESS_FITS.map((fit) => {
    row.dataset.progressFit = fit
    return row.offsetHeight
  })
  row.dataset.progressFit = pickProgressFit(heights)
}

interface ActionRowFit {
  rowRef: React.RefObject<HTMLDivElement | null>
  /** The row has no room for the configurable actions; `More actions` lists them. */
  narrow: boolean
  /** The row is at most `SMALL_BOARD_UP_TO` wide. */
  small: boolean
}

/**
 * Fits the action row to its own width, not the window's: side panels narrow it
 * too. When the change replaces the focused control, focus moves to its
 * replacement (spec Behaviour 13). Controls that `More actions` replaces carry
 * `data-in-more`, its trigger `data-more-trigger`.
 */
export function useActionRowFit(menuOpen: boolean): ActionRowFit {
  const rowRef = useRef<HTMLDivElement | null>(null)
  const [narrow, setNarrow] = useState(false)
  const [small, setSmall] = useState(false)
  const moveFocusRef = useRef(false)

  const update = (): void => {
    const row = rowRef.current
    // Zero width: the row is hidden, so there is nothing to fit.
    if (row === null || row.clientWidth === 0) return
    setSmall(row.clientWidth <= SMALL_BOARD_UP_TO)
    const next = row.clientWidth < MORE_ACTIONS_BELOW
    if (next !== narrow) {
      const replaced = next ? '[data-in-more]' : '[data-more-trigger]'
      const active = document.activeElement
      moveFocusRef.current =
        menuOpen || (active !== null && row.contains(active) && active.closest(replaced) !== null)
      setNarrow(next)
    }
    fitProgress(row)
  }
  const updateRef = useRef(update)
  updateRef.current = update

  // Every render can change what stands in the row.
  useLayoutEffect(() => updateRef.current())

  useEffect(() => {
    const row = rowRef.current
    if (row === null || typeof ResizeObserver === 'undefined') return
    let frame = 0
    // The next frame, because fitting can change the height of the observed row.
    const observer = new ResizeObserver(() => {
      window.cancelAnimationFrame(frame)
      frame = window.requestAnimationFrame(() => updateRef.current())
    })
    observer.observe(row)
    return () => {
      window.cancelAnimationFrame(frame)
      observer.disconnect()
    }
  }, [])

  useLayoutEffect(() => {
    if (!moveFocusRef.current) return
    moveFocusRef.current = false
    const targets = narrow
      ? ['[data-more-trigger]']
      : ['[data-in-more="action"] button:not(:disabled)', '[data-in-more] button:not(:disabled)']
    for (const target of targets) {
      const element = rowRef.current?.querySelector<HTMLElement>(target)
      if (element) {
        element.focus()
        return
      }
    }
  }, [narrow])

  return { rowRef, narrow, small }
}
