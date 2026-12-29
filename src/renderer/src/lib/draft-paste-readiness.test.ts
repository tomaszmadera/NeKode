import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createDraftPasteReadiness,
  DRAFT_BRACKETED_PASTE_SETTLE_MS,
  DRAFT_STARTUP_FALLBACK_MS,
  DRAFT_VISIBLE_FALLBACK_SETTLE_MS,
  DRAFT_VISIBLE_SETTLE_MS,
  hasVisibleTerminalOutput,
} from './draft-paste-readiness'

describe('hasVisibleTerminalOutput', () => {
  it('ignores ConPTY startup controls, OSC queries, titles, and screen clears', () => {
    expect(hasVisibleTerminalOutput('\x1b[?9001h\x1b[?1004h')).toBe(false)
    expect(hasVisibleTerminalOutput('\x1b]7501;?\x07')).toBe(false)
    expect(
      hasVisibleTerminalOutput(
        '\x1b[?25l\x1b[2J\x1b[m\x1b[H\x1b]0;C:\\Users\\tomek\\agy.exe\x07\x1b[?25h',
      ),
    ).toBe(false)
    expect(hasVisibleTerminalOutput('\x1b[?2004h\x1b[>4;2m\x1b[>5u\x1b[?u\x1b[0 q')).toBe(false)
    expect(hasVisibleTerminalOutput('\x1b]0;title with ST\x1b\\   \r\n\t')).toBe(false)
  })

  it('detects printable text outside control sequences', () => {
    expect(hasVisibleTerminalOutput('\x1b[?25l\x1b[K\r\n  Antigravity CLI 1.5.20\x1b[K')).toBe(true)
    expect(hasVisibleTerminalOutput('PS F:\\projects\\NeKode> ')).toBe(true)
  })
})

