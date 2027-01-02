import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import type { ThemeId } from '../../lib/theme'
import { ProjectChatStoresProvider } from '../../stores/ProjectChatStoresProvider'
import { createSettingsStore, SettingsStoreContext } from '../../stores/useSettingsStore'
import { createAppApiStub } from '../../test/app-api-stub'
import { TaskIconTheme } from '../kanban/TaskIcon'
import { ProjectTaskProgressButton } from './ProjectTaskProgressButton'
import { TaskProgressSlot } from './useTaskProgressPanel'

/** The board area without a task list and the scrim of an open left drawer, as App draws them. */
function addSurface(html: string): HTMLElement {
  const surface = document.createElement('div')
  surface.innerHTML = html
  document.body.append(surface)
  return surface
}

// Expected results: themes spec, rule 12, and task-progress-adapters spec, rule 37.

afterEach(cleanup)

async function openIn(theme: ThemeId) {
  const app = createAppApiStub()
  const store = createSettingsStore({ app, reportError: vi.fn() })
  // Only Midnight can be chosen now; the hidden themes keep their files and their behavior.
  store.setState({ theme })
  function Toolbar(): React.JSX.Element {
    const [slot, setSlot] = useState<HTMLElement | null>(null)
    return (
      <SettingsStoreContext.Provider value={store}>
        <TaskIconTheme>
          <div role="toolbar">
            <TaskProgressSlot.Provider value={slot}>
              <ProjectTaskProgressButton
                taskProgress={app.taskProgress}
                projectId="p1"
                bindingRevision={0}
                onRefresh={vi.fn()}
                onOpenFile={vi.fn()}
                onNotice={vi.fn()}
                onOpenSettings={vi.fn()}
              />
            </TaskProgressSlot.Provider>
          </div>
          <div ref={setSlot} data-testid="slot" />
        </TaskIconTheme>
      </SettingsStoreContext.Provider>
    )
  }
  render(<Toolbar />, { wrapper: ProjectChatStoresProvider })
  const button = screen.getByRole('button', { name: 'Task progress' })
  fireEvent.click(button)
  await act(async () => undefined)
  return { button, panel: screen.getByRole('region', { name: 'Task progress' }) }
}

it.each(['nekode-flat', 'nekode-float'] as const)(
  'stays at its button in %s and closes on an outside click',
  async (theme) => {
    const { button, panel } = await openIn(theme)
    expect(button.nextElementSibling).toBe(panel)
    expect(screen.getByTestId('slot').childElementCount).toBe(0)
    fireEvent.click(document.body)
    expect(button.getAttribute('aria-expanded')).toBe('false')
  },
)

it('stands in the slot below the toolbar in NeKode Midnight and stays open on an outside click', async () => {
  const { button, panel } = await openIn('nekode-midnight')
  expect(screen.getByTestId('slot').contains(panel)).toBe(true)
  fireEvent.click(document.body)
  expect(button.getAttribute('aria-expanded')).toBe('true')
})

it('leaves Escape to the open left drawer in NeKode Midnight', async () => {
  const { button } = await openIn('nekode-midnight')
  const drawer = addSurface('<button class="nk-left-drawer-overlay" aria-hidden="true"></button>')
  fireEvent.keyDown(document.body, { key: 'Escape' })
  expect(button.getAttribute('aria-expanded')).toBe('true')
  drawer.remove()
  fireEvent.keyDown(document.body, { key: 'Escape' })
  expect(button.getAttribute('aria-expanded')).toBe('false')
})

it.each(['nk-task-home', 'nk-task-state'])(
  'closes on Escape on a button of a project tab without a task list (%s)',
  async (area) => {
    const { button } = await openIn('nekode-midnight')
    const home = addSurface(`<section class="${area}"><button>Connect a tracker</button></section>`)
    const connect = home.querySelector('button') as HTMLButtonElement
    fireEvent.keyDown(connect, { key: 'Escape' })
    expect(button.getAttribute('aria-expanded')).toBe('false')
    home.remove()
  },
)
