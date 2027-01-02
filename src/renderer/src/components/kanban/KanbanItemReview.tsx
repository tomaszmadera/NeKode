import type {
  AppApi,
  KanbanComment,
  KanbanPriority,
  KanbanState,
  WorkItem,
} from '@shared/ipc-contract'
import { parseAppErrorPayload } from '@shared/ipc-error'
import type React from 'react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Icon } from '../../lib/icons'
import { clampMenuPosition } from '../../lib/menu-position'
import { TEST_ID, testIdFor } from '../../lib/test-ids'
import {
  COPY_FAILED,
  ItemLaunchButtons,
  KANBAN_FIELD_CLASS,
  MENU_ITEM_CLASS,
  navigatorClipboard,
  type OpenItemMenu,
  type OpenResumeMenu,
} from './KanbanItemActions'
import {
  childItems,
  dateTimeText,
  descriptionText,
  ENTER_TITLE_FIRST,
  extraStatusNames,
  itemLabel,
  PRIORITY_OPTIONS,
  parentOptions,
  priorityFromSelect,
  prioritySelectValue,
  type ReviewTextDraft,
  statesInAdapterOrder,
} from './kanban-board-logic'
import { TaskIcon } from './TaskIcon'

// Item review (spec kanban-adapter-interface Behaviour 14). Two columns: the
// left is three quarters of the width and holds the ref, full title,
// description, and comments, selectable. Edit (NEKODE-196 amendment) turns the
// title and description into a plain-text form; the board owns the draft and
// the write. The right is one quarter and holds Start/Resume, Status, and
// Priority; on a narrow board it stands under the title and description.
// Status lists the board
// states in adapter order; its label and value are the state name. Priority
// lists Urgent, High, Medium, Low, and None. The selects, Edit, and Save stay
// disabled while a review write is in flight. The review's own menu copies the
// text selection. For a source with subtasks (Subtasks amendment NEKODE-212,
// rules 12-13) the left column adds the parent line under the title and a
// `Subtasks` section with `New subtask`, and the right column a `Parent`
// select under Priority that shares the review write lock.

/** Shown under the description field: the tracker may hold rich text. */
export const PLAIN_TEXT_NOTE =
  'The description is saved as plain text. Formatting from the tracker, such as headings, lists, and links, is not kept.'

const PRIMARY_BUTTON_CLASS =
  'nk-task-button nk-task-button-primary h-control rounded-md bg-button px-4 text-ink hover:bg-button-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink disabled:opacity-50'
const SECONDARY_BUTTON_CLASS =
  'nk-task-button h-control rounded-md px-4 text-ink-secondary hover:bg-highlight hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink disabled:opacity-50'

/** Beside the label of a required title; screen readers get it from the field. */
export function RequiredMark(): React.JSX.Element {
  return (
    <span aria-hidden="true" className="nk-task-label-note text-ink-secondary">
      (required)
    </span>
  )
}

/** Ctrl+Enter alone: AltGr (Ctrl+Alt) and other chords never submit. */
export function isSubmitChord(event: React.KeyboardEvent): boolean {
  return (
    event.key === 'Enter' && event.ctrlKey && !event.altKey && !event.shiftKey && !event.metaKey
  )
}

