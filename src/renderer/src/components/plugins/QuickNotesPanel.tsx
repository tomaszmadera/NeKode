import type React from 'react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useDialogFocusTrap } from '../../hooks/useDialogFocusTrap'
import { useDictationHotkeySurface } from '../../hooks/useDictationHotkeySurface'
import { Icon } from '../../lib/icons'
import { clampMenuPosition } from '../../lib/menu-position'
import { TaskIcon } from '../kanban/TaskIcon'
import { PluginEditorField } from './PluginEditorField'
import type { useQuickNotes } from './useQuickNotes'

type Notes = ReturnType<typeof useQuickNotes>

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' })
const DELETE_PREVIEW_MAX = 60

type DeleteKind = 'saved' | 'saved-with-draft' | 'unsaved-draft'

function firstLine(text: string): string {
  return (
    text
      .split('\n')
      .find((line) => line.trim().length > 0)
      ?.trim() || 'Untitled note'
  )
}

function deleteQuestion(text: string, kind: DeleteKind): string {
  const line = firstLine(text)
  const name =
    line.length > DELETE_PREVIEW_MAX ? `${line.slice(0, DELETE_PREVIEW_MAX).trimEnd()}…` : line
  const what =
    kind === 'unsaved-draft'
      ? 'the draft '
      : kind === 'saved-with-draft'
        ? 'the note and its draft '
        : ''
  return `Delete ${what}"${name}"? This cannot be undone.`
}

interface NoteMenuState {
  id: string
  preview: string
  revision: number | null
  kind: DeleteKind
  x: number
  y: number
}

/**
 * What the running dictation does: the last line of the window, in the list and in a note.
 * The button already shows `Transcribing…`, so that state is only announced here.
 */
