import {
  type DictationDestination,
  type DictationResult,
  isSurfaceDestination,
} from '@shared/contracts/dictation-contract'
import type React from 'react'
import { useEffect, useRef, useState } from 'react'
import type { DesktopDictationControl } from '../../hooks/useDesktopDictation'
import { useDictationHotkeySurface } from '../../hooks/useDictationHotkeySurface'
import { type DictationPlace, dictationBusyReason, dictationPlace } from '../../lib/dictation/place'
import { Icon } from '../../lib/icons'
import { TEST_ID } from '../../lib/test-ids'
import { OrphanedTranscriptBanner } from './OrphanedTranscriptBanner'

// Chat terminal actions. Text is pasted into the console; Send presses Enter.

export type TerminalKeypadKey = 'left' | 'right' | 'up' | 'down' | 'backspace'

const KEYPAD_BUTTONS: ReadonlyArray<{
  key: TerminalKeypadKey
  label: string
  title: string
  testId: string
  icon: (typeof Icon)['arrowLeft']
}> = [
  {
    key: 'left',
    label: 'Left',
    title: 'Send Left arrow to the console.',
    testId: TEST_ID.terminalPromptKeyLeft,
    icon: Icon.arrowLeft,
  },
  {
    key: 'right',
    label: 'Right',
    title: 'Send Right arrow to the console.',
    testId: TEST_ID.terminalPromptKeyRight,
    icon: Icon.arrowRight,
  },
  {
    key: 'up',
    label: 'Up',
    title: 'Send Up arrow to the console.',
    testId: TEST_ID.terminalPromptKeyUp,
    icon: Icon.arrowUp,
  },
  {
    key: 'down',
    label: 'Down',
    title: 'Send Down arrow to the console.',
    testId: TEST_ID.terminalPromptKeyDown,
    icon: Icon.arrowDown,
  },
  {
    key: 'backspace',
    label: 'Backspace',
    title: 'Send Backspace to the console.',
    testId: TEST_ID.terminalPromptKeyBackspace,
    icon: Icon.backspace,
  },
]

/** External draft fill (Handoff/Resume paste, spec handoff-resume-flow): the
    nonce lets the same text re-inject and the host drop exactly this fill. */
export interface PromptInjection {
  text: string
  nonce: number
  /** Wait for the newly spawned process to signal input readiness before pasting. */
  afterStartup?: boolean
}

export interface UnifiedDictationControl {
  state: import('../../lib/dictation/controller').DictationState
  destination?: DictationDestination | null
  isRecording: boolean
  isTranscribing: boolean
  isBusy: boolean
  durationSeconds?: number
  error: string | null
  warning: string | null
  result: DictationResult | null
  rawText?: string | null
  text?: string | null
  hasModifiedTranscript?: boolean
  reverted?: boolean
  orphanedTranscripts?: DictationResult[]
  start: (chatId?: string, retrySessionId?: string | null) => Promise<void>
  stop: () => Promise<void>
  cancel: () => Promise<void>
  reset?: () => void
  revertToRaw?: () => void
  restoreEdited?: () => void
  dismissOrphaned?: (sessionId: string) => void
  consumeOrphaned?: (chatId: string) => DictationResult | null
  markInserted?: (sessionId: string) => void
  isInserted?: (sessionId: string) => boolean
  disabledReason?: string | null
  /** The surface that keeps the dictation to itself, also after its take. */
  heldBy?: DictationPlace | null
  /** Shows why a dictation did not start. */
  refuse?: (reason: string) => void
  /** Live 0..1 microphone level while recording, delivered without a render. */
  subscribeLevel?: (listener: (level: number) => void) => () => void
}

export interface PromptActionsProps {
  /** Presentation only: injection and transcription delivery stay mounted. */
  visible?: boolean
  /** Shows the keyboard buttons panel (arrows and Backspace) below the console. */
  keypadVisible?: boolean
  dictation?: DesktopDictationControl
  dictationControl?: UnifiedDictationControl
  chatId?: string
  /** Names a recovered transcript's chat. An empty result falls back to the id. */
  chatLabel?: (chatId: string) => string
  /** Forces the OpenWhispr desktop shortcut path. By default it is used
      when it is the dictation method selected in Settings (AC-014). */
  useDesktopBypass?: boolean
  onSend: () => void
  onSendKey?: (key: TerminalKeypadKey) => void
  onFocusTerminal?: () => boolean
  /** Available once the terminal view can receive pasted text. */
  onPasteToTerminal?: (text: string) => void
  /** Blocks inserting a recovered transcript while the session is not connected. */
  orphanedInsertLocked?: boolean
  /** Notifies the user when Insert transcript is blocked on a locked session. */
  onLockedOrphanedInsert?: () => void
  /** Pending text addressed to this console, pasted without submitting. */
  injected?: PromptInjection | null
  /** F8 surface root (spec dictation-hotkey); defaults to the action row. */
  hotkeyRoot?: () => HTMLElement | null
  /** Whether this prompt's chat is shown, so F8 may target it. */
  hotkeyEnabled?: boolean
  /** Reports consumption so the host can drop the pending injection. */
  onInjected?: () => void
}

