import { useRef } from 'react'
import { cn } from '../../lib/cn'
import { Icon } from '../../lib/icons'
import { TEST_ID } from '../../lib/test-ids'
import { TaskIcon } from './TaskIcon'

export function KanbanSearch({
  query,
  onQueryChange,
  compact = false,
}: {
  query: string
  onQueryChange: (query: string) => void
  /** Gives its room to a running task dictation, so the toolbar keeps its rows. */
  compact?: boolean
}): React.JSX.Element {
  const inputRef = useRef<HTMLInputElement>(null)
  return (
    <div className="nk-task-search flex h-[30px] items-center gap-2 px-2.5">
      <TaskIcon icon={Icon.search} size={14} className="shrink-0 text-ink-muted" />
      <input
        ref={inputRef}
        type="text"
        aria-label="Search titles"
        placeholder="Search titles..."
        value={query}
        onChange={(event) => onQueryChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault()
            event.stopPropagation()
            onQueryChange('')
          }
        }}
        data-testid={TEST_ID.kanbanSearchInput}
        className={cn(
          compact ? 'w-[6.5rem]' : 'w-48',
          'bg-transparent text-sm text-ink placeholder:text-ink-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink',
        )}
      />
      {query !== '' ? (
        <button
          type="button"
          aria-label="Clear search"
          className="nk-task-search-clear flex size-5 shrink-0 items-center justify-center rounded text-ink-muted hover:bg-highlight hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink"
          onClick={() => {
            onQueryChange('')
            inputRef.current?.focus()
          }}
        >
          <TaskIcon icon={Icon.close} size={14} />
        </button>
      ) : null}
    </div>
  )
}
