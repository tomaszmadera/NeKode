import { isHtmlFile } from '@shared/html-file'
import type { FileEntry, GitFileStatuses } from '@shared/ipc-contract'
import type React from 'react'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { cn } from '../../lib/cn'
import { focusAndHold } from '../../lib/focus-hold'
import { Icon } from '../../lib/icons'
import { clampMenuPosition } from '../../lib/menu-position'
import { TEST_ID, testIdFor } from '../../lib/test-ids'
import {
  buildStatusIndex,
  decorationFor,
  type GitDecoration,
  type TreeStatusIndex,
} from './git-decoration'

// Lazy file tree (spec Behaviour 5–6): directories first, then files, in
// case-insensitive alphabetical order (main pre-sorts and pre-filters the
// listings). Expanding a folder reveals its already-loaded children. The
// directory read happens once per expansion and stays cached until Refresh
// (spec Behaviour 25).
// Each entry also carries its Git status as a text color plus a letter badge
// (spec Behaviour 16-18, NEKODE-31), aggregated up to folders whether or not
// they are expanded.
// The tree is one Tab stop walked with the arrow keys (spec Behaviour 32-34).

interface FileTreeProps {
  /** Loaded children by directory relative path ('' = project root). */
  childrenByPath: Record<string, FileEntry[]>
  expandedPaths: ReadonlySet<string>
  selectedPath: string | null
  /** Per-path Git status decoration; empty means no decoration at all. */
  statuses: GitFileStatuses
  /** Row that had focus last in this project, for the first Tab into the tree. */
  lastRow: string | null
  onRowFocus: (relativePath: string) => void
  /** Takes focus when the last entry is deleted. */
  emptyFocusRef: React.RefObject<HTMLElement | null>
  onToggleDirectory: (relativePath: string) => void
  onSelectFile: (relativePath: string) => void
  onShowInFolder: (relativePath: string) => void
  onOpenInWindow: (relativePath: string) => void
  onCopyPath: (relativePath: string) => void
  onCopyRelativePath: (relativePath: string) => void
  onTrash: (relativePath: string) => void
}

interface FileTreeLevelProps {
  childrenByPath: Record<string, FileEntry[]>
  expandedPaths: ReadonlySet<string>
  selectedPath: string | null
  /** Status lookups, precomputed once for the whole tree. */
  statusIndex: TreeStatusIndex
  onToggleDirectory: (relativePath: string) => void
  onSelectFile: (relativePath: string) => void
  /** Focus, keyboard and context menu of a row. */
  rowProps: (entry: FileEntry) => FileTreeRowProps
}

interface FileTreeRowProps {
  tabIndex: 0 | -1
  'data-entry': string
  onFocus: () => void
  onContextMenu: (event: React.MouseEvent<HTMLElement>) => void
  onKeyDown: (event: React.KeyboardEvent<HTMLElement>) => void
}

interface FileTreeMenuState {
  relativePath: string
  name: string
  kind: FileEntry['kind']
  x: number
  y: number
  /** Opened with the Menu key, whose release still sends a contextmenu event. */
  byMenuKey: boolean
}

function parentPathOf(relativePath: string): string {
  return relativePath.slice(0, Math.max(relativePath.lastIndexOf('/'), 0))
}

/** Rows on screen from top to bottom. */
function visibleRows(
  childrenByPath: Record<string, FileEntry[]>,
  expandedPaths: ReadonlySet<string>,
  parentPath = '',
): string[] {
  return (childrenByPath[parentPath] ?? []).flatMap(({ relativePath, kind }) =>
    kind === 'directory' && expandedPaths.has(relativePath)
      ? [relativePath, ...visibleRows(childrenByPath, expandedPaths, relativePath)]
      : [relativePath],
  )
}

