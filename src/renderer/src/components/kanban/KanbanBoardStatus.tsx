import type React from 'react'
import { Icon } from '../../lib/icons'
import { TEST_ID } from '../../lib/test-ids'
import type { KanbanBoardPhase } from './kanban-board-logic'
import { LoadingTasks, UseLocalTaskListButton } from './ProjectHomeWelcome'
import { TaskIcon } from './TaskIcon'

// Inline board states beneath the header, centred in the board with their
// button (NEKODE-277 rule 9): loading, not-configured with Configure (Project
// Settings on its Tasks section), the typed load error with `Try again`, the
// settings button for an unavailable plugin, `Use a local task list` for a
// missing `local-file` task file, and the empty board. Ready shows only the
// error of a failed refresh, over the kept tasks.

const BUTTON_CLASS =
  'nk-task-button nk-task-button-outline h-control rounded-md bg-button px-4 text-ink hover:bg-button-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink disabled:opacity-50'
/** Auto margins centre the state; when the page scrolls it starts under the toolbar. */
const STATE_CLASS =
  'nk-task-state m-auto flex max-w-[65ch] flex-col items-center gap-2 px-4 py-10 text-center text-[12.6px] text-ink-secondary'

export interface KanbanBoardStatusProps {
  phase: KanbanBoardPhase
  /** Typed message of the last failed load; also shown over a kept snapshot. */
  error: string | null
  /** The last load failed because the local task file is missing. */
  sourceMissing: boolean
  /** The last load failed because the plugin of the source does not run. */
  pluginUnavailable: boolean
  /** New task is offered: the board has a status for it. */
  canAddTask: boolean
  onRetry: () => void
  onConfigure: () => void
  onUseLocalTaskList?: () => Promise<void>
}

export function KanbanBoardStatus({
  phase,
  error,
  sourceMissing,
  pluginUnavailable,
  canAddTask,
  onRetry,
  onConfigure,
  onUseLocalTaskList,
}: KanbanBoardStatusProps): React.JSX.Element | null {
  const retry = (
    <button
      type="button"
      className={BUTTON_CLASS}
      data-testid={TEST_ID.kanbanBoardRetry}
      onClick={onRetry}
    >
      Try again
    </button>
  )
  if (phase === 'loading') return <LoadingTasks testId={TEST_ID.kanbanBoardLoading} />
  if (phase === 'not-configured') {
    return (
      <section className={STATE_CLASS} data-testid={TEST_ID.kanbanBoardUnconfigured}>
        <p>
          No task source is configured for this project. Connect one in Project Settings to see its
          tasks.
        </p>
        <button
          type="button"
          className={`${BUTTON_CLASS} mt-2`}
          data-testid={TEST_ID.kanbanBoardConfigure}
          onClick={onConfigure}
        >
          Configure
        </button>
      </section>
    )
  }
  if (phase === 'error') {
    return (
      <section className={STATE_CLASS}>
        <h2 className="nk-task-state-title flex items-center gap-2 text-[14.7px] font-semibold text-error">
          <TaskIcon icon={Icon.fail} size={16} className="shrink-0" />
          Tasks could not be loaded
        </h2>
        <p role="alert" className="break-words" data-testid={TEST_ID.kanbanBoardError}>
          {error}
        </p>
        <div className="nk-task-state-actions mt-2 flex flex-wrap justify-center gap-2">
          {pluginUnavailable ? (
            <button
              type="button"
              className={BUTTON_CLASS}
              data-testid={TEST_ID.kanbanBoardConfigure}
              onClick={onConfigure}
            >
              Open Work items settings
            </button>
          ) : null}
          {retry}
        </div>
        {sourceMissing && onUseLocalTaskList !== undefined ? (
          <UseLocalTaskListButton
            onUse={onUseLocalTaskList}
            testId={TEST_ID.kanbanBoardUseLocal}
            errorTestId={TEST_ID.projectHomeUseLocalError}
            className={BUTTON_CLASS}
          />
        ) : null}
      </section>
    )
  }
  return (
    <>
      {error !== null ? (
        <div className="nk-task-notices mb-3 flex shrink-0 flex-wrap items-center gap-3">
          <p
            role="alert"
            className="min-w-0 text-[12.6px] break-words text-error"
            data-testid={TEST_ID.kanbanBoardError}
          >
            {error}
          </p>
          {retry}
        </div>
      ) : null}
      {phase === 'empty' ? (
        <section className={STATE_CLASS} data-testid={TEST_ID.kanbanBoardEmpty}>
          <h2 className="nk-task-state-title text-[14.7px] font-semibold text-ink">No tasks yet</h2>
          <p>
            {canAddTask
              ? 'Click New task to add the first task of this project.'
              : 'Tasks added to this project will appear here.'}
          </p>
        </section>
      ) : null}
    </>
  )
}
