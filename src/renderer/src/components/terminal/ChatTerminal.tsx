import { FitAddon } from '@xterm/addon-fit'
import { Unicode11Addon } from '@xterm/addon-unicode11'
import { Terminal } from '@xterm/xterm'
import '@xterm/xterm/css/xterm.css'
import type { AppApi } from '@shared/ipc-contract'
import { parseAppErrorPayload } from '@shared/ipc-error'
import { projectEnvironment } from '@shared/project-environment'
import { isSshProjectPath } from '@shared/ssh-target'
import { PASTE_IMAGE_MAX_BYTES, PASTE_IMAGE_TOO_LARGE } from '@shared/terminal-image-paste'
import type React from 'react'
import { useCallback, useContext, useEffect, useRef, useState } from 'react'
import type { ActivitySession } from '../../lib/chat-activity'
import {
  createDraftPasteReadiness,
  DRAFT_BRACKETED_PASTE_SETTLE_MS,
  DRAFT_VISIBLE_FALLBACK_SETTLE_MS,
  type DraftPasteReadiness,
} from '../../lib/draft-paste-readiness'
import { isNewChatChord } from '../../lib/new-chat-chord'
import { parseOsc7Cwd } from '../../lib/osc7-cwd'
import { createOsc99Attention } from '../../lib/osc99-attention'
import { isLeftPanelChord, isRightPanelChord } from '../../lib/panel-chords'
import { writeSubmitLine } from '../../lib/pty-submit'
import { cleanTerminalTitle } from '../../lib/session-title'
import { registerTerminalClipboard } from '../../lib/terminal-clipboard-registry'
import { bufferText } from '../../lib/terminal-copy-all'
import {
  DEFAULT_TERMINAL_FONT_FAMILIES,
  DEFAULT_TERMINAL_FONT_SIZE,
  loadTerminalFonts,
  type TerminalFontFamilies,
  terminalFontStack,
} from '../../lib/terminal-font'
import { ownsWheel, planWheelScroll } from '../../lib/terminal-wheel'
import { TEST_ID } from '../../lib/test-ids'
import { SettingsStoreContext } from '../../stores/useSettingsStore'
import { themeColor } from '../lib/theme-color'
import { isBottomPanelChord } from './bottom-panel-chord'
import { chatSwitchDirection } from './chat-switch-chord'
import { type CursorLine, decideCtrlDAction } from './ctrl-d-gate'
import {
  PromptActions,
  type PromptInjection,
  type TerminalKeypadKey,
  type UnifiedDictationControl,
} from './PromptActions'
import { readSubmittedLine } from './submitted-line'
import { TerminalContextMenu } from './TerminalContextMenu'
import { confirmOscLink, registerTerminalFileLinks } from './terminal-file-links'

interface Clipboard {
  writeText(text: string): Promise<void>
  readText(): Promise<string>
  /** Async clipboard items; the SSH image paste reads its `image/png` item. */
  read(): Promise<ReadonlyArray<{ types: readonly string[]; getType(type: string): Promise<Blob> }>>
}

/** How long the Copy all output badge stays visible. */
const COPY_NOTICE_MS = 2000

/** How long an image paste error stays visible (spec ssh-terminal-image-paste Invariant 9). */
export const PASTE_ERROR_NOTICE_MS = 8000

/** Renderer clipboard (typed locally so tests can stub navigator.clipboard). */
function navigatorClipboard(): Clipboard | null {
  return typeof navigator !== 'undefined' && navigator.clipboard !== null
    ? navigator.clipboard
    : null
}

// One xterm.js view per chat session (UX-UI §17). The view owns the xterm
// instance and the bridge subscriptions; the PTY itself lives in the main
// process (node-pty) and is spawned lazily on this component's first attach.
// Hidden (deselected) instances stay mounted so scrollback and the live PTY
// survive chat switches (spec Behaviour 6).

interface ChatTerminalProps {
  dictation?: import('../../hooks/useDesktopDictation').DesktopDictationControl
  /** Workspace-owned dictation control, shared by every chat prompt so a
      tab switch or close never disposes an in-flight transcription. */
  dictationControl?: UnifiedDictationControl
  /** Names a recovered transcript's chat on the prompt banner. */
  chatLabel?: (chatId: string) => string
  app: AppApi
  chatId: string
  projectId?: string | null
  onFileLinkError?: (message: string) => void
  /** Project directory; becomes the PTY cwd on first attach. */
  cwd: string
  /** Whether this view is the selected terminal (chat or bottom tab). */
  visible: boolean
  /** Focus the xterm textarea when this terminal becomes selected. */
  focused?: boolean
  /** A new value focuses the terminal again while `focused` stays true. */
  focusRequest?: number
  /** PTY exit: the host closes the chat (spec Behaviour 11). */
  onExit: (exitCode: number) => void
  /**
   * Text paste addressed to THIS chat's console (Handoff/Resume paste,
   * spec handoff-resume-flow Behaviour 3). The host addresses injections per
   * chat, so hidden terminals never receive another chat's fill.
   */
  injected?: PromptInjection | null
  /** Reports consumption so the host can drop the pending injection. */
  onInjected?: () => void
  /**
   * Terminal font size (App Settings). Applied at mount and, through the
   * option-freeze effect below, live to already-open sessions — xterm reflows
   * the buffer and this view refits and reports the new grid to the PTY.
   * Session identity and the PTY are untouched.
   */
  terminalFontSize?: number
  terminalFontFamilies?: TerminalFontFamilies
  /** Ctrl+V pastes text in full-screen programs; defaults on and applies live. */
  terminalCtrlVPaste?: boolean
  /** Copy all output reads the normal buffer even in full-screen programs; defaults off. */
  terminalCopyAllNormalBuffer?: boolean
  /** Hides action presentation while preserving console paste delivery. */
  terminalActionsVisible?: boolean
  /** Shows the arrow and Backspace buttons below the console; defaults off. */
  terminalKeypadVisible?: boolean
  /** Bottom terminals pass false: no field, Send, or Dictation. */
  showPrompt?: boolean
  /**
   * `Ctrl+D` at an empty input line outside full-screen programs: the
   * shortcut is intercepted and the chat closes through the same flow as a
   * terminal exit (spec Behaviour 11 / AC9). Contract decision: at an empty
   * line the chat closes even while a normal-buffer program (e.g. a python
   * REPL) runs — leaving such a program is `exit()`/Ctrl+Z+Enter, not this
   * shortcut. On a non-empty line `Ctrl+D` emulates `delete-char`;
   * `Ctrl+U` clears the whole input line (see the key handler below).
   * Shortcut closes pass `viaShortcut` so the bottom-panel host can hide the
   * panel when this was its last tab (spec Behaviour 9, NEKODE-19); chat
   * terminals ignore the flag.
   */
  onClose?: (options?: { viaShortcut?: boolean }) => void
  /** Spawn failure (e.g. project directory missing): typed error state. */
  onSpawnError: (message: string) => void
  /**
   * Skip `terminals:create` for this mount. A failed task launch already owns
   * the chat; the project shell must not replace the profile process. The
   * host remounts this view when the hold clears.
   */
  suppressSpawn?: boolean
  /**
   * Attention signals parsed from this terminal's stream (chat attention
   * badge spec Behaviour 2-3 and 11): BEL as a standalone bell, or an OSC 9
   * or OSC 99 notification with its message text (null for an empty one).
   * Without this callback the view does not answer OSC 99 queries. Detection is
   * passive: these callbacks never consume, block or rewrite stream data.
   */
  onAttention?: (signal: { message: string | null }) => void
  /** Delivered input to THIS chat's PTY (attention spec Behaviour 6 / AC6). */
  onInputDelivered?: () => void
  /** The PTY session exists (`terminals:create` resolved); the shell may still be starting. */
  onReady?: () => void
  /**
   * The shell inside the PTY can take a command (NEKODE-220): the session exists
   * and the startup readiness gate (`draft-paste-readiness.ts`: bracketed paste
   * enabled, visible output plus a settle window, or the fallback timeout) has
   * passed. Fires at most once per mount. Hosts deliver queued commands here, not
   * in `onReady`: input written before the shell's line editor starts is echoed
   * by the TTY before the prompt and drawn again after it.
   */
  onShellReady?: () => void
  /** First input on a line outside full-screen programs. */
  onLineStarted?: () => void
  /** Enter pressed on a typed line outside full-screen programs; read from the screen. */
  onLineSubmitted?: (command: string) => void
  /**
   * Terminal title (spec session-titles Behaviour 3-5): OSC 0/2 titles,
   * cleaned, reported only when the cleaned value changes; an empty string
   * clears the title. Passive: the stream is never consumed or rewritten.
   */
  onTitleChange?: (title: string) => void
  /**
   * Working directory reported by the shell through OSC 7 (spec
   * ssh-session-cwd Invariants 5-6): an absolute path, reported only when it
   * changes; an empty string clears it when the view goes away. Passive.
   */
  onCwdChange?: (path: string) => void
  /** Optional chat-only observer, registered for this exact stream subscription. */
  registerActivity?: (chatId: string) => ActivitySession
}