/** The Tab stop: the last row, the nearest folder that hides it, the selected file or the first row. */
function resolveTabStop(
  rows: string[],
  lastRow: string | null,
  selectedPath: string | null,
): string | null {
  const visible = new Set(rows)
  for (let path = lastRow ?? ''; path !== ''; path = parentPathOf(path)) {
    if (visible.has(path)) return path
  }
  return selectedPath !== null && visible.has(selectedPath) ? selectedPath : (rows[0] ?? null)
}

export function FileTree({
  childrenByPath,
  expandedPaths,
  selectedPath,
  statuses,
  lastRow: initialLastRow,
  onRowFocus,
  emptyFocusRef,
  onToggleDirectory,
  onSelectFile,
  onShowInFolder,
  onOpenInWindow,
  onCopyPath,
  onCopyRelativePath,
  onTrash,
}: FileTreeProps): React.JSX.Element {
  // One index per status map: the folder aggregates are precomputed, so a
  // deep or widely expanded tree stays linear to render.
  const statusIndex = useMemo(() => buildStatusIndex(statuses), [statuses])
  const [menu, setMenu] = useState<FileTreeMenuState | null>(null)
  const treeRef = useRef<HTMLDivElement>(null)
  const [lastRow, setLastRow] = useState(initialLastRow)
  const rows = useMemo(
    () => visibleRows(childrenByPath, expandedPaths),
    [childrenByPath, expandedPaths],
  )
  const tabStop = resolveTabStop(rows, lastRow, selectedPath)
  const releaseFocusRef = useRef<(() => void) | null>(null)
  useEffect(() => () => releaseFocusRef.current?.(), [])

  function rowElement(relativePath: string): HTMLElement | undefined {
    const elements = treeRef.current?.querySelectorAll<HTMLElement>('[data-entry]') ?? []
    return Array.from(elements).find((element) => element.dataset.entry === relativePath)
  }

  /** Closing the tab of a deleted file can open a terminal, which takes focus. */
  function holdFocus(element: HTMLElement | null | undefined): void {
    releaseFocusRef.current?.()
    releaseFocusRef.current = element ? focusAndHold(element) : null
  }

  // The focused row is gone (spec Behaviour 34): React removes it without a
  // blur, so the document has no focused element unless the user moved on.
  const previousRowsRef = useRef(rows)
  useLayoutEffect(() => {
    const previous = previousRowsRef.current
    previousRowsRef.current = rows
    if (previous === rows || lastRow === null || rows.includes(lastRow)) return
    const index = previous.indexOf(lastRow)
    if (index === -1 || (document.activeElement ?? document.body) !== document.body) return
    const remaining = new Set(rows)
    const next = previous.slice(index).find((path) => remaining.has(path)) ?? rows.at(-1)
    holdFocus(next === undefined ? emptyFocusRef.current : rowElement(next))
  })

  function closeMenu(): void {
    setMenu(null)
    if (menu === null) return
    // A Refresh can remove the row while its menu is open.
    const row = rowElement(menu.relativePath) ?? (tabStop === null ? null : rowElement(tabStop))
    ;(row ?? emptyFocusRef.current)?.focus()
  }
  const closeMenuRef = useRef(closeMenu)
  closeMenuRef.current = closeMenu

  useEffect(() => {
    if (menu === null) {
      return
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault()
        closeMenuRef.current()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [menu])

  function openContextMenu(entry: FileEntry, x: number, y: number, byMenuKey = false): void {
    const { relativePath, name, kind } = entry
    setMenu({ relativePath, name, kind, x, y, byMenuKey })
  }

  // Arrow keys (spec Behaviour 33). The Delete key is left out on purpose: an
  // entry is deleted only from its menu.
  function moveFrom(entry: FileEntry, key: string): boolean {
    const path = entry.relativePath
    const index = rows.indexOf(path)
    const isDirectory = entry.kind === 'directory'
    const isExpanded = isDirectory && expandedPaths.has(path)
    let target: string | undefined
    if (key === 'ArrowDown') target = rows[index + 1]
    else if (key === 'ArrowUp') target = rows[index - 1]
    else if (key === 'Home') target = rows[0]
    else if (key === 'End') target = rows.at(-1)
    else if (key === 'ArrowRight') {
      if (isExpanded) target = childrenByPath[path]?.[0]?.relativePath
      else if (isDirectory) onToggleDirectory(path)
    } else if (key === 'ArrowLeft') {
      if (isExpanded) onToggleDirectory(path)
      else target = parentPathOf(path)
    } else return false
    if (target) rowElement(target)?.focus()
    return true
  }

  const rowProps = (entry: FileEntry): FileTreeRowProps => ({
    tabIndex: entry.relativePath === tabStop ? 0 : -1,
    'data-entry': entry.relativePath,
    onFocus: () => {
      setLastRow(entry.relativePath)
      onRowFocus(entry.relativePath)
    },
    onContextMenu: (event) => {
      event.preventDefault()
      openContextMenu(entry, event.clientX, event.clientY)
    },
    onKeyDown: (event) => {
      if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) {
        event.preventDefault()
        const rect = event.currentTarget.getBoundingClientRect()
        openContextMenu(entry, rect.left, rect.bottom, event.key === 'ContextMenu')
        return
      }
      if (event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return
      if (moveFrom(entry, event.key)) event.preventDefault()
    },
  })

  return (
    <div ref={treeRef}>
      <FileTreeLevel
        parentPath=""
        depth={0}
        childrenByPath={childrenByPath}
        expandedPaths={expandedPaths}
        selectedPath={selectedPath}
        statusIndex={statusIndex}
        onToggleDirectory={onToggleDirectory}
        onSelectFile={onSelectFile}
        rowProps={rowProps}
      />
      {menu !== null ? (
        <FileTreeContextMenu
          state={menu}
          onClose={closeMenu}
          onShowInFolder={onShowInFolder}
          onOpenInWindow={onOpenInWindow}
          onCopyPath={onCopyPath}
          onCopyRelativePath={onCopyRelativePath}
          onTrash={(relativePath) => {
            // The row keeps focus until it is gone, also when Delete fails.
            holdFocus(rowElement(relativePath))
            onTrash(relativePath)
          }}
        />
      ) : null}
    </div>
  )
}

/**
 * The letter badge beside an entry name. It carries the status without color
 * (design system §25) and the screen-reader word puts the status into the
 * entry's accessible name.
 */
function GitStatusBadge({
  decoration,
}: {
  decoration: GitDecoration | null
}): React.JSX.Element | null {
  if (decoration === null) {
    return null
  }
  return (
    <>
      <span
        aria-hidden="true"
        data-testid={TEST_ID.fileTreeGitBadge}
        className={cn(
          'nk-file-tree-badge ml-auto shrink-0 pl-1 font-mono text-[10px] leading-none',
          decoration.className,
        )}
      >
        {decoration.letter}
      </span>
      <span className="sr-only">{decoration.word}</span>
    </>
  )
}

function FileTreeLevel({
  parentPath,
  depth,
  childrenByPath,
  expandedPaths,
  selectedPath,
  statusIndex,
  onToggleDirectory,
  onSelectFile,
  rowProps,
}: FileTreeLevelProps & { parentPath: string; depth: number }): React.JSX.Element {
  const entries = childrenByPath[parentPath] ?? []
  return (
    <ul>
      {entries.map((entry) => {
        const isSelected = entry.relativePath === selectedPath
        if (entry.kind === 'directory') {
          const isExpanded = expandedPaths.has(entry.relativePath)
          const decoration = decorationFor(statusIndex.directory(entry.relativePath))
          return (
            <li key={entry.relativePath}>
              <button
                type="button"
                className="nk-file-tree-row flex w-full items-center gap-1.5 truncate rounded px-1.5 py-1 text-left text-xs text-ink-secondary transition-colors duration-fast hover:bg-[#232C41] hover:text-ink"
                style={{ paddingLeft: 8 + depth * 12 }}
                data-testid={testIdFor.fileEntry(entry.relativePath)}
                data-kind="directory"
                data-git-status={decoration?.word}
                aria-expanded={isExpanded}
                onClick={() => onToggleDirectory(entry.relativePath)}
                {...rowProps(entry)}
              >
                <span
                  aria-hidden="true"
                  className={cn(
                    'flex shrink-0 text-ink-muted transition-transform duration-150',
                    isExpanded && 'rotate-90',
                  )}
                >
                  <Icon.chevronRight size={12} />
                </span>
                <span aria-hidden="true" className="flex shrink-0 text-ink-muted">
                  {isExpanded ? <Icon.directory size={14} /> : <Icon.projects size={14} />}
                </span>
                <span className={cn('min-w-0 flex-1 truncate font-mono', decoration?.className)}>
                  {entry.name}
                </span>
                <GitStatusBadge decoration={decoration} />
              </button>
              {isExpanded ? (
                <FileTreeLevel
                  parentPath={entry.relativePath}
                  depth={depth + 1}
                  childrenByPath={childrenByPath}
                  expandedPaths={expandedPaths}
                  selectedPath={selectedPath}
                  statusIndex={statusIndex}
                  onToggleDirectory={onToggleDirectory}
                  onSelectFile={onSelectFile}
                  rowProps={rowProps}
                />
              ) : null}
            </li>
          )
        }
        const decoration = decorationFor(statusIndex.file(entry.relativePath))
        return (
          <li key={entry.relativePath}>
            <button
              type="button"
              className={cn(
                'nk-file-tree-row flex w-full items-center gap-1.5 truncate rounded px-1.5 py-1 text-left text-xs transition-colors duration-fast',
                isSelected
                  ? 'bg-[#262B3F] text-white'
                  : 'text-ink-secondary hover:bg-[#232C41] hover:text-ink',
              )}
              style={{ paddingLeft: 8 + depth * 12 }}
              data-testid={testIdFor.fileEntry(entry.relativePath)}
              data-kind="file"
              data-selected={isSelected ? 'true' : 'false'}
              data-git-status={decoration?.word}
              onClick={() => onSelectFile(entry.relativePath)}
              {...rowProps(entry)}
            >
              <span aria-hidden="true" className="w-3 shrink-0" />
              <span aria-hidden="true" className="flex shrink-0 text-ink-muted">
                <Icon.file size={14} />
              </span>
              <span className={cn('min-w-0 flex-1 truncate font-mono', decoration?.className)}>
                {entry.name}
              </span>
              <GitStatusBadge decoration={decoration} />
            </button>
          </li>
        )
      })}
    </ul>
  )
}

function FileTreeContextMenu({
  state,
  onClose,
  onShowInFolder,
  onOpenInWindow,
  onCopyPath,
  onCopyRelativePath,
  onTrash,
}: {
  state: FileTreeMenuState
  onClose: () => void
  onShowInFolder: (relativePath: string) => void
  onOpenInWindow: (relativePath: string) => void
  onCopyPath: (relativePath: string) => void
  onCopyRelativePath: (relativePath: string) => void
  onTrash: (relativePath: string) => void
}): React.JSX.Element {
  const menuRef = useRef<HTMLDivElement>(null)
  const position = clampMenuPosition(state.x, state.y, { menuWidth: 180, menuHeight: 190 })

  useLayoutEffect(() => {
    const menu = menuRef.current
    if (!menu) return
    const rect = menu.getBoundingClientRect()
    if (rect.width > 0 && rect.height > 0) {
      const refined = clampMenuPosition(state.x, state.y, {
        menuWidth: rect.width,
        menuHeight: rect.height,
      })
      menu.style.left = `${refined.left}px`
      menu.style.top = `${refined.top}px`
    }
  }, [state.x, state.y])

  // Keyboard use of the menu (spec Behaviour 35).
  const menuKeyDownRef = useRef(state.byMenuKey)
  const items = (): HTMLElement[] =>
    Array.from(menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])
  useEffect(() => {
    menuRef.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus()
  }, [])

  function onMenuKeyDown(event: React.KeyboardEvent): void {
    if (!event.repeat) menuKeyDownRef.current = false
    if (event.key === 'Escape' || event.key === 'Tab') {
      event.preventDefault()
      onClose()
      return
    }
    const all = items()
    const index = all.indexOf(document.activeElement as HTMLElement)
    const target = {
      ArrowDown: all[(index + 1) % all.length],
      ArrowUp: all[(Math.max(index, 0) - 1 + all.length) % all.length],
      Home: all[0],
      End: all.at(-1),
    }[event.key]
    if (target === undefined) return
    event.preventDefault()
    target.focus()
  }

  function run(action: (relativePath: string) => void): void {
    onClose()
    action(state.relativePath)
  }

  return createPortal(
    <div
      role="menu"
      aria-label={state.name}
      className="fixed inset-0 z-40"
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          onClose()
        }
      }}
      onKeyDown={onMenuKeyDown}
      onPointerDown={() => {
        menuKeyDownRef.current = false
      }}
      onContextMenu={(event) => {
        event.preventDefault()
        // Windows sends this event when the Menu key that opened the menu goes up.
        if (menuKeyDownRef.current) menuKeyDownRef.current = false
        else onClose()
      }}
    >
      <div
        ref={menuRef}
        className="absolute min-w-40 rounded-md border border-edge bg-panel py-1 shadow-lg"
        style={position}
        data-testid={TEST_ID.fileTreeContextMenu}
      >
        {state.kind === 'file' ? (
          <button
            type="button"
            role="menuitem"
            className="block w-full px-3 py-1.5 text-left text-xs text-ink-secondary hover:bg-highlight hover:text-ink focus-visible:bg-highlight focus-visible:text-ink whitespace-nowrap"
            data-testid={TEST_ID.fileTreeOpenInWindow}
            onClick={() => run(onOpenInWindow)}
          >
            {isHtmlFile(state.relativePath) ? 'Open HTML preview' : 'Open in new window'}
          </button>
        ) : null}
        <button
          type="button"
          role="menuitem"
          className="block w-full px-3 py-1.5 text-left text-xs text-ink-secondary hover:bg-highlight hover:text-ink focus-visible:bg-highlight focus-visible:text-ink whitespace-nowrap"
          data-testid={TEST_ID.fileTreeShowInFolder}
          onClick={() => run(onShowInFolder)}
        >
          Show in file explorer
        </button>
        <hr className="my-1 border-edge" />
        <button
          type="button"
          role="menuitem"
          className="block w-full px-3 py-1.5 text-left text-xs text-ink-secondary hover:bg-highlight hover:text-ink focus-visible:bg-highlight focus-visible:text-ink whitespace-nowrap"
          data-testid={TEST_ID.fileTreeCopyRelativePath}
          onClick={() => run(onCopyRelativePath)}
        >
          Copy relative path
        </button>
        <button
          type="button"
          role="menuitem"
          className="block w-full px-3 py-1.5 text-left text-xs text-ink-secondary hover:bg-highlight hover:text-ink focus-visible:bg-highlight focus-visible:text-ink whitespace-nowrap"
          data-testid={TEST_ID.fileTreeCopyAbsolutePath}
          onClick={() => run(onCopyPath)}
        >
          Copy absolute path
        </button>
        <hr className="my-1 border-edge" />
        <button
          type="button"
          role="menuitem"
          className="block w-full px-3 py-1.5 text-left text-xs text-error hover:bg-error/10 focus-visible:bg-error/10 whitespace-nowrap"
          data-testid={TEST_ID.fileTreeTrash}
          onClick={() => run(onTrash)}
        >
          Delete
        </button>
      </div>
    </div>,
    document.body,
  )
}
