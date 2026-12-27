/**
 * Focuses `element` and keeps it focused when the terminal of the session that
 * is selected next takes focus as it opens. The next key or pointer action of
 * the user ends the hold. Returns the function that ends it.
 */
export function focusAndHold(element: HTMLElement): () => void {
  const onFocusIn = (event: FocusEvent): void => {
    const inTerminal =
      event.target instanceof Element && event.target.closest('.nk-terminal-canvas') !== null
    if (inTerminal && element.isConnected) element.focus()
  }
  const release = (): void => {
    document.removeEventListener('focusin', onFocusIn)
    for (const type of ['keydown', 'pointerdown', 'click']) {
      window.removeEventListener(type, release, true)
    }
  }
  document.addEventListener('focusin', onFocusIn)
  for (const type of ['keydown', 'pointerdown', 'click']) {
    window.addEventListener(type, release, true)
  }
  element.focus()
  return release
}
