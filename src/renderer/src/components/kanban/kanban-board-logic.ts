import type {
  KanbanBoard as KanbanBoardData,
  KanbanPriority,
  KanbanState,
  KanbanStateGroup,
  WorkItem,
} from '@shared/ipc-contract'
import { parseAppErrorPayload } from '@shared/ipc-error'

/** One rendered column: a state with the items that belong to it. */
export interface KanbanColumn {
  stateId: string
  name: string
  group: KanbanStateGroup
  items: WorkItem[]
}

export type KanbanSortBy = 'slug' | 'priority'
export type KanbanSortDirection = 'asc' | 'desc'

export const PRIORITY_RANK: Record<KanbanPriority, number> = {
  urgent: 1,
  high: 2,
  medium: 3,
  low: 4,
}

export const PRIORITY_NONE_RANK = 5

function compareRefs(a: string, b: string): number {
  return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' })
}

export function compareWorkItems(
  a: WorkItem,
  b: WorkItem,
  sortBy: KanbanSortBy,
  direction: KanbanSortDirection,
): number {
  let diff = 0
  if (sortBy === 'priority') {
    const rankA = a.priority !== null ? PRIORITY_RANK[a.priority] : PRIORITY_NONE_RANK
    const rankB = b.priority !== null ? PRIORITY_RANK[b.priority] : PRIORITY_NONE_RANK
    diff = rankA - rankB
  }
  if (diff === 0) {
    diff = compareRefs(a.ref, b.ref)
  }
  return direction === 'asc' ? diff : -diff
}

export function sortWorkItems(
  items: readonly WorkItem[],
  sortBy: KanbanSortBy,
  direction: KanbanSortDirection,
): WorkItem[] {
  return [...items].sort((a, b) => compareWorkItems(a, b, sortBy, direction))
}

/**
 * Columns in the adapter's `order`, items grouped by their state id keeping
 * the adapter's item order. Pure so the column contract is testable.
 *
 * An item's `stateId` is NOT guaranteed to be one of the returned states'
 * ids: the spec fixes only the WorkItem and KanbanState shapes independently
 * (Business rules) and the Stage 1 normalization validates each separately —
 * `normalizeItem` requires a non-empty `stateId`/`stateName`, `normalizeStates`
 * requires state ids, but nothing cross-checks that an item's `stateId` is a
 * known state id (`src/main/services/kanban/adapter-protocol.ts`). Dropping
 * such items would silently lose data, so any item whose `stateId` matches no
 * state is collected into a TRAILING column per unmatched state id, labelled
 * from the item's own `stateName` (never invented), in first-seen item order.
 * Every item in `board.items` therefore appears in exactly one column.
 */
export function boardColumns(board: KanbanBoardData): KanbanColumn[] {
  const columns = [...board.states]
    .sort((a, b) => a.order - b.order)
    .map((state) => ({
      stateId: state.id,
      name: state.name,
      group: state.group,
      items: board.items.filter((item) => item.stateId === state.id),
    }))
  const knownStateIds = new Set(board.states.map((state) => state.id))
  const unmatched = new Map<string, KanbanColumn>()
  for (const item of board.items) {
    if (knownStateIds.has(item.stateId)) {
      continue
    }
    const column = unmatched.get(item.stateId)
    if (column === undefined) {
      unmatched.set(item.stateId, {
        stateId: item.stateId,
        name: item.stateName,
        group: item.stateGroup,
        items: [item],
      })
    } else {
      column.items.push(item)
    }
  }
  return [...columns, ...unmatched.values()]
}

/** Same fields on both sides; an optional field present on one side only differs. */
export function workItemsMatch(left: WorkItem, right: WorkItem): boolean {
  const keys = new Set([...Object.keys(left), ...Object.keys(right)] as (keyof WorkItem)[])
  return [...keys].every((key) => left[key] === right[key])
}

