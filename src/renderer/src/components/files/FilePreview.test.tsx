import type { FilePreview as FilePreviewData, GitFileChanges } from '@shared/ipc-contract'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TEST_ID } from '../../lib/test-ids'
import { mockEditors, mockModels, ROW_HEIGHT, resetMockMonaco } from '../../test/monaco-mock'
import { FilePreview, type FilePreviewSource } from './FilePreview'
import type { FileViewMode } from './markdown-path'

// Git changes, second reads, wrapping and errors of one file tab (spec
// Behaviours 26 to 31). Monaco is mocked at the module boundary; its layout,
// colors and keyboard are verified in the real application.

vi.mock('./monaco-setup', () => import('../../test/monaco-mock'))

function text(content: string, language: string | null = 'typescript'): FilePreviewData {
  return { kind: 'text', content, language }
}

function edited(line: number, before: string, after: string): GitFileChanges {
  return { kind: 'modified', hunks: [{ start: line, removed: [before], added: [after] }] }
}

/** 40 lines; line 20 differs from the last commit. */
const LINES = Array.from({ length: 40 }, (_, index) => `line ${index + 1}`)
const CONTENT = LINES.join('\n')
const CHANGES = edited(20, 'line twenty', 'line 20')

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve: (value: T) => void = () => undefined
  const promise = new Promise<T>((settle) => {
    resolve = settle
  })
  return { promise, resolve }
}

type Source = {
  [Name in keyof Required<FilePreviewSource>]: ReturnType<
    typeof vi.fn<Required<FilePreviewSource>[Name]>
  >
}

function source(preview = text(CONTENT), changes: GitFileChanges = CHANGES): Source {
  return {
    read: vi.fn(async () => preview),
    openExternal: vi.fn(async () => undefined),
    changes: vi.fn(async () => changes),
  }
}

interface HostProps {
  files: FilePreviewSource
  path?: string
  active?: boolean
  refreshToken?: number
  wrap?: boolean
  codeAtTop?: boolean
  onCodeTopShown?: () => void
  onTextChange?: (key: string, info: unknown) => void
}

/** Keeps the chosen view, like the tabs store. */
function Host({ path = 'src/app.ts', ...props }: HostProps): React.JSX.Element {
  const [view, setView] = useState<FileViewMode>('preview')
  return (
    <>
      <output data-testid="view">{view}</output>
      <button type="button" onClick={() => setView('changes')}>
        Open changes
      </button>
      <button type="button" onClick={() => setView('code')}>
        Open code
      </button>
      <FilePreview
        projectId="p1"
        relativePath={path}
        markdownView={view}
        onViewChange={(_key, mode) => setView(mode)}
        onOpenExternalError={() => undefined}
        {...props}
      />
    </>
  )
}

/** The editor on screen; every view mounts its own. */
function editor() {
  const shown = mockEditors.filter((candidate) => !candidate.disposed)
  expect(shown).toHaveLength(1)
  const only = shown[0]
  if (only === undefined) throw new Error('no editor')
  return only
}

async function openChanges(): Promise<void> {
  await waitFor(() => expect(editor().decorations.length).toBeGreaterThan(0))
  fireEvent.click(screen.getByText('Open changes'))
  await waitFor(() => expect(editor().getModel()?.value).toContain('line twenty'))
}

beforeEach(resetMockMonaco)
afterEach(cleanup)

