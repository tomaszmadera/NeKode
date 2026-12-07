import type { AppApi } from '@shared/ipc-contract'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TEST_ID } from '../../lib/test-ids'
import { createAppApiStub } from '../../test/app-api-stub'
import { ActionSettings } from '../actions/ActionSettings'
import { pluginsInSlot } from './PluginSlots'
import { ProjectPluginsSettings } from './ProjectPluginsSettings'
import { pluginInfo, pluginsApi } from './plugin-test-fixtures'

afterEach(cleanup)

const scoped = pluginInfo({
  id: 'example',
  name: 'Example',
  source: 'user',
  enabled: false,
  projectScoped: true,
  config: { greeting: 'Hello' },
  configSchema: [
    { key: 'greeting', label: 'Greeting', type: 'text', projectOverridable: true },
    { key: 'compact', label: 'Compact', type: 'boolean', projectOverridable: true },
    { key: 'mode', label: 'Mode', type: 'choice', choices: ['a', 'b'], projectOverridable: true },
    { key: 'every', label: 'Every', type: 'number', min: 1, max: 60 },
  ],
})

describe('ProjectPluginsSettings', () => {
  it('shows enablement and overridable fields with the inherited values, then saves', async () => {
    const api = pluginsApi({
      projectOverrides: vi
        .fn()
        .mockResolvedValueOnce({
          example: { enabled: 'inherit', config: { mode: 'b' }, secretsSet: [] },
        })
        .mockResolvedValueOnce({
          example: { enabled: 'off', config: { greeting: 'Yo' }, secretsSet: [] },
        }),
    })
    render(<ProjectPluginsSettings api={api} projectId="p1" plugins={[pluginInfo(), scoped]} />)
    const form = await screen.findByRole('form', { name: 'Example project settings' })
    // Only projectScoped plugins and only their projectOverridable fields.
    expect(screen.queryByRole('form', { name: 'Docker project settings' })).toBeNull()
    expect(within(form).queryByLabelText('Every')).toBeNull()
    const enabled = within(form).getByLabelText('Enabled in this project') as HTMLSelectElement
    expect(enabled.value).toBe('inherit')
    expect(within(enabled).getByText('Inherit (Off)')).toBeTruthy()
    const greeting = within(form).getByLabelText('Greeting') as HTMLInputElement
    expect(greeting.value).toBe('')
    expect(greeting.placeholder).toBe('Inherit (Hello)')
    expect((within(form).getByLabelText('Mode') as HTMLSelectElement).value).toBe('b')

    fireEvent.change(enabled, { target: { value: 'off' } })
    fireEvent.change(greeting, { target: { value: 'Yo' } })
    fireEvent.change(within(form).getByLabelText('Mode'), { target: { value: '' } })
    fireEvent.click(within(form).getByRole('button', { name: 'Save project settings' }))
    await waitFor(() =>
      expect(api.saveProjectOverrides).toHaveBeenCalledWith('p1', 'example', {
        enabled: 'off',
        // A cleared override (empty) is sent as null and inherits.
        config: { greeting: 'Yo', compact: null, mode: null },
      }),
    )
    const saved = await screen.findByRole('form', { name: 'Example project settings' })
    expect(await within(saved).findByText('Saved.')).toBeTruthy()
    expect(
      (within(saved).getByLabelText('Enabled in this project') as HTMLSelectElement).value,
    ).toBe('off')
  })

  it('shows a field error from main and keeps the draft', async () => {
    const api = pluginsApi({
      projectOverrides: vi.fn().mockResolvedValue({}),
      saveProjectOverrides: vi.fn().mockRejectedValue({
        nekodeAppError: true,
        code: 'validation',
        message: 'Greeting must be text.',
        detail: 'greeting',
      }),
    })
    render(<ProjectPluginsSettings api={api} projectId="p1" plugins={[scoped]} />)
    const form = await screen.findByRole('form', { name: 'Example project settings' })
    fireEvent.change(within(form).getByLabelText('Compact'), { target: { value: 'on' } })
    fireEvent.click(within(form).getByRole('button', { name: 'Save project settings' }))
    expect(await within(form).findByText('Greeting must be text.')).toBeTruthy()
    expect((within(form).getByLabelText('Compact') as HTMLSelectElement).value).toBe('on')
  })
})

describe('Project settings Plugins tab', () => {
  function renderSettings(plugins: ReturnType<typeof pluginInfo>[]) {
    const app = createAppApiStub() as AppApi
    render(
      <ActionSettings
        app={app}
        actions={[]}
        projectId="p1"
        projectPath="/p1"
        onRefresh={vi.fn().mockResolvedValue(undefined)}
        onClose={vi.fn()}
        initialTab="plugins"
        plugins={plugins}
      />,
    )
    return app
  }

  it('appears only when a plugin is projectScoped', async () => {
    renderSettings([pluginInfo()])
    expect(screen.queryByTestId(TEST_ID.settingsPluginsTab)).toBeNull()
    // Without the page, the requested Plugins tab falls back to Shell.
    expect(screen.getByTestId(TEST_ID.settingsShellTab).getAttribute('aria-selected')).toBe('true')
    cleanup()
    const app = renderSettings([scoped])
    expect(screen.getByTestId(TEST_ID.settingsPluginsTab)).toBeTruthy()
    expect(await screen.findByRole('form', { name: 'Example project settings' })).toBeTruthy()
    expect(app.plugins.projectOverrides).toHaveBeenCalledWith('p1')
  })
})

describe('pluginsInSlot', () => {
  it('follows main `shown`, so a project Off hides the plugin in every slot', () => {
    const hidden = pluginInfo({ id: 'off', shown: false, displaySlots: ['titleBar', 'tab'] })
    const onForProject = pluginInfo({
      id: 'on',
      enabled: false,
      shown: true,
      displaySlots: ['tab'],
    })
    expect(pluginsInSlot([hidden, onForProject], 'tab').map((plugin) => plugin.id)).toEqual(['on'])
    expect(pluginsInSlot([hidden, onForProject], 'titleBar')).toEqual([])
  })
})

describe('ProjectPluginsSettings file field', () => {
  it('picks and saves a project-overridable file field', async () => {
    const saveProjectOverrides = vi.fn().mockResolvedValue(undefined)
    const pickFile = vi.fn().mockResolvedValue('/repo/override.json')
    const plugin = pluginInfo({
      id: 'domain-file',
      name: 'Domain File',
      projectScoped: true,
      slots: [],
      displaySlots: [],
      capabilities: ['kanban'],
      configSchema: [
        { key: 'configFile', label: 'Config file', type: 'file', projectOverridable: true },
      ],
    })
    const api = pluginsApi({
      projectOverrides: vi.fn().mockResolvedValue({}),
      saveProjectOverrides,
      pickFile,
    })
    render(<ProjectPluginsSettings api={api} projectId="p1" plugins={[plugin]} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Browse Config file' }))
    await waitFor(() =>
      expect((screen.getByLabelText('Config file') as HTMLInputElement).value).toBe(
        '/repo/override.json',
      ),
    )
    fireEvent.click(screen.getByRole('button', { name: 'Save project settings' }))
    await waitFor(() =>
      expect(saveProjectOverrides).toHaveBeenCalledWith('p1', 'domain-file', {
        enabled: 'inherit',
        config: { configFile: '/repo/override.json' },
      }),
    )
  })
})