export function PromptActions({
  visible = true,
  keypadVisible = false,
  onSend,
  onSendKey,
  injected = null,
  onInjected,
  dictation,
  dictationControl,
  chatId,
  chatLabel,
  useDesktopBypass,
  onFocusTerminal,
  onPasteToTerminal,
  orphanedInsertLocked = false,
  onLockedOrphanedInsert,
  hotkeyRoot,
  hotkeyEnabled = true,
}: PromptActionsProps): React.JSX.Element | null {
  const [focusError, setFocusError] = useState<string | null>(null)
  const formRef = useRef<HTMLFormElement | null>(null)
  const levelMeterRef = useRef<HTMLSpanElement | null>(null)
  const onInjectedRef = useRef(onInjected)
  onInjectedRef.current = onInjected
  const lastAppliedNonceRef = useRef<number | null>(null)

  const lastResultIdRef = useRef<string | null>(null)
  // Latest shared control for the result effect, which re-runs per result only.
  const dictationControlRef = useRef(dictationControl)
  dictationControlRef.current = dictationControl

  // An unknown method choice (null) fails closed onto the disabled desktop
  // path instead of recording with an STT adapter.
  const isDesktopBypass = Boolean(
    useDesktopBypass || dictation?.selected === true || dictation?.selected === null,
  )

  useEffect(() => {
    if (!onPasteToTerminal || injected === null || injected.nonce === lastAppliedNonceRef.current) {
      return
    }
    lastAppliedNonceRef.current = injected.nonce
    onPasteToTerminal(injected.text)
    onInjectedRef.current?.()
  }, [injected, onPasteToTerminal])

  useEffect(() => {
    const res = dictationControl?.result
    if (res?.outcome !== 'success' || !res.text || res.sessionId === lastResultIdRef.current) {
      return
    }
    if (isSurfaceDestination(res.destination)) return
    // The control is shared by every chat prompt: only the addressed chat
    // inserts the take.
    if (chatId !== undefined && res.chatId !== chatId) return
    // A remounted prompt (session retry) sees the same shared result again.
    const control = dictationControlRef.current
    if (control?.isInserted?.(res.sessionId)) return
    if (!onPasteToTerminal) return
    lastResultIdRef.current = res.sessionId
    control?.markInserted?.(res.sessionId)
    onPasteToTerminal(res.text)
  }, [dictationControl?.result, chatId, onPasteToTerminal])

  // Another surface (Quick notes, Kanban new task, the board toolbar) owns the
  // shared controller; chat prompts say where instead of starting a take.
  const place = dictationControl ? dictationPlace(dictationControl) : null
  const refusal = place === null || place === 'chat' ? null : dictationBusyReason(place)
  // The live microphone meter updates one CSS variable per worklet message, so
  // a ten-hertz level never re-renders the terminal workspace (NEKODE-200).
  const isRecording = refusal === null && (dictationControl?.isRecording ?? false)
  const subscribeLevel = dictationControl?.subscribeLevel
  useEffect(() => {
    if (!isRecording || !subscribeLevel) return
    return subscribeLevel((next) => {
      const level = Number.isFinite(next) ? Math.min(1, Math.max(0, next)) : 0
      levelMeterRef.current?.style.setProperty('--dictation-level', level.toFixed(3))
    })
  }, [isRecording, subscribeLevel])

  function activateDesktopDictation(): void {
    if (!dictation || dictation.disabledReason !== null || dictation.busy) return
    setFocusError(null)
    if (!onFocusTerminal?.()) {
      setFocusError('The console cannot receive focus. Select an available chat and try again.')
      return
    }
    void dictation.activate()
  }

  function handleDictationClick(): void {
    if (isDesktopBypass || (!dictationControl && dictation)) {
      activateDesktopDictation()
      return
    }
    if (!dictationControl) return
    if (refusal !== null) {
      dictationControl.refuse?.(refusal)
      return
    }
    if (dictationControl.isRecording) {
      void dictationControl.stop()
    } else if (
      dictationControl.state === 'idle' ||
      dictationControl.state === 'error' ||
      dictationControl.state === 'cancelled'
    ) {
      void dictationControl.start(chatId)
    } else {
      return
    }
    // The button disables while transcribing; keep focus inside the form so
    // Esc still reaches the cancel handler.
    formRef.current?.focus()
  }

  function handleInsertOrphaned(transcript: DictationResult): void {
    if (orphanedInsertLocked || !onPasteToTerminal) {
      onLockedOrphanedInsert?.()
      return
    }
    onPasteToTerminal(transcript.text)
    dictationControl?.dismissOrphaned?.(transcript.sessionId)
  }

  const isButtonDisabled = isDesktopBypass
    ? !dictation || dictation.disabledReason !== null || dictation.busy
    : !dictationControl
      ? dictation
        ? dictation.disabledReason !== null || dictation.busy
        : true
      : refusal !== null
        ? false
        : dictationControl.disabledReason !== null && dictationControl.disabledReason !== undefined
          ? true
          : dictationControl.isTranscribing

  let buttonLabel = 'Dictation'
  let buttonIcon: React.ReactNode = <Icon.dictation size={14} aria-hidden />

  if (isDesktopBypass || (!dictationControl && dictation)) {
    buttonLabel = dictation?.busy ? 'Sending shortcut...' : 'Dictation'
  } else if (dictationControl && refusal === null) {
    if (dictationControl.isRecording) {
      buttonLabel =
        (dictationControl.durationSeconds ?? 0) > 0
          ? `Recording (${dictationControl.durationSeconds}s)...`
          : 'Recording...'
      buttonIcon = (
        <span
          ref={levelMeterRef}
          className="nk-dictation-level"
          data-testid={TEST_ID.terminalPromptDictationLevel}
          aria-hidden="true"
        >
          <span />
          <span />
          <span />
          <span />
        </span>
      )
    } else if (dictationControl.state === 'post_processing') {
      buttonLabel = 'Processing...'
      buttonIcon = <Icon.running size={14} className="animate-spin" aria-hidden />
    } else if (dictationControl.isTranscribing) {
      buttonLabel = 'Transcribing...'
      buttonIcon = <Icon.running size={14} className="animate-spin" aria-hidden />
    }
  }

  const buttonTitle =
    isDesktopBypass || (!dictationControl && dictation)
      ? (dictation?.disabledReason ??
        (dictation
          ? 'Send Ctrl + Super / Tap to OpenWhispr (F8). It pastes into the currently focused field.'
          : 'Desktop dictation is available in chat prompts after setup in Settings.'))
      : (refusal ??
        dictationControl?.disabledReason ??
        (dictationControl
          ? dictationControl.isRecording
            ? 'Click or press F8 to stop recording (or press Esc to cancel).'
            : 'Click or press F8 to dictate.'
          : 'Desktop dictation is available in chat prompts after setup in Settings.'))

  // The control is shared by every chat prompt: a take's error or warning
  // belongs to the chat that recorded it.
  const ownsResult =
    !isSurfaceDestination(dictationControl?.result?.destination) &&
    (chatId === undefined || !dictationControl?.result || dictationControl.result.chatId === chatId)
  const dictationWarning = ownsResult ? dictationControl?.warning : null
  const activeError = isDesktopBypass
    ? dictation?.error
    : ((ownsResult ? dictationControl?.error : null) ?? dictation?.error)
  const sendButton = (
    <button
      type="submit"
      className="nk-prompt-submit flex h-full shrink-0 items-center gap-1.5 bg-button px-2.5 text-xs text-ink hover:bg-button-hover disabled:cursor-not-allowed disabled:text-ink-disabled"
      data-testid={TEST_ID.terminalPromptSend}
      title="Press Enter in the console."
    >
      <Icon.send size={14} aria-hidden />
      Send
    </button>
  )
  const dictationButton = (
    <button
      type="button"
      className="flex h-full shrink-0 items-center gap-1.5 bg-button px-2.5 text-xs text-ink hover:bg-button-hover disabled:cursor-not-allowed disabled:text-ink-disabled aria-disabled:cursor-not-allowed aria-disabled:text-ink-disabled"
      data-testid={TEST_ID.terminalPromptDictation}
      title={buttonTitle}
      disabled={isButtonDisabled}
      aria-disabled={(!isDesktopBypass && refusal !== null) || undefined}
      aria-busy={
        isDesktopBypass
          ? (dictation?.busy ?? false)
          : refusal === null && (dictationControl?.isBusy ?? false)
      }
      onClick={handleDictationClick}
    >
      {buttonIcon}
      {buttonLabel}
    </button>
  )

  useDictationHotkeySurface(
    visible && hotkeyEnabled,
    () => hotkeyRoot?.() ?? formRef.current,
    () => {
      if (!isButtonDisabled) handleDictationClick()
    },
  )

  const orphanedTranscripts = dictationControl?.orphanedTranscripts ?? []
  const hasOrphaned = orphanedTranscripts.length > 0
  const hasControls = visible || keypadVisible

  if (!hasControls && !hasOrphaned) return null

  const orphanedBanners = orphanedTranscripts.map((orphaned) => {
    const named = chatLabel?.(orphaned.chatId)?.trim()
    return (
      <OrphanedTranscriptBanner
        key={orphaned.sessionId}
        transcript={orphaned}
        label={named && named.length > 0 ? named : orphaned.chatId}
        onInsert={() => handleInsertOrphaned(orphaned)}
        onDismiss={() => dictationControl?.dismissOrphaned?.(orphaned.sessionId)}
      />
    )
  })

  if (!hasControls) {
    return (
      <div className="nk-prompt relative flex shrink-0 flex-wrap items-center justify-center gap-2 bg-terminal pt-2">
        {orphanedBanners}
      </div>
    )
  }

  return (
    <form
      ref={formRef}
      tabIndex={-1}
      className="nk-prompt relative flex shrink-0 flex-wrap items-center justify-center gap-2 bg-terminal pt-2"
      onSubmit={(event) => {
        event.preventDefault()
        onSend()
      }}
      onKeyDown={(event) => {
        // Esc cancels capture and aborts in-flight transcription (AC-012),
        // from the action row or the Dictation button.
        if (
          event.key === 'Escape' &&
          !isDesktopBypass &&
          refusal === null &&
          dictationControl?.isBusy
        ) {
          event.preventDefault()
          void dictationControl.cancel()
        }
      }}
    >
      {orphanedBanners}
      {visible ? (
        <div className="nk-prompt-frame relative flex h-control shrink-0 items-stretch overflow-hidden rounded-md border border-control-edge bg-panel focus-within:border-info">
          <div className="flex h-full shrink-0 items-stretch bg-button">
            {dictationButton}
            {/* Toolbar-standard separator (design doc 5): a single low-contrast
                hairline, vertically centered, shorter than the buttons. */}
            <span aria-hidden="true" className="h-4 w-px self-center bg-divider" />
            {sendButton}
          </div>
        </div>
      ) : null}
      {keypadVisible ? (
        <fieldset
          aria-label="Keyboard buttons"
          data-testid={TEST_ID.terminalPromptKeypad}
          className="nk-prompt-frame relative m-0 flex h-control shrink-0 items-stretch overflow-hidden rounded-md border border-control-edge bg-panel p-0 focus-within:border-info"
        >
          <div className="flex h-full shrink-0 items-stretch bg-button">
            {KEYPAD_BUTTONS.map(({ key, label, title, testId, icon: Glyph }, index) => (
              <div key={key} className="flex h-full shrink-0 items-stretch">
                {index > 0 ? (
                  <span aria-hidden="true" className="h-4 w-px self-center bg-divider" />
                ) : null}
                <button
                  type="button"
                  className="flex h-full shrink-0 items-center justify-center bg-button px-2 text-xs text-ink hover:bg-button-hover disabled:cursor-not-allowed disabled:text-ink-disabled"
                  data-testid={testId}
                  aria-label={label}
                  title={title}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => onSendKey?.(key)}
                >
                  <Glyph size={14} aria-hidden />
                </button>
              </div>
            ))}
          </div>
        </fieldset>
      ) : null}
      {visible && (focusError ?? activeError) ? (
        <p role="alert" className="w-full text-xs text-error">
          {focusError ?? activeError}
        </p>
      ) : null}
      {visible && dictationWarning ? (
        <p role="status" className="w-full text-xs text-warning">
          {dictationWarning === 'post-processing-rejected'
            ? 'Safety guardrails preserved original transcript.'
            : dictationWarning}
        </p>
      ) : null}
    </form>
  )
}
