import { AppError } from '@shared/ipc-error'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TEST_ID } from '../../lib/test-ids'
import { createAppApiStub } from '../../test/app-api-stub'
import { blockedTaskSnapshot } from '../../test/task-progress-snapshot'
import { HandoffPicker } from './HandoffPicker'

afterEach(cleanup)

function setup(linked = false) {
  const app = createAppApiStub()
  vi.mocked(app.resumeSources.binding).mockResolvedValue({
    projectId: 'p1',
    templateId: 'agent-harness',
  })
  vi.mocked(app.resumeSources.discover).mockResolvedValue({
    projectId: 'p1',
    templateId: 'agent-harness',
    revision: 1,
    candidates: [
      {
        token: 'tok-a',
        ...(linked && { worktree: { directory: '/other', linked } }),
        id: 'a',
        title: 'a.md',
        displayPath: 'handoffs/a.md',
        modifiedAt: '2026-10-17T10:00:00Z',
      },
    ],
    rejections: [],
  })
  const props = {
    app,
    projectId: 'p1',
    projectPath: 'D:/code/demo',
    onPick: vi.fn(),
    onClose: vi.fn(),
    onConfigure: vi.fn(),
  }
  return { app, props }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (cause: unknown) => void
  const promise = new Promise<T>((yes, no) => {
    resolve = yes
    reject = no
  })
  return { promise, resolve, reject }
}

