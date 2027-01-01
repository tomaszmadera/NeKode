import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { Icon } from '../../lib/icons'
import { ConfirmDialog } from '../layout/ConfirmDialog'
import { SettingsShell } from './SettingsShell'

afterEach(cleanup)

it('switches the tab and close glyphs with Midnight without replacing the focused tab', () => {
  const shell = (midnight: boolean) => (
    <SettingsShell
      midnight={midnight}
      leading={null}
      title="Settings"
      pageLabel="Actions"
      closeLabel="Close settings"
      activeId="actions"
      keyboard="dialog"
      onSelect={vi.fn()}
      onClose={vi.fn()}
      items={[
        {
          id: 'actions',
          label: 'Actions',
          icon: Icon.run,
          tabDomId: 'actions-tab',
          panelDomId: 'actions-panel',
        },
      ]}
    >
      Actions
    </SettingsShell>
  )
  const view = render(shell(false))
  const tab = screen.getByRole('tab', { name: 'Actions' })
  tab.focus()
  expect(tab.querySelector('.lucide')).toBeTruthy()
  view.rerender(shell(true))
  expect(document.activeElement).toBe(tab)
  expect(tab.querySelector('svg[aria-hidden="true"] path')?.getAttribute('d')).toBe(
    'M6 4l14 8-14 8z',
  )
  expect(
    screen.getByRole('button', { name: 'Close settings' }).querySelector('path')?.getAttribute('d'),
  ).toBe('M5 5l14 14M19 5L5 19')
  view.rerender(shell(false))
  expect(tab.querySelector('.lucide')).toBeTruthy()
})

it('leaves Tab to a confirmation opened from a settings page', () => {
  render(
    <SettingsShell
      midnight={false}
      leading={null}
      title="Settings"
      pageLabel="Page"
      closeLabel="Close settings"
      items={[{ id: 'page', label: 'Page', icon: Icon.back, tabDomId: 'tab', panelDomId: 'panel' }]}
      activeId="page"
      onSelect={vi.fn()}
      onClose={vi.fn()}
      keyboard="dialog"
      error={null}
    >
      <ConfirmDialog
        title="Delete AI profile"
        body="Delete it?"
        confirmLabel="Delete"
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      />
    </SettingsShell>,
  )
  const cancel = screen.getByRole('button', { name: 'Cancel' })
  const confirm = screen.getByRole('button', { name: 'Delete' })
  expect(document.activeElement).toBe(cancel)
  fireEvent.keyDown(cancel, { key: 'Tab' })
  expect(document.activeElement).toBe(confirm)
  fireEvent.keyDown(confirm, { key: 'Tab' })
  expect(document.activeElement).toBe(cancel)
})
