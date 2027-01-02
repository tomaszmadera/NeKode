import type { DictationResult } from '@shared/contracts/dictation-contract'
import type { NotificationsApi } from '@shared/contracts/notifications-contract'
import type { PluginsApi } from '@shared/contracts/plugins-contract'
import { QUICK_NOTES_PAGE_SIZE, type QuickNote } from '@shared/contracts/quick-notes-contract'
import type { AppApi } from '@shared/ipc-contract'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DesktopDictationControl } from '../../hooks/useDesktopDictation'
import { useDictation } from '../../hooks/useDictation'
import { installDictationHotkey } from '../../lib/dictation/hotkey'
import { encodeWav } from '../../lib/dictation/wav'
import { restoreClipboard, stubClipboard } from '../../test/clipboard-stub'
import { dictationControl } from '../../test/dictation-control-stub'
import { PluginTitleBar } from './PluginTitleBar'
import { ACTION_ERROR_MS, resetPluginViewActionState } from './PluginView'
import { pluginInfo, pluginsApi } from './plugin-test-fixtures'

const notify = vi.fn<NotificationsApi['show']>(async (input) => ({
  ...input,
  id: 'n1',
  createdAt: '2026-12-19T10:00:00.000Z',
  source: { type: 'app' },
  read: false,
}))

afterEach(() => {
  cleanup()
  resetPluginViewActionState()
  notify.mockClear()
  restoreClipboard()
  vi.useRealTimers()
})

