import type React from 'react'
import { useMemo } from 'react'
import { type FileChanges, type GutterMark, gutterMarks } from './file-changes'
import { type EditorDecoration, MonacoPreview } from './MonacoPreview'

// Code of a file with its Git marks (spec Behaviour 27): a bar for an added or
// a modified line and a wedge where lines were removed. The marks are a mouse
// shortcut to the Changes view.

const REMOVED_CLASS = 'nk-git-mark-removed'

const NO_MARKS: ReadonlyMap<number, GutterMark> = new Map()

function markDecorations(marks: ReadonlyMap<number, GutterMark>): EditorDecoration[] {
  return [...marks].map(([line, { kind }]) => ({
    range: { startLineNumber: line, startColumn: 1, endLineNumber: line, endColumn: 1 },
    options: {
      lineNumberClassName: 'nk-git-marked-number',
      linesDecorationsTooltip: `Lines ${kind}. Click to see the change.`,
      // The bar follows every row of a wrapped line, the wedge only its top edge.
      ...(kind === 'removed'
        ? { firstLineDecorationClassName: `nk-git-mark ${REMOVED_CLASS}` }
        : { linesDecorationsClassName: `nk-git-mark nk-git-mark-${kind}` }),
    },
  }))
}

export function CodeView({
  content,
  language,
  midnight,
  changes,
  wrap,
  startAtTop,
  onStartShown,
  position,
  onPositionShown,
  onOpenChange,
}: {
  content: string
  language: string | null
  midnight: boolean
  changes: FileChanges | null
  wrap: boolean
  /** Goes to line 1 with the keyboard focus, also in an open, scrolled editor. */
  startAtTop: boolean
  onStartShown?: () => void
  position?: SourcePosition | null
  onPositionShown?: () => void
  onOpenChange: (change: number) => void
}): React.JSX.Element {
  const marks = useMemo(() => (changes === null ? NO_MARKS : gutterMarks(changes.rows)), [changes])
  const decorations = useMemo(() => markDecorations(marks), [marks])

  const handleGutterClick = (line: number, element: Element | null): void => {
    // Half of the wedge lies over the line above the one it marks.
    const wedge = element?.classList.contains(REMOVED_CLASS) ? marks.get(line + 1) : undefined
    const mark = marks.get(line) ?? wedge
    if (mark !== undefined) onOpenChange(mark.change)
  }

  return (
    <MonacoPreview
      content={content}
      language={language}
      midnight={midnight}
      wrap={wrap}
      decorations={decorations}
      startLine={startAtTop ? 1 : null}
      onStartShown={onStartShown}
      position={position}
      onPositionShown={onPositionShown}
      onGutterClick={handleGutterClick}
    />
  )
}

import type { SourcePosition } from '@shared/terminal-file-link'