/** Retain unchanged normalized records; React keys retain same-group DOM nodes. */
function reconcileBoard(previous: KanbanBoardData, next: KanbanBoardData): KanbanBoardData {
  const items = new Map(previous.items.map((item) => [item.ref, item]))
  const states = new Map(previous.states.map((state) => [state.id, state]))
  return {
    states: next.states.map((state) => {
      const old = states.get(state.id)
      return old !== undefined &&
        old.name === state.name &&
        old.group === state.group &&
        old.order === state.order
        ? old
        : state
    }),
    items: next.items.map((item) => {
      const old = items.get(item.ref)
      return old !== undefined && workItemsMatch(old, item) ? old : item
    }),
  }
}

/** Replace the item with this ref, or append it once. Equal fields keep the stored object. */
export function upsertWorkItem(items: WorkItem[], created: WorkItem): WorkItem[] {
  const index = items.findIndex((entry) => entry.ref === created.ref)
  if (index === -1) return [...items, created]
  if (workItemsMatch(items[index], created)) return items
  const next = items.slice()
  next[index] = created
  return next
}

/** Creates fill omitted refs. Status updates replace that same ref. */
function reconcileKeepingCreates(
  previous: KanbanBoardData,
  next: KanbanBoardData,
  keptCreates: readonly WorkItem[],
  keptUpdates: readonly WorkItem[],
): KanbanBoardData {
  const reconciled = reconcileBoard(previous, next)
  if (keptCreates.length === 0 && keptUpdates.length === 0) return reconciled
  let items = reconciled.items
  for (const created of keptCreates) {
    items = upsertWorkItem(items, created)
  }
  for (const updated of keptUpdates) {
    items = upsertWorkItem(items, updated)
  }
  return items === reconciled.items ? reconciled : { ...reconciled, items }
}

export interface ReconcileBoardResponseInput {
  /** Previously displayed board state in the renderer. */
  previousBoard: KanbanBoardData
  /** Incoming board snapshot returned by listBoard IPC. */
  incomingBoard: KanbanBoardData
  /** Items successfully created while this listBoard was in-flight. */
  retainedCreates?: readonly WorkItem[]
  /** Items successfully updated while this listBoard was in-flight. */
  retainedUpdates?: readonly WorkItem[]
  /** Currently open item ref in review mode, or null if review is closed. */
  currentReviewRef?: string | null
}

export interface ReconcileBoardResponseResult {
  /** The reconciled board preserving object identity for unchanged records and applying retained writes. */
  board: KanbanBoardData
  /** Review ref after reconciliation (null if the open item was dropped). */
  reviewRef: string | null
  /** Reconciled display phase: 'empty' if 0 states and 0 visible items, otherwise 'ready'. */
  phase: 'ready' | 'empty'
  /** Created items that had to be filled in because the incoming snapshot omitted them. */
  keptCreates: WorkItem[]
  /** Updated items that were applied on top of the incoming snapshot. */
  keptUpdates: WorkItem[]
  /** Total count of visible items across columns. */
  visibleItemCount: number
}

/**
 * Pure state reconciliation for concurrent IPC responses in KanbanBoard (C.5).
 * Reconciles an incoming listBoard response with concurrent in-flight creates and updates:
 * - Creates that succeeded while listBoard was in-flight and are omitted by the snapshot are preserved.
 * - Updates that succeeded while listBoard was in-flight replace the older snapshot record.
 * - An open review remains open if its ref survives in the reconciled board; otherwise closes.
 * - Display phase correctly reports 'empty' only when states and visible items are both zero.
 */
export function reconcileBoardResponse({
  previousBoard,
  incomingBoard,
  retainedCreates = [],
  retainedUpdates = [],
  currentReviewRef = null,
}: ReconcileBoardResponseInput): ReconcileBoardResponseResult {
  const keptCreates = retainedCreates.filter(
    (entry) => !incomingBoard.items.some((item) => item.ref === entry.ref),
  )
  const keptUpdatesList = [...retainedUpdates]
  const keptUpdateExtras = keptUpdatesList.filter(
    (entry) =>
      !incomingBoard.items.some((item) => item.ref === entry.ref) &&
      !keptCreates.some((created) => created.ref === entry.ref),
  )
  const board = reconcileKeepingCreates(previousBoard, incomingBoard, keptCreates, keptUpdatesList)

  const visibleRefs = new Set<string>([
    ...incomingBoard.items.map((entry) => entry.ref),
    ...keptCreates.map((entry) => entry.ref),
    ...keptUpdatesList.map((entry) => entry.ref),
  ])
  const reviewRef =
    currentReviewRef !== null && visibleRefs.has(currentReviewRef) ? currentReviewRef : null

  const visibleItemCount = incomingBoard.items.length + keptCreates.length + keptUpdateExtras.length
  const phase = incomingBoard.states.length === 0 && visibleItemCount === 0 ? 'empty' : 'ready'

  return {
    board,
    reviewRef,
    phase,
    keptCreates,
    keptUpdates: keptUpdatesList,
    visibleItemCount,
  }
}

