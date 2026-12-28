import type { DictationDestination } from '@shared/contracts/dictation-contract'

// Where the one dictation of the app runs (spec kanban-ai-dictation, Task from
// the toolbar microphone, rule 6). It lasts from the recording to the end of
// the AI run that writes a task from it.

export type DictationPlace = 'board-toolbar' | 'new-task' | 'chat' | 'quick-notes'

const BUSY: Record<DictationPlace, string> = {
  'board-toolbar': 'Dictation is active beside New task. Finish it first.',
  'new-task': 'Dictation is active in the New task form. Finish it first.',
  chat: 'Dictation is active in a chat. Finish it first.',
  'quick-notes': 'Dictation is active in Quick notes. Finish it first.',
}

/** Why another dictation does not start while one runs in `place`. */
export function dictationBusyReason(place: DictationPlace): string {
  return BUSY[place]
}

export interface DictationActivity {
  isBusy: boolean
  destination?: DictationDestination | null
  /** Set by a surface that uses the dictation beyond the take itself. */
  heldBy?: DictationPlace | null
}

/** Where the dictation runs now; null when another one can start. */
export function dictationPlace({
  isBusy,
  destination,
  heldBy,
}: DictationActivity): DictationPlace | null {
  if (heldBy) return heldBy
  if (!isBusy) return null
  switch (destination?.kind) {
    case 'quick-notes':
      return 'quick-notes'
    case 'kanban-task':
    case 'kanban-task-ai':
      return 'new-task'
    default:
      return 'chat'
  }
}
