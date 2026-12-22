import type { AppApi, KanbanState, WorkItem } from '@shared/ipc-contract'
import type React from 'react'
import { useEffect, useRef, useState } from 'react'
import type { DesktopDictationControl } from '../../hooks/useDesktopDictation'
import type { UseDictationReturn } from '../../hooks/useDictation'
import { useDictationHotkeySurface } from '../../hooks/useDictationHotkeySurface'
import { Icon } from '../../lib/icons'
import { TEST_ID } from '../../lib/test-ids'
import { DictationButton } from './DictationButton'
import { KANBAN_FIELD_CLASS } from './KanbanItemActions'
import {
  itemLabel,
  type NewTaskDraft,
  PRIORITY_COLOR,
  PRIORITY_OPTIONS,
  priorityFromSelect,
  prioritySelectValue,
  statesInAdapterOrder,
} from './kanban-board-logic'
import { useKanbanAiDictation } from './useKanbanAiDictation'
import { appendTranscript, useKanbanTaskDictation } from './useKanbanTaskDictation'
import { type KanbanDictationField, TASK_CREATING_REASON } from './useOwnDictationTake'

// New task form under the board header (spec kanban-adapter-interface
// Behaviour 14). The board owns the draft and the `kanban:createItem` call;
// this form edits the draft, submits it (also on Ctrl+Enter), and cancels on
// Escape unless busy. Dictation and the F8 shortcut follow spec
// dictation-hotkey Behaviour 5-9; AI Dictation follows spec
// kanban-ai-dictation. For a source with subtasks a `Parent`
// select (default `None`) sets the new item's parent (NEKODE-212 rule 14).

const QUIET_BUTTON_CLASS =
  'h-control rounded-md px-4 text-ink-secondary hover:bg-highlight hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink disabled:opacity-50'

export interface KanbanCreateTaskFormProps {
  app: Pick<AppApi, 'ai' | 'state'>
  /** The board's project: the environment and the overrides of AI Dictation. */
  projectId: string
  states: readonly KanbanState[]
  draft: NewTaskDraft
  /** True while the create request is in flight. */
  busy: boolean
  error: string | null
  onChange: (next: NewTaskDraft) => void
  onSubmit: () => void
  onCancel: () => void
  /** Shared dictation controller (local method). */
  dictation?: UseDictationReturn
  /** OpenWhispr desktop shortcut control (desktop method). */
  desktopDictation?: DesktopDictationControl
  /** `Parent` options in board order; absent for a source without subtasks. */
  parentOptions?: readonly WorkItem[]
}

/** Ctrl+Enter alone: AltGr (Ctrl+Alt) and other chords never submit. */
function isSubmitChord(event: React.KeyboardEvent): boolean {
  return (
    event.key === 'Enter' && event.ctrlKey && !event.altKey && !event.shiftKey && !event.metaKey
  )
}