export const KANBAN_COLLAPSED_STORAGE_KEY_PREFIX = 'nekode.kanban-collapsed-states.v1'

function kanbanCollapsedStorageKey(projectId: string): string {
  return `${KANBAN_COLLAPSED_STORAGE_KEY_PREFIX}.${projectId}`
}

export function parseCollapsedStateIds(raw: string | null): Set<string> {
  if (raw === null) return new Set()
  try {
    const parsed: unknown = JSON.parse(raw)
    if (Array.isArray(parsed) && parsed.every((item) => typeof item === 'string')) {
      return new Set(parsed)
    }
  } catch {
    // Malformed JSON falls back safely to empty set
  }
  return new Set()
}

export function loadCollapsedStateIds(projectId: string): Set<string> {
  try {
    return parseCollapsedStateIds(localStorage.getItem(kanbanCollapsedStorageKey(projectId)))
  } catch {
    return new Set()
  }
}

export function saveCollapsedStateIds(projectId: string, ids: Set<string>): void {
  try {
    if (ids.size === 0) {
      localStorage.removeItem(kanbanCollapsedStorageKey(projectId))
    } else {
      localStorage.setItem(kanbanCollapsedStorageKey(projectId), JSON.stringify([...ids]))
    }
  } catch {
    // Ignore storage quota or access errors
  }
}

export const KANBAN_SORT_STORAGE_KEY_PREFIX = 'nekode.kanban-sort.v1'

function kanbanSortStorageKey(projectId: string): string {
  return `${KANBAN_SORT_STORAGE_KEY_PREFIX}.${projectId}`
}

export interface KanbanSortState {
  sortBy: KanbanSortBy
  direction: KanbanSortDirection
}

export const DEFAULT_KANBAN_SORT: KanbanSortState = {
  sortBy: 'slug',
  direction: 'asc',
}

export function parseKanbanSort(raw: string | null): KanbanSortState {
  if (raw === null) return DEFAULT_KANBAN_SORT
  try {
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed === 'object' && parsed !== null) {
      const candidate = parsed as Record<string, unknown>
      const sortBy: KanbanSortBy = candidate.sortBy === 'priority' ? 'priority' : 'slug'
      const direction: KanbanSortDirection = candidate.direction === 'desc' ? 'desc' : 'asc'
      return { sortBy, direction }
    }
  } catch {
    // Malformed JSON falls back safely
  }
  return DEFAULT_KANBAN_SORT
}

export function loadKanbanSort(projectId: string): KanbanSortState {
  try {
    return parseKanbanSort(localStorage.getItem(kanbanSortStorageKey(projectId)))
  } catch {
    return DEFAULT_KANBAN_SORT
  }
}

export function saveKanbanSort(projectId: string, state: KanbanSortState): void {
  try {
    localStorage.setItem(kanbanSortStorageKey(projectId), JSON.stringify(state))
  } catch {
    // Ignore storage quota or access errors
  }
}

/** Inline render phase of the board. */
export type KanbanBoardPhase = 'loading' | 'ready' | 'error' | 'not-configured' | 'empty'

/**
 * External toolbar control bridge (e.g. ActionBar host). The board reports
 * these controls instead of rendering its internal header.
 */
export interface KanbanToolbarControls {
  phase: KanbanBoardPhase
  refreshing: boolean
  isReviewing: boolean
  creatingBusy: boolean
  sortState: KanbanSortState
  searchQuery: string
  onSearchQueryChange: (query: string) => void
  onSortByChange: (sortBy: KanbanSortBy) => void
  onToggleSortDirection: () => void
  onRefresh: () => void
  onNewTask: () => void
  onCloseReview: () => void
}