function errorMessage(error: unknown, fallback: string): string {
  return parseAppErrorPayload(error)?.message ?? fallback
}

/** Windows (or an API double without a platform) keeps the line-key emulation. */
function isWindowsHost(app: AppApi): boolean {
  return app.platform === undefined || app.platform === 'win32'
}

/**
 * Emptiness of the shell's input line is judged VISUALLY, from the xterm
 * buffer — never by accounting of the byte stream sent to the PTY. The line
 * is empty exactly when the visible text before the cursor on the cursor row
 * is identical to the prompt base (the row prefix collected while the line
 * was clean) and nothing but blank space follows the cursor.
 *
 * Why visual: stream accounting is sticky — one unaccountable byte (`\x04`,
 * any escape sequence) wedged the old tri-state tracker at `unknown` until
 * Enter/Ctrl+C, so a line the user had visibly erased still refused to close
 * the chat (user retest 2026-09-25). Comparison against the rendered buffer
 * self-heals: whatever the stream did before, a row that visibly reads as
 * the prompt base closes again. Paste, history recall, Tab completion and
 * AltGr all edit the line without printable keydowns — the buffer is the
 * only source that reflects the real line. Asynchronous output may shift the
 * comparison in the safe direction (the gate stays shut); acceptable.
 *
 * The prompt base is collected on every xterm write parse while the line is
 * clean (initially, and after a line reset: Enter or Ctrl+C, detected from
 * keydown — a pasted newline is content, never a reset). The first input byte
 * after a reset freezes the base: from then on the shell echoes typed/pasted
 * text onto the same row and the base must stay the prompt, not absorb the
 * input; the next reset thaws it (so e.g. a prompt changed by `cd` is
 * re-collected). The cursor row alone is compared, so multi-line prompts
 * (oh-my-posh) work: their last line is the row the cursor sits on.
 */

