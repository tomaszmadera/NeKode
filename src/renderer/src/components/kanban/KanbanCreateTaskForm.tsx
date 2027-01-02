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
import { isSubmitChord, RequiredMark } from './KanbanItemReview'
import {
  ENTER_TITLE_FIRST,
  itemLabel,
  type NewTaskDraft,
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
// this form edits the draft and submits it (also on Ctrl+Enter). Escape closes
// it and keeps the draft, Cancel drops the draft; neither works while busy.
// Dictation and the F8 shortcut follow spec
// dictation-hotkey Behaviour 5-9; AI Dictation follows spec
// kanban-ai-dictation. For a source with subtasks a `Parent`
// select (default `None`) sets the new item's parent (NEKODE-212 rule 14).

const QUIET_BUTTON_CLASS =
  'nk-task-button h-control rounded-md px-4 text-ink-secondary hover:bg-highlight hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink disabled:opacity-50 aria-disabled:cursor-not-allowed aria-disabled:opacity-50'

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
  /** Escape: closes the form and keeps the typed changes. */
  onKeep: () => void
  /** Cancel: closes the form and drops the draft. */
  onCancel: () => void
  /** Shows a short message on the board. */
  onNotice: (text: string) => void
  /** Shared dictation controller (local method). */
  dictation?: UseDictationReturn
  /** OpenWhispr desktop shortcut control (desktop method). */
  desktopDictation?: DesktopDictationControl
  /** `Parent` options in board order; absent for a source without subtasks. */
  parentOptions?: readonly WorkItem[]
}

/** Why Create, `Undo` and `Insert transcript` are inactive during a take or an AI run. */
const FINISH_DICTATION_FIRST = 'Finish the dictation first.'

