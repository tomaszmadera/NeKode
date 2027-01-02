import { useEffect, useId, useRef } from 'react'
import type { usePluginEditor } from './usePluginEditor'

type EditorDraft = Omit<ReturnType<typeof usePluginEditor>, 'ready' | 'atRisk'>

export function PluginEditorField({
  label,
  draft,
  readOnly = false,
}: {
  label: string
  draft: EditorDraft
  readOnly?: boolean
}) {
  const field = useRef<HTMLTextAreaElement>(null)
  const id = useId()
  const messageId = `${id}-feedback`

  useEffect(() => {
    field.current?.focus()
  }, [])

  const feedback = draft.overLimit
    ? 'The note must fit in 16 KiB of UTF-8 text.'
    : draft.request === 'save'
      ? 'Saving…'
      : draft.request === 'read'
        ? 'Checking the saved note…'
        : draft.conflict
          ? 'The saved note changed. Choose which text to keep.'
          : (draft.feedback ?? (draft.saved ? 'Saved' : ''))

  return (
    <div className="plugin-editor">
      <label htmlFor={id}>{label}</label>
      <textarea
        id={id}
        ref={field}
        value={draft.text}
        rows={7}
        readOnly={readOnly || draft.request === 'save'}
        aria-invalid={draft.overLimit || undefined}
        aria-describedby={messageId}
        onChange={(event) => draft.change(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (
            event.key === 'Enter' &&
            event.ctrlKey &&
            !event.nativeEvent.isComposing &&
            event.keyCode !== 229
          ) {
            event.preventDefault()
            draft.save()
          }
        }}
      />
      <div id={messageId} role="status" className="plugin-editor-feedback">
        {feedback}
      </div>
      <div className="plugin-editor-actions">
        {draft.needsRead ? (
          <button
            type="button"
            className="plugin-action"
            disabled={draft.request !== null}
            onClick={draft.read}
          >
            Check saved note
          </button>
        ) : draft.conflict ? (
          <>
            <button
              type="button"
              className="plugin-action"
              disabled={draft.request !== null}
              onClick={draft.useSaved}
            >
              Use saved text
            </button>
            <button
              type="button"
              className="plugin-action nk-editor-save"
              disabled={!draft.canSave}
              onClick={() => draft.save(true)}
            >
              Save draft
            </button>
          </>
        ) : (
          <button
            type="button"
            className="plugin-action nk-editor-save"
            disabled={!draft.canSave}
            onClick={() => draft.save()}
          >
            Save
          </button>
        )}
      </div>
    </div>
  )
}