describe('Resume prompt selection', () => {
  it('releases the stale scan on retry and keeps the selected profile for the new confirmation', async () => {
    const { app, props } = setup(true)
    vi.mocked(app.agentProfiles.get).mockResolvedValue({
      profiles: [
        { id: 'default', name: 'Default', executable: 'fixture', args: ['{prompt}'] },
        { id: 'chosen', name: 'Chosen', executable: 'fixture', args: ['{prompt}'] },
      ],
      defaultId: 'default',
    })
    vi.mocked(app.resumeSources.prepare).mockRejectedValueOnce(
      new AppError('conflict', 'The selected record changed.'),
    )
    render(<HandoffPicker {...props} autoSend />)
    fireEvent.click(await screen.findByTestId(TEST_ID.handoffPickerEntry))
    fireEvent.change(await screen.findByRole('combobox'), { target: { value: 'chosen' } })
    fireEvent.click(screen.getByText('Start and send'))
    expect((await screen.findByRole('alert')).textContent).toBe('The selected record changed.')
    fireEvent.click(screen.getByText('Try again'))
    fireEvent.click(await screen.findByTestId(TEST_ID.handoffPickerEntry))
    expect((await screen.findByRole<HTMLSelectElement>('combobox')).value).toBe('chosen')
    expect(app.resumeSources.cancel).toHaveBeenCalledWith(
      vi.mocked(app.resumeSources.discover).mock.calls[0][1],
    )
    expect(app.kanban.launchTask).not.toHaveBeenCalled()
    fireEvent.click(screen.getByText('Start and send'))
    await waitFor(() =>
      expect(app.kanban.launchTask).toHaveBeenCalledWith(
        expect.objectContaining({ profileId: 'chosen' }),
      ),
    )
  })

  it.each([true, false])(
    'confirms a linked profile and respects auto-send %s',
    async (autoSend) => {
      const { app, props } = setup(true)
      vi.mocked(app.agentProfiles.get).mockResolvedValue({
        profiles: [{ id: 'p', name: 'Fixture', executable: 'fixture', args: ['{prompt}'] }],
        defaultId: 'p',
      })
      vi.mocked(app.resumeSources.prepare).mockResolvedValue('Resume task /other/task.md')
      const launch = deferred<Awaited<ReturnType<typeof app.kanban.launchTask>>>()
      vi.mocked(app.kanban.launchTask).mockReturnValue(launch.promise)
      const onLaunched = vi.fn()
      render(<HandoffPicker {...props} autoSend={autoSend} onLaunched={onLaunched} />)
      fireEvent.click(await screen.findByTestId(TEST_ID.handoffPickerEntry))
      const confirm = await screen.findByText(autoSend ? 'Start and send' : 'Start with draft')
      expect(app.kanban.launchTask).not.toHaveBeenCalled()
      fireEvent.click(confirm)
      await waitFor(() =>
        expect(app.kanban.launchTask).toHaveBeenCalledWith(
          expect.objectContaining({
            profileId: 'p',
            mode: autoSend ? 'resume' : 'resume-draft',
            selection: { origin: 'picker', token: 'tok-a' },
          }),
        ),
      )
      fireEvent.click(screen.getByLabelText('Close handoff picker'))
      expect(props.onClose).not.toHaveBeenCalled()
      await act(async () =>
        launch.resolve({
          delivered: false,
          chat: { id: 'c', projectId: 'p1', name: 'Fixture' },
        }),
      )
      expect(onLaunched).toHaveBeenCalledOnce()
      expect(props.onClose).toHaveBeenCalledOnce()
      expect(props.onPick).not.toHaveBeenCalled()
    },
  )
  it('composes on selection only, suppresses duplicates, and delivers the prepared prompt unchanged', async () => {
    const { app, props } = setup()
    const response = deferred<string>()
    vi.mocked(app.resumeSources.prepare).mockReturnValueOnce(response.promise)
    render(<HandoffPicker {...props} />)
    const entry = await screen.findByTestId(TEST_ID.handoffPickerEntry)
    expect(app.resumeSources.prepare).not.toHaveBeenCalled()
    fireEvent.click(entry)
    fireEvent.click(entry)
    expect(app.resumeSources.prepare).toHaveBeenCalledExactlyOnceWith(
      'p1',
      'tok-a',
      expect.any(String),
    )
    expect((entry as HTMLButtonElement).disabled).toBe(true)
    expect(props.onPick).not.toHaveBeenCalled()
    await act(async () => response.resolve('Read handoffs/a.md\nFollow project instructions.'))
    expect(props.onPick).toHaveBeenCalledExactlyOnceWith(
      'Read handoffs/a.md\nFollow project instructions.',
    )
    expect(props.onClose).toHaveBeenCalledOnce()
  })

  it('shows a recoverable configuration or preparation error without hiding the list', async () => {
    const { app, props } = setup()
    vi.mocked(app.resumeSources.prepare)
      .mockRejectedValueOnce(new AppError('config', 'The candidate changed. Refresh.').toPayload())
      .mockResolvedValueOnce('Fixed template')
    render(<HandoffPicker {...props} />)
    fireEvent.click(await screen.findByTestId(TEST_ID.handoffPickerEntry))
    expect((await screen.findByRole('alert')).textContent).toBe('The candidate changed. Refresh.')
    expect(props.onPick).not.toHaveBeenCalled()
    expect(props.onClose).not.toHaveBeenCalled()
    await waitFor(() =>
      expect((screen.getByTestId(TEST_ID.handoffPickerEntry) as HTMLButtonElement).disabled).toBe(
        false,
      ),
    )
    fireEvent.click(screen.getByTestId(TEST_ID.handoffPickerEntry))
    await waitFor(() => expect(props.onPick).toHaveBeenCalledWith('Fixed template'))
    expect(app.resumeSources.prepare).toHaveBeenCalledTimes(2)
  })

  it.each(['close', 'escape', 'backdrop', 'unmount', 'project'])(
    'ignores a pending response after %s',
    async (change) => {
      const { app, props } = setup()
      const response = deferred<string>()
      vi.mocked(app.resumeSources.prepare).mockReturnValueOnce(response.promise)
      const view = render(<HandoffPicker {...props} />)
      fireEvent.click(await screen.findByTestId(TEST_ID.handoffPickerEntry))
      if (change === 'close')
        fireEvent.click(screen.getByRole('button', { name: 'Close handoff picker' }))
      if (change === 'escape') fireEvent.keyDown(window, { key: 'Escape' })
      if (change === 'backdrop') {
        fireEvent.mouseDown(screen.getByTestId(TEST_ID.handoffPicker).parentElement as HTMLElement)
      }
      if (change === 'unmount') view.unmount()
      if (change === 'project') view.rerender(<HandoffPicker {...props} projectId="p2" />)
      await act(async () => response.resolve('Stale template'))
      expect(props.onPick).not.toHaveBeenCalled()
    },
  )

  it('ignores an old failure after project change while a new selection is pending', async () => {
    const { app, props } = setup()
    const first = deferred<string>()
    const second = deferred<string>()
    vi.mocked(app.resumeSources.prepare)
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise)
    const view = render(<HandoffPicker {...props} />)
    fireEvent.click(await screen.findByTestId(TEST_ID.handoffPickerEntry))
    view.rerender(<HandoffPicker {...props} projectId="p2" />)
    fireEvent.click(await screen.findByTestId(TEST_ID.handoffPickerEntry))
    await act(async () => first.reject(new Error('Old error')))
    expect(screen.queryByRole('alert')).toBeNull()
    expect((screen.getByTestId(TEST_ID.handoffPickerEntry) as HTMLButtonElement).disabled).toBe(
      true,
    )
    await act(async () => second.resolve('Current template'))
    expect(props.onPick).toHaveBeenCalledExactlyOnceWith('Current template')
  })

  it('shows unconfigured state with configure button and no pathless Resume fallback', async () => {
    const { app, props } = setup()
    vi.mocked(app.resumeSources.binding).mockResolvedValue({ projectId: 'p1', templateId: null })
    render(<HandoffPicker {...props} />)
    await screen.findByTestId(TEST_ID.handoffPickerUnconfigured)
    // The dialog's container is bound to the focus trap, so mount focus lands
    // on the picker's first control (the hook owns the Tab cycle itself).
    expect(document.activeElement).toBe(
      screen.getByRole('button', { name: 'Close handoff picker' }),
    )
    expect(screen.queryByTestId(TEST_ID.handoffPickerPlainPaste)).toBeNull()
    // `project-work-record.none`
    fireEvent.click(screen.getByRole('button', { name: 'Configure Resume' }))
    expect(props.onConfigure).toHaveBeenCalledOnce()
    expect(app.resumeSources.discover).not.toHaveBeenCalled()
  })
})

