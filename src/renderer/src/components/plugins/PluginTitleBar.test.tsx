import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PluginTitleBar } from './PluginTitleBar'
import { ACTION_ERROR_MS } from './PluginView'
import { pluginInfo, pluginsApi } from './plugin-test-fixtures'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('PluginTitleBar', () => {
  it('shows only enabled plugins displayed in the title bar', () => {
    const { container } = render(
      <PluginTitleBar
        api={pluginsApi()}
        plugins={[
          pluginInfo(),
          pluginInfo({ id: 'off', name: 'Off', enabled: false }),
          pluginInfo({ id: 'tab', name: 'Tab', displaySlots: ['tab'] }),
        ]}
      />,
    )
    expect(container.querySelectorAll('.plugin-trigger')).toHaveLength(1)
    expect(screen.getByRole('button', { name: 'Docker: Docker 1/2' })).toBeTruthy()
  })

  it('follows shown, not global enablement, for project overrides (rule 23)', () => {
    const { container } = render(
      <PluginTitleBar
        api={pluginsApi()}
        plugins={[
          pluginInfo({ id: 'hidden', name: 'Hidden', enabled: true, shown: false }),
          pluginInfo({ id: 'project', name: 'Project', enabled: false, shown: true }),
        ]}
      />,
    )
    expect(container.querySelectorAll('.plugin-trigger')).toHaveLength(1)
    expect(screen.getByRole('button', { name: 'Project: Docker 1/2' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: /^Hidden/ })).toBeNull()
  })

  it('shows the plugin name without a summary', () => {
    render(
      <PluginTitleBar
        api={pluginsApi()}
        plugins={[pluginInfo({ status: 'starting', view: null })]}
      />,
    )
    expect(screen.getByRole('button', { name: 'Docker: Starting' }).textContent).toContain('Docker')
  })

  it('opens a popover with notice and sections as plain text; Escape closes it', () => {
    render(<PluginTitleBar api={pluginsApi()} plugins={[pluginInfo()]} />)
    fireEvent.click(screen.getByRole('button', { name: 'Docker: Docker 1/2' }))
    const dialog = screen.getByRole('dialog', { name: 'Docker' })
    expect(dialog.textContent).toContain('<b>not html</b>')
    expect(dialog.querySelector('b')).toBeNull()
    expect(screen.getByRole('region', { name: 'app' })).toBeTruthy()
    fireEvent.keyDown(dialog, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('closes on an outside click', () => {
    render(<PluginTitleBar api={pluginsApi()} plugins={[pluginInfo()]} />)
    fireEvent.click(screen.getByRole('button', { name: 'Docker: Docker 1/2' }))
    fireEvent.mouseDown(document.querySelector('.plugin-backdrop') as Element)
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('invokes an action, shows it busy and ignores repeated activation', async () => {
    let finish: () => void = () => undefined
    const invokeAction = vi.fn(() => new Promise<void>((resolve) => (finish = resolve)))
    render(<PluginTitleBar api={pluginsApi({ invokeAction })} plugins={[pluginInfo()]} />)
    fireEvent.click(screen.getByRole('button', { name: 'Docker: Docker 1/2' }))
    const stop = screen.getByRole('button', { name: 'Stop web' })
    fireEvent.click(stop)
    fireEvent.click(stop)
    expect(invokeAction).toHaveBeenCalledTimes(1)
    expect(invokeAction).toHaveBeenCalledWith('docker', 'stop', 'c1')
    await waitFor(() => expect((stop as HTMLButtonElement).disabled).toBe(true))
    await act(async () => finish())
    await waitFor(() => expect((stop as HTMLButtonElement).disabled).toBe(false))
    fireEvent.click(screen.getByRole('button', { name: 'Stop all app' }))
    expect(invokeAction).toHaveBeenLastCalledWith('docker', 'stop-all', 'project:app')
  })

  it('shows an action error next to the item for 10 s', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const invokeAction = vi
      .fn()
      .mockRejectedValue({ nekodeAppError: true, code: 'adapter', message: 'No such container' })
    render(<PluginTitleBar api={pluginsApi({ invokeAction })} plugins={[pluginInfo()]} />)
    fireEvent.click(screen.getByRole('button', { name: 'Docker: Docker 1/2' }))
    fireEvent.click(screen.getByRole('button', { name: 'Stop web' }))
    expect((await screen.findByRole('alert')).textContent).toBe('No such container')
    await act(async () => {
      vi.advanceTimersByTime(ACTION_ERROR_MS)
    })
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('opens badge links through main', () => {
    const openLink = vi.fn().mockResolvedValue(undefined)
    render(<PluginTitleBar api={pluginsApi({ openLink })} plugins={[pluginInfo()]} />)
    fireEvent.click(screen.getByRole('button', { name: 'Docker: Docker 1/2' }))
    fireEvent.click(screen.getByRole('button', { name: 'Open http://localhost:8080' }))
    expect(openLink).toHaveBeenCalledWith('docker', 'http://localhost:8080')
  })
})
