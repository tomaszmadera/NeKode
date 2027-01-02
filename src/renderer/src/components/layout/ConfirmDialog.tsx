import type React from 'react'
import { useRef } from 'react'
import { useDialogFocusTrap } from '../../hooks/useDialogFocusTrap'
import { TEST_ID } from '../../lib/test-ids'

interface ConfirmDialogProps {
  title: string
  body: string
  confirmLabel: string
  /** Destructive confirmations render the confirm action in the error color. */
  destructive?: boolean
  /** Extra content under the body, such as a list or an inline error. */
  children?: React.ReactNode
  /**
   * Disables Confirm, for example while the confirmed action runs. It is
   * `aria-disabled` plus an ignored click, not the `disabled` attribute: a
   * disabled button loses focus, and Escape would then miss this dialog.
   */
  confirmDisabled?: boolean
  /** The confirmed action runs: the button keeps its color while it is disabled. */
  confirmBusy?: boolean
  /** Wider panel with its own scroll, for a preview such as file text. */
  wide?: boolean
  onConfirm: () => void
  onCancel: () => void
}

/**
 * Modal confirmation dialog (App Settings idiom): dimmed backdrop, centered
 * panel, Escape closes, focus starts on Cancel, so an accidental Enter changes
 * nothing, and returns to the opener on unmount. Confirm runs the destructive action; Cancel / backdrop / Escape
 * keep the app untouched. Text is English (design doc 11); confirmations are
 * one-off surfaces, so no shortcut or App-level chord targets this dialog.
 */
export function ConfirmDialog({
  title,
  body,
  confirmLabel,
  destructive = false,
  children,
  confirmDisabled = false,
  confirmBusy = false,
  wide = false,
  onConfirm,
  onCancel,
}: ConfirmDialogProps): React.JSX.Element {
  const dialogRef = useRef<HTMLElement>(null)
  const cancelRef = useRef<HTMLButtonElement>(null)

  const { onKeyDown } = useDialogFocusTrap({
    containerRef: dialogRef,
    initialFocusRef: cancelRef,
    onEscape: confirmDisabled ? undefined : onCancel,
  })

  return (
    <>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: the backdrop hosts
          the dismiss gesture (mouse down outside the dialog); the dialog's
          controls are real buttons and it closes on Escape. */}
      <div
        className="fixed inset-0 z-50 flex items-center justify-center bg-black/70"
        role="presentation"
        onMouseDown={(event) => {
          // Backdrop dismiss: only a pointer-down on the dimmed area itself
          // closes (mousedown survives a text-selection drag that releases
          // outside the dialog; the target check keeps pointer-downs inside
          // the dialog from closing it).
          if (event.target === event.currentTarget) {
            onCancel()
          }
        }}
      >
        <section
          ref={dialogRef}
          onKeyDown={onKeyDown}
          role="dialog"
          aria-modal="true"
          aria-labelledby="confirm-dialog-title"
          className={
            wide
              ? 'nk-dialog nk-dialog-wide max-h-[90vh] w-[min(48rem,92vw)] overflow-y-auto rounded-lg border border-edge bg-panel p-5 shadow-xl'
              : 'nk-dialog w-[min(24rem,90vw)] rounded-lg border border-edge bg-panel p-5 shadow-xl'
          }
          data-testid={TEST_ID.confirmDialog}
        >
          <h2
            id="confirm-dialog-title"
            className="nk-dialog-title text-base font-semibold text-ink"
          >
            {title}
          </h2>
          <p className="nk-dialog-body mt-2 text-sm leading-relaxed text-ink-secondary">{body}</p>
          {children}
          <div className="nk-dialog-actions mt-4 flex justify-end gap-2">
            <button
              ref={cancelRef}
              type="button"
              className="nk-task-button h-control rounded-md px-4 text-xs text-ink-secondary hover:bg-highlight hover:text-ink focus-visible:outline focus-visible:outline-info"
              data-testid={TEST_ID.confirmDialogCancel}
              onClick={onCancel}
            >
              Cancel
            </button>
            <button
              type="button"
              aria-disabled={confirmDisabled ? true : undefined}
              aria-busy={confirmBusy || undefined}
              className={
                destructive
                  ? 'nk-task-button nk-dialog-danger h-control rounded-md bg-error/20 px-4 text-xs text-error hover:bg-error/30 focus-visible:outline focus-visible:outline-info aria-disabled:opacity-50'
                  : 'nk-task-button nk-task-button-primary h-control rounded-md bg-button px-4 text-xs text-ink hover:bg-button-hover focus-visible:outline focus-visible:outline-info aria-disabled:opacity-50'
              }
              data-testid={TEST_ID.confirmDialogConfirm}
              onClick={() => {
                if (!confirmDisabled) onConfirm()
              }}
            >
              {confirmLabel}
            </button>
          </div>
        </section>
      </div>
    </>
  )
}
