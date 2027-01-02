import type { KanbanBoard, KanbanStateGroup, WorkItem } from '@shared/ipc-contract'
import type React from 'react'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Icon } from '../../lib/icons'
import { clampMenuPosition } from '../../lib/menu-position'
import { TEST_ID, testIdFor } from '../../lib/test-ids'
import {
  COPY_FAILED,
  ItemLaunchButtons,
  MENU_ITEM_CLASS,
  menuItems,
  moveMenuFocus,
  navigatorClipboard,
  type OpenCopyMenu,
  type OpenItemMenu,
  type OpenResumeMenu,
} from './KanbanItemActions'
import {
  blankUrl,
  defaultCollapsedStateIds,
  type KanbanColumn,
  type KanbanSortBy,
  type KanbanSortState,
  loadCollapsedStateIds,
  loadKanbanSort,
  PRIORITY_DOT_COLOR,
  priorityLabel,
  saveCollapsedStateIds,
  saveKanbanSort,
  sortWorkItems,
  subtaskCountText,
  type TaskTreeNode,
  taskTree,
} from './kanban-board-logic'
import { TaskIcon } from './TaskIcon'

// The board list: one titled section per state in adapter `order`. A section
// header is a title control (chevron, status icon, uppercase name, count pill),
// not a row. An open non-empty group is one rounded container whose rows share
// hairlines. A row shows the ref, the title, the priority dot and label, and
// the launch actions. The whole row outside the launch actions opens the review
// and has the menu that copies the ref or `WorkItem.url` (NEKODE-277 rules
// 1-2). For a source with subtasks (NEKODE-325) the subtasks stand in a nested
// list under their parent, and a parent that the group does not list is a quiet
// row above them.

/**
 * Row track: ID, title, priority, and the launch actions. On a list up to 900
 * px wide the title wraps; up to 640 px the title and the priority stand under
 * the ID, and the launch actions are on the line of the ID, at the right.
 */
const LIST_ROW_CLASS =
  'grid grid-cols-[96px_minmax(0,1fr)_auto_minmax(72px,auto)] items-center gap-x-[14px] py-0 @max-[901px]:py-2 @max-[641px]:grid-cols-[minmax(0,1fr)_auto] @max-[641px]:gap-y-0.5'

const ROW_IDENTITY_CLASS =
  'min-w-0 cursor-pointer truncate rounded-sm text-left hover:underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink'

const ROW_CLASS = `nk-task-row group ${LIST_ROW_CLASS} cursor-pointer w-full select-text pr-2.5 pl-3.5 text-[13px] transition-[background-color] duration-[120ms] hover:bg-ink/[0.04]`

/** The hairline above a list item: the first one of the group has none. */
function dividerClass(nested: boolean): string {
  return nested
    ? 'border-t border-edge/70'
    : '[&:not(:first-child)]:border-t [&:not(:first-child)]:border-edge/70'
}

/** Status-icon colours and marks per adapter group. */
const GROUP_ICON_COLOR: Record<KanbanStateGroup, string> = {
  backlog: 'text-ink-muted',
  unstarted: 'text-ink-secondary',
  started: 'text-info',
  completed: 'text-success',
  cancelled: 'text-ink-disabled',
}

function GroupStatusIcon({ group }: { group: KanbanStateGroup }): React.JSX.Element {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      width={14}
      height={14}
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      className={`nk-task-group-icon shrink-0 ${GROUP_ICON_COLOR[group]}`}
      data-group={group}
    >
      <circle cx={12} cy={12} r={9} strokeDasharray={group === 'backlog' ? '3 3' : undefined} />
      {group === 'started' ? (
        <path d="M12 6.5a5.5 5.5 0 0 1 0 11z" fill="currentColor" stroke="none" />
      ) : null}
      {group === 'completed' ? <path d="M8 12.5l2.8 2.8L16.5 9.5" /> : null}
      {group === 'cancelled' ? <path d="M9 9l6 6M15 9l-6 6" /> : null}
    </svg>
  )
}

/** A closed task is a Completed or Cancelled group: its title reads muted and struck. */
function isClosedGroup(group: KanbanStateGroup): boolean {
  return group === 'completed' || group === 'cancelled'
}

