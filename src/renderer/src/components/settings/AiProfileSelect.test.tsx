import type { AgentProfile } from '@shared/ipc-contract'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TEST_ID } from '../../lib/test-ids'
import { createAppApiStub } from '../../test/app-api-stub'
import { ConsumerAiProfileSetting } from './AiProfileSelect'

// Spec ai-profiles rule 13: a feature settings page shows `AI profile` with
// `Use default (<name or none>)` and every profile with headless mode.

afterEach(cleanup)

const chatOnly: AgentProfile = { id: 'c', name: 'ChatOnly', executable: 'x', args: ['{prompt}'] }
const fast: AgentProfile = { ...chatOnly, id: 'f', name: 'Fast', headlessArgs: ['{prompt}'] }

describe('consumer AI profile selector', () => {
  it('offers Use default and headless profiles and saves the app selection of the consumer', async () => {
    const app = createAppApiStub()
    vi.mocked(app.agentProfiles.libraryGet).mockResolvedValue({
      version: 1,
      profiles: [chatOnly, fast],
    })
    vi.mocked(app.ai.selectionGet).mockResolvedValue({
      version: 1,
      defaultProfileId: null,
      consumers: { other: 'f' },
    })
    render(<ConsumerAiProfileSetting app={app} consumerId="test.summary" />)
    const select = (await screen.findByTestId(
      TEST_ID.settingsAiConsumerSelect,
    )) as HTMLSelectElement
    await waitFor(() => expect(select.disabled).toBe(false))
    expect([...select.options].map((option) => option.textContent)).toEqual([
      'Use default (none)',
      'Fast',
    ])
    expect(screen.getByText(/No AI profile applies/)).toBeTruthy()
    fireEvent.change(select, { target: { value: 'f' } })
    await waitFor(() =>
      expect(app.ai.selectionSet).toHaveBeenCalledWith({
        defaultProfileId: null,
        consumers: { other: 'f', 'test.summary': 'f' },
      }),
    )
    await waitFor(() => expect(screen.queryByText(/No AI profile applies/)).toBeNull())
  })

  it('keeps a selection saved elsewhere after the page loaded', async () => {
    const app = createAppApiStub()
    vi.mocked(app.agentProfiles.libraryGet).mockResolvedValue({
      version: 1,
      profiles: [chatOnly, fast],
    })
    vi.mocked(app.ai.selectionGet)
      .mockResolvedValueOnce({ version: 1, defaultProfileId: null, consumers: {} })
      .mockResolvedValue({ version: 1, defaultProfileId: 'f', consumers: { other: 'f' } })
    render(<ConsumerAiProfileSetting app={app} consumerId="test.summary" />)
    const select = (await screen.findByTestId(
      TEST_ID.settingsAiConsumerSelect,
    )) as HTMLSelectElement
    await waitFor(() => expect(select.disabled).toBe(false))
    fireEvent.change(select, { target: { value: 'f' } })
    await waitFor(() =>
      expect(app.ai.selectionSet).toHaveBeenCalledWith({
        defaultProfileId: 'f',
        consumers: { other: 'f', 'test.summary': 'f' },
      }),
    )
  })
})
