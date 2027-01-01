import type { DictationResult } from '@shared/contracts/dictation-contract'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { installDictationHotkey } from '../../lib/dictation/hotkey'
import { TEST_ID } from '../../lib/test-ids'
import { PromptActions, type UnifiedDictationControl } from './PromptActions'

afterEach(cleanup)

function control(overrides: Partial<UnifiedDictationControl> = {}): UnifiedDictationControl {
  return {
    state: 'idle',
    isRecording: false,
    isTranscribing: false,
    isBusy: false,
    error: null,
    warning: null,
    result: null,
    start: vi.fn(async () => {}),
    stop: vi.fn(async () => {}),
    cancel: vi.fn(async () => {}),
    ...overrides,
  }
}

const result: DictationResult = {
  sessionId: 'take-1',
  chatId: 'chat-1',
  outcome: 'success',
  text: 'Formatted take',
  rawText: 'raw take',
  warning: null,
  error: null,
  retryable: false,
}

describe('terminal actions', () => {
  it('renders Dictation then Send without any text field and sends on click', () => {
    const onSend = vi.fn()
    const { container } = render(<PromptActions onSend={onSend} />)
    expect(container.querySelector('input, textarea')).toBeNull()
    const [dictation, send] = screen.getAllByRole('button')
    expect(dictation.textContent).toBe('Dictation')
    expect(send.textContent).toContain('Send')
    fireEvent.click(send)
    expect(onSend).toHaveBeenCalledOnce()
  })

  it('waits for the console before pasting an injection and consumes each nonce once', () => {
    const onSend = vi.fn()
    const onInjected = vi.fn()
    const onPasteToTerminal = vi.fn()
    const props = {
      onSend,
      onInjected,
      injected: { text: 'Resume\nFollow instructions.', nonce: 1 },
    }
    const view = render(<PromptActions {...props} />)
    expect(onInjected).not.toHaveBeenCalled()
    view.rerender(<PromptActions {...props} onPasteToTerminal={onPasteToTerminal} />)
    expect(onPasteToTerminal).toHaveBeenCalledExactlyOnceWith(props.injected.text)
    expect(onInjected).toHaveBeenCalledOnce()
    view.rerender(
      <PromptActions
        {...props}
        injected={{ ...props.injected }}
        onPasteToTerminal={onPasteToTerminal}
      />,
    )
    expect(onPasteToTerminal).toHaveBeenCalledOnce()
    view.rerender(
      <PromptActions
        {...props}
        injected={{ ...props.injected, nonce: 2 }}
        onPasteToTerminal={onPasteToTerminal}
      />,
    )
    expect(onPasteToTerminal).toHaveBeenCalledTimes(2)
    expect(onInjected).toHaveBeenCalledTimes(2)
    expect(onSend).not.toHaveBeenCalled()
  })

  it('focuses the console before dispatching desktop dictation and refuses failed focus', async () => {
    const onFocusTerminal = vi.fn(() => true)
    const activate = vi.fn(async () => {
      expect(onFocusTerminal).toHaveBeenCalledOnce()
    })
    const props = {
      onSend: vi.fn(),
      onFocusTerminal,
      dictation: { selected: true, disabledReason: null, busy: false, error: null, activate },
    }
    render(<PromptActions {...props} />)
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Dictation' })))
    expect(activate).toHaveBeenCalledOnce()
    onFocusTerminal.mockReturnValue(false)
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Dictation' })))
    expect(activate).toHaveBeenCalledOnce()
    expect(screen.getByRole('alert').textContent).toContain('console cannot receive focus')
    expect(props.onSend).not.toHaveBeenCalled()
  })

  it.each([null, true])(
    'keeps an unconfigured desktop method disabled (selected: %s)',
    (selected) => {
      const unified = control()
      const activate = vi.fn()
      render(
        <PromptActions
          onSend={vi.fn()}
          dictationControl={unified}
          dictation={{
            selected,
            disabledReason: 'Confirm setup in Settings.',
            busy: false,
            error: null,
            activate,
          }}
        />,
      )
      fireEvent.click(screen.getByRole('button', { name: 'Dictation' }))
      expect(
        (screen.getByRole('button', { name: 'Dictation' }) as HTMLButtonElement).disabled,
      ).toBe(true)
      expect(unified.start).not.toHaveBeenCalled()
      expect(activate).not.toHaveBeenCalled()
    },
  )

  it('F8 starts and stops the shown chat take, and ignores a hidden chat (spec dictation-hotkey AC1, AC2)', async () => {
    const remove = installDictationHotkey(window)
    try {
      const unified = control()
      const view = render(
        <>
          <PromptActions onSend={vi.fn()} chatId="chat-1" dictationControl={unified} />
          <PromptActions
            onSend={vi.fn()}
            chatId="chat-2"
            dictationControl={unified}
            hotkeyEnabled={false}
          />
        </>,
      )
      await act(async () => fireEvent.keyDown(document.body, { key: 'F8' }))
      expect(unified.start).toHaveBeenCalledExactlyOnceWith('chat-1')
      view.rerender(
        <PromptActions
          onSend={vi.fn()}
          chatId="chat-1"
          dictationControl={{ ...unified, state: 'recording', isRecording: true, isBusy: true }}
        />,
      )
      await act(async () => fireEvent.keyDown(document.body, { key: 'F8' }))
      expect(unified.stop).toHaveBeenCalledOnce()
      view.rerender(
        <PromptActions
          onSend={vi.fn()}
          chatId="chat-1"
          dictationControl={{
            ...unified,
            state: 'transcribing',
            isTranscribing: true,
            isBusy: true,
          }}
        />,
      )
      await act(async () => fireEvent.keyDown(document.body, { key: 'F8' }))
      expect(unified.start).toHaveBeenCalledOnce()
      expect(unified.stop).toHaveBeenCalledOnce()
    } finally {
      remove()
    }
  })

  it('F8 with focus in the console (inside hotkeyRoot, outside the form) starts the take and never reaches the console', async () => {
    const remove = installDictationHotkey(window)
    try {
      const unified = control()
      const canvas = document.createElement('div')
      const console_ = document.createElement('textarea')
      canvas.append(console_)
      document.body.append(canvas)
      const other = document.createElement('div')
      document.body.append(other)
      render(
        <>
          <PromptActions
            onSend={vi.fn()}
            chatId="chat-1"
            dictationControl={unified}
            hotkeyRoot={() => canvas}
          />
          <PromptActions onSend={vi.fn()} chatId="chat-2" dictationControl={unified} />
        </>,
        { container: other },
      )
      const seen = vi.fn()
      console_.addEventListener('keydown', seen)
      console_.focus()
      await act(async () => fireEvent.keyDown(console_, { key: 'F8' }))
      expect(unified.start).toHaveBeenCalledExactlyOnceWith('chat-1')
      expect(seen).not.toHaveBeenCalled()
    } finally {
      remove()
      document.body.replaceChildren()
    }
  })

  it('starts and stops recording, keeps Esc reachable while transcribing, and cancels', async () => {
    const unified = control()
    const onSend = vi.fn()
    const view = render(
      <PromptActions onSend={onSend} chatId="chat-1" dictationControl={unified} />,
    )
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Dictation' })))
    expect(unified.start).toHaveBeenCalledWith('chat-1')
    const form = screen.getByRole('button', { name: 'Send' }).closest('form')
    expect(document.activeElement).toBe(form)
    view.rerender(
      <PromptActions
        onSend={onSend}
        dictationControl={{
          ...unified,
          state: 'recording',
          isRecording: true,
          isBusy: true,
          durationSeconds: 3,
        }}
      />,
    )
    await act(async () =>
      fireEvent.click(screen.getByRole('button', { name: 'Recording (3s)...' })),
    )
    expect(unified.stop).toHaveBeenCalledOnce()
    view.rerender(
      <PromptActions
        onSend={onSend}
        dictationControl={{ ...unified, state: 'transcribing', isTranscribing: true, isBusy: true }}
      />,
    )
    expect(
      (screen.getByRole('button', { name: 'Transcribing...' }) as HTMLButtonElement).disabled,
    ).toBe(true)
    expect(document.activeElement).toBe(form)
    fireEvent.keyDown(form as HTMLFormElement, { key: 'Escape' })
    expect(unified.cancel).toHaveBeenCalledOnce()
    expect(onSend).not.toHaveBeenCalled()
  })

  it('shows a live microphone meter on the recording button without re-rendering', () => {
    let listener: ((level: number) => void) | null = null
    const unsubscribe = vi.fn()
    const subscribeLevel = vi.fn((next: (level: number) => void) => {
      listener = next
      return unsubscribe
    })
    const unified = control({
      state: 'recording',
      isRecording: true,
      isBusy: true,
      subscribeLevel,
    })
    const view = render(
      <PromptActions onSend={vi.fn()} chatId="chat-1" dictationControl={unified} />,
    )
    const meter = screen.getByTestId(TEST_ID.terminalPromptDictationLevel)
    expect(subscribeLevel).toHaveBeenCalledOnce()

    act(() => listener?.(0.42))
    expect(meter.style.getPropertyValue('--dictation-level')).toBe('0.420')
    act(() => listener?.(4))
    expect(meter.style.getPropertyValue('--dictation-level')).toBe('1.000')
    act(() => listener?.(Number.NaN))
    expect(meter.style.getPropertyValue('--dictation-level')).toBe('0.000')

    view.unmount()
    expect(unsubscribe).toHaveBeenCalledOnce()
  })

  it('hides the microphone meter when not recording', () => {
    render(<PromptActions onSend={vi.fn()} dictationControl={control()} />)
    expect(screen.queryByTestId(TEST_ID.terminalPromptDictationLevel)).toBeNull()
  })

  it('pastes a successful take only into its addressed console, once, without submitting', () => {
    const onPasteToTerminal = vi.fn()
    const onSend = vi.fn()
    const markInserted = vi.fn()
    const unified = control({ result, markInserted })
    const props = { onSend, dictationControl: unified, onPasteToTerminal }
    const view = render(<PromptActions {...props} chatId="chat-2" />)
    expect(onPasteToTerminal).not.toHaveBeenCalled()
    view.rerender(<PromptActions {...props} chatId="chat-1" />)
    expect(onPasteToTerminal).toHaveBeenCalledExactlyOnceWith(result.text)
    expect(markInserted).toHaveBeenCalledWith(result.sessionId)
    view.rerender(
      <PromptActions
        {...props}
        chatId="chat-1"
        dictationControl={{ ...unified, result: { ...result } }}
      />,
    )
    expect(onPasteToTerminal).toHaveBeenCalledOnce()
    expect(onSend).not.toHaveBeenCalled()
  })

  it('waits for the console before marking a take inserted and does not repeat it after remount', () => {
    const onPasteToTerminal = vi.fn()
    const markInserted = vi.fn()
    const isInserted = vi.fn(() => false)
    const unified = control({ result, markInserted, isInserted })
    const props = { onSend: vi.fn(), chatId: 'chat-1', dictationControl: unified }
    const view = render(<PromptActions {...props} />)
    expect(markInserted).not.toHaveBeenCalled()
    view.rerender(<PromptActions {...props} onPasteToTerminal={onPasteToTerminal} />)
    expect(onPasteToTerminal).toHaveBeenCalledOnce()
    view.unmount()
    isInserted.mockReturnValue(true)
    render(<PromptActions {...props} onPasteToTerminal={onPasteToTerminal} />)
    expect(onPasteToTerminal).toHaveBeenCalledOnce()
  })

  it('pastes a recovered transcript and dismisses it only when the console is available', () => {
    const dismissOrphaned = vi.fn()
    const onPasteToTerminal = vi.fn()
    const props = {
      onSend: vi.fn(),
      dictationControl: control({ orphanedTranscripts: [result], dismissOrphaned }),
      chatLabel: () => 'First chat in Demo',
    }
    const view = render(<PromptActions {...props} />)
    expect(screen.getByTestId('orphaned-transcript-banner').textContent).toContain(
      'First chat in Demo',
    )
    fireEvent.click(screen.getByRole('button', { name: 'Insert transcript' }))
    expect(dismissOrphaned).not.toHaveBeenCalled()
    view.rerender(<PromptActions {...props} onPasteToTerminal={onPasteToTerminal} />)
    fireEvent.click(screen.getByRole('button', { name: 'Insert transcript' }))
    expect(onPasteToTerminal).toHaveBeenCalledExactlyOnceWith(result.text)
    expect(dismissOrphaned).toHaveBeenCalledExactlyOnceWith(result.sessionId)
    expect(props.onSend).not.toHaveBeenCalled()
  })

  it('shows errors and guardrail warnings only in the chat that owns the result', () => {
    const unified = control({
      result: { ...result, outcome: 'failed' },
      error: 'Check the provider key.',
      warning: 'post-processing-rejected',
    })
    const props = { onSend: vi.fn(), dictationControl: unified }
    const view = render(<PromptActions {...props} chatId="chat-2" />)
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.queryByRole('status')).toBeNull()
    view.rerender(<PromptActions {...props} chatId="chat-1" />)
    expect(screen.getByRole('alert').textContent).toBe('Check the provider key.')
    expect(screen.getByRole('status').textContent).toContain('preserved original transcript')
  })

  it('refuses chat dictation while the toolbar still writes a task after its take', () => {
    const start = vi.fn(async () => {})
    const refuse = vi.fn()
    render(
      <PromptActions
        onSend={vi.fn()}
        chatId="chat-1"
        onPasteToTerminal={vi.fn()}
        dictationControl={control({ heldBy: 'board-toolbar', start, refuse })}
      />,
    )
    const button = screen.getByRole<HTMLButtonElement>('button', { name: 'Dictation' })
    expect(button.getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(button)
    expect(refuse).toHaveBeenCalledExactlyOnceWith(
      'Dictation is active beside New task. Finish it first.',
    )
    expect(start).not.toHaveBeenCalled()
  })

  it('refuses chat dictation while Quick notes is dictating and never pastes Quick notes results into chat', () => {
    const onPasteToTerminal = vi.fn()
    const start = vi.fn(async () => {})
    const cancel = vi.fn(async () => {})
    const refuse = vi.fn()
    const activeQuickNotes = control({
      state: 'recording',
      destination: { kind: 'quick-notes' },
      isRecording: true,
      isBusy: true,
      start,
      cancel,
      refuse,
    })
    const view = render(
      <PromptActions
        onSend={vi.fn()}
        chatId="chat-1"
        onPasteToTerminal={onPasteToTerminal}
        dictationControl={activeQuickNotes}
      />,
    )
    const button = screen.getByRole<HTMLButtonElement>('button', { name: 'Dictation' })
    expect(button.getAttribute('aria-disabled')).toBe('true')
    expect(button.title).toBe('Dictation is active in Quick notes. Finish it first.')
    fireEvent.click(button)
    expect(refuse).toHaveBeenCalledExactlyOnceWith(button.title)
    expect(start).not.toHaveBeenCalled()
    fireEvent.keyDown(button, { key: 'Escape' })
    expect(cancel).not.toHaveBeenCalled()

    view.rerender(
      <PromptActions
        onSend={vi.fn()}
        chatId="chat-1"
        onPasteToTerminal={onPasteToTerminal}
        dictationControl={control({
          result: {
            ...result,
            sessionId: 'qn-1',
            chatId: '',
            destination: { kind: 'quick-notes' },
            text: 'Quick note text',
          },
          error: 'Quick notes error',
        })}
      />,
    )
    expect(onPasteToTerminal).not.toHaveBeenCalled()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('shows the recovered transcript banner above the prompt bar and keeps it when actions are hidden (recovered-transcript.banner)', () => {
    const longText = 'Check responsive cards across the whole workspace. '.repeat(5).trim()
    const longResult = { ...result, text: longText }
    const props = {
      onSend: vi.fn(),
      onPasteToTerminal: vi.fn(),
      dictationControl: control({ orphanedTranscripts: [longResult] }),
      chatLabel: () => 'First chat in Demo',
    }
    const view = render(<PromptActions {...props} visible={true} />)
    const banner = screen.getByTestId('orphaned-transcript-banner')
    const sendButton = screen.getByTestId(TEST_ID.terminalPromptSend)
    expect(banner.textContent).toContain('Recovered transcript for First chat in Demo')
    expect(banner.compareDocumentPosition(sendButton) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(
      0,
    )
    const quote = screen.getByTitle(longText)
    expect(quote.className).toContain('truncate')

    view.rerender(<PromptActions {...props} visible={false} />)
    expect(screen.getByTestId('orphaned-transcript-banner').textContent).toContain(
      'Recovered transcript for First chat in Demo',
    )
    expect(screen.queryByTestId(TEST_ID.terminalPromptSend)).toBeNull()
    expect(screen.queryByTestId(TEST_ID.terminalPromptDictation)).toBeNull()
  })

  it('dismisses the recovered transcript banner without pasting or sending (recovered-transcript.dismiss)', () => {
    const dismissOrphaned = vi.fn()
    const onPasteToTerminal = vi.fn()
    const onSend = vi.fn()
    render(
      <PromptActions
        onSend={onSend}
        onPasteToTerminal={onPasteToTerminal}
        dictationControl={control({ orphanedTranscripts: [result], dismissOrphaned })}
        chatLabel={() => 'First chat in Demo'}
      />,
    )
    fireEvent.click(screen.getByTestId('dismiss-orphaned-banner'))
    expect(dismissOrphaned).toHaveBeenCalledExactlyOnceWith(result.sessionId)
    expect(onPasteToTerminal).not.toHaveBeenCalled()
    expect(onSend).not.toHaveBeenCalled()
  })

  it('keeps the banner and notifies when inserting into a locked session (recovered-transcript.locked)', () => {
    const dismissOrphaned = vi.fn()
    const onPasteToTerminal = vi.fn()
    const onLockedOrphanedInsert = vi.fn()
    render(
      <PromptActions
        onSend={vi.fn()}
        onPasteToTerminal={onPasteToTerminal}
        orphanedInsertLocked={true}
        onLockedOrphanedInsert={onLockedOrphanedInsert}
        dictationControl={control({ orphanedTranscripts: [result], dismissOrphaned })}
        chatLabel={() => 'First chat in Demo'}
      />,
    )
    fireEvent.click(screen.getByTestId('insert-orphaned-transcript'))
    expect(onLockedOrphanedInsert).toHaveBeenCalledOnce()
    expect(onPasteToTerminal).not.toHaveBeenCalled()
    expect(dismissOrphaned).not.toHaveBeenCalled()
    expect(screen.getByTestId('orphaned-transcript-banner')).toBeTruthy()
  })

  it('hides the keyboard buttons panel by default and sends Left, Right, Up, Down, Backspace when enabled', () => {
    const onSend = vi.fn()
    const onSendKey = vi.fn()
    const view = render(<PromptActions onSend={onSend} onSendKey={onSendKey} />)
    expect(screen.queryByTestId(TEST_ID.terminalPromptKeypad)).toBeNull()

    view.rerender(<PromptActions onSend={onSend} onSendKey={onSendKey} keypadVisible />)
    const keypad = screen.getByTestId(TEST_ID.terminalPromptKeypad)
    const buttons = Array.from(keypad.querySelectorAll('button'))
    expect(buttons.map((button) => button.getAttribute('aria-label'))).toEqual([
      'Left',
      'Right',
      'Up',
      'Down',
      'Backspace',
    ])

    fireEvent.click(screen.getByTestId(TEST_ID.terminalPromptKeyLeft))
    fireEvent.click(screen.getByTestId(TEST_ID.terminalPromptKeyRight))
    fireEvent.click(screen.getByTestId(TEST_ID.terminalPromptKeyUp))
    fireEvent.click(screen.getByTestId(TEST_ID.terminalPromptKeyDown))
    fireEvent.click(screen.getByTestId(TEST_ID.terminalPromptKeyBackspace))
    expect(onSendKey.mock.calls.map(([key]) => key)).toEqual([
      'left',
      'right',
      'up',
      'down',
      'backspace',
    ])
    expect(onSend).not.toHaveBeenCalled()
  })

  it('keeps the keyboard buttons panel visible when Dictation and Send are hidden', () => {
    const onSendKey = vi.fn()
    render(<PromptActions onSend={vi.fn()} onSendKey={onSendKey} visible={false} keypadVisible />)
    expect(screen.queryByTestId(TEST_ID.terminalPromptDictation)).toBeNull()
    expect(screen.queryByTestId(TEST_ID.terminalPromptSend)).toBeNull()
    expect(screen.getByTestId(TEST_ID.terminalPromptKeypad)).toBeTruthy()
    fireEvent.click(screen.getByTestId(TEST_ID.terminalPromptKeyBackspace))
    expect(onSendKey).toHaveBeenCalledExactlyOnceWith('backspace')
  })
})
