import type { AppApi, ChatInfo } from '@shared/ipc-contract'
import { useCallback } from 'react'
import { errorMessage } from '../../lib/app-error-message'
import type { WorkspaceRuntime } from './useWorkspaceRuntime'

/** Applies main's renamed chat to the stored row, keeping renderer-only fields. */
export function withCustomName(chat: ChatInfo, renamed: ChatInfo): ChatInfo {
  const { customName: _previous, ...rest } = chat
  return renamed.customName === undefined ? rest : { ...rest, customName: renamed.customName }
}

/** Applies main's hidden flag to the stored row, keeping every other field. */
function withHidden(chat: ChatInfo, stored: ChatInfo): ChatInfo {
  const { hidden: _previous, ...rest } = chat
  return stored.hidden === undefined ? rest : { ...rest, hidden: true }
}

function applyStoredChat(
  applyChatsUpdate: WorkspaceRuntime['applyChatsUpdate'],
  stored: ChatInfo,
  merge: (chat: ChatInfo, stored: ChatInfo) => ChatInfo,
): void {
  applyChatsUpdate((previous) => {
    const chats = previous[stored.projectId]
    if (chats === undefined || !chats.some((chat) => chat.id === stored.id)) return previous
    return {
      ...previous,
      [stored.projectId]: chats.map((chat) => (chat.id === stored.id ? merge(chat, stored) : chat)),
    }
  })
}

/**
 * Hides or shows a session (spec left-panel, Session tile and groups). Like a
 * rename, only the value main stored reaches the list, so a failed write
 * changes nothing and is reported in the notice.
 */
export function useChatHidden({
  app,
  applyChatsUpdate,
  setNotice,
}: WorkspaceRuntime): (chatId: string, hidden: boolean) => void {
  return useCallback(
    (chatId: string, hidden: boolean): void => {
      app.chats.setHidden(chatId, hidden).then(
        (stored) => applyStoredChat(applyChatsUpdate, stored, withHidden),
        (error: unknown) =>
          setNotice(
            errorMessage(
              error,
              hidden ? 'Failed to hide the session.' : 'Failed to show the session.',
            ),
          ),
      )
    },
    [app, applyChatsUpdate, setNotice],
  )
}

/**
 * Manual session rename (spec session-titles Behaviour 8-10): main validates
 * and stores the name; only its confirmed result updates the chat list, so a
 * failed write never changes the label. Errors propagate to the editor.
 * The update goes through the runtime so its chat-list ref stays in step
 * with the store (the close flow reads that ref).
 */
export function useChatRename(
  app: AppApi,
  applyChatsUpdate: WorkspaceRuntime['applyChatsUpdate'],
): (chatId: string, name: string | null) => Promise<void> {
  return useCallback(
    async (chatId: string, name: string | null): Promise<void> => {
      applyStoredChat(applyChatsUpdate, await app.chats.rename(chatId, name), withCustomName)
    },
    [app, applyChatsUpdate],
  )
}