describe('Changes (Behaviour 26)', () => {
  it('shows the whole file with removed lines, signs, new line numbers and changed parts', async () => {
    render(<Host files={source()} />)
    await openChanges()
    const shown = editor()
    expect(shown.getModel()?.value.split('\n')).toEqual([
      ...LINES.slice(0, 19),
      'line twenty',
      ...LINES.slice(19),
    ])
    const lineNumbers = shown.updatedOptions.lineNumbers as (line: number) => string
    expect([19, 20, 21, 41].map(lineNumbers)).toEqual(['19', '', '20', '40'])
    const classOf = (line: number, option: string) =>
      shown.decorations
        .filter(({ range, options }) => range.startLineNumber === line && option in options)
        .map(({ options }) => options[option])
    expect(classOf(20, 'firstLineDecorationClassName')).toEqual([
      'nk-change-sign nk-change-sign-removed',
    ])
    expect(classOf(21, 'firstLineDecorationClassName')).toEqual([
      'nk-change-sign nk-change-sign-added',
    ])
    const parts = shown.decorations.filter(({ options }) => 'inlineClassName' in options)
    expect(parts.map(({ range }) => [range.startColumn, range.endColumn])).toEqual([
      [6, 12],
      [6, 8],
    ])
  })

  it('reports the counts of a text file, and nothing for a file without text', async () => {
    const onTextChange = vi.fn()
    const { unmount } = render(<Host files={source()} onTextChange={onTextChange} />)
    await waitFor(() =>
      expect(onTextChange).toHaveBeenLastCalledWith('p1\0src/app.ts', {
        changes: { added: 1, removed: 1 },
      }),
    )
    unmount()
    expect(onTextChange).toHaveBeenLastCalledWith('p1\0src/app.ts', null)

    const binary = source({ kind: 'binary' })
    render(<Host files={binary} onTextChange={onTextChange} />)
    await screen.findByTestId(TEST_ID.filePreviewBinary)
    expect(onTextChange).toHaveBeenLastCalledWith('p1\0src/app.ts', null)
  })

  it('shows the text before its changes arrive, and without marks when Git fails', async () => {
    const changes = deferred<GitFileChanges>()
    const files = source()
    files.changes.mockReturnValueOnce(changes.promise)
    const { unmount } = render(<Host files={files} />)
    await waitFor(() => expect(mockModels[0]?.value).toBe(CONTENT))
    expect(editor().decorations).toEqual([])
    await act(async () => changes.resolve(CHANGES))
    expect(editor().decorations).toHaveLength(1)
    unmount()

    files.changes.mockRejectedValue(new Error('git failed'))
    render(<Host files={files} />)
    await waitFor(() => expect(editor().getModel()?.value).toBe(CONTENT))
    expect(editor().decorations).toEqual([])
    expect(screen.queryByTestId(TEST_ID.filePreviewError)).toBeNull()
  })
})

describe('changes of another version of the file (Edge cases)', () => {
  const stale = edited(20, 'line twenty', 'not in the content')

  it('reads both once more and shows the second pair', async () => {
    const files = source()
    files.changes.mockResolvedValueOnce(stale)
    render(<Host files={files} />)
    await waitFor(() => expect(editor().decorations).toHaveLength(1))
    expect(files.read).toHaveBeenCalledTimes(2)
    expect(files.changes).toHaveBeenCalledTimes(2)
  })

  it('shows the content without marks when they still differ', async () => {
    const files = source(text(CONTENT), stale)
    const onTextChange = vi.fn()
    render(<Host files={files} onTextChange={onTextChange} />)
    await waitFor(() => expect(files.changes).toHaveBeenCalledTimes(2))
    await act(async () => undefined)
    expect(files.read).toHaveBeenCalledTimes(2)
    expect(editor().getModel()?.value).toBe(CONTENT)
    expect(editor().decorations).toEqual([])
    expect(onTextChange).toHaveBeenLastCalledWith('p1\0src/app.ts', { changes: null })
  })
})

describe('marks of Code (Behaviour 27)', () => {
  it('differ in shape by kind, and a click opens Changes at that change', async () => {
    render(
      <Host
        files={source(text(CONTENT), {
          kind: 'modified',
          hunks: [
            { start: 2, removed: [], added: ['line 2'] },
            { start: 20, removed: ['line twenty'], added: ['line 20'] },
            { start: 30, removed: ['gone'], added: [] },
          ],
        })}
      />,
    )
    await waitFor(() => expect(editor().decorations).toHaveLength(3))
    expect(
      editor().decorations.map(({ range, options }) => [
        range.startLineNumber,
        options.linesDecorationsClassName ?? options.firstLineDecorationClassName,
      ]),
    ).toEqual([
      [2, 'nk-git-mark nk-git-mark-added'],
      [20, 'nk-git-mark nk-git-mark-modified'],
      [30, 'nk-git-mark nk-git-mark-removed'],
    ])

    act(() => editor().clickGutter(5))
    expect(screen.getByTestId('view').textContent).toBe('preview')
    act(() => editor().clickGutter(20))
    expect(screen.getByTestId('view').textContent).toBe('changes')
    // Row 20 is the removed line, which comes first in the change.
    await waitFor(() => expect(editor().revealedLine).toBe(20))
    expect(editor().focused).toBe(true)
  })

  it('opens Changes at the top from the button, also after a mark opened them', async () => {
    render(<Host files={source()} />)
    await waitFor(() => expect(editor().decorations).toHaveLength(1))
    act(() => editor().clickGutter(20))
    await waitFor(() => expect(editor().revealedLine).toBe(20))
    fireEvent.click(screen.getByText('Open code'))
    await openChanges()
    expect(editor().revealedLine).toBeNull()
  })

  it('goes to line 1 of an open, scrolled file with the focus once per request', async () => {
    const files = source()
    const shown = vi.fn()
    const view = render(<Host files={files} onCodeTopShown={shown} />)
    await waitFor(() => expect(editor().decorations).toHaveLength(1))
    editor().scrollTop = 400
    expect(editor().revealedLine).toBeNull()
    view.rerender(<Host files={files} codeAtTop onCodeTopShown={shown} />)
    expect(editor().position).toEqual({ lineNumber: 1, column: 1 })
    expect(editor().revealedLine).toBe(1)
    expect(editor().focused).toBe(true)
    expect(shown).toHaveBeenCalledTimes(1)
  })

  it('drops the request for line 1 when the file has no text to show in Code', async () => {
    const shown = vi.fn()
    const files = source()
    const view = render(<Host files={files} path="README.md" codeAtTop onCodeTopShown={shown} />)
    await waitFor(() => expect(shown).toHaveBeenCalled())
    view.unmount()
    shown.mockClear()
    vi.mocked(files.read).mockRejectedValue(new Error('gone'))
    render(<Host files={files} codeAtTop onCodeTopShown={shown} />)
    expect(shown).not.toHaveBeenCalled()
    await screen.findByRole('alert')
    expect(shown).toHaveBeenCalled()
  })

  it('takes a click on the upper half of a wedge, which lies over the line above', async () => {
    render(
      <Host
        files={source(text(CONTENT), {
          kind: 'modified',
          hunks: [{ start: 30, removed: ['gone'], added: [] }],
        })}
      />,
    )
    await waitFor(() => expect(editor().decorations).toHaveLength(1))
    const wedge = document.createElement('div')
    wedge.className = 'cldr nk-git-mark nk-git-mark-removed'
    act(() => editor().clickGutter(29, wedge))
    expect(screen.getByTestId('view').textContent).toBe('changes')
  })
})

