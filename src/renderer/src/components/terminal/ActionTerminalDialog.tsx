import type { ModalTerminalSession } from '@shared/contracts/actions-contract'
import type { AppApi } from '@shared/ipc-contract'
import { parseAppErrorPayload } from '@shared/ipc-error'
import type React from 'react'
import { useId, useLayoutEffect, useRef, useState } from 'react'
import { Icon } from '../../lib/icons'
import { writeSubmitLine } from '../../lib/pty-submit'
import type { TerminalFontFamilies } from '../../lib/terminal-font'
import { ChatTerminal } from './ChatTerminal'

interface ActionTerminalDialogProps {
  projectId: string | null
  app: AppApi
  session: ModalTerminalSession
  terminalFontSize: number
  terminalFontFamilies: TerminalFontFamilies
  terminalCtrlVPaste: boolean
  terminalCopyAllNormalBuffer: boolean
  onClose: () => void
}

export function ActionTerminalDialog({
  projectId,
  app,
  session,
  terminalFontSize,
  terminalFontFamilies,
  terminalCtrlVPaste,
  terminalCopyAllNormalBuffer,
  onClose,
}: ActionTerminalDialogProps): React.JSX.Element {
  const titleId = useId()
  const dialogRef = useRef<HTMLDialogElement>(null)
  const closeRef = useRef<HTMLButtonElement>(null)
  const terminalHostRef = useRef<HTMLDivElement>(null)
  const cancelSubmitRef = useRef<(() => void) | undefined>(undefined)
  const deliveryRef = useRef<'pending' | 'submitted' | 'ended'>('pending')
  const closingRef = useRef(false)
  const [closing, setClosing] = useState(false)
  const [exitCode, setExitCode] = useState<number | null>(null)
  const [error, setError] = useState<string | null>(null)

  useLayoutEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    closingRef.current = false
    const opener = document.activeElement
    if (!dialog.open) dialog.showModal()
    return () => {
      closingRef.current = true
      cancelSubmitRef.current?.()
      if (dialog.open) dialog.close()
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus()
    }
  }, [])

  function submitCommand(): void {
    if (closingRef.current || deliveryRef.current !== 'pending') return
    deliveryRef.current = 'submitted'
    cancelSubmitRef.current = writeSubmitLine((data) => {
      if (closingRef.current || deliveryRef.current !== 'submitted') return
      void app.terminals.write(session.id, data).catch((failure: unknown) => {
        if (closingRef.current || deliveryRef.current !== 'submitted') return
        cancelSubmitRef.current?.()
        setError(parseAppErrorPayload(failure)?.message ?? 'Could not send the action command.')
      })
    }, session.command)
  }

  async function closeTerminal(): Promise<void> {
    if (closingRef.current) return
    closingRef.current = true
    setClosing(true)
    cancelSubmitRef.current?.()
    try {
      await app.terminals.terminate(session.id)
    } catch (failure) {
      closingRef.current = false
      setClosing(false)
      setError(parseAppErrorPayload(failure)?.message ?? 'Could not close the terminal.')
      if (dialogRef.current && !dialogRef.current.open && dialogRef.current.isConnected) {
        dialogRef.current.showModal()
      }
      return
    }
    onClose()
  }

  return (
    <dialog
      ref={dialogRef}
      closedby="none"
      aria-modal="true"
      aria-labelledby={titleId}
      className="nk-action-terminal-dialog m-auto h-[min(20rem,85vh)] w-[min(48rem,94vw)] overflow-visible rounded-lg border border-edge bg-panel p-0 text-ink shadow-xl backdrop:bg-black/70"
      onCancel={(event) => event.preventDefault()}
      onClose={(event) => {
        if (!closingRef.current && !event.currentTarget.open) void closeTerminal()
      }}
      onKeyDown={(event) => {
        if (
          event.key === 'Escape' &&
          !(event.target instanceof Node && terminalHostRef.current?.contains(event.target))
        ) {
          event.preventDefault()
        }
      }}
      onKeyDownCapture={(event) => {
        // Keep Tab available to the shell for completion. Shift+Tab moves
        // from the terminal surface to the dialog's close button.
        if (
          event.key === 'Tab' &&
          event.shiftKey &&
          event.target instanceof Node &&
          terminalHostRef.current?.contains(event.target)
        ) {
          event.preventDefault()
          event.stopPropagation()
          closeRef.current?.focus()
        }
      }}
    >
      <div className="flex h-full flex-col overflow-hidden rounded-[inherit]">
        <header className="flex h-10 shrink-0 items-center justify-between gap-3 border-b border-edge px-3">
          <h2 id={titleId} className="truncate text-sm font-medium">
            {session.title}
          </h2>
          <button
            ref={closeRef}
            type="button"
            className="flex size-7 shrink-0 items-center justify-center rounded text-ink-secondary hover:bg-highlight hover:text-ink focus-visible:outline focus-visible:outline-info"
            aria-label="Close terminal"
            aria-disabled={closing || undefined}
            onClick={() => void closeTerminal()}
          >
            <Icon.close size={16} aria-hidden />
          </button>
        </header>
        <div ref={terminalHostRef} className="relative min-h-0 flex-1 bg-terminal">
          <ChatTerminal
            app={app}
            chatId={session.id}
            projectId={projectId}
            onFileLinkError={setError}
            cwd={session.cwd}
            visible
            focused
            showPrompt={false}
            terminalFontSize={terminalFontSize}
            terminalFontFamilies={terminalFontFamilies}
            terminalCtrlVPaste={terminalCtrlVPaste}
            terminalCopyAllNormalBuffer={terminalCopyAllNormalBuffer}
            onShellReady={submitCommand}
            onSpawnError={setError}
            onExit={(code) => {
              deliveryRef.current = 'ended'
              cancelSubmitRef.current?.()
              setExitCode(code)
            }}
          />
        </div>
        {error !== null ? (
          <p role="alert" className="shrink-0 border-t border-edge px-3 py-2 text-xs text-error">
            {error}
          </p>
        ) : exitCode !== null ? (
          <p
            role="status"
            className="shrink-0 border-t border-edge px-3 py-2 text-xs text-ink-secondary"
          >
            Terminal exited ({exitCode}).
          </p>
        ) : null}
      </div>
    </dialog>
  )
}