function DictationProgress({ dictation }: { dictation: Notes['dictation'] }) {
  return dictation.state !== 'idle' && dictation.status ? (
    <p
      className={dictation.state === 'transcribing' ? 'sr-only' : 'quick-notes-message'}
      role="status"
    >
      {dictation.status}
    </p>
  ) : null
}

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
  const cancelDelete = useRef<HTMLButtonElement>(null)
  const rowButtons = useRef(new Map<string, HTMLButtonElement>())
  const showingList = notes.selected === null
  const [menu, setMenu] = useState<NoteMenuState | null>(null)
  const [confirmDelete, setConfirmDelete] = useState<Omit<NoteMenuState, 'x' | 'y'> | null>(null)
  const [deleting, setDeleting] = useState(false)

  useEffect(() => {
    if (showingList && ready) newNote.current?.focus()
  }, [ready, showingList])

  useEffect(() => {
    if (confirmDelete) cancelDelete.current?.focus()
  }, [confirmDelete])

  useEffect(() => {
    if (showingList) return
    setMenu(null)
    setConfirmDelete(null)
    setDeleting(false)
  }, [showingList])

  async function confirmListDelete(): Promise<void> {
    if (!confirmDelete) return
    const { id } = confirmDelete
    setDeleting(true)
    const deleted = await notes.deleteFromList(id, confirmDelete.revision)
    setDeleting(false)
    setConfirmDelete(null)
    requestAnimationFrame(() => {
      const row = rowButtons.current.get(id)
      if (!deleted && row?.isConnected) row.focus()
      else newNote.current?.focus()
    })
  }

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
          <TaskIcon icon={Icon.plus} size={14} />
          New note
        </button>
        <div className="quick-notes-toolbar-group">
          {dictation.state === 'recording' ? (
            <button type="button" className="plugin-action" onClick={dictation.stop}>
              <TaskIcon icon={Icon.stop} size={14} />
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
              aria-disabled={dictation.busyReason !== null || undefined}
              title={dictation.unavailableReason ?? dictation.busyReason ?? 'Record a voice note'}
              onClick={dictation.start}
            >
              <TaskIcon icon={Icon.dictation} size={14} />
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
      ) : dictation.status && !dictationBusy ? (
        <p className="quick-notes-message" role="status">
          {dictation.status}
        </p>
      ) : null}
      {dictation.refusal !== null && (
        <p className="quick-notes-message quick-notes-error" role="alert">
          {dictation.refusal}
        </p>
      )}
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
      {notes.listNotice && (
        <p className="quick-notes-message" role="status">
          {notes.listNotice}
        </p>
      )}
      {notes.deleteError && (
        <p className="quick-notes-message quick-notes-error" role="alert">
          {notes.deleteError}
        </p>
      )}
      {confirmDelete && (
        <div className="quick-notes-confirm">
          <p>{deleteQuestion(confirmDelete.preview, confirmDelete.kind)}</p>
          <div className="plugin-editor-actions">
            <button
              ref={cancelDelete}
              type="button"
              className="plugin-action"
              disabled={deleting}
              onClick={() => {
                const { id } = confirmDelete
                setConfirmDelete(null)
                requestAnimationFrame(() => rowButtons.current.get(id)?.focus())
              }}
            >
              Cancel
            </button>
            <button
              type="button"
              className="plugin-action nk-note-delete"
              disabled={deleting}
              onClick={() => void confirmListDelete()}
            >
              {deleting ? 'Deleting…' : 'Delete note'}
            </button>
          </div>
        </div>
      )}
      {notes.notes.length > 0 && (
        <ul className="quick-notes-list" aria-label="Saved notes">
          {notes.notes.map(({ id, preview, revision, createdAt }) => {
            const date = new Date(createdAt)
            return (
              <li key={id}>
                <button
                  ref={(element) => {
                    if (element) rowButtons.current.set(id, element)
                    else rowButtons.current.delete(id)
                  }}
                  type="button"
                  className="quick-notes-row"
                  onClick={() => notes.select(id)}
                  onContextMenu={(event) => {
                    event.preventDefault()
                    event.stopPropagation()
                    setMenu({
                      id,
                      preview,
                      revision,
                      kind: notes.hasDraft(id) ? 'saved-with-draft' : 'saved',
                      x: event.clientX,
                      y: event.clientY,
                    })
                  }}
                  onMouseDown={(event) => {
                    if (event.button === 1) event.preventDefault()
                  }}
                  onAuxClick={(event) => {
                    if (event.button !== 1) return
                    event.preventDefault()
                    void notes.copyNote(id)
                  }}
                >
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
              <button
                ref={(element) => {
                  if (element) rowButtons.current.set(id, element)
                  else rowButtons.current.delete(id)
                }}
                type="button"
                className="quick-notes-row"
                onClick={() => notes.select(id)}
                onContextMenu={(event) => {
                  event.preventDefault()
                  event.stopPropagation()
                  setMenu({
                    id,
                    preview: draft.text,
                    revision: null,
                    kind: 'unsaved-draft',
                    x: event.clientX,
                    y: event.clientY,
                  })
                }}
                onMouseDown={(event) => {
                  if (event.button === 1) event.preventDefault()
                }}
                onAuxClick={(event) => {
                  if (event.button !== 1) return
                  event.preventDefault()
                  void notes.copyNote(id)
                }}
              >
                <span className="quick-notes-preview">{firstLine(draft.text)}</span>
                <span className="quick-notes-badge">Draft</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      <DictationProgress dictation={dictation} />
      {menu && (
        <NoteContextMenu
          x={menu.x}
          y={menu.y}
          canDelete={!notes.isBusy(menu.id)}
          onCopy={() => void notes.copyNote(menu.id)}
          onDelete={() =>
            setConfirmDelete({
              id: menu.id,
              preview: menu.preview,
              revision: menu.revision,
              kind: menu.kind,
            })
          }
          onClose={() => setMenu(null)}
        />
      )}
    </div>
  )
}

function NoteContextMenu({
  x,
  y,
  canDelete,
  onCopy,
  onDelete,
  onClose,
}: {
  x: number
  y: number
  canDelete: boolean
  onCopy: () => void
  onDelete: () => void
  onClose: () => void
}): React.JSX.Element {
  const menuRef = useRef<HTMLDivElement>(null)
  const position = clampMenuPosition(x, y, { menuWidth: 180, menuHeight: 84 })

  useDialogFocusTrap({ containerRef: menuRef, onEscape: onClose, autoFocus: true })

  // Escape closes the menu and keys typed outside it do not reach the popover.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        onClose()
        return
      }
      const isInsideMenu =
        event.target instanceof Node && (menuRef.current?.contains(event.target) ?? false)
      if (!isInsideMenu) {
        event.preventDefault()
        event.stopPropagation()
      }
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [onClose])

  useLayoutEffect(() => {
    const el = menuRef.current
    if (!el) return
    const rect = el.getBoundingClientRect()
    if (rect.width > 0 && rect.height > 0) {
      const refined = clampMenuPosition(x, y, { menuWidth: rect.width, menuHeight: rect.height })
      el.style.left = `${refined.left}px`
      el.style.top = `${refined.top}px`
    }
  }, [x, y])

  const itemClass =
    'block w-full px-3 py-1.5 text-left text-xs text-ink-secondary hover:bg-highlight hover:text-ink whitespace-nowrap disabled:cursor-not-allowed disabled:text-ink-disabled disabled:hover:bg-transparent'

  return createPortal(
    <div
      role="menu"
      aria-label="Note"
      className="no-drag fixed inset-0"
      style={{ zIndex: 100 }}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') onClose()
      }}
      onContextMenu={(event) => {
        event.preventDefault()
        onClose()
      }}
    >
      <div
        ref={menuRef}
        className="nk-sidebar-context-menu nk-note-menu absolute min-w-40 rounded-md border border-edge bg-panel py-1 shadow-lg"
        style={position}
      >
        <button
          type="button"
          role="menuitem"
          className={itemClass}
          onClick={() => {
            onClose()
            onCopy()
          }}
        >
          Copy content
        </button>
        <button
          type="button"
          role="menuitem"
          disabled={!canDelete}
          className={`nk-sidebar-menu-danger ${itemClass}`}
          onClick={() => {
            onClose()
            onDelete()
          }}
        >
          Delete
        </button>
      </div>
    </div>,
    document.body,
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
      {notes.dictation.refusal !== null && (
        <p className="quick-notes-message quick-notes-error" role="alert">
          {notes.dictation.refusal}
        </p>
      )}
      {notes.dictation.state !== 'idle' && (
        <div className="quick-notes-dictation-bar">
          <div className="quick-notes-toolbar-group">
            {notes.dictation.state === 'recording' && (
              <button type="button" className="plugin-action" onClick={notes.dictation.stop}>
                <TaskIcon icon={Icon.stop} size={14} />
                Stop dictation
              </button>
            )}
            {notes.dictation.state === 'transcribing' && (
              <button type="button" className="plugin-action" disabled>
                Transcribing…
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
      {notes.dictation.noteSaved && (
        <p className="quick-notes-message" role="status">
          {notes.dictation.status}
        </p>
      )}
      {confirmDelete && notes.deleteTarget ? (
        <div className="quick-notes-confirm">
          <p>{deleteQuestion(notes.deleteTarget.preview, notes.deleteTarget.kind)}</p>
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
              className="plugin-action nk-note-delete"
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
      <DictationProgress dictation={notes.dictation} />
    </>
  )
}
