import type { GitFileChanges } from '@shared/ipc-contract'

// Merges the shown text of a file with its Git changes (spec project-files-view
// Behaviour 26 to 28). Pure, so the Code marks, the Changes view and the counts
// of the action row come from one place.

/** Unchanged lines that stay visible around a change (Behaviour 28). */
const CONTEXT_LINES = 3
/** A single far line stays: the button that would hide it takes as much room. */
const MIN_FOLDED_LINES = 2
/** Lines with less in common than this get no emphasized part. */
const MIN_COMMON_PART = 0.3
/** Tested on one UTF-16 unit; `Cs` keeps the two halves of a character together. */
const WORD_UNIT = /[\p{L}\p{M}\p{N}\p{Cs}_]/u

/** Character range of a line, end exclusive. */
export type TextRange = readonly [start: number, end: number]

export interface ChangeRow {
  sign: ' ' | '+' | '-'
  /** Line of the new file; null for a removed line. */
  line: number | null
  text: string
  /** The changed part of a modified line. */
  changedPart?: TextRange
  /** Number of the block of neighbouring changed lines; null for an unchanged line. */
  change: number | null
}

export interface FileChanges {
  /** The whole file with the removed lines in their places. */
  rows: ChangeRow[]
  added: number
  removed: number
}

/** What a preview that shows text reports to the action row of its tab. */
export interface FileTextInfo {
  /** Numbers of changed lines since the last commit; null without changes. */
  changes: { added: number; removed: number } | null
}

export interface GutterMark {
  kind: 'added' | 'modified' | 'removed'
  change: number
}

/** Unchanged rows from `start` up to, not including, `end`. */
export interface FoldedRows {
  start: number
  end: number
}

/** Lines as Monaco splits them, without the empty one after a final newline. */
function fileLines(content: string): string[] {
  const lines = content.split(/\r\n|\r|\n/)
  if (lines.at(-1) === '') lines.pop()
  return lines
}

/**
 * A CR that is not the first half of CRLF. Git keeps it inside one line and
 * Monaco starts a new line there, so the two maps cannot share marks.
 */
function hasLoneCr(text: string): boolean {
  for (let index = 0; index < text.length; index += 1) {
    if (text.charCodeAt(index) === 13 && text.charCodeAt(index + 1) !== 10) return true
  }
  return false
}

/**
 * The changed part of two versions of a line, widened to whole words. Null when
 * the lines are equal or have little in common.
 */
export function changedParts(before: string, after: string): [TextRange, TextRange] | null {
  if (before === after) return null
  const shorter = Math.min(before.length, after.length)
  let start = 0
  while (start < shorter && before[start] === after[start]) start += 1
  let tail = 0
  while (tail < shorter - start && before.at(-1 - tail) === after.at(-1 - tail)) tail += 1
  // Equal text that ends or starts inside a word belongs to the changed part.
  const cutsWord = (text: string, at: number): boolean =>
    WORD_UNIT.test(text[at - 1] ?? '') && WORD_UNIT.test(text[at] ?? '')
  while (start > 0 && (cutsWord(before, start) || cutsWord(after, start))) start -= 1
  while (
    tail > 0 &&
    (cutsWord(before, before.length - tail) || cutsWord(after, after.length - tail))
  ) {
    tail -= 1
  }
  const common = before.slice(0, start).trim().length + tail
  if (common < Math.max(before.trim().length, after.trim().length) * MIN_COMMON_PART) return null
  return [
    [start, before.length - tail],
    [start, after.length - tail],
  ]
}

/**
 * The file with its changes; null when it has none. `stale` means that the
 * hunks belong to another version of the content (spec Edge cases).
 */
export function mergeFileChanges(
  content: string,
  changes: GitFileChanges,
): FileChanges | 'stale' | null {
  if (changes.kind === 'none') return null
  const lines = fileLines(content)
  if (changes.kind === 'added') {
    if (lines.length === 0) return null
    const rows = lines.map(
      (text, index): ChangeRow => ({ sign: '+', line: index + 1, text, change: 0 }),
    )
    return { rows, added: rows.length, removed: 0 }
  }
  if (
    hasLoneCr(content) ||
    changes.hunks.some((hunk) => [...hunk.removed, ...hunk.added].some(hasLoneCr))
  ) {
    return null
  }
  const rows: ChangeRow[] = []
  let line = 1
  let change = -1
  let added = 0
  let removed = 0
  const keepUntil = (end: number): void => {
    for (; line < end; line += 1) {
      rows.push({ sign: ' ', line, text: lines[line - 1] ?? '', change: null })
    }
  }
  for (const hunk of changes.hunks) {
    const matches =
      hunk.start >= line &&
      hunk.start <= lines.length + 1 &&
      hunk.added.every((text, index) => lines[hunk.start - 1 + index] === text)
    if (!matches) return 'stale'
    keepUntil(hunk.start)
    if (rows.length === 0 || rows.at(-1)?.sign === ' ') change += 1
    const parts = hunk.removed.map((text, index) => {
      const next = hunk.added[index]
      return next === undefined ? null : changedParts(text, next)
    })
    hunk.removed.forEach((text, index) => {
      rows.push({ sign: '-', line: null, text, changedPart: parts[index]?.[0], change })
    })
    hunk.added.forEach((text, index) => {
      rows.push({ sign: '+', line, text, changedPart: parts[index]?.[1], change })
      line += 1
    })
    added += hunk.added.length
    removed += hunk.removed.length
  }
  keepUntil(lines.length + 1)
  return { rows, added, removed }
}

/**
 * Marks of the Code view by line (Behaviour 27). Removed lines mark the line
 * that follows them, which can be the empty one after the final newline.
 */
export function gutterMarks(rows: readonly ChangeRow[]): Map<number, GutterMark> {
  const withRemoved = new Set(rows.filter((row) => row.sign === '-').map((row) => row.change))
  const marks = new Map<number, GutterMark>()
  let nextLine = 1
  rows.forEach((row, index) => {
    const { line, change } = row
    if (row.sign === '-' && change !== null) {
      if (rows[index + 1]?.change !== change) marks.set(nextLine, { kind: 'removed', change })
      return
    }
    if (line === null) return
    nextLine = line + 1
    if (change !== null) {
      marks.set(line, { kind: withRemoved.has(change) ? 'modified' : 'added', change })
    }
  })
  return marks
}

/** Runs of unchanged rows that the Changes view folds (Behaviour 28). */
export function foldedRows(rows: readonly ChangeRow[]): FoldedRows[] {
  const folds: FoldedRows[] = []
  let runStart = 0
  const endRun = (end: number, last: boolean): void => {
    const start = runStart === 0 ? 0 : runStart + CONTEXT_LINES
    const stop = last ? end : end - CONTEXT_LINES
    if (stop - start >= MIN_FOLDED_LINES) folds.push({ start, end: stop })
  }
  rows.forEach((row, index) => {
    if (row.sign === ' ') return
    endRun(index, false)
    runStart = index + 1
  })
  endRun(rows.length, true)
  return folds
}
