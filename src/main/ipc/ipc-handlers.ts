import type { DictationResult } from '@shared/contracts/dictation-contract'
import type { NotificationsSnapshot } from '@shared/contracts/notifications-contract'
import type { PluginsChangedEvent } from '@shared/contracts/plugins-contract'
import {
  type ActionsChangedEvent,
  APP_STATE_KEY,
  IPC_CHANNEL,
  PROJECT_PLUGINS_KEY_PREFIX,
  projectColorKey,
  projectHandoffDirKey,
  projectMainBranchesKey,
  projectShellKey,
  projectWslShellsKey,
  type ResumeSourcesChanged,
  type TaskProgressChangedEvent,
} from '@shared/ipc-contract'
import { AppError, type AppErrorPayload, toTransportError } from '@shared/ipc-error'
import type { SourcePosition } from '@shared/terminal-file-link'
import { dialog, type IpcMain, type IpcMainInvokeEvent } from 'electron'
import { type InvokeSenderInfo, isTrustedSender } from '../security/sender-guard'
import { type CapturableContents, copyWindowScreenshot } from '../window/window-screenshot'
import { buildValidatedChannels, type ValidatedChannel } from './ipc-validation'
import type { AppServices } from './service-registry'

// All channels are served by real services behind validated payloads (Stage 2
// persistence, Stage 3 terminals/git). Terminal data/exit events are pushed to
// the renderer through the injectable broadcast hook (the real one targets
// every BrowserWindow webContents).

export interface RegisterHandlersOptions {
  /** Native directory picker; injectable for tests. */
  showOpenDialog?: typeof dialog.showOpenDialog
  /**
   * Renderer URLs allowed to invoke IPC (the loaded document or the dev
   * server root). Fail closed: with an empty list every invoke is rejected.
   */
  trustedRendererUrls?: readonly string[]
  /**
   * Main → renderer event fan-out for terminals:data / terminals:exit
   * (channel, chatId, payload). Injectable for tests; main/index.ts targets
   * every BrowserWindow webContents.
   */
  broadcast?: (channel: string, chatId: string, payload: string | number) => void
  broadcastDictation?: (result: DictationResult) => void
  /** taskProgress:changed fan-out to every trusted window (spec Behaviour 22). */
  broadcastTaskProgress?: (event: TaskProgressChangedEvent) => void
  broadcastResumeSources?: (event: ResumeSourcesChanged) => void
  /** plugins:changed fan-out to every trusted window (plugin-system Data/API). */
  broadcastPlugins?: (event: PluginsChangedEvent) => void
  /** notifications:changed fan-out to every trusted window (notifications spec rule 5). */
  broadcastNotifications?: (snapshot: NotificationsSnapshot) => void
  /** actions:changed fan-out to every trusted window (project-actions-file Behaviour 18). */
  broadcastActions?: (event: ActionsChangedEvent) => void
  /** Main-owned window identity. No renderer window/key/path is accepted. */
  desktopWindow?: (event: IpcMainInvokeEvent) => string | null
  /**
   * Opens or focuses the read-only preview window of one project file
   * (file-preview-window Behaviour 2-4). Main validates the path.
   */
  openPreviewWindow?: (
    projectId: string,
    relativePath: string,
    position?: SourcePosition,
  ) => Promise<void>
  /**
   * True for the webContents of a file preview window. Those windows never
   * reach the main-window channels, even when their URL would pass the URL
   * check (the dev-server root accepts any query).
   */
  isPreviewSender?: (webContentsId: number) => boolean
  /** Window screenshot sink; injectable for tests (default writes the Electron clipboard). */
  copyWindowScreenshot?: (contents: CapturableContents) => Promise<void>
}

