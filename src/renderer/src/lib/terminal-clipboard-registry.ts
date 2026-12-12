/**
 * Copy and Paste entry points of mounted chat terminals, keyed by chat id
 * (window-screenshot-terminal-clipboard Data / API). Each chat terminal
 * registers on mount and unregisters on unmount; the action row reaches the
 * active chat's terminal through this registry instead of a new IPC call.
 */
export interface TerminalClipboard {
  /** Copies the selection; resolves false when nothing is selected. */
  copy: () => Promise<boolean>
  /** Pastes clipboard text through the terminal paste path, without CR. */
  paste: () => Promise<void>
}

const registry = new Map<string, TerminalClipboard>()

/** Registers a chat terminal; the returned function removes only this entry. */
export function registerTerminalClipboard(chatId: string, entry: TerminalClipboard): () => void {
  registry.set(chatId, entry)
  return () => {
    if (registry.get(chatId) === entry) registry.delete(chatId)
  }
}

export function terminalClipboardFor(chatId: string): TerminalClipboard | null {
  return registry.get(chatId) ?? null
}