/**
 * Columns shown for a search query: items whose title contains the trimmed,
 * case-insensitive query, and only columns that keep at least one item. A
 * blank query returns every column of `boardColumns`.
 */
export function visibleBoardColumns(
  board: KanbanBoardData,
  searchQuery: string,
): { columns: KanbanColumn[]; isFiltering: boolean } {
  const normalizedQuery = searchQuery.trim().toLowerCase()
  const isFiltering = normalizedQuery !== ''
  const columns = boardColumns(
    isFiltering
      ? {
          ...board,
          items: board.items.filter((item) => item.title.toLowerCase().includes(normalizedQuery)),
        }
      : board,
  ).filter((column) => !isFiltering || column.items.length > 0)
  return { columns, isFiltering }
}

export const PRIORITY_COLOR: Record<KanbanPriority, string> = {
  urgent: 'rgb(99, 40, 36)',
  high: 'rgb(107, 62, 20)',
  medium: '#f5d125',
  low: '#63acff',
}

/**
 * Priority dot colours from the design contract: context critical for Urgent,
 * the soft coral of `--color-usage-stale` for High, git yellow for Medium, and
 * info for Low. No palette colour is introduced.
 */
export const PRIORITY_DOT_COLOR: Record<KanbanPriority, string> = {
  urgent: 'var(--color-error)',
  high: 'var(--color-usage-stale)',
  medium: 'var(--color-warning)',
  low: 'var(--color-info)',
}

export const PRIORITY_LABEL: Record<KanbanPriority, string> = {
  urgent: 'Urgent',
  high: 'High',
  medium: 'Medium',
  low: 'Low',
}

export const PRIORITY_OPTIONS: readonly { value: KanbanPriority | 'none'; label: string }[] = [
  { value: 'urgent', label: PRIORITY_LABEL.urgent },
  { value: 'high', label: PRIORITY_LABEL.high },
  { value: 'medium', label: PRIORITY_LABEL.medium },
  { value: 'low', label: PRIORITY_LABEL.low },
  { value: 'none', label: 'None' },
]

/** Visible priority word. Null stays visible as None so the field is never dropped. */
export function priorityLabel(priority: KanbanPriority | null): string {
  return priority === null ? 'None' : PRIORITY_LABEL[priority]
}

/** Select value for a priority; null is the explicit `none` option. */
export function prioritySelectValue(priority: KanbanPriority | null): string {
  return priority === null ? 'none' : priority
}

/** Priority for a select value; `none` and unknown values are null. */
export function priorityFromSelect(value: string): KanbanPriority | null {
  if (value === 'none') return null
  if (value === 'urgent' || value === 'high' || value === 'medium' || value === 'low') {
    return value
  }
  return null
}

/** Review body. A null or blank description is a sentence, not an empty gap. */
export function descriptionText(description: string | null): string {
  if (description === null || description.trim() === '') {
    return 'No description.'
  }
  return description
}

/**
 * Comment timestamp for reading (spec kanban-adapter-interface, comments:
 * "the creation timestamp (formatted for reading)"). Adapters return ISO
 * strings in UTC; show them in local time with the same `toLocaleString()`
 * form as other app dates. A value that does not parse stays unchanged.
 */
export function commentTimestamp(createdAt: string): string {
  const time = Date.parse(createdAt)
  return Number.isNaN(time) ? createdAt : new Date(time).toLocaleString()
}

/** A missing or blank `WorkItem.url` disables Copy link. */
export function blankUrl(url: string | null): boolean {
  return url === null || url.trim() === ''
}

/** Board states in adapter `order`, matching the columns. */
export function statesInAdapterOrder(states: readonly KanbanState[]): KanbanState[] {
  return [...states].sort((a, b) => a.order - b.order)
}

/**
 * Status names the review offers after the board states: the item's own state
 * name and the pending choice, when the board does not list them, once each.
 */
export function extraStatusNames(
  states: readonly KanbanState[],
  itemStateName: string,
  statusValue: string,
): string[] {
  const ids = new Set(states.map((state) => state.id))
  const names = new Set(states.map((state) => state.name))
  return [itemStateName, statusValue].filter(
    (name, index, all) =>
      name !== '' && !ids.has(name) && !names.has(name) && all.indexOf(name) === index,
  )
}

