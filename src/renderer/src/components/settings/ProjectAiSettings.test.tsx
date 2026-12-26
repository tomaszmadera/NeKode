import type { AgentProfile } from '@shared/ipc-contract'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TEST_ID } from '../../lib/test-ids'
import { createAppApiStub } from '../../test/app-api-stub'
import { ProjectAiSettings } from './ProjectAiSettings'

// Spec ai-profiles rules 14-16. The consumer list comes from main; a
// test-only consumer stands in until NEKODE-226 adds the first product one.

afterEach(cleanup)

const chatOnly: AgentProfile = { id: 'c', name: 'ChatOnly', executable: 'x', args: ['{prompt}'] }
const fast: AgentProfile = { ...chatOnly, id: 'f', name: 'Fast', headlessArgs: ['{prompt}'] }
const smart: AgentProfile = { ...chatOnly, id: 's', name: 'Smart', headlessArgs: ['{prompt}'] }
const consumer = { id: 'test.summary', label: 'Test summary', description: 'Test only.' }

function harness(consumers = true) {
  const app = createAppApiStub()
  vi.mocked(app.agentProfiles.libraryGet).mockResolvedValue({
    version: 1,
    profiles: [chatOnly, fast, smart],
  })
  vi.mocked(app.ai.selectionGet).mockResolvedValue({
    version: 1,
    defaultProfileId: 'f',
    consumers: {},
  })
  vi.mocked(app.ai.consumersList).mockResolvedValue(
    consumers
      ? [{ consumer, profileId: 'f', profileName: 'Fast', source: 'app-default' as const }]
      : [],
  )
  render(<ProjectAiSettings app={app} projectId="p1" />)
  return app
}

describe('Project Settings headless overrides', () => {
  it('overrides the default AI profile with inherited labels and headless profiles only', async () => {
    const app = harness()
    const select = (await screen.findByTestId(
      TEST_ID.settingsAiProjectDefault,
    )) as HTMLSelectElement
    expect([...select.options].map((option) => option.textContent)).toEqual([
      'Use app default (Fast)',
      'Fast',
      'Smart',
    ])
    expect(screen.getByText('Changes here apply at once, without Save.')).toBeTruthy()
    expect(screen.getByLabelText('Test summary')).toBeTruthy()
    expect(
      [...(screen.getByLabelText('Test summary') as HTMLSelectElement).options][0].textContent,
    ).toBe('Use default (Fast)')
    expect(screen.getByTestId(TEST_ID.settingsAiEffective).textContent).toBe(
      'Uses Fast (from the app default).',
    )
    vi.mocked(app.ai.consumersList).mockResolvedValue([
      { consumer, profileId: 's', profileName: 'Smart', source: 'project-default' },
    ])
    fireEvent.change(select, { target: { value: 's' } })
    await waitFor(() =>
      expect(app.ai.projectSelectionSet).toHaveBeenCalledWith('p1', {
        defaultProfileId: 's',
        consumers: {},
      }),
    )
    await waitFor(() =>
      expect(screen.getByTestId(TEST_ID.settingsAiEffective).textContent).toBe(
        "Uses Smart (from this project's default).",
      ),
    )
    expect(
      [...(screen.getByLabelText('Test summary') as HTMLSelectElement).options][0].textContent,
    ).toBe('Use default (Smart)')
  })

  it('overrides one consumer and clears the override back to inheritance', async () => {
    const app = harness()
    const select = (await screen.findByLabelText('Test summary')) as HTMLSelectElement
    fireEvent.change(select, { target: { value: 's' } })
    await waitFor(() =>
      expect(app.ai.projectSelectionSet).toHaveBeenLastCalledWith('p1', {
        defaultProfileId: null,
        consumers: { 'test.summary': 's' },
      }),
    )
    fireEvent.change(select, { target: { value: '' } })
    await waitFor(() =>
      expect(app.ai.projectSelectionSet).toHaveBeenLastCalledWith('p1', {
        defaultProfileId: null,
        consumers: {},
      }),
    )
  })

  it('keeps a project override saved elsewhere after the page loaded', async () => {
    const app = harness()
    const select = (await screen.findByLabelText('Test summary')) as HTMLSelectElement
    vi.mocked(app.ai.projectSelectionGet).mockResolvedValue({
      version: 1,
      defaultProfileId: 'f',
      consumers: {},
    })
    fireEvent.change(select, { target: { value: 's' } })
    await waitFor(() =>
      expect(app.ai.projectSelectionSet).toHaveBeenLastCalledWith('p1', {
        defaultProfileId: 'f',
        consumers: { 'test.summary': 's' },
      }),
    )
  })

  it('shows the default selector without individual overrides for an empty consumer registry', async () => {
    harness(false)
    expect(await screen.findByTestId(TEST_ID.settingsAiProjectDefault)).toBeTruthy()
    expect(screen.queryByRole('region', { name: 'AI features' })).toBeNull()
  })

  it('shows a stored selection error instead of an empty form', async () => {
    const app = createAppApiStub()
    vi.mocked(app.ai.projectSelectionGet).mockRejectedValue({
      nekodeAppError: true,
      code: 'validation',
      message: 'The stored AI profile selection of Web is invalid.',
    })
    render(<ProjectAiSettings app={app} projectId="p1" />)
    expect((await screen.findByRole('alert')).textContent).toContain('is invalid')
    expect(screen.queryByTestId(TEST_ID.settingsAiProjectDefault)).toBeNull()
  })
})
