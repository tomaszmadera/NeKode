import type { AppApi, KanbanLaunchResult, WorkItem } from '@shared/ipc-contract'
import { AppError } from '@shared/ipc-error'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type React from 'react'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TEST_ID, testIdFor } from '../../lib/test-ids'
import { TaskStartModal } from './TaskStartModal'

const item: WorkItem = {
  ref: 'NK-1',
  id: 'native-1',
  title: 'Ship the launch',
  description: 'cached description must not be sent',
  stateId: 's1',
  stateName: 'Backlog',
  stateGroup: 'backlog',
  priority: null,
  assignee: null,
  url: 'https://example.test/cached',
  updatedAt: null,
}

const profile = {
  id: 'prof-1',
  name: 'Codex',
  executable: 'codex.exe',
  args: ['{prompt}'],
}

function appMock(): AppApi {
  return {
    agentProfiles: {
      get: vi.fn().mockResolvedValue({ defaultId: profile.id, profiles: [profile] }),
      put: vi.fn(),
      delete: vi.fn(),
    },
    kanban: {
      launchTask: vi.fn(),
    },
  } as unknown as AppApi
}

function Harness({
  app,
  onLaunched,
  onConfigureAgents,
}: {
  app: AppApi
  onLaunched: (result: unknown) => void
  onConfigureAgents: () => void
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button
        type="button"
        data-testid="opener"
        onClick={() => {
          setOpen(true)
        }}
      >
        Open
      </button>
      {open ? (
        <TaskStartModal
          app={app}
          projectId="p1"
          item={item}
          onCancel={() => {
            setOpen(false)
          }}
          onConfigureAgents={onConfigureAgents}
          onLaunched={onLaunched}
        />
      ) : null}
    </>
  )
}