describe('folded lines of Changes (Behaviour 28)', () => {
  it('unfold and fold in place, with the focus on the button', async () => {
    render(<Host files={source()} />)
    await openChanges()
    // Rows 1-16 are farther than 3 lines above, 25-41 below.
    await waitFor(() =>
      expect(editor().hiddenLines).toEqual([
        [1, 16],
        [25, 41],
      ]),
    )
    expect([...editor().zones.values()]).toEqual([0, 24])
    const button = screen.getByRole('button', { name: 'Show 16 unchanged lines' })
    expect(screen.getByRole('button', { name: 'Show 17 unchanged lines' })).toBeTruthy()

    button.focus()
    fireEvent.click(button)
    expect(button.textContent).toBe('Hide 16 unchanged lines')
    expect(editor().hiddenLines).toEqual([[25, 41]])
    expect(document.activeElement).toBe(button)

    fireEvent.click(button)
    expect(button.textContent).toBe('Show 16 unchanged lines')
    expect(editor().hiddenLines).toHaveLength(2)
    expect(document.activeElement).toBe(button)
  })

  it('keeps an open fold and its focus when a second read moves the folds', async () => {
    const files = source()
    const view = render(<Host files={files} />)
    await openChanges()
    const button = await screen.findByRole('button', { name: 'Show 16 unchanged lines' })
    button.focus()
    fireEvent.click(button)

    files.changes.mockResolvedValue({
      kind: 'modified',
      hunks: [{ start: 25, removed: [], added: ['line 25'] }],
    })
    view.rerender(<Host files={files} refreshToken={1} />)
    await waitFor(() => expect(button.textContent).toBe('Hide 21 unchanged lines'))
    // The new fold joins the editor in an effect, after the text of the first one changes.
    expect(await screen.findByRole('button', { name: 'Show 12 unchanged lines' })).toBeTruthy()
    expect(document.activeElement).toBe(button)
  })
})