function PriorityCell({ item }: { item: WorkItem }): React.JSX.Element {
  return (
    <div
      className="nk-task-priority flex items-center gap-1.5 text-[12px] whitespace-nowrap text-ink-muted @max-[641px]:col-span-full @max-[641px]:empty:hidden"
      data-testid={testIdFor.kanbanItemPriority(item.ref)}
    >
      {item.priority !== null ? (
        <>
          <span className="sr-only">Priority </span>
          <span
            aria-hidden="true"
            className="nk-task-priority-dot size-1.5 shrink-0 rounded-full"
            data-priority={item.priority}
            style={{ backgroundColor: PRIORITY_DOT_COLOR[item.priority] }}
            data-testid={testIdFor.kanbanItemPriorityDot(item.ref)}
          />
          <span>{priorityLabel(item.priority)}</span>
        </>
      ) : null}
    </div>
  )
}

/** Keys of the ref and the title; their clicks reach the row. */
function identityHandlers(
  item: WorkItem,
  onOpen: (ref: string) => void,
  onOpenMenu: OpenCopyMenu,
): Pick<React.ButtonHTMLAttributes<HTMLButtonElement>, 'onKeyDown'> {
  return {
    onKeyDown: (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault()
        onOpen(item.ref)
        return
      }
      if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) {
        event.preventDefault()
        const rect = event.currentTarget.getBoundingClientRect()
        onOpenMenu(item, rect.left, rect.bottom, event.currentTarget, true)
      }
    },
  }
}

/** Pointer travel (px) from which a press selects text instead of clicking. */
const SELECTION_TRAVEL = 3

/** The pointer is on a control with its own click: the launch actions or the arrow. */
function onRowControl(event: React.MouseEvent): boolean {
  return (
    event.target instanceof Element &&
    event.target.closest('[data-item-actions], [data-subtasks-toggle]') !== null
  )
}

type RowPointerHandlers = Required<
  Pick<React.HTMLAttributes<HTMLElement>, 'onMouseDown' | 'onClick' | 'onContextMenu'>
>

/** A click opens the task and a right click its menu, anywhere outside the row's controls. */
function useRowPointer(
  item: WorkItem,
  onOpen: (ref: string) => void,
  onOpenMenu: OpenCopyMenu,
): RowPointerHandlers {
  const pressedAt = useRef<number | null>(null)
  /** This press of the mouse selected text in the row. */
  const endsSelection = (event: React.MouseEvent<HTMLElement>): boolean => {
    const from = pressedAt.current
    if (from === null || Math.abs(event.clientX - from) <= SELECTION_TRAVEL) return false
    const selection = window.getSelection()
    return (
      selection !== null &&
      !selection.isCollapsed &&
      event.currentTarget.contains(selection.anchorNode)
    )
  }
  return {
    onMouseDown: (event) => {
      pressedAt.current = event.clientX
    },
    onClick: (event) => {
      if (onRowControl(event) || endsSelection(event)) return
      onOpen(item.ref)
    },
    onContextMenu: (event) => {
      if (onRowControl(event)) return
      event.preventDefault()
      const { currentTarget, target } = event
      const anchor =
        (target instanceof Element ? target.closest<HTMLElement>('button') : null) ??
        currentTarget.querySelector<HTMLElement>('.nk-task-title')
      if (anchor !== null) onOpenMenu(item, event.clientX, event.clientY, anchor, false)
    },
  }
}

