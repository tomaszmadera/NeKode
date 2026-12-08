import { useEffect, useRef } from 'react'
import { registerDictationHotkeySurface } from '../lib/dictation/hotkey'

/** Registers a dictation surface for the F8 shortcut while `enabled`
    (spec dictation-hotkey Behaviour 2). `trigger` may change every render. */
export function useDictationHotkeySurface(
  enabled: boolean,
  root: () => HTMLElement | null,
  trigger: () => void,
): void {
  const rootRef = useRef(root)
  rootRef.current = root
  const triggerRef = useRef(trigger)
  triggerRef.current = trigger
  useEffect(() => {
    if (!enabled) return
    return registerDictationHotkeySurface({
      root: () => rootRef.current(),
      trigger: () => triggerRef.current(),
    })
  }, [enabled])
}
