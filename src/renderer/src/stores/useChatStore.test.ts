import type { ChatInfo } from '@shared/ipc-contract'
import { describe, expect, it } from 'vitest'
import { withCustomName } from '../hooks/app/useChatRename'
import { createChatStore, mergeFetchedChats } from './useChatStore'

const chat: ChatInfo = { id: 'c1', projectId: 'p1', name: 'First' }

describe('chat store', () => {
  it('merges stale snapshots without losing a new chat, reviving a closed chat, or changing tree order', () => {
    const store = createChatStore()
    const update = store.getState().setChatsByProject
    const created = { ...chat, id: 'created' }
    const closed = { ...chat, id: 'closed' }
    const fetched = { ...chat, name: 'Updated' }
    const removed = new Set(['closed'])
    update({ p1: [chat, created], p2: [{ ...chat, id: 'other', projectId: 'p2' }] })
    update((previous) => ({
      ...previous,
      p1: mergeFetchedChats(previous.p1, [fetched, closed], removed),
    }))
    expect(store.getState().chatsByProject.p1).toEqual([fetched, created])
    expect(store.getState().chatsByProject.p2[0].id).toBe('other')
  })
})

describe('reported working directory state (spec ssh-session-cwd)', () => {
  it('stores a reported directory only on change and removes it when cleared', () => {
    const store = createChatStore()
    store.getState().setChatReportedCwd('c1', '/home/tomek/a')
    const first = store.getState()
    expect(first.chatReportedCwds).toEqual({ c1: '/home/tomek/a' })
    store.getState().setChatReportedCwd('c1', '/home/tomek/a')
    expect(store.getState()).toBe(first)
    store.getState().setChatReportedCwd('c1', '')
    expect(store.getState().chatReportedCwds).toEqual({})
    expect(store.getState().chatTerminalTitles).toEqual({})
  })
})

describe('session titles state (spec session-titles)', () => {
  it('stores terminal titles only on change and removes them when cleared', () => {
    const store = createChatStore()
    store.getState().setChatTerminalTitle('c1', 'Fix login bug')
    const first = store.getState()
    expect(first.chatTerminalTitles).toEqual({ c1: 'Fix login bug' })
    store.getState().setChatTerminalTitle('c1', 'Fix login bug')
    expect(store.getState()).toBe(first)
    store.getState().setChatTerminalTitle('c1', '')
    expect(store.getState().chatTerminalTitles).toEqual({})
    const cleared = store.getState()
    store.getState().setChatTerminalTitle('c1', '')
    expect(store.getState()).toBe(cleared)
  })

  it('applies a confirmed rename while keeping renderer-only fields', () => {
    const chat: ChatInfo = { id: 'c1', projectId: 'p1', name: '[bash]', status: 'running' }
    const renamed = withCustomName(chat, {
      id: 'c1',
      projectId: 'p1',
      name: '[bash]',
      customName: 'Build',
    })
    expect(renamed).toEqual({ ...chat, customName: 'Build' })
    expect(withCustomName(renamed, { id: 'c1', projectId: 'p1', name: '[bash]' })).toEqual(chat)
  })
})
