import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { Icon } from '../../lib/icons'
import { ConfirmDialog } from '../layout/ConfirmDialog'
import { SettingsShell } from './SettingsShell'

afterEach(cleanup)

it('leaves Tab to a confirmation opened from a settings page', () => {
  render(
    <SettingsShell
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