export function registerAppIpcHandlers(
  ipcMain: IpcMain,
  services: AppServices,
  options: RegisterHandlersOptions = {},
): void {
  const trustedRendererUrls = options.trustedRendererUrls ?? []
  const showOpenDialog = options.showOpenDialog ?? dialog.showOpenDialog
  const broadcast = options.broadcast ?? (() => undefined)
  services.dictation.onResult((result) => options.broadcastDictation?.(result))
  services.taskProgress.onChanged((event) => options.broadcastTaskProgress?.(event))
  services.resumeSources.onChanged((event) => options.broadcastResumeSources?.(event))
  services.plugins.onChanged((event) => options.broadcastPlugins?.(event))
  services.notifications.onChanged((snapshot) => options.broadcastNotifications?.(snapshot))
  services.actions.onChanged((event) => options.broadcastActions?.(event))

  const validated = new Map<string, ValidatedChannel>()
  for (const entry of buildValidatedChannels(services)) {
    validated.set(entry.channel, entry)
  }

  function assertTrustedSender(event: IpcMainInvokeEvent, channel: string): void {
    const senderFrame = event.senderFrame
    const info: InvokeSenderInfo = {
      url: senderFrame?.url ?? null,
      isMainFrame:
        senderFrame !== null &&
        senderFrame !== undefined &&
        senderFrame === (event.sender as unknown as { mainFrame?: unknown }).mainFrame,
    }
    const senderId = (event.sender as unknown as { id?: unknown }).id
    const fromPreviewWindow =
      typeof senderId === 'number' && options.isPreviewSender?.(senderId) === true
    if (fromPreviewWindow || !isTrustedSender(info, trustedRendererUrls)) {
      throw new AppError('validation', 'Rejected untrusted IPC sender.', channel)
    }
  }

  function handle(
    channel: string,
    run: (payload: unknown[], event: IpcMainInvokeEvent) => unknown,
  ): void {
    ipcMain.handle(channel, (event: IpcMainInvokeEvent, ...payload: unknown[]) => {
      try {
        assertTrustedSender(event, channel)
        const result = run(payload, event)
        if (result instanceof Promise) {
          // Async service failures serialize like sync ones: the typed
          // AppError becomes the transport payload, never a raw rejection
          // (spec Errors: no raw stack traces over the bridge).
          return result.catch((error: unknown) => {
            if (!(error instanceof AppError)) {
              console.error(`[ipc] ${channel} failed:`, error)
            }
            throw toTransportError(error, channel)
          })
        }
        return result
      } catch (error) {
        // Full error details stay on the main side; the renderer receives the
        // sanitized typed payload (ipc-error.ts).
        if (!(error instanceof AppError)) {
          console.error(`[ipc] ${channel} failed:`, error)
        }
        throw toTransportError(error, channel)
      }
    })
  }

  // projects:add is special: the directory dialog opens in main. Its payload
  // is empty; a user cancel resolves null (renderer contract). The dialog
  // resumes from the last confirmed directory (spec handoff-resume-flow
  // Behaviour 1), which is persisted before the add attempt: a failed add
  // still leaves the user's dialog choice remembered.
  handle(IPC_CHANNEL.projectsAdd, (payload) => {
    const entry = validated.get(IPC_CHANNEL.projectsAdd)
    if (!entry) throw new AppError('validation', 'Project add validation is unavailable.')
    entry.parse(payload)
    const defaultPath = services.state.get(APP_STATE_KEY.projectsLastDirectory)
    return showOpenDialog({
      properties: ['openDirectory'],
      title: 'Add Project',
      defaultPath: defaultPath ?? undefined,
    }).then((result) => {
      if (result.canceled || result.filePaths.length === 0) {
        return null
      }
      const chosen = result.filePaths[0]
      services.state.set(APP_STATE_KEY.projectsLastDirectory, chosen)
      return services.projects.add(chosen)
    })
  })

  // projects:remove tears down the removed project's terminal sessions and
  // background action children. Chat ids are resolved before the cascade
  // (the FK wipes the rows). Children are stopped only after the delete
  // succeeds, from the in-memory set the cascade cannot see.
  handle(IPC_CHANNEL.projectsRemove, (payload) => {
    const entry = validated.get(IPC_CHANNEL.projectsRemove)
    if (!entry) throw new AppError('validation', 'Project removal validation is unavailable.')
    const args = entry.parse(payload)
    const projectId = args[0]
    if (typeof projectId !== 'string') {
      throw new AppError('validation', 'projects:remove arg[0] must be a string')
    }
    const chatIds = services.chats.list(projectId).map((chat) => chat.id)
    // Preserve legacy definitions before deleting their project or any chats.
    // Migration failure must leave both persistent rows and running sessions intact.
    services.agentProfiles.libraryGet()
    const result = services.projects.remove(projectId)
    // An in-flight Start must not spawn into the project that was just removed.
    services.kanban.dropLaunchProject(projectId)
    // Deleting a project deletes its AI overrides (spec ai-profiles rule 18).
    // First, so a failing later cleanup cannot leave an override that blocks
    // a profile change in a project that no longer exists.
    services.ai.cleanupProject(projectId)
    // Its plugin overrides (with any `aiProfile` value) go too (rule 18).
    services.state.delete(`${PROJECT_PLUGINS_KEY_PREFIX}${projectId}`)
    // The removed project's per-project settings have no owner anymore (spec
    // handoff-resume-flow Behaviour 8, project-shell-selection Behaviour 9).
    // The FK cascade cannot reach app_state.
    services.state.delete(projectHandoffDirKey(projectId))
    services.state.delete(projectShellKey(projectId))
    services.state.delete(projectWslShellsKey(projectId))
    services.state.delete(projectColorKey(projectId))
    services.state.delete(projectMainBranchesKey(projectId))
    services.kanban.cleanupProject(projectId)
    services.taskProgress.cleanupProject(projectId)
    services.resumeSources.dropProject(projectId)
    services.agentProfiles.cleanupProject(projectId)
    services.actions.stopForProject(projectId)
    for (const chatId of chatIds) {
      services.terminals.terminate(chatId)
    }
    services.terminals.terminateProjectBottom(projectId)
    return result
  })

  // chats:remove is the terminal-exit close flow (spec Behaviour 11): the chat
  // row is deleted and its terminal session record is dropped here in main
  // (the PTY is already dead in this flow; terminate stays idempotent).
  // Application quit never reaches this handler — quit teardown suppresses
  // terminals:exit forwarding (TerminalService.terminateAll) so the renderer
  // never starts this close flow while quitting (spec Behaviour 8).
  handle(IPC_CHANNEL.chatsRemove, (payload) => {
    const entry = validated.get(IPC_CHANNEL.chatsRemove)
    if (!entry) throw new AppError('validation', 'Chat removal validation is unavailable.')
    const args = entry.parse(payload)
    const chatId = args[0]
    if (typeof chatId !== 'string') {
      throw new AppError('validation', 'chats:remove arg[0] must be a string')
    }
    services.chats.remove(chatId)
    services.terminals.terminate(chatId)
  })

  handle(IPC_CHANNEL.dictationDesktopActivate, (payload, event) => {
    const entry = validated.get(IPC_CHANNEL.dictationDesktopActivate)
    if (!entry) throw new AppError('validation', 'Desktop activation validation is unavailable.')
    entry.parse(payload)
    const handle = options.desktopWindow?.(event)
    if (!handle)
      throw new AppError(
        'validation',
        'The owning NeKode window is unavailable. Select its prompt and try again.',
      )
    return services.dictation.desktopActivate(handle)
  })

  handle(IPC_CHANNEL.filesOpenInWindow, (payload) => {
    const entry = validated.get(IPC_CHANNEL.filesOpenInWindow)
    if (!entry) throw new AppError('validation', 'Preview window validation is unavailable.')
    const [projectId, relativePath, position] = entry.parse(payload) as [
      string,
      string,
      SourcePosition?,
    ]
    if (!options.openPreviewWindow) {
      throw new AppError(
        'validation',
        'Preview windows are unavailable.',
        IPC_CHANNEL.filesOpenInWindow,
      )
    }
    return position === undefined
      ? options.openPreviewWindow(projectId, relativePath)
      : options.openPreviewWindow(projectId, relativePath, position)
  })

  // window:copyScreenshot captures the invoking window: the sender guard has
  // already rejected preview windows and untrusted frames, so the sender is
  // the main window (window-screenshot-terminal-clipboard Data / API).
  handle(IPC_CHANNEL.windowCopyScreenshot, (payload, event) => {
    const entry = validated.get(IPC_CHANNEL.windowCopyScreenshot)
    if (!entry) throw new AppError('validation', 'Screenshot validation is unavailable.')
    entry.parse(payload)
    return (options.copyWindowScreenshot ?? copyWindowScreenshot)(event.sender)
  })

  for (const [channel, entry] of validated) {
    if (
      channel === IPC_CHANNEL.filesOpenInWindow ||
      channel === IPC_CHANNEL.windowCopyScreenshot ||
      channel === IPC_CHANNEL.dictationDesktopActivate ||
      channel === IPC_CHANNEL.projectsAdd ||
      channel === IPC_CHANNEL.projectsRemove ||
      channel === IPC_CHANNEL.chatsRemove
    ) {
      continue
    }
    handle(channel, (payload, event) => {
      const args = entry.parse(payload)
      return entry.invoke(args, { senderId: senderIdOf(event, channel) })
    })
  }

  // Terminal session events (main → renderer), keyed by chatId so hidden
  // chat terminals keep receiving their own data (spec Edge cases). Exit
  // events drive the renderer-side chat close flow (spec Behaviour 11); the
  // TerminalService suppresses them during quit teardown so quitting can
  // never delete chats (spec Behaviour 8).
  services.terminals.onData((chatId, data) => {
    broadcast(IPC_CHANNEL.terminalsData, chatId, data)
  })
  services.terminals.onExit((chatId, exitCode) => {
    broadcast(IPC_CHANNEL.terminalsExit, chatId, exitCode)
  })
}

/** The sending webContents id; a sender without one is refused, never defaulted. */
function senderIdOf(event: IpcMainInvokeEvent, channel: string): number {
  const id = (event.sender as unknown as { id?: unknown }).id
  if (typeof id !== 'number') {
    throw new AppError('validation', 'Rejected untrusted IPC sender.', channel)
  }
  return id
}

export type { AppErrorPayload }
