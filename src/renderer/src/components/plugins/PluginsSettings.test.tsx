import type { PluginInfo, PluginsChangedEvent } from '@shared/contracts/plugins-contract'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createAppApiStub } from '../../test/app-api-stub'
import { PluginsSettings } from './PluginsSettings'
import { pluginInfo, pluginsApi } from './plugin-test-fixtures'

const SCHEMA: PluginInfo['configSchema'] = [
  { key: 'source', label: 'Docker source', type: 'environment', default: 'local' },
  {
    key: 'refreshSeconds',
    label: 'Refresh interval',
    type: 'number',
    min: 2,
    max: 300,
    default: 5,
  },
  { key: 'filter', label: 'Filter', type: 'text', maxLength: 200 },
  { key: 'token', label: 'Token', type: 'secret' },
]

afterEach(cleanup)

describe('PluginsSettings', () => {
  it('lists plugins with source and status, and follows pushes', async () => {
    let push: (event: PluginsChangedEvent) => void = () => undefined
    const api = pluginsApi({
      list: vi.fn().mockResolvedValue([
        pluginInfo(),
        pluginInfo({
          id: 'user:old',
          name: 'Old',
          source: 'user',
          status: 'incompatible',
          enabled: false,
          error: 'Requires plugin API 3; NeKode supports 1, 2',
        }),
      ]),
      onChanged: vi.fn((callback) => {
        push = callback
        return () => undefined
      }),
    })
    render(<PluginsSettings api={api} />)
    expect(await screen.findByText('Running')).toBeTruthy()
    expect(screen.getByText('Incompatible')).toBeTruthy()
    expect(screen.getByText(/1.0.0 - Bundled/)).toBeTruthy()
    expect((screen.getByRole('switch', { name: 'Enable Old' }) as HTMLButtonElement).disabled).toBe(
      true,
    )
    act(() => push({ plugins: [pluginInfo({ status: 'crashed' })] }))
    expect(screen.getByText('Crashed')).toBeTruthy()
  })

  it('enables, disables and restarts', async () => {
    const api = pluginsApi({ list: vi.fn().mockResolvedValue([pluginInfo()]) })
    render(<PluginsSettings api={api} />)
    fireEvent.click(await screen.findByRole('switch', { name: 'Enable Docker' }))
    expect(api.setEnabled).toHaveBeenCalledWith('docker', false)
    fireEvent.click(screen.getByRole('button', { name: 'Restart Docker' }))
    expect(api.restart).toHaveBeenCalledWith('docker')
  })

  it('shows last error and plugin output in the expanded panel', async () => {
    const api = pluginsApi({
      list: vi
        .fn()
        .mockResolvedValue([
          pluginInfo({ status: 'error', error: 'Invalid view: summary.tone', stderrTail: 'boom' }),
        ]),
    })
    render(<PluginsSettings api={api} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Expand Docker' }))
    expect(screen.getByText('Invalid view: summary.tone')).toBeTruthy()
    expect(screen.getByText('boom')).toBeTruthy()
  })

  it('generates the settings form, saves typed values and shows a field error from main', async () => {
    const saveConfig = vi
      .fn()
      .mockRejectedValueOnce({
        nekodeAppError: true,
        code: 'validation',
        message: 'Refresh interval must be from 2 to 300.',
        detail: 'refreshSeconds',
      })
      .mockResolvedValueOnce(undefined)
    const api = pluginsApi({
      saveConfig,
      list: vi.fn().mockResolvedValue([
        pluginInfo({
          configSchema: SCHEMA,
          config: { source: 'wsl:Gone' },
          secretsSet: ['token'],
        }),
      ]),
      environmentOptions: vi.fn().mockResolvedValue([
        { value: 'local', label: 'Windows' },
        { value: 'wsl:Ubuntu', label: 'WSL: Ubuntu' },
      ]),
    })
    render(<PluginsSettings api={api} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Expand Docker' }))
    const form = screen.getByRole('form', { name: 'Docker settings' })
    const source = within(form).getByLabelText('Docker source') as HTMLSelectElement
    await waitFor(() => expect(source.disabled).toBe(false))
    expect(source.value).toBe('wsl:Gone')
    expect(within(source).getByText('WSL: Gone (Not installed)')).toBeTruthy()
    expect(within(form).getByText('set')).toBeTruthy()
    fireEvent.change(within(form).getByLabelText('Refresh interval'), { target: { value: '1' } })
    fireEvent.click(within(form).getByRole('button', { name: 'Save settings' }))
    expect(await within(form).findByText('Refresh interval must be from 2 to 300.')).toBeTruthy()
    expect(saveConfig).toHaveBeenLastCalledWith('docker', {
      source: 'wsl:Gone',
      refreshSeconds: 1,
      filter: null,
    })
    fireEvent.change(within(form).getByLabelText('Refresh interval'), { target: { value: '10' } })
    fireEvent.change(within(form).getByLabelText('Filter'), { target: { value: 'web' } })
    fireEvent.click(within(form).getByRole('button', { name: 'Change' }))
    fireEvent.change(within(form).getByLabelText('Token'), { target: { value: 'new-secret' } })
    fireEvent.click(within(form).getByRole('button', { name: 'Save settings' }))
    expect(await within(form).findByText('Saved')).toBeTruthy()
    expect(saveConfig).toHaveBeenLastCalledWith('docker', {
      source: 'wsl:Gone',
      refreshSeconds: 10,
      filter: 'web',
      token: 'new-secret',
    })
    fireEvent.click(within(form).getByRole('button', { name: 'Change' }))
    expect(within(form).queryByText('Saved')).toBeNull()
  })

  it('renders an aiProfile field as a select of headless profiles with Use default', async () => {
    const saveConfig = vi.fn().mockResolvedValue(undefined)
    const api = pluginsApi({
      saveConfig,
      list: vi.fn().mockResolvedValue([
        pluginInfo({
          configSchema: [{ key: 'ai', label: 'AI profile', type: 'aiProfile' }],
          config: { ai: 'f' },
        }),
      ]),
    })
    const app = createAppApiStub()
    vi.mocked(app.agentProfiles.libraryGet).mockResolvedValue({
      version: 1,
      profiles: [
        { id: 'c', name: 'ChatOnly', executable: 'x', args: ['{prompt}'] },
        { id: 'f', name: 'Fast', executable: 'x', args: ['{prompt}'], headlessArgs: ['{prompt}'] },
      ],
    })
    vi.mocked(app.ai.selectionGet).mockResolvedValue({
      version: 1,
      defaultProfileId: 'f',
      consumers: {},
    })
    render(<PluginsSettings api={api} ai={app} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Expand Docker' }))
    const form = screen.getByRole('form', { name: 'Docker settings' })
    const select = within(form).getByLabelText('AI profile') as HTMLSelectElement
    await waitFor(() => expect(select.disabled).toBe(false))
    expect([...select.options].map((option) => option.textContent)).toEqual([
      'Use default (project default, else Fast)',
      'Fast',
    ])
    expect(select.value).toBe('f')
    fireEvent.change(select, { target: { value: '' } })
    fireEvent.click(within(form).getByRole('button', { name: 'Save settings' }))
    await waitFor(() => expect(saveConfig).toHaveBeenLastCalledWith('docker', { ai: null }))
  })

  it('saves Display in at once with the chosen slots in slot order', async () => {
    const saveSlots = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce({
      nekodeAppError: true,
      code: 'validation',
      message: 'This plugin cannot be shown in Tab.',
    })
    const api = pluginsApi({
      saveSlots,
      list: vi.fn().mockResolvedValue([pluginInfo({ displaySlots: ['tab'] })]),
    })
    render(<PluginsSettings api={api} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Expand Docker' }))
    const group = screen.getByRole('group', { name: 'Docker display places' })
    expect(within(group).queryByRole('checkbox', { name: 'Right panel' })).toBeNull()
    expect((within(group).getByRole('checkbox', { name: 'Tab' }) as HTMLInputElement).checked).toBe(
      true,
    )
    fireEvent.click(within(group).getByRole('checkbox', { name: 'Title bar' }))
    expect(saveSlots).toHaveBeenLastCalledWith('docker', ['titleBar', 'tab'])
    await waitFor(() =>
      expect(
        (within(group).getByRole('checkbox', { name: 'Tab' }) as HTMLInputElement).disabled,
      ).toBe(false),
    )
    fireEvent.click(within(group).getByRole('checkbox', { name: 'Tab' }))
    expect(saveSlots).toHaveBeenLastCalledWith('docker', [])
    expect(await within(group).findByRole('alert')).toBeTruthy()
    expect(screen.getByText('This plugin cannot be shown in Tab.')).toBeTruthy()
  })
  it('keeps every Display in toggle made before a re-render and saves them in order', async () => {
    const resolvers: Array<() => void> = []
    const saveSlots = vi.fn(() => new Promise<void>((resolve) => resolvers.push(resolve)))
    const api = pluginsApi({
      saveSlots,
      list: vi
        .fn()
        .mockResolvedValue([
          pluginInfo({ slots: ['titleBar', 'rightPanel', 'tab'], displaySlots: ['titleBar'] }),
        ]),
    })
    render(<PluginsSettings api={api} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Expand Docker' }))
    const group = screen.getByRole('group', { name: 'Docker display places' })
    const rightPanel = within(group).getByRole('checkbox', { name: 'Right panel' })
    const tab = within(group).getByRole('checkbox', { name: 'Tab' })
    // Two toggles in one task: the second must build on the first.
    act(() => {
      fireEvent.click(rightPanel)
      fireEvent.click(tab)
    })
    // The second save waits for the first.
    expect(saveSlots).toHaveBeenCalledTimes(1)
    expect(saveSlots).toHaveBeenLastCalledWith('docker', ['titleBar', 'rightPanel'])
    expect((tab as HTMLInputElement).checked).toBe(true)
    await act(async () => resolvers[0]())
    await waitFor(() => expect(saveSlots).toHaveBeenCalledTimes(2))
    expect(saveSlots).toHaveBeenLastCalledWith('docker', ['titleBar', 'rightPanel', 'tab'])
    await act(async () => resolvers[1]())
  })

  it('shows local update availability, source folder and checks for updates', async () => {
    const api = pluginsApi({
      list: vi.fn().mockResolvedValue([
        pluginInfo({
          id: 'example',
          name: 'Example',
          source: 'user',
          update: {
            status: 'available',
            sourceDir: '/source/example',
            sourceVersion: '1.1.0',
          },
        }),
      ]),
    })
    render(<PluginsSettings api={api} />)
    expect(await screen.findByText('Update available: 1.1.0')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Check for updates' }))
    expect(api.checkUpdates).toHaveBeenCalled()
    expect(await screen.findByText('Checked for updates.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Expand Example' }))
    expect(screen.getByText('Update available: installed 1.0.0, source 1.1.0.')).toBeTruthy()
    expect(screen.getByText('Source folder: /source/example')).toBeTruthy()
    expect(
      (screen.getByRole('button', { name: 'Update Example' }) as HTMLButtonElement).disabled,
    ).toBe(false)
  })

  it('updates a plugin only after the trust confirmation', async () => {
    const prepareUpdate = vi.fn().mockResolvedValue({
      token: 'update-token',
      id: 'example',
      name: 'Example',
      version: '1.1.0',
      installedVersion: '1.0.0',
      sourceDir: '/source/example',
    })
    const confirmUpdate = vi.fn().mockResolvedValue(undefined)
    const api = pluginsApi({
      list: vi.fn().mockResolvedValue([
        pluginInfo({
          id: 'example',
          name: 'Example',
          source: 'user',
          enabled: true,
          update: {
            status: 'available',
            sourceDir: '/source/example',
            sourceVersion: '1.1.0',
          },
        }),
      ]),
      prepareUpdate,
      confirmUpdate,
    })
    render(<PluginsSettings api={api} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Expand Example' }))
    fireEvent.click(screen.getByRole('button', { name: 'Update Example' }))
    const dialog = await screen.findByRole('dialog', { name: 'Update Example 1.1.0?' })
    expect(document.activeElement).toBe(within(dialog).getByRole('button', { name: 'Cancel' }))
    expect(prepareUpdate).toHaveBeenCalledWith('example')
    expect(
      within(dialog).getByText(/runs as its own process with your user permissions/),
    ).toBeTruthy()
    expect(within(dialog).getByText(/replaces the installed version 1.0.0 with 1.1.0/)).toBeTruthy()
    expect(within(dialog).getByText(/Source folder: \/source\/example/)).toBeTruthy()
    expect(
      within(dialog).getByText(/settings, project overrides and enabled state stay unchanged/),
    ).toBeTruthy()
    expect(confirmUpdate).not.toHaveBeenCalled()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Update' }))
    expect(confirmUpdate).toHaveBeenCalledWith('update-token')
    expect(await screen.findByText('Updated Example to 1.1.0.')).toBeTruthy()
  })

  it('shows an update preparation error and copies nothing', async () => {
    const api = pluginsApi({
      list: vi.fn().mockResolvedValue([
        pluginInfo({
          id: 'example',
          name: 'Example',
          source: 'user',
          update: {
            status: 'available',
            sourceDir: '/source/example',
            sourceVersion: '1.1.0',
          },
        }),
      ]),
      prepareUpdate: vi.fn().mockRejectedValue({
        nekodeAppError: true,
        code: 'validation',
        message: 'The update source folder is not available: /source/example',
      }),
    })
    render(<PluginsSettings api={api} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Expand Example' }))
    fireEvent.click(screen.getByRole('button', { name: 'Update Example' }))
    expect(
      await screen.findByText('The update source folder is not available: /source/example'),
    ).toBeTruthy()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('installs from a folder after the trust confirmation', async () => {
    const api = pluginsApi({
      list: vi.fn().mockResolvedValue([pluginInfo()]),
      install: vi
        .fn()
        .mockResolvedValueOnce({ status: 'canceled' })
        .mockResolvedValueOnce({
          status: 'confirm',
          token: 'tok',
          id: 'example',
          name: 'Example',
          version: '1.0.0',
          replaces: { name: 'Example', version: '0.9.0' },
          overridesBundled: false,
        }),
    })
    render(<PluginsSettings api={api} />)
    const install = await screen.findByRole('button', { name: 'Install plugin…' })
    fireEvent.click(install)
    await waitFor(() => expect(api.install).toHaveBeenCalledTimes(1))
    expect(screen.queryByRole('dialog')).toBeNull()
    await waitFor(() => expect((install as HTMLButtonElement).disabled).toBe(false))
    fireEvent.click(install)
    const dialog = await screen.findByRole('dialog', { name: 'Install Example 1.0.0?' })
    expect(document.activeElement).toBe(within(dialog).getByRole('button', { name: 'Cancel' }))
    expect(
      within(dialog).getByText(/runs as its own process with your user permissions/),
    ).toBeTruthy()
    expect(within(dialog).getByText(/replaces the installed Example 0.9.0/)).toBeTruthy()
    expect(api.confirmInstall).not.toHaveBeenCalled()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Replace' }))
    expect(api.confirmInstall).toHaveBeenCalledWith('tok')
    expect(await screen.findByText('Installed Example. Enable it to start it.')).toBeTruthy()
  })

  it('shows install validation errors and copies nothing', async () => {
    const api = pluginsApi({
      install: vi.fn().mockRejectedValue({
        nekodeAppError: true,
        code: 'validation',
        message: 'Invalid plugin.json: slots must be a non-empty array of slots',
      }),
    })
    render(<PluginsSettings api={api} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Install plugin…' }))
    expect(
      await screen.findByText('Invalid plugin.json: slots must be a non-empty array of slots'),
    ).toBeTruthy()
    expect(api.confirmInstall).not.toHaveBeenCalled()
  })

  it('removes only user plugins after confirmation and reloads plugins', async () => {
    const api = pluginsApi({
      list: vi
        .fn()
        .mockResolvedValue([
          pluginInfo(),
          pluginInfo({ id: 'example', name: 'Example', source: 'overridesBundled' }),
        ]),
    })
    render(<PluginsSettings api={api} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Expand Docker' }))
    expect(screen.queryByRole('button', { name: 'Remove Docker' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Expand Example' }))
    fireEvent.click(screen.getByRole('button', { name: 'Remove Example' }))
    const dialog = screen.getByRole('dialog', { name: 'Remove Example?' })
    expect(document.activeElement).toBe(within(dialog).getByRole('button', { name: 'Cancel' }))
    expect(within(dialog).getByText(/bundled plugin it overrides comes back/)).toBeTruthy()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Remove' }))
    expect(api.remove).toHaveBeenCalledWith('example')
    expect(await screen.findByText('Removed Example.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Reload plugins' }))
    expect(api.reload).toHaveBeenCalledTimes(1)
    expect(await screen.findByText('Plugins reloaded.')).toBeTruthy()
  })

  it('hides Display in for headless domain plugins, supports file fields, and renders legacy adapter notices', async () => {
    const saveConfig = vi.fn().mockResolvedValue(undefined)
    const pickFile = vi.fn().mockResolvedValue('/path/to/creds.json')
    const api = pluginsApi({
      list: vi.fn().mockResolvedValue([
        pluginInfo({
          id: 'tp-domain',
          name: 'Task Progress Domain',
          slots: [],
          displaySlots: [],
          capabilities: ['task-progress'],
          configSchema: [{ key: 'dataFile', label: 'Data file', type: 'file' }],
        }),
      ]),
      legacyAdapters: vi.fn().mockResolvedValue([
        {
          domain: 'usage',
          id: 'custom-usage',
          name: 'Custom Usage',
          directory: '/userData/usage-adapters/custom-usage',
          manifestFile: 'usage-adapter.json',
          message: 'Legacy adapter manifest "usage-adapter.json" (usage) is not supported.',
        },
      ]),
      saveConfig,
      pickFile,
    })
    render(<PluginsSettings api={api} />)
    expect(await screen.findByText(/Task progress/)).toBeTruthy()
    expect(await screen.findByText('Legacy adapters')).toBeTruthy()
    expect(
      screen.getByText('Legacy adapter manifest "usage-adapter.json" (usage) is not supported.'),
    ).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Expand Task Progress Domain' }))
    expect(screen.queryByRole('group', { name: 'Task Progress Domain display places' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Browse Data file' }))
    await waitFor(() =>
      expect((screen.getByLabelText('Data file') as HTMLInputElement).value).toBe(
        '/path/to/creds.json',
      ),
    )
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }))
    await waitFor(() =>
      expect(saveConfig).toHaveBeenCalledWith('tp-domain', { dataFile: '/path/to/creds.json' }),
    )
  })

  it('shows Saved. with the plugin error next to Save settings when the plugin enters Error (plugin-docker.conflict)', async () => {
    let push: ((event: { plugins: ReturnType<typeof pluginInfo>[] }) => void) | null = null
    const dockerPlugin = pluginInfo({
      configSchema: [
        { key: 'context', label: 'Docker context', type: 'text' },
        { key: 'host', label: 'Docker host', type: 'text' },
      ],
    })
    const saveConfig = vi.fn(async () => {
      push?.({
        plugins: [
          {
            ...dockerPlugin,
            status: 'error',
            error: 'Set either Docker context or Docker host, not both.',
          },
        ],
      })
    })
    const api = pluginsApi({
      list: vi.fn().mockResolvedValue([dockerPlugin]),
      onChanged: vi.fn((callback) => {
        push = callback
        return () => {
          push = null
        }
      }),
      saveConfig,
    })
    render(<PluginsSettings api={api} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Expand Docker' }))
    fireEvent.change(screen.getByLabelText('Docker context'), { target: { value: 'ctx' } })
    fireEvent.change(screen.getByLabelText('Docker host'), {
      target: { value: 'tcp://localhost:2375' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }))
    const status = await screen.findByRole('status')
    expect(status.textContent).toBe('Saved. Set either Docker context or Docker host, not both.')
  })

  it('shows the empty-list guidance when no plugins are installed (settings-plugins.empty)', async () => {
    const api = pluginsApi({ list: vi.fn().mockResolvedValue([]) })
    render(<PluginsSettings api={api} />)
    expect(
      await screen.findByText('No plugins found. Use Install plugin… to add one.'),
    ).toBeTruthy()
  })

  it('shows errors on every invalid field and focuses the first invalid field (settings-plugins.save)', async () => {
    const saveConfig = vi.fn().mockRejectedValue({
      nekodeAppError: true,
      code: 'validation',
      message: 'Refresh interval must be from 2 to 300.',
      detail: 'refreshSeconds',
      data: {
        refreshSeconds: 'Refresh interval must be from 2 to 300.',
        filter: 'Filter must be at most 200 characters.',
      },
    })
    const api = pluginsApi({
      saveConfig,
      list: vi.fn().mockResolvedValue([pluginInfo({ configSchema: SCHEMA })]),
      environmentOptions: vi.fn().mockResolvedValue([{ value: 'local', label: 'Windows' }]),
    })
    render(<PluginsSettings api={api} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Expand Docker' }))
    const form = screen.getByRole('form', { name: 'Docker settings' })
    const refresh = within(form).getByLabelText('Refresh interval') as HTMLInputElement
    fireEvent.change(refresh, { target: { value: '1' } })
    fireEvent.change(within(form).getByLabelText('Filter'), { target: { value: 'x'.repeat(201) } })
    fireEvent.click(within(form).getByRole('button', { name: 'Save settings' }))
    expect(await within(form).findByText('Refresh interval must be from 2 to 300.')).toBeTruthy()
    expect(within(form).getByText('Filter must be at most 200 characters.')).toBeTruthy()
    expect(document.activeElement).toBe(refresh)
    expect(within(form).queryByText('Saved')).toBeNull()
  })

  it('focuses the masked secret control when a required secret is the first invalid field (settings-plugins.save)', async () => {
    const saveConfig = vi.fn().mockRejectedValue({
      nekodeAppError: true,
      code: 'validation',
      message: 'Token is required.',
      detail: 'token',
      data: { token: 'Token is required.' },
    })
    const api = pluginsApi({
      saveConfig,
      list: vi.fn().mockResolvedValue([
        pluginInfo({
          configSchema: [{ key: 'token', label: 'Token', type: 'secret', required: true }],
        }),
      ]),
    })
    render(<PluginsSettings api={api} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Expand Docker' }))
    const form = screen.getByRole('form', { name: 'Docker settings' })
    fireEvent.click(within(form).getByRole('button', { name: 'Save settings' }))
    expect(await within(form).findByText('Token is required.')).toBeTruthy()
    expect(document.activeElement).toBe(within(form).getByRole('button', { name: 'Change' }))
  })
})