/** Draft of the New task form. */
export interface NewTaskDraft {
  stateRef: string
  title: string
  description: string
  priority: KanbanPriority | null
  /** Selected parent item id (NEKODE-212); absent for `None`. */
  parentId?: string
}

// Subtasks (kanban-adapter-interface, Subtasks amendment NEKODE-212). The
// renderer derives children from the loaded items (rule 8); nothing here
// reads another level than the direct parent and the direct children.

/** Direct children of an item among the loaded items, in board order. */
export function childItems(items: readonly WorkItem[], id: string): WorkItem[] {
  return items.filter((entry) => entry.parentId === id)
}

/** Ids of the loaded descendants of an item. A cycle in the data ends the walk. */
export function descendantIds(items: readonly WorkItem[], id: string): Set<string> {
  const found = new Set<string>()
  const queue = [id]
  for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
    for (const child of childItems(items, next)) {
      if (child.id === id || found.has(child.id)) continue
      found.add(child.id)
      queue.push(child.id)
    }
  }
  return found
}

/**
 * `Parent` select options in board order (rule 13-14): every loaded item, or
 * for an existing item every loaded item except itself and its descendants.
 */
export function parentOptions(items: readonly WorkItem[], item: WorkItem | null): WorkItem[] {
  if (item === null) return [...items]
  const excluded = descendantIds(items, item.id)
  excluded.add(item.id)
  return items.filter((entry) => !excluded.has(entry.id))
}

/** Option label and accessible name of a parent or child: `<ref> <title>`. */
export function itemLabel(item: WorkItem): string {
  return `${item.ref} ${item.title}`
}

/** Row text of rule 11, or null for an item without a parent. */
export function subtaskText(items: readonly WorkItem[], item: WorkItem): string | null {
  if (item.parentId === undefined) return null
  const parent = items.find((entry) => entry.id === item.parentId)
  return parent === undefined ? 'Subtask' : `Subtask of ${parent.ref}`
}

/** Title and description being edited in the review (NEKODE-196). */
export interface ReviewTextDraft {
  title: string
  description: string
}

/** The draft an Edit opens with: a null description edits as empty text. */
export function reviewTextDraftOf(item: WorkItem): ReviewTextDraft {
  return { title: item.title, description: item.description ?? '' }
}

/**
 * The `kanban:updateItem` patch for a review text edit: only the fields that
 * differ from the confirmed item. A blank description is sent as empty text
 * and is unchanged when the item's description is null or blank. An empty
 * result means no write.
 */
export function reviewTextPatch(
  item: WorkItem,
  draft: ReviewTextDraft,
): { title?: string; description?: string } {
  const patch: { title?: string; description?: string } = {}
  if (draft.title !== item.title) patch.title = draft.title
  const blank = (text: string | null): boolean => text === null || text.trim() === ''
  if (blank(draft.description)) {
    if (!blank(item.description)) patch.description = ''
  } else if (draft.description !== item.description) {
    patch.description = draft.description
  }
  return patch
}

/** First state named Todo, ignoring case, or '' when the board has none. Returns state.id. */
export function defaultNewTaskStateRef(states: readonly KanbanState[]): string {
  const match = statesInAdapterOrder(states).find((state) => state.name.toLowerCase() === 'todo')
  return match?.id ?? ''
}

/** Status select value for an item: state.id if state is known on the board, else stateName. */
export function itemStatusValue(states: readonly KanbanState[], item: WorkItem): string {
  const nameMatch = states.find((s) => s.name === item.stateName)
  if (nameMatch !== undefined) return nameMatch.id
  const idMatch = states.find((s) => s.id === item.stateId)
  if (idMatch !== undefined && !item.stateName) return idMatch.id
  return item.stateName || item.stateId
}

/** Message for a failed create or update: typed payload, then Error message, then fallback. */
export function writeFailureMessage(cause: unknown, fallback: string): string {
  const payload = parseAppErrorPayload(cause)
  if (payload !== null) return payload.message
  if (cause instanceof Error && cause.message.trim() !== '') return cause.message
  return fallback
}
