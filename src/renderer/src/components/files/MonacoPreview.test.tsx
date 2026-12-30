import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TEST_ID } from '../../lib/test-ids'
import { restoreClipboard, stubClipboard } from '../../test/clipboard-stub'
import {
  MockSelection,
  mockEditors,
  mockModels,
  mockOptions,
  resetMockMonaco,
} from '../../test/monaco-mock'
import { type EditorFold, MonacoPreview } from './MonacoPreview'

// Read-only preview context menu tests: the host opens the app menu (Copy /
// Select All) on right-click instead of Monaco's built-in one, Copy writes
// the selected range to the renderer clipboard and Select All selects the
// full model range, Escape and a second right-click close the menu, and the
// unmount disposes the editor and the model. Monaco is mocked at the module
// boundary (./monaco-setup), the same convention as the xterm mocks.

let mockSetupReject: Error | null = null

vi.mock('./monaco-setup', async () => {
  const actual = await import('../../test/monaco-mock')
  return {
    get monaco() {
      if (mockSetupReject !== null) {
        throw mockSetupReject
      }
      return actual.monaco
    },
  }
})

describe('MonacoPreview context menu', () => {
  let clipboard: { writeText: ReturnType<typeof vi.fn> }

  beforeEach(() => {
    mockSetupReject = null
    resetMockMonaco()
    clipboard = stubClipboard()
  })

  afterEach(() => {
    cleanup()
    restoreClipboard()
    mockSetupReject = null
  })

  async function renderPreview(): Promise<HTMLElement> {
    render(<MonacoPreview content="const x: number = 1" language="typescript" />)
    const host = await screen.findByTestId(TEST_ID.filePreviewMonaco)
    await waitFor(() => expect(mockEditors).toHaveLength(1))
    return host
  }

  it('mounts the editor with the built-in context menu disabled', async () => {
    await renderPreview()
    const options = mockOptions[0] as { contextmenu: boolean }
    expect(options.contextmenu).toBe(false)
  })

  it('right-click opens the menu; Copy is disabled without a selection', async () => {
    const host = await renderPreview()

    fireEvent.contextMenu(host)
    expect(screen.getByTestId(TEST_ID.editorContextMenu)).toBeTruthy()
    const copy = screen.getByTestId(TEST_ID.editorContextCopy)
    expect(copy.getAttribute('disabled')).not.toBeNull()
  })

  it('Copy writes the selected range to the clipboard and closes the menu', async () => {
    const host = await renderPreview()
    mockEditors[0].selection = new MockSelection(1, 7, 1, 8)

    fireEvent.contextMenu(host)
    fireEvent.click(screen.getByTestId(TEST_ID.editorContextCopy))
    await waitFor(() => expect(clipboard.writeText).toHaveBeenCalledWith('x'))
    expect(screen.queryByTestId(TEST_ID.editorContextMenu)).toBeNull()
  })

  it('Select All selects the full model range and closes the menu', async () => {
    const host = await renderPreview()

    fireEvent.contextMenu(host)
    fireEvent.click(screen.getByTestId(TEST_ID.editorContextSelectAll))
    await waitFor(() =>
      expect(mockEditors[0].getSelection()).toEqual(new MockSelection(1, 1, 1, 20)),
    )
    expect(screen.queryByTestId(TEST_ID.editorContextMenu)).toBeNull()
  })

  it('Escape closes the menu', async () => {
    const host = await renderPreview()

    fireEvent.contextMenu(host)
    expect(screen.getByTestId(TEST_ID.editorContextMenu)).toBeTruthy()
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByTestId(TEST_ID.editorContextMenu)).toBeNull()
  })

  it('a second right-click closes the menu', async () => {
    const host = await renderPreview()

    fireEvent.contextMenu(host)
    expect(screen.getByTestId(TEST_ID.editorContextMenu)).toBeTruthy()
    // The overlay now covers the viewport, so the second gesture lands there.
    fireEvent.contextMenu(screen.getByRole('menu', { name: 'File preview' }))
    expect(screen.queryByTestId(TEST_ID.editorContextMenu)).toBeNull()
  })

  it('unmount disposes the editor and the model', async () => {
    await renderPreview()
    const editor = mockEditors[0]
    const model = mockModels[0]

    cleanup()
    expect(editor.disposed).toBe(true)
    expect(model.disposed).toBe(true)
  })

  it('surfaces an alert and keeps the menu open when clipboard copy fails', async () => {
    const host = await renderPreview()
    mockEditors[0].selection = new MockSelection(1, 7, 1, 8)
    clipboard.writeText.mockRejectedValueOnce(new Error('Permission denied'))

    fireEvent.contextMenu(host)
    fireEvent.click(screen.getByTestId(TEST_ID.editorContextCopy))

    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toBe('Could not copy to the clipboard.')
    expect(screen.getByTestId(TEST_ID.editorContextMenu)).toBeTruthy()
  })

  it('surfaces an alert and keeps the menu open when clipboard is unavailable', async () => {
    const host = await renderPreview()
    mockEditors[0].selection = new MockSelection(1, 7, 1, 8)
    restoreClipboard()

    fireEvent.contextMenu(host)
    fireEvent.click(screen.getByTestId(TEST_ID.editorContextCopy))

    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toBe('Could not copy to the clipboard.')
    expect(screen.getByTestId(TEST_ID.editorContextMenu)).toBeTruthy()
  })

  it('renders fallback on dynamic import failure and recovers on retry without double content', async () => {
    mockSetupReject = new Error('simulated dynamic import failure')
    const { container, rerender } = render(
      <MonacoPreview content="initial fallback content" language="typescript" />,
    )

    const fallback = await screen.findByText('initial fallback content')
    expect(fallback.tagName).toBe('PRE')
    expect(mockEditors).toHaveLength(0)

    // Simulate subsequent successful import on new file/content change
    mockSetupReject = null
    rerender(<MonacoPreview content="recovered content" language="typescript" />)

    await waitFor(() => expect(mockEditors).toHaveLength(1))
    expect(container.querySelector('pre')).toBeNull()
    expect(mockModels[0].value).toBe('recovered content')
  })
})

