import type { SourcePosition } from '@shared/terminal-file-link'
import type * as MonacoApi from 'monaco-editor/esm/vs/editor/editor.api'
import type React from 'react'
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Icon } from '../../lib/icons'
import { TEST_ID } from '../../lib/test-ids'
import { EditorContextMenu } from './EditorContextMenu'
import './file-view.css'

// Read-only Monaco preview host (spec Behaviour 7–8). Monaco is loaded lazily
// via a dynamic import so the main bundle stays light (plan Stage 1 boundary);
// the editor is mounted read-only — no cursor editing, no save controls, no
// editing affordances of any kind. Line numbers and extension-driven syntax
// highlighting are on (the language id is resolved in main); the editor
// re-lays out automatically on resize.
//
// Worker-dependent features (link detection, word suggestions) are disabled:
// the preview needs none of them and no MonacoEnvironment wiring.
//
// Right-click opens the app context menu (Copy / Select All, user request
// 2026-10-01) instead of Monaco's own: `contextmenu: false` silences the
// editor's built-in menu and the host div handles the gesture. Copy and
// Select All run through the live editor commands (editor.getSelection /
// clipboard, editor.setSelection to the full model range), so they operate
// on the mounted instance exactly like keyboard shortcuts.
//
// Code and Changes (spec Behaviours 26 to 30) are the same host with other
// lines, decorations and folds. A fold hides its lines, and an empty view zone
// keeps a free row for its button. The button itself is an overlay widget,
// because Monaco hides zones from assistive technology and takes the ones out
// of view out of the tab order.

type CodeEditor = MonacoApi.editor.IStandaloneCodeEditor
export type EditorDecoration = MonacoApi.editor.IModelDeltaDecoration

/** Lines that a button hides and shows; the button stands above them. */
export interface EditorFold {
  key: string
  startLine: number
  endLine: number
  open: boolean
  label: string
  onToggle: () => void
}

interface MonacoPreviewProps {
  content: string
  /** Monaco language id from the extension mapping (null = plain text). */
  language: string | null
  midnight?: boolean
  /** Text for a failed Monaco load, when the content alone would mislead. */
  plainText?: string
  /** Wrap long lines to the width; further rows keep the indent of their line. */
  wrap?: boolean
  decorations?: EditorDecoration[]
  /** Text of the line number column; the line of the content by default. */
  lineNumber?: (line: number) => string
  folds?: readonly EditorFold[]
  /** Line to start at, with the keyboard focus on it; null starts at the top. */
  startLine?: number | null
  /** The editor stands at `startLine`; the owner can drop the request. */
  onStartShown?: () => void
  position?: SourcePosition | null
  onPositionShown?: () => void
  /** Left click beside the text, with the element under the pointer. */
  onGutterClick?: (line: number, element: Element | null) => void
}

const NO_DECORATIONS: EditorDecoration[] = []
const NO_FOLDS: readonly EditorFold[] = []
/** Free row of a fold button: 28 px and 4 px on both sides (file-view.css). */
const FOLD_ROW_HEIGHT = 36
/** `monaco.editor.ScrollType.Immediate` and the gutter `MouseTargetType`s; the
    module itself loads on demand. */
const SCROLL_IMMEDIATE = 1
const GUTTER_TARGETS: readonly number[] = [2, 3, 4]

/**
 * Hides whole lines. Monaco's own folding and diff editor use this method, but
 * its public types leave it out.
 */
function hideLines(editor: CodeEditor, folds: readonly EditorFold[]): void {
  const ranges = folds
    .filter((fold) => !fold.open)
    .map((fold) => ({
      startLineNumber: fold.startLine,
      startColumn: 1,
      endLineNumber: fold.endLine,
      endColumn: 1,
    }))
  ;(editor as unknown as { setHiddenAreas(ranges: MonacoApi.IRange[]): void }).setHiddenAreas(
    ranges,
  )
}

/** Runs a change of the layout and keeps the first visible line where it is. */
function keepTopLine(editor: CodeEditor, change: () => void): void {
  const scrollTop = editor.getScrollTop()
  const line = editor.getVisibleRanges()[0]?.startLineNumber
  if (scrollTop === 0 || line === undefined) {
    change()
    return
  }
  const offset = scrollTop - editor.getTopForLineNumber(line)
  change()
  const top = editor.getTopForLineNumber(line)
  // Deep inside a wrapped line there is no same row afterwards, only its line.
  const inside = offset < editor.getBottomForLineNumber(line) - top
  editor.setScrollTop(inside ? top + offset : top, SCROLL_IMMEDIATE)
}

const COPY_FAILED = 'Could not copy to the clipboard.'

interface MenuState {
  x: number
  y: number
}