/** Title and description form that replaces the read-only text during Edit. */
function ReviewTextForm({
  draft,
  busy,
  error,
  onChange,
  onSave,
  onKeep,
  onCancel,
}: {
  draft: ReviewTextDraft
  busy: boolean
  error: string | null
  onChange: (next: ReviewTextDraft) => void
  onSave: () => void
  /** Escape: closes the form and keeps the typed changes. */
  onKeep: () => void
  /** Cancel: closes the form and drops the typed changes. */
  onCancel: () => void
}): React.JSX.Element {
  const hasTitle = draft.title.trim() !== ''
  const canSave = hasTitle && !busy
  return (
    <form
      className="nk-task-edit mt-2 flex flex-col gap-3"
      aria-label="Edit task"
      data-testid={TEST_ID.kanbanReviewEditForm}
      onSubmit={(event) => {
        event.preventDefault()
        if (canSave) onSave()
      }}
      onKeyDown={(event) => {
        if (isSubmitChord(event)) {
          // The Description gets no newline; an inactive Save does nothing.
          event.preventDefault()
          if (canSave) onSave()
          return
        }
        if (event.key !== 'Escape' || event.nativeEvent.isComposing) return
        event.preventDefault()
        event.stopPropagation()
        if (!busy) onKeep()
      }}
    >
      <div className="flex flex-col gap-1">
        <div className="flex gap-1">
          <label
            className="nk-task-label text-ink-secondary"
            htmlFor={TEST_ID.kanbanReviewEditTitle}
          >
            Title
          </label>
          <RequiredMark />
        </div>
        <input
          id={TEST_ID.kanbanReviewEditTitle}
          type="text"
          aria-required="true"
          className={`h-control ${KANBAN_FIELD_CLASS}`}
          data-testid={TEST_ID.kanbanReviewEditTitle}
          value={draft.title}
          disabled={busy}
          onChange={(event) => {
            onChange({ ...draft, title: event.target.value })
          }}
        />
      </div>
      <div className="flex flex-col gap-1">
        <label
          className="nk-task-label text-ink-secondary"
          htmlFor={TEST_ID.kanbanReviewEditDescription}
        >
          Description
        </label>
        <textarea
          id={TEST_ID.kanbanReviewEditDescription}
          className={`min-h-40 py-2 ${KANBAN_FIELD_CLASS}`}
          data-testid={TEST_ID.kanbanReviewEditDescription}
          value={draft.description}
          disabled={busy}
          onChange={(event) => {
            onChange({ ...draft, description: event.target.value })
          }}
        />
        <p
          className="nk-task-quiet text-[12px] text-ink-secondary"
          data-testid={TEST_ID.kanbanReviewEditNote}
        >
          {PLAIN_TEXT_NOTE}
        </p>
      </div>
      {error !== null ? (
        <p
          role="alert"
          className="text-[12.6px] text-error"
          data-testid={TEST_ID.kanbanReviewEditError}
        >
          {error}
        </p>
      ) : null}
      <div className="flex gap-2">
        <button
          type="submit"
          className={PRIMARY_BUTTON_CLASS}
          data-testid={TEST_ID.kanbanReviewEditSave}
          disabled={!canSave}
          title={hasTitle ? undefined : ENTER_TITLE_FIRST}
        >
          Save
        </button>
        <button
          type="button"
          className={SECONDARY_BUTTON_CLASS}
          data-testid={TEST_ID.kanbanReviewEditCancel}
          disabled={busy}
          onClick={onCancel}
        >
          Cancel
        </button>
      </div>
    </form>
  )
}

/**
 * Review split. The fields take one quarter of the free width; on a board up to
 * 640 px wide they stand between the text and the subtasks, two in a row.
 */
const REVIEW_GRID_CLASS =
  'nk-task-view-grid grid grid-cols-[minmax(0,1fr)] items-start gap-x-6 gap-y-4 @min-[641px]:grid-cols-[minmax(0,3fr)_minmax(0,1fr)] @min-[641px]:grid-rows-[auto_1fr]'
const REVIEW_SIDE_CLASS =
  'nk-task-view-side grid min-w-0 grid-cols-2 content-start gap-3 @min-[641px]:col-start-2 @min-[641px]:row-span-2 @min-[641px]:row-start-1 @min-[641px]:grid-cols-1'