/** ID and title. Both are the keyboard targets of the row. */
function ItemColumns({
  item,
  closed,
  isOrphan,
  subtaskCount,
  hasDraft,
  onOpen,
  onOpenMenu,
}: {
  item: WorkItem
  closed: boolean
  /** The parent is not on the board. */
  isOrphan: boolean
  /** Text of `subtaskCountText`. */
  subtaskCount: string | null
  hasDraft: boolean
  onOpen: (ref: string) => void
  onOpenMenu: OpenCopyMenu
}): React.JSX.Element {
  const handlers = identityHandlers(item, onOpen, onOpenMenu)
  const title = (
    <button
      type="button"
      data-closed={closed || undefined}
      className={`nk-task-title ${ROW_IDENTITY_CLASS} @max-[901px]:whitespace-normal @max-[901px]:[overflow-wrap:anywhere] ${closed ? 'text-ink-muted line-through' : 'text-ink'}`}
      data-testid={testIdFor.kanbanItemTitle(item.ref)}
      data-open-item={item.ref}
      {...handlers}
    >
      {item.title}
    </button>
  )
  return (
    <>
      <button
        type="button"
        className={`nk-task-ref ${ROW_IDENTITY_CLASS} font-mono text-[12px] text-ink-muted`}
        data-testid={testIdFor.kanbanItemRef(item.ref)}
        {...handlers}
      >
        {item.ref}
      </button>
      <div className="nk-task-main flex min-w-0 items-baseline gap-2 @max-[901px]:flex-wrap @max-[641px]:col-span-full">
        {title}
        {subtaskCount !== null ? (
          <span className="nk-task-family" data-testid={testIdFor.kanbanItemSubtaskCount(item.ref)}>
            {subtaskCount}
          </span>
        ) : null}
        {isOrphan ? (
          <span
            className="nk-task-parent shrink-0 text-[12px] whitespace-nowrap text-ink-muted"
            data-testid={testIdFor.kanbanItemSubtask(item.ref)}
          >
            Subtask
          </span>
        ) : null}
        {hasDraft ? (
          <span
            className="nk-task-draft shrink-0 rounded-sm border border-current px-1.5 text-[11px] leading-4 text-warning"
            title="This task has changes that are not saved. Open it to continue."
            data-testid={testIdFor.kanbanItemDraft(item.ref)}
          >
            Draft
          </span>
        ) : null}
      </div>
    </>
  )
}

const NO_LINK = 'This task has no link, because it is not in a tracker.'

/**
 * Row menu: copies the ref or `WorkItem.url` through the renderer clipboard. It
 * takes the focus, and the arrows, Home and End move it between the active
 * items. An inactive `Copy link` gives its reason on a mouse click.
 */
