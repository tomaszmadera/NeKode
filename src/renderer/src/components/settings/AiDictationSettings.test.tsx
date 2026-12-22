import { DEFAULT_AI_DICTATION_INSTRUCTION } from '@shared/ipc-contract'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TEST_ID } from '../../lib/test-ids'
import { createAppApiStub } from '../../test/app-api-stub'
import { AiDictationSettings } from './AiDictationSettings'

// Expected results: spec kanban-ai-dictation rules 2 and 10.

afterEach(cleanup)

const KEY = 'instructions.aiDictation'
const editor = () =>
  screen.getByTestId(TEST_ID.settingsAiDictationInstruction) as HTMLTextAreaElement

async function open(stored: string | null) {
  const app = createAppApiStub()
  vi.mocked(app.state.get).mockResolvedValue(stored)
  render(<AiDictationSettings app={app} />)
  await act(async () => {})
  return app
}

describe('AI Dictation settings', () => {
  it('shows the default, saves an edited instruction and resets it', async () => {
    const app = await open(null)
    expect(editor().value).toBe(DEFAULT_AI_DICTATION_INSTRUCTION)
    fireEvent.change(editor(), { target: { value: 'Mine' } })
    await act(async () => fireEvent.click(screen.getByTestId(TEST_ID.settingsAiDictationSave)))
    expect(app.state.set).toHaveBeenLastCalledWith(KEY, 'Mine')
    await act(async () => fireEvent.click(screen.getByTestId(TEST_ID.settingsAiDictationReset)))
    expect(app.state.set).toHaveBeenLastCalledWith(KEY, '')
    expect(editor().value).toBe(DEFAULT_AI_DICTATION_INSTRUCTION)
  })

  it('refuses a blank instruction', async () => {
    const app = await open('Mine')
    fireEvent.change(editor(), { target: { value: '  ' } })
    await act(async () => fireEvent.click(screen.getByTestId(TEST_ID.settingsAiDictationSave)))
    expect(app.state.set).not.toHaveBeenCalled()
    expect(screen.getByRole('alert').textContent).toContain('Reset to default')
  })
})
