import type { ChatInfo, TaskProgressSnapshot } from '@shared/ipc-contract'
import { createContext, useContext } from 'react'
import { useStore } from 'zustand'
import { createStore } from 'zustand/vanilla'
import type { ChatAttention } from '../lib/chat-attention'
import { resolveUpdate, type StoreUpdate } from './store-update'

interface ChatState {
  chatsByProject: Record<string, ChatInfo[]>
  // A missing entry is not loaded yet, so it must not show the empty-chat state.
  loadedChatProjectIds: ReadonlySet<string>
  selectedChatId: string | null
  selectionNonce: number
  liveChatIds: ReadonlySet<string>
  // Attention and activity last for this renderer run and are never persisted.
  chatAttention: Record<string, ChatAttention>
  chatActivity: ReadonlySet<string>
  // Chats whose terminal did not start (spawn error or held launch).
  failedChatIds: ReadonlySet<string>
  // Cleaned OSC 0/2 titles of live chat terminals (spec session-titles
  // Behaviour 3-6): renderer memory only, never persisted.
  chatTerminalTitles: Record<string, string>
  // Working directories reported by live chat terminals through OSC 7 (spec
  // ssh-session-cwd Invariant 6): renderer memory only, never persisted.
  chatReportedCwds: Record<string, string>
  taskSnapshots: Record<string, TaskProgressSnapshot>
}

interface ChatActions {
  setChatsByProject: (update: StoreUpdate<ChatState['chatsByProject']>) => void
  setLoadedChatProjectIds: (update: StoreUpdate<ChatState['loadedChatProjectIds']>) => void
  setSelectedChatId: (update: StoreUpdate<ChatState['selectedChatId']>) => void
  setSelectionNonce: (update: StoreUpdate<ChatState['selectionNonce']>) => void
  setLiveChatIds: (update: StoreUpdate<ChatState['liveChatIds']>) => void
  setChatAttention: (update: StoreUpdate<ChatState['chatAttention']>) => void
  setChatActivity: (update: StoreUpdate<ChatState['chatActivity']>) => void
  setFailedChatIds: (update: StoreUpdate<ChatState['failedChatIds']>) => void
  setTaskSnapshots: (update: StoreUpdate<ChatState['taskSnapshots']>) => void
  /** Stores one chat's cleaned terminal title; an empty title removes it. */
  setChatTerminalTitle: (chatId: string, title: string) => void
  /** Stores one chat's reported working directory; an empty path removes it. */
  setChatReportedCwd: (chatId: string, path: string) => void
}

function initialState(): ChatState {
  return {
    chatsByProject: {},
    loadedChatProjectIds: new Set(),
    selectedChatId: null,
    selectionNonce: 0,
    liveChatIds: new Set(),
    chatAttention: {},
    chatActivity: new Set(),
    failedChatIds: new Set(),
    chatTerminalTitles: {},
    chatReportedCwds: {},
    taskSnapshots: {},
  }
}

export type ChatStore = ChatState & ChatActions

// A chats:list response is a snapshot that can predate mutations the renderer
// already applied: a concurrent create lands after the snapshot was taken, a
// close lands before a response that still carries the chat. Replacing the
// known list with such a snapshot transiently drops a chat whose session view
// is alive (the ChatWorkspace eviction effect then disposes its xterm and
// scrollback) or resurrects a closed chat. Merge instead: fetched entries
// update their id in place (preserving tree order), known entries the
// snapshot predates are kept, and tombstoned ids (closed by this renderer in
// this session) never come back.
export function mergeFetchedChats(
  known: ChatInfo[],
  fetched: ChatInfo[],
  removedChatIds: ReadonlySet<string>,
): ChatInfo[] {
  const byId = new Map(known.map((chat) => [chat.id, chat] as const))
  for (const chat of fetched) byId.set(chat.id, chat)
  for (const chatId of removedChatIds) byId.delete(chatId)
  return [...byId.values()]
}

/**
 * One chat's entry set to `value`, or removed when `value` is empty. Returns
 * the same record when nothing changes, so subscribers do not re-render.
 */
function withEntry(
  record: Record<string, string>,
  chatId: string,
  value: string,
): Record<string, string> {
  const current = record[chatId]
  if (value.length === 0) {
    if (current === undefined) return record
    const next = { ...record }
    delete next[chatId]
    return next
  }
  if (current === value) return record
  return { ...record, [chatId]: value }
}

export function createChatStore() {
  return createStore<ChatStore>()((set) => ({
    ...initialState(),
    setChatsByProject: (update) =>
      set((state) => ({ chatsByProject: resolveUpdate(update, state.chatsByProject) })),
    setLoadedChatProjectIds: (update) =>
      set((state) => ({ loadedChatProjectIds: resolveUpdate(update, state.loadedChatProjectIds) })),
    setSelectedChatId: (update) =>
      set((state) => ({ selectedChatId: resolveUpdate(update, state.selectedChatId) })),
    setSelectionNonce: (update) =>
      set((state) => ({ selectionNonce: resolveUpdate(update, state.selectionNonce) })),
    setLiveChatIds: (update) =>
      set((state) => ({ liveChatIds: resolveUpdate(update, state.liveChatIds) })),
    setChatAttention: (update) =>
      set((state) => ({ chatAttention: resolveUpdate(update, state.chatAttention) })),
    setChatActivity: (update) =>
      set((state) => ({ chatActivity: resolveUpdate(update, state.chatActivity) })),
    setFailedChatIds: (update) =>
      set((state) => ({ failedChatIds: resolveUpdate(update, state.failedChatIds) })),
    setTaskSnapshots: (update) =>
      set((state) => ({ taskSnapshots: resolveUpdate(update, state.taskSnapshots) })),
    // Unchanged titles return the same state, so navigation does not re-render.
    setChatTerminalTitle: (chatId, title) =>
      set((state) => {
        const next = withEntry(state.chatTerminalTitles, chatId, title)
        return next === state.chatTerminalTitles ? state : { chatTerminalTitles: next }
      }),
    setChatReportedCwd: (chatId, path) =>
      set((state) => {
        const next = withEntry(state.chatReportedCwds, chatId, path)
        return next === state.chatReportedCwds ? state : { chatReportedCwds: next }
      }),
  }))
}

export type ChatStoreApi = ReturnType<typeof createChatStore>
export const ChatStoreContext = createContext<ChatStoreApi | null>(null)

/** The store itself, for event handlers that read current state once. */
export function useChatStoreApi(): ChatStoreApi {
  const store = useContext(ChatStoreContext)
  if (store === null) throw new Error('useChatStoreApi requires ProjectChatStoresProvider.')
  return store
}

export function useChatStore<T>(selector: (state: ChatStore) => T): T {
  const store = useContext(ChatStoreContext)
  if (store === null) throw new Error('useChatStore requires ProjectChatStoresProvider.')
  return useStore(store, selector)
}
