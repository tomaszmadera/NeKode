import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import {
  PluginLeftNavigation,
  PluginRightPanel,
  PluginSummaryMark,
  PluginTabView,
  pluginSummaryTone,
  pluginTabState,
} from './PluginSlots'
import { resetPluginViewActionState } from './PluginView'
import { pluginInfo, pluginsApi } from './plugin-test-fixtures'

afterEach(() => {
  cleanup()
  resetPluginViewActionState()
})

describe('pluginTabState (spec rules 21, 23)', () => {
  const tab = pluginInfo({ displaySlots: ['tab'] })

  it('decides per project from global enablement and that project override', () => {
    const projectOn = {
      ...tab,
      enabled: false,
      status: 'disabled' as const,
      shown: false,
      projectEnablement: { p1: 'on' as const, p2: 'off' as const },
    }
    expect(pluginTabState(projectOn, 'p1')).toBe('shown')
    expect(pluginTabState(projectOn, 'p2')).toBe('closed')
    expect(pluginTabState(projectOn, 'p3')).toBe('closed')
    const projectOff = { ...tab, projectEnablement: { p2: 'off' as const } }
    expect(pluginTabState(projectOff, 'p1')).toBe('shown')
    expect(pluginTabState(projectOff, 'p2')).toBe('hidden')
  })

  it('closes outside the tab slot and for plugins that can never run', () => {
    expect(pluginTabState({ ...tab, displaySlots: ['titleBar'] }, 'p1')).toBe('closed')
    for (const status of ['invalid', 'incompatible', 'duplicate'] as const)
      expect(pluginTabState({ ...tab, status }, 'p1')).toBe('closed')
    // A crashed or failing plugin keeps its tab.
    expect(pluginTabState({ ...tab, status: 'crashed' }, 'p1')).toBe('shown')
  })
})

describe('pluginSummaryTone', () => {
  const editor = {
    id: 'note',
    label: 'Note',
    saveActionId: 'save',
    text: '',
    revision: 0,
  }
  const summary = {
    text: 'Docker 5/8',
    tone: 'warning' as const,
    tooltip: '1 unhealthy',
    short: '5/8 running',
  }

  it('ignores summary when the view has an editor and still uses status', () => {
    const withEditor = pluginInfo({
      view: { summary, sections: [], editor },
    })
    const withoutEditor = pluginInfo({
      view: { summary, sections: [] },
    })
    expect(pluginSummaryTone(withEditor)).toBe('neutral')
    expect(pluginSummaryTone(withoutEditor)).toBe('warning')
    expect(
      pluginSummaryTone(
        pluginInfo({
          status: 'error',
          view: { summary: { text: 'saved', tone: 'ok' }, sections: [], editor },
        }),
      ),
    ).toBe('error')

    const { rerender } = render(<PluginSummaryMark plugin={withEditor} />)
    expect(document.querySelector('.plugin-dot.plugin-tone-neutral')).toBeTruthy()
    expect(document.querySelector('.plugin-warning')).toBeNull()
    rerender(<PluginSummaryMark plugin={withoutEditor} />)
    expect(document.querySelector('.plugin-warning.plugin-tone-warning')).toBeTruthy()
  })
})

describe('PluginRightPanel (spec rule 21)', () => {
  it('shows an expanded, collapsible section per plugin displayed in the right panel', () => {
    const api = pluginsApi()
    const { container } = render(
      <PluginRightPanel
        api={api}
        plugins={[
          pluginInfo({ displaySlots: ['rightPanel'] }),
          pluginInfo({ id: 'title', name: 'Title', displaySlots: ['titleBar'] }),
          pluginInfo({ id: 'off', name: 'Off', enabled: false, displaySlots: ['rightPanel'] }),
        ]}
      />,
    )
    expect(
      container.querySelectorAll('.plugin-slot-right-panel .plugin-slot-section'),
    ).toHaveLength(1)
    const head = screen.getByRole('button', { name: 'Docker: Docker 1/2' })
    expect(head.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByRole('region', { name: 'app' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Stop web' }))
    expect(api.invokeAction).toHaveBeenCalledWith('docker', 'stop', 'c1')
    fireEvent.click(head)
    expect(head.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByRole('region', { name: 'app' })).toBeNull()
  })

  it('names the group header with the full section title', () => {
    render(
      <PluginRightPanel
        api={pluginsApi()}
        plugins={[pluginInfo({ displaySlots: ['rightPanel'] })]}
      />,
    )
    const heading = within(screen.getByRole('region', { name: 'app' })).getByRole('heading', {
      level: 3,
    })
    expect(heading.textContent).toBe('app')
    expect(heading.getAttribute('title')).toBe('app')
  })

  it('renders nothing without a right panel plugin', () => {
    const { container } = render(<PluginRightPanel api={pluginsApi()} plugins={[pluginInfo()]} />)
    expect(container.innerHTML).toBe('')
  })
})

describe('PluginLeftNavigation (spec rule 21)', () => {
  it('starts collapsed with name and summary, and expands to the sections', () => {
    const api = pluginsApi()
    render(
      <PluginLeftNavigation
        api={api}
        plugins={[pluginInfo({ displaySlots: ['leftNavigation'] })]}
      />,
    )
    const head = screen.getByRole('button', { name: 'Docker: Docker 1/2' })
    expect(head.getAttribute('aria-expanded')).toBe('false')
    expect(head.textContent).toContain('Docker')
    expect(head.textContent).toContain('Docker 1/2')
    expect(screen.queryByRole('region', { name: 'app' })).toBeNull()
    fireEvent.click(head)
    expect(screen.getByRole('region', { name: 'app' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Stop all app' }))
    expect(api.invokeAction).toHaveBeenCalledWith('docker', 'stop-all', 'project:app')
  })

  it('shows the status without a summary', () => {
    render(
      <PluginLeftNavigation
        api={pluginsApi()}
        plugins={[pluginInfo({ displaySlots: ['leftNavigation'], status: 'starting', view: null })]}
      />,
    )
    expect(screen.getByRole('button', { name: 'Docker: Starting' })).toBeTruthy()
  })

  it('shows warning mark, unhealthy count and short state in panel headers (plugin-docker.unhealthy, plugin-docker.window)', () => {
    const unhealthy = pluginInfo({
      displaySlots: ['leftNavigation', 'rightPanel'],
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
    render(
      <>
        <PluginRightPanel api={pluginsApi()} plugins={[unhealthy]} />
        <PluginLeftNavigation api={pluginsApi()} plugins={[unhealthy]} />
      </>,
    )
    const buttons = screen.getAllByRole('button', { name: 'Docker: 5/8 running (1 unhealthy)' })
    expect(buttons).toHaveLength(2)
    for (const button of buttons) {
      expect(button.querySelector('.plugin-warning')).toBeTruthy()
      expect(button.querySelector('.plugin-dot')).toBeNull()
      expect(button.textContent).toContain('5/8 running')
    }
  })
})

describe('PluginTabView (spec rule 21)', () => {
  it('shows the sections as plain text and invokes actions', () => {
    const api = pluginsApi()
    render(<PluginTabView api={api} plugin={pluginInfo({ displaySlots: ['tab'] })} />)
    const tab = screen.getByRole('region', { name: 'Docker' })
    expect(tab.textContent).toContain('<b>not html</b>')
    expect(tab.querySelector('b')).toBeNull()
    const section = within(tab).getByRole('region', { name: 'app' })
    fireEvent.click(within(section).getByRole('button', { name: 'Open http://localhost:8080' }))
    expect(api.openLink).toHaveBeenCalledWith('docker', 'http://localhost:8080')
  })
})