describe('work record list (task-launch.blocked, task-launch.updated)', () => {
  it('shows Blocked with the reason, then Next, then Updated with the path', async () => {
    const { app, props } = setup()
    const base = { title: 'A', displayPath: 'tasks/a/task.md', modifiedAt: '2026-10-17T10:00:00Z' }
    vi.mocked(app.resumeSources.discover).mockResolvedValue({
      projectId: 'p1',
      templateId: 'agent-harness',
      revision: 1,
      candidates: [
        { ...base, token: 'a', id: 'a', status: 'blocked', next_action: 'Ask the user' },
        { ...base, token: 'b', id: 'b', title: 'B', status: 'active' },
      ],
      rejections: [],
    })
    const snapshot = blockedTaskSnapshot('a', 'Await approval')
    snapshot.tasks[0].ref = 'A-1'
    render(<HandoffPicker {...props} taskSnapshot={snapshot} />)
    const [blocked, active] = await screen.findAllByTestId(TEST_ID.handoffPickerEntry)
    const updated = `Updated ${new Date(base.modifiedAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })} tasks/a/task.md`
    expect([...blocked.children].map((line) => line.textContent)).toEqual([
      'A-1 A',
      'Blocked: Await approval',
      'Next: Ask the user',
      updated,
    ])
    expect([...active.children].map((line) => line.textContent)).toEqual(['b B', updated])
  })

  it('lists the newest change first and a record without a readable date last', async () => {
    const { app, props } = setup()
    const record = (id: string, modifiedAt: string) => ({
      token: id,
      id,
      title: id,
      displayPath: `${id}.md`,
      modifiedAt,
    })
    vi.mocked(app.resumeSources.discover).mockResolvedValue({
      projectId: 'p1',
      templateId: 'agent-harness',
      revision: 1,
      candidates: [
        record('undated', ''),
        record('old', '2026-10-17T10:00:00Z'),
        record('new', '2026-10-18T09:00:00+02:00'),
      ],
      rejections: [],
    })
    render(<HandoffPicker {...props} />)
    const entries = await screen.findAllByTestId(TEST_ID.handoffPickerEntry)
    expect(entries.map((entry) => entry.title)).toEqual(['new.md', 'old.md', 'undated.md'])
  })

  it('offers Check again when no record is unfinished', async () => {
    const { app, props } = setup()
    vi.mocked(app.resumeSources.discover).mockResolvedValue({
      projectId: 'p1',
      templateId: 'agent-harness',
      revision: 1,
      candidates: [],
      rejections: [],
    })
    render(<HandoffPicker {...props} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Check again' }))
    await waitFor(() => expect(app.resumeSources.discover).toHaveBeenCalledTimes(2))
  })
})
