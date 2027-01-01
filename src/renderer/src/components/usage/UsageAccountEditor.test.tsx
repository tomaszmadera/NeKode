import type { UsageAdapter, UsageConnection } from '@shared/contracts/usage-contract'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { createAppApiStub } from '../../test/app-api-stub'
import { UsageAccountEditor } from './UsageAccountEditor'
import { UsageSourcePicker } from './UsageSourcePicker'

afterEach(cleanup)

const quota: UsageAdapter = {
  id: 'usage-quota',
  name: 'Usage Quota',
  serviceId: 'usage-quota',
  bundled: true,
  protocolVersion: 3,
  invocation: { command: 'node', args: ['index.cjs'] },
  sourceKind: 'api',
  capabilities: ['window'],
  minimumRefreshSeconds: 300,
  configSchema: [
    {
      key: 'subscription',
      label: 'Subscription',
      type: 'choice',
      choices: ['ChatGPT', 'Claude', 'OpenCode Go'],
    },
    { key: 'goKey', label: 'OpenCode Go API key', type: 'secret', description: 'Go key help.' },
  ],
  experimental: true,
  enabled: true,
  running: true,
}

const savedGo: UsageConnection = {
  id: 'go',
  label: 'My Go quota',
  serviceId: 'usage-quota',
  adapterId: 'usage-quota',
  enabled: true,
  config: { subscription: 'OpenCode Go' },
  secretKeys: ['goKey'],
}

function renderEditor(initial: UsageConnection, isNew = false) {
  const app = createAppApiStub()
  const onSave = vi.fn(async (_connection: UsageConnection) => {})
  const onCancel = vi.fn()
  render(
    <UsageAccountEditor {...{ app, initial, isNew, onSave, onCancel }} adapter={quota} switchOn />,
  )
  return { app, onSave, onCancel }
}

it('asks for a method only when the chosen service has multiple connections', () => {
  const external = {
    ...quota,
    id: 'external-chatgpt',
    name: 'External ChatGPT',
    bundled: false,
    serviceId: 'chatgpt',
    configSchema: [],
  }
  const hub = { ...external, id: 'hub', name: 'Personal Data Hub', serviceId: 'personal-data-hub' }
  const onPick = vi.fn()
  render(<UsageSourcePicker adapters={[quota, external, hub]} onPick={onPick} onCancel={vi.fn()} />)
  fireEvent.click(screen.getByRole('button', { name: /Claude/ }))
  expect(onPick).toHaveBeenLastCalledWith({
    adapter: quota,
    subscription: 'Claude',
    label: 'Claude',
  })
  fireEvent.click(screen.getByRole('button', { name: /Personal Data Hub/ }))
  expect(onPick).toHaveBeenLastCalledWith({ adapter: hub, label: 'Personal Data Hub' })
  fireEvent.click(screen.getByRole('button', { name: /ChatGPT/ }))
  expect(onPick).toHaveBeenCalledTimes(2)
  const methods = within(screen.getByRole('group', { name: 'Connect to ChatGPT' }))
  fireEvent.click(methods.getByRole('button', { name: /External ChatGPT/ }))
  expect(onPick).toHaveBeenLastCalledWith({ adapter: external, label: 'ChatGPT' })
})

it.each(['ChatGPT', 'Claude'])(
  'shows %s setup and keeps Go fields out of its draft',
  async (subscription) => {
    const { app, onSave } = renderEditor(
      {
        ...savedGo,
        label: subscription,
        config: { subscription },
        secretKeys: [],
      },
      true,
    )
    expect(screen.getByDisplayValue(subscription)).toBeTruthy()
    expect(screen.getByText(/^Sign in with /)).toBeTruthy()
    expect(screen.queryByLabelText('Adapter')).toBeNull()
    expect(screen.queryByLabelText('OpenCode Go API key')).toBeNull()
    expect(screen.queryByRole('button', { name: /Clear stored/ })).toBeNull()
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Test' })))
    expect(app.usage.test).toHaveBeenCalledWith(
      expect.objectContaining({ config: { subscription } }),
    )
    expect(screen.getByRole('status').textContent).toBe(`Test succeeded: ${subscription}`)
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Save' })))
    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({ label: subscription, config: { subscription } }),
    )
    expect(screen.queryByRole('status')).toBeNull()
  },
)

it('allows saving Go without a key and shows removal only for a stored key', async () => {
  const { onSave } = renderEditor({ ...savedGo, secretKeys: [] }, true)
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Test' }).disabled).toBe(true)
  expect(screen.getByText('Enter an OpenCode Go API key to test this source.')).toBeTruthy()
  expect(screen.queryByRole('button', { name: /Clear stored/ })).toBeNull()
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Save' })))
  expect(onSave.mock.lastCall?.[0].config).toEqual({ subscription: 'OpenCode Go' })
  fireEvent.change(screen.getByLabelText('OpenCode Go API key'), {
    target: { value: 'fixture-key' },
  })
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Test' }).disabled).toBe(false)
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Save' })))
  expect(onSave).toHaveBeenCalledWith(
    expect.objectContaining({ config: { subscription: 'OpenCode Go', goKey: 'fixture-key' } }),
  )
})

it('distinguishes keeping a key, explicitly clearing it, and cancelling a subscription change', async () => {
  const { app, onSave, onCancel } = renderEditor(savedGo)
  const save = screen.getByRole('button', { name: 'Save' })
  const test = screen.getByRole('button', { name: 'Test' })
  expect(screen.getByPlaceholderText('Secret stored. Leave blank to keep.')).toBeTruthy()
  await act(async () => fireEvent.click(save))
  expect(onSave.mock.lastCall?.[0].config).toEqual({ subscription: 'OpenCode Go' })

  fireEvent.click(screen.getByRole('button', { name: 'Clear stored OpenCode Go API key' }))
  expect(screen.getByText('The stored key will be removed when you save.')).toBeTruthy()
  expect(screen.queryByRole('button', { name: /Clear stored/ })).toBeNull()
  await act(async () => fireEvent.click(save))
  expect(onSave.mock.lastCall?.[0].config).toEqual({ subscription: 'OpenCode Go', goKey: '' })

  fireEvent.click(screen.getByRole('button', { name: 'Change subscription' }))
  fireEvent.click(screen.getByRole('radio', { name: 'Claude' }))
  expect(screen.queryByLabelText('OpenCode Go API key')).toBeNull()
  expect(
    screen.getByText('Saving this subscription will remove the stored OpenCode Go key.'),
  ).toBeTruthy()
  await act(async () => fireEvent.click(test))
  expect(app.usage.test).toHaveBeenCalledWith(
    expect.objectContaining({ config: { subscription: 'Claude' }, secretKeys: [] }),
  )
  onSave.mockClear()
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  expect(onCancel).toHaveBeenCalledOnce()
  expect(onSave).not.toHaveBeenCalled()
})
