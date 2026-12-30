import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { PluginInfo } from '@shared/contracts/plugins-contract'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ACTION_ERROR_MS, PluginViewBody, resetPluginViewActionState } from './PluginView'
import { pluginInfo, pluginsApi } from './plugin-test-fixtures'

afterEach(() => {
  cleanup()
  resetPluginViewActionState()
  vi.useRealTimers()
})

function twoActionPlugin(): PluginInfo {
  return pluginInfo({
    view: {
      summary: { text: 'Docker 1/2', tone: 'neutral', short: '1/2 running' },
      sections: [
        {
          id: 'project:app',
          title: 'app',
          actions: [
            { id: 'start-all', label: 'Start all', icon: 'play' },
            { id: 'stop-all', label: 'Stop all', icon: 'stop' },
          ],
          items: [
            {
              id: 'c1',
              title: 'web',
              subtitle: 'nginx - Up',
              status: { label: 'running (healthy)', tone: 'ok' },
              badges: [{ label: '8080', href: 'http://localhost:8080' }],
              actions: [
                { id: 'stop', label: 'Stop', icon: 'stop' },
                { id: 'restart', label: 'Restart', icon: 'restart' },
              ],
            },
            {
              id: 'c2',
              title: 'db',
              subtitle: 'postgres - Exited',
              status: { label: 'exited', tone: 'neutral' },
              actions: [{ id: 'start', label: 'Start', icon: 'play' }],
            },
          ],
        },
      ],
    },
  })
}

