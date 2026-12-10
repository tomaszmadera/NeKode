import { useEffect, useRef, useState } from 'react'
import { useDictationHotkeySurface } from '../../hooks/useDictationHotkeySurface'
import { Icon } from '../../lib/icons'
import { PluginEditorField } from './PluginEditorField'
import type { useQuickNotes } from './useQuickNotes'

type Notes = ReturnType<typeof useQuickNotes>

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' })

export function QuickNotesPanel({
  notes,
  ready,
  error,
}: {
  notes: Notes
  ready: boolean
  error: string | null
}) {
  const newNote = useRef<HTMLButtonElement>(null)
  const showingList = notes.selected === null

  useEffect(() => {
    if (showingList && ready) newNote.current?.focus()
  }, [ready, showingList])

  // F8 does what the visible dictation control does (spec dictation-hotkey
  // Behaviour 10): Dictate note in the list, Stop dictation while recording.
  const surfaceRef = useRef<HTMLDivElement>(null)
  useDictationHotkeySurface(
    ready,
    // The surface is the whole popover dialog, header and close button included.
    () => surfaceRef.current?.closest<HTMLElement>('[role="dialog"]') ?? surfaceRef.current,
    () => {
      const { dictation } = notes
      if (dictation.state === 'recording') dictation.stop()
      else if (showingList && dictation.state === 'idle' && !dictation.unavailableReason)
        dictation.start()
    },
  )

  if (!ready) {
    return error ? (
      <p className="plugin-error" role="alert">
        {error}
      </p>
    ) : (
      <p className="plugin-placeholder" role="status">
        Quick notes is unavailable.
      </p>
    )
  }

  if (!showingList)
    return (
      <div ref={surfaceRef} style={{ display: 'contents' }}>
        <NoteEditor key={notes.selected} notes={notes} />
      </div>
    )

  const { dictation } = notes
  const dictationBusy = dictation.state !== 'idle'

  return (
    <div ref={surfaceRef} className="quick-notes">
      <div className="quick-notes-toolbar">
        <button
          ref={newNote}
          type="button"
          className="plugin-action plugin-action-primary"
          onClick={notes.newNote}
        >
          <Icon.plus size={14} aria-hidden />
          New note
        </button>
        <div className="quick-notes-toolbar-group">
          {dictation.state === 'recording' ? (
            <button type="button" className="plugin-action" onClick={dictation.stop}>
              <Icon.stop size={14} aria-hidden />
              Stop dictation
            </button>
          ) : dictation.state === 'preparing' ? (
            <button type="button" className="plugin-action" disabled>
              Starting…
            </button>
          ) : dictation.state === 'transcribing' ? (
            <button type="button" className="plugin-action" disabled>
              Transcribing…
            </button>
          ) : dictation.state === 'saving' ? (
            <button type="button" className="plugin-action" disabled>
              Saving…
            </button>
          ) : (
            <button
              type="button"
              className="plugin-action"
              disabled={Boolean(dictation.unavailableReason)}
              title={dictation.unavailableReason ?? 'Record a voice note'}
              onClick={dictation.start}
            >
              <Icon.dictation size={14} aria-hidden />
              Dictate note
            </button>
          )}
          {dictationBusy && dictation.state !== 'saving' && (
            <button type="button" className="plugin-action" onClick={dictation.cancel}>
              Cancel
            </button>
          )}
        </div>
      </div>
      {dictation.unavailableReason && !dictationBusy ? (
        <p className="quick-notes-message" role="status">
          {dictation.unavailableReason}
        </p>
      ) : dictation.status ? (
        <p className="quick-notes-message" role="status">
          {dictation.status}
        </p>
      ) : null}
      {dictation.error && (
        <p className="quick-notes-message quick-notes-error" role="alert">
          {dictation.error}
        </p>
      )}
      {notes.listError ? (
        <div className="quick-notes-message">
          <p role="alert">{notes.listError}</p>
          <button type="button" className="plugin-action" onClick={notes.refresh}>
            Retry
          </button>
        </div>
      ) : notes.loading && notes.notes.length === 0 ? (
        <p className="quick-notes-message" role="status">
          Loading notes…
        </p>
      ) : notes.notes.length === 0 && notes.otherDrafts.length === 0 ? (
        <p className="quick-notes-message">No notes yet.</p>
      ) : null}
      {notes.notes.length > 0 && (
        <ul className="quick-notes-list" aria-label="Saved notes">
          {notes.notes.map(({ id, preview, createdAt }) => {
            const date = new Date(createdAt)
            return (
              <li key={id}>
                <button type="button" className="quick-notes-row" onClick={() => notes.select(id)}>
                  <span className="quick-notes-preview">{preview || 'Untitled note'}</span>
                  {notes.hasDraft(id) && <span className="quick-notes-badge">Draft</span>}
                  <time className="quick-notes-date" dateTime={date.toISOString()}>
                    {dateFormat.format(date)}
                  </time>
                </button>
              </li>
            )
          })}
        </ul>
      )}
      {notes.hasMore && (
        <button
          type="button"
          className="plugin-action"
          disabled={notes.loading}
          onClick={notes.loadMore}
        >
          Load more
        </button>
      )}
      {notes.otherDrafts.length > 0 && (
        <ul className="quick-notes-list" aria-label="Unsaved drafts">
          {notes.otherDrafts.map(([id, draft]) => (
            <li key={id}>
              <button type="button" className="quick-notes-row" onClick={() => notes.select(id)}>
                <span className="quick-notes-preview">{draft.text.trim() || 'Untitled note'}</span>
                <span className="quick-notes-badge">Draft</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

function NoteEditor({ notes }: { notes: Notes }) {
  const [confirmDelete, setConfirmDelete] = useState(false)
  const cancel = useRef<HTMLButtonElement>(null)
  const deleteButton = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (confirmDelete) cancel.current?.focus()
  }, [confirmDelete])

  return (
    <>
      <div className="quick-notes-toolbar">
        <button type="button" className="plugin-action" onClick={notes.back}>
          <Icon.back size={14} aria-hidden />
          Back to notes
        </button>
        {notes.canDelete && !confirmDelete && (
          <button
            ref={deleteButton}
            type="button"
            className="plugin-action"
            onClick={() => setConfirmDelete(true)}
          >
            Delete
          </button>
        )}
      </div>
      {notes.dictation.state !== 'idle' && (
        <div className="quick-notes-dictation-bar">
          {notes.dictation.status && <span role="status">{notes.dictation.status}</span>}
          <div className="quick-notes-toolbar-group">
            {notes.dictation.state === 'recording' && (
              <button type="button" className="plugin-action" onClick={notes.dictation.stop}>
                <Icon.stop size={14} aria-hidden />
                Stop dictation
              </button>
            )}
            {notes.dictation.state !== 'saving' && (
              <button type="button" className="plugin-action" onClick={notes.dictation.cancel}>
                Cancel
              </button>
            )}
          </div>
        </div>
      )}
      {confirmDelete ? (
        <div className="quick-notes-confirm">
          <p>Delete this note and its draft?</p>
          <div className="plugin-editor-actions">
            <button
              ref={cancel}
              type="button"
              className="plugin-action"
              onClick={() => {
                setConfirmDelete(false)
                requestAnimationFrame(() => deleteButton.current?.focus())
              }}
            >
              Cancel
            </button>
            <button
              type="button"
              className="plugin-action"
              disabled={!notes.canDelete}
              onClick={() => {
                setConfirmDelete(false)
                notes.deleteNote()
              }}
            >
              Delete note
            </button>
          </div>
        </div>
      ) : notes.editorReady ? (
        <PluginEditorField label="Note" draft={notes.editor} readOnly={notes.waitingForDelete} />
      ) : (
        <div className="quick-notes-message">
          {notes.changing ? (
            <p role="status">Loading note…</p>
          ) : notes.missing ? (
            <p role="status">This note was deleted.</p>
          ) : (
            <>
              {notes.readError && <p role="alert">{notes.readError}</p>}
              <button type="button" className="plugin-action" onClick={notes.editor.read}>
                Retry
              </button>
            </>
          )}
          {notes.canCopy && (
            <button type="button" className="plugin-action" onClick={notes.copyToDraft}>
              Copy to new draft
            </button>
          )}
        </div>
      )}
    </>
  )
}
