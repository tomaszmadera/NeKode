import { useLayoutEffect, useRef, useState } from 'react'

const GAP = 8
const TERMINAL_INPUT = '.xterm-helper-textarea'
const MODIFIER_KEYS = new Set(['Control', 'Shift', 'Alt', 'AltGraph', 'Meta'])

type Box = Pick<DOMRect, 'left' | 'right' | 'top' | 'bottom'>

/**
 * How far the toasts move up from the corner so they do not cover `target`
 * (rule notification-popup.make-room). An element taller than the stack stays
 * partly visible, so only a field moves the toasts then.
 */
export function toastLift(corner: Box, target: Box, isField: boolean): number {
  const height = corner.bottom - corner.top
  const covered =
    (target.bottom - target.top <= height || isField) &&
    target.right > corner.left &&
    target.left < corner.right &&
    target.bottom > corner.top &&
    target.top < corner.bottom
  if (!covered) return 0
  return Math.max(0, Math.min(corner.bottom - target.top + GAP, corner.top - GAP))
}

/** The terminal's text field is one cell at the cursor; its whole row counts. */
function boxOf(element: Element): Box {
  const box = element.getBoundingClientRect()
  const terminal = element.matches(TERMINAL_INPUT) ? element.closest('.xterm') : null
  if (!terminal) return box
  const { left, right } = terminal.getBoundingClientRect()
  return { left, right, top: box.top, bottom: box.bottom }
}

/**
 * The element that holds the toasts. It lives outside React's tree position
 * so it can move without remounting a toast:
 * - into the newest open native modal dialog, because such a dialog covers the
 *   page and makes it inert (rule notification-popup.over-window);
 * - above the element with keyboard focus (rules make-room and field-grows).
 *   The mouse never moves the toasts, or they could slide under a click.
 * `moves` counts the changes of the host: each one takes the focus from a
 * toast, and React sends no blur when the old host unmounts.
 */
export function useToastStack(toasts: readonly unknown[]): { stack: HTMLElement; moves: number } {
  const [stack] = useState(() => {
    const element = document.createElement('div')
    element.className = 'notification-toasts no-drag'
    return element
  })
  const [moves, setMoves] = useState(0)
  const makeRoom = useRef<() => void>(() => undefined)

  useLayoutEffect(() => {
    let lift = 0
    let lastInputIsKey = false
    let focusByKey = false

    function place(): void {
      const target = document.activeElement
      const shown = stack.querySelector('.notification-toast') !== null
      if (shown && (!focusByKey || !target || stack.contains(target))) return
      if (shown && target) {
        const { left, right, top, bottom } = stack.getBoundingClientRect()
        const corner = { left, right, top: top + lift, bottom: bottom + lift }
        lift = toastLift(corner, boxOf(target), target.matches('input, textarea'))
      } else lift = 0
      stack.style.setProperty('--toast-lift', `${lift}px`)
    }
    makeRoom.current = place

    // The focused field grows with its text. A terminal's field changes size
    // with program output, so the terminal is watched instead.
    const growth = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(place)

    function onKeyDown(event: KeyboardEvent): void {
      lastInputIsKey = true
      // xterm cancels most keys, so typing there sends no `input` event.
      if (
        event.target instanceof Element &&
        event.target.matches(TERMINAL_INPUT) &&
        !MODIFIER_KEYS.has(event.key)
      ) {
        focusByKey = true
        place()
      }
    }
    function onPointerDown(): void {
      lastInputIsKey = false
      focusByKey = false
    }
    function onFocusIn(event: FocusEvent): void {
      focusByKey = lastInputIsKey
      place()
      growth?.disconnect()
      if (event.target instanceof Element)
        growth?.observe(event.target.closest('.xterm') ?? event.target)
    }
    // Typing in a field that was clicked is the keyboard too.
    function onInput(): void {
      if (!lastInputIsKey) return
      focusByKey = true
      place()
    }

    // Every <dialog> of the app opens with showModal().
    const dialogs = [...document.querySelectorAll<HTMLDialogElement>('dialog[open]')]
    // A dialog can unmount without closing and take the stack with it.
    const removals = new MutationObserver(settle)
    function settle(): void {
      const open = dialogs.filter((dialog) => dialog.isConnected && dialog.open)
      dialogs.splice(0, dialogs.length, ...open)
      const host = dialogs.at(-1) ?? document.body
      if (stack.parentElement === host && stack.isConnected) return
      if (stack.parentElement) setMoves((count) => count + 1)
      host.append(stack)
      removals.disconnect()
      if (host !== document.body)
        removals.observe(document.body, { childList: true, subtree: true })
      place()
    }
    const openings = new MutationObserver((changes) => {
      for (const { target } of changes) {
        if (!(target instanceof HTMLDialogElement)) continue
        const at = dialogs.indexOf(target)
        if (target.open && at < 0) dialogs.push(target)
      }
      settle()
    })

    settle()
    openings.observe(document.body, { subtree: true, attributeFilter: ['open'] })
    document.addEventListener('keydown', onKeyDown, true)
    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('focusin', onFocusIn)
    document.addEventListener('input', onInput)
    window.addEventListener('resize', place)
    return () => {
      openings.disconnect()
      removals.disconnect()
      growth?.disconnect()
      document.removeEventListener('keydown', onKeyDown, true)
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('focusin', onFocusIn)
      document.removeEventListener('input', onInput)
      window.removeEventListener('resize', place)
      stack.remove()
    }
  }, [stack])

  // biome-ignore lint/correctness/useExhaustiveDependencies: a changed set of toasts changes the height of the stack.
  useLayoutEffect(() => makeRoom.current(), [toasts])

  return { stack, moves }
}