describe('PluginViewBody (plugin-view rules)', () => {
  it('renders item status with a colored dot alongside the label (plugin-view.item)', () => {
    const { container } = render(<PluginViewBody plugin={twoActionPlugin()} api={pluginsApi()} />)
    const status = container.querySelector('.plugin-status.plugin-tone-ok')
    expect(status?.textContent).toBe('running (healthy)')
    expect(status?.querySelector('.plugin-dot')).toBeTruthy()
  })

  it('disables sibling item actions and group actions while an action runs (plugin-view.running)', async () => {
    let finish: () => void = () => undefined
    const invokeAction = vi.fn(
      () =>
        new Promise<undefined>((resolve) => {
          finish = () => resolve(undefined)
        }),
    )
    render(<PluginViewBody plugin={twoActionPlugin()} api={pluginsApi({ invokeAction })} />)

    const stop = screen.getByRole<HTMLButtonElement>('button', { name: 'Stop web' })
    const restart = screen.getByRole<HTMLButtonElement>('button', { name: 'Restart web' })
    const stopAll = screen.getByRole<HTMLButtonElement>('button', { name: 'Stop all app' })
    const startDb = screen.getByRole<HTMLButtonElement>('button', { name: 'Start db' })

    fireEvent.click(stop)
    expect(stop.disabled).toBe(true)
    expect(stop.getAttribute('aria-busy')).toBe('true')
    expect(restart.disabled).toBe(true)
    expect(stopAll.disabled).toBe(true)
    expect(startDb.disabled).toBe(false)

    await act(async () => finish())
    await waitFor(() => expect(stop.disabled).toBe(false))
    expect(restart.disabled).toBe(false)
    expect(stopAll.disabled).toBe(false)

    // Group action disables all items in its group as well.
    fireEvent.click(stopAll)
    expect(stopAll.disabled).toBe(true)
    expect(stopAll.getAttribute('aria-busy')).toBe('true')
    expect(stop.disabled).toBe(true)
    expect(startDb.disabled).toBe(true)
    await act(async () => finish())
  })

  it('shares running state and errors across mounted slots (plugin-view.shared)', async () => {
    let fail: (error: unknown) => void = () => undefined
    const invokeAction = vi.fn(
      () =>
        new Promise<undefined>((_, reject) => {
          fail = reject
        }),
    )
    const api = pluginsApi({ invokeAction })
    const plugin = twoActionPlugin()
    render(
      <>
        <div data-testid="slot-a">
          <PluginViewBody plugin={plugin} api={api} />
        </div>
        <div data-testid="slot-b">
          <PluginViewBody plugin={plugin} api={api} />
        </div>
      </>,
    )

    const slotA = within(screen.getByTestId('slot-a'))
    const slotB = within(screen.getByTestId('slot-b'))
    fireEvent.click(slotA.getByRole('button', { name: 'Stop web' }))

    expect(slotB.getByRole<HTMLButtonElement>('button', { name: 'Stop web' }).disabled).toBe(true)
    expect(
      slotB.getByRole<HTMLButtonElement>('button', { name: 'Stop web' }).getAttribute('aria-busy'),
    ).toBe('true')

    await act(async () =>
      fail({ nekodeAppError: true, code: 'adapter', message: 'Container busy' }),
    )
    expect(slotA.getByRole('alert').textContent).toBe('Container busy')
    expect(slotB.getByRole('alert').textContent).toBe('Container busy')
  })

  it('keeps an action running after unmount and shows its error on reopen (plugin-view.closed)', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    let fail: (error: unknown) => void = () => undefined
    const invokeAction = vi.fn(
      () =>
        new Promise<undefined>((_, reject) => {
          fail = reject
        }),
    )
    const api = pluginsApi({ invokeAction })
    const plugin = twoActionPlugin()
    const first = render(<PluginViewBody plugin={plugin} api={api} />)
    fireEvent.click(screen.getByRole('button', { name: 'Stop web' }))
    first.unmount()

    // Reopen while still running: busy indicator is preserved.
    const second = render(<PluginViewBody plugin={plugin} api={api} />)
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Stop web' }).disabled).toBe(true)
    second.unmount()

    // Action fails while closed; reopening within 10 s shows the error.
    await act(async () => fail({ nekodeAppError: true, code: 'adapter', message: 'Port in use' }))
    render(<PluginViewBody plugin={plugin} api={api} />)
    expect(screen.getByRole('alert').textContent).toBe('Port in use')

    await act(async () => {
      vi.advanceTimersByTime(ACTION_ERROR_MS)
    })
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('moves focus to the first action of the same item or else its group when a focused button disappears (plugin-view.focus)', () => {
    const initial = twoActionPlugin()
    const initialView = initial.view
    if (!initialView) throw new Error('expected initial view')
    const { rerender } = render(<PluginViewBody plugin={initial} api={pluginsApi()} />)
    const stop = screen.getByRole('button', { name: 'Stop web' })
    stop.focus()
    expect(document.activeElement).toBe(stop)

    // Stop disappears and Start appears on the same item.
    const stoppedView = {
      ...initialView,
      sections: [
        {
          ...initialView.sections[0],
          items: [
            {
              ...initialView.sections[0].items[0],
              status: { label: 'exited', tone: 'neutral' as const },
              actions: [{ id: 'start', label: 'Start', icon: 'play' as const }],
            },
            initialView.sections[0].items[1],
          ],
        },
      ],
    }
    const stopped: PluginInfo = { ...initial, view: stoppedView }
    rerender(<PluginViewBody plugin={stopped} api={pluginsApi()} />)
    const start = screen.getByRole('button', { name: 'Start web' })
    expect(document.activeElement).toBe(start)

    // Item loses all actions -> focus moves to the first action of its group.
    const noItemActions: PluginInfo = {
      ...stopped,
      view: {
        ...stoppedView,
        sections: [
          {
            ...stoppedView.sections[0],
            items: [
              {
                ...stoppedView.sections[0].items[0],
                actions: [],
              },
              stoppedView.sections[0].items[1],
            ],
          },
        ],
      },
    }
    rerender(<PluginViewBody plugin={noItemActions} api={pluginsApi()} />)
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Start all app' }))
  })

  it('announces action completion in a polite live region only where it was triggered (plugin-view.result)', async () => {
    const invokeAction = vi.fn().mockResolvedValue(undefined)
    const api = pluginsApi({ invokeAction })
    const plugin = twoActionPlugin()
    render(
      <>
        <div data-testid="slot-a">
          <PluginViewBody plugin={plugin} api={api} />
        </div>
        <div data-testid="slot-b">
          <PluginViewBody plugin={plugin} api={api} />
        </div>
      </>,
    )

    const slotA = within(screen.getByTestId('slot-a'))
    const slotB = within(screen.getByTestId('slot-b'))
    await act(async () => {
      fireEvent.click(slotA.getByRole('button', { name: 'Stop web' }))
    })
    expect(slotA.getByRole('status').textContent).toBe('Stop web finished.')
    expect(slotB.getByRole('status').textContent).toBe('')
  })

  it('clears the status announcement before a repeated identical result', async () => {
    let finish: () => void = () => undefined
    const invokeAction = vi.fn(
      () =>
        new Promise<undefined>((resolve) => {
          finish = () => resolve(undefined)
        }),
    )
    render(<PluginViewBody plugin={twoActionPlugin()} api={pluginsApi({ invokeAction })} />)
    const stop = screen.getByRole('button', { name: 'Stop web' })
    const status = screen.getByRole('status')

    fireEvent.click(stop)
    await act(async () => finish())
    expect(status.textContent).toBe('Stop web finished.')

    fireEvent.click(stop)
    await waitFor(() => expect(status.textContent).toBe(''))
    await act(async () => finish())
    expect(status.textContent).toBe('Stop web finished.')
  })

  it('renders Starting with an ellipsis when no view is published yet (plugin-view.starting)', () => {
    render(
      <PluginViewBody plugin={pluginInfo({ status: 'starting', view: null })} api={pluginsApi()} />,
    )
    expect(screen.getByRole('status').textContent).toBe('Starting…')
  })

  it('defines narrow-view stacking, wrapping group names and 40% left-panel cap in plugins.css (plugin-view.narrow, plugin-view.long-names, plugin-docker.left-panel)', () => {
    const css = readFileSync(resolve(__dirname, 'plugins.css'), 'utf8')
    expect(css).toContain('container-type: inline-size;')
    expect(css).toMatch(
      /@container\s*\(max-width:\s*24rem\)\s*\{[^}]*\.plugin-section-head \.plugin-actions\s*\{[^}]*flex-basis:\s*100%/s,
    )
    expect(css).not.toMatch(
      /@container\s*\(max-width:\s*24rem\)\s*\{\s*\.plugin-actions\s*\{[^}]*flex-basis:\s*100%/s,
    )
    expect(css).toMatch(/\.plugin-section-head h3\s*\{[^}]*overflow-wrap:\s*anywhere;/s)
    expect(css).not.toMatch(/\.plugin-section-head h3\s*\{[^}]*text-overflow:\s*ellipsis;/s)
    expect(css).toMatch(/\.plugin-slot-left-navigation\s*\{[^}]*max-height:\s*40%;/s)
  })
})
