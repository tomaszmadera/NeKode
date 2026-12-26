import type { ResumeSourceLibrary, ResumeSourcePreview } from '@shared/ipc-contract'
import { AppError } from '@shared/ipc-error'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TEST_ID } from '../../lib/test-ids'
import { createAppApiStub } from '../../test/app-api-stub'
import { ResumeTemplatesSettings } from './ResumeTemplatesSettings'

afterEach(cleanup)
const RESUME = 'Resume from {taskPath}\nRead it first.'
const library = (): ResumeSourceLibrary => ({
  revision: 1,
  templates: [
    {
      id: 'notes',
      revision: 1,
      name: 'Notes',
      source: {
        kind: 'files',
        directory: '.',
        pattern: 'progress.txt',
        recursive: true,
        identity: 'parent',
      },
    },
  ],
})
const result = (projectId = 'p1'): ResumeSourcePreview => ({
  projectId,
  templateId: 'notes',
  revision: 1,
  candidates: [
    {
      id: 'TASK-1',
      title: 'progress.txt',
      path: '/repo/TASK-1/progress.txt',
      displayPath: 'TASK-1/progress.txt',
      modifiedAt: '2026-10-29T00:00:00Z',
    },
  ],
  rejections: [],
})

async function setup() {
  const app = createAppApiStub()
  vi.mocked(app.resumeSources.list).mockResolvedValue(library())
  vi.mocked(app.projects.list).mockResolvedValue([
    { id: 'p1', name: 'One', path: '/one', runtimeLabel: null },
    { id: 'p2', name: 'Two', path: '/two', runtimeLabel: null },
  ])
  vi.mocked(app.resumeSources.put).mockResolvedValue({ ...library(), revision: 2 })
  const view = render(<ResumeTemplatesSettings app={app} resumeInstruction={RESUME} />)
  await screen.findByRole('option', { name: 'Notes' })
  fireEvent.change(screen.getByLabelText('Saved source'), { target: { value: 'notes' } })
  fireEvent.change(screen.getByLabelText('Test project'), { target: { value: 'p1' } })
  return { app, ...view }
}

