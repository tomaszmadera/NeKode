// F8 dictation shortcut (spec dictation-hotkey Behaviour 1-4). Every mounted
// dictation surface registers its root element and the action its Dictation
// control performs; one window capture listener routes F8 to the surface the
// user is working in.

export interface DictationHotkeySurface {
  /** The surface's root element; focus inside it makes it the target. */
  root: () => HTMLElement | null
  /** Performs what a click on the surface's Dictation control does now. */
  trigger: () => void
}

export interface DictationHotkeyEvent {
  key: string
  ctrlKey: boolean
  altKey: boolean
  shiftKey: boolean
  metaKey: boolean
}

const surfaces = new Set<DictationHotkeySurface>()

/** Registers a surface; the returned function unregisters it. */
export function registerDictationHotkeySurface(surface: DictationHotkeySurface): () => void {
  surfaces.add(surface)
  return () => {
    surfaces.delete(surface)
  }
}

/** Plain F8, auto-repeat included; the listener consumes a repeat without acting. */
export function isDictationHotkey(event: DictationHotkeyEvent): boolean {
  return event.key === 'F8' && !event.ctrlKey && !event.altKey && !event.shiftKey && !event.metaKey
}

function isEditable(element: Element): boolean {
  if (element instanceof HTMLElement && element.isContentEditable) return true
  const tag = element.tagName
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT'
}

/** A connected root that is not inside a `display: none` subtree. */
function isShown(root: HTMLElement): boolean {
  if (!root.isConnected) return false
  for (let node: HTMLElement | null = root; node !== null; node = node.parentElement) {
    if (node.hidden || node.style.display === 'none') return false
  }
  return true
}

/** The surface containing the focused element; otherwise, when focus is not
    in an editable element, the only shown surface. */
export function resolveDictationHotkeyTarget(
  candidates: Iterable<DictationHotkeySurface>,
  focused: Element | null,
): DictationHotkeySurface | null {
  const shown: DictationHotkeySurface[] = []
  for (const surface of candidates) {
    const root = surface.root()
    if (root === null || !isShown(root)) continue
    if (focused !== null && root.contains(focused)) return surface
    shown.push(surface)
  }
  if (focused !== null && focused !== focused.ownerDocument.body && isEditable(focused)) {
    return null
  }
  return shown.length === 1 ? (shown[0] ?? null) : null
}

/** Installs the window-level F8 listener; returns its removal. */
export function installDictationHotkey(target: Window = window): () => void {
  const listener = (event: KeyboardEvent): void => {
    if (event.type !== 'keydown' || !isDictationHotkey(event)) return
    const surface = resolveDictationHotkeyTarget(surfaces, target.document.activeElement)
    if (surface === null) return
    event.preventDefault()
    event.stopPropagation()
    // A held key repeats keydown: only the first press toggles dictation.
    if (!event.repeat) surface.trigger()
  }
  target.addEventListener('keydown', listener, true)
  return () => target.removeEventListener('keydown', listener, true)
}
