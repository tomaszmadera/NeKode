// Startup readiness gate for draft launches (Start/Resume without sending).
//
// Main spawns the agent CLI and returns `draftPrompt` immediately. On Windows
// ConPTY, bytes written before the child TUI initializes its console input
// mode are discarded (measured on agy.exe 1.5.20: ConPTY emits
// `\x1b[?9001h\x1b[?1004h` at ~40 ms, while agy enables bracketed paste
// `\x1b[?2004h` at ~215 ms; writes before `\x1b[?2004h` are dropped).
//
// OpenCode 2.7.0 enables bracketed paste before its input handler accepts
// input: a paste written right at `\x1b[?2004h` is dropped (measured up to
// 30-45 ms after the sequence), while one written after a short settle lands.
// Draft delivery therefore waits a settle window after bracketed paste too.
//
// Readiness signals (evaluated after xterm parses incoming PTY output):
// 1. Bracketed paste enabled (`terminal.modes.bracketedPasteMode === true`):
//    the terminal will wrap the paste. With the default
//    `bracketedPasteSettleMs: 0` this is ready immediately (shell readiness,
//    NEKODE-220); draft delivery passes a settle window.
// 2. Visible non-control output (for shells / CLIs that never enable bracketed
//    paste): ready after a short settle window. Draft delivery uses a longer
//    wait so an early startup banner does not beat the TUI's bracketed paste.
// 3. Fallback timeout: delivers the draft if a fast process already finished
//    starting before the renderer subscribed, or emits no startup output.
//
// Timers are armed lazily via `arm()` only when a draft paste is actually
// waiting, so ordinary terminals create no timers.

/** Delay after the first visible output for CLIs that do not enable bracketed paste. */
export const DRAFT_VISIBLE_SETTLE_MS = 250

/**
 * Longer visible-output wait for draft launches: agent CLIs can print a
 * startup banner (OpenCode starts its background server) before the TUI.
 */
export const DRAFT_VISIBLE_FALLBACK_SETTLE_MS = 1000

/** Delay after bracketed paste before draft delivery, so the TUI accepts input. */
export const DRAFT_BRACKETED_PASTE_SETTLE_MS = 250

/** Maximum wait before delivering a draft to a silent or already-started process. */
export const DRAFT_STARTUP_FALLBACK_MS = 5000

export interface DraftPasteReadiness {
  /** Arms the settle/fallback timers when a draft paste is waiting on startup. */
  arm(): void
  /** Records a raw PTY chunk right as it is written to xterm. */
  onChunkWritten(data: string): void
  /** Called from xterm's `onWriteParsed` with the current bracketed-paste mode. */
  onWriteParsed(bracketedPasteMode: boolean): void
  /** Cancels pending timers; safe to call repeatedly. */
  dispose(): void
}

export interface DraftPasteReadinessOptions {
  visibleSettleMs?: number
  fallbackMs?: number
  /** Delay after bracketed paste before readiness; 0 reports immediately. */
  bracketedPasteSettleMs?: number
}

/**
 * True when `data` carries at least one printable non-whitespace character
 * outside VT control sequences (OSC, CSI, two-byte ESC) and C0 controls.
 * ConPTY startup boilerplate (`\x1b[?9001h\x1b[?1004h`), window titles, and
 * screen clears return false.
 */
export function hasVisibleTerminalOutput(data: string): boolean {
  let index = 0
  while (index < data.length) {
    const code = data.charCodeAt(index)
    if (code === 0x1b) {
      const next = data[index + 1]
      if (next === '[') {
        index += 2
        while (index < data.length && data.charCodeAt(index) < 0x40) {
          index += 1
        }
        if (index < data.length) index += 1
        continue
      }
      if (next === ']') {
        index += 2
        while (index < data.length) {
          const ch = data.charCodeAt(index)
          index += 1
          if (ch === 0x07) break
          if (ch === 0x1b && data[index] === '\\') {
            index += 1
            break
          }
        }
        continue
      }
      // Two-byte ESC sequence (e.g. ESC =, ESC >) or lone trailing ESC.
      index += next === undefined ? 1 : 2
      continue
    }
    if (code > 0x20 && code !== 0x7f) {
      return true
    }
    index += 1
  }
  return false
}

export function createDraftPasteReadiness(
  onReady: () => void,
  options: DraftPasteReadinessOptions = {},
): DraftPasteReadiness {
  const visibleSettleMs = options.visibleSettleMs ?? DRAFT_VISIBLE_SETTLE_MS
  const fallbackMs = options.fallbackMs ?? DRAFT_STARTUP_FALLBACK_MS
  const bracketedPasteSettleMs = options.bracketedPasteSettleMs ?? 0

  let done = false
  let armed = false
  let sawVisible = false
  let sawBracketedPaste = false
  let settleTimer: ReturnType<typeof setTimeout> | null = null
  let fallbackTimer: ReturnType<typeof setTimeout> | null = null

  const clearTimers = (): void => {
    if (settleTimer !== null) {
      clearTimeout(settleTimer)
      settleTimer = null
    }
    if (fallbackTimer !== null) {
      clearTimeout(fallbackTimer)
      fallbackTimer = null
    }
  }

  const markReady = (): void => {
    if (done) return
    done = true
    clearTimers()
    onReady()
  }

  const scheduleSettle = (delayMs: number, reset: boolean): void => {
    if (done || !armed) return
    if (settleTimer !== null) {
      if (!reset) return
      clearTimeout(settleTimer)
    }
    settleTimer = setTimeout(markReady, delayMs)
  }

  const scheduleVisibleSettle = (): void => {
    if (sawVisible) {
      scheduleSettle(visibleSettleMs, false)
    }
  }

  return {
    arm(): void {
      if (done || armed) return
      armed = true
      fallbackTimer = setTimeout(markReady, fallbackMs)
      if (sawBracketedPaste && bracketedPasteSettleMs > 0) {
        scheduleSettle(bracketedPasteSettleMs, false)
      } else {
        scheduleVisibleSettle()
      }
    },

    onChunkWritten(data: string): void {
      if (done || sawVisible) return
      if (hasVisibleTerminalOutput(data)) {
        sawVisible = true
      }
    },

    onWriteParsed(bracketedPasteMode: boolean): void {
      if (done) return
      if (bracketedPasteMode) {
        if (bracketedPasteSettleMs <= 0) {
          markReady()
          return
        }
        if (!sawBracketedPaste) {
          sawBracketedPaste = true
          // Restart any visible-output settle so delivery waits for the TUI's
          // bracketed-paste settle window.
          scheduleSettle(bracketedPasteSettleMs, true)
          return
        }
      }
      scheduleVisibleSettle()
    },

    dispose(): void {
      done = true
      clearTimers()
    },
  }
}