describe('TaskStartModal', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
  })

  afterEach(() => {
    cleanup()
    vi.useRealTimers()
  })

  async function rateLimitedLaunch(resetDelay?: number): Promise<{
    launch: ReturnType<typeof vi.mocked<AppApi['kanban']['launchTask']>>
    onLaunched: ReturnType<typeof vi.fn>
  }> {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2027-01-01T10:00:00Z'))
    const app = appMock()
    const launch = vi.mocked(app.kanban.launchTask)
    const data =
      resetDelay === undefined ? undefined : { retryAt: String(Date.now() / 1000 + resetDelay) }
    launch.mockRejectedValue(
      new AppError(
        'rate_limited',
        'Limit reached.',
        'kanban:getLaunchItem',
        undefined,
        undefined,
        data,
      ),
    )
    const onLaunched = vi.fn()
    render(<Harness app={app} onLaunched={onLaunched} onConfigureAgents={vi.fn()} />)
    await act(async () => fireEvent.click(screen.getByTestId('opener')))
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Start' })))
    return { launch, onLaunched }
  }

  it('retries a short rate limit once with the same confirmation and selected profile', async () => {
    const { launch, onLaunched } = await rateLimitedLaunch(2)
    expect(screen.getByRole('status').textContent).toContain('Retrying in 2 s.')
    const initialInput = launch.mock.calls[0]?.[0]
    expect(initialInput?.profileId).toBe(profile.id)
    launch.mockResolvedValueOnce({
      chat: { id: 'chat-1', projectId: 'p1', name: 'Codex' },
      delivered: true,
    })
    await act(async () => vi.advanceTimersByTimeAsync(1_999))
    expect(launch).toHaveBeenCalledTimes(1)
    await act(async () => vi.advanceTimersByTimeAsync(1))
    expect(launch).toHaveBeenCalledTimes(2)
    expect(launch).toHaveBeenLastCalledWith(initialInput)
    expect(onLaunched).toHaveBeenCalledTimes(1)
  })

  it.each(['Cancel', 'Escape'])('cancels the scheduled retry with %s', async (action) => {
    const { launch, onLaunched } = await rateLimitedLaunch(2)
    expect(screen.getByRole('status').textContent).toContain('Retrying')
    if (action === 'Escape') fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
    else fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    await act(async () => vi.advanceTimersByTimeAsync(10_000))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(launch).toHaveBeenCalledTimes(1)
    expect(onLaunched).not.toHaveBeenCalled()
  })

  it.each([undefined, 60])('leaves reset delay %s for manual retry', async (delay) => {
    const { launch, onLaunched } = await rateLimitedLaunch(delay)
    expect(screen.getByRole('alert').textContent).toContain(
      delay ? 'Try again after' : 'Try again shortly.',
    )
    await act(async () => vi.advanceTimersByTimeAsync(60_000))
    expect(launch).toHaveBeenCalledTimes(1)
    expect(onLaunched).not.toHaveBeenCalled()
  })

  it('leaves a second rate limit for manual retry', async () => {
    const { launch, onLaunched } = await rateLimitedLaunch(2)
    launch.mockRejectedValueOnce(
      new AppError('rate_limited', 'Limit reached.', 'kanban:getLaunchItem', undefined, undefined, {
        retryAt: String(Date.now() / 1000 + 4),
      }),
    )
    await act(async () => vi.advanceTimersByTimeAsync(10_000))
    expect(screen.getByRole('alert').textContent).toContain('Try again after')
    expect(launch).toHaveBeenCalledTimes(2)
    expect(onLaunched).not.toHaveBeenCalled()
  })

  it('returns focus and creates no chat on Cancel, Escape, and backdrop dismiss', async () => {
    const app = appMock()
    const onLaunched = vi.fn()
    const onConfigureAgents = vi.fn()
    render(<Harness app={app} onLaunched={onLaunched} onConfigureAgents={onConfigureAgents} />)
    const opener = screen.getByTestId('opener')
    opener.focus()
    fireEvent.click(opener)
    await waitFor(() => {
      expect(document.activeElement).toBe(screen.getByTestId(TEST_ID.kanbanStartCancel))
    })
    expect(screen.getByTestId(TEST_ID.kanbanStartTask).textContent).toBe('NK-1 Ship the launch')
    fireEvent.click(screen.getByTestId(TEST_ID.kanbanStartCancel))
    await waitFor(() => {
      expect(document.activeElement).toBe(opener)
    })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(app.kanban.launchTask).not.toHaveBeenCalled()

    opener.focus()
    fireEvent.click(opener)
    const dialog = await screen.findByRole('dialog')
    fireEvent.keyDown(dialog, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(document.activeElement).toBe(opener)
    expect(app.kanban.launchTask).not.toHaveBeenCalled()

    opener.focus()
    fireEvent.click(opener)
    fireEvent.mouseDown(await screen.findByRole('presentation'))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(document.activeElement).toBe(opener)
    expect(app.kanban.launchTask).not.toHaveBeenCalled()
    expect(onLaunched).not.toHaveBeenCalled()
  })

  it('traps Tab and Shift+Tab focus navigation within the modal', async () => {
    const app = appMock()
    render(<Harness app={app} onLaunched={vi.fn()} onConfigureAgents={vi.fn()} />)
    fireEvent.click(screen.getByTestId('opener'))
    const cancelBtn = await screen.findByTestId(TEST_ID.kanbanStartCancel)
    const confirmBtn = screen.getByTestId(TEST_ID.kanbanStartConfirm)
    const radio = screen.getByRole('radio', { name: 'CodexDefault' })

    // Initial focus on cancel button
    expect(document.activeElement).toBe(cancelBtn)

    // Tab from cancel moves to confirm button
    fireEvent.keyDown(cancelBtn, { key: 'Tab' })
    expect(document.activeElement).toBe(confirmBtn)

    // Tab from confirm (last control) wraps to radio input (first control)
    fireEvent.keyDown(confirmBtn, { key: 'Tab' })
    expect(document.activeElement).toBe(radio)

    // Shift+Tab from first control wraps to confirm button (last control)
    fireEvent.keyDown(radio, { key: 'Tab', shiftKey: true })
    expect(document.activeElement).toBe(confirmBtn)
  })

  it('preselects the first profile when the project has no default profile', async () => {
    const app = appMock()
    const second = { ...profile, id: 'prof-2', name: 'Claude' }
    vi.mocked(app.agentProfiles.get).mockResolvedValue({
      defaultId: null,
      profiles: [profile, second],
    })
    render(<Harness app={app} onLaunched={vi.fn()} onConfigureAgents={vi.fn()} />)
    fireEvent.click(screen.getByTestId('opener'))
    const first = (await screen.findByRole('radio', { name: 'Codex' })) as HTMLInputElement
    expect(first.checked).toBe(true)
  })

  it('task-launch.no-profiles: offers Choose AI profiles beside a disabled Start', async () => {
    const app = appMock()
    vi.mocked(app.agentProfiles.get).mockResolvedValue({ defaultId: null, profiles: [] })
    const onConfigureAgents = vi.fn()
    render(
      <TaskStartModal
        app={app}
        projectId="p1"
        item={item}
        onCancel={vi.fn()}
        onConfigureAgents={onConfigureAgents}
        onLaunched={vi.fn()}
      />,
    )
    fireEvent.click(await screen.findByTestId(TEST_ID.kanbanStartConfigure))
    expect(screen.getByTestId(TEST_ID.kanbanStartEmpty).textContent).toBe(
      'This project has no AI profiles.',
    )
    expect(screen.getByTestId(TEST_ID.kanbanStartConfigure).textContent).toBe('Choose AI profiles')
    expect((screen.getByTestId(TEST_ID.kanbanStartConfirm) as HTMLButtonElement).disabled).toBe(
      true,
    )
    expect(onConfigureAgents).toHaveBeenCalledTimes(1)
    expect(app.kanban.launchTask).not.toHaveBeenCalled()
  })

  it.each([
    [0, null, null],
    [
      1,
      'This task already has an open session. Start opens another one.',
      'Go to the open session',
    ],
    [
      3,
      'This task already has 3 open sessions. Start opens another one.',
      'Go to the latest session',
    ],
  ])('task-launch.running: warns about %i open sessions', async (count, warning, label) => {
    const app = appMock()
    const onOpenSession = vi.fn()
    render(
      <TaskStartModal
        app={app}
        projectId="p1"
        item={item}
        openSessionCount={count}
        onOpenSession={onOpenSession}
        onCancel={vi.fn()}
        onConfigureAgents={vi.fn()}
        onLaunched={vi.fn()}
      />,
    )
    await screen.findByTestId(testIdFor.kanbanStartProfile(profile.id))
    const confirm = screen.getByTestId(TEST_ID.kanbanStartConfirm) as HTMLButtonElement
    expect(confirm.disabled).toBe(false)
    if (warning === null) {
      expect(screen.queryByTestId(TEST_ID.kanbanStartRunning)).toBeNull()
      return
    }
    const text = document.getElementById('kanban-start-running')
    expect(text?.textContent).toBe(warning)
    expect(screen.getByRole('dialog').getAttribute('aria-describedby')).toContain(
      'kanban-start-running',
    )
    const go = screen.getByTestId(TEST_ID.kanbanStartOpenSession) as HTMLButtonElement
    expect(go.textContent).toBe(label)
    fireEvent.click(go)
    expect(onOpenSession).toHaveBeenCalledTimes(1)
    expect(app.kanban.launchTask).not.toHaveBeenCalled()

    vi.mocked(app.kanban.launchTask).mockReturnValue(new Promise(() => undefined))
    fireEvent.click(confirm)
    expect(app.kanban.launchTask).toHaveBeenCalledTimes(1)
    expect(go.disabled).toBe(true)
  })

  it('drops a stale profile load and a stale launch result', async () => {
    const app = appMock()
    let resolveProfiles: (value: { defaultId: null; profiles: [] }) => void = () => undefined
    vi.mocked(app.agentProfiles.get).mockReturnValue(
      new Promise((resolve) => {
        resolveProfiles = resolve
      }),
    )
    const onLaunched = vi.fn()
    const onConfigureAgents = vi.fn()
    const hidden = render(
      <TaskStartModal
        app={app}
        projectId="p1"
        item={item}
        onCancel={vi.fn()}
        onConfigureAgents={onConfigureAgents}
        onLaunched={onLaunched}
      />,
    )
    hidden.unmount()
    await act(async () => {
      resolveProfiles({ defaultId: null, profiles: [] })
    })
    expect(onConfigureAgents).not.toHaveBeenCalled()
    expect(onLaunched).not.toHaveBeenCalled()

    let resolveLaunch: (value: KanbanLaunchResult) => void = () => undefined
    vi.mocked(app.agentProfiles.get).mockResolvedValue({
      defaultId: profile.id,
      profiles: [profile],
    })
    vi.mocked(app.kanban.launchTask).mockReturnValue(
      new Promise((resolve) => {
        resolveLaunch = resolve
      }),
    )
    const tree = render(
      <Harness app={app} onLaunched={onLaunched} onConfigureAgents={onConfigureAgents} />,
    )
    fireEvent.click(screen.getByTestId('opener'))
    const confirm = await screen.findByTestId(TEST_ID.kanbanStartConfirm)
    expect(await screen.findByTestId(testIdFor.kanbanStartProfile(profile.id))).toBeTruthy()
    fireEvent.click(confirm)
    fireEvent.click(confirm)
    expect(app.kanban.launchTask).toHaveBeenCalledTimes(1)
    const sent = vi.mocked(app.kanban.launchTask).mock.calls[0]?.[0]
    expect(Object.keys(sent ?? {}).sort()).toEqual([
      'attemptId',
      'itemId',
      'mode',
      'profileId',
      'projectId',
      'ref',
    ])
    expect(sent).toMatchObject({
      projectId: 'p1',
      itemId: 'native-1',
      ref: 'NK-1',
      profileId: profile.id,
      mode: 'start',
    })
    expect(JSON.stringify(sent)).not.toContain('cached description')
    expect((confirm as HTMLButtonElement).disabled).toBe(true)
    tree.unmount()
    await act(async () => {
      resolveLaunch({
        chat: { id: 'chat-1', projectId: 'p1', name: 'Codex' },
        delivered: true,
      })
    })
    expect(onLaunched).not.toHaveBeenCalled()
  })

  function busyLaunchSetup(): {
    app: AppApi
    onCancel: ReturnType<typeof vi.fn>
    onLaunched: ReturnType<typeof vi.fn>
    resolveLaunch: (value: KanbanLaunchResult) => void
  } {
    const app = appMock()
    let resolveLaunch: (value: KanbanLaunchResult) => void = () => undefined
    vi.mocked(app.kanban.launchTask).mockReturnValue(
      new Promise((resolve) => {
        resolveLaunch = resolve
      }),
    )
    const onCancel = vi.fn()
    const onLaunched = vi.fn()
    render(
      <TaskStartModal
        app={app}
        projectId="p1"
        item={item}
        onCancel={onCancel}
        onConfigureAgents={vi.fn()}
        onLaunched={onLaunched}
      />,
    )
    return {
      app,
      onCancel,
      onLaunched,
      resolveLaunch: (value) => {
        resolveLaunch(value)
      },
    }
  }

  // Named rows keep each scenario's literal title (the backdrop row reads
  // "the backdrop", a Stage 1 review nit on the %s expansion).
  it.each([
    {
      title: 'ignores Escape while a launch is in flight and still calls onLaunched',
      gesture: 'Escape',
    },
    {
      title: 'ignores the backdrop while a launch is in flight and still calls onLaunched',
      gesture: 'backdrop',
    },
    {
      title: 'ignores Cancel while a launch is in flight and still calls onLaunched',
      gesture: 'Cancel',
    },
  ] as const)('$title', async ({ gesture }) => {
    const { app, onCancel, onLaunched, resolveLaunch } = busyLaunchSetup()
    const confirm = await screen.findByTestId(TEST_ID.kanbanStartConfirm)
    await waitFor(() => expect((confirm as HTMLButtonElement).disabled).toBe(false))
    fireEvent.click(confirm)
    await waitFor(() => expect(app.kanban.launchTask).toHaveBeenCalledTimes(1))

    // The Cancel control is locked while the launch is in flight.
    const cancel = screen.getByTestId(TEST_ID.kanbanStartCancel) as HTMLButtonElement
    expect(cancel.disabled).toBe(true)

    if (gesture === 'Escape') {
      fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
    } else if (gesture === 'backdrop') {
      fireEvent.mouseDown(screen.getByRole('presentation'))
    } else {
      fireEvent.click(cancel)
    }

    expect(onCancel).not.toHaveBeenCalled()
    expect(screen.getByRole('dialog')).toBeTruthy()

    await act(async () => {
      resolveLaunch({ chat: { id: 'chat-1', projectId: 'p1', name: 'Codex' }, delivered: true })
    })
    expect(onLaunched).toHaveBeenCalledTimes(1)
    expect(onLaunched.mock.calls[0]?.[0]).toMatchObject({
      delivered: true,
      input: { projectId: 'p1', itemId: 'native-1', ref: 'NK-1', mode: 'start' },
    })
  })
})

