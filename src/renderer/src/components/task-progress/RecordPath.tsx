import type React from 'react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Icon } from '../../lib/icons'
import { clampMenuPosition } from '../../lib/menu-position'
import { TaskIcon, useMidnightTasks } from '../kanban/TaskIcon'
import { inlineCodeClass } from './TaskProgressText'

/** A path an adapter may name as a file of its project. */
function isProjectPath(path: string): boolean {
  return !/^(?:[A-Za-z]:|[\\/])/.test(path) && !path.split(/[\\/]/).includes('..')
}

/** File tabs are keyed by '/'-separated paths without `.` segments. */
function filePath(path: string): string {
  return path
    .split(/[\\/]/)
    .filter((segment) => segment !== '' && segment !== '.')
    .join('/')
}

interface MenuState {
  x: number
  y: number
  byMenuKey: boolean
}

/** Path of a record that opens its file; an unsafe path is only text. */
export function RecordPath({
  path,
  onOpen,
  onNotice,
}: {
  path: string
  onOpen: (relativePath: string) => void
  onNotice: (message: string) => void
}): React.JSX.Element {
  const buttonRef = useRef<HTMLButtonElement>(null)
  const [menu, setMenu] = useState<MenuState | null>(null)
  const midnight = useMidnightTasks()
  if (!isProjectPath(path)) return <code className={inlineCodeClass}>{path}</code>

  const directory = path.slice(0, Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1)
  const copyPath = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(path)
    } catch {
      onNotice('Failed to copy the path.')
    }
  }

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        title={`Open ${path}`}
        className={`${inlineCodeClass} text-left text-ink underline decoration-dotted underline-offset-2 [overflow-wrap:anywhere] hover:bg-button-hover`}
        onClick={() => onOpen(filePath(path))}
        onContextMenu={(event) => {
          event.preventDefault()
          setMenu({ x: event.clientX, y: event.clientY, byMenuKey: false })
        }}
        onKeyDown={(event) => {
          if (event.key !== 'ContextMenu' && !(event.key === 'F10' && event.shiftKey)) return
          event.preventDefault()
          const { left, bottom } = event.currentTarget.getBoundingClientRect()
          setMenu({ x: left, y: bottom, byMenuKey: event.key === 'ContextMenu' })
        }}
      >
        {midnight ? (
          <>
            <TaskIcon icon={Icon.file} size={12} />
            <span className="nk-path-dir">{directory}</span>
            <span className="nk-path-name">{path.slice(directory.length)}</span>
          </>
        ) : (
          path
        )}
      </button>
      {menu !== null ? (
        <RecordPathMenu
          path={path}
          state={menu}
          onCopy={() => void copyPath()}
          onClose={() => {
            setMenu(null)
            buttonRef.current?.focus()
          }}
        />
      ) : null}
    </>
  )
}

/** In the body, because the panel clips its content; useTaskProgressPanel.ts leaves it alone. */
function RecordPathMenu({
  path,
  state: { x, y, byMenuKey },
  onCopy,
  onClose,
}: {
  path: string
  state: MenuState
  onCopy: () => void
  onClose: () => void
}): React.JSX.Element {
  const menuRef = useRef<HTMLDivElement>(null)
  const itemRef = useRef<HTMLButtonElement>(null)
  const menuKeyDownRef = useRef(byMenuKey)
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose
  const position = clampMenuPosition(x, y, { menuWidth: 160, menuHeight: 40 })

  useLayoutEffect(() => {
    const menu = menuRef.current
    if (menu === null) return
    const { width, height } = menu.getBoundingClientRect()
    if (width === 0 || height === 0) return
    const refined = clampMenuPosition(x, y, { menuWidth: width, menuHeight: height })
    menu.style.left = `${refined.left}px`
    menu.style.top = `${refined.top}px`
  }, [x, y])

  useEffect(() => {
    itemRef.current?.focus()
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' && event.key !== 'Tab') return
      event.preventDefault()
      event.stopPropagation()
      onCloseRef.current()
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [])

  return createPortal(
    <div
      role="menu"
      aria-label={path}
      className="no-drag fixed inset-0 z-40"
      data-task-progress-menu
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
      onKeyDown={(event) => {
        if (!event.repeat) menuKeyDownRef.current = false
      }}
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
      >
        <button
          ref={itemRef}
          type="button"
          role="menuitem"
          className="block w-full px-3 py-1.5 text-left text-xs text-ink-secondary hover:bg-highlight hover:text-ink focus-visible:bg-highlight focus-visible:text-ink"
          onClick={() => {
            onClose()
            onCopy()
          }}
        >
          Copy path
        </button>
      </div>
    </div>,
    document.body,
  )
}