/** Right-click on the review copies the selection captured when the menu opened. */
export function ReviewTextMenu({
  text,
  x,
  y,
  onClose,
  onNotice,
}: {
  text: string
  x: number
  y: number
  onClose: () => void
  /** Confirms the copy. */
  onNotice: (text: string) => void
}): React.JSX.Element {
  const [copyError, setCopyError] = useState<string | null>(null)
  const alive = useRef(true)
  const menuRef = useRef<HTMLDivElement>(null)
  const copyDisabled = text.trim() === ''
  const position = clampMenuPosition(x, y, { menuWidth: 200, menuHeight: 72 })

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

  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [onClose])

  async function writeClipboard(): Promise<void> {
    if (copyDisabled) return
    const clipboard = navigatorClipboard()
    if (clipboard === null) {
      setCopyError(COPY_FAILED)
      return
    }
    try {
      await clipboard.writeText(text)
    } catch {
      if (alive.current) setCopyError(COPY_FAILED)
      return
    }
    if (!alive.current) return
    onClose()
    onNotice('Selection copied to the clipboard.')
  }

  return (
    <div
      role="menu"
      aria-label="Copy selection"
      className="fixed inset-0 z-40"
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
        className="nk-sidebar-context-menu absolute min-w-40 rounded-md border border-edge bg-panel py-1 shadow-lg"
        style={{ left: position.left, top: position.top }}
      >
        <button
          type="button"
          role="menuitem"
          className={MENU_ITEM_CLASS}
          disabled={copyDisabled}
          onClick={() => {
            void writeClipboard()
          }}
        >
          <TaskIcon icon={Icon.copy} size={14} className="nk-sidebar-menu-icon shrink-0" />
          Copy
        </button>
        {copyError !== null ? (
          <p role="alert" className="px-3 py-1.5 text-xs text-error">
            {copyError}
          </p>
        ) : null}
      </div>
    </div>
  )
}

/** Comments under the description: loading, typed error, empty, or the list. */
function ReviewComments({
  comments,
  loading,
  error,
}: {
  comments: readonly KanbanComment[] | null
  loading: boolean
  error: string | null
}): React.JSX.Element {
  if (loading) {
    return (
      <p className="nk-task-quiet mt-1 cursor-text text-[12.6px] text-ink-secondary">
        Loading comments...
      </p>
    )
  }
  if (error !== null) {
    return (
      <p
        role="alert"
        className="mt-1 text-[12.6px] text-error"
        data-testid={TEST_ID.kanbanReviewCommentsError}
      >
        {error}
      </p>
    )
  }
  if (comments === null || comments.length === 0) {
    return (
      <p
        className="nk-task-quiet mt-1 cursor-text text-ink-secondary"
        data-testid={TEST_ID.kanbanReviewCommentsEmpty}
      >
        No comments.
      </p>
    )
  }
  return (
    <div
      className="nk-task-comments mt-2 flex flex-col gap-2"
      data-testid={TEST_ID.kanbanReviewCommentsList}
    >
      {comments.map((comment) => (
        <div
          key={comment.id}
          className="nk-task-comment rounded-md border border-edge bg-app/50 p-2.5 text-[12.6px]"
          data-testid={testIdFor.kanbanReviewComment(comment.id)}
        >
          <div className="nk-task-comment-head flex items-center justify-between text-[11px] text-ink-secondary">
            <span className="nk-task-comment-author font-medium text-ink">
              {comment.author ?? 'Unknown'}
            </span>
            {comment.createdAt ? (
              <span title={comment.createdAt}>{dateTimeText(comment.createdAt)}</span>
            ) : null}
          </div>
          <p className="nk-task-text mt-1 whitespace-pre-wrap break-words text-ink select-text">
            {comment.text}
          </p>
        </div>
      ))}
    </div>
  )
}

/** Subtask parts of the review; the board passes them only for a source with subtasks. */
export interface ReviewSubtasks {
  /** The loaded board items, in board order. */
  items: readonly WorkItem[]
  /** Shown parent id: the pending choice, else the item's parent; null for None. */
  parentValue: string | null
  parentError: string | null
  onParentChange: (parentId: string | null) => void
  /** Opens the review of a parent or child by its ref. */
  onOpenItem: (ref: string) => void
  onNewSubtask: () => void
}

const LINK_BUTTON_CLASS =
  'nk-task-link min-w-0 truncate rounded-sm text-left text-accent hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink'

/** Rule 12: `Parent:` with the parent as a button, or `not on this board`. */
function ReviewParentLine({
  item,
  subtasks,
}: {
  item: WorkItem
  subtasks: ReviewSubtasks
}): React.JSX.Element | null {
  if (item.parentId === undefined) return null
  const parent = subtasks.items.find((entry) => entry.id === item.parentId)
  return (
    <p
      className="nk-task-view-parent mt-1 flex min-w-0 items-baseline gap-1.5 text-ink-secondary"
      data-testid={TEST_ID.kanbanReviewParentLine}
    >
      <span className="shrink-0">Parent:</span>
      {parent === undefined ? (
        <span>not on this board</span>
      ) : (
        <button
          type="button"
          className={LINK_BUTTON_CLASS}
          data-testid={TEST_ID.kanbanReviewParentOpen}
          data-open-item={parent.ref}
          onClick={() => {
            subtasks.onOpenItem(parent.ref)
          }}
        >
          {itemLabel(parent)}
        </button>
      )}
    </p>
  )
}

