import type { AppApi } from '@shared/ipc-contract'
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TEST_ID } from '../../lib/test-ids'
import { renderWithSettings } from '../../test/render-with-settings'
import { ShellTab } from './ShellTab'

afterEach(cleanup)

// ShellTab unit tests (spec project-shell-selection, renderer level): the
// tab-entry detection contract, the per-project choice round-trip, and the
// custom-path add. app.terminals/state are the real boundary (typed AppApi).

function appMock(options?: {
  detect?: ReturnType<typeof vi.fn>
  list?: ReturnType<typeof vi.fn>
  get?: ReturnType<typeof vi.fn>
  set?: ReturnType<typeof vi.fn>
  addCustom?: ReturnType<typeof vi.fn>
}): AppApi {
  return {
    terminals: {
      shellDetect:
        options?.detect ?? vi.fn().mockResolvedValue([{ id: 'default', label: 'PowerShell' }]),
      shellList:
        options?.list ?? vi.fn().mockResolvedValue([{ id: 'default', label: 'PowerShell' }]),
      shellAddCustom:
        options?.addCustom ?? vi.fn().mockResolvedValue({ id: 'custom:D:\\n.exe', label: 'n.exe' }),
    },
    state: {
      get: options?.get ?? vi.fn().mockResolvedValue(null),
      set: options?.set ?? vi.fn().mockResolvedValue(undefined),
    },
  } as unknown as AppApi
}

