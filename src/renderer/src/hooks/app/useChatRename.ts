import type { AppApi, ChatInfo } from '@shared/ipc-contract'
import { useCallback } from 'react'
import type { WorkspaceRuntime } from './useWorkspaceRuntime'

/** Applies main's renamed chat to the stored row, keeping renderer-only fields. */
export function withCustomName(chat: ChatInfo, renamed: ChatInfo): ChatInfo {
  const { customName: _previous, ...rest } = chat
  return renamed.customName === undefined ? rest : { ...rest, customName: renamed.customName }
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
      const renamed = await app.chats.rename(chatId, name)
      applyChatsUpdate((previous) => {
        const chats = previous[renamed.projectId]
        if (chats === undefined || !chats.some((chat) => chat.id === chatId)) return previous
        return {
          ...previous,
          [renamed.projectId]: chats.map((chat) =>
            chat.id === chatId ? withCustomName(chat, renamed) : chat,
          ),
        }
      })
    },
    [app, applyChatsUpdate],
  )
}