/** Rule 12: direct children by ref, title and status, then `New subtask`. */
function ReviewSubtaskList({
  item,
  subtasks,
}: {
  item: WorkItem
  subtasks: ReviewSubtasks
}): React.JSX.Element {
  const children = childItems(subtasks.items, item.id)
  return (
    <section aria-label="Subtasks" data-testid={TEST_ID.kanbanReviewSubtasks}>
      <h4 className="nk-task-heading mb-1 cursor-text font-semibold text-ink">Subtasks</h4>
      {children.length > 0 ? (
        <ul className="nk-task-subtasks mt-1 flex flex-col gap-1">
          {children.map((child) => (
            <li key={child.id} className="flex min-w-0 items-baseline gap-2">
              <button
                type="button"
                className={LINK_BUTTON_CLASS}
                data-testid={testIdFor.kanbanReviewSubtask(child.ref)}
                data-open-item={child.ref}
                onClick={() => {
                  subtasks.onOpenItem(child.ref)
                }}
              >
                {itemLabel(child)}
              </button>
              <span className="shrink-0 text-[12px] text-ink-secondary">{child.stateName}</span>
            </li>
          ))}
        </ul>
      ) : null}
      <button
        type="button"
        className={`nk-task-button-outline ${SECONDARY_BUTTON_CLASS} mt-2 border border-edge`}
        data-testid={TEST_ID.kanbanReviewNewSubtask}
        onClick={subtasks.onNewSubtask}
      >
        New subtask
      </button>
    </section>
  )
}

/** Rule 13: `Parent` select under Priority; `None` clears the parent. */
function ReviewParentSelect({
  item,
  subtasks,
  disabled,
}: {
  item: WorkItem
  subtasks: ReviewSubtasks
  disabled: boolean
}): React.JSX.Element {
  const options = parentOptions(subtasks.items, item)
  const value = subtasks.parentValue
  // A parent outside the options (not loaded, or excluded by inconsistent
  // data) stays shown as the current value instead of reading as None, as a
  // disabled option so it cannot be chosen again.
  const outside = value !== null && !options.some((entry) => entry.id === value)
  const outsideItem = outside ? subtasks.items.find((entry) => entry.id === value) : undefined
  return (
    <div className="nk-task-view-wide col-span-full flex min-w-0 flex-col gap-1">
      <label className="nk-task-label text-ink-secondary" htmlFor={TEST_ID.kanbanReviewParent}>
        Parent
      </label>
      <select
        id={TEST_ID.kanbanReviewParent}
        className={`h-control ${KANBAN_FIELD_CLASS} disabled:opacity-50`}
        data-testid={TEST_ID.kanbanReviewParent}
        value={value ?? ''}
        disabled={disabled}
        onChange={(event) => {
          subtasks.onParentChange(event.target.value === '' ? null : event.target.value)
        }}
      >
        <option value="">None</option>
        {options.map((entry) => (
          <option key={entry.id} value={entry.id}>
            {itemLabel(entry)}
          </option>
        ))}
        {outside ? (
          <option value={value ?? ''} disabled>
            {outsideItem === undefined ? 'Not on this board' : itemLabel(outsideItem)}
          </option>
        ) : null}
      </select>
      {subtasks.parentError !== null ? (
        <p
          role="alert"
          className="text-[12.6px] text-error"
          data-testid={TEST_ID.kanbanReviewParentError}
        >
          {subtasks.parentError}
        </p>
      ) : null}
    </div>
  )
}

