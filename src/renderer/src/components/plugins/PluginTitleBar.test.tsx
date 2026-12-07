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
    const invokeAction = vi.fn(
      () =>
        new Promise<undefined>((resolve) => {
          finish = () => resolve(undefined)
        }),
    )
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

function quickNotes(text = '', revision = 0, instanceId = 'running-instance') {
  return pluginInfo({
    id: 'quick-notes',
    name: 'Quick notes',
    editorInstanceId: instanceId,
    view: {
      sections: [],
      editor: { id: 'note', label: 'Note', saveActionId: 'save', text, revision },
    },
  })
}

function openNote() {
  fireEvent.click(screen.getByRole('button', { name: 'Quick notes: Running' }))
  return screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Note' })
}

describe('Quick notes editor', () => {
  it('keeps ordinary actions and notices available alongside an API 2 editor', async () => {
    const view = pluginInfo().view
    const invokeAction = vi.fn().mockResolvedValue(undefined)
    const plugin = pluginInfo({
      id: 'editor-plugin',
      name: 'Editor plugin',
      source: 'user',
      editorInstanceId: 'running-instance',
      view: {
        sections: view?.sections ?? [],
        notice: { text: 'Editor notice', tone: 'neutral' },
        editor: { id: 'note', label: 'Note', saveActionId: 'save', text: '', revision: 0 },
      },
    })
    render(<PluginTitleBar api={pluginsApi({ invokeAction })} plugins={[plugin]} />)
    fireEvent.click(screen.getByRole('button', { name: 'Editor plugin: Running' }))
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Note' }))
    expect(screen.getByText('Editor notice')).toBeTruthy()
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Stop web' })))
    expect(invokeAction).toHaveBeenCalledExactlyOnceWith('editor-plugin', 'stop', 'c1')
  })

  it('keeps a replacement editor separate from an earlier editor and its late save', async () => {
    let finish: (value: { text: string; revision: number }) => void = () => undefined
    const invokeAction = vi.fn(
      () => new Promise<{ text: string; revision: number }>((resolve) => (finish = resolve)),
    )
    const api = pluginsApi({ invokeAction })
    const first = quickNotes('first saved', 10)
    const second = {
      ...first,
      view: {
        sections: [],
        editor: {
          id: 'other',
          label: 'Other note',
          saveActionId: 'save',
          text: 'second',
          revision: 0,
        },
      },
    }
    const { rerender } = render(<PluginTitleBar api={api} plugins={[first]} />)
    fireEvent.change(openNote(), { target: { value: 'first draft' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    rerender(<PluginTitleBar api={api} plugins={[second]} />)
    const field = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Other note' })
    expect(field.value).toBe('second')
    await act(async () => finish({ text: 'first draft', revision: 11 }))
    expect(field.value).toBe('second')
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Save' }).disabled).toBe(true)
  })

  it('holds a literal draft through dismissal and disablement, then saves outside IME composition', async () => {
    const text = ' Śnieg 🐈\n  <b>  '
    const invokeAction = vi.fn().mockResolvedValue({ text, revision: 1 })
    const api = pluginsApi({ invokeAction })
    const { rerender } = render(<PluginTitleBar api={api} plugins={[quickNotes()]} />)
    const field = openNote()
    expect(document.activeElement).toBe(field)
    fireEvent.change(field, { target: { value: text } })
    expect(api.setQuickNotesQuitWarning).toHaveBeenLastCalledWith(true)
    fireEvent.keyDown(field, { key: 'Escape' })
    expect(openNote().value).toBe(text)
    rerender(<PluginTitleBar api={api} plugins={[{ ...quickNotes(), shown: false, view: null }]} />)
    expect(screen.queryByRole('textbox')).toBeNull()
    rerender(<PluginTitleBar api={api} plugins={[quickNotes('', 0, 'replacement-instance')]} />)
    const reopened = openNote()
    expect(reopened.value).toBe(text)
    fireEvent.keyDown(reopened, { key: 'Enter', ctrlKey: true, isComposing: true })
    expect(invokeAction).not.toHaveBeenCalled()
    fireEvent.keyDown(reopened, { key: 'Enter', ctrlKey: true })
    expect(invokeAction).toHaveBeenCalledExactlyOnceWith('quick-notes', 'save', 'note', {
      kind: 'save',
      text,
      revision: 0,
      instanceId: 'replacement-instance',
    })
    expect(await screen.findByText('Saved')).toBeTruthy()
    expect(api.setQuickNotesQuitWarning).toHaveBeenLastCalledWith(false)
  })

  it('reconciles an unconfirmed save by reading and requires an explicit conflict choice', async () => {
    const invokeAction = vi
      .fn()
      .mockRejectedValueOnce(new Error('Save timed out'))
      .mockResolvedValueOnce({ text: 'other text', revision: 2 })
      .mockResolvedValueOnce({ text: 'draft', revision: 3 })
    const api = pluginsApi({ invokeAction })
    render(<PluginTitleBar api={api} plugins={[quickNotes('saved', 1)]} />)
    const field = openNote()
    fireEvent.change(field, { target: { value: 'ę'.repeat(8193) } })
    expect(screen.getByText('The note must fit in 16 KiB of UTF-8 text.')).toBeTruthy()
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Save' }).disabled).toBe(true)
    fireEvent.change(field, { target: { value: 'draft' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Check saved note' }))
    await screen.findByText('The saved note changed. Choose which text to keep.')
    expect(field.value).toBe('draft')
    expect(invokeAction).toHaveBeenLastCalledWith('quick-notes', 'save', 'note', {
      kind: 'read',
      instanceId: 'running-instance',
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }))
    expect(invokeAction).toHaveBeenLastCalledWith('quick-notes', 'save', 'note', {
      kind: 'save',
      instanceId: 'running-instance',
      text: 'draft',
      revision: 2,
    })
    expect(await screen.findByText('Saved')).toBeTruthy()
  })
})
