import type { AppApi, WorkItem } from '@shared/ipc-contract'
import type React from 'react'
import { useCallback, useState } from 'react'
import type { DesktopDictationControl } from '../../hooks/useDesktopDictation'
import type { UseDictationReturn } from '../../hooks/useDictation'
import { KanbanBoard, type SpokenTranscript } from './KanbanBoard'
import type { KanbanToolbarControls } from './kanban-board-logic'

interface Props {
  app: AppApi
  projectIds: ReadonlySet<string>
  activeProjectId: string | null
  /** A new version is another task source: the board and its drafts start over. */
  versions: Readonly<Record<string, number>>
  /** A new number loads the board again and keeps its state. */
  reloads?: Readonly<Record<string, number>>
  /** A new number closes the task details and shows the list. */
  listRequests?: Readonly<Record<string, number>>
  /** Projects bound to the built-in `local-file` source. */
  localFileProjectIds?: ReadonlySet<string>
  /** Projects whose bound source declares `subtasks` (NEKODE-212). */
  subtaskProjectIds?: ReadonlySet<string>
  /** `Use a local task list` for a bound project whose task file is missing. */
  onUseLocalTaskList?: (projectId: string) => Promise<void>
  onConfigure: () => void
  /** Opens Project Settings on the handoff-directory tab. */
  onConfigureHandoffs?: (projectId: string) => void
  /** Start on a work item. The shell owns the confirmation dialog. */
  onStart?: (projectId: string, item: WorkItem) => void
  /** Start without sending (NEKODE-99). The shell owns the confirmation dialog. */
  onStartDraft?: (projectId: string, item: WorkItem) => void
  /** Resume on a work item. The shell owns the handoff confirmation dialog. */
  onResume?: (projectId: string, item: WorkItem) => void
  /** Resume without sending (2026-11-12). The shell owns the confirmation dialog. */
  onResumeDraft?: (projectId: string, item: WorkItem) => void
  /** Reports toolbar controls of the active board. */
  onToolbarControls?: (projectId: string, controls: KanbanToolbarControls | null) => void
  /** Dictation controls for the New task form (spec dictation-hotkey). */
  dictation?: UseDictationReturn
  desktopDictation?: DesktopDictationControl
  /** Transcript of a toolbar dictation for New task of one project. */
  spoken?: (SpokenTranscript & { projectId: string }) | null
}