export interface KanbanItemReviewProps {
  item: WorkItem
  states: readonly KanbanState[]
  /** Shown status name: the pending choice, else the item's state name. */
  statusValue: string
  statusError: string | null
  /** Shown priority: the pending choice, else the item's priority. */
  priorityValue: KanbanPriority | null
  priorityError: string | null
  /** True while a review write is in flight. */
  fieldsDisabled: boolean
  resumeEnabled: boolean
  comments: readonly KanbanComment[] | null
  commentsLoading: boolean
  commentsError: string | null
  onStart?: (item: WorkItem) => void
  onResume?: (item: WorkItem) => void
  onOpenStartMenu?: OpenItemMenu
  onOpenResumeMenu?: OpenResumeMenu
  resumeMenuOpen?: boolean
  onStatusChange: (stateName: string) => void
  onPriorityChange: (priority: KanbanPriority | null) => void
  /** Title and description being edited, or null when the text is read-only. */
  textDraft: ReviewTextDraft | null
  textError: string | null
  onEditText: () => void
  onTextDraftChange: (next: ReviewTextDraft) => void
  onSaveText: () => void
  /** Escape in the text form. */
  onKeepText: () => void
  onCancelText: () => void
  /** Context menu on review text: the current selection and the pointer position. */
  onCopyText: (text: string, x: number, y: number) => void
  /** Subtask parts; absent for a source without subtasks. */
  subtasks?: ReviewSubtasks
}

