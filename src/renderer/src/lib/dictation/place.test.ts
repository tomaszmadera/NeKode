import { describe, expect, it } from 'vitest'
import { dictationBusyReason, dictationPlace } from './place'

// Expected results: spec kanban-ai-dictation, Task from the toolbar microphone, rule 6.

describe('dictationPlace', () => {
  it.each([
    [{ kind: 'chat', chatId: 'c1' }, 'chat'],
    [{ kind: 'quick-notes' }, 'quick-notes'],
    [{ kind: 'kanban-task' }, 'new-task'],
    [{ kind: 'kanban-task-ai' }, 'new-task'],
  ] as const)('names the surface of a take: %o', (destination, place) => {
    expect(dictationPlace({ isBusy: true, destination })).toBe(place)
    expect(dictationPlace({ isBusy: false, destination })).toBeNull()
  })

  it('lasts while a surface holds the dictation, also after the take', () => {
    const held = { heldBy: 'board-toolbar' } as const
    expect(dictationPlace({ ...held, isBusy: false })).toBe('board-toolbar')
    expect(dictationPlace({ ...held, isBusy: true, destination: { kind: 'kanban-task-ai' } })).toBe(
      'board-toolbar',
    )
  })

  it('says where it runs and to finish it first', () => {
    expect(dictationBusyReason('board-toolbar')).toBe(
      'Dictation is active beside New task. Finish it first.',
    )
  })
})
