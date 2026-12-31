import type { AppApi, FilePreview as FilePreviewData, GitFileChanges } from '@shared/ipc-contract'
import { parseAppErrorPayload } from '@shared/ipc-error'
import type React from 'react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { cn } from '../../lib/cn'
import { Icon } from '../../lib/icons'
import { TEST_ID } from '../../lib/test-ids'
import { ChangesView } from './ChangesView'
import { CodeView } from './CodeView'
import { type FileChanges, type FileTextInfo, mergeFileChanges } from './file-changes'
import { MarkdownPreview } from './MarkdownPreview'
import { type FileViewMode, markdownViewKey, shownFileView } from './markdown-path'

// Read-only file preview of one file tab (spec Behaviour 6–7): the classified
// preview — text in Monaco, or the too-large / binary fallback with the single
// OS action ("Open externally"). A markdown path can render that text instead
// (user decision 2026-10-06). The breadcrumb is superseded by the tab model
// (the tab tooltip carries the relative path). A file that vanished between
// listing and read shows a localized error state inside this tab only; other
// tabs are unaffected (each tab owns its preview view). A source that reads Git
// changes adds the marks of Code and the Changes view (Behaviours 26 to 29).

/**
 * Read source of the preview: the main window's `app.files`, or the bound
 * file of a preview window (file-preview-window). Keep the object stable
 * across renders; a new object reads the file again.
 */
export type FilePreviewSource = Pick<AppApi['files'], 'read' | 'openExternal'> & {
  /** Changes since the last commit; a preview window has no such source. */
  changes?: AppApi['git']['fileChanges']
}

interface FilePreviewProps {
  files: FilePreviewSource
  projectId: string
  relativePath: string
  /** Applies the Midnight workspace editor layout. */
  midnight?: boolean
  /**
   * Bump to read the same file again (file-preview-window Behaviour 9). The
   * shown content stays until the new read settles; a stale read never
   * replaces a newer one.
   */
  refreshToken?: number
  /**
   * The tab of this file is the active one. Becoming active reads the file
   * again; an inactive tab reads only its first content (Behaviour 29).
   */
  active?: boolean
  /**
   * Chosen view: Code, rendered Markdown or Changes. A file that does not have
   * the chosen view shows Code.
   */
  markdownView: FileViewMode
  /** Wrap long lines of Code and Changes (Behaviour 30). */
  wrap?: boolean
  /** A request to show Code from its first line; `onCodeTopShown` ends it. */
  codeAtTop?: boolean
  onCodeTopShown?: () => void
  codePosition?: SourcePosition | null
  onCodePositionShown?: () => void
  /** Clicking a mark opens Changes; vanished changes return to Code. */
  onViewChange?: (key: string, mode: FileViewMode) => void
  /** Reports whether the file shows text, and its changes, to the action row. */
  onTextChange?: (key: string, info: FileTextInfo | null) => void
  /** Failed Open externally: the host shows the notice banner. */
  onOpenExternalError: (message: string) => void
}

type PreviewState =
  | { status: 'loading' }
  | { status: 'error'; message: string; attempt: number; retrying: boolean }
  | {
      status: 'ready'
      preview: FilePreviewData
      /** The Git answer behind `changes`, to tell an unchanged second read. */
      git: GitFileChanges
      changes: FileChanges | null
      /** False while the text already shows and its changes are still read. */
      settled: boolean
    }

const NO_CHANGES: GitFileChanges = { kind: 'none' }

function errorMessage(error: unknown, fallback: string): string {
  return parseAppErrorPayload(error)?.message ?? fallback
}

/** Keeps the shown state when a second read brought the same file. */
function settle(
  shown: PreviewState,
  preview: FilePreviewData,
  git: GitFileChanges,
  changes: FileChanges | null,
): PreviewState {
  const same =
    shown.status === 'ready' &&
    shown.settled &&
    JSON.stringify([shown.preview, shown.git]) === JSON.stringify([preview, git])
  return same ? shown : { status: 'ready', preview, git, changes, settled: true }
}