export function KanbanItemReview({
  item,
  states,
  statusValue,
  statusError,
  priorityValue,
  priorityError,
  fieldsDisabled,
  resumeEnabled,
  onStart,
  onResume,
  onOpenStartMenu,
  onOpenResumeMenu,
  resumeMenuOpen = false,
  onStatusChange,
  onPriorityChange,
  textDraft,
  textError,
  onEditText,
  onTextDraftChange,
  onSaveText,
  onKeepText,
  onCancelText,
  onCopyText,
  comments,
  commentsLoading,
  commentsError,
  subtasks,
}: KanbanItemReviewProps): React.JSX.Element {
  const ordered = statesInAdapterOrder(states)
  const extras = extraStatusNames(ordered, item.stateName, statusValue)
  const selectedState = ordered.find((s) => s.id === statusValue || s.name === statusValue)
  const resolvedStatusValue = selectedState ? selectedState.id : statusValue
  return (
    <article
      tabIndex={-1}
      aria-label={`Task ${item.ref}`}
      className="nk-task-view @container min-w-0 rounded-md select-text focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink"
      data-testid={TEST_ID.kanbanReview}
      data-task-details
      onContextMenu={(event) => {
        const target = event.target
        if (target instanceof Element && target.closest('button, select, input, textarea')) return
        event.preventDefault()
        onCopyText(window.getSelection()?.toString() ?? '', event.clientX, event.clientY)
      }}
    >
      <div className={REVIEW_GRID_CLASS}>
        <div className="min-w-0">
          <div className="nk-task-view-bar flex items-center justify-between gap-3">
            <p className="nk-task-view-ref cursor-text font-mono text-ink-secondary">{item.ref}</p>
            {textDraft === null ? (
              <button
                type="button"
                className={`nk-task-button-outline ${SECONDARY_BUTTON_CLASS} border border-edge`}
                data-testid={TEST_ID.kanbanReviewEdit}
                data-edit-task
                disabled={fieldsDisabled}
                onClick={onEditText}
              >
                Edit
              </button>
            ) : null}
          </div>
          {textDraft !== null ? (
            <ReviewTextForm
              draft={textDraft}
              busy={fieldsDisabled}
              error={textError}
              onChange={onTextDraftChange}
              onSave={onSaveText}
              onKeep={onKeepText}
              onCancel={onCancelText}
            />
          ) : (
            <>
              <h3
                className="nk-task-view-title mt-2 cursor-text whitespace-pre-wrap break-words text-[14.7px] font-semibold text-ink"
                data-testid={TEST_ID.kanbanReviewTitle}
              >
                {item.title}
              </h3>
              {subtasks !== undefined ? <ReviewParentLine item={item} subtasks={subtasks} /> : null}
              <h4 className="nk-task-heading mt-4 cursor-text font-semibold text-ink">
                Description
              </h4>
              <p
                className={`${item.description?.trim() ? 'nk-task-text' : 'nk-task-quiet'} mt-1 cursor-text whitespace-pre-wrap break-words text-ink-secondary`}
                data-testid={TEST_ID.kanbanReviewDescription}
              >
                {descriptionText(item.description)}
              </p>
            </>
          )}
        </div>
        <div className={REVIEW_SIDE_CLASS}>
          <div className="nk-task-view-wide nk-task-view-launch col-span-full">
            <ItemLaunchButtons
              item={item}
              resumeEnabled={resumeEnabled}
              onStart={onStart}
              onResume={onResume}
              onOpenStartMenu={onOpenStartMenu}
              onOpenResumeMenu={onOpenResumeMenu}
              resumeMenuOpen={resumeMenuOpen}
            />
          </div>
          <div className="flex flex-col gap-1">
            <label
              className="nk-task-label text-ink-secondary"
              htmlFor={TEST_ID.kanbanReviewStatus}
            >
              Status
            </label>
            <select
              id={TEST_ID.kanbanReviewStatus}
              className={`h-control ${KANBAN_FIELD_CLASS} disabled:opacity-50`}
              data-testid={TEST_ID.kanbanReviewStatus}
              value={resolvedStatusValue}
              disabled={fieldsDisabled}
              onChange={(event) => {
                onStatusChange(event.target.value)
              }}
            >
              {ordered.map((state) => (
                <option key={state.id} value={state.id}>
                  {state.name}
                </option>
              ))}
              {extras.map((name) => (
                <option key={`extra-state-name:${name}`} value={name}>
                  {name}
                </option>
              ))}
            </select>
            {statusError !== null ? (
              <p
                role="alert"
                className="text-[12.6px] text-error"
                data-testid={TEST_ID.kanbanReviewError}
              >
                {statusError}
              </p>
            ) : null}
          </div>
          <div className="flex flex-col gap-1">
            <label
              className="nk-task-label text-ink-secondary"
              htmlFor={TEST_ID.kanbanReviewPriority}
            >
              Priority
            </label>
            <select
              id={TEST_ID.kanbanReviewPriority}
              className={`h-control ${KANBAN_FIELD_CLASS} disabled:opacity-50`}
              data-testid={TEST_ID.kanbanReviewPriority}
              value={prioritySelectValue(priorityValue)}
              disabled={fieldsDisabled}
              onChange={(event) => {
                onPriorityChange(priorityFromSelect(event.target.value))
              }}
            >
              {PRIORITY_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
            {priorityError !== null ? (
              <p
                role="alert"
                className="text-[12.6px] text-error"
                data-testid={TEST_ID.kanbanReviewPriorityError}
              >
                {priorityError}
              </p>
            ) : null}
          </div>
          {subtasks !== undefined ? (
            <ReviewParentSelect item={item} subtasks={subtasks} disabled={fieldsDisabled} />
          ) : null}
        </div>
        <div className="nk-task-view-body flex min-w-0 flex-col gap-4 @min-[641px]:col-start-1">
          {subtasks !== undefined ? <ReviewSubtaskList item={item} subtasks={subtasks} /> : null}
          <section aria-label="Comments">
            <h4 className="nk-task-heading cursor-text font-semibold text-ink">Comments</h4>
            <ReviewComments comments={comments} loading={commentsLoading} error={commentsError} />
          </section>
        </div>
      </div>
    </article>
  )
}

/**
 * Comments of the reviewed item: one `kanban:getComments` call each time the
 * review opens on a ref (or the project changes). A closed review clears them;
 * a late response for a ref no longer shown is dropped.
 */
export function useReviewComments(
  app: AppApi,
  projectId: string,
  reviewRef: string | null,
): { comments: readonly KanbanComment[] | null; loading: boolean; error: string | null } {
  const [comments, setComments] = useState<readonly KanbanComment[] | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (reviewRef === null) {
      setComments(null)
      setLoading(false)
      setError(null)
      return
    }
    let cancelled = false
    setComments(null)
    setLoading(true)
    setError(null)
    app.kanban
      .getComments(projectId, reviewRef)
      .then((next) => {
        if (cancelled) return
        setComments(next)
        setLoading(false)
      })
      .catch((cause) => {
        if (cancelled) return
        setError(parseAppErrorPayload(cause)?.message ?? 'Failed to load comments.')
        setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [app, projectId, reviewRef])

  return { comments, loading, error }
}