describe('MonacoPreview content refresh (file-preview-window Behaviour 9)', () => {
  beforeEach(() => {
    mockSetupReject = null
    resetMockMonaco()
  })
  afterEach(() => {
    cleanup()
  })

  it('updates the model in place and keeps the scroll position', async () => {
    const { rerender } = render(<MonacoPreview content="one" language="markdown" />)
    await waitFor(() => expect(mockEditors).toHaveLength(1))
    mockEditors[0].scrollTop = 120
    rerender(<MonacoPreview content="two" language="markdown" />)
    expect(mockEditors).toHaveLength(1)
    expect(mockModels[0].value).toBe('two')
    expect(mockEditors[0].restoredViewStates).toEqual([{ scrollTop: 120 }])
  })

  it('recreates the editor when the language changes', async () => {
    const { rerender } = render(<MonacoPreview content="one" language="markdown" />)
    await waitFor(() => expect(mockEditors).toHaveLength(1))
    rerender(<MonacoPreview content="one" language="typescript" />)
    await waitFor(() => expect(mockEditors).toHaveLength(2))
    expect(mockEditors[0].disposed).toBe(true)
    expect(mockModels[0].disposed).toBe(true)
  })
})

it('clamps a preview source position to the last line and its last column', async () => {
  const shown = vi.fn()
  render(
    <MonacoPreview
      content={'first\nend'}
      language={null}
      position={{ line: 99, column: 99 }}
      onPositionShown={shown}
    />,
  )
  await waitFor(() => expect(shown).toHaveBeenCalledTimes(1))
  const editor = mockEditors.at(-1)
  expect(editor?.position).toEqual({ lineNumber: 2, column: 4 })
  expect(editor?.revealedLine).toBe(2)
  expect(editor?.focused).toBe(true)
})

describe('a fold button clipped by the editor edge', () => {
  const fold: EditorFold = {
    key: 'clip',
    startLine: 40,
    endLine: 50,
    open: false,
    label: 'Show 10 unchanged lines',
    onToggle: vi.fn(),
  }

  beforeEach(() => {
    mockSetupReject = null
    resetMockMonaco()
    fold.onToggle = vi.fn()
  })

  afterEach(() => {
    cleanup()
  })

  it('keeps the mouse click and scrolls the button into view on Tab', async () => {
    render(<MonacoPreview content={'line\n'.repeat(40)} language={null} folds={[fold]} />)
    const button = await screen.findByRole('button', { name: 'Show 10 unchanged lines' })
    const editor = mockEditors[0]
    const top = Number.parseFloat((button.parentElement as HTMLElement).style.top)
    expect(top).toBeGreaterThan(editor.getLayoutInfo().height)

    // A scroll while the mouse button is down drops the click, as in the browser.
    const matches = vi
      .spyOn(button, 'matches')
      .mockImplementation((selector) => selector !== ':focus-visible')
    fireEvent.mouseDown(button)
    fireEvent.focus(button)
    if (editor.scrollTop === 0) fireEvent.click(button)
    expect(fold.onToggle).toHaveBeenCalledTimes(1)
    expect(editor.scrollTop).toBe(0)

    button.blur()
    matches.mockImplementation((selector) => selector === ':focus-visible')
    fireEvent.focus(button)
    const height = editor.getLayoutInfo().height
    expect(editor.scrollTop).toBe(editor.getBottomForLineNumber(39) - height / 2)
    expect(fold.onToggle).toHaveBeenCalledTimes(1)
  })
})
