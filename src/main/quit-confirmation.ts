/** Main-process gate for the quit confirmation. The dialog stays in main. */
export interface QuitGate {
  /** Check whether the in-app update can proceed before starting its installer. */
  confirmUpdateQuit(): Promise<boolean>
  /** Finish an already confirmed in-app update after the installer starts. */
  approve(): void
  /**
   * True when the main window must stay open. Starts one prompt when a
   * terminal is still running.
   */
  blockWindowClose(): boolean
  /**
   * True when before-quit may start teardown. A prompt that is already open
   * does not start a second dialog.
   */
  allowTeardown(): boolean
}

export function createQuitGate(options: {
  runningCount: () => number
  quickNotesAtRisk?: () => boolean
  ask: (count: number, quickNotesAtRisk?: boolean) => Promise<boolean>
  quit: () => void
}): QuitGate {
  let approved = false
  let asking = false

  // True when this quit must wait. A count of zero, or an earlier approval,
  // does not ask.
  const promptIfNeeded = (): boolean => {
    if (approved) return false
    const count = options.runningCount()
    const quickNotesAtRisk = options.quickNotesAtRisk?.() === true
    if (asking) return true
    if (count === 0 && !quickNotesAtRisk) return false
    asking = true
    const answer = quickNotesAtRisk ? options.ask(count, true) : options.ask(count)
    void answer.then(
      (confirmed) => {
        asking = false
        if (!confirmed) return
        approved = true
        options.quit()
      },
      () => {
        asking = false
      },
    )
    return true
  }

  return {
    async confirmUpdateQuit(): Promise<boolean> {
      if (asking || approved) return false
      if (!options.quickNotesAtRisk?.()) return true
      asking = true
      try {
        return await options.ask(options.runningCount(), true)
      } finally {
        asking = false
      }
    },
    approve(): void {
      approved = true
    },
    blockWindowClose(): boolean {
      return promptIfNeeded()
    },
    allowTeardown(): boolean {
      return !promptIfNeeded()
    },
  }
}

/** English copy for the quit dialog. `count` is the number of live terminals. */
export function quitConfirmationCopy(
  count: number,
  quickNotesAtRisk = false,
): { message: string; detail: string } {
  const notesWarning = 'A Quick notes draft or an unconfirmed save may be lost.'
  if (count === 0 && quickNotesAtRisk)
    return { message: notesWarning, detail: 'Keep NeKode open to finish saving your note.' }
  const one = count === 1
  return {
    message: one
      ? '1 terminal is still running. Closing NeKode ends it.'
      : `${count} terminals are still running. Closing NeKode ends them.`,
    detail: quickNotesAtRisk
      ? `${notesWarning}\n\nChats stay in the list. Their terminals start fresh next time.`
      : 'Chats stay in the list. Their terminals start fresh next time.',
  }
}