function KanbanSessionItem({
  app,
  id,
  version,
  reloadToken,
  listToken,
  active,
  subtasks,
  onUseLocalTaskList,
  onConfigure,
  onConfigureHandoffs,
  onStart,
  onStartDraft,
  onResume,
  onResumeDraft,
  onToolbarControls,
  dictation,
  desktopDictation,
  spoken,
}: {
  app: AppApi
  id: string
  version: number
  reloadToken: number
  listToken: number
  active: boolean
  subtasks: boolean
  onUseLocalTaskList?: (projectId: string) => Promise<void>
  onConfigure: () => void
  onConfigureHandoffs?: (projectId: string) => void
  onStart?: (projectId: string, item: WorkItem) => void
  onStartDraft?: (projectId: string, item: WorkItem) => void
  onResume?: (projectId: string, item: WorkItem) => void
  onResumeDraft?: (projectId: string, item: WorkItem) => void
  onToolbarControls?: (projectId: string, controls: KanbanToolbarControls | null) => void
  dictation?: UseDictationReturn
  desktopDictation?: DesktopDictationControl
  spoken?: SpokenTranscript | null
}): React.JSX.Element {
  const handleControls = useCallback(
    (controls: KanbanToolbarControls | null) => {
      onToolbarControls?.(id, controls)
    },
    [id, onToolbarControls],
  )
  const handleConfigureHandoffs = useCallback(() => {
    onConfigureHandoffs?.(id)
  }, [id, onConfigureHandoffs])
  const handleUseLocalTaskList = useCallback(async (): Promise<void> => {
    await onUseLocalTaskList?.(id)
  }, [id, onUseLocalTaskList])
  const handleStart = useCallback(
    (item: WorkItem) => {
      onStart?.(id, item)
    },
    [id, onStart],
  )
  const handleStartDraft = useCallback(
    (item: WorkItem) => {
      onStartDraft?.(id, item)
    },
    [id, onStartDraft],
  )
  const handleResume = useCallback(
    (item: WorkItem) => {
      onResume?.(id, item)
    },
    [id, onResume],
  )
  const handleResumeDraft = useCallback(
    (item: WorkItem) => {
      onResumeDraft?.(id, item)
    },
    [id, onResumeDraft],
  )

  return (
    <div
      key={`${id}:${version}`}
      className="relative flex min-h-0 flex-1 flex-col"
      style={{ display: active ? 'flex' : 'none' }}
    >
      <KanbanBoard
        key={`${id}:${version}`}
        app={app}
        projectId={id}
        active={active}
        reloadToken={reloadToken}
        listToken={listToken}
        onUseLocalTaskList={onUseLocalTaskList === undefined ? undefined : handleUseLocalTaskList}
        onConfigure={onConfigure}
        onConfigureHandoffs={
          onConfigureHandoffs === undefined ? undefined : handleConfigureHandoffs
        }
        onStart={onStart === undefined ? undefined : handleStart}
        onStartDraft={onStartDraft === undefined ? undefined : handleStartDraft}
        onResume={onResume === undefined ? undefined : handleResume}
        onResumeDraft={onResumeDraft === undefined ? undefined : handleResumeDraft}
        onToolbarControls={onToolbarControls === undefined ? undefined : handleControls}
        dictation={dictation}
        desktopDictation={desktopDictation}
        subtasks={subtasks}
        spoken={spoken}
      />
    </div>
  )
}

/** Lazily visited project boards retain DOM and UI state for this App session. */
export function KanbanSessions({
  app,
  projectIds,
  activeProjectId,
  versions,
  reloads,
  listRequests,
  localFileProjectIds,
  subtaskProjectIds,
  onUseLocalTaskList,
  onConfigure,
  onConfigureHandoffs,
  onStart,
  onStartDraft,
  onResume,
  onResumeDraft,
  onToolbarControls,
  dictation,
  desktopDictation,
  spoken,
}: Props): React.JSX.Element {
  const [sessions, setSessions] = useState<Readonly<Record<string, number>>>({})
  const retained = Object.fromEntries(
    Object.entries(sessions).filter(
      ([id, version]) => projectIds.has(id) && version === (versions[id] ?? 0),
    ),
  )
  if (activeProjectId !== null && projectIds.has(activeProjectId)) {
    retained[activeProjectId] = versions[activeProjectId] ?? 0
  }
  // Adjust before rendering children so an invalidated snapshot is never painted.
  if (
    Object.keys(retained).length !== Object.keys(sessions).length ||
    Object.entries(retained).some(([id, version]) => sessions[id] !== version)
  ) {
    setSessions(retained)
  }
  return (
    <>
      {Object.entries(retained).map(([id, version]) => (
        <KanbanSessionItem
          key={`${id}:${version}`}
          app={app}
          id={id}
          version={version}
          reloadToken={reloads?.[id] ?? 0}
          listToken={listRequests?.[id] ?? 0}
          active={activeProjectId === id}
          subtasks={subtaskProjectIds?.has(id) === true}
          onUseLocalTaskList={localFileProjectIds?.has(id) ? onUseLocalTaskList : undefined}
          onConfigure={onConfigure}
          onConfigureHandoffs={onConfigureHandoffs}
          onStart={onStart}
          onStartDraft={onStartDraft}
          onResume={onResume}
          onResumeDraft={onResumeDraft}
          onToolbarControls={onToolbarControls}
          dictation={dictation}
          desktopDictation={desktopDictation}
          spoken={spoken?.projectId === id ? spoken : null}
        />
      ))}
    </>
  )
}
