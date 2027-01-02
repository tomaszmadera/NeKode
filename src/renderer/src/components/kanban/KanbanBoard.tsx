import type {
  AppApi,
  KanbanBoard as KanbanBoardData,
  KanbanCreateInput,
  KanbanPriority,
  KanbanUpdatePatch,
  WorkItem,
} from '@shared/ipc-contract'
import { LOCAL_TASK_FILE_MISSING } from '@shared/ipc-contract'
import { parseAppErrorPayload } from '@shared/ipc-error'
import type React from 'react'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { DesktopDictationControl } from '../../hooks/useDesktopDictation'
import type { UseDictationReturn } from '../../hooks/useDictation'
import { TEST_ID } from '../../lib/test-ids'
import { escapeHasOwner } from '../task-progress/useTaskProgressPanel'
import { KanbanBoardStatus } from './KanbanBoardStatus'
import { KanbanCreateTaskForm } from './KanbanCreateTaskForm'
import { HandoffNotices, useHandoffAvailability } from './KanbanHandoffNotices'
import { KanbanHeader, useKanbanToolbarBridge } from './KanbanHeader'
import { type OpenCopyMenu, ResumeMenu, StartMenu } from './KanbanItemActions'
import { KanbanItemReview, ReviewTextMenu, useReviewComments } from './KanbanItemReview'
import { ItemCopyMenu, KanbanListView, useKanbanListPrefs } from './KanbanListView'
import { KanbanNotice, useKanbanNotice } from './KanbanNotice'
import {
  ancestorIds,
  BOARD_TOOLBAR,
  defaultNewTaskStateRef,
  hasTypedText,
  isBoardEscape,
  isEditChanged,
  isNewTaskChanged,
  isNotConfigured,
  isPluginUnavailable,
  itemStatusValue,
  type KanbanBoardPhase,
  type KanbanToolbarControls,
  keptEditText,
  type NewTaskDraft,
  newTaskDraft,
  openedEdit,
  parentOptions,
  priorityLabel,
  type ReviewEdit,
  reconcileBoardResponse,
  reviewTextPatch,
  todoState,
  upsertWorkItem,
  visibleBoardColumns,
  withSpokenText,
  writeFailureMessage,
} from './kanban-board-logic'
import { TASK_CREATING_REASON } from './useOwnDictationTake'

// Kanban surface (spec kanban-adapter-interface Behaviour 14, AC14). This
// component owns data loading, selection, and the state the parts share; it
// composes KanbanHeader, KanbanCreateTaskForm, HandoffNotices,
// KanbanBoardStatus, KanbanListView, and KanbanItemReview. Pure helpers live in kanban-board-logic.ts.
// The only arrangement is a list grouped under the state names, in adapter
// `order`. Opening a row replaces the list with a review; Back and Escape return
// to the task it was opened from, else to the list.
// Status and Priority save from the review only: a change calls the existing
// `kanban:updateItem` with only that field. One review write at a time: both
// selects stay disabled until it settles, so the first success is not
// dropped. Success replaces that item by ref and leaves the review open on
// the returned item. Failure restores the confirmed value and shows the error
// on the review. A `listBoard` already in flight keeps that updated item as
// the one copy, including when its snapshot still has the old item. A later
// refresh still drops an absent ref. Edit (NEKODE-196) saves the title and
// description through the same lock with only the changed fields; success
// closes the form and failure keeps the draft with the error. Typed text of New
// task, of New subtask of each task and of Edit of each task is kept in memory
// as a draft when the form is left (NEKODE-277 rules 6-8). A new task source is
// a new board instance (KanbanSessions), so the drafts end with the old one.
// New task calls `kanban:createItem` with title, stateRef, and optional
// description and priority, then upserts the returned item by ref.
// A `listBoard` already in flight keeps that ref when its snapshot
// omits it. A later refresh still drops an absent ref. The surface loads
// lazily: exactly one `kanban:listBoard` call on first activation. The host
// retains each visited project session while hidden; activation and Refresh
// share a background load. Inline states are in KanbanBoardStatus. No
// drag-and-drop. Start and Resume (KanbanItemActions) only ask the host.
// For a source with subtasks (Subtasks amendment NEKODE-212) the rows stand in
// a tree (NEKODE-325), the review shows the parent and children, the review `Parent`
// select writes `parentId` through the same review lock, and `New subtask`
// closes the review and opens New task with that item as parent.

interface KanbanBoardProps {
  app: AppApi
  /** Active project; the board never renders without one. */
  projectId: string
  /** Opens Project Settings on the Tasks section (the not-configured state). */
  onConfigure: () => void
  /**
   * Supplied for a `local-file` binding only: a missing task file offers
   * `Use a local task list`, which creates it (project-home spec Edge cases).
   */
  onUseLocalTaskList?: () => Promise<void>
  /** Opens Project Settings on the tab that owns the handoff directory. */
  onConfigureHandoffs?: () => void
  /**
   * Opens the Start confirmation in the app shell. Start is always shown, for
   * every item, and disabled when Resume is shown.
   */
  onStart?: (item: WorkItem) => void
  /**
   * Start without sending (NEKODE-99): the Start button's context menu offers
   * it. Without this callback the Start button has no menu.
   */
  onStartDraft?: (item: WorkItem) => void
  /**
   * Opens the Resume and handoff confirmation in the app shell. Resume is a
   * row control shown only for an item the batch handoff check proved
   * available.
   */
  onResume?: (item: WorkItem) => void
  /**
   * Resume without sending (user decision 2026-11-12): the Resume split
   * control's menu offers it. Without this callback Resume has no menu trigger.
   */
  onResumeDraft?: (item: WorkItem) => void
  /** Hidden retained sessions never initiate requests. */
  active?: boolean
  /** A new number loads the board again: the settings of the same source were saved. */
  reloadToken?: number
  /** A new number closes the task details: the project was opened by its name. */
  listToken?: number
  /**
   * External toolbar control bridge (e.g. ActionBar host). When supplied,
   * KanbanBoard omits its internal header.
   */
  onToolbarControls?: (controls: KanbanToolbarControls | null) => void
  /** Shared dictation controller for the New task form (spec dictation-hotkey). */
  dictation?: UseDictationReturn
  /** OpenWhispr desktop shortcut control for the New task form. */
  desktopDictation?: DesktopDictationControl
  /** The bound source declares `subtasks` (NEKODE-212); without it no subtask UI shows. */
  subtasks?: boolean
  /** Opens New task with this text as soon as the board is loaded. */
  spoken?: SpokenTranscript | null
}