export function ChatTerminal({
  app,
  dictation,
  dictationControl,
  chatLabel,
  chatId,
  projectId,
  onFileLinkError,
  cwd,
  visible,
  focused = false,
  focusRequest = 0,
  onExit,
  onClose,
  onSpawnError,
  onAttention,
  onInputDelivered,
  onReady,
  onShellReady,
  onLineStarted,
  onLineSubmitted,
  onTitleChange,
  onCwdChange,
  registerActivity,
  injected = null,
  onInjected,
  terminalFontSize,
  terminalFontFamilies = DEFAULT_TERMINAL_FONT_FAMILIES,
  terminalCtrlVPaste = true,
  terminalCopyAllNormalBuffer = false,
  terminalActionsVisible = true,
  terminalKeypadVisible = false,
  showPrompt = true,
  suppressSpawn = false,
}: ChatTerminalProps): React.JSX.Element {
  const settings = useContext(SettingsStoreContext)
  const containerRef = useRef<HTMLDivElement | null>(null)
  /** The chat's view: the F8 dictation surface root (console and prompt). */
  const canvasRef = useRef<HTMLDivElement | null>(null)
  const terminalRef = useRef<Terminal | null>(null)
  const fileLinkErrorRef = useRef(onFileLinkError)
  fileLinkErrorRef.current = onFileLinkError
  const [terminalMounted, setTerminalMounted] = useState(false)
  const [sessionConnected, setSessionConnected] = useState(false)
  const [startupReady, setStartupReady] = useState(false)
  const draftReadinessRef = useRef<DraftPasteReadiness | null>(null)
  const writeToTerminalRef = useRef<((data: string) => void) | null>(null)
  const focusTerminal = useCallback((): boolean => {
    const terminal = terminalRef.current
    if (!terminal?.textarea?.isConnected) return false
    terminal.focus()
    return document.activeElement === terminal.textarea
  }, [])
  const pasteToTerminal = useCallback(
    (text: string): void => {
      terminalRef.current?.paste(text)
      focusTerminal()
    },
    [focusTerminal],
  )
  const handleLockedOrphanedInsert = useCallback((): void => {
    void appRef.current.notifications
      ?.show({
        kind: 'info',
        title: 'Recovered transcript',
        message: 'Sign in or reconnect the session first. The transcript stays here.',
      })
      .catch(() => undefined)
  }, [])
  // Action-row Copy and Paste (window-screenshot-terminal-clipboard Behaviour
  // 6-8): chat terminals only, addressed by chat id. Unlike the chords, a
  // clipboard failure propagates so the action row can show the notice.
  useEffect(() => {
    if (!showPrompt) return
    return registerTerminalClipboard(chatId, {
      copy: async () => {
        const terminal = terminalRef.current
        if (terminal === null || !terminal.hasSelection()) return false
        const clipboard = navigatorClipboard()
        if (clipboard === null) throw new Error('Clipboard unavailable.')
        await clipboard.writeText(terminal.getSelection())
        return true
      },
      paste: async () => {
        const clipboard = navigatorClipboard()
        if (clipboard === null) throw new Error('Clipboard unavailable.')
        const text = await clipboard.readText()
        if (text.length > 0) pasteToTerminal(text)
      },
    })
  }, [chatId, showPrompt, pasteToTerminal])
  const fontReadyRef = useRef(false)
  const pendingOutputRef = useRef<string[]>([])
  const pendingOutputLengthRef = useRef(0)
  const [fontError, setFontError] = useState<string | null>(null)
  const initialFontSizeRef = useRef(terminalFontSize ?? DEFAULT_TERMINAL_FONT_SIZE)
  // Right-click menu state; null = closed. Coordinates are viewport-relative
  // (clientX/clientY), matching the fixed-position overlay.
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number } | null>(null)
  const contextMenuRef = useRef<{ x: number; y: number } | null>(null)
  contextMenuRef.current = contextMenu
  // Copy all output feedback (NEKODE-230): a short badge over this terminal.
  // A fresh object per copy re-arms the timer even when the text repeats.
  // `durationMs` overrides the copy duration; null keeps the badge up until
  // replaced (image upload in flight).
  const [copyNotice, setCopyNotice] = useState<{
    text: string
    durationMs?: number | null
  } | null>(null)
  useEffect(() => {
    if (copyNotice === null || copyNotice.durationMs === null) return
    const timer = window.setTimeout(
      () => setCopyNotice(null),
      copyNotice.durationMs ?? COPY_NOTICE_MS,
    )
    return () => window.clearTimeout(timer)
  }, [copyNotice])
  // Latest PTY writer for the Send action below the terminal (assigned inside
  // the mount effect; null outside it). A submission is Enter semantics: the
  // line plus CR goes to the PTY and the Ctrl+D prompt base is re-collected
  // from the shell's next prompt redraw.
  const sendRef = useRef<((data: string) => void) | null>(null)
  const sendKeyRef = useRef<((key: TerminalKeypadKey) => void) | null>(null)
  // Latest callbacks without re-creating the terminal session on re-render.
  const appRef = useRef(app)
  const onExitRef = useRef(onExit)
  const onCloseRef = useRef(onClose)
  const onSpawnErrorRef = useRef(onSpawnError)
  const onAttentionRef = useRef(onAttention)
  const onInputDeliveredRef = useRef(onInputDelivered)
  const onReadyRef = useRef(onReady)
  const onShellReadyRef = useRef(onShellReady)
  const onLineStartedRef = useRef(onLineStarted)
  const onLineSubmittedRef = useRef(onLineSubmitted)
  const onTitleChangeRef = useRef(onTitleChange)
  const onCwdChangeRef = useRef(onCwdChange)
  const registerActivityRef = useRef(registerActivity)
  const terminalCtrlVPasteRef = useRef(terminalCtrlVPaste)
  // Read inside the mount effect. A change does not respawn; the host remounts.
  const suppressSpawnRef = useRef(suppressSpawn)
  // Live copy/paste entry points of the mounted terminal, for the right-click
  // menu rendered outside the mount effect. Null while unmounted.
  const clipboardRef = useRef<{
    copy: () => boolean
    paste: () => void
    pasteThroughProgram: () => void
  } | null>(null)
  // Mount effect's fit+PTY-resize routine, reused by the live font-size
  // effect (refit after xterm reflows at the new size). Null while unmounted.
  const fitRef = useRef<(() => void) | null>(null)
  appRef.current = app
  onExitRef.current = onExit
  onCloseRef.current = onClose
  onSpawnErrorRef.current = onSpawnError
  onAttentionRef.current = onAttention
  onInputDeliveredRef.current = onInputDelivered
  onReadyRef.current = onReady
  onShellReadyRef.current = onShellReady
  onLineStartedRef.current = onLineStarted
  onLineSubmittedRef.current = onLineSubmitted
  onTitleChangeRef.current = onTitleChange
  onCwdChangeRef.current = onCwdChange
  registerActivityRef.current = registerActivity
  terminalCtrlVPasteRef.current = terminalCtrlVPaste
  suppressSpawnRef.current = suppressSpawn

  useEffect(() => {
    const container = containerRef.current
    if (container === null) {
      return
    }

    const environment = projectEnvironment(cwd)
    const fileLinksEnabled =
      projectId != null && (environment.kind === 'local' || environment.kind === 'wsl')
    let fileLinks: ReturnType<typeof registerTerminalFileLinks> | undefined
    const ink = themeColor('--color-ink', 'rgb(202 203 209)')
    const terminal = new Terminal({
      // xterm 5 gates the Unicode width provider behind the proposed API.
      allowProposedApi: true,
      // PTY output already owns line endings. A bare LF can move down at
      // the same column during a TUI redraw; adding CR corrupts that frame.
      convertEol: false,
      linkHandler: {
        activate: (_event, url) => confirmOscLink(url),
      },
      cursorBlink: true,
      fontSize: initialFontSizeRef.current,
      // A distinct initial stack ensures xterm remeasures after font loading,
      // even when the user keeps the default family and size.
      fontFamily: 'Consolas, "Courier New", monospace',
      // Terminal palette follows the active theme tokens; fallbacks keep
      // jsdom tests (no CSS cascade) on the default palette. Picked up at
      // mount; switching themes while a session is open applies on its next
      // open.
      theme: {
        background: themeColor('--color-terminal', 'rgb(13 18 34)'),
        foreground: themeColor('--midnight-terminal-ink', ink),
        cursor: ink,
        selectionBackground: themeColor('--color-scrollbar', 'rgb(49 66 95)'),
      },
    })
    // Match ConPTY's two-cell check marks before parsing any wrapped TUI output.
    terminal.loadAddon(new Unicode11Addon())
    terminal.unicode.activeVersion = '11'
    const fitAddon = new FitAddon()
    terminal.loadAddon(fitAddon)
    terminalRef.current = terminal
    terminal.open(container)
    if (fileLinksEnabled) {
      fileLinks = registerTerminalFileLinks(
        terminal,
        projectId,
        () => appRef.current.files,
        (message) => fileLinkErrorRef.current?.(message),
        () => settings?.getState().htmlPreviewMode === 'window',
      )
    }

    function fitAndResize(): void {
      // Zero-sized (hidden or not yet laid out) containers must not fit; the
      // next resize/visibility change retries with real dimensions.
      if (container === null || container.clientWidth === 0 || container.clientHeight === 0) {
        return
      }
      try {
        fitAddon.fit()
      } catch {
        // A detached container can still fail to fit; the next resize can.
        return
      }
      void appRef.current.terminals.resize(chatId, terminal.cols, terminal.rows).catch(() => {
        // Resizes racing a session exit are expected; nothing to recover.
      })
    }

    setSessionConnected(false)
    setStartupReady(false)
    // Shell readiness (onShellReady) needs both the created session and the
    // readiness gate; whichever arrives second delivers it, once.
    let sessionCreated = false
    let shellStarted = false
    let shellReadyDelivered = false
    const deliverShellReady = (): void => {
      if (!sessionCreated || !shellStarted || shellReadyDelivered) return
      shellReadyDelivered = true
      onShellReadyRef.current?.()
    }
    const shellReadiness = suppressSpawnRef.current
      ? null
      : createDraftPasteReadiness(() => {
          shellStarted = true
          deliverShellReady()
        })
    // Draft prompt delivery waits after bracketed paste because some TUIs
    // (OpenCode) advertise bracketed paste before accepting input (NEKODE-307).
    const draftReadiness = suppressSpawnRef.current
      ? null
      : createDraftPasteReadiness(() => setStartupReady(true), {
          visibleSettleMs: DRAFT_VISIBLE_FALLBACK_SETTLE_MS,
          bracketedPasteSettleMs: DRAFT_BRACKETED_PASTE_SETTLE_MS,
        })
    draftReadinessRef.current = draftReadiness
    const writeToTerminal = (data: string): void => {
      shellReadiness?.onChunkWritten(data)
      draftReadiness?.onChunkWritten(data)
      terminal.write(data)
    }
    writeToTerminalRef.current = writeToTerminal

    const activitySession = registerActivityRef.current?.(chatId)
    const unsubscribeData = appRef.current.terminals.onData(chatId, (data) => {
      activitySession?.output(data)
      if (fontReadyRef.current) writeToTerminal(data)
      else {
        pendingOutputRef.current.push(data)
        pendingOutputLengthRef.current += data.length
        // Keep startup output bounded if loading stalls. Preserve every byte
        // in xterm, with an explicit notice while fallback fonts are in use.
        if (pendingOutputLengthRef.current > 1_048_576) {
          setFontError('Terminal fonts are still loading. Output is shown using fallback fonts.')
          fontReadyRef.current = true
          for (const pending of pendingOutputRef.current) writeToTerminal(pending)
          pendingOutputRef.current = []
          pendingOutputLengthRef.current = 0
        }
      }
    })
    const unsubscribeExit = appRef.current.terminals.onExit(chatId, (exitCode) => {
      setSessionConnected(false)
      activitySession?.dispose()
      onExitRef.current(exitCode)
    })

    // --- Attention detection (chat attention badge spec Behaviour 2-3) ------
    // Parser callbacks only: the terminal's own parser discriminates a
    // standalone BEL (onBell) from a BEL that merely terminates another
    // escape sequence (spec AC2), and delivers OSC 9 strings with their
    // message text for the tooltip. The subscriptions are passive — the data
    // path above stays untouched and never observes or rewrites these bytes.
    // --- Terminal title (spec session-titles Behaviour 3-5) -----------------
    // xterm reports OSC 0 and OSC 2 titles here (OSC 1, the icon name, never
    // reaches it). Spinner frames clean to the same title, so the host hears
    // only real changes.
    let lastTitle: string | null = null
    const titleSubscription = terminal.onTitleChange((rawTitle) => {
      const title = cleanTerminalTitle(rawTitle)
      if (title === lastTitle) return
      lastTitle = title
      onTitleChangeRef.current?.(title)
    })

    // --- Working directory (spec ssh-session-cwd Invariants 5-6) ------------
    // OSC 7 from the injected shell hook (or any program that sends it). A
    // rejected report changes nothing; repeats of the same path stay silent.
    let lastCwd: string | null = null
    const unsubscribeOsc7 = terminal.parser.registerOscHandler(7, (data) => {
      const path = parseOsc7Cwd(data)
      if (path !== null && path !== lastCwd) {
        lastCwd = path
        onCwdChangeRef.current?.(path)
      }
      return false
    })

    const unsubscribeBell = terminal.onBell(() => {
      onAttentionRef.current?.({ message: null })
    })
    const unsubscribeOsc9 = terminal.parser.registerOscHandler(9, (data) => {
      onAttentionRef.current?.({ message: data.length > 0 ? data : null })
      // No handler consumes the string; false leaves other handlers free to
      // act (none are expected — the app never chains OSC 9 consumers).
      return false
    })
    // OSC 99 (spec Behaviour 10-11): OpenCode sends notifications only after
    // the terminal answers its capability query. The reply is the one write
    // this feature makes. It goes straight to terminals.write, not through
    // sendToPty or onData, because it is not user input and must not clear
    // the badge (Behaviour 6). Views without an attention consumer (bottom
    // panel) do not claim the capability.
    const osc99 = createOsc99Attention()
    const unsubscribeOsc99 = terminal.parser.registerOscHandler(99, (data) => {
      const onAttentionNow = onAttentionRef.current
      if (onAttentionNow === undefined) return false
      const action = osc99.take(data)
      if (action?.kind === 'reply') {
        void appRef.current.terminals.write(chatId, action.data).catch(() => undefined)
      } else if (action?.kind === 'notice') {
        onAttentionNow({ message: action.message })
      }
      return false
    })

    // --- Copy/paste (renderer clipboard + xterm selection) ------------------
    // xterm.js has no built-in copy/paste chords and Electron shows no context
    // menu by default, so both are wired here. Ctrl+C with a selection copies
    // instead of sending SIGINT (selection abort is the Windows-terminal
    // convention); without a selection it still aborts the line. The
    // Shift-carrying chords are always copy/paste. Paste writes to the PTY
    // through the same onData path as typing, so the Ctrl+D prompt-base
    // tracker sees it exactly like keyboard input.
    function copySelection(): boolean {
      if (!terminal.hasSelection()) {
        return false
      }
      void navigatorClipboard()
        ?.writeText(terminal.getSelection())
        .catch(() => undefined)
      return true
    }

    // Image paste in an SSH project (spec ssh-terminal-image-paste): text
    // wins; an image-only clipboard uploads the PNG to the project's host in
    // main and pastes the returned remote path through the same paste call.
    const sshProject = isSshProjectPath(cwd)
    let imageUploading = false

    async function pasteClipboardImage(clipboard: Clipboard): Promise<void> {
      // Claimed before the first await, so a second paste during the
      // clipboard read is ignored too (spec Invariant 9).
      if (imageUploading) return
      imageUploading = true
      try {
        // A clipboard read failure propagates to the caller, which pastes
        // nothing, as for text.
        const items = await clipboard.read()
        const item = items.find((entry) => entry.types.includes('image/png'))
        if (item === undefined) return
        const png = await item.getType('image/png')
        if (png.size > PASTE_IMAGE_MAX_BYTES) {
          setCopyNotice({ text: PASTE_IMAGE_TOO_LARGE, durationMs: PASTE_ERROR_NOTICE_MS })
          return
        }
        setCopyNotice({ text: 'Uploading image...', durationMs: null })
        try {
          const remotePath = await appRef.current.terminals.pasteImage(
            chatId,
            await png.arrayBuffer(),
          )
          // A closed terminal drops the result (spec Failure and edge behavior).
          if (disposed) return
          setCopyNotice(null)
          terminal.paste(remotePath)
        } catch (error) {
          if (!disposed) {
            setCopyNotice({
              text: errorMessage(error, 'Image paste failed.'),
              durationMs: PASTE_ERROR_NOTICE_MS,
            })
          }
        }
      } finally {
        imageUploading = false
      }
    }

    function pasteClipboard(): void {
      const clipboard = navigatorClipboard()
      if (clipboard === null) {
        return
      }
      void clipboard
        .readText()
        .then((text) => {
          if (text.length > 0) {
            terminal.paste(text)
          } else if (sshProject) {
            return pasteClipboardImage(clipboard)
          }
        })
        .catch(() => undefined)
    }

    // The right-click menu lives outside this effect; it reaches the live
    // terminal's copy/paste through this ref (nulled on cleanup).
    clipboardRef.current = {
      copy: copySelection,
      paste: pasteClipboard,
      pasteThroughProgram: () => {
        // Bypass Ctrl+V text interception for program-owned clipboard handling
        // (e.g. images in Codex). Recheck in case the program exited with the
        // menu open: raw Ctrl+V must never reach Windows shell edit mode.
        if (terminal.buffer.active.type !== 'alternate') return
        sendToPty('\x16')
        terminal.focus()
      },
    }
    // The live font-size effect reuses this fit+resize routine (nulled below).
    fitRef.current = fitAndResize

    // --- Ctrl+D emptiness gate (spec Behaviour 11 / AC9) --------------------
    // The cursor row as the user sees it: `before` is the visible text in
    // columns [0, cursorX) — prompt plus typed input — and `after` is what
    // survives behind the cursor.
    function visibleLine(): CursorLine | null {
      const buffer = terminal.buffer.active
      const line = buffer.getLine(buffer.baseY + buffer.cursorY)
      if (line === undefined) {
        return null
      }
      return {
        before: line.translateToString(false, 0, buffer.cursorX),
        after: line.translateToString(true, buffer.cursorX),
      }
    }

    // The prompt base: the cursor-row prefix captured while the line is
    // clean. `null` until the first write after mount/reset — the gate then
    // falls back to the input-freeze state (nothing drawn, nothing typed).
    let promptBase: string | null = null
    // Frozen once user input arrives after a reset: the shell echoes it onto
    // the row and the base must not absorb it.
    let baseFrozen = false
    // A line-reset key was just pressed; the byte xterm sends for it (Enter →
    // '\r', Ctrl+C → '\x03') must not re-freeze the base that reset thawed.
    let resetBytePending = false

    const freezePromptBase = (): void => {
      // The alternate buffer belongs to a full-screen program, not the shell
      // prompt. Freezing on its exit key (q in less) would drop the next command.
      if (terminal.buffer.active.type === 'alternate') return
      if (!baseFrozen) onLineStartedRef.current?.()
      baseFrozen = true
    }

    const collectPromptBase = (): void => {
      if (baseFrozen || terminal.buffer.active.type === 'alternate') {
        return
      }
      promptBase = visibleLine()?.before ?? ''
    }
    const writeParsedSubscription = terminal.onWriteParsed(() => {
      collectPromptBase()
      const bracketedPasteMode = terminal.modes.bracketedPasteMode
      shellReadiness?.onWriteParsed(bracketedPasteMode)
      draftReadiness?.onWriteParsed(bracketedPasteMode)
    })

    // PTY-bound data passes through here. User input freezes the prompt base
    // until the next line reset. DEC focus reports are generated by xterm,
    // not typed input: PowerShell enables them before its first prompt, so
    // freezing on a report would leave that prompt uncaptured.
    const inputSubscription = terminal.onData((data) => {
      const isFocusReport = data === '\x1b[I' || data === '\x1b[O'
      if (!isFocusReport) {
        // Delivered input (typed) clears this chat's attention badge
        // (attention spec Behaviour 6 / AC6). Focus reports are xterm's own
        // bytes, never user attention.
        onInputDeliveredRef.current?.()
        const isResetByte = data === '\r' || data === '\n' || data === '\x03'
        if (!(resetBytePending && isResetByte)) {
          freezePromptBase()
        }
        resetBytePending = false
      }
      void appRef.current.terminals.write(chatId, data).catch(() => undefined)
    })

    // Synthetic input from the app's own line-edit emulations (below): it
    // freezes the prompt base exactly like real input bytes do.
    function sendToPty(data: string): void {
      freezePromptBase()
      onInputDeliveredRef.current?.()
      void appRef.current.terminals.write(chatId, data).catch(() => undefined)
    }

    function sendKeypadKey(key: TerminalKeypadKey): void {
      const appCursor = terminal.modes?.applicationCursorKeysMode === true
      const sequence =
        key === 'backspace'
          ? '\x7f'
          : key === 'up'
            ? appCursor
              ? '\x1bOA'
              : '\x1b[A'
            : key === 'down'
              ? appCursor
                ? '\x1bOB'
                : '\x1b[B'
              : key === 'right'
                ? appCursor
                  ? '\x1bOC'
                  : '\x1b[C'
                : appCursor
                  ? '\x1bOD'
                  : '\x1b[D'
      sendToPty(sequence)
    }
    sendKeyRef.current = sendKeypadKey

    // Prompt-input submission (sendRef): Enter semantics, not generic input.
    // The submitted bytes never pass through xterm's onData, so the handler
    // above would never see the reset; thawing here lets the next writeParsed
    // after the shell redraws its prompt re-collect the base, keeping the
    // Ctrl+D emptiness gate reading the fresh empty line. The line and its CR
    // go through the split-write helper (see lib/pty-submit.ts): a single
    // `line\r` chunk parses as an unterminated bracketed paste in
    // prompt_toolkit TUIs (Hermes Agent) and never submits.
    let cancelSubmitCr: (() => void) | undefined
    function submitPromptLine(line: string): void {
      baseFrozen = false
      // The prompt-input submission is delivered input too (attention spec
      // Behaviour 6 / AC6): submitted, pasted, typed — any write clears.
      onInputDeliveredRef.current?.()
      cancelSubmitCr?.()
      cancelSubmitCr = writeSubmitLine((data) => {
        void appRef.current.terminals.write(chatId, data).catch(() => undefined)
      }, line)
    }
    sendRef.current = submitPromptLine

    // Only edit a line that still begins with the captured prompt. Follow
    // xterm's wrapped-row chain so long input remains eligible when the cursor
    // has moved onto a continuation row. Program output can repaint the row.
    function hasAttributableInputLine(): boolean {
      if (!baseFrozen || promptBase === null) {
        return false
      }
      const buffer = terminal.buffer.active
      let row = buffer.baseY + buffer.cursorY
      let line = buffer.getLine(row)
      while (line?.isWrapped) {
        line = buffer.getLine(--row)
      }
      return line?.translateToString(false).startsWith(promptBase) ?? false
    }

    // The shell (e.g. PowerShell with PSReadLine) does not end on Ctrl+D, so
    // the app closes the chat — but only when the input line is visibly
    // empty (compared against the prompt base, above) and no full-screen
    // program owns the terminal (alternate buffer, e.g. vim/htop — there
    // Ctrl+D/Ctrl+U keep their program meaning and pass through untouched).
    // At an empty line the chat closes even while a normal-buffer program
    // (e.g. a python REPL) runs: leaving such a program is `exit()`/Ctrl+Z+Enter,
    // not this shortcut (contract decision).
    // On a non-empty line the shortcuts are emulated by shell edits.
    // Raw control bytes must never be forwarded: the user's shell (PSReadLine,
    // Windows edit mode) has no Ctrl+D/Ctrl+U binding and self-inserts them
    // into the input line as visible ^D/^U glyphs, poisoning the line the
    // emptiness gate judges (user retest 2026-09-26). The emulations are what
    // Ctrl+D = delete-char (the Delete key byte). Ctrl+U uses PowerShell's
    // SelectAll binding followed by Backspace, which removes the whole input
    // even when the cursor is in the middle or the line wraps.
    terminal.attachCustomKeyEventHandler((event: KeyboardEvent): boolean => {
      // While context menu is open, swallow any key arriving at the terminal view
      // so keystrokes do not leak into the PTY (NEKODE-60 / review 5.2).
      if (contextMenuRef.current !== null) {
        return false
      }
      // The bottom-panel chord must never be written to this PTY, including
      // while the terminal textarea has focus (spec Behaviour 3).
      if (isBottomPanelChord(event)) {
        return false
      }
      // The Ctrl+Tab chat-switch chord is the same: the app consumes it and
      // nothing reaches the shell (NEKODE-2).
      if (chatSwitchDirection(event) !== null) {
        return false
      }
      // The Ctrl+N new-chat chord is the same: the app consumes it and
      // nothing reaches the shell.
      if (isNewChatChord(event)) {
        return false
      }
      // The panel toggle chords (Ctrl+B / Ctrl+Alt+B) are consumed by the app.
      if (isLeftPanelChord(event) || isRightPanelChord(event)) {
        return false
      }
      if (event.type !== 'keydown') {
        return true
      }
      // AltGr characters (ctrlKey and altKey both true) are never a shortcut.
      const ctrlOnly = event.ctrlKey && !event.altKey && !event.metaKey && !event.shiftKey
      // Copy/paste chords (Ctrl+C/Ctrl+Shift+C/Ctrl+Shift/V forms below). The
      // plain Ctrl+C copy only wins while text is selected; otherwise it keeps
      // its abort-line meaning (resetBytePending, as before this feature).
      const isCopyChord =
        (event.code === 'KeyC' || event.key === 'c' || event.key === 'C') &&
        event.ctrlKey &&
        !event.altKey &&
        !event.metaKey
      if (isCopyChord && (event.shiftKey || terminal.hasSelection()) && event.type === 'keydown') {
        if (copySelection()) {
          return false
        }
      }
      // Paste chords (Ctrl+V / Ctrl+Shift+V) write the clipboard into the PTY
      // through xterm.paste — the same onData path as typing. Intercepted so
      // the raw \x16 byte never reaches the shell: the Windows edit mode would
      // paste a second time on top of ours. Ctrl+Shift+V always pastes text.
      // Ctrl+V does too by default, including inside full-screen programs:
      // forwarding the raw chord to Codex triggers image paste. Turning the
      // setting off restores program-owned Ctrl+V in the alternate buffer.
      const isPasteChord =
        (event.code === 'KeyV' || event.key === 'v' || event.key === 'V') &&
        event.ctrlKey &&
        !event.altKey &&
        !event.metaKey
      if (
        isPasteChord &&
        (event.shiftKey ||
          terminalCtrlVPasteRef.current ||
          terminal.buffer.active.type !== 'alternate')
      ) {
        // Cancel the browser default action, not only xterm's handling: the
        // handler's `false` return stops xterm but not Chromium's Ctrl+V
        // paste, whose native `paste` event on the hidden helper textarea
        // made xterm paste a second time (user report 2026-10-01).
        event.preventDefault()
        pasteClipboard()
        return false
      }
      // Line resets (keydown only — a pasted newline is content, never an
      // Enter): Enter submits, Ctrl+C aborts. The base may move again and is
      // re-collected from the next drawn prompt.
      const isEnter = event.key === 'Enter'
      const isCtrlC = (event.code === 'KeyC' || event.key === 'c' || event.key === 'C') && ctrlOnly
      if (isEnter || isCtrlC) {
        // Read before the shell sees Enter and moves on. A modified Enter
        // can add a line instead of running the command.
        const plainEnter =
          isEnter && !event.shiftKey && !event.ctrlKey && !event.altKey && !event.isComposing
        if (
          plainEnter &&
          onLineSubmittedRef.current !== undefined &&
          baseFrozen &&
          promptBase !== null &&
          terminal.buffer.active.type !== 'alternate'
        ) {
          const command = readSubmittedLine(terminal.buffer.active, promptBase)
          if (command !== null) onLineSubmittedRef.current(command)
        }
        baseFrozen = false
        resetBytePending = true
        return true
      }
      const isCtrlD = (event.code === 'KeyD' || event.key === 'd' || event.key === 'D') && ctrlOnly
      const isCtrlU = (event.code === 'KeyU' || event.key === 'u' || event.key === 'U') && ctrlOnly
      if (!isCtrlD && !isCtrlU) {
        return true
      }
      // Off Windows the shells (bash, zsh, fish) own these keys natively:
      // Ctrl+D is EOF/delete-char and Ctrl+U kills the line. The emulation
      // below targets PSReadLine/Windows edit mode and would break them (its
      // Ctrl+A + Backspace only moves to the line start in readline), so the
      // raw key goes to the shell. Its exit then closes the chat as usual.
      if (!isWindowsHost(appRef.current)) {
        return true
      }
      if (isCtrlD) {
        const action = decideCtrlDAction({
          promptBase,
          baseFrozen,
          cursorLine: visibleLine(),
          bufferType: terminal.buffer.active.type,
        })
        if (action === 'eof' && onCloseRef.current !== undefined) {
          onCloseRef.current({ viaShortcut: true })
          return false
        }
        if (action === 'delete') {
          sendToPty('\x1b[3~')
          return false
        }
        return true
      }
      if (terminal.buffer.active.type === 'alternate') {
        return true
      }
      if (hasAttributableInputLine()) {
        sendToPty('\x01\x7f')
      }
      return false
    })

    // --- Mouse wheel (task 2026-11-08-terminal-wheel-scroll-bottom) ---------
    // xterm's own wheel path writes `.xterm-viewport.scrollTop` and converts
    // the scroll event it causes back into lines. While a program streams
    // output, xterm writes scrollTop itself on every refresh and marks the next
    // scroll event as ignorable, so notches that land in that window are
    // dropped: measured against this xterm, a ten-notch gesture applied 100% at
    // 10 lines/s, 46-54% at 25 lines/s and 0-10% at 100 lines/s. Scrolling up
    // still feels usable because xterm's scrollback pin moves the same way,
    // while scrolling down also has to beat the incoming lines, which is why
    // the view stays short of the newest output. Applying the delta through the
    // public scrollLines() API removes that round-trip and every notch counts.
    // The row height comes from xterm's own screen box (rows * cell height), so
    // one notch still moves the same distance. Everything the program owns
    // keeps xterm's path: an alternate-screen program gets arrow keys, a
    // mouse-tracking program (Codex, Claude Code) gets wheel reports and scrolls
    // its own transcript.
    let wheelPendingPixels = 0
    terminal.attachCustomWheelEventHandler((event: WheelEvent): boolean => {
      const screen = terminal.element?.querySelector<HTMLElement>('.xterm-screen')
      const rowHeight =
        screen === undefined || screen === null ? 0 : screen.clientHeight / terminal.rows
      if (
        !ownsWheel({
          bufferType: terminal.buffer.active.type,
          mouseTrackingMode: terminal.modes.mouseTrackingMode,
          shiftKey: event.shiftKey,
          rows: terminal.rows,
          rowHeight,
        })
      ) {
        return true
      }
      const plan = planWheelScroll({
        deltaY: event.deltaY,
        deltaMode: event.deltaMode,
        rows: terminal.rows,
        rowHeight,
        pendingPixels: wheelPendingPixels,
      })
      wheelPendingPixels = plan.pendingPixels
      // Returning false only stops xterm's handler; the browser would still
      // scroll the viewport natively and apply the notch a second time.
      event.preventDefault()
      if (plan.lines !== 0) {
        terminal.scrollLines(plan.lines)
      }
      return false
    })

    // Lazy spawn: the main process creates the PTY on this first attach.
    // An exit can unmount this view before create resolves. Completion after
    // cleanup must not mark the chat live or flush a pending command.
    // A held task launch skips this call so the project shell cannot replace
    // a profile process that has not received its argv yet.
    let disposed = false
    if (!suppressSpawnRef.current) {
      void appRef.current.terminals
        .create(chatId, cwd)
        .then(() => {
          if (disposed) return
          setSessionConnected(true)
          fitAndResize()
          onReadyRef.current?.()
          sessionCreated = true
          // A shell-ready consumer is waiting: arm the settle/fallback timers.
          if (onShellReadyRef.current) shellReadiness?.arm()
          deliverShellReady()
        })
        .catch((error: unknown) => {
          if (disposed) return
          activitySession?.dispose()
          onSpawnErrorRef.current(
            errorMessage(error, 'Failed to start the terminal for this chat.'),
          )
        })
    }

    // Fit on workspace open and on container resize. ResizeObserver is the
    // precise signal where available (jsdom tests fall back to window resize).
    let cleanupResize: () => void = () => undefined
    if (typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver(() => {
        fitAndResize()
      })
      observer.observe(container)
      cleanupResize = () => {
        observer.disconnect()
      }
    } else {
      const onWindowResize = (): void => {
        fitAndResize()
      }
      window.addEventListener('resize', onWindowResize)
      cleanupResize = () => {
        window.removeEventListener('resize', onWindowResize)
      }
    }
    fitAndResize()

    setTerminalMounted(true)
    return () => {
      disposed = true
      setSessionConnected(false)
      shellReadiness?.dispose()
      draftReadiness?.dispose()
      draftReadinessRef.current = null
      writeToTerminalRef.current = null
      activitySession?.dispose()
      cancelSubmitCr?.()
      cancelSubmitCr = undefined
      terminalRef.current = null
      fontReadyRef.current = false
      pendingOutputRef.current = []
      pendingOutputLengthRef.current = 0
      sendRef.current = null
      sendKeyRef.current = null
      clipboardRef.current = null
      fitRef.current = null
      cleanupResize()
      unsubscribeData()
      unsubscribeExit()
      titleSubscription.dispose()
      // The title belongs to this terminal view (spec session-titles
      // Behaviour 6): exit, retry or eviction clears it.
      if (lastTitle !== null && lastTitle.length > 0) onTitleChangeRef.current?.('')
      unsubscribeOsc7.dispose()
      // The directory belongs to this terminal view like the title.
      if (lastCwd !== null) onCwdChangeRef.current?.('')
      unsubscribeBell.dispose()
      unsubscribeOsc9.dispose()
      unsubscribeOsc99.dispose()
      writeParsedSubscription.dispose()
      inputSubscription.dispose()
      fileLinks?.dispose()
      terminal.dispose()
    }
    // Session identity is fixed per mount; the host remounts (new generation)
    // when a dead session must be replaced.
  }, [chatId, cwd, projectId, settings])

  // biome-ignore lint/correctness/useExhaustiveDependencies: focusRequest is a deliberate trigger for a view that is already focused.
  useEffect(() => {
    if (!focused) {
      return
    }
    terminalRef.current?.focus()
  }, [focused, focusRequest])

  // Load before the first output, then apply family/size changes to this
  // view only. Cleanup rejects stale loads, including after disposal.
  // biome-ignore lint/correctness/useExhaustiveDependencies: identity changes mount a fresh view; that view also needs its fonts loaded.
  useEffect(() => {
    const terminal = terminalRef.current
    if (terminal === null) return
    let obsolete = false
    let metricFrame: number | undefined
    const size = terminalFontSize ?? DEFAULT_TERMINAL_FONT_SIZE
    const families = { text: terminalFontFamilies.text, icons: terminalFontFamilies.icons }
    const apply = (error: string | null): void => {
      if (obsolete || terminalRef.current !== terminal) return
      setFontError(error)
      const sizeChanged = terminal.options.fontSize !== size
      terminal.options.fontFamily = terminalFontStack(families)
      terminal.options.fontSize = size
      if (sizeChanged) {
        // The DOM renderer can measure glyphs at the previous CSS size while
        // handling the option change. Rebuild its width cache after the browser
        // has laid out the new size using the equivalent default font weights.
        metricFrame = requestAnimationFrame(() => {
          metricFrame = requestAnimationFrame(() => {
            if (obsolete || terminalRef.current !== terminal) return
            terminal.options.fontWeight = terminal.options.fontWeight === 'normal' ? 400 : 'normal'
          })
        })
      }
      fitRef.current?.()
      fontReadyRef.current = true
      for (const data of pendingOutputRef.current) {
        if (writeToTerminalRef.current !== null) writeToTerminalRef.current(data)
        else terminal.write(data)
      }
      pendingOutputRef.current = []
      pendingOutputLengthRef.current = 0
    }
    const loading = loadTerminalFonts(families, size)
    if (loading === null) apply(null)
    else
      void loading.then(
        () => apply(null),
        () => apply('Failed to load terminal fonts. Text remains available using fallback fonts.'),
      )
    return () => {
      obsolete = true
      if (metricFrame !== undefined) cancelAnimationFrame(metricFrame)
    }
  }, [chatId, cwd, terminalFontSize, terminalFontFamilies.text, terminalFontFamilies.icons])

  const waitingForStartup = injected?.afterStartup === true && !startupReady
  useEffect(() => {
    if (waitingForStartup) {
      draftReadinessRef.current?.arm()
    }
  }, [waitingForStartup])

  const readyInjection =
    injected !== null && (!injected.afterStartup || startupReady) ? injected : null

  return (
    <>
      {fontError ? (
        <p role="alert" className="text-xs text-error">
          {fontError}
        </p>
      ) : null}
      {/* Right-click copy/paste menu over the terminal view. onContextMenu
          also covers xterm's textarea, so it fires even while the view keeps
          keyboard focus. */}
      {/* biome-ignore lint/a11y/noStaticElementInteractions: the view hosts the context-menu gesture (right click); the menu items are real buttons and the menu closes on Escape. */}
      <div
        ref={canvasRef}
        className="nk-terminal-canvas h-full w-full bg-terminal outline-none"
        data-testid={`terminal-canvas-${chatId}`}
        tabIndex={-1}
        style={{ display: visible ? 'block' : 'none' }}
        onContextMenu={(event) => {
          event.preventDefault()
          setContextMenu({ x: event.clientX, y: event.clientY })
        }}
      >
        {/* One uniform 12px inset around the whole terminal window: the prompt
            frame aligns with the terminal text edges, and bottom, side and top
            margins read as one padding (user feedback 2026-10-01). The fit host
            itself must stay paddingless: FitAddon measures only the host box,
            so host padding made the xterm screen overflow it and the last text
            row touched the prompt frame (measured 0.9px gap). */}
        <div className="nk-terminal-inset flex h-full w-full flex-col p-3">
          {/* The fit host is absolute inside a flex slot. In flow, xterm's
              scroll area grows the slot on wheel scroll, FitAddon then
              reports a huge grid, and the layout stays broken until a window
              resize refits. Absolute + overflow hidden keeps the measured
              box equal to the slot. The host stays paddingless: FitAddon
              measures only this box. */}
          <div className="relative min-h-0 min-w-0 flex-1">
            <div
              ref={containerRef}
              className="terminal-fit-host absolute inset-0 overflow-hidden"
            />
            {copyNotice !== null ? (
              <output
                className="pointer-events-none absolute top-1 right-1 z-10 rounded-md border border-edge bg-panel px-2 py-1 text-xs text-ink-secondary shadow-lg"
                data-testid={TEST_ID.terminalCopyNotice}
              >
                {copyNotice.text}
              </output>
            ) : null}
          </div>
          {showPrompt ? (
            <PromptActions
              visible={terminalActionsVisible}
              keypadVisible={terminalKeypadVisible}
              dictation={dictation}
              dictationControl={dictationControl}
              chatId={chatId}
              chatLabel={chatLabel}
              onFocusTerminal={focusTerminal}
              onPasteToTerminal={terminalMounted ? pasteToTerminal : undefined}
              orphanedInsertLocked={!sessionConnected || suppressSpawn}
              onLockedOrphanedInsert={handleLockedOrphanedInsert}
              hotkeyRoot={() => canvasRef.current}
              hotkeyEnabled={visible}
              onSend={() => sendRef.current?.('')}
              onSendKey={(key) => sendKeyRef.current?.(key)}
              injected={readyInjection}
              onInjected={readyInjection !== null ? onInjected : undefined}
            />
          ) : null}
        </div>
      </div>
      {contextMenu !== null ? (
        <TerminalContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          hasSelection={(terminalRef.current?.hasSelection() ?? false) && visible}
          canPasteThroughProgram={
            terminalRef.current?.buffer.active.type === 'alternate' && visible
          }
          onCopy={() => {
            clipboardRef.current?.copy()
            setContextMenu(null)
          }}
          onPaste={() => {
            clipboardRef.current?.paste()
            setContextMenu(null)
          }}
          onPasteThroughProgram={() => {
            if (visible) clipboardRef.current?.pasteThroughProgram()
            setContextMenu(null)
          }}
          onSelectAll={() => {
            terminalRef.current?.selectAll()
            setContextMenu(null)
          }}
          onCopyAll={() => {
            setContextMenu(null)
            const terminal = terminalRef.current
            if (terminal === null) return
            const buffer = terminalCopyAllNormalBuffer
              ? terminal.buffer.normal
              : terminal.buffer.active
            const { text, lineCount } = bufferText(buffer)
            if (lineCount === 0) {
              setCopyNotice({ text: 'Nothing to copy' })
              return
            }
            const clipboard = navigatorClipboard()
            if (clipboard === null) {
              setCopyNotice({ text: 'Copy failed' })
              return
            }
            clipboard
              .writeText(text)
              .then(() =>
                setCopyNotice({
                  text: `Copied ${lineCount} ${lineCount === 1 ? 'line' : 'lines'}`,
                }),
              )
              .catch(() => setCopyNotice({ text: 'Copy failed' }))
          }}
          onClose={() => setContextMenu(null)}
        />
      ) : null}
    </>
  )
}