describe('ShellTab', () => {
  it('uses project context for Linux custom shells and displays Default for a historic host choice', async () => {
    const detect = vi.fn().mockResolvedValue([
      { id: 'default', label: 'Default (WSL: Ubuntu)' },
      { id: 'custom:/bin/bash', label: 'bash' },
    ])
    const addCustom = vi.fn().mockResolvedValue({ id: 'custom:/bin/fish', label: 'fish' })
    renderWithSettings(
      <ShellTab
        app={appMock({ detect, addCustom, get: vi.fn().mockResolvedValue('powershell') })}
        projectId="wsl"
      />,
    )
    await waitFor(() => expect(screen.getByTestId(TEST_ID.settingsShellSelect)).toBeTruthy())
    expect((screen.getByTestId(TEST_ID.settingsShellSelect) as HTMLSelectElement).value).toBe(
      'default',
    )
    expect(detect).toHaveBeenCalledWith('wsl')
    fireEvent.change(screen.getByTestId(TEST_ID.settingsShellCustomInput), {
      target: { value: '/bin/fish' },
    })
    fireEvent.click(screen.getByTestId(TEST_ID.settingsShellCustomAdd))
    await waitFor(() => expect(addCustom).toHaveBeenCalledWith('/bin/fish', 'wsl'))
    expect(screen.getByText(/WSL uses its distribution default/)).toBeTruthy()
  })
  it('shows the single Default entry for an SSH project without an error banner', async () => {
    // The project row holds an ssh:// path, so main reports detection as
    // unsupported (spec ssh-projects Behaviour 9) and the tab must not treat
    // that as a failure.
    const detect = vi.fn().mockRejectedValue({
      nekodeAppError: true,
      code: 'unsupported',
      message: 'This action is not available for SSH projects.',
    })
    const list = vi
      .fn()
      .mockResolvedValue([{ id: 'default', label: 'Default (remote login shell)' }])
    renderWithSettings(<ShellTab app={appMock({ detect, list })} projectId="p-ssh" />)
    await waitFor(() => expect(screen.getByTestId(TEST_ID.settingsShellSelect)).toBeTruthy())
    expect(detect).toHaveBeenCalledWith('p-ssh')
    expect(list).toHaveBeenCalledWith('p-ssh')
    const options = (screen.getByTestId(TEST_ID.settingsShellSelect) as HTMLSelectElement).options
    expect(Array.from(options).map((option) => option.label)).toEqual([
      'Default (remote login shell)',
    ])
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('runs exactly one detection on entry and shows the pending indicator until it lands', async () => {
    let resolveDetect: (value: Array<{ id: string; label: string }>) => void = () => {}
    const detect = vi.fn().mockImplementation(
      () =>
        new Promise<Array<{ id: string; label: string }>>((resolve) => {
          resolveDetect = resolve
        }),
    )
    renderWithSettings(<ShellTab app={appMock({ detect })} projectId="p1" />)
    expect(detect).toHaveBeenCalledTimes(1)
    expect(detect).toHaveBeenCalledWith('p1')
    // Visible pending state, no select yet (nothing detected).
    expect(screen.getByTestId(TEST_ID.settingsShellDetecting).textContent).toContain(
      'Detecting shells',
    )
    resolveDetect([
      { id: 'default', label: 'PowerShell' },
      { id: 'gitbash', label: 'Git Bash' },
      { id: 'wsl:Ubuntu-24.04', label: 'WSL: Ubuntu-24.04' },
    ])
    await waitFor(() => expect(screen.getByTestId(TEST_ID.settingsShellSelect)).toBeTruthy())
    const options = (screen.getByTestId(TEST_ID.settingsShellSelect) as HTMLSelectElement).options
    expect(Array.from(options).map((option) => option.value)).toEqual([
      'default',
      'wsl:Ubuntu-24.04',
    ])
  })

  it('shows Git Bash for a project that already uses it until a different shell is saved', async () => {
    const set = vi.fn().mockResolvedValue(undefined)
    renderWithSettings(
      <ShellTab
        app={appMock({
          detect: vi.fn().mockResolvedValue([
            { id: 'default', label: 'PowerShell' },
            { id: 'gitbash', label: 'Git Bash' },
          ]),
          get: vi.fn().mockResolvedValue('gitbash'),
          set,
        })}
        projectId="p1"
      />,
    )
    const select = (await screen.findByTestId(TEST_ID.settingsShellSelect)) as HTMLSelectElement
    expect(select.value).toBe('gitbash')

    fireEvent.change(select, { target: { value: 'default' } })
    expect(screen.getByRole('option', { name: 'Git Bash' })).toBeTruthy()
    fireEvent.click(screen.getByTestId(TEST_ID.settingsShellSave))
    await screen.findByTestId(TEST_ID.settingsShellSaved)

    expect(set).toHaveBeenCalledWith('project.shell:p1', '')
    expect(screen.queryByRole('option', { name: 'Git Bash' })).toBeNull()
  })

  it('saves a non-default choice under the project shell key', async () => {
    const set = vi.fn().mockResolvedValue(undefined)
    renderWithSettings(
      <ShellTab
        app={appMock({
          detect: vi.fn().mockResolvedValue([
            { id: 'default', label: 'PowerShell' },
            { id: 'wsl:Ubuntu-24.04', label: 'WSL: Ubuntu-24.04' },
          ]),
          set,
        })}
        projectId="p1"
      />,
    )
    await waitFor(() => expect(screen.getByTestId(TEST_ID.settingsShellSelect)).toBeTruthy())
    fireEvent.change(screen.getByTestId(TEST_ID.settingsShellSelect), {
      target: { value: 'wsl:Ubuntu-24.04' },
    })
    fireEvent.click(screen.getByTestId(TEST_ID.settingsShellSave))
    await waitFor(() => expect(set).toHaveBeenCalledWith('project.shell:p1', 'wsl:Ubuntu-24.04'))
    expect(screen.getByTestId(TEST_ID.settingsShellSaved)).toBeTruthy()
  })

  it('stores an empty value when Default is chosen (missing means default)', async () => {
    const set = vi.fn().mockResolvedValue(undefined)
    const get = vi.fn().mockResolvedValue('cmd')
    renderWithSettings(
      <ShellTab
        app={appMock({
          detect: vi.fn().mockResolvedValue([
            { id: 'default', label: 'PowerShell' },
            { id: 'cmd', label: 'cmd' },
          ]),
          get,
          set,
        })}
        projectId="p1"
      />,
    )
    await waitFor(() => expect(screen.getByTestId(TEST_ID.settingsShellSelect)).toBeTruthy())
    expect((screen.getByTestId(TEST_ID.settingsShellSelect) as HTMLSelectElement).value).toBe('cmd')
    fireEvent.change(screen.getByTestId(TEST_ID.settingsShellSelect), {
      target: { value: 'default' },
    })
    fireEvent.click(screen.getByTestId(TEST_ID.settingsShellSave))
    await waitFor(() => expect(set).toHaveBeenCalledWith('project.shell:p1', ''))
  })

  it('adds a custom path via main and merges the entry into the list', async () => {
    const addCustom = vi.fn().mockResolvedValue({ id: 'custom:D:\\tools\\nu.exe', label: 'nu.exe' })
    renderWithSettings(
      <ShellTab
        app={appMock({
          detect: vi.fn().mockResolvedValue([{ id: 'default', label: 'PowerShell' }]),
          addCustom,
        })}
        projectId="p1"
      />,
    )
    await waitFor(() => expect(screen.getByTestId(TEST_ID.settingsShellSelect)).toBeTruthy())
    fireEvent.change(screen.getByTestId(TEST_ID.settingsShellCustomInput), {
      target: { value: 'D:\\tools\\nu.exe' },
    })
    fireEvent.click(screen.getByTestId(TEST_ID.settingsShellCustomAdd))
    await waitFor(() => expect(addCustom).toHaveBeenCalledWith('D:\\tools\\nu.exe', 'p1'))
    await waitFor(() => {
      const values = Array.from(
        (screen.getByTestId(TEST_ID.settingsShellSelect) as HTMLSelectElement).options,
      ).map((option) => option.value)
      expect(values).toContain('custom:D:\\tools\\nu.exe')
    })
  })

  it('shows a validation error when main rejects the custom path', async () => {
    const addCustom = vi.fn().mockRejectedValue({
      nekodeAppError: true,
      code: 'validation',
      message: 'The shell path does not point to an executable file.',
    })
    renderWithSettings(
      <ShellTab
        app={appMock({
          detect: vi.fn().mockResolvedValue([{ id: 'default', label: 'PowerShell' }]),
          addCustom,
        })}
        projectId="p1"
      />,
    )
    await waitFor(() => expect(screen.getByTestId(TEST_ID.settingsShellSelect)).toBeTruthy())
    fireEvent.change(screen.getByTestId(TEST_ID.settingsShellCustomInput), {
      target: { value: 'D:\\missing.exe' },
    })
    fireEvent.click(screen.getByTestId(TEST_ID.settingsShellCustomAdd))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('executable file'))
  })

  it('surfaces a visible error when reading the stored shell choice fails and keeps detected shells available', async () => {
    const get = vi.fn().mockRejectedValue({
      nekodeAppError: true,
      code: 'internal',
      message: 'Failed to read SQLite database.',
    })
    const detect = vi.fn().mockResolvedValue([
      { id: 'default', label: 'PowerShell' },
      { id: 'cmd', label: 'Command Prompt' },
    ])
    renderWithSettings(
      <ShellTab
        app={appMock({
          detect,
          get,
        })}
        projectId="p1"
      />,
    )
    await waitFor(() => expect(screen.getByTestId(TEST_ID.settingsShellSelect)).toBeTruthy())
    const alert = screen.getByRole('alert')
    expect(alert.textContent).toContain('Failed to read SQLite database.')
    const options = (screen.getByTestId(TEST_ID.settingsShellSelect) as HTMLSelectElement).options
    expect(Array.from(options).map((o) => o.value)).toEqual(['default', 'cmd'])
  })

  // One parameterized contract for the guarded handlers, one named row per
  // original scenario. Every row keeps the same failure mode provable: a rapid
  // double activation must not start a second mutation, the button is disabled
  // while the mutation is in flight, and it re-enables after resolve and after
  // rejection (unlock on error).
  interface GuardCase {
    /** The control the guard protects. */
    button: HTMLButtonElement
    /** The mutation's call. */
    call: ReturnType<typeof vi.fn>
    /** Resolves the in-flight mutation and asserts the row's completion state. */
    complete: () => Promise<void>
    /** Arms the rejection and re-triggers the mutation; returns the control. */
    rearm: () => HTMLButtonElement
    /** Message the rejected mutation surfaces. */
    errorMessage: string
  }

  // Original scenario: 'blocks rapid double activation of addCustom, disables
  // button during mutation, and unlocks on error'.
  async function addCustomCase(): Promise<GuardCase> {
    let resolveAdd: (val: { id: string; label: string }) => void = () => {}
    const addCustom = vi.fn().mockImplementation(
      () =>
        new Promise<{ id: string; label: string }>((resolve) => {
          resolveAdd = resolve
        }),
    )
    renderWithSettings(
      <ShellTab
        app={appMock({
          detect: vi.fn().mockResolvedValue([{ id: 'default', label: 'PowerShell' }]),
          addCustom,
        })}
        projectId="p1"
      />,
    )
    await waitFor(() => expect(screen.getByTestId(TEST_ID.settingsShellSelect)).toBeTruthy())
    const input = screen.getByTestId(TEST_ID.settingsShellCustomInput)
    const button = screen.getByTestId(TEST_ID.settingsShellCustomAdd) as HTMLButtonElement
    fireEvent.change(input, { target: { value: 'D:\\tools\\nu.exe' } })
    return {
      button,
      call: addCustom,
      complete: async () => {
        resolveAdd({ id: 'custom:D:\\tools\\nu.exe', label: 'nu.exe' })
        // Original non-guard step: the completed add clears the input, so Add
        // disables again once the guard released.
        await waitFor(() => expect(button.disabled).toBe(true))
      },
      rearm: () => {
        addCustom.mockRejectedValueOnce({
          nekodeAppError: true,
          code: 'validation',
          message: 'Invalid executable path',
        })
        fireEvent.change(input, { target: { value: 'D:\\invalid.exe' } })
        return button
      },
      errorMessage: 'Invalid executable path',
    }
  }

  // Original scenario: 'blocks rapid double activation of save, disables button
  // during mutation, and unlocks on error'.
  async function saveCase(): Promise<GuardCase> {
    let resolveSet: () => void = () => {}
    const set = vi.fn().mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          resolveSet = resolve
        }),
    )
    renderWithSettings(
      <ShellTab
        app={appMock({
          detect: vi.fn().mockResolvedValue([
            { id: 'default', label: 'PowerShell' },
            { id: 'cmd', label: 'Command Prompt' },
          ]),
          set,
        })}
        projectId="p1"
      />,
    )
    await waitFor(() => expect(screen.getByTestId(TEST_ID.settingsShellSelect)).toBeTruthy())
    const select = screen.getByTestId(TEST_ID.settingsShellSelect)
    const button = screen.getByTestId(TEST_ID.settingsShellSave) as HTMLButtonElement
    fireEvent.change(select, { target: { value: 'cmd' } })
    return {
      button,
      call: set,
      complete: async () => {
        resolveSet()
        // Original non-guard step: a resolved save shows the saved indicator.
        await waitFor(() => expect(screen.getByTestId(TEST_ID.settingsShellSaved)).toBeTruthy())
      },
      rearm: () => {
        set.mockRejectedValueOnce({
          nekodeAppError: true,
          code: 'internal',
          message: 'Write failed',
        })
        fireEvent.change(select, { target: { value: 'default' } })
        return button
      },
      errorMessage: 'Write failed',
    }
  }

  const guardRows: Array<[string, () => Promise<GuardCase>]> = [
    ['addCustom', addCustomCase],
    ['save', saveCase],
  ]

  it.each(guardRows)(
    'blocks rapid double activation of %s, disables button during mutation, and unlocks on error',
    async (_name, mount) => {
      const guard = await mount()
      expect(guard.button.disabled).toBe(false)

      // First activation starts the mutation.
      fireEvent.click(guard.button)
      expect(guard.call).toHaveBeenCalledTimes(1)
      expect(guard.button.disabled).toBe(true)

      // Rapid second activation is blocked: one call only.
      fireEvent.click(guard.button)
      expect(guard.call).toHaveBeenCalledTimes(1)

      // Resolve: the row's completion state lands and the guard releases.
      await guard.complete()

      // Rejection: the error surfaces and the button unlocks.
      const retryButton = guard.rearm()
      expect(retryButton.disabled).toBe(false)
      fireEvent.click(retryButton)
      await screen.findByText(guard.errorMessage)
      expect(retryButton.disabled).toBe(false)
    },
  )

  it('allows picking a project color from palette and resetting with Auto', async () => {
    const set = vi.fn().mockResolvedValue(undefined)
    const onProjectColorChange = vi.fn()
    renderWithSettings(
      <ShellTab
        app={appMock({ set, get: vi.fn().mockResolvedValue(null) })}
        projectId="p1"
        onProjectColorChange={onProjectColorChange}
      />,
    )
    await screen.findByTestId(TEST_ID.settingsProjectColorSection)

    // Click a palette color
    const colorBtn = screen.getByTestId('project-color-#5AA9FF')
    fireEvent.click(colorBtn)

    await waitFor(() => {
      expect(set).toHaveBeenCalledWith('project.color:p1', '#5AA9FF')
      expect(onProjectColorChange).toHaveBeenCalledWith('p1', '#5AA9FF')
    })

    // Click Auto to reset
    const autoBtn = screen.getByTestId('project-color-auto')
    fireEvent.click(autoBtn)

    await waitFor(() => {
      expect(set).toHaveBeenCalledWith('project.color:p1', '')
      expect(onProjectColorChange).toHaveBeenCalledWith('p1', null)
    })
  })

  it('displays saveError when project color saving fails', async () => {
    const set = vi.fn().mockRejectedValueOnce({
      nekodeAppError: true,
      code: 'internal',
      message: 'Failed to save project color.',
    })
    renderWithSettings(
      <ShellTab
        app={appMock({
          detect: vi.fn().mockResolvedValue([{ id: 'default', label: 'PowerShell' }]),
          set,
          get: vi.fn().mockResolvedValue(null),
        })}
        projectId="p1"
      />,
    )
    await screen.findByTestId(TEST_ID.settingsProjectColorSection)

    const colorBtn = screen.getByTestId('project-color-#5AA9FF')
    fireEvent.click(colorBtn)

    await screen.findByText('Failed to save project color.')
  })

  // Environment group (spec project-environment-clarity Behaviour 9-13).
  describe('Environment group', () => {
    const localDetection = [
      { id: 'default', label: 'PowerShell' },
      { id: 'wsl:Ubuntu-24.04', label: 'WSL: Ubuntu-24.04' },
    ]

    it('states a Local project on a host shell', async () => {
      renderWithSettings(<ShellTab app={appMock()} projectId="p1" projectPath={'C:\\code\\app'} />)
      await screen.findByTestId(TEST_ID.settingsShellSelect)
      const group = screen.getByTestId(TEST_ID.settingsShellEnvironment)
      expect(group.textContent).toContain('Local folder on this computer')
      expect(group.textContent).toContain('Terminals and agents run on this computer.')
    })

    it('states a Local project whose shell choice runs in WSL', async () => {
      renderWithSettings(
        <ShellTab
          app={appMock({
            detect: vi.fn().mockResolvedValue(localDetection),
            get: vi.fn().mockResolvedValue('wsl:Ubuntu-24.04'),
          })}
          projectId="p1"
          projectPath={'C:\\code\\app'}
        />,
      )
      await screen.findByTestId(TEST_ID.settingsShellSelect)
      expect(screen.getByTestId(TEST_ID.settingsShellEnvironment).textContent).toContain(
        'Terminals and agents run in WSL: Ubuntu-24.04. Files stay in the Windows folder.',
      )
    })

    it('reads a stale wsl: choice that detection no longer lists as a host shell', async () => {
      renderWithSettings(
        <ShellTab
          app={appMock({ get: vi.fn().mockResolvedValue('wsl:Removed') })}
          projectId="p1"
          projectPath={'C:\\code\\app'}
        />,
      )
      await screen.findByTestId(TEST_ID.settingsShellSelect)
      expect(screen.getByTestId(TEST_ID.settingsShellEnvironment).textContent).toContain(
        'Terminals and agents run on this computer.',
      )
    })

    it('states a WSL project with its location and distribution', async () => {
      const detect = vi
        .fn()
        .mockResolvedValue([{ id: 'default', label: 'Default (WSL: Ubuntu-24.04)' }])
      renderWithSettings(
        <ShellTab
          app={appMock({ detect })}
          projectId="p-wsl"
          projectPath={'\\\\wsl.localhost\\Ubuntu-24.04\\home\\tomek\\app'}
        />,
      )
      await screen.findByTestId(TEST_ID.settingsShellSelect)
      const group = screen.getByTestId(TEST_ID.settingsShellEnvironment)
      expect(group.textContent).toContain('WSL project: Ubuntu-24.04, /home/tomek/app')
      expect(group.textContent).toContain('Terminals and agents run in Ubuntu-24.04.')
    })

    it('states an SSH project, lists what is unavailable and hides the custom path input', async () => {
      const detect = vi.fn()
      renderWithSettings(
        <ShellTab
          app={appMock({
            detect,
            list: vi
              .fn()
              .mockResolvedValue([{ id: 'default', label: 'Default (remote login shell)' }]),
          })}
          projectId="p-ssh"
          projectPath="ssh://tomek@minipc:2222/srv/app"
        />,
      )
      await screen.findByTestId(TEST_ID.settingsShellSelect)
      const group = screen.getByTestId(TEST_ID.settingsShellEnvironment)
      expect(group.textContent).toContain('SSH project: tomek@minipc:2222, /srv/app')
      expect(group.textContent).toContain('Terminals and agents run on that host.')
      expect(group.textContent).toContain(
        'Read-only files and Git. Not available: Actions, Kanban Start and Resume, Step progress, work records, opening files in other apps.',
      )
      expect(detect).not.toHaveBeenCalled()
      expect(screen.queryByTestId(TEST_ID.settingsShellCustomInput)).toBeNull()
      expect(screen.queryByRole('alert')).toBeNull()
    })

    it('keeps the location line while detection is still running', () => {
      const detect = vi.fn().mockImplementation(() => new Promise(() => {}))
      renderWithSettings(
        <ShellTab app={appMock({ detect })} projectId="p1" projectPath={'C:\\code\\app'} />,
      )
      expect(screen.getByTestId(TEST_ID.settingsShellDetecting)).toBeTruthy()
      const group = screen.getByTestId(TEST_ID.settingsShellEnvironment)
      expect(group.textContent).toContain('Local folder on this computer')
      expect(group.textContent).toContain('Terminals and agents run on this computer.')
    })

    it('renders no group without a project path', async () => {
      renderWithSettings(<ShellTab app={appMock()} projectId="p1" />)
      await screen.findByTestId(TEST_ID.settingsShellSelect)
      expect(screen.queryByTestId(TEST_ID.settingsShellEnvironment)).toBeNull()
    })
  })
})

