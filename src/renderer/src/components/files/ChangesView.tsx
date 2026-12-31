import type React from 'react'
import { useCallback, useMemo, useState } from 'react'
import { type ChangeRow, type FileChanges, foldedRows } from './file-changes'
import { type EditorDecoration, type EditorFold, MonacoPreview } from './MonacoPreview'

// The whole file compared with the last commit (spec Behaviours 26 and 28):
// removed lines in their places, a sign, new-file line numbers and folded
// unchanged lines. The rows are one read-only text of the shared Monaco host.

const SIGN_CLASS = { '+': 'added', '-': 'removed' } as const

function rowDecorations(rows: readonly ChangeRow[]): EditorDecoration[] {
  return rows.flatMap(({ sign, changedPart }, index) => {
    if (sign === ' ') return []
    const line = index + 1
    const name = SIGN_CLASS[sign]
    const decorations: EditorDecoration[] = [
      {
        range: { startLineNumber: line, startColumn: 1, endLineNumber: line, endColumn: 1 },
        options: {
          isWholeLine: true,
          className: `nk-change-${name}`,
          marginClassName: `nk-change-${name}`,
          firstLineDecorationClassName: `nk-change-sign nk-change-sign-${name}`,
        },
      },
    ]
    if (changedPart !== undefined && changedPart[0] < changedPart[1]) {
      decorations.push({
        range: {
          startLineNumber: line,
          startColumn: changedPart[0] + 1,
          endLineNumber: line,
          endColumn: changedPart[1] + 1,
        },
        options: { inlineClassName: `nk-change-part-${name}` },
      })
    }
    return decorations
  })
}

export function ChangesView({
  changes,
  language,
  midnight,
  wrap,
  openedChange,
}: {
  changes: FileChanges
  language: string | null
  midnight: boolean
  wrap: boolean
  /** Change to start at; null starts at the top. */
  openedChange: number | null
}): React.JSX.Element {
  const { rows } = changes
  const content = useMemo(() => rows.map((row) => row.text).join('\n'), [rows])
  const plainText = useMemo(() => rows.map((row) => `${row.sign} ${row.text}`).join('\n'), [rows])
  const decorations = useMemo(() => rowDecorations(rows), [rows])
  const lineNumber = useCallback((line: number) => String(rows[line - 1]?.line ?? ''), [rows])

  // Open folds by their first line in the file, so a second read keeps them.
  const [unfolded, setUnfolded] = useState<ReadonlySet<number>>(new Set())
  const folds = useMemo(
    () =>
      foldedRows(rows).map(({ start, end }): EditorFold => {
        const fileLine = rows[start]?.line ?? 0
        const open = unfolded.has(fileLine)
        return {
          key: String(fileLine),
          startLine: start + 1,
          endLine: end,
          open,
          label: `${open ? 'Hide' : 'Show'} ${end - start} unchanged lines`,
          onToggle: () =>
            setUnfolded((current) => {
              const next = new Set(current)
              if (!next.delete(fileLine)) next.add(fileLine)
              return next
            }),
        }
      }),
    [rows, unfolded],
  )

  // Read once: a later read of the file must not scroll back to the change.
  const [startLine] = useState(() =>
    openedChange === null ? null : rows.findIndex((row) => row.change === openedChange) + 1,
  )

  return (
    <MonacoPreview
      content={content}
      plainText={plainText}
      language={language}
      midnight={midnight}
      wrap={wrap}
      decorations={decorations}
      lineNumber={lineNumber}
      folds={folds}
      startLine={startLine}
    />
  )
}
