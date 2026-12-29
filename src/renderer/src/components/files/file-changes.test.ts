import { describe, expect, it } from 'vitest'
import {
  changedParts,
  type FileChanges,
  foldedRows,
  gutterMarks,
  mergeFileChanges,
} from './file-changes'

function merged(
  content: string,
  hunks: { start: number; removed: string[]; added: string[] }[],
): FileChanges {
  const result = mergeFileChanges(content, { kind: 'modified', hunks })
  if (result === null || result === 'stale') throw new Error(`no changes: ${String(result)}`)
  return result
}

/** `sign line text` of every row. */
function shown({ rows }: FileChanges): string[] {
  return rows.map(({ sign, line, text }) => `${sign}${line ?? ''} ${text}`)
}

function numbered(count: number): string {
  return Array.from({ length: count }, (_, index) => `line ${index + 1}\n`).join('')
}

describe('mergeFileChanges (spec Behaviour 26)', () => {
  it('puts removed lines in their places and counts both kinds', () => {
    const changes = merged('a\nB\nc\nnew\n', [
      { start: 1, removed: ['top'], added: [] },
      { start: 2, removed: ['b'], added: ['B'] },
      { start: 4, removed: [], added: ['new'] },
      { start: 5, removed: ['end'], added: [] },
    ])
    expect(shown(changes)).toEqual(['- top', ' 1 a', '- b', '+2 B', ' 3 c', '+4 new', '- end'])
    expect(changes).toMatchObject({ added: 2, removed: 3 })
  })

  it('compares the lines of a CRLF file without their line ends', () => {
    expect(
      shown(merged('one\r\nTWO\r\n', [{ start: 2, removed: ['two'], added: ['TWO'] }])),
    ).toEqual([' 1 one', '- two', '+2 TWO'])
  })

  it('makes every line of a new file added, without the empty one after the last newline', () => {
    expect(mergeFileChanges('a\n\nb\n', { kind: 'added' })).toMatchObject({ added: 3, removed: 0 })
    expect(mergeFileChanges('a\nb', { kind: 'added' })).toMatchObject({ added: 2, removed: 0 })
  })

  it('has no changes for an unchanged and for an empty new file', () => {
    expect(mergeFileChanges('a\n', { kind: 'none' })).toBeNull()
    expect(mergeFileChanges('', { kind: 'added' })).toBeNull()
  })

  it('shows the removed lines of a file that is empty now', () => {
    expect(shown(merged('', [{ start: 1, removed: ['a', 'b'], added: [] }]))).toEqual([
      '- a',
      '- b',
    ])
  })

  it.each([
    ['another text', [{ start: 1, removed: [], added: ['x'] }]],
    ['a line behind the end', [{ start: 9, removed: ['x'], added: [] }]],
  ])('calls hunks with %s stale', (_name, hunks) => {
    expect(mergeFileChanges('a\nb\n', { kind: 'modified', hunks })).toBe('stale')
  })

  it('shows no changes when the file or a hunk contains a lone CR', () => {
    // Editing the last Monaco line of `a\rb\nc` does not line up with Git's lines.
    expect(
      mergeFileChanges('a\rb\nc\n', {
        kind: 'modified',
        hunks: [{ start: 2, removed: ['c'], added: ['C'] }],
      }),
    ).toBeNull()
    // Replacing CR breaks with LF would shift the rows Monaco draws.
    expect(
      mergeFileChanges('x\ny\nz\n', {
        kind: 'modified',
        hunks: [{ start: 1, removed: ['x\ry\rz'], added: ['x', 'y', 'z'] }],
      }),
    ).toBeNull()
  })

  it('marks every Monaco line of a new file that contains a lone CR', () => {
    expect(mergeFileChanges('x\ry\rz', { kind: 'added' })).toMatchObject({ added: 3, removed: 0 })
  })
})

describe('changedParts', () => {
  it.each([
    ['const total = 1', 'const total = 25', '1', '25'],
    // Widened to the whole word.
    ['readFile(path)', 'readFiles(path)', 'readFile', 'readFiles'],
    ['zażółcić gęślą jaźń', 'zażółcić gęsią jaźń', 'gęślą', 'gęsią'],
    ['keep this', 'keep all this', '', 'all '],
  ])('of %s and %s are %s and %s', (before, after, old, now) => {
    const parts = changedParts(before, after)
    expect(parts?.[0] && before.slice(...parts[0])).toBe(old)
    expect(parts?.[1] && after.slice(...parts[1])).toBe(now)
  })

  it('has none for lines with little in common', () => {
    expect(changedParts('return value', 'import fs from "node:fs"')).toBeNull()
  })
})

describe('gutterMarks (spec Behaviour 27)', () => {
  it('tells added, modified and removed places apart', () => {
    const { rows } = merged('a\nB\nB2\nc\nnew\nd\ne\n', [
      { start: 2, removed: ['b'], added: ['B', 'B2'] },
      { start: 5, removed: [], added: ['new'] },
      { start: 7, removed: ['gone'], added: [] },
    ])
    expect([...gutterMarks(rows)]).toEqual([
      [2, { kind: 'modified', change: 0 }],
      [3, { kind: 'modified', change: 0 }],
      [5, { kind: 'added', change: 1 }],
      [7, { kind: 'removed', change: 2 }],
    ])
  })

  it('marks lines removed from the end on the empty line after them', () => {
    const { rows } = merged('a\n', [{ start: 2, removed: ['b'], added: [] }])
    expect([...gutterMarks(rows)]).toEqual([[2, { kind: 'removed', change: 0 }]])
  })
})

describe('foldedRows (spec Behaviour 28)', () => {
  /** Unchanged lines hidden in a file whose changed lines are given. */
  function hidden(count: number, changed: number[]): string[] {
    const { rows } = merged(
      numbered(count),
      changed.map((line) => ({ start: line, removed: [], added: [`line ${line}`] })),
    )
    return foldedRows(rows).map(({ start, end }) => `${rows[start]?.line}-${rows[end - 1]?.line}`)
  }

  it('hides lines farther than 3 from every change, at the edges and between changes', () => {
    expect(hidden(30, [10, 20])).toEqual(['1-6', '14-16', '24-30'])
  })

  it('hides two neighbouring lines but not a single one', () => {
    expect(hidden(12, [6])).toEqual(['1-2', '10-12'])
    expect(hidden(9, [5])).toEqual([])
  })

  it('hides nothing in a file whose changes are near each other', () => {
    expect(hidden(14, [4, 11])).toEqual([])
  })
})
