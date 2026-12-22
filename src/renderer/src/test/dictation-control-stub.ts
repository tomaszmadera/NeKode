import { vi } from 'vitest'
import type { UseDictationReturn } from '../hooks/useDictation'

/** An idle dictation control whose calls do nothing. */
export function dictationControl(overrides: Partial<UseDictationReturn> = {}): UseDictationReturn {
  const inserted = new Set<string>()
  return {
    state: 'idle',
    chatId: null,
    destination: null,
    result: null,
    durationSeconds: 0,
    orphanedTranscripts: [],
    isRecording: false,
    isTranscribing: false,
    isBusy: false,
    error: null,
    warning: null,
    rawText: null,
    text: null,
    hasModifiedTranscript: false,
    reverted: false,
    start: vi.fn(async () => {}),
    stop: vi.fn(async () => {}),
    cancel: vi.fn(async () => {}),
    reset: vi.fn(),
    revertToRaw: vi.fn(),
    restoreEdited: vi.fn(),
    setActiveChatId: vi.fn(),
    setTargetMounted: vi.fn(),
    dismissOrphaned: vi.fn(),
    consumeOrphaned: vi.fn(() => null),
    subscribeLevel: vi.fn(() => () => {}),
    markInserted: (id: string) => {
      inserted.add(id)
    },
    isInserted: (id: string) => inserted.has(id),
    ...overrides,
  }
}