export function KanbanCreateTaskForm({
  app,
  projectId,
  states,
  draft,
  busy,
  error,
  onChange,
  onSubmit,
  onCancel,
  dictation,
  desktopDictation,
  parentOptions,
}: KanbanCreateTaskFormProps): React.JSX.Element {
  const formRef = useRef<HTMLFormElement | null>(null)
  const titleRef = useRef<HTMLInputElement | null>(null)
  const descriptionRef = useRef<HTMLTextAreaElement | null>(null)
  const aiButtonRef = useRef<HTMLButtonElement | null>(null)
  // Transcripts arrive after renders: append to the latest draft.
  const draftRef = useRef(draft)
  draftRef.current = draft
  const onChangeRef = useRef(onChange)
  onChangeRef.current = onChange
  const append = (field: KanbanDictationField, text: string): void => {
    const current = draftRef.current
    onChangeRef.current({ ...current, [field]: appendTranscript(current[field], text) })
  }
  const [lastField, setLastField] = useState<KanbanDictationField>('title')
  const ai = useKanbanAiDictation({
    app,
    projectId,
    dictation,
    desktopDictation,
    creating: busy,
    lastField,
    read: () => ({ title: draftRef.current.title, description: draftRef.current.description }),
    replace(text) {
      onChangeRef.current({ ...draftRef.current, ...text })
    },
    append,
  })
  const speech = useKanbanTaskDictation({
    dictation,
    desktopDictation,
    lockedReason: busy
      ? TASK_CREATING_REASON
      : ai.running
        ? 'AI is filling in the title and description.'
        : null,
    lastField,
    focusField(field) {
      const element = field === 'title' ? titleRef.current : descriptionRef.current
      if (element === null) return false
      element.focus()
      if (document.activeElement !== element) return false
      const end = element.value.length
      element.setSelectionRange(end, end)
      return true
    },
    append,
  })
  // Locking a control the user was on drops the keyboard focus, and Esc would
  // no longer reach the form.
  const aiBusy = ai.takeBusy || ai.running
  const aiLocked = aiBusy && ai.disabled
  useEffect(() => {
    const form = formRef.current
    if (!aiLocked || form === null) return
    const focused = document.activeElement
    if (
      focused === null ||
      focused === document.body ||
      (form.contains(focused) && focused.matches(':disabled'))
    )
      form.focus()
  }, [aiLocked])
  // The button is enabled again while recording: take back the focus that the
  // lock moved to the form, so Space or Enter stops the recording.
  useEffect(() => {
    if (ai.recording && document.activeElement === formRef.current) aiButtonRef.current?.focus()
  }, [ai.recording])
  /** Plain Dictation; a new take withdraws the offers of the last AI take. */
  function dictate(): void {
    if (!speech.disabled && !speech.ownBusy) ai.clear()
    speech.activate()
  }
  useDictationHotkeySurface(true, () => formRef.current, dictate)
  const ordered = statesInAdapterOrder(states)
  const canCreate =
    draft.title.trim() !== '' && draft.stateRef.trim() !== '' && !busy && !speech.ownBusy && !aiBusy
  const selectedState = ordered.find(
    (state) => state.id === draft.stateRef || state.name === draft.stateRef,
  )
  const resolvedStateRef = selectedState ? selectedState.id : draft.stateRef
  return (
    <form
      ref={formRef}
      tabIndex={-1}
      className="mb-3 flex flex-col gap-3 rounded-md border border-edge p-3 outline-none"
      aria-label="New task"
      data-testid={TEST_ID.kanbanNewTaskForm}
      // Settings open over the mounted form: coming back reads the profile again.
      onPointerEnter={ai.refreshProfile}
      onFocus={ai.refreshProfile}
      onSubmit={(event) => {
        event.preventDefault()
        onSubmit()
      }}
      onKeyDown={(event) => {
        if (isSubmitChord(event)) {
          // The Description gets no newline; a disabled Create does nothing.
          event.preventDefault()
          if (canCreate) formRef.current?.requestSubmit()
          return
        }
        if (busy || event.key !== 'Escape') return
        event.preventDefault()
        event.stopPropagation()
        // Esc first cancels this form's busy take and keeps the form open.
        if (speech.cancelOwn() || ai.cancelOwn()) return
        onCancel()
      }}
    >
      <div className="flex flex-col gap-1">
        <label className="text-ink-secondary" htmlFor={TEST_ID.kanbanNewTaskStatus}>
          Status
        </label>
        <select
          id={TEST_ID.kanbanNewTaskStatus}
          className={`h-control ${KANBAN_FIELD_CLASS}`}
          data-testid={TEST_ID.kanbanNewTaskStatus}
          value={resolvedStateRef}
          onChange={(event) => {
            onChange({ ...draft, stateRef: event.target.value })
          }}
        >
          {draft.stateRef === '' ? <option value=""> </option> : null}
          {ordered.map((state) => (
            <option key={state.id} value={state.id}>
              {state.name}
            </option>
          ))}
        </select>
      </div>
      <div className="flex flex-col gap-1">
        <label className="text-ink-secondary" htmlFor={TEST_ID.kanbanNewTaskPriority}>
          Priority
        </label>
        <select
          id={TEST_ID.kanbanNewTaskPriority}
          className={`h-control ${KANBAN_FIELD_CLASS}`}
          data-testid={TEST_ID.kanbanNewTaskPriority}
          value={prioritySelectValue(draft.priority)}
          style={draft.priority ? { color: PRIORITY_COLOR[draft.priority] } : undefined}
          onChange={(event) => {
            onChange({ ...draft, priority: priorityFromSelect(event.target.value) })
          }}
        >
          {PRIORITY_OPTIONS.map((option) => (
            <option
              key={option.value}
              value={option.value}
              style={option.value !== 'none' ? { color: PRIORITY_COLOR[option.value] } : undefined}
            >
              {option.label}
            </option>
          ))}
        </select>
      </div>
      {parentOptions !== undefined ? (
        <div className="flex flex-col gap-1">
          <label className="text-ink-secondary" htmlFor={TEST_ID.kanbanNewTaskParent}>
            Parent
          </label>
          <select
            id={TEST_ID.kanbanNewTaskParent}
            className={`h-control ${KANBAN_FIELD_CLASS}`}
            data-testid={TEST_ID.kanbanNewTaskParent}
            value={draft.parentId ?? ''}
            onChange={(event) => {
              const parentId = event.target.value
              onChange({ ...draft, parentId: parentId === '' ? undefined : parentId })
            }}
          >
            <option value="">None</option>
            {parentOptions.map((entry) => (
              <option key={entry.id} value={entry.id}>
                {itemLabel(entry)}
              </option>
            ))}
          </select>
        </div>
      ) : null}
      <div className="flex flex-col gap-1">
        <label className="text-ink-secondary" htmlFor={TEST_ID.kanbanNewTaskTitle}>
          Title
        </label>
        <input
          id={TEST_ID.kanbanNewTaskTitle}
          ref={titleRef}
          type="text"
          className={`h-control read-only:opacity-50 ${KANBAN_FIELD_CLASS}`}
          data-testid={TEST_ID.kanbanNewTaskTitle}
          value={draft.title}
          readOnly={ai.running}
          onFocus={() => setLastField('title')}
          onChange={(event) => {
            onChange({ ...draft, title: event.target.value })
          }}
        />
      </div>
      <div className="flex flex-col gap-1">
        <label className="text-ink-secondary" htmlFor={TEST_ID.kanbanNewTaskDescription}>
          Description
        </label>
        <textarea
          id={TEST_ID.kanbanNewTaskDescription}
          ref={descriptionRef}
          className={`min-h-16 py-2 read-only:opacity-50 ${KANBAN_FIELD_CLASS}`}
          data-testid={TEST_ID.kanbanNewTaskDescription}
          value={draft.description}
          readOnly={ai.running}
          onFocus={() => setLastField('description')}
          onChange={(event) => {
            onChange({ ...draft, description: event.target.value })
          }}
        />
      </div>
      {error !== null ? (
        <p
          role="alert"
          className="text-[12.6px] text-error"
          data-testid={TEST_ID.kanbanNewTaskError}
        >
          {error}
        </p>
      ) : null}
      {speech.error !== null ? (
        <p
          role="alert"
          className="text-[12.6px] text-error"
          data-testid={TEST_ID.kanbanNewTaskDictationError}
        >
          {speech.error}
        </p>
      ) : null}
      {ai.error !== null ? (
        <p
          role="alert"
          className="text-[12.6px] text-error"
          data-testid={TEST_ID.kanbanNewTaskAiDictationError}
        >
          {ai.error}
        </p>
      ) : null}
      {ai.warning !== null ? (
        <p role="status" className="text-[12.6px] text-warning">
          {ai.warning}
        </p>
      ) : null}
      {speech.warning !== null ? (
        <p role="status" className="text-[12.6px] text-warning">
          {speech.warning}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <button
          type="submit"
          className="h-control rounded-md bg-button px-4 text-ink hover:bg-button-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink disabled:opacity-50"
          data-testid={TEST_ID.kanbanNewTaskCreate}
          disabled={!canCreate}
        >
          Create
        </button>
        <button
          type="button"
          className={QUIET_BUTTON_CLASS}
          data-testid={TEST_ID.kanbanNewTaskCancel}
          disabled={busy}
          onClick={onCancel}
        >
          Cancel
        </button>
        <DictationButton
          icon={Icon.dictation}
          label={speech.label}
          title={speech.title}
          disabled={speech.disabled}
          busy={speech.ownBusy}
          recording={speech.recording}
          subscribeLevel={dictation?.subscribeLevel}
          testId={TEST_ID.kanbanNewTaskDictation}
          onClick={dictate}
        />
        <DictationButton
          icon={Icon.sparkles}
          label={ai.label}
          title={ai.title}
          disabled={ai.disabled}
          busy={aiBusy}
          recording={ai.recording}
          subscribeLevel={dictation?.subscribeLevel}
          testId={TEST_ID.kanbanNewTaskAiDictation}
          onClick={ai.activate}
          ref={aiButtonRef}
        />
        {ai.undo !== null ? (
          <button
            type="button"
            className={QUIET_BUTTON_CLASS}
            data-testid={TEST_ID.kanbanNewTaskAiUndo}
            title="Restore the title and description from before AI Dictation."
            disabled={busy}
            onClick={ai.undo}
          >
            Undo
          </button>
        ) : null}
        {ai.insertTranscript !== null ? (
          <button
            type="button"
            className={QUIET_BUTTON_CLASS}
            data-testid={TEST_ID.kanbanNewTaskAiInsert}
            title="Add the transcript without AI changes."
            disabled={busy}
            onClick={ai.insertTranscript}
          >
            Insert transcript
          </button>
        ) : null}
      </div>
    </form>
  )
}