describe('TaskStartModal draft variant (NEKODE-99)', () => {
  afterEach(() => {
    cleanup()
  })

  it('names the draft action and sends mode draft', async () => {
    const app = appMock()
    vi.mocked(app.kanban.launchTask).mockResolvedValue({
      chat: { id: 'chat-1', projectId: 'p1', name: 'Codex' },
      delivered: true,
      draftPrompt: 'Work on task NK-1: Ship the launch.',
    })
    const onLaunched = vi.fn()
    render(
      <TaskStartModal
        app={app}
        projectId="p1"
        item={item}
        draft
        onCancel={vi.fn()}
        onConfigureAgents={vi.fn()}
        onLaunched={onLaunched}
      />,
    )
    expect(screen.getByRole('dialog').textContent).toContain('Start task without sending')
    expect(
      screen.getByText(
        'The instruction waits in the message field of the new session until you send it.',
      ).id,
    ).toBe('kanban-start-draft-hint')
    const confirm = await screen.findByTestId(TEST_ID.kanbanStartConfirm)
    expect(confirm.textContent).toBe('Start without sending')
    await waitFor(() => expect((confirm as HTMLButtonElement).disabled).toBe(false))
    fireEvent.click(confirm)
    await waitFor(() => expect(onLaunched).toHaveBeenCalledTimes(1))
    expect(vi.mocked(app.kanban.launchTask).mock.calls[0]?.[0].mode).toBe('draft')
    expect(onLaunched.mock.calls[0]?.[0]).toMatchObject({
      draftPrompt: 'Work on task NK-1: Ship the launch.',
      input: { mode: 'draft' },
    })
  })
})