export function FilePreview({
  files,
  projectId,
  relativePath,
  midnight = false,
  refreshToken = 0,
  active = true,
  markdownView,
  wrap = false,
  codeAtTop = false,
  onCodeTopShown,
  codePosition,
  onCodePositionShown,
  onViewChange,
  onTextChange,
  onOpenExternalError,
}: FilePreviewProps): React.JSX.Element {
  const [state, setState] = useState<PreviewState>({ status: 'loading' })
  const stateRef = useRef(state)
  stateRef.current = state
  const [retries, setRetries] = useState(0)
  /** The change whose mark was clicked; Changes opens there. */
  const [openedChange, setOpenedChange] = useState<number | null>(null)
  const shownKeyRef = useRef<string | null>(null)
  // Number of the newest read; an older one that settles later is dropped.
  const readRef = useRef(0)

  useEffect(
    () => () => {
      readRef.current += 1
      shownKeyRef.current = null
    },
    [],
  )

  useEffect(() => {
    // A new file shows the loading state; a second read of the same file keeps
    // the current content (and its scroll position) until the read settles.
    const key = JSON.stringify([projectId, relativePath])
    const first = shownKeyRef.current !== key
    if (!active && !first) return
    void refreshToken
    void retries
    shownKeyRef.current = key
    if (first) setState({ status: 'loading' })
    readRef.current += 1
    const attempt = readRef.current
    const superseded = (): boolean => readRef.current !== attempt
    const readChanges = async (): Promise<GitFileChanges> => {
      try {
        return (await files.changes?.(projectId, relativePath)) ?? NO_CHANGES
      } catch {
        // A failed changes read never hides the file (spec Errors).
        return NO_CHANGES
      }
    }
    const read = async (): Promise<void> => {
      const pendingChanges = readChanges()
      let preview = await files.read(projectId, relativePath)
      if (superseded()) return
      const shown = stateRef.current
      if (preview.kind === 'text' && (first || shown.status !== 'ready')) {
        // Nothing shows yet, so the text does not wait for Git.
        setState({ status: 'ready', preview, git: NO_CHANGES, changes: null, settled: false })
      }
      let git = preview.kind === 'text' ? await pendingChanges : NO_CHANGES
      if (superseded()) return
      let changes = preview.kind === 'text' ? mergeFileChanges(preview.content, git) : null
      if (changes === 'stale') {
        // The file changed between the two reads (spec Edge cases).
        ;[preview, git] = await Promise.all([files.read(projectId, relativePath), readChanges()])
        if (superseded()) return
        changes = preview.kind === 'text' ? mergeFileChanges(preview.content, git) : null
      }
      const [finalPreview, finalGit, finalChanges] =
        changes === 'stale' ? [preview, NO_CHANGES, null] : [preview, git, changes]
      setState((current) => settle(current, finalPreview, finalGit, finalChanges))
    }
    read().catch((error: unknown) => {
      if (superseded()) return
      setState({
        status: 'error',
        message: errorMessage(error, 'Failed to read the file.'),
        attempt,
        retrying: false,
      })
    })
  }, [files, projectId, relativePath, refreshToken, active, retries])

  const key = markdownViewKey(projectId, relativePath)
  const text = state.status === 'ready' && state.preview.kind === 'text' ? state.preview : null
  const changes = state.status === 'ready' ? state.changes : null
  const view = shownFileView(markdownView, relativePath, changes !== null)

  const showsText = text !== null
  const added = changes?.added ?? 0
  const removed = changes?.removed ?? 0
  const hasChanges = changes !== null
  useEffect(() => {
    onTextChange?.(key, showsText ? { changes: hasChanges ? { added, removed } : null } : null)
  }, [key, showsText, hasChanges, added, removed, onTextChange])
  useEffect(() => () => onTextChange?.(key, null), [key, onTextChange])

  // A request for line 1 ends without Code: no text in the file, or another view.
  const settledWithoutCode = text === null ? state.status !== 'loading' : view !== 'code'
  useEffect(() => {
    if (codeAtTop && settledWithoutCode) onCodeTopShown?.()
  }, [codeAtTop, settledWithoutCode, onCodeTopShown])
  useEffect(() => {
    if (codePosition != null && settledWithoutCode) onCodePositionShown?.()
  }, [codePosition, settledWithoutCode, onCodePositionShown])

  // Changes that are gone return the tab to Code for good (Behaviour 29).
  const changesGone =
    state.status === 'ready' && state.settled && !hasChanges && markdownView === 'changes'
  useEffect(() => {
    if (changesGone) onViewChange?.(key, 'code')
  }, [changesGone, key, onViewChange])

  // A mark opens Changes at its place once; the button opens them at the top.
  useEffect(() => (view === 'changes' ? () => setOpenedChange(null) : undefined), [view])

  const handleOpenChange = useCallback(
    (change: number): void => {
      setOpenedChange(change)
      onViewChange?.(key, 'changes')
    },
    [key, onViewChange],
  )

  const handleOpenExternal = useCallback((): void => {
    void files.openExternal(projectId, relativePath).catch((error: unknown) => {
      onOpenExternalError(errorMessage(error, 'Failed to open the file externally.'))
    })
  }, [files, projectId, relativePath, onOpenExternalError])

  const handleRetry = (): void => {
    if (state.status !== 'error' || state.retrying) return
    setState({ ...state, retrying: true })
    setRetries((value) => value + 1)
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="min-h-0 flex-1">
        {state.status === 'error' ? (
          <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center">
            {/* A new attempt is a new element, so the same reason is announced again. */}
            <p
              key={state.attempt}
              className="text-sm text-error"
              data-testid={TEST_ID.filePreviewError}
              role="alert"
            >
              {state.message}
            </p>
            <button
              type="button"
              className="flex h-control items-center gap-1.5 rounded-md bg-button px-4 text-xs text-ink hover:bg-button-hover"
              data-testid={TEST_ID.filePreviewRetry}
              aria-disabled={state.retrying}
              onClick={handleRetry}
            >
              <Icon.retry size={14} aria-hidden className={cn(state.retrying && 'animate-spin')} />
              Try again
            </button>
          </div>
        ) : null}
        {state.status === 'ready' && state.preview.kind === 'too-large' ? (
          <FallbackState testId={TEST_ID.filePreviewTooLarge} onOpenExternal={handleOpenExternal}>
            This file is too large for preview.
          </FallbackState>
        ) : null}
        {state.status === 'ready' && state.preview.kind === 'binary' ? (
          <FallbackState testId={TEST_ID.filePreviewBinary} onOpenExternal={handleOpenExternal}>
            Binary file
          </FallbackState>
        ) : null}
        {text !== null ? (
          <div className="h-full min-h-0">
            {view === 'preview' ? (
              <MarkdownPreview content={text.content} />
            ) : view === 'changes' && changes !== null ? (
              <ChangesView
                changes={changes}
                language={text.language}
                midnight={midnight}
                wrap={wrap}
                openedChange={openedChange}
              />
            ) : (
              <CodeView
                content={text.content}
                language={text.language}
                midnight={midnight}
                changes={changes}
                wrap={wrap}
                startAtTop={codeAtTop}
                onStartShown={onCodeTopShown}
                position={codePosition}
                onPositionShown={onCodePositionShown}
                onOpenChange={handleOpenChange}
              />
            )}
          </div>
        ) : null}
      </div>
    </div>
  )
}

function FallbackState({
  testId,
  onOpenExternal,
  children,
}: {
  testId: string
  onOpenExternal: () => void
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <div
      className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center"
      data-testid={testId}
    >
      <p className="text-sm text-ink-secondary">{children}</p>
      <button
        type="button"
        className="flex h-control items-center gap-1.5 rounded-md bg-button px-4 text-xs text-ink hover:bg-button-hover"
        data-testid={TEST_ID.filePreviewOpenExternal}
        onClick={onOpenExternal}
      >
        <Icon.external size={14} aria-hidden />
        Open externally
      </button>
    </div>
  )
}

import type { SourcePosition } from '@shared/terminal-file-link'