describe('PluginTitleBar', () => {
  it('shows only enabled plugins displayed in the title bar', () => {
    const { container } = render(
      <PluginTitleBar
        notify={notify}
        api={pluginsApi()}
        plugins={[
          pluginInfo(),
          pluginInfo({ id: 'off', name: 'Off', enabled: false }),
          pluginInfo({ id: 'tab', name: 'Tab', displaySlots: ['tab'] }),
        ]}
      />,
    )
    expect(container.querySelectorAll('.plugin-trigger')).toHaveLength(1)
    expect(screen.getByRole('button', { name: 'Docker 1/2' })).toBeTruthy()
  })

  it('follows shown, not global enablement, for project overrides (rule 23)', () => {
    const { container } = render(
      <PluginTitleBar
        notify={notify}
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
        notify={notify}
        api={pluginsApi()}
        plugins={[pluginInfo({ status: 'starting', view: null })]}
      />,
    )
    expect(screen.getByRole('button', { name: 'Docker: Starting' }).textContent).toContain('Docker')
  })

  it('opens a popover with notice and sections as plain text; Escape closes it', () => {
    render(<PluginTitleBar notify={notify} api={pluginsApi()} plugins={[pluginInfo()]} />)
    const trigger = screen.getByRole('button', { name: 'Docker 1/2' })
    fireEvent.click(trigger)
    const dialog = screen.getByRole('dialog', { name: 'Docker' })
    expect(dialog.textContent).toContain('<b>not html</b>')
    expect(dialog.querySelector('b')).toBeNull()
    expect(screen.getByRole('region', { name: 'app' })).toBeTruthy()
    fireEvent.keyDown(dialog, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(trigger)
  })

  it('closes on an outside click and returns focus to the trigger', () => {
    render(<PluginTitleBar notify={notify} api={pluginsApi()} plugins={[pluginInfo()]} />)
    const trigger = screen.getByRole('button', { name: 'Docker 1/2' })
    fireEvent.click(trigger)
    fireEvent.mouseDown(document.querySelector('.plugin-backdrop') as Element)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(trigger)
  })

  it('shows warning mark, tooltip and unhealthy count in the trigger and short state in the popover header (plugin-docker.unhealthy, plugin-docker.window)', () => {
    const unhealthy = pluginInfo({
      view: {
        summary: {
          text: 'Docker 5/8',
          tone: 'warning',
          tooltip: '1 unhealthy',
          short: '5/8 running',
        },
        sections: [],
      },
    })
    render(<PluginTitleBar notify={notify} api={pluginsApi()} plugins={[unhealthy]} />)
    const trigger = screen.getByRole('button', { name: 'Docker 5/8 (1 unhealthy)' })
    expect(trigger.getAttribute('title')).toBe('1 unhealthy')
    expect(trigger.querySelector('.plugin-warning')).toBeTruthy()
    expect(trigger.querySelector('.plugin-dot')).toBeNull()
    fireEvent.click(trigger)
    const dialog = screen.getByRole('dialog', { name: 'Docker' })
    expect(within(dialog).getByText('5/8 running')).toBeTruthy()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close Docker' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(trigger)
  })

  it('invokes an action, shows it busy and ignores repeated activation', async () => {
    let finish: () => void = () => undefined
    const invokeAction = vi.fn(
      () =>
        new Promise<undefined>((resolve) => {
          finish = () => resolve(undefined)
        }),
    )
    render(
      <PluginTitleBar
        notify={notify}
        api={pluginsApi({ invokeAction })}
        plugins={[pluginInfo()]}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Docker 1/2' }))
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

  it('closes on Escape while a disabled action button has blurred to the document', async () => {
    let finish: () => void = () => undefined
    const invokeAction = vi.fn(
      () =>
        new Promise<undefined>((resolve) => {
          finish = () => resolve(undefined)
        }),
    )
    render(
      <PluginTitleBar
        notify={notify}
        api={pluginsApi({ invokeAction })}
        plugins={[pluginInfo()]}
      />,
    )
    const trigger = screen.getByRole('button', { name: 'Docker 1/2' })
    fireEvent.click(trigger)
    const stop = screen.getByRole('button', { name: 'Stop web' })
    stop.focus()
    fireEvent.click(stop)
    await waitFor(() => expect((stop as HTMLButtonElement).disabled).toBe(true))
    // A disabled focused control blurs to the document, so Escape is targeted there.
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(trigger)
    await act(async () => finish())
  })

  it('shows an action error next to the item for 10 s', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const invokeAction = vi
      .fn()
      .mockRejectedValue({ nekodeAppError: true, code: 'adapter', message: 'No such container' })
    render(
      <PluginTitleBar
        notify={notify}
        api={pluginsApi({ invokeAction })}
        plugins={[pluginInfo()]}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Docker 1/2' }))
    fireEvent.click(screen.getByRole('button', { name: 'Stop web' }))
    expect((await screen.findByRole('alert')).textContent).toBe('No such container')
    await act(async () => {
      vi.advanceTimersByTime(ACTION_ERROR_MS)
    })
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('opens badge links through main', () => {
    const openLink = vi.fn().mockResolvedValue(undefined)
    render(
      <PluginTitleBar notify={notify} api={pluginsApi({ openLink })} plugins={[pluginInfo()]} />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Docker 1/2' }))
    fireEvent.click(screen.getByRole('button', { name: 'Open http://localhost:8080' }))
    expect(openLink).toHaveBeenCalledWith('docker', 'http://localhost:8080')
  })
})

function quickNotes(instanceId = 'running-instance') {
  return pluginInfo({
    id: 'quick-notes',
    name: 'Quick notes',
    quickNotesInstanceId: instanceId,
    view: null,
  })
}

function openNotes() {
  fireEvent.click(screen.getByRole('button', { name: 'Open Quick notes' }))
}

function clickNoteButton(name: string | RegExp) {
  fireEvent.click(screen.getByRole('button', { name }))
}

function field() {
  return screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Note' })
}

const existingNote: QuickNote = {
  id: '20d854cc-4720-42cc-8a11-e50cfe802d37',
  text: 'saved',
  createdAt: 2000,
  revision: 1,
}

const noteList = (note: QuickNote) => ({
  kind: 'list' as const,
  notes: [{ id: note.id, preview: note.text, revision: note.revision, createdAt: note.createdAt }],
  hasMore: false,
})

describe('Plugin API 2 editor', () => {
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
    render(<PluginTitleBar notify={notify} api={pluginsApi({ invokeAction })} plugins={[plugin]} />)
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
    const first = pluginInfo({
      editorInstanceId: 'running-instance',
      view: {
        sections: [],
        editor: {
          id: 'note',
          label: 'Note',
          saveActionId: 'save',
          text: 'first saved',
          revision: 10,
        },
      },
    })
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
    const { rerender } = render(<PluginTitleBar notify={notify} api={api} plugins={[first]} />)
    fireEvent.click(screen.getByRole('button', { name: 'Docker: Running' }))
    fireEvent.change(field(), { target: { value: 'first draft' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    rerender(<PluginTitleBar notify={notify} api={api} plugins={[second]} />)
    const replacement = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Other note' })
    expect(replacement.value).toBe('second')
    await act(async () => finish({ text: 'first draft', revision: 11 }))
    expect(replacement.value).toBe('second')
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Save' }).disabled).toBe(true)
  })
})

describe('Quick notes', () => {
  it('holds separate drafts through dismissal and disablement, then saves outside IME composition', async () => {
    const text = ' Śnieg 🐈\n  <b>  '
    const action = vi.fn<PluginsApi['quickNotes']>(async (_, request) => {
      if (request.kind === 'list') return noteList(existingNote)
      if (request.kind === 'read') return { kind: 'read', note: existingNote }
      if (request.kind === 'create')
        return { kind: 'create', note: { ...existingNote, id: request.id, text: request.text } }
      throw new Error('Unexpected request')
    })
    const api = pluginsApi({ quickNotes: action })
    const { rerender } = render(
      <PluginTitleBar notify={notify} api={api} plugins={[quickNotes()]} />,
    )
    openNotes()
    fireEvent.click(await screen.findByRole('button', { name: /^saved/ }))
    const editing = await screen.findByRole('textbox', { name: 'Note' })
    expect(document.activeElement).toBe(editing)
    fireEvent.change(editing, { target: { value: 'Existing draft' } })
    clickNoteButton('Back to notes')
    clickNoteButton('New note')
    fireEvent.change(field(), { target: { value: text } })
    expect(api.setQuickNotesQuitWarning).toHaveBeenLastCalledWith(true)
    fireEvent.keyDown(field(), { key: 'Escape' })
    openNotes()
    clickNoteButton(/Śnieg/)
    expect(field().value).toBe(text)
    rerender(
      <PluginTitleBar notify={notify} api={api} plugins={[{ ...quickNotes(), shown: false }]} />,
    )
    expect(screen.queryByRole('textbox')).toBeNull()
    rerender(
      <PluginTitleBar notify={notify} api={api} plugins={[quickNotes('replacement-instance')]} />,
    )
    openNotes()
    clickNoteButton(/Śnieg/)
    expect(field().value).toBe(text)
    fireEvent.keyDown(field(), { key: 'Enter', ctrlKey: true, isComposing: true })
    expect(action.mock.calls.filter(([, request]) => request.kind === 'create')).toHaveLength(0)
    fireEvent.keyDown(field(), { key: 'Enter', ctrlKey: true })
    await waitFor(() => expect(screen.queryByRole('textbox', { name: 'Note' })).toBeNull())
    expect(action.mock.calls.filter(([, request]) => request.kind === 'create')).toEqual([
      ['replacement-instance', { kind: 'create', id: expect.any(String), text }],
    ])
    clickNoteButton(/^saved/)
    await waitFor(() => expect(field().value).toBe('Existing draft'))
    clickNoteButton('Back to notes')
    expect(api.setQuickNotesQuitWarning).toHaveBeenLastCalledWith(true)
    clickNoteButton(/^saved/)
    await screen.findByRole('textbox', { name: 'Note' })
    fireEvent.change(field(), { target: { value: 'saved' } })
    expect(api.setQuickNotesQuitWarning).toHaveBeenLastCalledWith(false)
  })

  it('reconciles an unconfirmed save by reading and requires an explicit conflict choice', async () => {
    let committed = existingNote
    const action = vi.fn<PluginsApi['quickNotes']>(async (_, request) => {
      if (request.kind === 'list') return noteList(committed)
      if (request.kind === 'read') return { kind: 'read', note: committed }
      if (request.kind === 'update') {
        if (request.revision === 1) {
          committed = { ...existingNote, text: 'other text', revision: 2 }
          throw new Error('Save timed out')
        }
        committed = { ...committed, text: request.text, revision: request.revision + 1 }
        return { kind: 'update', note: committed }
      }
      throw new Error('Unexpected request')
    })
    render(
      <PluginTitleBar
        notify={notify}
        api={pluginsApi({ quickNotes: action })}
        plugins={[quickNotes()]}
      />,
    )
    openNotes()
    fireEvent.click(await screen.findByRole('button', { name: /^saved/ }))
    const editing = await screen.findByRole('textbox', { name: 'Note' })
    fireEvent.change(editing, { target: { value: 'ę'.repeat(8193) } })
    expect(screen.getByText('The note must fit in 16 KiB of UTF-8 text.')).toBeTruthy()
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Save' }).disabled).toBe(true)
    fireEvent.change(editing, { target: { value: 'draft' } })
    clickNoteButton('Save')
    fireEvent.click(await screen.findByRole('button', { name: 'Check saved note' }))
    await screen.findByText('The saved note changed. Choose which text to keep.')
    expect(field().value).toBe('draft')
    clickNoteButton('Save draft')
    expect(action).toHaveBeenLastCalledWith('running-instance', {
      kind: 'update',
      id: existingNote.id,
      text: 'draft',
      revision: 2,
    })
    await waitFor(() => expect(screen.queryByRole('textbox', { name: 'Note' })).toBeNull())
    expect(await screen.findByRole('button', { name: /^draft/ })).toBeTruthy()
  })

  it.each([false, true])(
    'shows the saved revision before retrying deletion (has draft: %s)',
    async (hasDraft) => {
      let committed = existingNote
      const action = vi.fn<PluginsApi['quickNotes']>(async (_, request) => {
        if (request.kind === 'list') return noteList(committed)
        if (request.kind === 'read') return { kind: 'read', note: committed }
        if (request.kind === 'delete') {
          if (request.revision === 1) {
            committed = { ...existingNote, text: 'updated elsewhere', revision: 2 }
            throw new Error('Review the saved note before trying again.')
          }
          return { kind: 'delete', id: request.id }
        }
        throw new Error('Unexpected request')
      })
      render(
        <PluginTitleBar
          notify={notify}
          api={pluginsApi({ quickNotes: action })}
          plugins={[quickNotes()]}
        />,
      )
      openNotes()
      fireEvent.click(await screen.findByRole('button', { name: /^saved/ }))
      const editing = await screen.findByRole('textbox', { name: 'Note' })
      if (hasDraft) fireEvent.change(editing, { target: { value: 'local draft' } })
      clickNoteButton('Delete')
      clickNoteButton('Delete note')
      fireEvent.click(await screen.findByRole('button', { name: 'Check saved note' }))

      if (hasDraft) {
        const useSaved = await screen.findByRole('button', { name: 'Use saved text' })
        expect(field().value).toBe('local draft')
        expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull()
        fireEvent.click(useSaved)
      }
      await waitFor(() => expect(field().value).toBe('updated elsewhere'))
      clickNoteButton('Delete')
      await act(async () => clickNoteButton('Delete note'))
      expect(action.mock.calls.filter(([, request]) => request.kind === 'delete')).toEqual([
        ['running-instance', { kind: 'delete', id: existingNote.id, revision: 1 }],
        ['running-instance', { kind: 'delete', id: existingNote.id, revision: 2 }],
      ])
    },
  )

  it('keeps an unsaved draft available after a failed creation and a read that confirms no note', async () => {
    const action = vi.fn<PluginsApi['quickNotes']>(async (_, request) => {
      if (request.kind === 'list') return { kind: 'list', notes: [], hasMore: false }
      if (request.kind === 'read') return { kind: 'read', note: null }
      if (request.kind === 'create') throw new Error('Cannot save Quick notes.')
      throw new Error('Unexpected request')
    })
    const api = pluginsApi({ quickNotes: action })
    render(<PluginTitleBar notify={notify} api={api} plugins={[quickNotes()]} />)
    openNotes()
    clickNoteButton('New note')
    fireEvent.change(field(), { target: { value: 'Draft to retry' } })
    clickNoteButton('Save')
    expect(api.setQuickNotesQuitWarning).toHaveBeenLastCalledWith(true)
    fireEvent.click(await screen.findByRole('button', { name: 'Check saved note' }))
    const save = await screen.findByRole<HTMLButtonElement>('button', { name: 'Save' })
    expect(save.disabled).toBe(false)
    expect(api.setQuickNotesQuitWarning).toHaveBeenLastCalledWith(true)

    clickNoteButton('Back to notes')
    fireEvent.click(screen.getByText('Draft to retry'))
    expect(field().value).toBe('Draft to retry')
    await act(async () => clickNoteButton('Save'))
    const creations = action.mock.calls.flatMap(([, request]) =>
      request.kind === 'create' ? [request] : [],
    )
    expect(creations).toHaveLength(2)
    expect(creations[1]).toEqual(creations[0])
  })

  it('continues pagination without gaps after a deletion commits and loses its reply', async () => {
    const committed: QuickNote[] = Array.from(
      { length: QUICK_NOTES_PAGE_SIZE + 2 },
      (_, index) => ({
        id: '20d854cc-4720-42cc-8a11-' + String(index + 1).padStart(12, '0'),
        text: 'Note ' + (index + 1),
        revision: 1,
        createdAt: 2000,
      }),
    )
    const action = vi.fn<PluginsApi['quickNotes']>(async (_, request) => {
      if (request.kind === 'list') {
        const end = request.offset + QUICK_NOTES_PAGE_SIZE
        return {
          kind: 'list',
          notes: committed
            .slice(request.offset, end)
            .map(({ text, ...metadata }) => ({ ...metadata, preview: text })),
          hasMore: end < committed.length,
        }
      }
      if (request.kind === 'read') {
        const note = committed.find((entry) => entry.id === request.id)
        return { kind: 'read', note: note ?? null }
      }
      if (request.kind === 'delete') {
        expect(request.id).toBe(committed[0].id)
        committed.shift()
        throw new Error('Delete timed out')
      }
      throw new Error('Unexpected request')
    })
    render(
      <PluginTitleBar
        notify={notify}
        api={pluginsApi({ quickNotes: action })}
        plugins={[quickNotes()]}
      />,
    )
    openNotes()
    fireEvent.click(await screen.findByText('Note 1'))
    await screen.findByRole('textbox', { name: 'Note' })
    clickNoteButton('Delete')
    clickNoteButton('Delete note')
    await screen.findByText('Delete timed out')

    clickNoteButton('Back to notes')
    const loadMore = await screen.findByRole<HTMLButtonElement>('button', { name: 'Load more' })
    await waitFor(() => expect(loadMore.disabled).toBe(false))
    fireEvent.click(loadMore)
    expect(await screen.findByText('Note ' + (QUICK_NOTES_PAGE_SIZE + 2))).toBeTruthy()
    expect(screen.getByText('Note ' + (QUICK_NOTES_PAGE_SIZE + 1))).toBeTruthy()
    const savedNotes = within(screen.getByRole('list', { name: 'Saved notes' }))
    expect(savedNotes.queryByText('Note 1')).toBeNull()
  })

  it('recognizes a committed creation after a lost reply and clears the quit warning after restart', async () => {
    let committed: QuickNote | null = null
    const action = vi.fn<PluginsApi['quickNotes']>(async (_, request) => {
      if (request.kind === 'list')
        return committed ? noteList(committed) : { kind: 'list', notes: [], hasMore: false }
      if (request.kind === 'read') return { kind: 'read', note: committed }
      if (request.kind === 'create') {
        committed = { ...existingNote, id: request.id, text: request.text }
        throw new Error('Save timed out')
      }
      throw new Error('Unexpected request')
    })
    const api = pluginsApi({ quickNotes: action })
    const { rerender } = render(
      <PluginTitleBar notify={notify} api={api} plugins={[quickNotes()]} />,
    )
    openNotes()
    clickNoteButton('New note')
    fireEvent.change(field(), { target: { value: 'New independent note' } })
    clickNoteButton('Save')
    await screen.findByText('Save timed out')
    expect(api.setQuickNotesQuitWarning).toHaveBeenLastCalledWith(true)
    expect(screen.queryByText('Saved')).toBeNull()

    rerender(
      <PluginTitleBar notify={notify} api={api} plugins={[quickNotes('replacement-instance')]} />,
    )
    await screen.findByText('Saved')
    expect(field().value).toBe('New independent note')
    expect(api.setQuickNotesQuitWarning).toHaveBeenLastCalledWith(false)
    expect(action.mock.calls.filter(([, request]) => request.kind === 'create')).toHaveLength(1)
    clickNoteButton('Back to notes')
    expect(await screen.findByRole('button', { name: /^New independent note/ })).toBeTruthy()
  })

  it('copies note content from the context menu and reports it as a global notification', async () => {
    const clipboard = stubClipboard()
    const action = vi.fn<PluginsApi['quickNotes']>(async (_, request) => {
      if (request.kind === 'list') return noteList(existingNote)
      if (request.kind === 'read') return { kind: 'read', note: existingNote }
      throw new Error('Unexpected request')
    })
    render(
      <PluginTitleBar
        notify={notify}
        api={pluginsApi({ quickNotes: action })}
        plugins={[quickNotes()]}
      />,
    )
    openNotes()
    const row = await screen.findByRole('button', { name: /^saved/ })
    fireEvent.contextMenu(row, { clientX: 40, clientY: 60 })
    const menu = screen.getByRole('menu', { name: 'Note' })
    expect(within(menu).getByRole('menuitem', { name: 'Delete' })).toBeTruthy()
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Copy content' }))
    await waitFor(() => expect(clipboard.writeText).toHaveBeenCalledWith('saved'))
    expect(screen.queryByRole('menu', { name: 'Note' })).toBeNull()
    await waitFor(() =>
      expect(notify).toHaveBeenCalledExactlyOnceWith({
        kind: 'success',
        title: 'Quick notes',
        message: 'Note copied',
      }),
    )
    expect(screen.queryByText('Copied')).toBeNull()
    expect(screen.queryByText('Note copied')).toBeNull()
    expect(screen.queryByRole('textbox', { name: 'Note' })).toBeNull()
  })

  it('copies a note on middle click without a local copy message', async () => {
    const clipboard = stubClipboard()
    const action = vi.fn<PluginsApi['quickNotes']>(async (_, request) => {
      if (request.kind === 'list') return noteList(existingNote)
      if (request.kind === 'read') return { kind: 'read', note: existingNote }
      throw new Error('Unexpected request')
    })
    render(
      <PluginTitleBar
        notify={notify}
        api={pluginsApi({ quickNotes: action })}
        plugins={[quickNotes()]}
      />,
    )
    openNotes()
    const row = await screen.findByRole('button', { name: /^saved/ })
    fireEvent(row, new MouseEvent('auxclick', { bubbles: true, button: 1 }))
    await waitFor(() => expect(clipboard.writeText).toHaveBeenCalledWith('saved'))
    await waitFor(() =>
      expect(notify).toHaveBeenCalledWith(expect.objectContaining({ message: 'Note copied' })),
    )
    expect(screen.queryByText('Copied')).toBeNull()
    expect(screen.queryByRole('textbox', { name: 'Note' })).toBeNull()
  })

  it('copies the local draft text of a saved note', async () => {
    const clipboard = stubClipboard()
    const action = vi.fn<PluginsApi['quickNotes']>(async (_, request) => {
      if (request.kind === 'list') return noteList(existingNote)
      if (request.kind === 'read') return { kind: 'read', note: existingNote }
      throw new Error('Unexpected request')
    })
    render(
      <PluginTitleBar
        notify={notify}
        api={pluginsApi({ quickNotes: action })}
        plugins={[quickNotes()]}
      />,
    )
    openNotes()
    fireEvent.click(await screen.findByRole('button', { name: /^saved/ }))
    fireEvent.change(await screen.findByRole('textbox', { name: 'Note' }), {
      target: { value: 'local draft' },
    })
    clickNoteButton('Back to notes')
    const readsBeforeCopy = action.mock.calls.filter(
      ([, request]) => request.kind === 'read',
    ).length
    const row = screen.getByRole('button', { name: /^saved/ })
    fireEvent(row, new MouseEvent('auxclick', { bubbles: true, button: 1 }))
    await waitFor(() => expect(clipboard.writeText).toHaveBeenCalledWith('local draft'))
    expect(action.mock.calls.filter(([, request]) => request.kind === 'read')).toHaveLength(
      readsBeforeCopy,
    )
    await waitFor(() =>
      expect(notify).toHaveBeenCalledWith(expect.objectContaining({ kind: 'success' })),
    )
  })

  it('reports a clipboard failure when copying a note', async () => {
    const clipboard = stubClipboard({
      writeText: vi.fn(() => Promise.reject(new Error('denied'))),
    })
    const action = vi.fn<PluginsApi['quickNotes']>(async (_, request) => {
      if (request.kind === 'list') return noteList(existingNote)
      if (request.kind === 'read') return { kind: 'read', note: existingNote }
      throw new Error('Unexpected request')
    })
    render(
      <PluginTitleBar
        notify={notify}
        api={pluginsApi({ quickNotes: action })}
        plugins={[quickNotes()]}
      />,
    )
    openNotes()
    const row = await screen.findByRole('button', { name: /^saved/ })
    fireEvent(row, new MouseEvent('auxclick', { bubbles: true, button: 1 }))
    await waitFor(() => expect(clipboard.writeText).toHaveBeenCalledWith('saved'))
    await waitFor(() =>
      expect(notify).toHaveBeenCalledExactlyOnceWith({
        kind: 'error',
        title: 'Quick notes',
        message: 'Copy failed',
      }),
    )
    expect(screen.queryByText('Copy failed')).toBeNull()
  })

  it('reports a failed note read as Copy failed with the reason', async () => {
    const clipboard = stubClipboard()
    const action = vi.fn<PluginsApi['quickNotes']>(async (_, request) => {
      if (request.kind === 'list') return noteList(existingNote)
      if (request.kind === 'read')
        throw { nekodeAppError: true, code: 'timeout', message: 'Quick notes timed out' }
      throw new Error('Unexpected request')
    })
    render(
      <PluginTitleBar
        notify={notify}
        api={pluginsApi({ quickNotes: action })}
        plugins={[quickNotes()]}
      />,
    )
    openNotes()
    const row = await screen.findByRole('button', { name: /^saved/ })
    fireEvent(row, new MouseEvent('auxclick', { bubbles: true, button: 1 }))
    await waitFor(() =>
      expect(notify).toHaveBeenCalledExactlyOnceWith({
        kind: 'error',
        title: 'Quick notes',
        message: 'Copy failed: Quick notes timed out',
      }),
    )
    expect(clipboard.writeText).not.toHaveBeenCalled()
    expect(screen.queryByText(/Copy failed/)).toBeNull()
  })

  it('reports a note deleted before the read as Copy failed with the reason', async () => {
    const clipboard = stubClipboard()
    const action = vi.fn<PluginsApi['quickNotes']>(async (_, request) => {
      if (request.kind === 'list') return noteList(existingNote)
      if (request.kind === 'read') return { kind: 'read', note: null }
      throw new Error('Unexpected request')
    })
    render(
      <PluginTitleBar
        notify={notify}
        api={pluginsApi({ quickNotes: action })}
        plugins={[quickNotes()]}
      />,
    )
    openNotes()
    const row = await screen.findByRole('button', { name: /^saved/ })
    fireEvent(row, new MouseEvent('auxclick', { bubbles: true, button: 1 }))
    await waitFor(() =>
      expect(notify).toHaveBeenCalledExactlyOnceWith({
        kind: 'error',
        title: 'Quick notes',
        message: 'Copy failed: This note was deleted.',
      }),
    )
    expect(clipboard.writeText).not.toHaveBeenCalled()
  })

  it('cuts a long copy failure reason to a 300-character message ending in an ellipsis', async () => {
    stubClipboard()
    const action = vi.fn<PluginsApi['quickNotes']>(async (_, request) => {
      if (request.kind === 'list') return noteList(existingNote)
      if (request.kind === 'read')
        throw { nekodeAppError: true, code: 'timeout', message: 'x'.repeat(400) }
      throw new Error('Unexpected request')
    })
    render(
      <PluginTitleBar
        notify={notify}
        api={pluginsApi({ quickNotes: action })}
        plugins={[quickNotes()]}
      />,
    )
    openNotes()
    const row = await screen.findByRole('button', { name: /^saved/ })
    fireEvent(row, new MouseEvent('auxclick', { bubbles: true, button: 1 }))
    await waitFor(() => expect(notify).toHaveBeenCalledTimes(1))
    const { message } = notify.mock.calls[0][0]
    expect(message).toHaveLength(300)
    expect(message.startsWith('Copy failed: xxx')).toBe(true)
    expect(message.endsWith('x…')).toBe(true)
  })

  it('logs a rejected copy notification instead of retrying it', async () => {
    stubClipboard()
    const failure = { nekodeAppError: true, code: 'validation', message: 'Rejected' }
    notify.mockRejectedValueOnce(failure)
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const action = vi.fn<PluginsApi['quickNotes']>(async (_, request) => {
      if (request.kind === 'list') return noteList(existingNote)
      if (request.kind === 'read') return { kind: 'read', note: existingNote }
      throw new Error('Unexpected request')
    })
    render(
      <PluginTitleBar
        notify={notify}
        api={pluginsApi({ quickNotes: action })}
        plugins={[quickNotes()]}
      />,
    )
    openNotes()
    const row = await screen.findByRole('button', { name: /^saved/ })
    fireEvent(row, new MouseEvent('auxclick', { bubbles: true, button: 1 }))
    await waitFor(() =>
      expect(log).toHaveBeenCalledWith('[quick-notes] Cannot show the notification:', failure),
    )
    expect(notify).toHaveBeenCalledTimes(1)
    log.mockRestore()
  })

  it('deletes a saved note from the context menu after confirmation', async () => {
    let notes: QuickNote[] = [existingNote]
    const action = vi.fn<PluginsApi['quickNotes']>(async (_, request) => {
      if (request.kind === 'list') {
        return {
          kind: 'list' as const,
          notes: notes.map(({ text, ...metadata }) => ({ ...metadata, preview: text })),
          hasMore: false,
        }
      }
      if (request.kind === 'read') {
        return { kind: 'read', note: notes.find((note) => note.id === request.id) ?? null }
      }
      if (request.kind === 'delete') {
        notes = notes.filter((note) => note.id !== request.id)
        return { kind: 'delete', id: request.id }
      }
      throw new Error('Unexpected request')
    })
    render(
      <PluginTitleBar
        notify={notify}
        api={pluginsApi({ quickNotes: action })}
        plugins={[quickNotes()]}
      />,
    )
    openNotes()
    const row = await screen.findByRole('button', { name: /^saved/ })
    fireEvent.contextMenu(row)
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete' }))
    expect(screen.queryByRole('menu', { name: 'Note' })).toBeNull()
    expect(action.mock.calls.filter(([, request]) => request.kind === 'delete')).toHaveLength(0)
    expect(screen.getByText('Delete "saved"? This cannot be undone.')).toBeTruthy()
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Cancel' }))
    fireEvent.click(screen.getByRole('button', { name: 'Delete note' }))
    await waitFor(() =>
      expect(action).toHaveBeenCalledWith('running-instance', {
        kind: 'delete',
        id: existingNote.id,
        revision: 1,
      }),
    )
    expect(await screen.findByText('No notes yet.')).toBeTruthy()
  })

  it('shows the delete error and keeps the note when list deletion fails', async () => {
    const action = vi.fn<PluginsApi['quickNotes']>(async (_, request) => {
      if (request.kind === 'list') return noteList(existingNote)
      if (request.kind === 'read') return { kind: 'read', note: existingNote }
      if (request.kind === 'delete') throw new Error('The saved note changed.')
      throw new Error('Unexpected request')
    })
    render(
      <PluginTitleBar
        notify={notify}
        api={pluginsApi({ quickNotes: action })}
        plugins={[quickNotes()]}
      />,
    )
    openNotes()
    const row = await screen.findByRole('button', { name: /^saved/ })
    fireEvent.contextMenu(row)
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete' }))
    fireEvent.click(screen.getByRole('button', { name: 'Delete note' }))
    const alert = await screen.findByText('The saved note changed.')
    expect(alert.getAttribute('role')).toBe('alert')
    expect(screen.getByRole('button', { name: /^saved/ })).toBeTruthy()
  })

  it('shows "Note saved." on the list with the new note first after Save or Ctrl+Enter (quick-notes.save)', async () => {
    const notes: QuickNote[] = [existingNote]
    const action = vi.fn<PluginsApi['quickNotes']>(async (_, request) => {
      if (request.kind === 'list') {
        return {
          kind: 'list' as const,
          notes: notes.map(({ text, ...metadata }) => ({
            ...metadata,
            preview: text.split('\n')[0] ?? '',
          })),
          hasMore: false,
        }
      }
      if (request.kind === 'create') {
        const created: QuickNote = {
          id: request.id,
          text: request.text,
          createdAt: Date.now(),
          revision: 1,
        }
        notes.unshift(created)
        return { kind: 'create', note: created }
      }
      throw new Error('Unexpected request')
    })
    render(
      <PluginTitleBar
        notify={notify}
        api={pluginsApi({ quickNotes: action })}
        plugins={[quickNotes()]}
      />,
    )
    openNotes()
    await screen.findByRole('button', { name: /^saved/ })

    clickNoteButton('New note')
    fireEvent.change(field(), { target: { value: 'First new note' } })
    clickNoteButton('Save')
    expect(await screen.findByText('Note saved.')).toBeTruthy()
    await waitFor(() => {
      const items = within(screen.getByRole('list', { name: 'Saved notes' })).getAllByRole('button')
      expect(items[0].textContent).toContain('First new note')
    })

    clickNoteButton('New note')
    fireEvent.change(field(), { target: { value: 'Second via shortcut' } })
    fireEvent.keyDown(field(), { key: 'Enter', ctrlKey: true })
    expect(await screen.findByText('Note saved.')).toBeTruthy()
    await waitFor(() => {
      const items = within(screen.getByRole('list', { name: 'Saved notes' })).getAllByRole('button')
      expect(items[0].textContent).toContain('Second via shortcut')
    })
  })

  it('disables Save and Ctrl+Enter for empty or whitespace text and drops empty new notes (quick-notes.save-empty)', async () => {
    const action = vi.fn<PluginsApi['quickNotes']>(async (_, request) => {
      if (request.kind === 'list') return noteList(existingNote)
      if (request.kind === 'read') return { kind: 'read', note: existingNote }
      throw new Error('Unexpected request')
    })
    const api = pluginsApi({ quickNotes: action })
    render(<PluginTitleBar notify={notify} api={api} plugins={[quickNotes()]} />)
    openNotes()
    await screen.findByRole('button', { name: /^saved/ })

    clickNoteButton('New note')
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Save' }).disabled).toBe(true)
    fireEvent.keyDown(field(), { key: 'Enter', ctrlKey: true })
    expect(action.mock.calls.filter(([, request]) => request.kind === 'create')).toHaveLength(0)

    fireEvent.change(field(), { target: { value: '   \n\t  ' } })
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Save' }).disabled).toBe(true)
    fireEvent.keyDown(field(), { key: 'Enter', ctrlKey: true })
    expect(action.mock.calls.filter(([, request]) => request.kind === 'create')).toHaveLength(0)
    expect(api.setQuickNotesQuitWarning).toHaveBeenLastCalledWith(false)

    clickNoteButton('Back to notes')
    expect(screen.queryByText('Untitled note')).toBeNull()
    expect(screen.queryByRole('list', { name: 'Unsaved drafts' })).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: /^saved/ }))
    const editing = await screen.findByRole('textbox', { name: 'Note' })
    fireEvent.change(editing, { target: { value: '   ' } })
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Save' }).disabled).toBe(true)
    fireEvent.keyDown(editing, { key: 'Enter', ctrlKey: true })
    expect(action.mock.calls.filter(([, request]) => request.kind === 'update')).toHaveLength(0)
  })

  it('truncates the first line to 60 chars and tailors delete copy for saved notes, drafts, and unsaved drafts (quick-notes.delete, quick-notes.delete-draft)', async () => {
    const longLine = 'A'.repeat(65)
    const longNote: QuickNote = {
      id: '30d854cc-4720-42cc-8a11-e50cfe802d37',
      text: `\n  ${longLine}\nsecond line`,
      createdAt: 3000,
      revision: 1,
    }
    const action = vi.fn<PluginsApi['quickNotes']>(async (_, request) => {
      if (request.kind === 'list') {
        return {
          kind: 'list' as const,
          notes: [
            {
              id: longNote.id,
              preview: longLine,
              revision: longNote.revision,
              createdAt: longNote.createdAt,
            },
          ],
          hasMore: false,
        }
      }
      if (request.kind === 'read') return { kind: 'read', note: longNote }
      if (request.kind === 'delete') return { kind: 'delete', id: request.id }
      throw new Error('Unexpected request')
    })
    render(
      <PluginTitleBar
        notify={notify}
        api={pluginsApi({ quickNotes: action })}
        plugins={[quickNotes()]}
      />,
    )
    openNotes()
    const row = await screen.findByRole('button', { name: new RegExp(`^${longLine}`) })

    // 1. Saved note without draft (from open editor): truncated to 60 chars, no draft wording, Cancel focused
    fireEvent.click(row)
    await screen.findByRole('textbox', { name: 'Note' })
    clickNoteButton('Delete')
    expect(screen.getByText(`Delete "${'A'.repeat(60)}…"? This cannot be undone.`)).toBeTruthy()
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Cancel' }))
    clickNoteButton('Cancel')

    // 2. Saved note with unsaved draft (from open editor and from row menu): says "the note and its draft"
    fireEvent.change(field(), { target: { value: 'edited draft text' } })
    clickNoteButton('Delete')
    expect(
      screen.getByText(
        `Delete the note and its draft "${'A'.repeat(60)}…"? This cannot be undone.`,
      ),
    ).toBeTruthy()
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Cancel' }))
    clickNoteButton('Cancel')
    clickNoteButton('Back to notes')

    const savedWithDraftRow = screen.getByRole('button', { name: new RegExp(`^${longLine}`) })
    expect(within(savedWithDraftRow).getByText('Draft')).toBeTruthy()
    fireEvent.contextMenu(savedWithDraftRow)
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete' }))
    expect(
      screen.getByText(
        `Delete the note and its draft "${'A'.repeat(60)}…"? This cannot be undone.`,
      ),
    ).toBeTruthy()
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Cancel' }))
    clickNoteButton('Cancel')

    // 3. Never-saved draft (from row menu): says "the draft" and deletes locally without backend delete
    clickNoteButton('New note')
    fireEvent.change(field(), { target: { value: 'Never saved draft\nline 2' } })
    clickNoteButton('Back to notes')
    const unsavedRow = screen.getByRole('button', { name: /^Never saved draft/ })
    fireEvent.contextMenu(unsavedRow)
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete' }))
    expect(
      screen.getByText('Delete the draft "Never saved draft"? This cannot be undone.'),
    ).toBeTruthy()
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Cancel' }))
    fireEvent.click(screen.getByRole('button', { name: 'Delete note' }))
    expect(screen.queryByRole('button', { name: /^Never saved draft/ })).toBeNull()
    expect(action.mock.calls.filter(([, request]) => request.kind === 'delete')).toHaveLength(0)
  })
})

function dictationHarness() {
  let listener!: (result: DictationResult) => void
  let seq = 0
  const api = {
    start: vi.fn(async () => ({ sessionId: `session-${++seq}`, error: null })),
    audio: vi.fn(async () => undefined),
    cancel: vi.fn(async () => undefined),
    onResult: vi.fn((callback: (result: DictationResult) => void) => {
      listener = callback
      return vi.fn()
    }),
  } as unknown as AppApi['dictation']
  const recording = {
    discard: vi.fn(),
    stop: vi.fn(async () => ({
      wav: encodeWav([new Float32Array(8000).fill(0.2)], 16000).wav,
      noSpeech: false,
    })),
  }
  const recorder = {
    start: vi.fn(async () => recording),
  }
  const emit = (patch: Partial<DictationResult>) =>
    listener({
      sessionId: `session-${seq}`,
      chatId: '',
      destination: { kind: 'quick-notes' },
      outcome: 'success',
      text: 'Dictated note',
      warning: null,
      error: null,
      retryable: false,
      ...patch,
    })
  return { api, recording, recorder, emit }
}

function QuickNotesWithDictation({
  pluginsApi: api,
  dictationApi,
  recorder,
  desktopDictation,
  plugin = quickNotes(),
}: {
  pluginsApi: PluginsApi
  dictationApi: AppApi['dictation']
  recorder: {
    start: (
      signal: AbortSignal,
      onFailure: () => void,
      onLevel?: (level: number) => void,
    ) => Promise<{
      stop: () => Promise<{ wav: ArrayBuffer; noSpeech: boolean }>
      discard: () => void
    }>
  }
  desktopDictation?: DesktopDictationControl
  plugin?: ReturnType<typeof quickNotes>
}) {
  const dictation = useDictation({ api: dictationApi, recorder })
  return (
    <PluginTitleBar
      notify={notify}
      api={api}
      plugins={[plugin]}
      dictation={dictation}
      desktopDictation={desktopDictation}
    />
  )
}

describe('Quick notes dictation', () => {
  it('F8 inside the panel does what its dictation control does (spec dictation-hotkey AC8)', async () => {
    const remove = installDictationHotkey(window)
    try {
      const h = dictationHarness()
      const action = vi.fn<PluginsApi['quickNotes']>(async () => ({
        kind: 'list',
        notes: [],
        hasMore: false,
      }))
      render(
        <QuickNotesWithDictation
          pluginsApi={pluginsApi({ quickNotes: action })}
          dictationApi={h.api}
          recorder={h.recorder}
        />,
      )
      openNotes()
      const dictate = await screen.findByRole('button', { name: 'Dictate note' })
      dictate.focus()
      await act(async () => fireEvent.keyDown(dictate, { key: 'F8' }))
      const stop = await screen.findByRole('button', { name: 'Stop dictation' })
      expect(h.api.start).toHaveBeenCalledExactlyOnceWith({ kind: 'quick-notes' }, null)
      stop.focus()
      await act(async () => fireEvent.keyDown(stop, { key: 'F8' }))
      await screen.findByRole('button', { name: 'Transcribing…' })
      expect(h.recording.stop).toHaveBeenCalledOnce()
    } finally {
      remove()
    }
  })

  it('dictates from the title-bar icon without opening the popover and saves the note', async () => {
    const h = dictationHarness()
    const saved: QuickNote[] = []
    let now = 5000
    const action = vi.fn<PluginsApi['quickNotes']>(async (_, request) => {
      if (request.kind === 'list') {
        return {
          kind: 'list',
          notes: saved.map(({ text, ...meta }) => ({ ...meta, preview: text })),
          hasMore: false,
        }
      }
      if (request.kind === 'create') {
        const note: QuickNote = {
          id: request.id,
          text: request.text,
          revision: 1,
          createdAt: ++now,
        }
        saved.unshift(note)
        return { kind: 'create', note }
      }
      throw new Error('Unexpected request')
    })
    const api = pluginsApi({ quickNotes: action })
    render(
      <QuickNotesWithDictation
        pluginsApi={api}
        dictationApi={h.api}
        recorder={h.recorder}
        desktopDictation={{
          selected: false,
          disabledReason: null,
          busy: false,
          error: null,
          activate: vi.fn(async () => {}),
        }}
      />,
    )

    const dictate = await screen.findByRole('button', { name: 'Quick notes: Dictate note' })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(dictate.getAttribute('title')).toBe('Dictate note')
    fireEvent.click(dictate)
    const stop = await screen.findByRole('button', { name: 'Quick notes: Stop dictation' })
    expect(h.api.start).toHaveBeenCalledExactlyOnceWith({ kind: 'quick-notes' }, null)
    expect(api.setQuickNotesQuitWarning).toHaveBeenLastCalledWith(true)

    fireEvent.click(stop)
    const transcribing = await screen.findByRole<HTMLButtonElement>('button', {
      name: 'Quick notes: Transcribing…',
    })
    expect(transcribing.disabled).toBe(true)
    expect(screen.queryByRole('dialog')).toBeNull()
    act(() => h.emit({ text: 'Title bar note' }))

    await waitFor(() => expect(saved).toHaveLength(1))
    expect(saved[0].text).toBe('Title bar note')
    // Rule notification-popup.note-dictated: the popover is closed, so a toast confirms it.
    await waitFor(() =>
      expect(notify).toHaveBeenCalledExactlyOnceWith({
        kind: 'success',
        title: 'Quick notes',
        message: 'Dictated note saved',
      }),
    )
    expect(api.setQuickNotesQuitWarning).toHaveBeenLastCalledWith(false)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.getByRole('button', { name: 'Quick notes: Dictate note' })).toBeTruthy()
    expect(action.mock.calls.filter(([, request]) => request.kind === 'create')).toHaveLength(1)

    // A failed take stays visible from the title bar without opening the popover
    fireEvent.click(screen.getByRole('button', { name: 'Quick notes: Dictate note' }))
    await screen.findByRole('button', { name: 'Quick notes: Stop dictation' })
    fireEvent.click(screen.getByRole('button', { name: 'Quick notes: Stop dictation' }))
    await screen.findByRole('button', { name: 'Quick notes: Transcribing…' })
    act(() => h.emit({ outcome: 'failed', error: 'timeout', text: '' }))
    const failed = await screen.findByRole<HTMLButtonElement>('button', {
      name: 'Quick notes: Dictate note',
    })
    expect(failed.className).toContain('plugin-dictation-error')
    expect(failed.title).toBe('Dictation timed out. Try again.')
    expect(saved).toHaveLength(1)

    openNotes()
    expect(await screen.findByRole('button', { name: /^Title bar note/ })).toBeTruthy()
  })

  it('dictates two notes in order, opens each when popover stays open, and manages quit warning', async () => {
    const h = dictationHarness()
    const saved: QuickNote[] = []
    let now = 3000
    const action = vi.fn<PluginsApi['quickNotes']>(async (_, request) => {
      if (request.kind === 'list') {
        return {
          kind: 'list',
          notes: saved.map(({ text, ...meta }) => ({ ...meta, preview: text })),
          hasMore: false,
        }
      }
      if (request.kind === 'read') {
        return { kind: 'read', note: saved.find((n) => n.id === request.id) ?? null }
      }
      if (request.kind === 'create') {
        const note: QuickNote = {
          id: request.id,
          text: request.text,
          revision: 1,
          createdAt: ++now,
        }
        saved.unshift(note)
        return { kind: 'create', note }
      }
      if (request.kind === 'delete') {
        saved.splice(
          saved.findIndex((note) => note.id === request.id),
          1,
        )
        return { kind: 'delete', id: request.id }
      }
      throw new Error('Unexpected request')
    })
    const api = pluginsApi({ quickNotes: action })
    render(
      <QuickNotesWithDictation
        pluginsApi={api}
        dictationApi={h.api}
        recorder={h.recorder}
        desktopDictation={{
          selected: false,
          disabledReason: null,
          busy: false,
          error: null,
          activate: vi.fn(async () => {}),
        }}
      />,
    )

    openNotes()
    clickNoteButton('Dictate note')
    await screen.findByRole('button', { name: 'Stop dictation' })
    expect(h.api.start).toHaveBeenCalledExactlyOnceWith({ kind: 'quick-notes' }, null)
    expect(api.setQuickNotesQuitWarning).toHaveBeenLastCalledWith(true)

    clickNoteButton('Stop dictation')
    await screen.findByRole('button', { name: 'Transcribing…' })
    act(() => h.emit({ text: 'First dictated note' }))

    await waitFor(() => expect(field().value).toBe('First dictated note'))
    expect(await screen.findByText('Saved')).toBeTruthy()
    // Rule notification-popup.note-dictated: the open popover confirms it itself.
    expect(screen.getByText('Dictated note saved.')).toBeTruthy()
    expect(notify).not.toHaveBeenCalled()
    expect(api.setQuickNotesQuitWarning).toHaveBeenLastCalledWith(false)

    // Duplicate result for the same session is ignored
    act(() => h.emit({ text: 'First dictated note' }))
    expect(saved).toHaveLength(1)

    clickNoteButton('Back to notes')
    expect(screen.queryByText('Dictated note saved.')).toBeNull()
    clickNoteButton('Dictate note')
    await screen.findByRole('button', { name: 'Stop dictation' })
    // Under the notes, as the last line of the window.
    const progress = screen.getByText(/^Recording/)
    expect(progress.getAttribute('role')).toBe('status')
    const list = screen.getByRole('list', { name: 'Saved notes' })
    expect(list.compareDocumentPosition(progress)).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
    clickNoteButton('Stop dictation')
    // Seen only on the button, in the list and in an open note; announced once.
    const expectTranscribing = async () => {
      const button = await screen.findByRole<HTMLButtonElement>('button', { name: 'Transcribing…' })
      expect(button.disabled).toBe(true)
      const announced = screen
        .getAllByRole('status')
        .filter((element) => element.textContent === 'Transcribing…')
      expect(announced).toHaveLength(1)
      expect(announced[0].className).toBe('sr-only')
      expect(screen.getAllByText('Transcribing…')).toHaveLength(2)
      return announced[0]
    }
    // The same live region as before: a new one might not be announced.
    expect(await expectTranscribing()).toBe(progress)
    clickNoteButton(/^First dictated note/)
    await expectTranscribing()
    clickNoteButton('Back to notes')
    act(() => h.emit({ text: 'Second dictated note' }))

    await waitFor(() => expect(field().value).toBe('Second dictated note'))
    clickNoteButton('Back to notes')
    const rows = within(screen.getByRole('list', { name: 'Saved notes' })).getAllByRole('button')
    expect(rows[0].textContent).toContain('Second dictated note')
    expect(rows[1].textContent).toContain('First dictated note')

    // The confirmation goes away with the note it is about.
    clickNoteButton('Dictate note')
    await screen.findByRole('button', { name: 'Stop dictation' })
    clickNoteButton('Stop dictation')
    await screen.findByRole('button', { name: 'Transcribing…' })
    act(() => h.emit({ text: 'Third dictated note' }))
    expect(await screen.findByText('Dictated note saved.')).toBeTruthy()
    await waitFor(() => expect(field().value).toBe('Third dictated note'))
    clickNoteButton('Delete')
    clickNoteButton('Delete note')
    await waitFor(() => expect(saved).toHaveLength(2))
    expect(await screen.findByRole('list', { name: 'Saved notes' })).toBeTruthy()
    expect(screen.queryByText('Dictated note saved.')).toBeNull()
  })

  it('keeps selection when finishing while another draft is open or after popover closes', async () => {
    const h = dictationHarness()
    const saved: QuickNote[] = []
    const action = vi.fn<PluginsApi['quickNotes']>(async (_, request) => {
      if (request.kind === 'list') {
        return {
          kind: 'list',
          notes: saved.map(({ text, ...meta }) => ({ ...meta, preview: text })),
          hasMore: false,
        }
      }
      if (request.kind === 'create') {
        const note: QuickNote = {
          id: request.id,
          text: request.text,
          revision: 1,
          createdAt: 4000,
        }
        saved.unshift(note)
        return { kind: 'create', note }
      }
      throw new Error('Unexpected request')
    })
    const api = pluginsApi({ quickNotes: action })
    render(
      <QuickNotesWithDictation
        pluginsApi={api}
        dictationApi={h.api}
        recorder={h.recorder}
        desktopDictation={{
          selected: false,
          disabledReason: null,
          busy: false,
          error: null,
          activate: vi.fn(async () => {}),
        }}
      />,
    )

    // 1. Finishing while a newer draft is selected keeps that draft open
    openNotes()
    clickNoteButton('Dictate note')
    await screen.findByRole('button', { name: 'Stop dictation' })
    clickNoteButton('Stop dictation')
    await screen.findByRole('button', { name: 'Transcribing…' })
    clickNoteButton('New note')
    fireEvent.change(field(), { target: { value: 'Manual draft' } })
    act(() => h.emit({ text: 'Background note 1' }))
    await waitFor(() => expect(saved).toHaveLength(1))
    expect(field().value).toBe('Manual draft')

    // 2. Finishing after popover closes keeps the note in Quick notes without reopening
    clickNoteButton('Back to notes')
    clickNoteButton('Dictate note')
    await screen.findByRole('button', { name: 'Stop dictation' })
    clickNoteButton('Stop dictation')
    await screen.findByRole('button', { name: 'Transcribing…' })
    clickNoteButton('Close Quick notes')
    expect(screen.queryByRole('dialog')).toBeNull()
    act(() => h.emit({ text: 'Background note 2' }))
    await waitFor(() => expect(saved).toHaveLength(2))
    expect(screen.queryByRole('dialog')).toBeNull()
    openNotes()
    expect(await screen.findByRole('button', { name: /^Background note 2/ })).toBeTruthy()
  })

  it('creates no note for cancelled or blank takes and preserves oversized or failed-save transcripts as drafts', async () => {
    const h = dictationHarness()
    const action = vi.fn<PluginsApi['quickNotes']>(async (_, request) => {
      if (request.kind === 'list') return { kind: 'list', notes: [], hasMore: false }
      if (request.kind === 'create') throw new Error('Disk full')
      throw new Error('Unexpected request')
    })
    const api = pluginsApi({ quickNotes: action })
    render(
      <QuickNotesWithDictation
        pluginsApi={api}
        dictationApi={h.api}
        recorder={h.recorder}
        desktopDictation={{
          selected: false,
          disabledReason: null,
          busy: false,
          error: null,
          activate: vi.fn(async () => {}),
        }}
      />,
    )

    openNotes()
    // Cancelled take discards late result
    clickNoteButton('Dictate note')
    await screen.findByRole('button', { name: 'Stop dictation' })
    clickNoteButton('Cancel')
    act(() => h.emit({ text: 'Late cancelled text' }))
    expect(action.mock.calls.filter(([, r]) => r.kind === 'create')).toHaveLength(0)

    // Blank transcript creates no note
    clickNoteButton('Dictate note')
    await screen.findByRole('button', { name: 'Stop dictation' })
    clickNoteButton('Stop dictation')
    await screen.findByRole('button', { name: 'Transcribing…' })
    act(() => h.emit({ text: '   \n\t  ' }))
    expect(await screen.findByText('No speech detected.')).toBeTruthy()
    expect(action.mock.calls.filter(([, r]) => r.kind === 'create')).toHaveLength(0)

    // Oversized transcript (>16 KiB) stays editable as a draft with quit warning
    clickNoteButton('Dictate note')
    await screen.findByRole('button', { name: 'Stop dictation' })
    clickNoteButton('Stop dictation')
    await screen.findByRole('button', { name: 'Transcribing…' })
    const huge = 'a'.repeat(16 * 1024 + 10)
    act(() => h.emit({ text: huge }))
    await waitFor(() => expect(field().value).toBe(huge))
    expect(screen.getByText('The note must fit in 16 KiB of UTF-8 text.')).toBeTruthy()
    expect(action.mock.calls.filter(([, r]) => r.kind === 'create')).toHaveLength(0)
    expect(api.setQuickNotesQuitWarning).toHaveBeenLastCalledWith(true)

    // Failed save leaves transcript editable with Check saved note recovery
    clickNoteButton('Back to notes')
    clickNoteButton('Dictate note')
    await screen.findByRole('button', { name: 'Stop dictation' })
    clickNoteButton('Stop dictation')
    await screen.findByRole('button', { name: 'Transcribing…' })
    act(() => h.emit({ text: 'Will fail to save' }))
    await waitFor(() => expect(field().value).toBe('Will fail to save'))
    expect(await screen.findByRole('button', { name: 'Check saved note' })).toBeTruthy()
  })

  it('explains unavailability in OpenWhispr Desktop shortcut mode, and says where another dictation runs', async () => {
    const h = dictationHarness()
    const api = pluginsApi({
      quickNotes: vi.fn(async () => ({ kind: 'list' as const, notes: [], hasMore: false })),
    })
    const { rerender } = render(
      <QuickNotesWithDictation
        pluginsApi={api}
        dictationApi={h.api}
        recorder={h.recorder}
        desktopDictation={{
          selected: true,
          disabledReason: null,
          busy: false,
          error: null,
          activate: vi.fn(async () => {}),
        }}
      />,
    )

    const titleBarDictate = await screen.findByRole<HTMLButtonElement>('button', {
      name: 'Quick notes: Dictate note',
    })
    expect(titleBarDictate.disabled).toBe(true)
    expect(titleBarDictate.title).toMatch(/OpenWhispr Desktop shortcut mode/)

    openNotes()
    const dictate = screen.getByRole<HTMLButtonElement>('button', { name: 'Dictate note' })
    expect(dictate.disabled).toBe(true)
    expect(screen.getByText(/OpenWhispr Desktop shortcut mode/)).toBeTruthy()

    // While a chat dictates, a click says so: in the open panel, else in the app shell.
    const start = vi.fn(async () => {})
    const refuse = vi.fn()
    rerender(
      <PluginTitleBar
        notify={notify}
        api={api}
        plugins={[quickNotes()]}
        desktopDictation={{
          selected: false,
          disabledReason: null,
          busy: false,
          error: null,
          activate: vi.fn(async () => {}),
        }}
        dictation={{
          state: 'recording',
          chatId: 'chat-1',
          destination: { kind: 'chat', chatId: 'chat-1' },
          result: null,
          durationSeconds: 1,
          orphanedTranscripts: [],
          isRecording: true,
          isTranscribing: false,
          isBusy: true,
          error: null,
          warning: null,
          rawText: null,
          text: null,
          hasModifiedTranscript: false,
          reverted: false,
          start,
          refuse,
          stop: vi.fn(async () => {}),
          cancel: vi.fn(async () => {}),
          reset: vi.fn(),
          revertToRaw: vi.fn(),
          restoreEdited: vi.fn(),
          setActiveChatId: vi.fn(),
          setTargetMounted: vi.fn(),
          dismissOrphaned: vi.fn(),
          consumeOrphaned: vi.fn(() => null),
          subscribeLevel: vi.fn(() => () => undefined),
          markInserted: vi.fn(),
          isInserted: vi.fn(() => false),
        }}
      />,
    )
    const reason = 'Dictation is active in a chat. Finish it first.'
    const inPanel = screen.queryByRole('button', { name: 'Dictate note' })
    if (inPanel === null) openNotes()
    const panelDictate = screen.getByRole('button', { name: 'Dictate note' })
    expect(panelDictate.getAttribute('aria-disabled')).toBe('true')
    expect(panelDictate.title).toBe(reason)
    expect(screen.queryByRole('alert')).toBeNull()
    fireEvent.click(panelDictate)
    expect(within(screen.getByRole('dialog')).getByRole('alert').textContent).toBe(reason)
    expect(refuse).not.toHaveBeenCalled()

    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    const busyTitleBarDictate = screen.getByRole('button', { name: 'Quick notes: Dictate note' })
    expect(busyTitleBarDictate.title).toBe(reason)
    fireEvent.click(busyTitleBarDictate)
    expect(refuse).toHaveBeenCalledExactlyOnceWith(reason)
    expect(start).not.toHaveBeenCalled()
  })

  it('refuses a note while the toolbar still writes a task after its take', async () => {
    const start = vi.fn(async () => {})
    const refuse = vi.fn()
    render(
      <PluginTitleBar
        notify={notify}
        api={pluginsApi({
          quickNotes: vi.fn(async () => ({ kind: 'list' as const, notes: [], hasMore: false })),
        })}
        plugins={[quickNotes()]}
        desktopDictation={{
          selected: false,
          disabledReason: null,
          busy: false,
          error: null,
          activate: vi.fn(async () => {}),
        }}
        dictation={dictationControl({ heldBy: 'board-toolbar', start, refuse })}
      />,
    )
    const reason = 'Dictation is active beside New task. Finish it first.'
    const button = await screen.findByRole('button', { name: 'Quick notes: Dictate note' })
    expect(button.title).toBe(reason)
    fireEvent.click(button)
    expect(refuse).toHaveBeenCalledExactlyOnceWith(reason)
    expect(start).not.toHaveBeenCalled()
  })

  it('names the Quick notes trigger Open Quick notes with plugin status in tooltip and description (settings-plugins.quick-notes-name)', () => {
    render(<PluginTitleBar notify={notify} api={pluginsApi()} plugins={[quickNotes()]} />)
    const trigger = screen.getByRole('button', { name: 'Open Quick notes' })
    expect(trigger.title).toBe('Plugin status: Running')
    expect(trigger.querySelector('.plugin-dot, .plugin-warning')).toBeNull()
    const describedBy = trigger.getAttribute('aria-describedby')
    expect(describedBy).toBeTruthy()
    expect(document.getElementById(describedBy as string)?.textContent).toBe(
      'Plugin status: Running',
    )
  })

  it('cancels an in-progress Quick notes dictation when Quick notes is disabled, without cancelling chat dictation (settings-plugins.quick-notes)', () => {
    const cancel = vi.fn(async () => {})
    const api = pluginsApi()
    const ownDictation = dictationControl({
      state: 'recording',
      destination: { kind: 'quick-notes' },
      isRecording: true,
      isBusy: true,
      cancel,
    })
    const { rerender } = render(
      <PluginTitleBar
        notify={notify}
        api={api}
        plugins={[quickNotes()]}
        dictation={ownDictation}
      />,
    )
    expect(screen.getByRole('button', { name: 'Open Quick notes' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Quick notes: Stop dictation' })).toBeTruthy()

    rerender(
      <PluginTitleBar
        notify={notify}
        api={api}
        plugins={[
          pluginInfo({
            id: 'quick-notes',
            name: 'Quick notes',
            enabled: false,
            shown: false,
            status: 'disabled',
            view: null,
          }),
        ]}
        dictation={ownDictation}
      />,
    )
    expect(screen.queryByRole('button', { name: 'Open Quick notes' })).toBeNull()
    expect(screen.queryByRole('button', { name: /Quick notes:.*dictat/i })).toBeNull()
    expect(cancel).toHaveBeenCalledTimes(1)

    // Disabling Quick notes never cancels an active chat dictation.
    const chatCancel = vi.fn(async () => {})
    const chatDictation = dictationControl({
      state: 'recording',
      destination: { kind: 'chat', chatId: 'chat-1' },
      isRecording: true,
      isBusy: true,
      cancel: chatCancel,
    })
    rerender(
      <PluginTitleBar
        notify={notify}
        api={api}
        plugins={[quickNotes()]}
        dictation={chatDictation}
      />,
    )
    rerender(
      <PluginTitleBar
        notify={notify}
        api={api}
        plugins={[
          pluginInfo({
            id: 'quick-notes',
            name: 'Quick notes',
            enabled: false,
            shown: false,
            status: 'disabled',
            view: null,
          }),
        ]}
        dictation={chatDictation}
      />,
    )
    expect(chatCancel).not.toHaveBeenCalled()
  })
})