// Spec left-panel rules 34 and 35.
describe('ShellTab Git branches', () => {
  const KEY = 'project.mainBranches:p1'
  async function renderBranches(options: Parameters<typeof appMock>[0] = {}) {
    const app = appMock(options)
    const { settingsStore } = renderWithSettings(<ShellTab app={app} projectId="p1" />, { app })
    settingsStore.setState({ mainBranches: 'trunk, stable' })
    const field = (await screen.findByLabelText(
      'Main branches of this project',
    )) as HTMLInputElement
    return { app, settingsStore, field }
  }
  const save = () => fireEvent.click(screen.getByTestId(TEST_ID.settingsMainBranchesSave))
  const list = (store: { getState: () => { projectMainBranches: Record<string, string> } }) =>
    store.getState().projectMainBranches.p1

  it('saves a project list and returns to the app list, which its description names', async () => {
    const { app, settingsStore, field } = await renderBranches()
    const description = document.getElementById(field.getAttribute('aria-describedby') ?? '')
    expect(description?.textContent).toContain(
      'Leave empty to use the App Settings list: trunk, stable.',
    )
    expect(field.value).toBe('')
    fireEvent.change(field, { target: { value: ' release/1 ,release/1, Main' } })
    expect(list(settingsStore)).toBeUndefined()
    save()
    await screen.findByText('Saved')
    expect(app.state.set).toHaveBeenLastCalledWith(KEY, 'release/1, Main')
    expect(field.value).toBe('release/1, Main')
    expect(list(settingsStore)).toBe('release/1, Main')

    fireEvent.click(screen.getByRole('button', { name: 'Use App Settings list' }))
    await screen.findByText('Saved. This project uses the App Settings list.')
    expect(app.state.set).toHaveBeenLastCalledWith(KEY, '')
    expect(field.value).toBe('')
    expect(list(settingsStore)).toBe('')
  })

  it('keeps the previous list after a failed write and says so under the field', async () => {
    const { settingsStore, field } = await renderBranches({
      set: vi.fn().mockRejectedValue(new Error('disk full')),
    })
    act(() => settingsStore.setState({ projectMainBranches: { p1: 'old' } }))
    expect(field.value).toBe('old')
    fireEvent.change(field, { target: { value: 'new' } })
    save()
    expect((await screen.findByRole('alert')).textContent).toBe('Failed to save the main branches.')
    expect(field.getAttribute('aria-describedby')).toContain(screen.getByRole('alert').id)
    expect(list(settingsStore)).toBe('old')
    expect(field.value).toBe('new')
  })

  it('shows the error of a stored list that could not be used', async () => {
    const { settingsStore } = await renderBranches({
      get: vi.fn(async (key: string) => (key === KEY ? 'release/*' : null)),
    })
    act(() => settingsStore.getState().loadProjectMainBranches(['p1']))
    expect((await screen.findByRole('alert')).textContent).toContain('App Settings list is used')
    expect(list(settingsStore)).toBe('')
  })
})
