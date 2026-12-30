import {
  parseAgentArguments,
  parseAgentCommand,
  serializeAgentCommand,
} from '@shared/agent-command'
import type { AgentProfile } from '@shared/ipc-contract'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TEST_ID } from '../../lib/test-ids'
import { createAppApiStub } from '../../test/app-api-stub'
import { GlobalAgentProfilesSettings } from './GlobalAgentProfilesSettings'

afterEach(cleanup)
const alpha: AgentProfile = {
  id: 'a',
  name: 'Alpha',
  executable: 'C:\\Tools\\agent.exe',
  args: ['', 'C:\\path\\', '"q"', '{prompt}'],
}

function harness(
  profiles: AgentProfile[] = [],
  setup: (app: ReturnType<typeof createAppApiStub>) => void = () => undefined,
) {
  const app = createAppApiStub()
  setup(app)
  vi.mocked(app.agentProfiles.libraryGet).mockResolvedValue({ version: 1, profiles })
  vi.mocked(app.agentProfiles.templatesGet).mockResolvedValue([
    {
      id: 'claude',
      name: 'Claude Code',
      command: 'claude "{prompt}"',
      headlessArgs: ['-p', '--tools', '', '--', '{prompt}'],
    },
    { id: 'codex', name: 'Codex CLI', command: 'codex "{prompt}"' },
    {
      id: 'opencode',
      name: 'OpenCode',
      command: 'opencode --prompt "{prompt}"',
      interactiveArgs: [],
    },
  ])
  vi.mocked(app.agentProfiles.put).mockImplementation(async (input) => ({
    version: 1,
    profiles: [
      {
        id: input.id ?? 'new-id',
        name: input.name,
        ...parseAgentCommand(input.command),
        ...(input.interactiveArgs === undefined ? {} : { interactiveArgs: input.interactiveArgs }),
        ...(input.headlessArgs === undefined ? {} : { headlessArgs: input.headlessArgs }),
      },
    ],
  }))
  render(<GlobalAgentProfilesSettings app={app} />)
  return app
}