describe('Resume sources settings', () => {
  it('previews the saved template for a selected registered project without editing project settings', async () => {
    const { app } = await setup()
    vi.mocked(app.resumeSources.test).mockResolvedValue(result())
    fireEvent.click(screen.getByRole('button', { name: 'Test saved source' }))
    expect(await screen.findByText('TASK-1/progress.txt')).not.toBeNull()
    expect(screen.getByTestId('resume-preview-instruction-TASK-1').textContent).toBe(
      'Resume from TASK-1/progress.txt\nRead it first.',
    )
    expect(screen.getByText('Resume instruction (Application settings):')).not.toBeNull()
    expect(app.resumeSources.test).toHaveBeenCalledWith('notes', 'p1', 1, expect.any(String))
    expect(app.state.set).not.toHaveBeenCalled()
    fireEvent.change(screen.getByLabelText('Test project'), { target: { value: 'p2' } })
    expect(screen.queryByText('TASK-1/progress.txt')).toBeNull()
  })

  it('creates file sources and saves source fields without a prompt', async () => {
    const { app } = await setup()
    fireEvent.click(screen.getByRole('button', { name: 'New source' }))
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Progress' } })
    fireEvent.change(screen.getByLabelText('Directory'), { target: { value: 'work' } })
    fireEvent.change(screen.getByLabelText('File name filter'), {
      target: { value: 'progress.txt' },
    })
    fireEvent.click(screen.getByLabelText('Search subdirectories'))
    fireEvent.change(screen.getByLabelText('Candidate identity'), { target: { value: 'parent' } })
    expect(screen.queryByLabelText('Resume instruction')).toBeNull()
    expect(
      (screen.getByRole('button', { name: 'Test saved source' }) as HTMLButtonElement).disabled,
    ).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Save source' }))
    await waitFor(() =>
      expect(app.resumeSources.put).toHaveBeenCalledWith({
        id: null,
        revision: null,
        name: 'Progress',
        source: {
          kind: 'files',
          directory: 'work',
          pattern: 'progress.txt',
          recursive: true,
          identity: 'parent',
        },
      }),
    )
  })

  it('offers the Local work record preset without creating files or binding a project', async () => {
    const { app } = await setup()
    fireEvent.click(screen.getByRole('button', { name: 'New source' }))
    expect(screen.getByRole('option', { name: 'Local work record' })).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Source'), { target: { value: 'local-progress' } })

    expect((screen.getByLabelText('Directory') as HTMLInputElement).value).toBe('work')
    expect((screen.getByLabelText('File name filter') as HTMLInputElement).value).toBe(
      'progress.md',
    )
    expect((screen.getByLabelText('Search subdirectories') as HTMLInputElement).checked).toBe(true)
    expect((screen.getByLabelText('Candidate identity') as HTMLSelectElement).value).toBe('parent')
    expect(screen.queryByLabelText('Resume instruction')).toBeNull()
    expect(screen.getByText(/Selecting this preset creates no files/)).not.toBeNull()
    expect(app.resumeSources.put).not.toHaveBeenCalled()
    expect(app.resumeSources.bind).not.toHaveBeenCalled()

    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Local progress' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save source' }))
    await waitFor(() =>
      expect(app.resumeSources.put).toHaveBeenCalledWith({
        id: null,
        revision: null,
        name: 'Local progress',
        source: {
          kind: 'files',
          directory: 'work',
          pattern: 'progress.md',
          recursive: true,
          identity: 'parent',
        },
      }),
    )
  })

  it('keeps executable and argv separate and exposes the Harness preset explicitly', async () => {
    const { app } = await setup()
    fireEvent.click(screen.getByRole('button', { name: 'New source' }))
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Custom' } })
    fireEvent.change(screen.getByLabelText('Source'), { target: { value: 'generic' } })
    fireEvent.change(screen.getByLabelText('Executable'), { target: { value: 'inventory' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add argument' }))
    fireEvent.change(screen.getByLabelText('Argument 1'), {
      target: { value: 'path with spaces; $x' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save source' }))
    await waitFor(() =>
      expect(app.resumeSources.put).toHaveBeenCalledWith(
        expect.objectContaining({
          source: {
            kind: 'command',
            protocol: 'generic',
            executable: 'inventory',
            args: ['path with spaces; $x'],
          },
        }),
      ),
    )
    fireEvent.click(screen.getByRole('button', { name: 'New source' }))
    fireEvent.change(screen.getByLabelText('Source'), { target: { value: 'agent-harness' } })
    expect(screen.queryByLabelText('Resume instruction')).toBeNull()
    expect(screen.queryByLabelText('Executable')).toBeNull()
    expect(screen.getByText(/Requires Agent Harness/)).not.toBeNull()
  })

  it('shows recoverable source errors and protects an edited saved revision', async () => {
    const { app } = await setup()
    vi.mocked(app.resumeSources.test)
      .mockRejectedValueOnce(new AppError('config', 'Install Agent Harness in this project.'))
      .mockResolvedValue(result())
    fireEvent.click(screen.getByRole('button', { name: 'Test saved source' }))
    expect((await screen.findByRole('alert')).textContent).toContain('Install Agent Harness')
    fireEvent.click(screen.getByRole('button', { name: 'Test saved source' }))
    expect(await screen.findByText('TASK-1/progress.txt')).not.toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    vi.mocked(app.resumeSources.put).mockRejectedValueOnce(
      new AppError('conflict', 'The Resume source changed. Reload it and retry.'),
    )
    fireEvent.click(screen.getByRole('button', { name: 'Save source' }))
    expect((await screen.findByRole('alert')).textContent).toContain('changed')
    expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('Notes')
  })

  it('discards late Test responses on project changes, revision events and unmount', async () => {
    const { app, unmount } = await setup()
    let finish!: (preview: ResumeSourcePreview) => void
    vi.mocked(app.resumeSources.test).mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve
        }),
    )
    fireEvent.click(screen.getByRole('button', { name: 'Test saved source' }))
    fireEvent.click(screen.getByRole('button', { name: 'Testing...' }))
    expect(app.resumeSources.test).toHaveBeenCalledTimes(1)
    fireEvent.change(screen.getByLabelText('Test project'), { target: { value: 'p2' } })
    await act(async () => {
      finish(result())
    })
    expect(screen.queryByText('TASK-1/progress.txt')).toBeNull()
    expect(app.resumeSources.cancel).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: 'Test saved source' }))
    const event = vi.mocked(app.resumeSources.onChanged).mock.calls[0][0]
    await act(async () => {
      event({ templateId: 'notes', revision: 2 })
      finish(result())
    })
    expect(screen.queryByText('TASK-1/progress.txt')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Test saved source' }))
    unmount()
    await act(async () => {
      finish(result())
    })
    expect(app.resumeSources.cancel).toHaveBeenCalledTimes(3)
  })

  it('duplicates and deletes a saved source with revision guards', async () => {
    const { app } = await setup()
    vi.mocked(app.resumeSources.duplicate).mockResolvedValue({
      revision: 2,
      templates: [
        ...library().templates,
        { ...library().templates[0], id: 'copy', revision: 2, name: 'Notes copy' },
      ],
    })
    vi.mocked(app.resumeSources.delete).mockResolvedValue({
      revision: 3,
      templates: library().templates,
    })
    fireEvent.click(screen.getByRole('button', { name: 'Duplicate' }))
    await waitFor(() => expect(app.resumeSources.duplicate).toHaveBeenCalledWith('notes', 1))
    await screen.findByRole('option', { name: 'Notes copy' })
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
    await waitFor(() => expect(app.resumeSources.delete).toHaveBeenCalledWith('copy', 2))
  })

  it('names the projects using the selected source', async () => {
    const app = createAppApiStub()
    vi.mocked(app.resumeSources.list).mockResolvedValue(library())
    vi.mocked(app.projects.list).mockResolvedValue([])
    vi.mocked(app.resumeSources.usage).mockResolvedValue({
      templateId: 'notes',
      projects: [{ id: 'p1', name: 'One' }],
    })
    render(<ResumeTemplatesSettings app={app} resumeInstruction={RESUME} />)
    await screen.findByRole('option', { name: 'Notes' })
    fireEvent.change(screen.getByLabelText('Saved source'), { target: { value: 'notes' } })

    expect((await screen.findByTestId(TEST_ID.resumeTemplateUsage)).textContent).toBe(
      'Used by: One. Saving the source applies it to these projects.',
    )
    expect(app.resumeSources.usage).toHaveBeenCalledWith('notes')

    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    expect(screen.getByText(/Saving applies this source to: One\./)).not.toBeNull()
  })

  it('shows a recoverable usage error instead of an empty project list', async () => {
    const app = createAppApiStub()
    vi.mocked(app.resumeSources.list).mockResolvedValue(library())
    vi.mocked(app.projects.list).mockResolvedValue([])
    vi.mocked(app.resumeSources.usage).mockRejectedValue(
      new AppError('not_found', 'Resume template not found.'),
    )
    render(<ResumeTemplatesSettings app={app} resumeInstruction={RESUME} />)
    await screen.findByRole('option', { name: 'Notes' })
    fireEvent.change(screen.getByLabelText('Saved source'), { target: { value: 'notes' } })

    expect((await screen.findByRole('alert')).textContent).toContain('Resume template not found.')
    expect(screen.queryByTestId(TEST_ID.resumeTemplateUsage)).toBeNull()
  })

  it('settings-records.required: describes every wrong field and focuses the first', async () => {
    const { app } = await setup()
    fireEvent.click(screen.getByRole('button', { name: 'New source' }))
    const name = screen.getByLabelText('Name')
    const directory = screen.getByLabelText('Directory')
    const pattern = screen.getByLabelText('File name filter')
    const save = screen.getByRole('button', { name: 'Save source' })
    const message = (field: HTMLElement) =>
      field.getAttribute('aria-invalid') === 'true'
        ? document.getElementById(field.getAttribute('aria-describedby')?.split(' ')[0] ?? '')
            ?.textContent
        : null

    fireEvent.change(directory, { target: { value: '../other' } })
    fireEvent.change(pattern, { target: { value: 'work/*.md' } })
    fireEvent.click(save)
    expect(message(name)).toBe('Enter a name for this source.')
    expect(message(directory)).toBe('A relative directory must stay within the project.')
    expect(message(pattern)).toBe('Do not include directory separators.')
    expect(document.activeElement).toBe(name)

    fireEvent.change(name, { target: { value: 'Progress' } })
    expect(message(name)).toBeNull()
    expect(message(directory)).not.toBeNull()
    fireEvent.change(directory, { target: { value: ' ' } })
    fireEvent.change(pattern, { target: { value: '' } })
    fireEvent.click(save)
    expect(message(directory)).toBe('Enter a directory. Use . for the project folder.')
    expect(message(pattern)).toBe('Enter a file name filter, for example *.md.')
    expect(document.activeElement).toBe(directory)

    fireEvent.change(screen.getByLabelText('Source'), { target: { value: 'generic' } })
    fireEvent.click(save)
    const executable = screen.getByLabelText('Executable')
    expect(message(executable)).toBe('Enter an executable, for example node.')
    expect(document.activeElement).toBe(executable)
    expect(app.resumeSources.put).not.toHaveBeenCalled()
  })

  it('settings-records.delete-used: keeps the source and explains below the fresh project names', async () => {
    const { app } = await setup()
    await screen.findByText('Not used by any project.')
    vi.mocked(app.resumeSources.usage).mockResolvedValue({
      templateId: 'notes',
      projects: [{ id: 'p1', name: 'One' }],
    })
    vi.mocked(app.resumeSources.delete).mockRejectedValue(
      new AppError('conflict', 'This source is used by 1 project.'),
    )
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toBe('This source is used by 1 project.')
    const usage = await screen.findByText(/^Used by: One\./)
    expect(usage.compareDocumentPosition(alert)).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
    expect((screen.getByLabelText('Saved source') as HTMLSelectElement).value).toBe('notes')
    expect(screen.queryByRole('button', { name: /^Restore/ })).toBeNull()
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Delete' })),
    )
  })

  it('settings-records.delete and restore: offers the deleted source and selects it again', async () => {
    const { app } = await setup()
    const [notes] = library().templates
    vi.mocked(app.resumeSources.delete).mockResolvedValue({
      revision: 2,
      templates: [{ ...notes, id: 'other', name: 'Other' }],
      restorable: { id: 'notes', name: 'Notes' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
    const restore = await screen.findByRole('button', { name: 'Restore Notes' })
    const saved = screen.getByLabelText('Saved source') as HTMLSelectElement
    expect(saved.value).toBe('')
    expect(screen.queryByRole('option', { name: 'Notes' })).toBeNull()
    await waitFor(() => expect(document.activeElement).toBe(saved))

    vi.mocked(app.resumeSources.restore)
      .mockRejectedValueOnce(new AppError('sqlite', 'The database is busy.'))
      .mockResolvedValue({
        revision: 3,
        templates: [
          { ...notes, revision: 3 },
          { ...notes, id: 'other', name: 'Other' },
        ],
      })
    fireEvent.click(restore)
    expect((await screen.findByRole('alert')).textContent).toBe('The database is busy.')
    fireEvent.click(screen.getByRole('button', { name: 'Restore Notes' }))
    await waitFor(() => expect(saved.value).toBe('notes'))
    expect(app.resumeSources.restore).toHaveBeenLastCalledWith('notes')
    expect([...saved.options].map((option) => option.text)).toEqual([
      'Choose a source',
      'Notes',
      'Other',
    ])
    expect(screen.queryByRole('button', { name: /^Restore/ })).toBeNull()
  })

  it('offers a source deleted before the page was opened', async () => {
    const app = createAppApiStub()
    vi.mocked(app.projects.list).mockResolvedValue([])
    vi.mocked(app.resumeSources.list).mockResolvedValue({
      ...library(),
      restorable: { id: 'old', name: 'Old' },
    })
    render(<ResumeTemplatesSettings app={app} resumeInstruction={RESUME} />)
    expect(await screen.findByRole('button', { name: 'Restore Old' })).not.toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'New source' }))
    expect(screen.queryByRole('button', { name: 'Restore Old' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel editing' }))
    expect(screen.getByRole('button', { name: 'Restore Old' })).not.toBeNull()
    fireEvent.change(screen.getByLabelText('Saved source'), { target: { value: 'notes' } })
    expect(screen.queryByRole('button', { name: 'Restore Old' })).toBeNull()
  })

  it('settings-records.unsaved: locks the list and New source only while the form differs', async () => {
    await setup()
    const saved = screen.getByLabelText('Saved source') as HTMLSelectElement
    const create = screen.getByRole('button', { name: 'New source' }) as HTMLButtonElement
    const hint = 'Save or cancel your changes to open another source.'
    const expectLocked = (locked: boolean) => {
      expect(saved.disabled).toBe(locked)
      expect(create.disabled).toBe(locked)
      expect(screen.queryByText(hint) !== null).toBe(locked)
    }
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    expectLocked(false)
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Changed' } })
    expectLocked(true)
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Notes' } })
    expectLocked(false)
    fireEvent.click(screen.getByLabelText('Search subdirectories'))
    expectLocked(true)
    fireEvent.click(screen.getByRole('button', { name: 'Cancel editing' }))
    expectLocked(false)
    fireEvent.click(create)
    expectLocked(false)
    fireEvent.change(screen.getByLabelText('Source'), { target: { value: 'generic' } })
    expectLocked(true)
  })

  it('offers no legacy import in the source editor', async () => {
    await setup()
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    expect(screen.queryByRole('button', { name: 'Import legacy template' })).toBeNull()
  })
})