/** Renderer clipboard (typed locally so tests can stub navigator.clipboard). */
function navigatorClipboard(): { writeText(text: string): Promise<void> } | null {
  return typeof navigator !== 'undefined' && navigator.clipboard !== null
    ? navigator.clipboard
    : null
}

export function MonacoPreview({
  content,
  language,
  midnight = false,
  plainText = content,
  wrap = false,
  decorations = NO_DECORATIONS,
  lineNumber,
  folds = NO_FOLDS,
  startLine = null,
  onStartShown,
  position = null,
  onPositionShown,
  onGutterClick,
}: MonacoPreviewProps): React.JSX.Element {
  const hostRef = useRef<HTMLDivElement | null>(null)
  const [loadFailed, setLoadFailed] = useState(false)
  const [copyError, setCopyError] = useState<string | null>(null)
  const [contextMenu, setContextMenu] = useState<MenuState | null>(null)
  // Live copy/select-all entry points of the mounted editor, for the
  // right-click menu rendered outside the load effect. Null while unloaded.
  const editorCommandsRef = useRef<{
    hasSelection: () => boolean
    copy: () => Promise<boolean>
    selectAll: () => void
  } | null>(null)
  // The mounted editor and model. A content change on the same language
  // updates the model in place and keeps the scroll position
  // (file-preview-window Behaviour 9); a language change recreates both.
  const [editor, setEditor] = useState<CodeEditor | null>(null)
  const contentRef = useRef(content)
  contentRef.current = content
  const presentationRef = useRef({ midnight, wrap })
  presentationRef.current = { midnight, wrap }
  const gutterClickRef = useRef(onGutterClick)
  gutterClickRef.current = onGutterClick
  const startShownRef = useRef(onStartShown)
  startShownRef.current = onStartShown
  const positionShownRef = useRef(onPositionShown)
  positionShownRef.current = onPositionShown
  const decorationsRef = useRef<MonacoApi.editor.IEditorDecorationsCollection | null>(null)
  /** Element that carries the button of each fold, by fold key. */
  const foldHostsRef = useRef(new Map<string, HTMLDivElement>())
  /** Fold button that loses the focus while the folds are placed again. */
  const movedFocusRef = useRef<HTMLElement | null>(null)
  // After a failed Monaco load, new content retries the load.
  const [loadAttempt, setLoadAttempt] = useState(0)
  const loadFailedRef = useRef(false)
  loadFailedRef.current = loadFailed

  useEffect(() => {
    const host = hostRef.current
    if (host === null) {
      return
    }
    // A new loadAttempt re-runs this load after a failure.
    void loadAttempt
    let disposed = false
    let editor: CodeEditor | null = null
    let model: MonacoApi.editor.ITextModel | null = null

    setLoadFailed(false)

    void import('./monaco-setup')
      .then(({ monaco }) => {
        if (disposed) {
          return
        }
        setLoadFailed(false)
        model = monaco.editor.createModel(contentRef.current, language ?? 'plaintext')
        editor = monaco.editor.create(host, {
          model,
          theme: presentationRef.current.midnight ? 'nekode-midnight' : 'vs-dark',
          readOnly: true,
          domReadOnly: true,
          lineNumbers: 'on',
          minimap: { enabled: false },
          // The size comes from the observer below. Monaco's own one would lay a
          // hidden tab out at no width, which moves wrapped lines.
          automaticLayout: false,
          wordWrap: presentationRef.current.wrap ? 'on' : 'off',
          wrappingIndent: 'same',
          scrollBeyondLastLine: false,
          wordBasedSuggestions: 'off',
          quickSuggestions: false,
          suggestOnTriggerCharacters: false,
          parameterHints: { enabled: false },
          links: false,
          contextmenu: false,
        })
        editor.onMouseDown(({ target, event }) => {
          if (event.leftButton && target.position && GUTTER_TARGETS.includes(target.type)) {
            gutterClickRef.current?.(target.position.lineNumber, target.element)
          }
        })
        setEditor(editor)
        editorCommandsRef.current = {
          hasSelection: (): boolean => {
            const selection = editor?.getSelection()
            return selection !== null && selection !== undefined && !selection.isEmpty()
          },
          copy: async (): Promise<boolean> => {
            const selection = editor?.getSelection()
            if (selection === null || selection === undefined) {
              return false
            }
            const text = model?.getValueInRange(selection) ?? ''
            if (text.length === 0) {
              return false
            }
            const clipboard = navigatorClipboard()
            if (clipboard === null) {
              return false
            }
            try {
              await clipboard.writeText(text)
              return true
            } catch {
              return false
            }
          },
          selectAll: (): void => {
            editor?.setSelection(
              model?.getFullModelRange() ?? {
                startLineNumber: 1,
                startColumn: 1,
                endLineNumber: 1,
                endColumn: 1,
              },
            )
          },
        }
      })
      .catch(() => {
        // Monaco failing to load must not take the app down: the preview
        // falls back to a plain read-only rendering of the same content.
        if (!disposed) {
          setLoadFailed(true)
        }
      })

    return () => {
      disposed = true
      editorCommandsRef.current = null
      decorationsRef.current = null
      setEditor(null)
      editor?.dispose()
      model?.dispose()
    }
  }, [language, loadAttempt])

  useEffect(() => {
    // New content retries a failed load; the effect below shows it otherwise.
    void content
    if (loadFailedRef.current) {
      setLoadAttempt((attempt) => attempt + 1)
    }
  }, [content])

  // Text, decorations and folds change together, so one line never shows with
  // the marks of another text.
  useEffect(() => {
    const model = editor?.getModel()
    if (editor === null || model === null || model === undefined) {
      return
    }
    const viewState = model.getValue() === content ? null : editor.saveViewState()
    if (model.getValue() !== content) {
      model.setValue(content)
    }
    decorationsRef.current ??= editor.createDecorationsCollection()
    decorationsRef.current.set(decorations)
    editor.updateOptions({ lineNumbers: lineNumber ?? 'on' })
    hideLines(editor, folds)
    if (viewState !== null) {
      editor.restoreViewState(viewState)
    }
  }, [editor, content, decorations, lineNumber, folds])

  // Only the places of the folds matter here: toggling one moves no button, so
  // its focus stays (spec Behaviour 28).
  const foldRows = JSON.stringify(folds.map((fold) => [fold.key, fold.startLine]))
  useEffect(() => {
    if (editor === null) {
      return
    }
    const rows = JSON.parse(foldRows) as [key: string, startLine: number][]
    const hosts = foldHostsRef.current
    const zoneIds: string[] = []
    const widgets = rows.flatMap(([key]) => {
      const host = hosts.get(key)
      return host === undefined
        ? []
        : [{ getId: () => `nekode.fold.${key}`, getDomNode: () => host, getPosition: () => null }]
    })
    for (const widget of widgets) {
      editor.addOverlayWidget(widget)
    }
    editor.changeViewZones((zones) => {
      for (const [key, line] of rows) {
        zoneIds.push(
          zones.addZone({
            afterLineNumber: line - 1,
            heightInPx: FOLD_ROW_HEIGHT,
            domNode: document.createElement('div'),
            showInHiddenAreas: true,
            onDomNodeTop: (top) => {
              const host = hosts.get(key)
              if (host !== undefined) host.style.top = `${top}px`
            },
          }),
        )
      }
    })
    for (const key of hosts.keys()) {
      if (!rows.some(([row]) => row === key)) hosts.delete(key)
    }
    movedFocusRef.current?.focus({ preventScroll: true })
    movedFocusRef.current = null
    return () => {
      const focused = document.activeElement
      if (focused instanceof HTMLElement && focused.closest('.nk-code-fold') !== null) {
        movedFocusRef.current = focused
      }
      for (const widget of widgets) {
        editor.removeOverlayWidget(widget)
      }
      editor.changeViewZones((zones) => {
        for (const id of zoneIds) zones.removeZone(id)
      })
    }
  }, [editor, foldRows])

  useEffect(() => {
    if (editor !== null) {
      keepTopLine(editor, () =>
        editor.updateOptions({
          theme: midnight ? 'nekode-midnight' : 'vs-dark',
          wordWrap: wrap ? 'on' : 'off',
          fontFamily: midnight ? 'Recursive Mono Casual, Consolas, monospace' : undefined,
          fontSize: midnight ? 12 : undefined,
          lineHeight: midnight ? 20 : undefined,
          padding: midnight ? { top: 12, bottom: 24 } : undefined,
          // Monaco reserves space for its folding controls in the same gutter.
          lineDecorationsWidth: midnight ? 6 : undefined,
          renderLineHighlightOnlyWhenFocus: midnight || undefined,
          // Midnight uses the same text smoothing as the surrounding HTML.
          disableLayerHinting: midnight,
          overviewRulerLanes: midnight ? 0 : 3,
        }),
      )
    }
  }, [editor, midnight, wrap])

  useEffect(() => {
    if (editor === null) return
    if (position !== null) {
      const model = editor.getModel()
      if (model === null) return
      const lineNumber = Math.min(position.line, model.getLineCount())
      const column = Math.min(position.column, model.getLineMaxColumn(lineNumber))
      const caret = { lineNumber, column }
      editor.setPosition(caret)
      editor.revealPositionInCenter(caret, SCROLL_IMMEDIATE)
      editor.focus()
      positionShownRef.current?.()
      return
    }
    if (startLine === null) {
      return
    }
    editor.setPosition({ lineNumber: startLine, column: 1 })
    editor.revealLineInCenter(startLine, SCROLL_IMMEDIATE)
    editor.focus()
    startShownRef.current?.()
  }, [editor, position, startLine])

  useEffect(() => {
    const host = hostRef.current
    if (editor === null || host === null || typeof ResizeObserver === 'undefined') {
      return
    }
    const observer = new ResizeObserver(() => {
      const { clientWidth: width, clientHeight: height } = host
      if (width > 0 && height > 0) editor.layout({ width, height })
    })
    observer.observe(host)
    return () => observer.disconnect()
  }, [editor])

  // The fold buttons follow the columns of the editor, whose number column
  // grows with the line count.
  useEffect(() => {
    if (editor === null) {
      return
    }
    const align = (): void => {
      const host = hostRef.current
      if (!host) return
      const { contentLeft } = editor.getLayoutInfo()
      host.style.setProperty('--code-left', `${contentLeft}px`)
      if (midnight) {
        // The scroll layer snaps to device pixels. Restore the fractional
        // origin before applying Midnight's two-character sign column.
        const scale = window.devicePixelRatio
        const left = host.getBoundingClientRect().left
        const x = left + contentLeft
        // The gutter is a separate layer anchored at the editor's left edge.
        host.style.setProperty('--gutter-subpixel', `${left - Math.round(left * scale) / scale}px`)
        host.style.setProperty('--code-subpixel', `${x - Math.round(x * scale) / scale}px`)
      }
    }
    align()
    const subscription = editor.onDidLayoutChange(align)
    window.addEventListener('resize', align)
    return () => {
      subscription.dispose()
      window.removeEventListener('resize', align)
    }
  }, [editor, midnight])

  function foldHost(key: string): HTMLDivElement {
    const known = foldHostsRef.current.get(key)
    if (known !== undefined) return known
    const host = document.createElement('div')
    host.className = 'nk-code-fold'
    foldHostsRef.current.set(key, host)
    return host
  }

  /** Brings a focused fold button into view; Tab reaches the ones outside it. */
  function revealFold(fold: EditorFold): void {
    if (editor === null) return
    const top = Number.parseFloat(foldHost(fold.key).style.top)
    const height = editor.getLayoutInfo().height
    if (top >= 0 && top + FOLD_ROW_HEIGHT <= height) return
    const lineAbove = fold.startLine - 1
    const rowTop = lineAbove === 0 ? 0 : editor.getBottomForLineNumber(lineAbove)
    editor.setScrollTop(rowTop - height / 2, SCROLL_IMMEDIATE)
  }

  // Escape closes the menu (window listener, same pattern as the project
  // context menu in LeftNavigation; tests fire Escape on window).
  useEffect(() => {
    if (contextMenu === null) {
      return
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        setContextMenu(null)
        setCopyError(null)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [contextMenu])

  return (
    <>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: the host carries the context-menu gesture (right click); the menu items are real buttons and the menu closes on Escape. */}
      <div
        className="nk-file-editor relative h-full w-full"
        data-testid={TEST_ID.filePreviewMonaco}
        onContextMenu={(event) => {
          event.preventDefault()
          setCopyError(null)
          setContextMenu({ x: event.clientX, y: event.clientY })
        }}
      >
        <div ref={hostRef} className={loadFailed ? 'hidden' : 'h-full w-full'} />
        {loadFailed ? (
          <pre className="h-full w-full overflow-auto p-4 text-xs whitespace-pre-wrap text-ink-secondary">
            {plainText}
          </pre>
        ) : null}
        {editor !== null
          ? folds.map((fold) =>
              createPortal(
                <button
                  type="button"
                  onFocus={(event) => {
                    // A scroll under a pressed mouse button would lose the click.
                    if (event.currentTarget.matches(':focus-visible')) revealFold(fold)
                  }}
                  onClick={fold.onToggle}
                >
                  {fold.open ? (
                    <Icon.chevronDown size={14} aria-hidden />
                  ) : (
                    <Icon.chevronRight size={14} aria-hidden />
                  )}
                  {fold.label}
                </button>,
                foldHost(fold.key),
                fold.key,
              ),
            )
          : null}
      </div>
      {contextMenu !== null ? (
        <EditorContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          hasSelection={editorCommandsRef.current?.hasSelection() ?? false}
          copyError={copyError}
          onCopy={async () => {
            const success = (await editorCommandsRef.current?.copy()) ?? false
            if (success) {
              setContextMenu(null)
              setCopyError(null)
            } else {
              setCopyError(COPY_FAILED)
            }
          }}
          onSelectAll={() => {
            editorCommandsRef.current?.selectAll()
            setContextMenu(null)
            setCopyError(null)
          }}
          onClose={() => {
            setContextMenu(null)
            setCopyError(null)
          }}
        />
      ) : null}
    </>
  )
}
