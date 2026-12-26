import type { ActionControl, ActionExecution } from '@shared/ipc-contract'
import type React from 'react'
import { Fragment, useEffect, useLayoutEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import { cn } from '../../lib/cn'
import type { LucideIcon } from '../../lib/icons'
import { clampMenuPosition } from '../../lib/menu-position'
import { testIdFor } from '../../lib/test-ids'
import { ActionGlyph } from './ActionGlyph'

/** One block of the menu; blocks are divided by a line. */
export interface ActionMenuSection {
  /** Group name above the actions, or null for actions outside a group. */
  title: string | null
  actions: ActionControl[]
}

/** A terminal command in front of the actions (Copy and Paste in `More actions`). */
export interface ActionMenuTool {
  label: string
  icon: LucideIcon
  disabled: boolean
  onSelect: () => void
}

interface Props {
  /** Accessible name of the menu. */
  label: string
  testId: string
  x: number
  y: number
  tools?: ActionMenuTool[]
  sections: ActionMenuSection[]
  statusOf: (action: ActionControl) => ActionExecution['status']
  /** An action the host cannot run now: it runs already, or has no terminal. */
  disabledOf: (action: ActionControl) => boolean
  /** Tooltip: the reason of the state, the command and the last run. */
  detailsOf: (action: ActionControl) => string
  /** Runs one member. The caller closes the menu before executing. */
  onSelect: (action: ActionControl) => void
  /** Copy-command menu for one member, at the pointer or keyboard anchor. */
  onCopy: (action: ActionControl, x: number, y: number) => void
  onClose: () => void
}

/** Longer names can be cut, so the tooltip shows them in full (action-bar-layout Behaviour 12). */
export const NAME_FITS = 24

const ITEM_CLASS =
  'flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs whitespace-nowrap enabled:hover:bg-highlight enabled:hover:text-ink'

/**
 * Menu of one action group (action-groups spec Behaviour 7-10) or of `More
 * actions` (action-bar-layout Behaviour 9). Actions keep their own run state,
 * confirmation, and copy-command menu. Closes on Escape, Tab, backdrop click,
 * item selection, and a right click outside; the menu is capped to the viewport
 * height and scrolls.
 */
export function ActionGroupMenu({
  label,
  testId,
  x,
  y,
  tools = [],
  sections,
  statusOf,
  disabledOf,
  detailsOf,
  onSelect,
  onCopy,
  onClose,
}: Props): React.JSX.Element {
  const menuRef = useRef<HTMLDivElement | null>(null)
  const itemCount = sections.reduce((count, { actions }) => count + actions.length, tools.length)
  const position = clampMenuPosition(x, y, { menuWidth: 220, menuHeight: 34 * itemCount + 12 })

  const enabledItems = (): HTMLElement[] =>
    Array.from(
      menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]:not(:disabled)') ?? [],
    )

  useEffect(() => {
    menuRef.current?.querySelector<HTMLElement>('[role="menuitem"]:not(:disabled)')?.focus()
  }, [])

  const moveFocus = (event: React.KeyboardEvent): void => {
    if (event.key === 'Tab') {
      event.preventDefault()
      onClose()
      return
    }
    const items = enabledItems()
    const index = items.indexOf(document.activeElement as HTMLElement)
    const target =
      event.key === 'ArrowDown'
        ? (items[index + 1] ?? items[0])
        : event.key === 'ArrowUp'
          ? (items[index - 1] ?? items.at(-1))
          : event.key === 'Home'
            ? items[0]
            : event.key === 'End'
              ? items.at(-1)
              : undefined
    if (target === undefined) return
    event.preventDefault()
    target.focus()
  }

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      onClose()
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

  const renderAction = (action: ActionControl): React.JSX.Element => {
    const status = statusOf(action)
    const isRunning = status === 'running'
    const isFailed = status === 'failed'
    return (
      <button
        key={action.id}
        type="button"
        role="menuitem"
        disabled={disabledOf(action)}
        title={detailsOf(action)}
        data-status={status}
        data-testid={testIdFor.actionButton(action.id)}
        className={cn(
          ITEM_CLASS,
          isFailed ? 'text-error' : isRunning ? 'text-info' : 'text-ink-secondary',
        )}
        onClick={() => onSelect(action)}
        onContextMenu={(event) => {
          event.preventDefault()
          event.stopPropagation()
          onCopy(action, event.clientX, event.clientY)
        }}
        onKeyDown={(event) => {
          if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) {
            event.preventDefault()
            const rect = event.currentTarget.getBoundingClientRect()
            onCopy(action, rect.left, rect.bottom)
          }
        }}
      >
        <span className="flex w-4 shrink-0 items-center justify-center">
          <ActionGlyph action={action} status={status} size={14} />
        </span>
        <span className="min-w-0 flex-1 truncate">{action.title}</span>
        {isRunning || isFailed ? (
          <span className={cn('shrink-0 pl-4 text-[11px]', isRunning && 'text-success')}>
            {isRunning ? 'Running' : 'Failed'}
          </span>
        ) : null}
      </button>
    )
  }

  return createPortal(
    <div
      role="menu"
      aria-label={label}
      className="no-drag fixed inset-0 z-40"
      data-testid={testId}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
      onKeyDown={(event) => {
        moveFocus(event)
      }}
      onContextMenu={(event) => {
        event.preventDefault()
        onClose()
      }}
    >
      <div
        ref={menuRef}
        className="absolute max-h-[60vh] min-w-40 max-w-80 overflow-y-auto rounded-md border border-edge bg-panel py-1 shadow-lg"
        style={{ left: position.left, top: position.top }}
      >
        {tools.map((tool) => (
          <button
            key={tool.label}
            type="button"
            role="menuitem"
            disabled={tool.disabled}
            className={cn(ITEM_CLASS, 'text-ink-secondary disabled:text-ink-disabled')}
            onClick={tool.onSelect}
          >
            <span className="flex w-4 shrink-0 items-center justify-center">
              <tool.icon size={14} aria-hidden />
            </span>
            {tool.label}
          </button>
        ))}
        {sections.map(({ title, actions }, index) => (
          <Fragment key={title ?? `actions:${actions[0]?.id}`}>
            {index > 0 || tools.length > 0 ? <hr className="my-1 border-edge" /> : null}
            {title === null ? (
              actions.map(renderAction)
            ) : (
              // biome-ignore lint/a11y/useSemanticElements: a fieldset is not allowed inside a menu.
              <div role="group" aria-label={title}>
                <p
                  aria-hidden="true"
                  title={title.length > NAME_FITS ? title : undefined}
                  className="truncate px-3 pt-1 pb-0.5 text-[11px] font-semibold text-ink-secondary"
                >
                  {title}
                </p>
                {actions.map(renderAction)}
              </div>
            )}
          </Fragment>
        ))}
      </div>
    </div>,
    document.body,
  )
}