export function ItemCopyMenu({
  item,
  x,
  y,
  byMenuKey = false,
  onClose,
  onNotice,
}: {
  item: WorkItem
  x: number
  y: number
  /** Opened with a key, whose release still sends a contextmenu event. */
  byMenuKey?: boolean
  /** `returnFocus` is true after Escape and after a chosen item. */
  onClose: (returnFocus: boolean) => void
  /** Confirms a copy, or says why the task has no link. */
  onNotice: (text: string) => void
}): React.JSX.Element {
  const [copyError, setCopyError] = useState<string | null>(null)
  const alive = useRef(true)
  const menuRef = useRef<HTMLDivElement>(null)
  const menuKeyDown = useRef(byMenuKey)
  const copyLinkDisabled = blankUrl(item.url)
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
    menuItems(menuRef.current)[0]?.focus()
  }, [])

  // In the capture phase, so that Escape closes only the menu.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      onClose(true)
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => {
      window.removeEventListener('keydown', onKeyDown, true)
    }
  }, [onClose])

  function onMenuKeyDown(event: React.KeyboardEvent): void {
    if (!event.repeat) menuKeyDown.current = false
    if (event.key === 'Tab') {
      onClose(false)
    } else if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault()
      menuItems(menuRef.current)
        .at(event.key === 'Home' ? 0 : -1)
        ?.focus()
    } else moveMenuFocus(event, menuRef.current)
  }

  async function writeClipboard(text: string, done: string): Promise<void> {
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
    onClose(true)
    onNotice(done)
  }

  return (
    <div
      role="menu"
      aria-label={`Copy ${item.ref}`}
      className="fixed inset-0 z-40"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose(false)
      }}
      onKeyDown={onMenuKeyDown}
      onPointerDown={() => {
        menuKeyDown.current = false
      }}
      onContextMenu={(event) => {
        event.preventDefault()
        // Windows sends this event when the key that opened the menu goes up.
        if (menuKeyDown.current) menuKeyDown.current = false
        else onClose(false)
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
          onClick={() => {
            void writeClipboard(item.ref, `${item.ref} copied.`)
          }}
        >
          <TaskIcon icon={Icon.copy} size={14} className="nk-sidebar-menu-icon shrink-0" />
          Copy slug
        </button>
        <button
          type="button"
          role="menuitem"
          className={MENU_ITEM_CLASS}
          aria-disabled={copyLinkDisabled}
          title={copyLinkDisabled ? NO_LINK : undefined}
          onClick={() => {
            if (item.url === null || blankUrl(item.url)) {
              onClose(true)
              onNotice(NO_LINK)
              return
            }
            void writeClipboard(item.url, `Link to ${item.ref} copied.`)
          }}
        >
          <TaskIcon icon={Icon.external} size={14} className="nk-sidebar-menu-icon shrink-0" />
          Copy link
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

/** The arrow of a parent: folds its subtasks and does not open the task. */
interface SubtasksToggle {
  isOpen: boolean
  onToggle: () => void
}

/** List row. A click or a right click outside its controls is the row's. */
function WorkItemSurface({
  isFamily,
  toggle,
  item,
  closed,
  isOrphan,
  subtaskCount,
  hasDraft,
  resumeEnabled,
  resumeMenuOpen,
  onOpen,
  onOpenMenu,
  onStart,
  onResume,
  onOpenStartMenu,
  onOpenResumeMenu,
}: {
  /** Subtasks stand under the row, so the list item does not set its height. */
  isFamily: boolean
  toggle: SubtasksToggle | null
  item: WorkItem
  closed: boolean
  isOrphan: boolean
  subtaskCount: string | null
  hasDraft: boolean
  resumeEnabled: boolean
  resumeMenuOpen: boolean
  onOpen: (ref: string) => void
  onOpenMenu: OpenCopyMenu
  onStart?: (item: WorkItem) => void
  onResume?: (item: WorkItem) => void
  onOpenStartMenu?: OpenItemMenu
  onOpenResumeMenu?: OpenResumeMenu
}): React.JSX.Element {
  const pointer = useRowPointer(item, onOpen, onOpenMenu)
  return (
    <div
      className={`${ROW_CLASS} ${isFamily ? 'min-h-10' : ''}`}
      data-testid={testIdFor.kanbanItem(item.ref)}
      {...pointer}
    >
      {toggle !== null ? (
        <button
          type="button"
          className="nk-task-fold"
          aria-expanded={toggle.isOpen}
          aria-label={`Subtasks of ${item.ref}`}
          data-subtasks-toggle
          data-testid={testIdFor.kanbanSubtasksToggle(item.ref)}
          onClick={toggle.onToggle}
        >
          <TaskIcon icon={Icon.chevronRight} size={14} />
        </button>
      ) : null}
      <ItemColumns
        item={item}
        closed={closed}
        isOrphan={isOrphan}
        subtaskCount={subtaskCount}
        hasDraft={hasDraft}
        onOpen={onOpen}
        onOpenMenu={onOpenMenu}
      />
      <PriorityCell item={item} />
      <ItemLaunchButtons
        item={item}
        resumeEnabled={resumeEnabled}
        onStart={onStart}
        onResume={onResume}
        onOpenStartMenu={onOpenStartMenu}
        onOpenResumeMenu={onOpenResumeMenu}
        resumeMenuOpen={resumeMenuOpen}
        appearance="row"
      />
    </div>
  )
}

/**
 * Quiet row of a parent that stands in another status or does not match the
 * search (NEKODE-325 rule 4). It has no `data-open-item`: the focus that comes
 * back to the task goes to its full row.
 */
function ContextRow({
  stateId,
  item,
  onOpen,
  onOpenMenu,
}: {
  stateId: string
  item: WorkItem
  onOpen: (ref: string) => void
  onOpenMenu: OpenCopyMenu
}): React.JSX.Element {
  const pointer = useRowPointer(item, onOpen, onOpenMenu)
  const handlers = identityHandlers(item, onOpen, onOpenMenu)
  return (
    <div
      className={`nk-task-context ${ROW_CLASS}`}
      style={{ minHeight: 40 }}
      data-testid={testIdFor.kanbanContextItem(stateId, item.ref)}
      {...pointer}
    >
      <button
        type="button"
        className={`nk-task-ref ${ROW_IDENTITY_CLASS} font-mono text-[12px]`}
        {...handlers}
      >
        {item.ref}
      </button>
      <div className="nk-task-main flex min-w-0 items-baseline gap-2">
        <button type="button" className={`nk-task-title ${ROW_IDENTITY_CLASS}`} {...handlers}>
          {item.title}
        </button>
        <span className="nk-task-family">
          <GroupStatusIcon group={item.stateGroup} />
          {item.stateName}
        </span>
      </div>
    </div>
  )
}

export interface KanbanListViewProps {
  /** Columns to show, already filtered by the search query. */
  columns: readonly KanbanColumn[]
  /** A search query is active: groups cannot collapse and empty groups are gone. */
  isFiltering: boolean
  collapsedStates: ReadonlySet<string>
  sortState: KanbanSortState
  /** Resume is shown only for an item the batch handoff check proved available. */
  itemResumable: (item: WorkItem) => boolean
  onToggleCollapse: (stateId: string) => void
  onOpen: (ref: string) => void
  onOpenMenu: OpenCopyMenu
  onStart?: (item: WorkItem) => void
  onResume?: (item: WorkItem) => void
  /** Present only when the host supports Start without sending. */
  onOpenStartMenu?: OpenItemMenu
  /** Present only when the host supports Resume without sending. */
  onOpenResumeMenu?: OpenResumeMenu
  /** Ref of the item whose Resume menu is open. */
  resumeMenuRef?: string | null
  /** Present only for a source with subtasks, whose tasks stand in a tree (NEKODE-325). */
  subtasks?: {
    /** Every loaded item, also those that the search or another group holds. */
    items: readonly WorkItem[]
    /** Ids of the parents whose subtasks are folded. */
    foldedIds: ReadonlySet<string>
    onToggleFold: (id: string) => void
  }
  /** The task has an unsaved edit (NEKODE-277 rule 6). */
  itemHasDraft?: (item: WorkItem) => boolean
}

export function KanbanListView({
  columns,
  isFiltering,
  collapsedStates,
  sortState,
  itemResumable,
  onToggleCollapse,
  onOpen,
  onOpenMenu,
  onStart,
  onResume,
  onOpenStartMenu,
  onOpenResumeMenu,
  resumeMenuRef = null,
  subtasks,
  itemHasDraft,
}: KanbanListViewProps): React.JSX.Element {
  const knownIds = new Set(subtasks?.items.map((item) => item.id))

  function renderNode(column: KanbanColumn, node: TaskTreeNode, nested: boolean): React.ReactNode {
    const { item, isContext } = node
    const isFamily = node.subtasks.length > 0
    const canFold = isFamily && !isContext && !isFiltering
    const isOpen = !canFold || subtasks?.foldedIds.has(item.id) !== true
    const row = isContext ? (
      <ContextRow stateId={column.stateId} item={item} onOpen={onOpen} onOpenMenu={onOpenMenu} />
    ) : (
      <WorkItemSurface
        isFamily={isFamily}
        toggle={
          canFold
            ? {
                isOpen,
                onToggle: () => {
                  subtasks?.onToggleFold(item.id)
                },
              }
            : null
        }
        item={item}
        closed={isClosedGroup(column.group)}
        isOrphan={
          subtasks !== undefined && item.parentId !== undefined && !knownIds.has(item.parentId)
        }
        subtaskCount={subtasks === undefined ? null : subtaskCountText(subtasks.items, item)}
        hasDraft={itemHasDraft?.(item) ?? false}
        resumeEnabled={itemResumable(item)}
        resumeMenuOpen={resumeMenuRef === item.ref}
        onOpen={onOpen}
        onOpenMenu={onOpenMenu}
        onStart={onStart}
        onResume={onResume}
        onOpenStartMenu={onOpenStartMenu}
        onOpenResumeMenu={onOpenResumeMenu}
      />
    )
    // The same elements with and without subtasks, so a row that gets its first
    // one keeps the focus.
    return (
      <li
        key={item.ref}
        className={`${dividerClass(nested)} ${isFamily ? 'nk-task-branch' : 'grid min-h-10 grid-cols-[minmax(0,1fr)]'}`}
      >
        {row}
        {isFamily && isOpen ? (
          <ul className="nk-task-family-list" aria-label={`Subtasks of ${item.ref}`}>
            {node.subtasks.map((child) => renderNode(column, child, true))}
          </ul>
        ) : null}
      </li>
    )
  }

  return (
    <div
      className="nk-task-groups @container flex min-w-0 flex-col gap-[14px]"
      data-testid={TEST_ID.kanbanList}
    >
      {isFiltering && columns.length === 0 ? (
        <p role="status" className="nk-task-quiet">
          No matching tasks. Clear the search to see all tasks.
        </p>
      ) : null}
      {columns.map((column) => {
        const isCollapsed = !isFiltering && collapsedStates.has(column.stateId)
        const listId = `kanban-list-items-${column.stateId}`
        const showTasks = !isCollapsed && column.items.length > 0
        const nodes = !showTasks
          ? []
          : subtasks === undefined
            ? sortWorkItems(column.items, sortState.sortBy, sortState.direction).map((item) => ({
                item,
                isContext: false,
                subtasks: [],
              }))
            : taskTree(column.items, subtasks.items, sortState)
        return (
          <section
            key={column.stateId}
            aria-label={column.name}
            className="nk-task-group flex flex-col gap-1.5"
            data-testid={testIdFor.kanbanListGroup(column.stateId)}
          >
            <button
              type="button"
              className="nk-task-group-toggle flex h-7 items-center gap-2 self-start rounded-[6px] bg-transparent pr-2 pl-1 text-ink-secondary hover:bg-button-hover hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink disabled:cursor-not-allowed disabled:opacity-50"
              aria-expanded={!isCollapsed}
              aria-controls={showTasks ? listId : undefined}
              disabled={isFiltering}
              data-group-toggle={column.stateId}
              data-testid={testIdFor.kanbanGroupToggle(column.stateId)}
              onClick={() => {
                onToggleCollapse(column.stateId)
              }}
            >
              <TaskIcon
                icon={Icon.chevronRight}
                size={12}
                strokeWidth={2.4}
                className={`nk-task-group-chevron shrink-0 text-ink-muted transition-transform duration-150${isCollapsed ? '' : ' rotate-90'}`}
              />
              <GroupStatusIcon group={column.group} />
              <span className="text-[12px] font-semibold tracking-[0.06em] uppercase">
                {column.name}
              </span>
              <span className="nk-task-group-count rounded-full bg-ink/[0.07] px-[7px] py-px font-mono text-[11px] text-ink-muted">
                {column.items.length}
              </span>
            </button>
            {showTasks ? (
              <ul
                id={listId}
                className="nk-task-list overflow-hidden rounded-[10px] border border-edge bg-ink/[0.02]"
              >
                {nodes.map((node) => renderNode(column, node, false))}
              </ul>
            ) : null}
          </section>
        )
      })}
    </div>
  )
}

/**
 * Per-project list preferences persisted in localStorage: collapsed groups and
 * the sort. `reload` reads them again for a project. Without saved groups the
 * defaults of the board apply, and a change saves the whole resulting set.
 */
export function useKanbanListPrefs(
  projectId: string,
  board: KanbanBoard,
): {
  collapsedStates: ReadonlySet<string>
  sortState: KanbanSortState
  onSortByChange: (sortBy: KanbanSortBy) => void
  onToggleSortDirection: () => void
  onToggleCollapse: (stateId: string) => void
  reload: (projectId: string) => void
} {
  const [collapsedStates, setCollapsedStates] = useState<ReadonlySet<string> | null>(() =>
    loadCollapsedStateIds(projectId),
  )
  const [sortState, setSortState] = useState<KanbanSortState>(() => loadKanbanSort(projectId))

  const reload = useCallback((nextProjectId: string) => {
    setCollapsedStates(loadCollapsedStateIds(nextProjectId))
    setSortState(loadKanbanSort(nextProjectId))
  }, [])

  const onSortByChange = useCallback(
    (nextSortBy: KanbanSortBy) => {
      setSortState((previous) => {
        const next: KanbanSortState = { ...previous, sortBy: nextSortBy }
        saveKanbanSort(projectId, next)
        return next
      })
    },
    [projectId],
  )

  const onToggleSortDirection = useCallback(() => {
    setSortState((previous) => {
      const next: KanbanSortState = {
        ...previous,
        direction: previous.direction === 'asc' ? 'desc' : 'asc',
      }
      saveKanbanSort(projectId, next)
      return next
    })
  }, [projectId])

  const onToggleCollapse = useCallback(
    (stateId: string) => {
      setCollapsedStates((previous) => {
        const next = new Set(previous ?? defaultCollapsedStateIds(board))
        if (next.has(stateId)) {
          next.delete(stateId)
        } else {
          next.add(stateId)
        }
        saveCollapsedStateIds(projectId, next)
        return next
      })
    },
    [projectId, board],
  )

  return {
    collapsedStates: collapsedStates ?? defaultCollapsedStateIds(board),
    sortState,
    onSortByChange,
    onToggleSortDirection,
    onToggleCollapse,
    reload,
  }
}
