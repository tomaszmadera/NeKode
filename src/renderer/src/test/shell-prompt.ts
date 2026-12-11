import type { AppApi } from '@shared/ipc-contract'
import { act, waitFor } from '@testing-library/react'
import { expect, vi } from 'vitest'

/**
 * Plays a shell's first prompt, with bracketed paste enabled, into the newest
 * view subscribed to `sessionId` (stubbed `app.terminals.onData`). Queued action
 * commands wait for this shell readiness (NEKODE-220), so a test that expects
 * delivery must emit it; the readiness gate itself is tested in ChatTerminal.
 */
export async function emitShellPrompt(app: AppApi, sessionId: string): Promise<void> {
  const subscriptions = (): Array<(data: string) => void> =>
    vi
      .mocked(app.terminals.onData)
      .mock.calls.filter(([id]) => id === sessionId)
      .map(([, listener]) => listener)
  await waitFor(() => expect(subscriptions().length).toBeGreaterThan(0))
  act(() => {
    subscriptions().at(-1)?.('\x1b[?2004h$ ')
  })
}
