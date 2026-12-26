import type { ActionControl, ActionExecution } from '@shared/ipc-contract'
import type React from 'react'
import { Icon } from '../../lib/icons'

interface Props {
  /** `More actions`, or the name of a group. */
  name: string
  title: string
  testId: string
  /** Every action in the menu; their running and failed states mark the trigger. */
  actions: readonly ActionControl[]
  statusOf: (action: ActionControl) => ActionExecution['status']
  open: boolean
  /** The trigger of `More actions` shows dots instead of its name. */
  more?: boolean
  onToggle: (trigger: HTMLButtonElement) => void
}

/**
 * Button that opens a menu of actions. It shows a green dot while one of them
 * runs and a warning mark after a failure, and its accessible name lists them
 * (action-groups spec Behaviour 9, action-bar-layout Behaviour 10).
 */
export function ActionMenuTrigger({
  name,
  title,
  testId,
  actions,
  statusOf,
  open,
  more = false,
  onToggle,
}: Props): React.JSX.Element {
  const running = actions.filter((action) => statusOf(action) === 'running')
  const failed = actions.filter((action) => statusOf(action) === 'failed')
  return (
    <button
      type="button"
      title={title}
      aria-label={[
        name,
        ...running.map((action) => `${action.title} running`),
        ...failed.map((action) => `${action.title} failed`),
      ].join(', ')}
      aria-haspopup="menu"
      aria-expanded={open}
      data-running={running.length > 0 ? 'true' : 'false'}
      data-failed={failed.length > 0 ? 'true' : 'false'}
      data-more-trigger={more ? '' : undefined}
      data-testid={testId}
      className={more ? 'nk-tb !px-2' : 'nk-tb'}
      onClick={(event) => onToggle(event.currentTarget)}
    >
      {running.length > 0 ? (
        <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-success" />
      ) : null}
      {failed.length > 0 ? (
        <Icon.warning size={13} aria-hidden className="shrink-0 text-error" />
      ) : null}
      {more ? (
        <Icon.more size={15} aria-hidden className="text-ink-secondary" />
      ) : (
        <>
          <span className="nk-action-name">{name}</span>
          <Icon.chevronDown size={13} aria-hidden className="shrink-0 text-ink-secondary" />
        </>
      )}
    </button>
  )
}