/** Transcript of a toolbar dictation that goes to New task (spec kanban-ai-dictation). */
export interface SpokenTranscript {
  text: string
  /** Reports the end: why the form did not take the text, or null. */
  settle: (refusal: string | null) => void
}

/** A New task draft that waits for its form, with the error of its last Create. */
interface KeptNewTask {
  draft: NewTaskDraft
  error: string | null
}

type ReviewField = 'status' | 'priority' | 'parent' | 'text'

/** The control that gets the focus back after the lock of its write took it. */
const WRITE_CONTROL: Record<ReviewField, string> = {
  status: `#${TEST_ID.kanbanReviewStatus}`,
  priority: `#${TEST_ID.kanbanReviewPriority}`,
  parent: `#${TEST_ID.kanbanReviewParent}`,
  text: '[data-edit-task]',
}

const EMPTY_EDITS: ReadonlyMap<string, ReviewEdit> = new Map()
const NONE_FOLDED: ReadonlySet<string> = new Set()

export function KanbanBoard({
  app,
  projectId,
  onConfigure,
  onUseLocalTaskList,
  onConfigureHandoffs,
  onStart,
  onStartDraft,
  onResume,
  onResumeDraft,
  active = true,
  reloadToken = 0,
  listToken = 0,
  onToolbarControls,
  dictation,
  desktopDictation,
  subtasks = false,
  spoken = null,
}: KanbanBoardProps): React.JSX.Element {
  const [phase, setPhase] = useState<KanbanBoardPhase>('loading')
  const [board, setBoard] = useState<KanbanBoardData>({ states: [], items: [] })
  const [error, setError] = useState<string | null>(null)
  // The last load failed because the local task file is missing (`not_found`
  // with the missing-file detail). An unknown project or a missing project
  // folder is also `not_found`, but creating the file cannot fix it.
  const [sourceMissing, setSourceMissing] = useState(false)
  const [pluginUnavailable, setPluginUnavailable] = useState(false)
  const [reviewRef, setReviewRef] = useState<string | null>(null)
  /** Refs of the tasks the shown one was opened from, for Back. */
  const [trail, setTrail] = useState<readonly string[]>([])
  const [copyMenu, setCopyMenu] = useState<{
    item: WorkItem
    x: number
    y: number
    anchor: HTMLElement
    byMenuKey: boolean
  } | null>(null)
  const [startMenu, setStartMenu] = useState<{ item: WorkItem; x: number; y: number } | null>(null)
  const [resumeMenu, setResumeMenu] = useState<{
    item: WorkItem
    x: number
    y: number
    anchor: HTMLElement
  } | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const prefs = useKanbanListPrefs(projectId, board)
  const { sortState, reload: reloadPrefs } = prefs
  const [searchQuery, setSearchQuery] = useState('')
  const { columns, isFiltering } = visibleBoardColumns(board, searchQuery)
  const handoff = useHandoffAvailability(app, projectId)
  const { load: loadHandoff, reset: resetHandoff } = handoff
  const [draft, setDraft] = useState<NewTaskDraft | null>(null)
  const [createError, setCreateError] = useState<string | null>(null)
  const [creatingBusy, setCreatingBusy] = useState(false)
  const [statusChoice, setStatusChoice] = useState<string | null>(null)
  const [statusError, setStatusError] = useState<string | null>(null)
  const [priorityChoice, setPriorityChoice] = useState<KanbanPriority | null | undefined>(undefined)
  const [priorityError, setPriorityError] = useState<string | null>(null)
  const [parentChoice, setParentChoice] = useState<string | null | undefined>(undefined)
  const [parentError, setParentError] = useState<string | null>(null)
  /** Unsaved title and description by task ref. */
  const [edits, setEdits] = useState(EMPTY_EDITS)
  /** Ids of the parents whose subtasks the user folded (NEKODE-325 rule 3). */
  const [foldedIds, setFoldedIds] = useState(NONE_FOLDED)
  /** Closed New task drafts by the id of the parent, '' for New task itself. */
  const keptNewTasks = useRef(new Map<string, KeptNewTask>())
  const { notice, notify, clear: clearNotice } = useKanbanNotice()
  const closeNotice = useCallback(() => clearNotice(), [clearNotice])
  const [reviewCopy, setReviewCopy] = useState<{ text: string; x: number; y: number } | null>(null)
  const [updatingReview, setUpdatingReview] = useState(false)
  const pending = useRef(false)
  const generation = useRef(0)
  const hasSnapshot = useRef(false)
  const createGeneration = useRef(0)
  const createBusy = useRef(false)
  const loadRequest = useRef(0)
  // Writes that succeeded while this listBoard request was already pending.
  // Creates fill omitted refs. Status updates replace that ref. A refresh that
  // starts afterwards keeps the normal remove-absent rule.
  const retainedCreates = useRef(new Map<number, WorkItem[]>())
  const retainedUpdates = useRef(new Map<number, WorkItem[]>())
  const reviewGeneration = useRef(0)
  const reviewBusy = useRef(false)
  /** Ref of the task whose text is being saved. */
  const savingEdit = useRef<string | null>(null)
  // `local-file` document revision from the latest board or write (project-home
  // spec Data / API). Process adapters never report one, so it stays undefined
  // and their writes carry no revision.
  const revisionRef = useRef<number | undefined>(undefined)
  const boardRef = useRef(board)
  const projectRef = useRef(projectId)
  const shownReviewRef = useRef<string | null>(null)
  const draftRef = useRef(draft)
  draftRef.current = draft
  boardRef.current = board
  projectRef.current = projectId
  shownReviewRef.current = reviewRef

  const closeNewTask = useCallback(() => {
    setDraft(null)
    setCreateError(null)
  }, [])

  const scrollerRef = useRef<HTMLDivElement | null>(null)
  // A change of view removes the control that had the focus. The next commit
  // focuses the first element of the list that exists, else the board.
  const focusTargets = useRef<readonly string[]>([])
  const [focusRequest, setFocusRequest] = useState(0)
  const focusNext = useCallback((...selectors: string[]): void => {
    focusTargets.current = selectors
    setFocusRequest((previous) => previous + 1)
  }, [])
  useLayoutEffect(() => {
    const surface = scrollerRef.current
    if (focusRequest === 0 || surface === null) return
    const focused = document.activeElement
    // A late result of a write never takes the focus from another surface.
    if (
      focused !== null &&
      focused !== document.body &&
      !surface.contains(focused) &&
      focused.closest(BOARD_TOOLBAR) === null
    )
      return
    for (const selector of focusTargets.current) {
      const target =
        surface.querySelector<HTMLElement>(selector) ??
        document.querySelector<HTMLElement>(`${BOARD_TOOLBAR} ${selector}`)
      if (target !== null) {
        target.focus()
        return
      }
    }
    surface.focus()
  }, [focusRequest])

  useEffect(() => {
    generation.current += 1
    pending.current = false
    hasSnapshot.current = false
    loadRequest.current += 1
    retainedCreates.current.clear()
    retainedUpdates.current.clear()
    revisionRef.current = undefined
    setSourceMissing(false)
    setPluginUnavailable(false)
    setBoard({ states: [], items: [] })
    setPhase('loading')
    setReviewRef(null)
    setTrail([])
    setEdits(EMPTY_EDITS)
    setFoldedIds(NONE_FOLDED)
    keptNewTasks.current.clear()
    clearNotice()
    setCopyMenu(null)
    setStartMenu(null)
    setResumeMenu(null)
    setError(null)
    setRefreshing(false)
    createGeneration.current += 1
    createBusy.current = false
    setCreatingBusy(false)
    reloadPrefs(projectId)
    setSearchQuery('')
    closeNewTask()
    setStatusChoice(null)
    setStatusError(null)
    setPriorityChoice(undefined)
    setPriorityError(null)
    setParentChoice(undefined)
    setParentError(null)
    setReviewCopy(null)
    // The previous project's review write must not keep these selects locked.
    reviewBusy.current = false
    setUpdatingReview(false)
    resetHandoff()
  }, [projectId, clearNotice, closeNewTask, reloadPrefs, resetHandoff])

  // A menu belongs to an item that is still resumable; an inventory change
  // closes it with the Resume control.
  useEffect(() => {
    if (resumeMenu !== null && !handoff.itemResumable(resumeMenu.item)) {
      setResumeMenu(null)
    }
  }, [handoff, resumeMenu])

  // Clears or loads the review comments; on a project change it runs after the
  // reset above, so it alone decides the comment state.
  const reviewComments = useReviewComments(app, projectId, reviewRef)

  // A changed binding is a new keyed component in the host. Cleanup excludes
  // late responses from that disposed session (including StrictMode replay).
  useEffect(() => {
    return () => {
      generation.current += 1
      pending.current = false
      createGeneration.current += 1
      createBusy.current = false
      reviewGeneration.current += 1
      reviewBusy.current = false
    }
  }, [])

  const recheckHandoff = useCallback((): void => {
    void loadHandoff(boardRef.current.items.map((entry) => ({ itemId: entry.id, ref: entry.ref })))
  }, [loadHandoff])

  // One load: the mount effect and the refresh control share it. An
  // unconfigured project rejects with the typed validation error naming the
  // project (spec Behaviour 9), which is the not-configured state; every other
  // rejection is surfaced as its typed message inline, never a silent drop.
  const load = useCallback(async (): Promise<void> => {
    if (pending.current) return
    pending.current = true
    const requestGeneration = generation.current
    const requestId = ++loadRequest.current
    if (!hasSnapshot.current) setPhase('loading')
    setRefreshing(true)
    setError(null)
    try {
      const next = await app.kanban.listBoard(projectId)
      if (requestGeneration !== generation.current) {
        retainedCreates.current.delete(requestId)
        retainedUpdates.current.delete(requestId)
        return
      }
      hasSnapshot.current = true
      revisionRef.current = next.revision
      setSourceMissing(false)
      setPluginUnavailable(false)
      const retained = retainedCreates.current.get(requestId) ?? []
      retainedCreates.current.delete(requestId)
      const keptUpdates = retainedUpdates.current.get(requestId) ?? []
      retainedUpdates.current.delete(requestId)
      const reviewed = shownReviewRef.current
      const result = reconcileBoardResponse({
        previousBoard: boardRef.current,
        incomingBoard: next,
        retainedCreates: retained,
        retainedUpdates: keptUpdates,
        currentReviewRef: reviewed,
      })
      setBoard(result.board)
      setReviewRef(result.reviewRef)
      if (result.reviewRef === null) {
        setTrail([])
        if (reviewed !== null) latest.current.sayEditKept(reviewed, result.board.items)
      }
      setPhase(result.phase)
      // Availability is checked on activation, tab return and Refresh; the
      // board render never waits for it (spec Resume availability item 7).
      void loadHandoff(next.items.map((entry) => ({ itemId: entry.id, ref: entry.ref })))
    } catch (cause) {
      retainedCreates.current.delete(requestId)
      retainedUpdates.current.delete(requestId)
      if (requestGeneration !== generation.current) return
      const payload = parseAppErrorPayload(cause)
      const unavailable = payload !== null && isPluginUnavailable(payload.message)
      setPluginUnavailable(unavailable)
      if (payload?.code === 'validation' || payload?.code === 'not_found') {
        hasSnapshot.current = false
        if (shownReviewRef.current !== null)
          latest.current.sayEditKept(shownReviewRef.current, null)
        setBoard({ states: [], items: [] })
        setReviewRef(null)
        setTrail([])
        setCopyMenu(null)
        setStartMenu(null)
        setResumeMenu(null)
        setError(payload.message)
        setSourceMissing(payload.code === 'not_found' && payload.detail === LOCAL_TASK_FILE_MISSING)
        setPhase(isNotConfigured(payload.message) ? 'not-configured' : 'error')
        return
      }
      setSourceMissing(false)
      setError(payload?.message ?? 'Failed to load tasks.')
      if (!hasSnapshot.current) setPhase('error')
    } finally {
      if (requestGeneration === generation.current) {
        pending.current = false
        setRefreshing(false)
      }
    }
  }, [app, projectId, loadHandoff])

  // Lazy first activation, one background refresh on each tab return, and one
  // for each new reload request, which replaces a load still under way.
  const seenReload = useRef(reloadToken)
  useEffect(() => {
    if (seenReload.current !== reloadToken) {
      seenReload.current = reloadToken
      generation.current += 1
      pending.current = false
    }
    if (active) void load()
  }, [active, load, reloadToken])

  const reviewItem =
    phase === 'ready' && reviewRef !== null
      ? (board.items.find((entry) => entry.ref === reviewRef) ?? null)
      : null

  // Rule 14: a selected parent that left the loaded items resets to `None`,
  // so Create never sends a parent the select no longer shows. The reset runs
  // during render, not in an effect: an effect leaves a committed render whose
  // select shows `None` while the draft still holds the parent, and a form
  // change in that window spreads the stale draft back over the reset
  // (NEKODE-240). A failed load has no items to compare with.
  if (
    phase === 'ready' &&
    draft !== null &&
    draft.parentId !== undefined &&
    !board.items.some((entry) => entry.id === draft.parentId)
  ) {
    const { parentId: _gone, ...rest } = draft
    setDraft(rest)
  }

  /** Shows the form with its kept draft, else with the defaults (rule 10). */
  function openTaskDraft(subtaskOf?: string): void {
    const key = subtaskOf ?? ''
    const kept = keptNewTasks.current.get(key)
    keptNewTasks.current.delete(key)
    setCreateError(kept?.error ?? null)
    showTaskDraft(kept?.draft ?? newTaskDraft(board.states, subtaskOf))
  }

  function toggleFold(id: string): void {
    setFoldedIds((previous) => {
      const next = new Set(previous)
      if (!next.delete(id)) next.add(id)
      return next
    })
  }

  /** Unfolds the ancestors of a task, so that its row shows. */
  function unfoldTo(item: WorkItem): void {
    const ancestors = ancestorIds(boardRef.current.items, item)
    setFoldedIds((previous) => new Set([...previous].filter((id) => !ancestors.has(id))))
  }

  function showTaskDraft(next: NewTaskDraft): void {
    // The status can have left the board while the draft was kept.
    const known = board.states.some((state) => state.id === next.stateRef)
    setDraft(known ? next : { ...next, stateRef: defaultNewTaskStateRef(board.states) })
    if (scrollerRef.current !== null) scrollerRef.current.scrollTop = 0
    focusNext(`#${TEST_ID.kanbanNewTaskTitle}`)
  }

  function openNewTask(): void {
    if (createBusy.current) return
    clearNotice('kept', 'discarded')
    if (draft === null) openTaskDraft()
    else focusNext(`#${TEST_ID.kanbanNewTaskTitle}`)
  }

  /** Opens New task with the transcript of a toolbar dictation; returns why it cannot. */
  function openSpoken(text: string): string | null {
    if (phase !== 'ready') return 'Tasks could not be loaded. Try again when the board is back.'
    // Its success closes the form and would take the text with it.
    if (createBusy.current) return TASK_CREATING_REASON
    clearNotice('kept', 'discarded')
    const message = leaveEdit()
    closeReview()
    if (draft !== null && draft.subtaskOf === undefined) showTaskDraft(withSpokenText(draft, text))
    else {
      // A spoken task is not a subtask, so an open New subtask waits as a draft.
      const kept = keepNewTask()
      const waiting = keptNewTasks.current.get('')
      keptNewTasks.current.delete('')
      setCreateError(waiting?.error ?? null)
      showTaskDraft(withSpokenText(waiting?.draft ?? newTaskDraft(board.states), text))
      if (kept !== null) notify(kept, { topic: 'kept' })
    }
    if (message !== null) notify(message, { topic: 'kept' })
    // The user asked for the form: its title takes the focus from the notification
    // or from the control that a closed window gave it back to.
    if (active && document.activeElement instanceof HTMLElement) document.activeElement.blur()
    return null
  }

  function keptNewTaskText({ subtaskOf }: NewTaskDraft): string {
    if (subtaskOf === undefined) return 'Draft kept. Click New task to continue.'
    const parent = boardRef.current.items.find((entry) => entry.id === subtaskOf)
    return `Draft kept. Click New subtask in ${parent?.ref ?? 'its parent task'} to continue.`
  }

  /** Closes the form and keeps typed text; returns the message for it, if any. */
  function keepNewTask(): string | null {
    if (draft === null) return null
    closeNewTask()
    if (!hasTypedText(draft)) return null
    keptNewTasks.current.set(draft.subtaskOf ?? '', { draft, error: createError })
    // A Create in flight removes the draft or, when it fails, gives the message.
    return createBusy.current ? null : keptNewTaskText(draft)
  }

  function cancelNewTask(): void {
    if (draft === null) return
    closeNewTask()
    focusNext('[data-new-task]')
    if (!isNewTaskChanged(draft, board.states)) return
    notify('Draft discarded.', {
      topic: 'discarded',
      undo: () => latest.current.restoreNewTask(draft),
    })
  }

  function restoreNewTask(discarded: NewTaskDraft): void {
    const message = leaveEdit()
    closeReview()
    showTaskDraft(discarded)
    if (message !== null) notify(message, { topic: 'kept' })
  }

  async function submitNewTask(): Promise<void> {
    if (draft === null || createBusy.current) return
    const title = draft.title
    const stateRef = draft.stateRef
    const description = draft.description
    const priority = draft.priority
    if (title.trim() === '' || stateRef.trim() === '') return
    const input: KanbanCreateInput = { title, stateRef }
    if (description.trim() !== '') input.description = description
    if (priority !== null) input.priority = priority
    if (draft.parentId !== undefined) input.parentId = draft.parentId
    const request = ++createGeneration.current
    const sourceProject = projectId
    createBusy.current = true
    setCreatingBusy(true)
    setCreateError(null)
    try {
      const writeRevision = revisionRef.current
      const { revision, ...created } =
        writeRevision === undefined
          ? await app.kanban.createItem(sourceProject, input)
          : await app.kanban.createItem(sourceProject, input, writeRevision)
      if (request !== createGeneration.current || sourceProject !== projectRef.current) return
      if (revision !== undefined) revisionRef.current = revision
      setBoard((previous) => {
        const items = upsertWorkItem(previous.items, created)
        return items === previous.items ? previous : { ...previous, items }
      })
      if (pending.current) {
        const inFlight = loadRequest.current
        const existing = retainedCreates.current.get(inFlight) ?? []
        retainedCreates.current.set(inFlight, upsertWorkItem(existing, created))
      }
      const wasOpen = draftRef.current !== null
      keptNewTasks.current.delete(draft.subtaskOf ?? '')
      setDraft(null)
      setCreateError(null)
      // A search or a collapsed group can hide the new task (rule 12).
      setSearchQuery('')
      unfoldTo(created)
      if (wasOpen)
        focusNext(
          `[data-open-item="${CSS.escape(created.ref)}"]`,
          `[data-group-toggle="${CSS.escape(created.stateId)}"]`,
        )
      notify(`${created.ref} created in ${created.stateName}.`)
    } catch (cause) {
      if (request !== createGeneration.current || sourceProject !== projectRef.current) return
      const message = writeFailureMessage(cause, 'Could not create the task.')
      if (draftRef.current !== null) setCreateError(message)
      else {
        const kept = keptNewTasks.current.get(draft.subtaskOf ?? '')
        if (kept !== undefined) kept.error = message
        notify(`${message} ${keptNewTaskText(draft)}`, { topic: 'kept' })
      }
      // A stale `local-file` revision changed nothing: refetch, never merge.
      if (parseAppErrorPayload(cause)?.code === 'conflict') void load()
    } finally {
      if (request === createGeneration.current) {
        createBusy.current = false
        setCreatingBusy(false)
      }
    }
  }

  async function submitReviewWrite(
    write:
      | { field: 'status'; stateRef: string }
      | { field: 'priority'; priority: KanbanPriority | null }
      | { field: 'parent'; parentId: string | null }
      | { field: 'text'; edit: ReviewEdit },
  ): Promise<void> {
    // A second change must not bump the generation: that drops this success
    // before the board or retainedUpdates is updated.
    if (reviewBusy.current) return
    const ref = reviewRef
    if (ref === null) return
    const current = boardRef.current.items.find((entry) => entry.ref === ref)
    if (current === undefined) return
    let patch: KanbanUpdatePatch
    if (write.field === 'status') {
      if (statusChoice === null && write.stateRef === current.stateName) return
      patch = { stateRef: write.stateRef }
    } else if (write.field === 'priority') {
      if (priorityChoice === undefined && write.priority === current.priority) return
      patch = { priority: write.priority }
    } else if (write.field === 'parent') {
      if (parentChoice === undefined && write.parentId === (current.parentId ?? null)) return
      patch = { parentId: write.parentId }
    } else {
      if (write.edit.draft.title.trim() === '') return
      patch = reviewTextPatch(write.edit.base, write.edit.draft)
      if (Object.keys(patch).length === 0) {
        setEdit(ref, null)
        focusNext('[data-edit-task]')
        return
      }
    }
    const request = ++reviewGeneration.current
    const sourceProject = projectId
    reviewBusy.current = true
    savingEdit.current = write.field === 'text' ? ref : null
    setUpdatingReview(true)
    setStatusError(null)
    setPriorityError(null)
    setParentError(null)
    if (write.field === 'text') setEdit(ref, { ...write.edit, error: null })
    if (write.field === 'status') {
      setStatusChoice(write.stateRef)
    } else if (write.field === 'priority') {
      setPriorityChoice(write.priority)
    } else if (write.field === 'parent') {
      setParentChoice(write.parentId)
    }
    try {
      const writeRevision = revisionRef.current
      const { revision, ...updated } =
        writeRevision === undefined
          ? await app.kanban.updateItem(sourceProject, ref, patch)
          : await app.kanban.updateItem(sourceProject, ref, patch, writeRevision)
      if (request !== reviewGeneration.current || sourceProject !== projectRef.current) return
      if (revision !== undefined) revisionRef.current = revision
      setBoard((previous) => {
        const items = upsertWorkItem(previous.items, updated)
        return items === previous.items ? previous : { ...previous, items }
      })
      if (pending.current) {
        const inFlight = loadRequest.current
        const existing = retainedUpdates.current.get(inFlight) ?? []
        retainedUpdates.current.set(inFlight, upsertWorkItem(existing, updated))
      }
      if (write.field === 'text') setEdit(ref, null)
      notify(writeConfirmation(write.field, updated))
      if (shownReviewRef.current === ref) {
        refocus(write.field)
        if (write.field === 'status') {
          setStatusChoice(null)
        } else if (write.field === 'priority') {
          setPriorityChoice(undefined)
        } else if (write.field === 'parent') {
          setParentChoice(undefined)
        }
        setStatusError(null)
        setPriorityError(null)
        setParentError(null)
      }
    } catch (cause) {
      if (request !== reviewGeneration.current || sourceProject !== projectRef.current) return
      // A stale `local-file` revision changed nothing: refetch, never merge.
      if (parseAppErrorPayload(cause)?.code === 'conflict') void load()
      if (write.field === 'text') {
        // The draft stays so the edit is not lost.
        const message = writeFailureMessage(cause, 'Could not update the task.')
        setEdit(ref, { ...write.edit, error: message })
        if (shownReviewRef.current !== ref) {
          const items = hasSnapshot.current ? boardRef.current.items : null
          notify(`${message} ${keptEditText(ref, items)}`, { topic: 'kept' })
        }
        return
      }
      if (shownReviewRef.current !== ref) return
      refocus(write.field)
      if (write.field === 'status') {
        setStatusChoice(null)
        setStatusError(writeFailureMessage(cause, 'Could not update the status.'))
      } else if (write.field === 'priority') {
        setPriorityChoice(undefined)
        setPriorityError(writeFailureMessage(cause, 'Could not update the priority.'))
      } else {
        setParentChoice(undefined)
        setParentError(writeFailureMessage(cause, 'Could not update the parent.'))
      }
    } finally {
      if (request === reviewGeneration.current) {
        reviewBusy.current = false
        savingEdit.current = null
        setUpdatingReview(false)
      }
    }
  }

  const closeReview = useCallback((): void => {
    setReviewRef(null)
    setStatusChoice(null)
    setStatusError(null)
    setPriorityChoice(undefined)
    setPriorityError(null)
    setParentChoice(undefined)
    setParentError(null)
    setReviewCopy(null)
    setTrail([])
  }, [])

  function refocus(field: ReviewField): void {
    const focused = document.activeElement
    // The user can have moved on to another control during the write.
    if (
      focused === null ||
      focused === document.body ||
      focused.matches(':disabled') ||
      focused.matches(WRITE_CONTROL[field])
    )
      focusNext(WRITE_CONTROL[field])
  }

  function setEdit(ref: string, edit: ReviewEdit | null): void {
    setEdits((previous) => {
      const next = new Map(previous)
      if (edit === null) next.delete(ref)
      else next.set(ref, edit)
      return next
    })
  }

  /** A load closed the details of `ref`: says where its changed Edit went. */
  function sayEditKept(ref: string, items: readonly WorkItem[] | null): void {
    if (leaveEdit() !== null) notify(keptEditText(ref, items), { topic: 'kept' })
  }

  /**
   * Leaving the details keeps an open changed Edit, which shows again with the
   * task; returns the message for it, if any.
   */
  function leaveEdit(): string | null {
    if (reviewRef === null) return null
    const edit = edits.get(reviewRef)
    if (edit === undefined || !edit.open) return null
    if (!isEditChanged(edit)) {
      setEdit(reviewRef, null)
      return null
    }
    // A Save in flight removes the draft or, when it fails, gives the message.
    if (savingEdit.current === reviewRef) return null
    return keptEditText(reviewRef, board.items)
  }

  function showReview(ref: string, nextTrail: readonly string[]): void {
    closeReview()
    setCopyMenu(null)
    setStartMenu(null)
    setResumeMenu(null)
    setTrail(nextTrail)
    setReviewRef(ref)
    const item = board.items.find((entry) => entry.ref === ref)
    const edit = edits.get(ref)
    if (item !== undefined && edit?.open === true && savingEdit.current !== ref) {
      setEdit(ref, openedEdit(item, edit))
    }
    if (scrollerRef.current !== null) scrollerRef.current.scrollTop = 0
  }

  function openReview(ref: string): void {
    clearNotice('kept')
    const message = leaveEdit() ?? keepNewTask()
    showReview(ref, reviewRef === null ? [] : [...trail, reviewRef])
    focusNext('[data-task-details]')
    if (message !== null) notify(message, { topic: 'kept' })
  }

  /** Back: to the task this one was opened from, else to the list (rule 3). */
  function goBack(): void {
    if (reviewRef === null) return
    clearNotice('kept')
    const message = leaveEdit()
    const link = `[data-open-item="${CSS.escape(reviewRef)}"]`
    // A refresh can have removed a task of the trail, so the one before it can
    // be the open task.
    const rest = trail.filter((ref) => board.items.some((entry) => entry.ref === ref))
    let previous = rest.pop()
    while (previous === reviewRef) previous = rest.pop()
    if (previous === undefined) {
      const item = board.items.find((entry) => entry.ref === reviewRef)
      closeReview()
      if (item !== undefined) unfoldTo(item)
      // A search disables the group toggles: the board then takes the focus.
      focusNext(link, `[data-group-toggle="${CSS.escape(item?.stateId ?? '')}"]:enabled`)
    } else {
      showReview(previous, rest)
      focusNext(link, '[data-task-details]')
    }
    if (message !== null) notify(message, { topic: 'kept' })
  }

  /** The project name opens the list, whatever task was open (NEKODE-328). */
  function showList(): void {
    if (reviewRef === null) return
    clearNotice('kept')
    const message = leaveEdit()
    closeReview()
    if (scrollerRef.current !== null) scrollerRef.current.scrollTop = 0
    if (message !== null) notify(message, { topic: 'kept' })
  }

  function openEdit(item: WorkItem): void {
    if (reviewBusy.current) return
    clearNotice('kept', 'discarded')
    setEdit(item.ref, openedEdit(item, edits.get(item.ref)))
    focusNext(`#${TEST_ID.kanbanReviewEditTitle}`)
  }

  /** Escape keeps a changed Edit as a draft; Cancel drops it and offers `Undo`. */
  function closeEdit(ref: string, keep: boolean): void {
    const edit = edits.get(ref)
    if (edit === undefined) return
    const changed = isEditChanged(edit)
    setEdit(ref, keep && changed ? { ...edit, open: false } : null)
    focusNext('[data-edit-task]')
    if (!changed) return
    if (keep) notify('Changes kept as a draft. Click Edit to continue.', { topic: 'kept' })
    else
      notify('Draft discarded.', {
        topic: 'discarded',
        undo: () => latest.current.restoreEdit(ref, edit),
      })
  }

  function restoreEdit(ref: string, discarded: ReviewEdit): void {
    const item = board.items.find((entry) => entry.ref === ref)
    if (item === undefined) {
      notify(`${ref} is no longer on this board.`)
      return
    }
    if (reviewRef !== ref) openReview(ref)
    setEdit(ref, openedEdit(item, discarded))
    focusNext(`#${TEST_ID.kanbanReviewEditTitle}`)
  }

  /** Confirmation of a saved field or text (rule 13), from the returned item. */
  function writeConfirmation(field: ReviewField, item: WorkItem): string {
    if (field === 'text') return `${item.ref} saved.`
    if (field === 'status') return `${item.ref}: status changed to ${item.stateName}.`
    if (field === 'priority')
      return `${item.ref}: priority changed to ${priorityLabel(item.priority)}.`
    if (item.parentId === undefined) return `${item.ref} has no parent.`
    const parent = boardRef.current.items.find((entry) => entry.id === item.parentId)
    return parent === undefined
      ? `${item.ref}: parent changed.`
      : `${item.ref} is a subtask of ${parent.ref}.`
  }

  // `New subtask` (rule 14): the New task form shows only without a review.
  const openNewSubtask = (parent: WorkItem): void => {
    if (createBusy.current) return
    clearNotice('kept', 'discarded')
    const message = leaveEdit()
    closeReview()
    openTaskDraft(parent.id)
    if (message !== null) notify(message, { topic: 'kept' })
  }

  // The toolbar, the message and a load keep their callbacks over several renders.
  const callbacks = {
    goBack,
    showList,
    openNewTask,
    openSpoken,
    restoreNewTask,
    restoreEdit,
    sayEditKept,
  }
  const latest = useRef(callbacks)
  latest.current = callbacks
  const handleBack = useCallback((): void => latest.current.goBack(), [])
  const handleNewTask = useCallback((): void => latest.current.openNewTask(), [])

  // Before paint, so the details never flash when the board shows again.
  const seenList = useRef(listToken)
  useLayoutEffect(() => {
    if (seenList.current === listToken) return
    seenList.current = listToken
    latest.current.showList()
  }, [listToken])

  // The board can still be loading: the load above has then marked `pending`.
  const seenSpoken = useRef<SpokenTranscript | null>(null)
  useEffect(() => {
    if (spoken === null || spoken === seenSpoken.current) return
    if (phase !== 'ready' && (refreshing || pending.current)) return
    seenSpoken.current = spoken
    spoken.settle(latest.current.openSpoken(spoken.text))
  }, [spoken, phase, refreshing])

  // Escape outside a field goes back, but only when nothing else took the key
  // (rule 3). Some menus close without marking the event, so what is open is
  // read in the capture phase, before any of them closes.
  const reviewing = reviewItem !== null
  useEffect(() => {
    if (!active || !reviewing) return
    let taken = false
    const onCapture = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') taken = escapeHasOwner()
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || taken) return
      if (!isBoardEscape(event.target)) return
      event.preventDefault()
      latest.current.goBack()
    }
    window.addEventListener('keydown', onCapture, true)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('keydown', onCapture, true)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [active, reviewing])

  // An inactive board stays mounted: its menu would take Escape from the chat.
  useLayoutEffect(() => {
    if (!active) setCopyMenu(null)
  }, [active])

  const openCopyMenu: OpenCopyMenu = (item, x, y, anchor, byMenuKey) => {
    setStartMenu(null)
    setResumeMenu(null)
    setCopyMenu({ item, x, y, anchor, byMenuKey })
  }

  const openStartMenu = (item: WorkItem, x: number, y: number): void => {
    setCopyMenu(null)
    setReviewCopy(null)
    setResumeMenu(null)
    setStartMenu({ item, x, y })
  }
  const startMenuOpener = onStartDraft === undefined ? undefined : openStartMenu

  const openResumeMenu = (item: WorkItem, x: number, y: number, anchor: HTMLElement): void => {
    setCopyMenu(null)
    setReviewCopy(null)
    setStartMenu(null)
    setResumeMenu({ item, x, y, anchor })
  }
  const resumeMenuOpener = onResumeDraft === undefined ? undefined : openResumeMenu

  const refresh = useCallback((): void => {
    void load()
  }, [load])
  const retry = (): void => {
    void load()
    // The button goes away while the board loads.
    focusNext()
  }
  // A project with no tasks at all: no states, or states whose groups are
  // empty. The list is replaced by the centred project empty state, or by the
  // open New task form alone.
  const isEmpty = phase === 'empty' || (phase === 'ready' && board.items.length === 0)
  const showEmpty = isEmpty && reviewItem === null && draft === null
  const listShown = phase === 'ready' && reviewItem === null && !isEmpty
  // The sort and the search go away with the list. When one of them, or a row,
  // had the focus, the board takes it.
  const wasListShown = useRef(false)
  useLayoutEffect(() => {
    const isGone = wasListShown.current && !listShown && !reviewing
    wasListShown.current = listShown
    if (!isGone || !active) return
    const focused = document.activeElement
    if (
      focused === null ||
      focused === document.body ||
      focused.closest('[data-list-controls]') !== null
    )
      focusNext()
  }, [active, listShown, reviewing, focusNext])
  const toolbarControls: KanbanToolbarControls = {
    phase,
    listShown,
    refreshing,
    isReviewing: reviewItem !== null,
    creatingBusy,
    todoState: todoState(board.states),
    sortState,
    searchQuery,
    onSearchQueryChange: setSearchQuery,
    onSortByChange: prefs.onSortByChange,
    onToggleSortDirection: prefs.onToggleSortDirection,
    onRefresh: refresh,
    onNewTask: handleNewTask,
    onCloseReview: handleBack,
  }
  useKanbanToolbarBridge(onToolbarControls, active, toolbarControls)

  const reviewEdit = reviewItem === null ? undefined : edits.get(reviewItem.ref)

  return (
    <>
      <div
        ref={scrollerRef}
        tabIndex={-1}
        className="nk-task-board flex min-h-0 flex-1 flex-col overflow-y-auto px-4 pt-2.5 pb-6 text-[12.6px] outline-none"
        data-testid={TEST_ID.kanbanBoard}
      >
        {onToolbarControls ? null : <KanbanHeader {...toolbarControls} />}
        {phase === 'ready' && reviewItem === null && draft !== null ? (
          <KanbanCreateTaskForm
            // One form per draft owner: the messages of another draft go with its form.
            key={draft.subtaskOf ?? ''}
            app={app}
            projectId={projectId}
            states={board.states}
            draft={draft}
            busy={creatingBusy}
            error={createError}
            onChange={(next) => {
              setDraft(next)
            }}
            onSubmit={() => {
              void submitNewTask()
            }}
            onKeep={() => {
              const message = keepNewTask()
              focusNext('[data-new-task]')
              if (message !== null) notify(message, { topic: 'kept' })
            }}
            onCancel={cancelNewTask}
            onNotice={notify}
            dictation={dictation}
            desktopDictation={desktopDictation}
            parentOptions={subtasks ? parentOptions(board.items, null) : undefined}
          />
        ) : null}
        {handoff.phase !== 'loading' ? (
          <HandoffNotices
            phase={handoff.phase}
            error={handoff.error}
            warnings={handoff.warnings}
            onConfigureHandoffs={onConfigureHandoffs}
            onRetry={recheckHandoff}
          />
        ) : null}
        <KanbanBoardStatus
          phase={showEmpty ? 'empty' : phase}
          error={error}
          sourceMissing={sourceMissing}
          pluginUnavailable={pluginUnavailable}
          canAddTask={phase === 'ready'}
          onRetry={retry}
          onConfigure={onConfigure}
          onUseLocalTaskList={onUseLocalTaskList}
        />
        {reviewItem !== null ? (
          <KanbanItemReview
            item={reviewItem}
            states={board.states}
            statusValue={statusChoice ?? itemStatusValue(board.states, reviewItem)}
            statusError={statusError}
            priorityValue={priorityChoice !== undefined ? priorityChoice : reviewItem.priority}
            priorityError={priorityError}
            fieldsDisabled={updatingReview}
            resumeEnabled={handoff.itemResumable(reviewItem)}
            comments={reviewComments.comments}
            commentsLoading={reviewComments.loading}
            commentsError={reviewComments.error}
            onStart={onStart}
            onResume={onResume}
            onOpenStartMenu={startMenuOpener}
            onOpenResumeMenu={resumeMenuOpener}
            resumeMenuOpen={resumeMenu !== null && resumeMenu.item.ref === reviewItem.ref}
            onStatusChange={(nextName) => {
              void submitReviewWrite({ field: 'status', stateRef: nextName })
            }}
            onPriorityChange={(nextPriority) => {
              void submitReviewWrite({ field: 'priority', priority: nextPriority })
            }}
            textDraft={reviewEdit?.open === true ? reviewEdit.draft : null}
            textError={reviewEdit?.error ?? null}
            onEditText={() => {
              openEdit(reviewItem)
            }}
            onTextDraftChange={(next) => {
              if (reviewEdit !== undefined) setEdit(reviewItem.ref, { ...reviewEdit, draft: next })
            }}
            onSaveText={() => {
              if (reviewEdit !== undefined)
                void submitReviewWrite({ field: 'text', edit: reviewEdit })
            }}
            onKeepText={() => {
              closeEdit(reviewItem.ref, true)
            }}
            onCancelText={() => {
              closeEdit(reviewItem.ref, false)
            }}
            onCopyText={(text, x, y) => {
              setReviewCopy({ text, x, y })
            }}
            subtasks={
              subtasks
                ? {
                    items: board.items,
                    parentValue:
                      parentChoice !== undefined ? parentChoice : (reviewItem.parentId ?? null),
                    parentError,
                    onParentChange: (parentId) => {
                      void submitReviewWrite({ field: 'parent', parentId })
                    },
                    onOpenItem: openReview,
                    onNewSubtask: () => {
                      openNewSubtask(reviewItem)
                    },
                  }
                : undefined
            }
          />
        ) : null}
        {listShown ? (
          <KanbanListView
            columns={columns}
            isFiltering={isFiltering}
            collapsedStates={prefs.collapsedStates}
            sortState={sortState}
            itemResumable={handoff.itemResumable}
            onToggleCollapse={prefs.onToggleCollapse}
            onOpen={openReview}
            onOpenMenu={openCopyMenu}
            onStart={onStart}
            onResume={onResume}
            onOpenStartMenu={startMenuOpener}
            onOpenResumeMenu={resumeMenuOpener}
            resumeMenuRef={resumeMenu?.item.ref ?? null}
            subtasks={
              subtasks ? { items: board.items, foldedIds, onToggleFold: toggleFold } : undefined
            }
            itemHasDraft={(entry) => {
              const edit = edits.get(entry.ref)
              return edit !== undefined && isEditChanged(edit)
            }}
          />
        ) : null}
        {copyMenu !== null ? (
          <ItemCopyMenu
            item={copyMenu.item}
            x={copyMenu.x}
            y={copyMenu.y}
            byMenuKey={copyMenu.byMenuKey}
            onClose={(returnFocus) => {
              setCopyMenu(null)
              if (!returnFocus) return
              // A load can have moved or removed the row under the open menu.
              if (copyMenu.anchor.isConnected) copyMenu.anchor.focus()
              else focusNext(`[data-open-item="${CSS.escape(copyMenu.item.ref)}"]`)
            }}
            onNotice={notify}
          />
        ) : null}
        {startMenu !== null && onStartDraft !== undefined ? (
          <StartMenu
            item={startMenu.item}
            x={startMenu.x}
            y={startMenu.y}
            onStart={onStart}
            onStartDraft={onStartDraft}
            onClose={() => {
              setStartMenu(null)
            }}
          />
        ) : null}
        {resumeMenu !== null && onResumeDraft !== undefined ? (
          <ResumeMenu
            item={resumeMenu.item}
            x={resumeMenu.x}
            y={resumeMenu.y}
            anchor={resumeMenu.anchor}
            onResume={onResume}
            onResumeDraft={onResumeDraft}
            onClose={() => {
              setResumeMenu(null)
            }}
          />
        ) : null}
        {reviewCopy !== null ? (
          <ReviewTextMenu
            text={reviewCopy.text}
            x={reviewCopy.x}
            y={reviewCopy.y}
            onClose={() => {
              setReviewCopy(null)
            }}
            onNotice={notify}
          />
        ) : null}
      </div>
      <KanbanNotice notice={notice} onClose={closeNotice} />
    </>
  )
}
