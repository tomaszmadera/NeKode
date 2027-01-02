import type { UsageRefreshResult, UsageSnapshot } from '@shared/contracts/usage-contract'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { StrictMode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createAppApiStub } from '../../test/app-api-stub'
import { UsageToolbar } from './UsageToolbar'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})
const snapshot = (): UsageSnapshot => ({
  connections: [
    {
      connection: {
        id: 'account',
        label: 'Fixture account',
        serviceId: 'test',
        adapterId: 'source',
        enabled: true,
      },
      subscription: {
        id: 'account',
        serviceId: 'test',
        label: 'Fixture account',
        sourceKind: 'api',
        status: 'available',
        subscriptions: [{ id: 'test', label: 'Test' }],
        metrics: [
          {
            id: 'week',
            label: '7d',
            subscriptionId: 'test',
            kind: 'window',
            state: 'available',
            usedPercent: 47,
            observedAt: null,
          },
        ],
      },
      error: null,
      refreshing: false,
      nextRefreshAt: null,
    },
  ],
  pin: null,
  cacheError: null,
  exportError: null,
})
async function openGroupMenu(label: string): Promise<HTMLElement> {
  fireEvent.click(screen.getByRole('button', { name: `Refresh options for ${label}` }))
  await act(async () => {})
  return screen.getByRole('menu')
}
function refreshMenuItem(label: string): HTMLElement {
  return screen.getByRole('menuitem', { name: `Refresh ${label}` })
}
async function clickRefresh(label: string): Promise<void> {
  await openGroupMenu(label)
  fireEvent.click(refreshMenuItem(label))
}
function closeOpenMenu(): void {
  const menu = screen.queryByRole('menu')
  if (menu) fireEvent.keyDown(menu, { key: 'Escape' })
}
describe('Usage panel', () => {
  it.each(['interval', 'backoff'] as const)(
    'explains %s skips and keeps feedback across polling and repeated clicks',
    async (reason) => {
      vi.useFakeTimers()
      vi.setSystemTime(new Date('2026-10-23T12:00:00Z'))
      const api = createAppApiStub().usage,
        s = snapshot()
      const until = new Date(Date.now() + 42_000).toISOString()
      s.connections[0].nextRefreshAt = until
      vi.mocked(api.read).mockResolvedValue(s)
      vi.mocked(api.refresh).mockResolvedValue({
        ...s,
        refresh: {
          read: [],
          skipped: [{ connectionId: 'account', until, reason }],
        },
      })
      render(<UsageToolbar api={api} onConfigure={() => {}} />)
      await act(async () => {})
      fireEvent.click(screen.getByRole('button', { name: 'Usage quota' }))
      await openGroupMenu('Test')
      expect(refreshMenuItem('Test').getAttribute('aria-description')).toContain('42 s')
      await act(async () => {
        fireEvent.click(refreshMenuItem('Test'))
      })
      const status = screen.getByRole('status')
      expect(status.textContent).toContain('Test can refresh again in 42 s')
      expect(status.textContent).toContain(reason === 'backoff' ? 'backoff' : '60-second limit')
      expect(status.textContent).toContain(
        `Test was skipped (${reason === 'backoff' ? 'provider backoff' : '60-second limit'}).`,
      )
      await openGroupMenu('Test')
      expect(refreshMenuItem('Test').hasAttribute('disabled')).toBe(false)
      closeOpenMenu()
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5000)
      })
      expect(status.textContent).toContain('37 s')
      await openGroupMenu('Test')
      expect(refreshMenuItem('Test').getAttribute('title')).toContain('37 s')
      await act(async () => {
        fireEvent.click(refreshMenuItem('Test'))
      })
      expect(api.refresh).toHaveBeenCalledTimes(2)
      expect(screen.getByRole('status').textContent).toContain('37 s')
      await act(async () => {
        await vi.advanceTimersByTimeAsync(37_000)
      })
      await openGroupMenu('Test')
      expect(refreshMenuItem('Test').getAttribute('aria-description')).toContain('ready to refresh')
      closeOpenMenu()
      expect(screen.getByRole('status').textContent).not.toContain('in 0 s')
      expect(screen.getByRole('status').textContent).toContain('Test is ready to refresh.')
      expect(screen.getByRole('status').textContent).not.toContain('ready to refresh (')
    },
  )
  it('uses the current automatic read deadline instead of the last skipped request deadline', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-10-23T12:00:00Z'))
    const api = createAppApiStub().usage,
      s = snapshot()
    const until = new Date(Date.now() + 42_000).toISOString()
    s.connections[0].nextRefreshAt = until
    vi.mocked(api.read).mockResolvedValue(s)
    vi.mocked(api.refresh).mockResolvedValue({
      ...s,
      refresh: { read: [], skipped: [{ connectionId: 'account', until, reason: 'interval' }] },
    })
    render(<UsageToolbar api={api} onConfigure={() => {}} />)
    await act(async () => {})
    fireEvent.click(screen.getByRole('button', { name: 'Usage quota' }))
    await act(async () => {
      await clickRefresh('Test')
    })
    const current = structuredClone(s)
    current.connections[0].nextRefreshAt = new Date(Date.now() + 65_000).toISOString()
    vi.mocked(api.read).mockResolvedValue(current)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(42_000)
    })
    await openGroupMenu('Test')
    expect(refreshMenuItem('Test').getAttribute('aria-description')).toContain(
      'can refresh again in 23 s',
    )
    closeOpenMenu()
    expect(screen.getByRole('status').textContent).toContain('can refresh again in 23 s')
    expect(screen.getByRole('status').textContent).not.toContain('ready to refresh')
    expect(api.refresh).toHaveBeenCalledTimes(1)
  })
  it('reports an automatic read in progress instead of readiness from a previous skipped click', async () => {
    const api = createAppApiStub().usage,
      s = snapshot()
    const until = new Date(Date.now() - 1000).toISOString()
    vi.mocked(api.read).mockResolvedValue(s)
    vi.mocked(api.refresh).mockResolvedValue({
      ...s,
      connections: [{ ...s.connections[0], refreshing: true }],
      refresh: { read: [], skipped: [{ connectionId: 'account', until, reason: 'interval' }] },
    })
    render(<UsageToolbar api={api} onConfigure={() => {}} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Usage quota' }))
    await act(async () => {
      await clickRefresh('Test')
    })
    expect(screen.getByRole('status').textContent).toContain('Test is refreshing.')
    expect(screen.getByRole('status').textContent).not.toContain('ready to refresh')
    await openGroupMenu('Test')
    expect(refreshMenuItem('Test').getAttribute('aria-description')).toBe('Test is refreshing.')
    closeOpenMenu()
  })
  it('keeps pending feedback through polling then reports an unchanged successful read', async () => {
    vi.useFakeTimers()
    const api = createAppApiStub().usage,
      s = snapshot()
    vi.mocked(api.read).mockResolvedValue(s)
    let finish: (s: UsageSnapshot) => void = () => {}
    vi.mocked(api.refresh).mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve
        }),
    )
    render(<UsageToolbar api={api} onConfigure={() => {}} />)
    await act(async () => {})
    fireEvent.click(screen.getByRole('button', { name: 'Usage quota' }))
    await clickRefresh('Test')
    expect(screen.getByRole('status').textContent).toBe('Refreshing Test...')
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000)
    })
    expect(screen.getByRole('status').textContent).toBe('Refreshing Test...')
    await openGroupMenu('Test')
    expect(refreshMenuItem('Test').hasAttribute('disabled')).toBe(true)
    closeOpenMenu()
    await act(async () => {
      finish({ ...s, refresh: { read: ['account'], skipped: [] } })
    })
    expect(screen.getByRole('status').textContent).toBe('Test refreshed.')
    await openGroupMenu('Test')
    expect(refreshMenuItem('Test').hasAttribute('disabled')).toBe(false)
    closeOpenMenu()
    expect(screen.getByRole('button', { name: /Test 7d, 47%/ })).toBeDefined()
  })
  it('refreshes one account and leaves the other account menu with its own state (A4)', async () => {
    const api = createAppApiStub().usage,
      s = snapshot()
    const until = new Date(Date.now() + 120_000).toISOString()
    s.connections.push({
      ...s.connections[0],
      connection: { ...s.connections[0].connection, id: 'other', label: 'Other' },
      nextRefreshAt: until,
    })
    vi.mocked(api.read).mockResolvedValue(s)
    vi.mocked(api.refresh).mockResolvedValue({ ...s, refresh: { read: ['account'], skipped: [] } })
    render(<UsageToolbar api={api} onConfigure={() => {}} />)
    await act(async () => {})
    fireEvent.click(screen.getByRole('button', { name: 'Usage quota' }))
    expect(screen.queryByRole('button', { name: 'Refresh usage' })).toBeNull()
    await act(async () => {
      await clickRefresh('Fixture account')
    })
    expect(api.refresh).toHaveBeenCalledWith({ connectionId: 'account' })
    expect(screen.getByRole('status').textContent).toBe('Fixture account refreshed.')
    await openGroupMenu('Other')
    expect(refreshMenuItem('Other').getAttribute('aria-description')).toContain(
      'Other can refresh again in',
    )
    expect(refreshMenuItem('Other').hasAttribute('disabled')).toBe(false)
    closeOpenMenu()
  })
  it('moves focus into the panel while the first source read is pending', async () => {
    const api = createAppApiStub().usage
    const pending = snapshot()
    pending.connections[0].refreshing = true
    pending.connections[0].subscription = null
    vi.mocked(api.read).mockResolvedValue(pending)
    render(<UsageToolbar api={api} onConfigure={() => {}} />)
    await act(async () => {})
    const trigger = screen.getByRole('button', { name: 'Usage quota' })
    trigger.focus()
    fireEvent.click(trigger)
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Close usage panel' }))
    expect(screen.getByText('Waiting for first reading...')).toBeDefined()
  })
  it('shows a rejected manual request and allows retry', async () => {
    const api = createAppApiStub().usage,
      s = snapshot()
    vi.mocked(api.read).mockResolvedValue(s)
    vi.mocked(api.refresh)
      .mockRejectedValueOnce(new Error('Fixture refresh failed'))
      .mockResolvedValueOnce({ ...s, refresh: { read: ['account'], skipped: [] } })
    render(<UsageToolbar api={api} onConfigure={() => {}} />)
    await act(async () => {})
    fireEvent.click(screen.getByRole('button', { name: 'Usage quota' }))
    await act(async () => {
      await clickRefresh('Test')
    })
    expect(screen.getByText('Fixture refresh failed')).toBeDefined()
    expect(screen.getByRole('status').textContent).toBe('Test refresh failed.')
    await openGroupMenu('Test')
    expect(refreshMenuItem('Test').hasAttribute('disabled')).toBe(false)
    closeOpenMenu()
    await act(async () => {
      await clickRefresh('Test')
    })
    expect(screen.getByRole('status').textContent).toBe('Test refreshed.')
    expect(screen.queryByText('Fixture refresh failed')).toBeNull()
  })
  it('accepts the first snapshot under StrictMode without waiting for the polling interval', async () => {
    const api = createAppApiStub().usage
    let resolveRead: (value: UsageSnapshot) => void = () => {
      throw new Error('Usage read did not start')
    }
    vi.mocked(api.read).mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveRead = resolve
        }),
    )
    render(
      <StrictMode>
        <UsageToolbar api={api} onConfigure={() => {}} />
      </StrictMode>,
    )
    await act(async () => {
      resolveRead(snapshot())
    })
    expect(api.read).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: 'Usage quota' }))
    expect(screen.getByRole('button', { name: /Test 7d, 47%, Age unknown/ })).toBeDefined()
  })
  it('opens an accessible empty state, contains focus, closes with Escape and restores trigger focus', async () => {
    const api = createAppApiStub().usage,
      configure = vi.fn()
    render(<UsageToolbar api={api} onConfigure={configure} />)
    const trigger = screen.getByRole('button', { name: 'Usage quota' })
    trigger.focus()
    fireEvent.click(trigger)
    const panel = screen.getByRole('dialog', { name: 'Usage' })
    await waitFor(() =>
      expect(document.activeElement).toBe(
        within(panel).getByRole('button', { name: 'Close usage panel' }),
      ),
    )
    const buttons = within(panel).getAllByRole('button')
    buttons[buttons.length - 1].focus()
    fireEvent.keyDown(panel, { key: 'Tab' })
    expect(document.activeElement).toBe(buttons[0])
    fireEvent.keyDown(panel, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(trigger)
    fireEvent.click(trigger)
    fireEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', { name: 'Configure usage' }),
    )
    expect(configure).toHaveBeenCalledOnce()
  })
  it('pins the explicit row globally, closes the panel, and preserves menu focus during refresh failures', async () => {
    const api = createAppApiStub().usage,
      s = snapshot()
    vi.mocked(api.read).mockResolvedValue(s)
    vi.mocked(api.getSettings).mockResolvedValue({
      connections: [],
      pin: null,
      export: { enabled: false, path: null },
    })
    vi.mocked(api.saveSettings).mockImplementation(async (settings) => settings)
    render(<UsageToolbar api={api} onConfigure={() => {}} />)
    await waitFor(() => expect(api.read).toHaveBeenCalled())
    const trigger = screen.getByRole('button', { name: 'Usage quota' })
    fireEvent.click(trigger)
    const row = await screen.findByRole('button', {
      name: /Test 7d, 47%, Age unknown/,
    })
    row.focus()
    fireEvent.click(row)
    await waitFor(() =>
      expect(api.saveSettings).toHaveBeenCalledWith(
        expect.objectContaining({ pin: { connectionId: 'account', metricId: 'week' } }),
      ),
    )
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(trigger)

    const failed: UsageSnapshot = {
      ...s,
      pin: { connectionId: 'account', metricId: 'week' },
      refresh: { read: ['account'], skipped: [] },
      connections: [
        { ...s.connections[0], error: { code: 'io' as const, message: 'Cannot read usage file' } },
      ],
    }
    vi.mocked(api.read).mockResolvedValue(failed)
    vi.mocked(api.refresh).mockResolvedValue(failed)
    fireEvent.click(trigger)
    const refreshedRow = await screen.findByRole('button', {
      name: /Test 7d, 47%/,
    })
    refreshedRow.focus()
    const menuButton = screen.getByRole('button', {
      name: 'Refresh options for Test',
    })
    await act(async () => {
      await clickRefresh('Test')
    })
    expect(screen.getByRole('button', { name: /Test 7d, 47%, Error/ })).toBe(refreshedRow)
    expect(document.activeElement).toBe(menuButton)
    expect(screen.getByText(/Cannot read usage file/)).toBeDefined()
    expect(screen.getByRole('status').textContent).toBe('Test refresh failed.')
  })
  it('separates a source error that already ends with a period by one period', async () => {
    const api = createAppApiStub().usage,
      s = snapshot()
    s.connections[0].error = {
      code: 'config',
      message: 'Usage source config. Check the account and retry.',
    }
    vi.mocked(api.read).mockResolvedValue(s)
    render(<UsageToolbar api={api} onConfigure={() => {}} />)
    await waitFor(() => expect(api.read).toHaveBeenCalled())
    fireEvent.click(screen.getByRole('button', { name: 'Usage quota' }))
    const note = await waitFor(() => {
      const element = document.querySelector('.usage-errors-body')
      if (!element) throw new Error('Usage error console is missing')
      return element
    })
    expect(note.textContent).toBe('Test: Usage source config. Check the account and retry.')
    const head = screen.getByRole('group', { name: 'Test' })
    expect(within(head).getByText('Error')).toBeDefined()
    // A value kept after the failed read shows the stale dot and age in tooltip/aria.
    const row = screen.getByRole('button', { name: /^Test 7d, .*Error: / })
    expect(row.className).toContain('usage-old')
    expect(row.querySelector('.usage-age.usage-stale')).toBeTruthy()
    expect(row.querySelector('.usage-name-age')).toBeNull()
  })
  it('keeps three failures accessible at their own accounts and clears a recovered read', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-10-23T12:00:00Z'))
    const api = createAppApiStub().usage
    const makeSource = (id: string, label: string) => {
      const source = snapshot().connections[0]
      source.connection = { ...source.connection, id, label }
      return source
    }
    const auth = makeSource('auth', 'CLI account')
    auth.subscription = null
    auth.error = { code: 'auth', message: 'Sign in with the CLI, then retry.' }
    const network = makeSource('network', 'Network account')
    network.error = { code: 'network', message: 'Usage source network. Check the connection.' }
    if (!network.subscription) throw new Error('Fixture report is missing')
    network.subscription.metrics[0].observedAt = '2026-10-23T10:00:00Z'
    const hub = makeSource('hub', 'Hub account')
    hub.subscription = null
    hub.refreshResult = {
      status: 'failed',
      requestId: 'request-1',
      sources: [{ sourceId: 'upstream', status: 'timed_out', windows: [] }],
    }
    const codex = makeSource('codex', 'Codex account')
    if (!codex.subscription) throw new Error('Fixture report is missing')
    codex.subscription.subscriptions = [{ id: 'chatgpt', label: 'ChatGPT' }]
    codex.subscription.metrics = [
      { ...codex.subscription.metrics[0], label: 'ChatGPT 5h', subscriptionId: 'chatgpt' },
      {
        id: 'codex.secondary',
        label: 'ChatGPT secondary window',
        subscriptionId: 'chatgpt',
        kind: 'window',
        observedAt: null,
        state: 'unavailable',
        reason: 'window_not_reported',
      },
    ]
    const healthy = makeSource('healthy', 'Healthy account')
    if (!healthy.subscription) throw new Error('Fixture report is missing')
    healthy.subscription.metrics.push({
      ...healthy.subscription.metrics[0],
      id: 'unavailable',
      state: 'unavailable',
      reason: 'raw provider detail',
    })
    const initial = { ...snapshot(), connections: [auth, network, hub, codex, healthy] }
    vi.mocked(api.read).mockResolvedValue(initial)
    render(<UsageToolbar api={api} onConfigure={() => {}} />)
    await act(async () => {})
    fireEvent.click(screen.getByRole('button', { name: 'Usage quota' }))
    const consoleToggle = screen.getByRole('button', { name: 'Errors (3)' })
    fireEvent.click(screen.getByRole('button', { name: 'Close usage errors' }))
    expect(screen.queryByRole('region', { name: 'Usage errors' })).toBeNull()
    expect(document.activeElement).toBe(consoleToggle)
    fireEvent.click(consoleToggle)
    expect(
      [...document.querySelectorAll('.usage-errors-body p')].map((line) => line.textContent),
    ).toEqual([
      'CLI account: Sign in with the CLI, then retry.',
      'Network account: Usage source network. Check the connection.',
      'Hub account: source upstream timed out.',
    ])
    const panel = screen.getByRole('dialog', { name: 'Usage' })
    const isMarked = (label: string) =>
      within(within(panel).getByRole('group', { name: label })).queryByText('Error') !== null
    for (const label of ['CLI account', 'Network account', 'Hub account'])
      expect(isMarked(label)).toBe(true)
    for (const label of ['ChatGPT', 'Healthy account']) expect(isMarked(label)).toBe(false)
    // The CLI and Hub accounts have no value at all.
    expect(within(panel).getAllByText('No usage data yet')).toHaveLength(2)
    expect(
      within(panel).getByRole('button', {
        name: /Network account, Test 7d, 47%.*Not updated - 2h 0m old/,
      }),
    ).toBeDefined()
    expect(within(panel).getByRole('button', { name: /ChatGPT 5h, 47%/ })).toBeDefined()
    // Unreported windows have no row (usage-window.unreported).
    expect(within(panel).queryByRole('button', { name: /ChatGPT secondary window/ })).toBeNull()
    expect(panel.textContent).not.toContain('Window not reported')
    expect(panel.textContent).not.toContain('raw provider detail')

    vi.mocked(api.read).mockResolvedValue({
      ...initial,
      connections: [makeSource('auth', 'CLI account'), network, hub, codex, healthy],
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000)
    })
    expect(within(panel).getByRole('button', { name: 'Errors (2)' })).toBeDefined()
    expect(isMarked('CLI account')).toBe(false)
    expect(within(panel).getByRole('button', { name: /CLI account, Test 7d, 47%/ })).toBeDefined()
  })
  it.each([
    ['unavailable', true],
    ['available', false],
  ] as const)(
    'marks a source with errors when its only limit is %s: %s (rule 6)',
    async (state, marked) => {
      const api = createAppApiStub().usage,
        s = snapshot(),
        sub = s.connections[0].subscription
      if (!sub) throw new Error('Fixture subscription is missing')
      if (state === 'unavailable')
        sub.metrics = [
          { ...sub.metrics[0], state, usedPercent: null, reason: 'window_not_reported' },
        ]
      s.connections[0].refreshResult = {
        status: 'failed',
        requestId: 'request-1',
        sources: [{ sourceId: 'test', status: 'failed', errorCode: 'network', windows: [] }],
      }
      vi.mocked(api.read).mockResolvedValue(s)
      render(<UsageToolbar api={api} onConfigure={() => {}} />)
      await act(async () => {})
      fireEvent.click(screen.getByRole('button', { name: 'Usage quota' }))
      expect(screen.getByRole('region', { name: 'Usage errors' })).toBeDefined()
      const head = screen.getByRole('group', {
        name: state === 'unavailable' ? 'Fixture account' : 'Test',
      })
      expect(within(head).queryByText('Error') !== null).toBe(marked)
    },
  )
  it('shows the freshness dot and short limit name in rows without a source counter (usage-window.labels, usage-window.dot)', async () => {
    const api = createAppApiStub().usage,
      s = snapshot(),
      sub = s.connections[0].subscription
    if (!sub) throw new Error('Fixture subscription is missing')
    const now = Date.now()
    sub.metrics = [
      {
        ...sub.metrics[0],
        id: 'claude-5h',
        label: '5h',
        subscriptionId: 'claude',
        observedAt: new Date(now - 30 * 60_000).toISOString(),
      },
      {
        ...sub.metrics[0],
        id: 'chatgpt-weekly',
        label: 'ChatGPT weekly',
        subscriptionId: 'chatgpt',
        observedAt: new Date(now - 3 * 3_600_000).toISOString(),
      },
      {
        ...sub.metrics[0],
        id: 'gemini-weekly',
        label: 'Gemini Models Weekly Limit Remaining',
        subscriptionId: 'gemini',
        observedAt: new Date(now - 60_000).toISOString(),
      },
    ]
    sub.subscriptions = [
      { id: 'claude', label: 'Claude' },
      { id: 'chatgpt', label: 'ChatGPT' },
      { id: 'gemini', label: 'Gemini Models' },
    ]
    vi.mocked(api.read).mockResolvedValue(s)
    render(<UsageToolbar api={api} onConfigure={() => {}} />)
    await waitFor(() => expect(api.read).toHaveBeenCalled())
    fireEvent.click(screen.getByRole('button', { name: 'Usage quota' }))
    const rows = await screen.findAllByRole('button', { name: /, 47%, / })
    expect(rows.map((row) => row.querySelector('.usage-name-text')?.textContent)).toEqual([
      '5h',
      'Weekly',
      'Weekly',
    ])
    expect(rows.every((row) => row.querySelector('.usage-avatar') === null)).toBe(true)
    expect(rows[0].querySelector('.usage-age.usage-aging')).toBeTruthy()
    expect(rows[1].querySelector('.usage-age.usage-stale')).toBeTruthy()
    expect(rows[2].querySelector('.usage-age.usage-fresh')).toBeTruthy()
    expect(screen.queryByText('1 source')).toBeNull()
    expect(screen.getByRole('button', { name: /ChatGPT weekly/ })).toBe(rows[1])
    expect(rows[2].getAttribute('title')).toContain('Gemini Models Weekly Limit Remaining')
    expect(rows[2].querySelector('.usage-name')?.getAttribute('title')).toContain(
      'Gemini Models Weekly Limit Remaining: Fresh - 1m old',
    )
  })
  it('describes segmented pace, shows reset instead of pace delta, and hides unreported windows (usage-window.unreported)', async () => {
    const api = createAppApiStub().usage
    const s = snapshot()
    const sub = s.connections[0].subscription
    if (!sub) throw new Error('Fixture subscription is missing')
    const now = Date.now()
    sub.metrics = [
      {
        ...sub.metrics[0],
        periodStart: new Date(now - 3 * 86_400_000).toISOString(),
        resetsAt: new Date(now + 4 * 86_400_000).toISOString(),
        usedPercent: 10,
      },
      {
        ...sub.metrics[0],
        id: 'secondary',
        label: 'Test secondary window',
        state: 'unavailable',
      },
    ]
    vi.mocked(api.read).mockResolvedValue(s)
    render(<UsageToolbar api={api} onConfigure={() => {}} />)
    fireEvent.click(screen.getByRole('button', { name: 'Usage quota' }))
    const weekly = await screen.findByRole('button', { name: /Test 7d, 10%.*↑/ })
    expect(weekly.querySelectorAll('.usage-slice')).toHaveLength(7)
    expect(weekly.querySelector('.usage-hint')?.textContent).toMatch(/^\d+d \d+h$/)
    expect(weekly.querySelector('.usage-hint')?.textContent).not.toContain('pp')
    expect(weekly.querySelector('.usage-row-detail')).toBeNull()
    expect(screen.queryByRole('button', { name: /Test secondary window/ })).toBeNull()
  })
  it('closes on an outside pointer click', () => {
    render(<UsageToolbar api={createAppApiStub().usage} onConfigure={() => {}} />)
    fireEvent.click(screen.getByRole('button', { name: 'Usage quota' }))
    const backdrop = document.querySelector('.usage-backdrop')
    if (!backdrop) throw new Error('Usage backdrop is missing')
    fireEvent.mouseDown(backdrop)
    expect(screen.queryByRole('dialog')).toBeNull()
  })
  it('closes on an outside window pointerdown anywhere outside the dialog', () => {
    const api = createAppApiStub().usage
    render(
      <div>
        <div data-testid="outside-element">Outside area</div>
        <UsageToolbar api={api} onConfigure={() => {}} />
      </div>,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Usage quota' }))
    expect(screen.getByRole('dialog')).toBeDefined()
    const outside = screen.getByTestId('outside-element')
    fireEvent.pointerDown(outside)
    expect(screen.queryByRole('dialog')).toBeNull()
  })
  it('toggles closed when clicking the trigger button while open', () => {
    const api = createAppApiStub().usage
    render(<UsageToolbar api={api} onConfigure={() => {}} />)
    const trigger = screen.getByRole('button', { name: 'Usage quota' })
    fireEvent.click(trigger)
    expect(screen.getByRole('dialog')).toBeDefined()
    fireEvent.pointerDown(trigger)
    fireEvent.click(trigger)
    expect(screen.queryByRole('dialog')).toBeNull()
  })
  it('shows partial refresh detail per source and window and keeps it across polling', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-10-23T12:00:00Z'))
    const api = createAppApiStub().usage,
      s = snapshot(),
      sub = s.connections[0].subscription
    if (!sub) throw new Error('Fixture subscription is missing')
    const old = new Date(Date.now() - 2 * 3_600_000).toISOString(),
      deadline = new Date(Date.now() + 5 * 60_000).toISOString()
    sub.metrics = [
      { ...sub.metrics[0], id: 'claude-5h', label: 'Claude 5h', observedAt: old, usedPercent: 30 },
      { ...sub.metrics[0], id: 'claude-weekly', label: 'Claude weekly', observedAt: old },
    ]
    s.connections[0].refreshResult = {
      status: 'partial',
      requestId: 'request-1',
      measurementId: 'measurement-1',
      reportId: 'report-1',
      sources: [
        {
          sourceId: 'claude',
          status: 'succeeded',
          windows: [
            { metricId: 'claude-5h', status: 'succeeded' },
            { metricId: 'claude-weekly', status: 'failed', errorCode: 'network' },
          ],
        },
        {
          sourceId: 'hub-chatgpt',
          status: 'rate_limited',
          errorCode: 'rate_limited',
          nextAllowedAt: deadline,
          windows: [
            {
              metricId: 'chatgpt-weekly',
              status: 'rate_limited',
              errorCode: 'rate_limited',
              nextAllowedAt: deadline,
            },
          ],
        },
      ],
    }
    vi.mocked(api.read).mockResolvedValue(s)
    vi.mocked(api.refresh).mockResolvedValue({ ...s, refresh: { read: ['account'], skipped: [] } })
    render(<UsageToolbar api={api} onConfigure={() => {}} />)
    await act(async () => {})
    fireEvent.click(screen.getByRole('button', { name: 'Usage quota' }))
    await act(async () => {
      await clickRefresh('Test')
    })
    const status = screen.getByRole('status')
    expect(status.textContent).toContain('Test refresh partially completed')
    expect(status.textContent).toContain('1 source(s) and 2 window(s) failed')
    // Successful source and window lines are not errors and stay out of the console.
    expect(screen.queryByText('claude: updated.')).toBeNull()
    expect(screen.queryByText('claude-5h: updated.')).toBeNull()
    const retained = screen.getByText(
      'Test: Claude weekly failed (network error). Earlier value Stale - 2h 0m old.',
    )
    expect(retained).toBeDefined()
    expect(screen.getByText('Test: source hub-chatgpt rate limited. Retry in 5m.')).toBeDefined()
    const missing = screen.getByText(
      'Test: chatgpt-weekly rate limited. Retry in 5m. No earlier value.',
    )
    expect(missing).toBeDefined()
    // The fixed text contains no provider payload and the rows keep their earlier values.
    expect(document.body.textContent).not.toContain('raw provider')
    expect(screen.getByRole('button', { name: /Claude weekly, 47%, Stale/ })).toBeDefined()
    // Ordinary polling may return a snapshot without the attempt metadata; the click feedback stays.
    vi.mocked(api.read).mockResolvedValue({
      ...s,
      connections: s.connections.map((connection) => ({ ...connection, refreshResult: null })),
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000)
    })
    expect(screen.getByText(/Test: Claude weekly failed \(network error\)/)).toBeDefined()
    expect(screen.getByRole('status').textContent).toContain('Test refresh partially completed')
  })
  it('does not repeat a partial summary when the next request reads no source', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-10-23T12:00:00Z'))
    const api = createAppApiStub().usage,
      s = snapshot()
    const until = new Date(Date.now() + 42_000).toISOString()
    s.connections[0].refreshResult = {
      status: 'partial',
      requestId: 'request-1',
      sources: [
        {
          sourceId: 'claude',
          status: 'succeeded',
          windows: [{ metricId: 'claude-weekly', status: 'failed', errorCode: 'network' }],
        },
      ],
    }
    s.connections[0].nextRefreshAt = until
    vi.mocked(api.read).mockResolvedValue(s)
    vi.mocked(api.refresh)
      .mockResolvedValueOnce({ ...s, refresh: { read: ['account'], skipped: [] } })
      .mockResolvedValueOnce({
        ...s,
        refresh: { read: [], skipped: [{ connectionId: 'account', until, reason: 'interval' }] },
      })
    render(<UsageToolbar api={api} onConfigure={() => {}} />)
    await act(async () => {})
    fireEvent.click(screen.getByRole('button', { name: 'Usage quota' }))
    await act(async () => {
      await clickRefresh('Test')
    })
    expect(screen.getByRole('status').textContent).toContain('Test refresh partially completed')
    expect(
      screen.getByText('Test: claude-weekly failed (network error). No earlier value.'),
    ).toBeDefined()
    // A second click inside the 60-second minimum reads no source and must not claim a partial one.
    await act(async () => {
      await clickRefresh('Test')
    })
    const second = screen.getByRole('status').textContent ?? ''
    expect(second).not.toContain('partially completed')
    expect(second).toContain('Test was skipped (60-second limit). Test can refresh again in 42 s.')
    // The stored per-source detail from the first attempt remains visible.
    expect(
      screen.getByText('Test: claude-weekly failed (network error). No earlier value.'),
    ).toBeDefined()
  })
  it('groups an account by declared subscription labels in report order with one menu each (A2-A5, U11, usage-window.only-source)', async () => {
    const api = createAppApiStub().usage,
      s = snapshot(),
      sub = s.connections[0].subscription
    if (!sub) throw new Error('Fixture subscription is missing')
    sub.metrics = [
      { ...sub.metrics[0], id: 'claude-5h', label: 'Claude 5h', subscriptionId: 'claude' },
      { ...sub.metrics[0], id: 'chatgpt-5h', label: 'ChatGPT 5h', subscriptionId: 'chatgpt' },
      { ...sub.metrics[0], id: 'claude-weekly', label: 'Claude weekly', subscriptionId: 'claude' },
    ]
    // Report order comes from the declarations, not from the first metric.
    sub.subscriptions = [
      { id: 'chatgpt', label: 'ChatGPT' },
      { id: 'claude', label: 'Claude' },
    ]
    const until = new Date(Date.now() + 30_000).toISOString()
    s.connections[0].subscriptions = [
      { subscriptionId: 'claude', nextRefreshAt: null },
      { subscriptionId: 'chatgpt', nextRefreshAt: until },
    ]
    vi.mocked(api.read).mockResolvedValue(s)
    let finish: (s: UsageSnapshot) => void = () => {}
    vi.mocked(api.refresh).mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve
        }),
    )
    render(<UsageToolbar api={api} onConfigure={() => {}} />)
    await act(async () => {})
    fireEvent.click(screen.getByRole('button', { name: 'Usage quota' }))
    // Only enabled source with per-subscription refresh omits the source heading.
    expect(screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent)).toEqual([
      'ChatGPT',
      'Claude',
    ])
    expect(screen.queryAllByRole('heading', { level: 4 })).toEqual([])
    await openGroupMenu('Claude')
    expect(refreshMenuItem('Claude').getAttribute('aria-description')).toBe(
      'Claude is ready to refresh.',
    )
    closeOpenMenu()
    await openGroupMenu('ChatGPT')
    expect(refreshMenuItem('ChatGPT').getAttribute('title')).toContain(
      'ChatGPT can refresh again in',
    )
    closeOpenMenu()
    fireEvent.click(screen.getByRole('button', { name: 'Refresh options for Claude' }))
    fireEvent.click(refreshMenuItem('Claude'))
    expect(api.refresh).toHaveBeenCalledWith({ connectionId: 'account', subscriptionId: 'claude' })
    expect(screen.getByRole('status').textContent).toBe('Refreshing Claude...')
    await openGroupMenu('Claude')
    expect(refreshMenuItem('Claude').hasAttribute('disabled')).toBe(true)
    expect(refreshMenuItem('Claude').getAttribute('aria-description')).toBe('Claude is refreshing.')
    closeOpenMenu()
    await openGroupMenu('ChatGPT')
    expect(refreshMenuItem('ChatGPT').hasAttribute('disabled')).toBe(false)
    closeOpenMenu()
    await act(async () => {
      finish({ ...s, refresh: { read: ['account'], skipped: [] } })
    })
    expect(screen.getByRole('status').textContent).toBe('Claude refreshed.')
    await openGroupMenu('Claude')
    expect(refreshMenuItem('Claude').hasAttribute('disabled')).toBe(false)
    closeOpenMenu()
  })
  it('shows a single heading with the subscription label when a source has one subscription (usage-window.single)', async () => {
    const api = createAppApiStub().usage,
      s = snapshot(),
      sub = s.connections[0].subscription
    if (!sub) throw new Error('Fixture subscription is missing')
    sub.subscriptions = [{ id: 'opencode-go', label: 'OpenCode Go' }]
    sub.metrics = [
      {
        ...sub.metrics[0],
        id: 'opencode-go-5h',
        label: 'OpenCode Go 5h',
        subscriptionId: 'opencode-go',
      },
    ]
    s.connections[0].subscriptions = null
    vi.mocked(api.read).mockResolvedValue(s)
    render(<UsageToolbar api={api} onConfigure={() => {}} />)
    await act(async () => {})
    fireEvent.click(screen.getByRole('button', { name: 'Usage quota' }))
    expect(screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent)).toEqual([
      'OpenCode Go',
    ])
    expect(screen.queryAllByRole('heading', { level: 4 })).toEqual([])
    expect(screen.getByRole('button', { name: 'Refresh options for OpenCode Go' })).toBeDefined()
    expect(screen.queryByRole('button', { name: /Fixture account/ })).toBeNull()
  })
  it('reports a failed refresh with no numbers and explicit missing history', async () => {
    const api = createAppApiStub().usage,
      s = snapshot()
    s.connections[0].refreshResult = {
      status: 'failed',
      requestId: 'request-2',
      sources: [
        {
          sourceId: 'claude',
          status: 'failed',
          errorCode: 'network',
          windows: [{ metricId: 'claude-weekly', status: 'failed', errorCode: 'network' }],
        },
      ],
    }
    vi.mocked(api.read).mockResolvedValue(s)
    vi.mocked(api.refresh).mockResolvedValue({ ...s, refresh: { read: ['account'], skipped: [] } })
    render(<UsageToolbar api={api} onConfigure={() => {}} />)
    await act(async () => {})
    fireEvent.click(screen.getByRole('button', { name: 'Usage quota' }))
    await act(async () => {
      await clickRefresh('Test')
    })
    expect(screen.getByRole('status').textContent).toContain(
      'Test refresh failed. Earlier values were kept.',
    )
    expect(screen.getByText('Test: source claude failed (network error).')).toBeDefined()
    expect(
      screen.getByText('Test: claude-weekly failed (network error). No earlier value.'),
    ).toBeDefined()
    // The existing row remains visible rather than becoming zero.
    expect(screen.getByRole('button', { name: /Test 7d, 47%/ })).toBeDefined()
  })
  it.each(['account', 'subscription', 'account without a previous reading'] as const)(
    'reports a failed %s refresh when its source has no windows',
    async (target) => {
      const api = createAppApiStub().usage,
        s = snapshot(),
        source = s.connections[0]
      if (!source.subscription) throw new Error('Fixture subscription is missing')
      if (target === 'subscription') {
        // Multi-subscription source with a second source enabled keeps both headings.
        source.subscription.subscriptions = [
          { id: 'claude', label: 'Claude' },
          { id: 'chatgpt', label: 'ChatGPT' },
        ]
        source.subscription.metrics = [
          { ...source.subscription.metrics[0], id: 'claude-5h', subscriptionId: 'claude' },
          { ...source.subscription.metrics[0], id: 'chatgpt-5h', subscriptionId: 'chatgpt' },
        ]
        source.subscriptions = [
          { subscriptionId: 'claude', nextRefreshAt: null },
          { subscriptionId: 'chatgpt', nextRefreshAt: null },
        ]
        s.connections.push({
          ...snapshot().connections[0],
          connection: { ...source.connection, id: 'other', label: 'Other' },
        })
      } else {
        source.subscription.metrics[0].subscriptionId = 'claude'
        source.subscription.subscriptions = [{ id: 'claude', label: 'Claude' }]
        source.subscriptions = [{ subscriptionId: 'claude', nextRefreshAt: null }]
      }
      const hasPreviousReading = target !== 'account without a previous reading'
      if (!hasPreviousReading) source.subscription = null
      source.refreshResult = {
        status: 'failed',
        requestId: 'empty-windows',
        sources: [
          { sourceId: 'opaque-source', status: 'failed', errorCode: 'network', windows: [] },
        ],
      }
      vi.mocked(api.read).mockResolvedValue(s)
      vi.mocked(api.refresh).mockResolvedValue({
        ...s,
        refresh: { read: ['account'], skipped: [] },
      })
      render(<UsageToolbar api={api} onConfigure={() => {}} />)
      await act(async () => {})
      fireEvent.click(screen.getByRole('button', { name: 'Usage quota' }))
      const label =
        target === 'subscription'
          ? 'Claude in Fixture account'
          : target === 'account'
            ? 'Claude'
            : 'Fixture account'
      await act(async () => {
        await openGroupMenu(label)
        fireEvent.click(refreshMenuItem(label))
      })
      expect(api.refresh).toHaveBeenCalledWith({
        connectionId: 'account',
        ...(target === 'subscription' ? { subscriptionId: 'claude' } : {}),
      })
      expect(screen.getByRole('status').textContent).toBe(
        `${label} refresh failed.${hasPreviousReading ? ' Earlier values were kept.' : ''}`,
      )
      const errorOwner = target === 'account' ? 'Claude' : 'Fixture account'
      expect(
        screen.getByText(`${errorOwner}: source opaque-source failed (network error).`),
      ).toBeDefined()
    },
  )
  it('keeps an earlier subscription failure in detail without attributing it to the next successful subscription', async () => {
    const api = createAppApiStub().usage,
      s = snapshot(),
      source = s.connections[0]
    if (!source.subscription) throw new Error('Fixture subscription is missing')
    source.subscription.metrics = [
      { ...source.subscription.metrics[0], id: 'claude-5h', subscriptionId: 'claude' },
      { ...source.subscription.metrics[0], id: 'chatgpt-5h', subscriptionId: 'chatgpt' },
    ]
    source.subscription.subscriptions = [
      { id: 'claude', label: 'Claude' },
      { id: 'chatgpt', label: 'ChatGPT' },
    ]
    source.subscriptions = [
      { subscriptionId: 'claude', nextRefreshAt: null },
      { subscriptionId: 'chatgpt', nextRefreshAt: null },
    ]
    const failed: UsageRefreshResult = {
      status: 'failed',
      requestId: 'request-1',
      sources: [{ sourceId: 'hub-claude', status: 'failed', windows: [] }],
    }
    const succeeded: UsageRefreshResult = {
      status: 'success',
      requestId: 'request-2',
      measurementId: 'measurement-2',
      reportId: 'report-2',
      sources: [
        {
          sourceId: 'hub-chatgpt',
          status: 'succeeded',
          windows: [{ metricId: 'chatgpt-5h', status: 'succeeded' }],
        },
      ],
    }
    const first = structuredClone(s),
      second = structuredClone(s)
    first.connections[0].refreshResult = failed
    second.connections[0].refreshResult = {
      ...succeeded,
      status: 'partial',
      sources: [...failed.sources, ...succeeded.sources],
    }
    vi.mocked(api.read).mockResolvedValue(s)
    vi.mocked(api.refresh)
      .mockResolvedValueOnce({
        ...first,
        refresh: { read: ['account'], skipped: [], result: failed },
      })
      .mockResolvedValueOnce({
        ...second,
        refresh: { read: ['account'], skipped: [], result: succeeded },
      })
    render(<UsageToolbar api={api} onConfigure={() => {}} />)
    await act(async () => {})
    fireEvent.click(screen.getByRole('button', { name: 'Usage quota' }))
    await act(async () => {
      await clickRefresh('Claude')
    })
    expect(screen.getByRole('status').textContent).toBe(
      'Claude refresh failed. Earlier values were kept.',
    )
    await act(async () => {
      await clickRefresh('ChatGPT')
    })
    expect(api.refresh).toHaveBeenLastCalledWith({
      connectionId: 'account',
      subscriptionId: 'chatgpt',
    })
    expect(screen.getByRole('status').textContent).toBe('ChatGPT refreshed.')
    expect(screen.getByText('Fixture account: source hub-claude failed.')).toBeDefined()
  })
  it('opens the group menu by right-click and keyboard, then restores focus on Escape', async () => {
    const api = createAppApiStub().usage,
      s = snapshot()
    vi.mocked(api.read).mockResolvedValue(s)
    render(<UsageToolbar api={api} onConfigure={() => {}} />)
    await act(async () => {})
    fireEvent.click(screen.getByRole('button', { name: 'Usage quota' }))
    fireEvent.contextMenu(screen.getByRole('group', { name: 'Test' }), {
      clientX: 20,
      clientY: 20,
    })
    await act(async () => {})
    const menu = screen.getByRole('menu')
    expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: 'Refresh Test' }))
    fireEvent.keyDown(menu, { key: 'Escape' })
    const menuButton = screen.getByRole('button', {
      name: 'Refresh options for Test',
    })
    expect(screen.queryByRole('menu')).toBeNull()
    expect(document.activeElement).toBe(menuButton)
    fireEvent.keyDown(menuButton, { key: 'ContextMenu' })
    await act(async () => {})
    const keyboardMenu = screen.getByRole('menu')
    fireEvent.keyDown(keyboardMenu, { key: 'ArrowDown' })
    fireEvent.keyDown(keyboardMenu, { key: 'End' })
    fireEvent.keyDown(keyboardMenu, { key: 'Home' })
    fireEvent.keyDown(keyboardMenu, { key: 'Tab' })
    expect(screen.queryByRole('menu')).toBeNull()
    expect(document.activeElement).toBe(menuButton)
    fireEvent.keyDown(menuButton, { key: 'ContextMenu' })
    await act(async () => {})
    fireEvent.pointerDown(screen.getByRole('dialog'))
    expect(screen.queryByRole('menu')).toBeNull()
    expect(screen.getByRole('dialog')).toBeDefined()
  })
  it('puts cache, export and rejected request failures in the error console', async () => {
    const api = createAppApiStub().usage,
      s = snapshot()
    s.cacheError = 'Cannot write usage cache.'
    s.exportError = 'Export failed.'
    vi.mocked(api.read).mockResolvedValue(s)
    vi.mocked(api.refresh).mockRejectedValueOnce(new Error('Request failed'))
    render(<UsageToolbar api={api} onConfigure={() => {}} />)
    await act(async () => {})
    fireEvent.click(screen.getByRole('button', { name: 'Usage quota' }))
    await act(async () => {
      await clickRefresh('Test')
    })
    const body = document.querySelector('.usage-errors-body')
    expect(body?.textContent).toContain('Cannot write usage cache.')
    expect(body?.textContent).toContain('Export failed.')
    expect(body?.textContent).toContain('Request failed')
  })
  it('shows a disabled reason for a known empty or unlisted refresh subscription', async () => {
    vi.useFakeTimers()
    const api = createAppApiStub().usage,
      s = snapshot()
    s.connections[0].subscriptions = []
    vi.mocked(api.read).mockResolvedValue(s)
    render(<UsageToolbar api={api} onConfigure={() => {}} />)
    await act(async () => {})
    fireEvent.click(screen.getByRole('button', { name: 'Usage quota' }))
    await openGroupMenu('Test')
    expect(screen.getByRole('menuitem').textContent).toBe('No refresh source in the Hub')
    expect(screen.getByRole('menuitem').hasAttribute('disabled')).toBe(true)
    closeOpenMenu()

    s.connections[0].subscriptions = [{ subscriptionId: 'chatgpt', nextRefreshAt: null }]
    const report = s.connections[0].subscription
    if (!report) throw new Error('Fixture subscription is missing')
    report.subscriptions = [
      { id: 'chatgpt', label: 'ChatGPT' },
      { id: 'claude', label: 'Claude' },
    ]
    report.metrics = [
      { ...report.metrics[0], id: 'chatgpt-5h', subscriptionId: 'chatgpt' },
      { ...report.metrics[0], id: 'claude-5h', subscriptionId: 'claude' },
    ]
    vi.mocked(api.read).mockResolvedValue(structuredClone(s))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000)
    })
    await openGroupMenu('Claude')
    expect(screen.getByRole('menuitem').textContent).toBe(
      'No refresh source for this subscription in the Hub',
    )
    expect(screen.getByRole('menuitem').hasAttribute('disabled')).toBe(true)
  })
  it('does not restart the error-console timer when a derived detail text changes', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-10-23T12:00:00Z'))
    const api = createAppApiStub().usage,
      s = snapshot(),
      metric = s.connections[0].subscription?.metrics[0]
    if (!metric) throw new Error('Fixture metric is missing')
    metric.observedAt = new Date(Date.now() - 2 * 3_600_000).toISOString()
    s.connections[0].refreshResult = {
      status: 'failed',
      requestId: 'request-1',
      sources: [
        {
          sourceId: 'fixture-source',
          status: 'failed',
          errorCode: 'network',
          windows: [{ metricId: 'week', status: 'failed', errorCode: 'network' }],
        },
      ],
    }
    vi.mocked(api.read).mockResolvedValue(s)
    render(<UsageToolbar api={api} onConfigure={() => {}} />)
    await act(async () => {})
    fireEvent.click(screen.getByRole('button', { name: 'Usage quota' }))
    expect(screen.getByRole('region', { name: 'Usage errors' })).toBeDefined()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000)
    })
    expect(screen.queryByRole('region', { name: 'Usage errors' })).toBeNull()
  })
  it('auto-collapses the error console after 60 seconds and reopens it', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-10-23T12:00:00Z'))
    const api = createAppApiStub().usage,
      s = snapshot()
    s.connections[0].error = { code: 'io', message: 'Cannot read usage file' }
    vi.mocked(api.read).mockResolvedValue(s)
    render(<UsageToolbar api={api} onConfigure={() => {}} />)
    await act(async () => {})
    fireEvent.click(screen.getByRole('button', { name: 'Usage quota' }))
    expect(screen.getByRole('region', { name: 'Usage errors' })).toBeDefined()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(59_000)
    })
    expect(screen.getByRole('region', { name: 'Usage errors' })).toBeDefined()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000)
    })
    expect(screen.queryByRole('region', { name: 'Usage errors' })).toBeNull()
    const toggle = screen.getByRole('button', { name: 'Errors (1)' })
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(toggle)
    expect(screen.getByRole('region', { name: 'Usage errors' })).toBeDefined()
    fireEvent.click(screen.getByRole('button', { name: 'Close usage errors' }))
    expect(screen.queryByRole('region', { name: 'Usage errors' })).toBeNull()

    const next = structuredClone(s)
    next.connections[0].error = { code: 'io', message: 'Another usage failure' }
    vi.mocked(api.read).mockResolvedValue(next)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000)
    })
    expect(screen.getByRole('region', { name: 'Usage errors' })).toBeDefined()
  })
  it('shows four declared hub subscriptions, refreshes one and pins its row (U4, U11, acceptance 1)', async () => {
    const api = createAppApiStub().usage,
      s = snapshot(),
      source = s.connections[0]
    source.connection = { ...source.connection, label: 'PDH', serviceId: 'personal-data-hub' }
    const declared = [
      { id: 'chatgpt', label: 'ChatGPT' },
      { id: 'claude', label: 'Claude' },
      { id: 'google-ai', label: 'Google AI' },
      { id: 'opencode-go', label: 'OpenCode Go' },
    ]
    const base = {
      kind: 'window' as const,
      state: 'available' as const,
      usedPercent: 20,
      observedAt: null,
    }
    source.subscription = {
      id: 'account',
      serviceId: 'personal-data-hub',
      label: 'PDH',
      sourceKind: 'api',
      status: 'available',
      subscriptions: declared,
      // Metrics arrive in another order; headings follow the declarations.
      metrics: [...declared].reverse().map((item) => ({
        ...base,
        id: `${item.id}-5h`,
        label: `${item.label} 5h`,
        subscriptionId: item.id,
      })),
    }
    // Google AI has no refresh source in the Hub.
    source.subscriptions = [
      { subscriptionId: 'chatgpt', nextRefreshAt: null },
      { subscriptionId: 'claude', nextRefreshAt: null },
      { subscriptionId: 'opencode-go', nextRefreshAt: null },
    ]
    vi.mocked(api.read).mockResolvedValue(s)
    vi.mocked(api.refresh).mockResolvedValue({ ...s, refresh: { read: ['account'], skipped: [] } })
    vi.mocked(api.getSettings).mockResolvedValue({
      connections: [],
      pin: null,
      export: { enabled: false, path: null },
    })
    vi.mocked(api.saveSettings).mockImplementation(async (settings) => settings)
    render(<UsageToolbar api={api} onConfigure={() => {}} />)
    await act(async () => {})
    fireEvent.click(screen.getByRole('button', { name: 'Usage quota' }))
    // Only enabled source with per-subscription refresh omits PDH heading.
    expect(screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent)).toEqual([
      'ChatGPT',
      'Claude',
      'Google AI',
      'OpenCode Go',
    ])
    expect(screen.queryAllByRole('heading', { level: 4 })).toEqual([])
    expect(screen.queryByRole('heading', { name: 'PDH' })).toBeNull()
    expect(screen.queryByRole('heading', { name: 'OpenCode' })).toBeNull()
    expect(screen.queryByRole('heading', { name: 'Opencode-go' })).toBeNull()
    await openGroupMenu('Google AI')
    expect(screen.getByRole('menuitem').textContent).toBe(
      'No refresh source for this subscription in the Hub',
    )
    closeOpenMenu()
    await act(async () => {
      await clickRefresh('OpenCode Go')
    })
    expect(api.refresh).toHaveBeenCalledWith({
      connectionId: 'account',
      subscriptionId: 'opencode-go',
    })
    expect(screen.getByRole('status').textContent).toBe('OpenCode Go refreshed.')
    expect(document.body.textContent).not.toMatch(/agent/i)
    // After the pin is saved, the next read reports it.
    vi.mocked(api.read).mockResolvedValue({
      ...s,
      pin: { connectionId: 'account', metricId: 'opencode-go-5h' },
    })
    fireEvent.click(screen.getByRole('button', { name: /^OpenCode Go 5h, 20%/ }))
    await waitFor(() =>
      expect(api.saveSettings).toHaveBeenCalledWith(
        expect.objectContaining({ pin: { connectionId: 'account', metricId: 'opencode-go-5h' } }),
      ),
    )
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: /^Usage quota: PDH; OpenCode Go 5h; 20%/ }),
      ).toBeDefined(),
    )
    const pinned = screen.getByRole('button', { name: /^Usage quota: PDH; OpenCode Go 5h/ })
    // Dot, name, chart, percent and chevron, without initials or an age (usage-window.chip).
    expect([...pinned.children].map((part) => part.classList[0] ?? part.tagName)).toEqual([
      'usage-age',
      'usage-trigger-period',
      'usage-graphic',
      'STRONG',
      'nk-trigger-chevron',
    ])
    expect(pinned.textContent).toBe('OpenCode Go 5h20%⌄')
  })
  it.each(['OpenCode Go 5h', '5h'])(
    'names the subscription and limit of a failed window sent as "%s" (U11, E1, usage-window.single)',
    async (sentLabel) => {
      const api = createAppApiStub().usage,
        s = snapshot(),
        source = s.connections[0]
      if (!source.subscription) throw new Error('Fixture subscription is missing')
      source.subscription.subscriptions = [{ id: 'opencode-go', label: 'OpenCode Go' }]
      source.subscription.metrics = [
        {
          ...source.subscription.metrics[0],
          id: 'opencode-go-5h',
          label: sentLabel,
          subscriptionId: 'opencode-go',
        },
      ]
      source.refreshResult = {
        status: 'failed',
        requestId: 'request-1',
        sources: [
          {
            sourceId: 'opencode',
            status: 'failed',
            errorCode: 'network',
            windows: [{ metricId: 'opencode-go-5h', status: 'failed', errorCode: 'network' }],
          },
        ],
      }
      vi.mocked(api.read).mockResolvedValue(s)
      render(<UsageToolbar api={api} onConfigure={() => {}} />)
      await act(async () => {})
      fireEvent.click(screen.getByRole('button', { name: 'Usage quota' }))
      const body = document.querySelector('.usage-errors-body')
      expect(body?.textContent).toContain('OpenCode Go: all limits failed (network error).')
      expect(body?.textContent).toContain('OpenCode Go: 5h failed (network error).')
    },
  )
  it.each([
    ['available', 'No usage data yet'],
    ['unavailable', 'Unavailable'],
  ] as const)(
    'shows the %s empty message when declared subscriptions have no metrics (rule 11)',
    async (status, message) => {
      const api = createAppApiStub().usage,
        s = snapshot(),
        sub = s.connections[0].subscription
      if (!sub) throw new Error('Fixture subscription is missing')
      sub.status = status
      sub.subscriptions = [{ id: 'chatgpt', label: 'ChatGPT' }]
      sub.metrics = []
      vi.mocked(api.read).mockResolvedValue(s)
      render(<UsageToolbar api={api} onConfigure={() => {}} />)
      await act(async () => {})
      fireEvent.click(screen.getByRole('button', { name: 'Usage quota' }))
      expect(screen.getByText(message)).toBeDefined()
      expect(screen.queryAllByRole('heading', { level: 4 })).toEqual([])
    },
  )
  it('places an undeclared retained subscription after the declared ones under its raw id (U4, U11)', async () => {
    const api = createAppApiStub().usage,
      s = snapshot(),
      sub = s.connections[0].subscription
    if (!sub) throw new Error('Fixture subscription is missing')
    sub.subscriptions = [{ id: 'chatgpt', label: 'ChatGPT' }]
    // The undeclared metric appears first, yet its group follows the declared subscriptions.
    sub.metrics = [
      { ...sub.metrics[0], id: 'legacy-5h', label: '5h', subscriptionId: 'legacy-plan' },
      { ...sub.metrics[0], id: 'chatgpt-5h', label: 'ChatGPT 5h', subscriptionId: 'chatgpt' },
    ]
    vi.mocked(api.read).mockResolvedValue(s)
    render(<UsageToolbar api={api} onConfigure={() => {}} />)
    await act(async () => {})
    fireEvent.click(screen.getByRole('button', { name: 'Usage quota' }))
    expect(screen.getAllByRole('heading', { level: 4 }).map((h) => h.textContent)).toEqual([
      'ChatGPT',
      'legacy-plan',
    ])
    expect(screen.getByRole('button', { name: /^legacy-plan 5h, 47%, / })).toBeDefined()
    expect(screen.getByRole('button', { name: /^ChatGPT 5h, 47%, / })).toBeDefined()
  })
  it('shows empty red ring and dimmed graphic for readings older than 60 minutes without adding a second line (usage-window.stale, usage-window.dot)', async () => {
    const api = createAppApiStub().usage,
      s = snapshot(),
      sub = s.connections[0].subscription
    if (!sub) throw new Error('Fixture subscription is missing')
    const now = Date.now()
    sub.metrics = [
      {
        ...sub.metrics[0],
        id: 'claude-5h',
        label: 'Claude 5h',
        usedPercent: 62,
        observedAt: new Date(now - 60_000).toISOString(),
      },
      {
        ...sub.metrics[0],
        id: 'claude-weekly',
        label: 'Claude weekly',
        usedPercent: 47,
        observedAt: new Date(now - 120 * 60_000).toISOString(),
      },
    ]
    vi.mocked(api.read).mockResolvedValue(s)
    render(<UsageToolbar api={api} onConfigure={() => {}} />)
    await act(async () => {})
    fireEvent.click(screen.getByRole('button', { name: 'Usage quota' }))
    const staleRow = screen.getByRole('button', { name: /Claude weekly, 47%, Stale - 2h 0m old/ })
    expect(staleRow.classList.contains('usage-old')).toBe(true)
    expect(staleRow.querySelector('.usage-age.usage-stale')).toBeTruthy()
    expect(staleRow.querySelector('.usage-name-age')).toBeNull()
    expect(staleRow.querySelector('.usage-name')?.getAttribute('title')).toContain(
      'Stale - 2h 0m old',
    )
    const freshRow = screen.getByRole('button', { name: /Claude 5h, 62%, Fresh/ })
    expect(freshRow.querySelector('.usage-age.usage-fresh')).toBeTruthy()
    expect(freshRow.querySelector('.usage-name-age')).toBeNull()
  })
  it.each([
    [1, null, 'Fresh - 1m old', 'usage-fresh', {}],
    [20, null, 'Aging - 20m old', 'usage-aging', {}],
    [1, 'failed', 'Not updated - 1m old', 'usage-stale', {}],
    [120, 'failed', 'Not updated - 2h 0m old', 'usage-stale', {}],
    [1, 'failed', 'Expired - refresh required', 'usage-stale', { state: 'expired' as const }],
    [1, 'failed', 'Age unknown', 'usage-stale', { observedAt: null }],
  ])(
    'a reading %i minutes old (read error: %s) keeps a single-line row with %s (usage-window.dot, usage-window.aging, usage-window.kept, usage-window.chip, usage-window.chip-tip)',
    async (minutes, failure, text, dotClass, rest) => {
      const api = createAppApiStub().usage,
        s = snapshot(),
        source = s.connections[0]
      if (!source.subscription) throw new Error('Fixture subscription is missing')
      const metric = {
        ...source.subscription.metrics[0],
        id: 'claude-5h',
        label: 'Claude 5h',
        observedAt: new Date(Date.now() - minutes * 60_000).toISOString(),
        ...rest,
      }
      source.subscription.metrics = [metric]
      source.error = failure ? { code: 'network', message: 'Network error.' } : null
      if (failure)
        source.refreshResult = {
          status: 'failed',
          requestId: 'request-1',
          measurementId: 'measurement-1',
          reportId: 'report-1',
          sources: [
            {
              sourceId: 'claude',
              status: 'succeeded',
              windows: [{ metricId: metric.id, status: 'failed', errorCode: 'network' }],
            },
          ],
        }
      s.pin = { connectionId: source.connection.id, metricId: metric.id }
      vi.mocked(api.read).mockResolvedValue(s)
      render(<UsageToolbar api={api} onConfigure={() => {}} />)
      const trigger = await screen.findByRole('button', { name: /^Usage quota: / })
      expect(trigger.title).toMatch(new RegExp(`Claude 5h: ${text}$`))
      expect(trigger.getAttribute('aria-label')).toContain(text)
      expect(trigger.textContent).not.toContain(text)
      expect(trigger.querySelector(`.usage-age.${dotClass}`)).toBeTruthy()
      fireEvent.click(trigger)
      const row = screen.getByRole('button', { name: new RegExp(`Claude 5h, .*, ${text}`) })
      expect(row.querySelector(`.usage-age.${dotClass}`)).toBeTruthy()
      expect(row.querySelector('.usage-name-age')).toBeNull()
      expect(row.querySelector('.usage-row-detail')).toBeNull()
      expect(row.querySelector('.usage-name')?.getAttribute('title')).toContain(text)
      // The line of the failed limit in Usage errors says the same as its row.
      if (failure)
        expect(screen.getByText(/ Earlier value /).textContent).toMatch(
          new RegExp(` Earlier value ${text}\\.$`),
        )
    },
  )
  it('eliminates duplicate headings for single-subscription sources, disambiguates duplicate subscriptions, and nests multi-subscription sources when another source is enabled (usage-window.single, usage-window.only-source)', async () => {
    const api = createAppApiStub().usage
    const makeSingle = (id: string, sourceLabel: string, subId: string, subLabel: string) => {
      const base = snapshot().connections[0]
      base.connection = { ...base.connection, id, label: sourceLabel }
      if (!base.subscription) throw new Error('Fixture subscription is missing')
      base.subscription.label = sourceLabel
      base.subscription.subscriptions = [{ id: subId, label: subLabel }]
      base.subscription.metrics = [
        {
          ...base.subscription.metrics[0],
          id: `${id}-5h`,
          label: `${subLabel} 5h`,
          subscriptionId: subId,
        },
      ]
      return base
    }

    // 1. Single subscription with same name as source: one heading "ChatGPT", menu "Refresh ChatGPT".
    vi.mocked(api.read).mockResolvedValue({
      ...snapshot(),
      connections: [makeSingle('c1', 'ChatGPT', 'chatgpt', 'ChatGPT')],
    })
    const view = render(<UsageToolbar api={api} onConfigure={() => {}} />)
    await act(async () => {})
    fireEvent.click(screen.getByRole('button', { name: 'Usage quota' }))
    expect(screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent)).toEqual([
      'ChatGPT',
    ])
    expect(screen.queryAllByRole('heading', { level: 4 })).toEqual([])
    await openGroupMenu('ChatGPT')
    expect(refreshMenuItem('ChatGPT').textContent).toContain('Refresh ChatGPT')
    expect(refreshMenuItem('ChatGPT').textContent).not.toContain('in ChatGPT')
    view.unmount()

    // 2. Single subscription with different source name: heading is subscription label "ChatGPT".
    vi.mocked(api.read).mockResolvedValue({
      ...snapshot(),
      connections: [makeSingle('c2', 'My Codex', 'chatgpt', 'ChatGPT')],
    })
    const view2 = render(<UsageToolbar api={api} onConfigure={() => {}} />)
    await act(async () => {})
    fireEvent.click(screen.getByRole('button', { name: 'Usage quota' }))
    expect(screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent)).toEqual([
      'ChatGPT',
    ])
    expect(screen.queryByText('My Codex')).toBeNull()
    await openGroupMenu('ChatGPT')
    expect(refreshMenuItem('ChatGPT').textContent).toContain('Refresh ChatGPT')
    view2.unmount()

    // 3. Two sources with the same subscription: headings use source names to distinguish them.
    vi.mocked(api.read).mockResolvedValue({
      ...snapshot(),
      connections: [
        makeSingle('cl1', 'Claude Personal', 'claude', 'Claude'),
        makeSingle('cl2', 'Claude Work', 'claude', 'Claude'),
      ],
    })
    const view3 = render(<UsageToolbar api={api} onConfigure={() => {}} />)
    await act(async () => {})
    fireEvent.click(screen.getByRole('button', { name: 'Usage quota' }))
    expect(screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent)).toEqual([
      'Claude Personal',
      'Claude Work',
    ])
    expect(screen.queryAllByRole('heading', { level: 4 })).toEqual([])
    await openGroupMenu('Claude Personal')
    expect(refreshMenuItem('Claude Personal').textContent).toContain('Refresh Claude Personal')
    closeOpenMenu()
    await openGroupMenu('Claude Work')
    expect(refreshMenuItem('Claude Work').textContent).toContain('Refresh Claude Work')
    view3.unmount()

    // 4. Multi-subscription source alongside another source keeps source heading and indented h4 subscriptions.
    const hub = snapshot().connections[0]
    hub.connection = { ...hub.connection, id: 'hub', label: 'PDH' }
    if (!hub.subscription) throw new Error('Fixture subscription is missing')
    hub.subscription.subscriptions = [
      { id: 'chatgpt', label: 'ChatGPT' },
      { id: 'grok', label: 'Grok' },
    ]
    hub.subscription.metrics = [
      { ...hub.subscription.metrics[0], id: 'h-c', label: 'ChatGPT 5h', subscriptionId: 'chatgpt' },
      { ...hub.subscription.metrics[0], id: 'h-g', label: 'Grok 5h', subscriptionId: 'grok' },
    ]
    hub.subscriptions = [
      { subscriptionId: 'chatgpt', nextRefreshAt: null },
      { subscriptionId: 'grok', nextRefreshAt: null },
    ]
    vi.mocked(api.read).mockResolvedValue({
      ...snapshot(),
      connections: [hub, makeSingle('cl3', 'Claude Work', 'claude', 'Claude')],
    })
    render(<UsageToolbar api={api} onConfigure={() => {}} />)
    await act(async () => {})
    fireEvent.click(screen.getByRole('button', { name: 'Usage quota' }))
    expect(screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent)).toEqual([
      'PDH',
      'Claude',
    ])
    expect(screen.getAllByRole('heading', { level: 4 }).map((h) => h.textContent)).toEqual([
      'ChatGPT',
      'Grok',
    ])
    await openGroupMenu('ChatGPT in PDH')
    expect(refreshMenuItem('ChatGPT in PDH').textContent).toContain('Refresh ChatGPT in PDH')
  })
  it('shows No usage sources enabled and Configure usage when no source is enabled (usage-window.empty)', async () => {
    const api = createAppApiStub().usage,
      onConfigure = vi.fn()
    vi.mocked(api.read).mockResolvedValue({ ...snapshot(), connections: [], pin: null })
    render(<UsageToolbar api={api} onConfigure={onConfigure} />)
    await act(async () => {})
    fireEvent.click(screen.getByRole('button', { name: 'Usage quota' }))
    expect(screen.getByText('No usage sources enabled.')).toBeDefined()
    fireEvent.click(screen.getByRole('button', { name: 'Configure usage' }))
    expect(onConfigure).toHaveBeenCalledTimes(1)
  })
})
