import type React from 'react'
import { Fragment } from 'react'
import { cn } from '../../lib/cn'
import { Icon } from '../../lib/icons'
import { TEST_ID } from '../../lib/test-ids'
import type { FileViewMode } from './markdown-path'
import './file-view.css'

const VIEWS = {
  code: { label: 'Code', icon: Icon.code, testId: TEST_ID.fileMarkdownCode },
  preview: { label: 'Preview', icon: Icon.preview, testId: TEST_ID.fileMarkdownPreview },
  changes: { label: 'Changes', icon: Icon.changes, testId: TEST_ID.fileViewChanges },
} as const

/** `Changes, N added, M removed`, with only the parts above zero. */
function changesName({ added, removed }: { added: number; removed: number }): string {
  return [
    'Changes',
    ...(added > 0 ? [`${added} added`] : []),
    ...(removed > 0 ? [`${removed} removed`] : []),
  ].join(', ')
}

// Views of a file, shared by the main window action bar and the file preview
// window title strip: Code, Preview of a Markdown file, and Changes of a file
// that differs from the last commit (project-files-view spec Behaviour 26).
export function FileViewSwitch({
  mode,
  onChange,
  preview = true,
  changes = null,
  className,
}: {
  mode: FileViewMode
  onChange: (mode: FileViewMode) => void
  preview?: boolean
  changes?: { added: number; removed: number } | null
  className?: string
}): React.JSX.Element {
  const views: FileViewMode[] = [
    'code',
    ...(preview ? (['preview'] as const) : []),
    ...(changes !== null ? (['changes'] as const) : []),
  ]
  return (
    <fieldset className={cn('nk-btn-group nk-file-views max-w-full shrink-0 flex-wrap', className)}>
      <legend className="sr-only">File view</legend>
      {views.map((view, index) => {
        const { label, icon: ViewIcon, testId } = VIEWS[view]
        const counts = view === 'changes' ? changes : null
        return (
          <Fragment key={view}>
            {index > 0 ? <span aria-hidden="true" className="h-4 w-px bg-edge" /> : null}
            <button
              type="button"
              className={cn('nk-tb', mode === view && 'active')}
              aria-pressed={mode === view}
              data-file-view={view}
              aria-label={counts === null ? undefined : changesName(counts)}
              title={counts === null ? undefined : 'Compare with the last commit'}
              data-testid={testId}
              onClick={() => {
                onChange(view)
              }}
            >
              <ViewIcon
                size={15}
                aria-hidden
                className={mode === view ? 'text-ink' : 'text-ink-secondary'}
              />
              {label}
              {counts !== null ? (
                <span className="flex gap-1.5 font-mono text-xs [@media(max-width:640px)]:hidden">
                  {counts.added > 0 ? (
                    <span className="nk-change-count-added">+{counts.added}</span>
                  ) : null}
                  {counts.removed > 0 ? (
                    <span className="nk-change-count-removed">-{counts.removed}</span>
                  ) : null}
                </span>
              ) : null}
            </button>
          </Fragment>
        )
      })}
    </fieldset>
  )
}
