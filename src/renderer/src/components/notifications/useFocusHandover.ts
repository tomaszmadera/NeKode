import { useLayoutEffect, useRef } from 'react'

/**
 * Keeps the keyboard focus when the focused item of a list disappears. The
 * list reports the item that has focus; when that item is gone after a render
 * and nothing else took the focus, `handOver` gets the index the item had, so
 * the item now at that index is the next one.
 */
export function useFocusHandover(
  ids: readonly string[],
  handOver: (index: number) => void,
): { focused: (id: string) => void; blurred: () => void } {
  const current = useRef<{ id: string; index: number } | null>(null)
  useLayoutEffect(() => {
    if (!current.current) return
    const index = ids.indexOf(current.current.id)
    if (index >= 0) {
      current.current.index = index
      return
    }
    const last = current.current.index
    current.current = null
    if (document.activeElement === null || document.activeElement === document.body) handOver(last)
  })
  return {
    focused: (id) => {
      current.current = { id, index: ids.indexOf(id) }
    },
    blurred: () => {
      current.current = null
    },
  }
}