describe('createDraftPasteReadiness', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('creates no timers until armed', () => {
    const onReady = vi.fn()
    const gate = createDraftPasteReadiness(onReady)

    gate.onChunkWritten('PS F:\\projects\\NeKode> ')
    gate.onWriteParsed(false)
    expect(vi.getTimerCount()).toBe(0)
    expect(onReady).not.toHaveBeenCalled()
  })

  it('waits past ConPTY control chunks and becomes ready immediately on bracketed paste mode', () => {
    const onReady = vi.fn()
    const gate = createDraftPasteReadiness(onReady)
    gate.arm()

    gate.onChunkWritten('\x1b[?9001h\x1b[?1004h')
    gate.onWriteParsed(false)
    vi.advanceTimersByTime(DRAFT_VISIBLE_SETTLE_MS + 100)
    expect(onReady).not.toHaveBeenCalled()

    gate.onChunkWritten('\x1b[?2004h')
    gate.onWriteParsed(true)
    expect(onReady).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)

    // Subsequent events and timers never fire a second time.
    gate.onChunkWritten('Antigravity CLI')
    gate.onWriteParsed(true)
    vi.advanceTimersByTime(DRAFT_STARTUP_FALLBACK_MS * 2)
    expect(onReady).toHaveBeenCalledOnce()
  })

  it('settles after visible output when a shell never enables bracketed paste', () => {
    const onReady = vi.fn()
    const gate = createDraftPasteReadiness(onReady)
    gate.arm()

    gate.onChunkWritten('PS F:\\projects\\NeKode> ')
    gate.onWriteParsed(false)
    expect(onReady).not.toHaveBeenCalled()

    vi.advanceTimersByTime(DRAFT_VISIBLE_SETTLE_MS - 1)
    expect(onReady).not.toHaveBeenCalled()

    vi.advanceTimersByTime(1)
    expect(onReady).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('fires immediately if bracketed paste arrives during the visible settle window', () => {
    const onReady = vi.fn()
    const gate = createDraftPasteReadiness(onReady)
    gate.arm()

    gate.onChunkWritten('Loading...')
    gate.onWriteParsed(false)
    vi.advanceTimersByTime(50)
    expect(onReady).not.toHaveBeenCalled()

    gate.onChunkWritten('\x1b[?2004h')
    gate.onWriteParsed(true)
    expect(onReady).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)

    vi.advanceTimersByTime(DRAFT_VISIBLE_SETTLE_MS)
    expect(onReady).toHaveBeenCalledOnce()
  })

  it('falls back after the startup timeout when no output arrives', () => {
    const onReady = vi.fn()
    const gate = createDraftPasteReadiness(onReady)
    gate.arm()

    vi.advanceTimersByTime(DRAFT_STARTUP_FALLBACK_MS - 1)
    expect(onReady).not.toHaveBeenCalled()

    vi.advanceTimersByTime(1)
    expect(onReady).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('does not fire after dispose', () => {
    const onReady = vi.fn()
    const gate = createDraftPasteReadiness(onReady)
    gate.arm()

    gate.onChunkWritten('PS> ')
    gate.onWriteParsed(false)
    gate.dispose()

    gate.onWriteParsed(true)
    vi.advanceTimersByTime(DRAFT_STARTUP_FALLBACK_MS * 2)
    expect(onReady).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('waits a settle window after bracketed paste for draft delivery', () => {
    const onReady = vi.fn()
    const gate = createDraftPasteReadiness(onReady, {
      bracketedPasteSettleMs: DRAFT_BRACKETED_PASTE_SETTLE_MS,
    })
    gate.arm()

    gate.onChunkWritten('\x1b[?2004h')
    gate.onWriteParsed(true)
    expect(onReady).not.toHaveBeenCalled()

    vi.advanceTimersByTime(DRAFT_BRACKETED_PASTE_SETTLE_MS - 1)
    expect(onReady).not.toHaveBeenCalled()

    vi.advanceTimersByTime(1)
    expect(onReady).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)

    gate.onChunkWritten('more output')
    gate.onWriteParsed(true)
    vi.advanceTimersByTime(DRAFT_STARTUP_FALLBACK_MS * 2)
    expect(onReady).toHaveBeenCalledOnce()
  })

  it('does not restart the bracketed-paste settle while the TUI keeps drawing', () => {
    const onReady = vi.fn()
    const gate = createDraftPasteReadiness(onReady, {
      bracketedPasteSettleMs: DRAFT_BRACKETED_PASTE_SETTLE_MS,
    })
    gate.arm()

    gate.onChunkWritten('\x1b[?2004h')
    gate.onWriteParsed(true)
    vi.advanceTimersByTime(100)
    gate.onChunkWritten('frame 1')
    gate.onWriteParsed(true)
    vi.advanceTimersByTime(100)
    gate.onChunkWritten('frame 2')
    gate.onWriteParsed(true)
    expect(onReady).not.toHaveBeenCalled()

    vi.advanceTimersByTime(DRAFT_BRACKETED_PASTE_SETTLE_MS - 200)
    expect(onReady).toHaveBeenCalledOnce()
  })

  it('restarts the settle from bracketed paste after earlier visible output', () => {
    const onReady = vi.fn()
    const gate = createDraftPasteReadiness(onReady, {
      bracketedPasteSettleMs: DRAFT_BRACKETED_PASTE_SETTLE_MS,
    })
    gate.arm()

    gate.onChunkWritten('Starting background server...\r\n')
    gate.onWriteParsed(false)
    vi.advanceTimersByTime(100)
    gate.onChunkWritten('\x1b[?2004h')
    gate.onWriteParsed(true)
    vi.advanceTimersByTime(100)
    expect(onReady).not.toHaveBeenCalled()

    vi.advanceTimersByTime(DRAFT_BRACKETED_PASTE_SETTLE_MS - 100)
    expect(onReady).toHaveBeenCalledOnce()
  })

  it('starts the bracketed-paste settle on arm when paste mode arrived first', () => {
    const onReady = vi.fn()
    const gate = createDraftPasteReadiness(onReady, {
      bracketedPasteSettleMs: DRAFT_BRACKETED_PASTE_SETTLE_MS,
    })

    gate.onChunkWritten('\x1b[?2004h')
    gate.onWriteParsed(true)
    expect(onReady).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)

    gate.arm()
    vi.advanceTimersByTime(DRAFT_BRACKETED_PASTE_SETTLE_MS - 1)
    expect(onReady).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(onReady).toHaveBeenCalledOnce()
  })

  it('waits past a startup banner for the TUI bracketed paste on draft launches', () => {
    const onReady = vi.fn()
    const gate = createDraftPasteReadiness(onReady, {
      visibleSettleMs: DRAFT_VISIBLE_FALLBACK_SETTLE_MS,
      bracketedPasteSettleMs: DRAFT_BRACKETED_PASTE_SETTLE_MS,
    })
    gate.arm()

    gate.onChunkWritten('Starting background server...\r\n')
    gate.onWriteParsed(false)
    vi.advanceTimersByTime(500)
    expect(onReady).not.toHaveBeenCalled()

    gate.onChunkWritten('\x1b[?2004h')
    gate.onWriteParsed(true)
    vi.advanceTimersByTime(DRAFT_BRACKETED_PASTE_SETTLE_MS - 1)
    expect(onReady).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(onReady).toHaveBeenCalledOnce()
  })

  it('delivers a draft after the longer visible settle when bracketed paste never arrives', () => {
    const onReady = vi.fn()
    const gate = createDraftPasteReadiness(onReady, {
      visibleSettleMs: DRAFT_VISIBLE_FALLBACK_SETTLE_MS,
      bracketedPasteSettleMs: DRAFT_BRACKETED_PASTE_SETTLE_MS,
    })
    gate.arm()

    gate.onChunkWritten('Agent> ')
    gate.onWriteParsed(false)
    vi.advanceTimersByTime(DRAFT_VISIBLE_FALLBACK_SETTLE_MS - 1)
    expect(onReady).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(onReady).toHaveBeenCalledOnce()
  })
})