describe('global agent library editor', () => {
  it('saves an explicit empty override and disabling it removes the override on the next edit', async () => {
    const app = harness([alpha])
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Alpha' }))
    expect(screen.queryByLabelText('New session arguments')).toBeNull()
    fireEvent.click(screen.getByLabelText('Override arguments for New session'))
    fireEvent.change(screen.getByLabelText('New session arguments'), { target: { value: '  ' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save AI profile' }))
    await waitFor(() =>
      expect(app.agentProfiles.put).toHaveBeenCalledWith({
        id: alpha.id,
        name: alpha.name,
        command: serializeAgentCommand(alpha),
        interactiveArgs: [],
      }),
    )
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Alpha' }))
    expect(
      screen.getByLabelText('Override arguments for New session').getAttribute('aria-checked'),
    ).toBe('true')
    expect((screen.getByLabelText('New session arguments') as HTMLInputElement).value).toBe('')
    fireEvent.click(screen.getByLabelText('Override arguments for New session'))
    fireEvent.click(screen.getByRole('button', { name: 'Save AI profile' }))
    await waitFor(() =>
      expect(app.agentProfiles.put).toHaveBeenLastCalledWith({
        id: alpha.id,
        name: alpha.name,
        command: serializeAgentCommand(alpha),
      }),
    )
  })

  it.each(['Edit', 'Clone'])(
    'preserves exact interactive argv through %s and save',
    async (action) => {
      const interactiveArgs = [
        'C:\\Agent tools\\cli.js',
        '',
        '"quoted"',
        'line\r\nbreak',
        '`n literal',
      ]
      const app = harness([{ ...alpha, interactiveArgs }])
      fireEvent.click(await screen.findByRole('button', { name: `${action} Alpha` }))
      const text = (screen.getByLabelText('New session arguments') as HTMLInputElement).value
      expect(parseAgentArguments(text)).toEqual(interactiveArgs)
      fireEvent.click(screen.getByRole('button', { name: 'Save AI profile' }))
      await waitFor(() =>
        expect(app.agentProfiles.put).toHaveBeenCalledWith({
          id: action === 'Clone' ? null : alpha.id,
          name: alpha.name,
          command: serializeAgentCommand(alpha),
          interactiveArgs,
        }),
      )
    },
  )

  it.each(['{prompt}', 'prefix{prompt}', '"unclosed', '--flag | echo'])(
    'keeps the form and refuses invalid interactive text %j',
    async (value) => {
      const app = harness([alpha])
      fireEvent.click(await screen.findByRole('button', { name: 'Edit Alpha' }))
      fireEvent.click(screen.getByLabelText('Override arguments for New session'))
      fireEvent.change(screen.getByLabelText('New session arguments'), { target: { value } })
      fireEvent.click(screen.getByRole('button', { name: 'Save AI profile' }))
      expect(screen.getByRole('alert').textContent).toBeTruthy()
      expect((screen.getByLabelText('New session arguments') as HTMLInputElement).value).toBe(value)
      expect(app.agentProfiles.put).not.toHaveBeenCalled()
    },
  )

  it('adds a custom command without project context or argument rows', async () => {
    const app = harness()
    fireEvent.click(await screen.findByRole('button', { name: 'Add AI profile' }))
    expect(screen.getByRole('option', { name: 'Custom' })).toBeTruthy()
    expect(screen.queryByLabelText('Executable')).toBeNull()
    expect(screen.queryByLabelText('Argument 1')).toBeNull()
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Custom agent' } })
    fireEvent.change(screen.getByLabelText('Command'), {
      target: { value: 'agent --model "my model" "{prompt}"' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save AI profile' }))
    await waitFor(() =>
      expect(app.agentProfiles.put).toHaveBeenCalledWith({
        id: null,
        name: 'Custom agent',
        command: 'agent --model "my model" "{prompt}"',
      }),
    )
    expect(await screen.findByRole('button', { name: 'Edit Custom agent' })).toBeTruthy()
    expect(app.agentProfiles.selectionSet).not.toHaveBeenCalled()
    expect(app.chats.createWithAgent).not.toHaveBeenCalled()
  })

  it('saves headless arguments reversibly and removes them when the switch is turned off', async () => {
    const app = harness([alpha])
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Alpha' }))
    expect(screen.queryByLabelText('Headless arguments')).toBeNull()
    fireEvent.click(screen.getByLabelText('Headless mode'))
    const headlessArgs = ['exec', '--model', 'my model', '', 'C:\\path\\', '{prompt}']
    fireEvent.change(screen.getByLabelText('Headless arguments'), {
      target: { value: 'exec --model "my model" "" "C:\\path\\" "{prompt}"' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save AI profile' }))
    await waitFor(() =>
      expect(app.agentProfiles.put).toHaveBeenCalledWith({
        id: alpha.id,
        name: alpha.name,
        command: serializeAgentCommand(alpha),
        headlessArgs,
      }),
    )
    expect(app.agentProfiles.testHeadless).not.toHaveBeenCalled()
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Alpha' }))
    expect(
      parseAgentArguments((screen.getByLabelText('Headless arguments') as HTMLInputElement).value),
    ).toEqual(headlessArgs)
    fireEvent.click(screen.getByLabelText('Headless mode'))
    await waitFor(() => expect(screen.queryByLabelText('Headless arguments')).toBeNull())
    fireEvent.click(screen.getByRole('button', { name: 'Save AI profile' }))
    await waitFor(() =>
      expect(app.agentProfiles.put).toHaveBeenLastCalledWith({
        id: alpha.id,
        name: alpha.name,
        command: serializeAgentCommand(alpha),
      }),
    )
  })

  it.each(['', 'run', 'run {prompt} {prompt}', 'run pre{prompt}', '"unclosed'])(
    'keeps the form and refuses invalid headless text %j',
    async (value) => {
      const app = harness([alpha])
      fireEvent.click(await screen.findByRole('button', { name: 'Edit Alpha' }))
      fireEvent.click(screen.getByLabelText('Headless mode'))
      fireEvent.change(screen.getByLabelText('Headless arguments'), { target: { value } })
      fireEvent.click(screen.getByRole('button', { name: 'Save AI profile' }))
      expect(screen.getByRole('alert').textContent).toBeTruthy()
      expect(app.agentProfiles.put).not.toHaveBeenCalled()
    },
  )

  it('fills verified headless arguments from a template and marks other templates as manual', async () => {
    const app = harness()
    fireEvent.click(await screen.findByRole('button', { name: 'Add AI profile' }))
    fireEvent.change(screen.getByLabelText('Template'), { target: { value: 'codex' } })
    expect(screen.getByTestId(TEST_ID.settingsAgentHeadlessManual).textContent).toContain(
      'Codex CLI',
    )
    expect(screen.queryByLabelText('Headless arguments')).toBeNull()
    fireEvent.change(screen.getByLabelText('Template'), { target: { value: 'claude' } })
    expect(screen.queryByTestId(TEST_ID.settingsAgentHeadlessManual)).toBeNull()
    expect(
      parseAgentArguments((screen.getByLabelText('Headless arguments') as HTMLInputElement).value),
    ).toEqual(['-p', '--tools', '', '--', '{prompt}'])
    fireEvent.click(screen.getByRole('button', { name: 'Save AI profile' }))
    await waitFor(() =>
      expect(app.agentProfiles.put).toHaveBeenCalledWith({
        id: null,
        name: 'Claude Code',
        command: 'claude "{prompt}"',
        headlessArgs: ['-p', '--tools', '', '--', '{prompt}'],
      }),
    )
  })

  it('offers Test headless only for a saved profile with headless mode and shows its text', async () => {
    const app = harness([
      alpha,
      { ...alpha, id: 'h', name: 'Headless', headlessArgs: ['{prompt}'] },
    ])
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Alpha' }))
    fireEvent.click(screen.getByLabelText('Headless mode'))
    expect(screen.queryByRole('button', { name: 'Test headless' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    fireEvent.click(screen.getByRole('button', { name: 'Clone Headless' }))
    expect(screen.queryByRole('button', { name: 'Test headless' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    fireEvent.click(screen.getByRole('button', { name: 'Edit Headless' }))
    expect(app.agentProfiles.testHeadless).not.toHaveBeenCalled()
    vi.mocked(app.agentProfiles.testHeadless).mockResolvedValue({ text: 'OK from the CLI\n' })
    fireEvent.click(screen.getByRole('button', { name: 'Test headless' }))
    expect(app.agentProfiles.testHeadless).toHaveBeenCalledWith('h', expect.any(String))
    expect((await screen.findByTestId(TEST_ID.settingsAgentHeadlessResult)).textContent).toContain(
      'OK from the CLI',
    )
  })

  it('cancels a running headless test through main and drops its late result', async () => {
    const app = harness([{ ...alpha, headlessArgs: ['{prompt}'] }])
    let finish: (value: { text: string }) => void = () => undefined
    vi.mocked(app.agentProfiles.testHeadless).mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve
        }),
    )
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Alpha' }))
    fireEvent.click(screen.getByRole('button', { name: 'Test headless' }))
    const requestId = vi.mocked(app.agentProfiles.testHeadless).mock.calls[0][1]
    // Saving waits for the test; leaving the form does not.
    expect(screen.getByRole('button', { name: 'Save AI profile' })).toHaveProperty('disabled', true)
    expect(screen.getByRole('button', { name: 'Back to AI profiles' })).toHaveProperty(
      'disabled',
      false,
    )
    fireEvent.click(screen.getByTestId(TEST_ID.settingsAgentHeadlessCancel))
    expect(app.ai.cancel).toHaveBeenCalledWith(requestId)
    expect(screen.getByRole('button', { name: 'Test headless' })).toHaveProperty('disabled', false)
    finish({ text: 'late answer' })
    await waitFor(() =>
      expect(screen.queryByTestId(TEST_ID.settingsAgentHeadlessResult)).toBeNull(),
    )
    // Back during a second run also cancels it.
    fireEvent.click(screen.getByRole('button', { name: 'Test headless' }))
    const second = vi.mocked(app.agentProfiles.testHeadless).mock.calls[1][1]
    fireEvent.click(screen.getByRole('button', { name: 'Back to AI profiles' }))
    expect(app.ai.cancel).toHaveBeenCalledWith(second)
  })

  it('saves the Default AI profile with only headless profiles offered', async () => {
    const headless = { ...alpha, id: 'h', name: 'Headless', headlessArgs: ['{prompt}'] }
    const app = harness([alpha, headless], (stub) =>
      vi.mocked(stub.ai.selectionGet).mockResolvedValue({
        version: 1,
        defaultProfileId: null,
        consumers: { 'some.feature': 'h' },
      }),
    )
    const select = (await screen.findByTestId(TEST_ID.settingsAiAppDefault)) as HTMLSelectElement
    await waitFor(() => expect(select.disabled).toBe(false))
    expect([...select.options].map((option) => option.textContent)).toEqual(['None', 'Headless'])
    fireEvent.change(select, { target: { value: 'h' } })
    await waitFor(() =>
      expect(app.ai.selectionSet).toHaveBeenCalledWith({
        defaultProfileId: 'h',
        consumers: { 'some.feature': 'h' },
      }),
    )
  })

  it('keeps a consumer selection saved elsewhere when the Default AI profile is saved', async () => {
    const headless = { ...alpha, id: 'h', name: 'Headless', headlessArgs: ['{prompt}'] }
    const app = harness([alpha, headless], (stub) =>
      vi
        .mocked(stub.ai.selectionGet)
        .mockResolvedValueOnce({ version: 1, defaultProfileId: null, consumers: {} })
        .mockResolvedValue({ version: 1, defaultProfileId: null, consumers: { late: 'h' } }),
    )
    const select = (await screen.findByTestId(TEST_ID.settingsAiAppDefault)) as HTMLSelectElement
    await waitFor(() => expect(select.disabled).toBe(false))
    fireEvent.change(select, { target: { value: 'h' } })
    await waitFor(() =>
      expect(app.ai.selectionSet).toHaveBeenCalledWith({
        defaultProfileId: 'h',
        consumers: { late: 'h' },
      }),
    )
  })

  it('shows the refusal naming each place when a referenced profile is deleted', async () => {
    const app = harness([{ ...alpha, headlessArgs: ['{prompt}'] }])
    vi.mocked(app.agentProfiles.delete).mockRejectedValue({
      nekodeAppError: true,
      code: 'conflict',
      message:
        'Cannot delete "Alpha" while it is selected in: App Settings: Default AI profile; Project "Web": Default AI profile. Change these selections first.',
    })
    fireEvent.click(await screen.findByRole('button', { name: 'Delete Alpha' }))
    // The profile became selected between the check and the confirmation.
    fireEvent.click(await screen.findByRole('button', { name: 'Delete' }))
    expect((await screen.findByRole('alert')).textContent).toContain('Project "Web"')
    expect(screen.getByRole('button', { name: 'Edit Alpha' })).toBeTruthy()
  })

  it('shows the typed error and the stderr tail of a failed headless test', async () => {
    const app = harness([{ ...alpha, headlessArgs: ['{prompt}'] }])
    vi.mocked(app.agentProfiles.testHeadless).mockRejectedValue({
      nekodeAppError: true,
      code: 'unknown',
      message: 'The AI profile command exited with code 2.',
      detail: 'AI_HEADLESS_EXIT',
      data: { exitCode: '2', stderrTail: 'not logged in' },
    })
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Alpha' }))
    fireEvent.click(screen.getByRole('button', { name: 'Test headless' }))
    const result = await screen.findByTestId(TEST_ID.settingsAgentHeadlessResult)
    expect(result.textContent).toContain('exited with code 2')
    expect(result.textContent).toContain('not logged in')
  })

  it('fills a complete template and leaves it editable before saving', async () => {
    const app = harness()
    fireEvent.click(await screen.findByRole('button', { name: 'Add AI profile' }))
    fireEvent.change(screen.getByLabelText('Template'), { target: { value: 'claude' } })
    expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('Claude Code')
    expect((screen.getByLabelText('Command') as HTMLInputElement).value).toBe('claude "{prompt}"')
    expect(app.agentProfiles.put).not.toHaveBeenCalled()
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Claude work' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save AI profile' }))
    await waitFor(() =>
      expect(app.agentProfiles.put).toHaveBeenCalledWith({
        id: null,
        name: 'Claude work',
        command: 'claude "{prompt}"',
        headlessArgs: ['-p', '--tools', '', '--', '{prompt}'],
      }),
    )
  })

  it('fills the interactive override a template proposes and saves it', async () => {
    const app = harness()
    fireEvent.click(await screen.findByRole('button', { name: 'Add AI profile' }))
    fireEvent.change(screen.getByLabelText('Template'), { target: { value: 'opencode' } })
    expect((screen.getByLabelText('New session arguments') as HTMLInputElement).value).toBe('')
    fireEvent.change(screen.getByLabelText('Template'), { target: { value: 'claude' } })
    expect(screen.queryByLabelText('New session arguments')).toBeNull()
    fireEvent.change(screen.getByLabelText('Template'), { target: { value: 'opencode' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save AI profile' }))
    await waitFor(() =>
      expect(app.agentProfiles.put).toHaveBeenCalledWith({
        id: null,
        name: 'OpenCode',
        command: 'opencode --prompt "{prompt}"',
        interactiveArgs: [],
      }),
    )
  })

  it('clones into an unsaved independent form and editing round-trips exact argv with its original id', async () => {
    const app = harness([alpha])
    fireEvent.click(await screen.findByRole('button', { name: 'Clone Alpha' }))
    expect((screen.getByLabelText('Command') as HTMLInputElement).value).toBe(
      serializeAgentCommand(alpha),
    )
    expect(app.agentProfiles.put).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Save AI profile' }))
    await waitFor(() =>
      expect(app.agentProfiles.put).toHaveBeenCalledWith({
        id: null,
        name: 'Alpha',
        command: serializeAgentCommand(alpha),
      }),
    )
    expect(app.agentProfiles.selectionSet).not.toHaveBeenCalled()
    cleanup()
    const editApp = harness([alpha])
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Alpha' }))
    fireEvent.click(screen.getByRole('button', { name: 'Save AI profile' }))
    await waitFor(() =>
      expect(editApp.agentProfiles.put).toHaveBeenCalledWith({
        id: 'a',
        name: 'Alpha',
        command: serializeAgentCommand(alpha),
      }),
    )
    expect(
      parseAgentCommand(vi.mocked(editApp.agentProfiles.put).mock.calls[0][0].command),
    ).toEqual({ executable: alpha.executable, args: alpha.args })
  })

  it('shows validation and persistence errors without discarding the form; blocked deletion keeps the profile', async () => {
    const app = harness([alpha])
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Alpha' }))
    fireEvent.change(screen.getByLabelText('Command'), { target: { value: 'agent | echo' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save AI profile' }))
    expect(screen.getByRole('alert').textContent).toContain('shell scripts are not supported')
    expect(app.agentProfiles.put).not.toHaveBeenCalled()
    fireEvent.change(screen.getByLabelText('Command'), { target: { value: 'agent "{prompt}"' } })
    vi.mocked(app.agentProfiles.put).mockRejectedValue({
      nekodeAppError: true,
      code: 'sqlite',
      message: 'Cannot save.',
      channel: 'agentProfiles:put',
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save AI profile' }))
    expect(await screen.findByText('Cannot save.')).toBeTruthy()
    expect((screen.getByLabelText('Command') as HTMLInputElement).value).toBe('agent "{prompt}"')
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    vi.mocked(app.agentProfiles.delete).mockRejectedValue({
      nekodeAppError: true,
      code: 'conflict',
      message: 'Deselect in Project one.',
      channel: 'agentProfiles:delete',
    })
    fireEvent.click(screen.getByRole('button', { name: 'Delete Alpha' }))
    fireEvent.click(await screen.findByTestId(TEST_ID.confirmDialogConfirm))
    expect(await screen.findByText('Deselect in Project one.')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Edit Alpha' })).toBeTruthy()
  })

  it('asks for confirmation before deleting a profile and preserves it on cancel', async () => {
    const app = harness([alpha])
    await screen.findByRole('button', { name: 'Delete Alpha' })

    // Clicking delete opens confirm dialog
    fireEvent.click(screen.getByRole('button', { name: 'Delete Alpha' }))
    const dialog = await screen.findByTestId(TEST_ID.confirmDialog)
    expect(document.activeElement).toBe(screen.getByTestId(TEST_ID.confirmDialogCancel))
    expect(dialog.textContent).toContain('Delete AI profile "Alpha"?')
    expect(app.agentProfiles.delete).not.toHaveBeenCalled()

    // Canceling closes dialog without calling delete
    fireEvent.click(screen.getByTestId(TEST_ID.confirmDialogCancel))
    expect(screen.queryByTestId(TEST_ID.confirmDialog)).toBeNull()
    expect(app.agentProfiles.delete).not.toHaveBeenCalled()

    // Confirming deletes the profile
    fireEvent.click(screen.getByRole('button', { name: 'Delete Alpha' }))
    fireEvent.click(await screen.findByTestId(TEST_ID.confirmDialogConfirm))
    await waitFor(() => expect(app.agentProfiles.delete).toHaveBeenCalledWith('a'))
  })

  it('renames a legacy multiline-argument profile through a lossless single-line command', async () => {
    const legacy = { ...alpha, args: ['line\r\nbreak', '`n literal', '{prompt}'] }
    const app = harness([legacy])
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Alpha' }))
    const command = (screen.getByLabelText('Command') as HTMLInputElement).value
    expect(command).not.toMatch(/[\r\n]/)
    expect(parseAgentCommand(command)).toEqual({ executable: legacy.executable, args: legacy.args })
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Renamed' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save AI profile' }))
    await waitFor(() => expect(app.agentProfiles.put).toHaveBeenCalled())
    expect(parseAgentCommand(vi.mocked(app.agentProfiles.put).mock.calls[0][0].command)).toEqual({
      executable: legacy.executable,
      args: legacy.args,
    })
  })
})

// Rules of the designs prototype (spec global-agent-profiles, Settings pages behavior).
describe('settings-profiles rules', () => {
  const headless = { ...alpha, headlessArgs: ['-p', '{prompt}'] }
  const refusal = (message: string) => ({ nekodeAppError: true, code: 'conflict', message })
  const value = (label: string) => (screen.getByLabelText(label) as HTMLInputElement).value
  const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
  const type = (label: string, text: string) =>
    fireEvent.change(screen.getByLabelText(label), { target: { value: text } })

  it('save: describes every wrong field, focuses the first and sends nothing', async () => {
    const app = harness()
    fireEvent.click(await screen.findByRole('button', { name: 'Add AI profile' }))
    fireEvent.click(screen.getByLabelText('Override arguments for New session'))
    type('New session arguments', '{prompt}')
    fireEvent.click(screen.getByLabelText('Headless mode'))
    press('Save AI profile')
    const labels = ['Name', 'Command', 'New session arguments', 'Headless arguments']
    for (const label of labels) {
      const input = screen.getByLabelText(label)
      expect(input.getAttribute('aria-invalid')).toBe('true')
      const errorId = input.getAttribute('aria-describedby')?.split(' ')[0] ?? ''
      expect(document.getElementById(errorId)?.textContent).toBeTruthy()
    }
    expect(screen.getAllByRole('alert')).toHaveLength(4)
    expect(document.activeElement).toBe(screen.getByLabelText('Name'))
    type('Name', 'Fixed')
    expect(screen.getByLabelText('Name').getAttribute('aria-invalid')).toBe('false')
    expect(screen.getAllByRole('alert')).toHaveLength(3)
    press('Save AI profile')
    expect(document.activeElement).toBe(screen.getByLabelText('Command'))
    expect(app.agentProfiles.put).not.toHaveBeenCalled()
  })

  it('save: confirms beside the saved profile until the next action', async () => {
    const app = harness([alpha])
    const beta = { ...alpha, id: 'b', name: 'Beta' }
    vi.mocked(app.agentProfiles.put).mockResolvedValue({ version: 1, profiles: [alpha, beta] })
    fireEvent.click(await screen.findByRole('button', { name: 'Clone Alpha' }))
    type('Name', 'Beta')
    press('Save AI profile')
    const saved = await screen.findByText('Saved')
    expect(saved.closest('li')?.textContent).toContain('Beta')
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Edit Beta' })),
    )
    press('Edit Alpha')
    press('Cancel')
    expect(screen.queryByText('Saved')).toBeNull()
  })

  it('back: asks before dropping changes, with focus on Cancel; Cancel in the form does not ask', async () => {
    harness([alpha])
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Alpha' }))
    press('Back to AI profiles')
    expect(screen.queryByTestId(TEST_ID.confirmDialog)).toBeNull()
    press('Edit Alpha')
    type('Name', 'Changed')
    press('Back to AI profiles')
    expect(screen.getByRole('dialog', { name: 'Discard changes?' })).toBeTruthy()
    expect(document.activeElement).toBe(screen.getByTestId(TEST_ID.confirmDialogCancel))
    fireEvent.click(screen.getByTestId(TEST_ID.confirmDialogCancel))
    expect(value('Name')).toBe('Changed')
    press('Back to AI profiles')
    fireEvent.click(screen.getByTestId(TEST_ID.confirmDialogConfirm))
    expect(screen.queryByTestId(TEST_ID.confirmDialog)).toBeNull()
    press('Edit Alpha')
    expect(value('Name')).toBe('Alpha')
    type('Name', 'Changed')
    press('Cancel')
    expect(screen.queryByTestId(TEST_ID.confirmDialog)).toBeNull()
    expect(screen.getByRole('button', { name: 'Edit Alpha' })).toBeTruthy()
  })

  it('headless-again: both switches bring back the arguments from before', async () => {
    harness([{ ...headless, interactiveArgs: ['--model', 'x'] }])
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Alpha' }))
    type('New session arguments', '--model edited')
    const override = screen.getByLabelText('Override arguments for New session')
    fireEvent.click(override)
    expect(screen.queryByLabelText('New session arguments')).toBeNull()
    fireEvent.click(override)
    expect(value('New session arguments')).toBe('--model edited')
    const before = value('Headless arguments')
    fireEvent.click(screen.getByLabelText('Headless mode'))
    await waitFor(() => expect(screen.queryByLabelText('Headless arguments')).toBeNull())
    fireEvent.click(screen.getByLabelText('Headless mode'))
    await waitFor(() => expect(value('Headless arguments')).toBe(before))
  })

  it('in-use: Delete of a selected profile shows the places without a question', async () => {
    const app = harness([alpha])
    vi.mocked(app.agentProfiles.assertRemovable).mockRejectedValue(
      refusal('Used in Project "Web".'),
    )
    fireEvent.click(await screen.findByRole('button', { name: 'Delete Alpha' }))
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toBe('Used in Project "Web".')
    expect(alert.closest('li')?.textContent).toContain('Alpha')
    expect(app.agentProfiles.assertRemovable).toHaveBeenCalledWith('a', 'delete')
    expect(screen.queryByTestId(TEST_ID.confirmDialog)).toBeNull()
    expect(app.agentProfiles.delete).not.toHaveBeenCalled()
  })

  it('in-use: Headless mode stays on in a selected profile and keeps edits made meanwhile', async () => {
    const app = harness([headless])
    let reject: (cause: unknown) => void = () => undefined
    vi.mocked(app.agentProfiles.assertRemovable).mockImplementation(
      () =>
        new Promise((_resolve, fail) => {
          reject = fail
        }),
    )
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Alpha' }))
    fireEvent.click(screen.getByLabelText('Headless mode'))
    type('Name', 'Typed meanwhile')
    reject(refusal('Used in Plugin "Docker".'))
    expect((await screen.findByRole('alert')).textContent).toBe('Used in Plugin "Docker".')
    expect(app.agentProfiles.assertRemovable).toHaveBeenCalledWith('a', 'headless')
    expect(screen.getByLabelText('Headless mode').getAttribute('aria-checked')).toBe('true')
    expect(value('Headless arguments')).not.toBe('')
    vi.mocked(app.agentProfiles.assertRemovable).mockResolvedValue(undefined)
    fireEvent.click(screen.getByLabelText('Headless mode'))
    type('Name', 'Typed again')
    await waitFor(() => expect(screen.queryByLabelText('Headless arguments')).toBeNull())
    expect(screen.queryByRole('alert')).toBeNull()
    expect(value('Name')).toBe('Typed again')
  })

  it('blocks Save until the check for disabling Headless mode finishes', async () => {
    const app = harness([headless])
    let allowRemoval: () => void = () => undefined
    vi.mocked(app.agentProfiles.assertRemovable).mockImplementation(
      () =>
        new Promise((resolve) => {
          allowRemoval = resolve
        }),
    )
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Alpha' }))
    fireEvent.click(screen.getByLabelText('Headless mode'))
    expect(app.agentProfiles.assertRemovable).toHaveBeenCalledWith('a', 'headless')

    press('Save AI profile')
    expect(app.agentProfiles.put).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Save AI profile' })).toHaveProperty('disabled', true)

    allowRemoval()
    await waitFor(() => expect(screen.queryByLabelText('Headless arguments')).toBeNull())
    press('Save AI profile')
    expect(app.agentProfiles.put).toHaveBeenCalledExactlyOnceWith({
      id: 'a',
      name: 'Alpha',
      command: serializeAgentCommand(headless),
    })
    expect(await screen.findByText('Saved')).toBeTruthy()
  })
})

// Host-program warning below Command (spec project-environment-clarity
// Behaviour 14): advice only, the save path and the stored command never change.
describe('host program warning', () => {
  async function openNewAgent(): Promise<HTMLInputElement> {
    fireEvent.click(await screen.findByRole('button', { name: 'Add AI profile' }))
    return screen.getByLabelText('Command') as HTMLInputElement
  }

  it.each([
    ['ssh host "{prompt}"'],
    ['ssh.exe -p 2222 host "{prompt}"'],
    ['wsl -d Ubuntu claude "{prompt}"'],
    ['WSL.EXE -d Ubuntu claude "{prompt}"'],
    ['"C:\\Windows\\System32\\wsl.exe" -d Ubuntu claude "{prompt}"'],
    ['C:\\tools/bin/wsl.exe -d Ubuntu claude "{prompt}"'],
  ])('warns for %j', async (command) => {
    harness([])
    fireEvent.change(await openNewAgent(), { target: { value: command } })
    expect(screen.getByTestId(TEST_ID.settingsAgentCommandWarning)).toBeTruthy()
  })

  it.each([['sshpass -p pw ssh host "{prompt}"'], ['claude "{prompt}"'], ['"unclosed']])(
    'does not warn for %j',
    async (command) => {
      harness([])
      fireEvent.change(await openNewAgent(), { target: { value: command } })
      expect(screen.queryByTestId(TEST_ID.settingsAgentCommandWarning)).toBeNull()
    },
  )

  it('states the cause and the alternative for each host program', async () => {
    harness([])
    const input = await openNewAgent()
    fireEvent.change(input, { target: { value: 'wsl -d Ubuntu "{prompt}"' } })
    expect(screen.getByTestId(TEST_ID.settingsAgentCommandWarning).textContent).toContain(
      "This starts WSL as a host program, so NeKode does not choose the distribution or map the project directory. To run agents inside WSL, set the project's shell to WSL or add a WSL project.",
    )
    fireEvent.change(input, { target: { value: 'ssh host "{prompt}"' } })
    expect(screen.getByTestId(TEST_ID.settingsAgentCommandWarning).textContent).toContain(
      'This starts ssh as a host program, so NeKode does not change into the project directory on the remote host. To work on a remote host, add the project as an SSH project.',
    )
  })

  it('follows edits live and disappears when the command changes', async () => {
    harness([])
    const input = await openNewAgent()
    fireEvent.change(input, { target: { value: 'ssh host "{prompt}"' } })
    expect(screen.getByTestId(TEST_ID.settingsAgentCommandWarning)).toBeTruthy()
    fireEvent.change(input, { target: { value: 'claude "{prompt}"' } })
    expect(screen.queryByTestId(TEST_ID.settingsAgentCommandWarning)).toBeNull()
  })

  it('saves the unchanged command with the warning shown', async () => {
    const app = harness([])
    const input = await openNewAgent()
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Remote' } })
    fireEvent.change(input, { target: { value: 'ssh host "{prompt}"' } })
    expect(screen.getByTestId(TEST_ID.settingsAgentCommandWarning)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Save AI profile' }))
    await waitFor(() =>
      expect(app.agentProfiles.put).toHaveBeenCalledWith({
        id: null,
        name: 'Remote',
        command: 'ssh host "{prompt}"',
      }),
    )
    expect(screen.queryByTestId(TEST_ID.settingsAgentCommandWarning)).toBeNull()
  })

  it('keeps the parse error and shows no warning for an unparsable command', async () => {
    const app = harness([])
    const input = await openNewAgent()
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Broken' } })
    fireEvent.change(input, { target: { value: '"unclosed {prompt}' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save AI profile' }))
    expect((await screen.findByRole('alert')).textContent).toBeTruthy()
    expect(screen.queryByTestId(TEST_ID.settingsAgentCommandWarning)).toBeNull()
    expect(app.agentProfiles.put).not.toHaveBeenCalled()
  })
})