export function KanbanCreateTaskForm({
  app,
  projectId,
  states,
  draft,
  busy,
  error,
  onChange,
  onSubmit,
  onKeep,
  onCancel,
  onNotice,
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
  /** Changes the latest draft, also twice before the next render. */
  const update = (change: Partial<NewTaskDraft>): void => {
    draftRef.current = { ...draftRef.current, ...change }
    onChangeRef.current(draftRef.current)
  }
  /** Dictated text also goes to the texts of `Undo`, so `Undo` never removes it. */
  const append = (
    field: KanbanDictationField,
    text: string,
    change: Partial<NewTaskDraft> = {},
  ): void => {
    const { [field]: current, undo } = draftRef.current
    update({
      ...change,
      [field]: appendTranscript(current, text),
      undo: undo?.map((entry) => ({ ...entry, [field]: appendTranscript(entry[field], text) })),
    })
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
    replace(text, before) {
      update({ ...text, undo: [...(draftRef.current.undo ?? []), before] })
    },
    readTranscript: () => draftRef.current.transcript,
    keepTranscript(transcript) {
      update({ transcript })
    },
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
  function dictate(): void {
    if (speech.refusal !== null) {
      onNotice(speech.refusal)
      return
    }
    if (!speech.disabled && !speech.ownBusy) ai.clearError()
    speech.activate()
  }
  useDictationHotkeySurface(true, () => formRef.current, dictate)
  const ordered = statesInAdapterOrder(states)
  const hasTitle = draft.title.trim() !== ''
  const dictating = speech.ownBusy || aiBusy
  const canCreate = hasTitle && draft.stateRef.trim() !== '' && !busy && !dictating
  const undoTexts = draft.undo ?? []
  function undoAi(): void {
    if (dictating) {
      onNotice(FINISH_DICTATION_FIRST)
      return
    }
    const previous = undoTexts.at(-1)
    if (previous === undefined) return
    const rest = undoTexts.slice(0, -1)
    update({ ...previous, undo: rest.length > 0 ? rest : undefined })
    // The last step removes the button that has the focus.
    if (rest.length === 0) (ai.disabled ? titleRef : aiButtonRef).current?.focus()
  }
  function insertTranscript(): void {
    if (dictating) {
      onNotice(FINISH_DICTATION_FIRST)
      return
    }
    const { transcript } = draft
    if (transcript === undefined) return
    append(transcript.field, transcript.text, { transcript: undefined })
    ai.clearError()
    ;(transcript.field === 'title' ? titleRef : descriptionRef).current?.focus()
  }
  const selectedState = ordered.find(
    (state) => state.id === draft.stateRef || state.name === draft.stateRef,
  )
  const resolvedStateRef = selectedState ? selectedState.id : draft.stateRef
  return (
    <form
      ref={formRef}
      tabIndex={-1}
      className="nk-task-form @container mb-3 flex max-w-[56rem] shrink-0 flex-col gap-3 rounded-[10px] border border-edge bg-ink/[0.02] p-4 outline-none"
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
        if (event.key !== 'Escape' || event.nativeEvent.isComposing) return
        event.preventDefault()
        event.stopPropagation()
        // Esc first cancels this form's busy take and keeps the form open.
        if (busy || speech.cancelOwn() || ai.cancelOwn()) return
        onKeep()
      }}
    >
      <h3 className="nk-task-form-title text-[14.7px] font-semibold text-ink">New task</h3>
      <div className="nk-task-form-row grid grid-cols-2 gap-3 @min-[641px]:grid-cols-[1fr_1fr_2fr]">
        <div className="flex flex-col gap-1">
          <label className="nk-task-label text-ink-secondary" htmlFor={TEST_ID.kanbanNewTaskStatus}>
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
          <label
            className="nk-task-label text-ink-secondary"
            htmlFor={TEST_ID.kanbanNewTaskPriority}
          >
            Priority
          </label>
          <select
            id={TEST_ID.kanbanNewTaskPriority}
            className={`h-control ${KANBAN_FIELD_CLASS}`}
            data-testid={TEST_ID.kanbanNewTaskPriority}
            value={prioritySelectValue(draft.priority)}
            onChange={(event) => {
              onChange({ ...draft, priority: priorityFromSelect(event.target.value) })
            }}
          >
            {PRIORITY_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </div>
        {parentOptions !== undefined ? (
          <div className="nk-task-form-wide flex min-w-0 flex-col gap-1 @max-[640px]:col-span-2">
            <label
              className="nk-task-label text-ink-secondary"
              htmlFor={TEST_ID.kanbanNewTaskParent}
            >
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
      </div>
      <div className="flex flex-col gap-1">
        <div className="flex gap-1">
          <label className="nk-task-label text-ink-secondary" htmlFor={TEST_ID.kanbanNewTaskTitle}>
            Title
          </label>
          <RequiredMark />
        </div>
        <input
          id={TEST_ID.kanbanNewTaskTitle}
          ref={titleRef}
          type="text"
          aria-required="true"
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
        <div className="flex gap-1 text-ink-secondary">
          <label className="nk-task-label" htmlFor={TEST_ID.kanbanNewTaskDescription}>
            Description
          </label>
          <span className="nk-task-label-note">(optional)</span>
        </div>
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
          className="nk-task-button nk-task-button-primary h-control rounded-md bg-button px-4 text-ink hover:bg-button-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink disabled:opacity-50"
          data-testid={TEST_ID.kanbanNewTaskCreate}
          disabled={!canCreate}
          title={!hasTitle ? ENTER_TITLE_FIRST : dictating ? FINISH_DICTATION_FIRST : undefined}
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
          refused={speech.refusal !== null}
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
          refused={ai.refusal !== null}
          busy={aiBusy}
          recording={ai.recording}
          subscribeLevel={dictation?.subscribeLevel}
          testId={TEST_ID.kanbanNewTaskAiDictation}
          onClick={() => (ai.refusal === null ? ai.activate() : onNotice(ai.refusal))}
          ref={aiButtonRef}
        />
        {undoTexts.length > 0 ? (
          <button
            type="button"
            className={QUIET_BUTTON_CLASS}
            data-testid={TEST_ID.kanbanNewTaskAiUndo}
            title={
              dictating
                ? FINISH_DICTATION_FIRST
                : 'Restore the title and description from before AI Dictation.'
            }
            disabled={busy}
            aria-disabled={dictating}
            onClick={undoAi}
          >
            Undo
          </button>
        ) : null}
        {draft.transcript !== undefined ? (
          <button
            type="button"
            className={QUIET_BUTTON_CLASS}
            data-testid={TEST_ID.kanbanNewTaskAiInsert}
            title={dictating ? FINISH_DICTATION_FIRST : 'Add the transcript without AI changes.'}
            disabled={busy}
            aria-disabled={dictating}
            onClick={insertTranscript}
          >
            Insert transcript
          </button>
        ) : null}
      </div>
    </form>
  )
}