describe('a second read (Behaviour 29)', () => {
  it('runs when the tab becomes active and keeps the content and scroll until it settles', async () => {
    const files = source()
    const view = render(<Host files={files} />)
    await waitFor(() => expect(editor().decorations).toHaveLength(1))
    expect(files.read).toHaveBeenCalledTimes(1)
    const shown = editor()
    shown.scrollTop = 120

    view.rerender(<Host files={files} active={false} />)
    view.rerender(<Host files={files} active={false} refreshToken={1} />)
    expect(files.read).toHaveBeenCalledTimes(1)

    const changes = deferred<GitFileChanges>()
    files.read.mockResolvedValue(text(`${CONTENT}\nmore`))
    files.changes.mockReturnValue(changes.promise)
    view.rerender(<Host files={files} active refreshToken={1} />)
    await waitFor(() => expect(files.read).toHaveBeenCalledTimes(2))
    await act(async () => undefined)
    // The new text waits for its own marks.
    expect(shown.getModel()?.value).toBe(CONTENT)
    expect(shown.decorations).toHaveLength(1)

    await act(async () =>
      changes.resolve({
        kind: 'modified',
        hunks: [{ start: 41, removed: [], added: ['more'] }],
      }),
    )
    expect(editor()).toBe(shown)
    expect(shown.getModel()?.value).toBe(`${CONTENT}\nmore`)
    expect(shown.decoratedText).toBe(`${CONTENT}\nmore`)
    expect(shown.decorations.map(({ range }) => range.startLineNumber)).toEqual([41])
    expect(shown.scrollTop).toBe(120)
  })

  it('returns an open Changes to Code when the changes are gone', async () => {
    const files = source()
    const view = render(<Host files={files} />)
    await openChanges()
    files.changes.mockResolvedValue({ kind: 'none' })
    view.rerender(<Host files={files} refreshToken={1} />)
    await waitFor(() => expect(screen.getByTestId('view').textContent).toBe('code'))
    await waitFor(() => expect(editor().getModel()?.value).toBe(CONTENT))
    expect(editor().decorations).toEqual([])
  })

  it('drops an older read that settles after a newer one', async () => {
    const slow = deferred<GitFileChanges>()
    const files = source()
    files.changes.mockReturnValueOnce(slow.promise)
    const view = render(<Host files={files} />)
    files.changes.mockResolvedValue({ kind: 'none' })
    view.rerender(<Host files={files} refreshToken={1} />)
    await waitFor(() => expect(editor().getModel()?.value).toBe(CONTENT))
    await act(async () => slow.resolve(CHANGES))
    expect(editor().decorations).toEqual([])
  })
})

describe('Wrap (Behaviour 30)', () => {
  it('wraps Code and Changes with the indent of the line', async () => {
    const files = source()
    const view = render(<Host files={files} />)
    await waitFor(() => expect(editor().decorations).toHaveLength(1))
    expect(editor().options).toMatchObject({ wordWrap: 'off', wrappingIndent: 'same' })
    view.rerender(<Host files={files} wrap />)
    expect(editor().updatedOptions.wordWrap).toBe('on')
    await openChanges()
    expect(editor().options).toMatchObject({ wordWrap: 'on' })
  })

  it('keeps the line at the top of the view, and the top itself', async () => {
    const files = source()
    const view = render(<Host files={files} />)
    await waitFor(() => expect(editor().decorations).toHaveLength(1))
    const shown = editor()
    // Line 1 takes 3 rows and line 5 takes 4 rows while wrapped.
    shown.wrappedLineHeights = { 1: 3 * ROW_HEIGHT, 5: 4 * ROW_HEIGHT }

    view.rerender(<Host files={files} wrap />)
    expect(shown.scrollTop).toBe(0)
    view.rerender(<Host files={files} />)

    // Line 11 is at the top, with 5 px of it scrolled away.
    shown.scrollTop = 10 * ROW_HEIGHT + 5
    view.rerender(<Host files={files} wrap />)
    expect(shown.scrollTop).toBe(15 * ROW_HEIGHT + 5)
    view.rerender(<Host files={files} />)
    expect(shown.scrollTop).toBe(10 * ROW_HEIGHT + 5)

    // Deep inside wrapped line 5: unwrapped, the line itself comes to the top.
    view.rerender(<Host files={files} wrap />)
    shown.scrollTop = 6 * ROW_HEIGHT + 2 * ROW_HEIGHT
    view.rerender(<Host files={files} />)
    expect(shown.scrollTop).toBe(4 * ROW_HEIGHT)
  })
})

describe('a failed read (Behaviour 31)', () => {
  it('shows its reason and reads again from Try again', async () => {
    const files = source()
    const failure = {
      nekodeAppError: true,
      code: 'io',
      message: 'Permission denied. Check that you can read this file, then try again.',
    }
    files.read.mockRejectedValueOnce(failure).mockRejectedValueOnce(failure)
    render(<Host files={files} />)
    const first = await screen.findByRole('alert')
    expect(first.textContent).toBe(failure.message)
    const retry = screen.getByRole('button', { name: 'Try again' })
    retry.focus()
    fireEvent.click(retry)
    // The same reason is a new alert, and the button keeps the focus.
    await waitFor(() => expect(screen.getByRole('alert')).not.toBe(first))
    expect(document.activeElement).toBe(retry)

    fireEvent.click(retry)
    await waitFor(() => expect(editor().getModel()?.value).toBe(CONTENT))
    expect(screen.queryByTestId(TEST_ID.filePreviewError)).toBeNull()
    expect(files.read).toHaveBeenCalledTimes(3)
  })
})
