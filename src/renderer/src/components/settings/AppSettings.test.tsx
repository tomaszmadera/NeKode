import { APP_STATE_KEY } from '@shared/ipc-contract'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_ACTION_BAR_LAYOUT } from '../../lib/action-bar-layout'
import { DEFAULT_ATTENTION_SETTINGS } from '../../lib/attention-settings'
import { DEFAULT_SSH_TILE_TEMPLATE } from '../../lib/ssh-tile-template'
import { DEFAULT_TERMINAL_FONT_FAMILIES, DEFAULT_TERMINAL_FONT_SIZE } from '../../lib/terminal-font'
import { TEST_ID } from '../../lib/test-ids'
import {
  CONTEXT_USAGE_VISIBLE_STORAGE_KEY,
  createSettingsStore,
  SESSION_GROUPS_STORAGE_KEY,
  SettingsStoreContext,
  settingsError,
} from '../../stores/useSettingsStore'
import { createAppApiStub } from '../../test/app-api-stub'
import { renderWithSettings } from '../../test/render-with-settings'
import { AppSettings } from './AppSettings'

afterEach(() => {
  cleanup()
  localStorage.removeItem(CONTEXT_USAGE_VISIBLE_STORAGE_KEY)
})

const SAVE_ERROR = 'Desktop dictation settings could not save. Try again.'

function desktopDictation(error: string | null) {
  return {
    setup: { supported: true, settings: { enabled: true, confirmed: true } },
    saving: false,
    configure: vi.fn(async () => true),
    control: {
      selected: true,
      busy: false,
      disabledReason: null,
      error,
      activate: vi.fn(),
    },
  }
}

function renderSettings(
  initialTab: 'general' | 'dictation' | 'update' | 'usage',
  usageEnabled = false,
) {
  const app = createAppApiStub()
  const settingsStore = createSettingsStore({ app, reportError: vi.fn() })
  // The same settings fixture the props supplied before the settings store.
  settingsStore.setState({
    theme: 'nekode-midnight',
    quickThemeSwitch: false,
    chatSwitchEnabled: false,
    attentionSettings: DEFAULT_ATTENTION_SETTINGS,
    terminalFontFamilies: DEFAULT_TERMINAL_FONT_FAMILIES,
    terminalFontSize: DEFAULT_TERMINAL_FONT_SIZE,
    terminalCtrlVPaste: true,
  })
  expect(settingsError(settingsStore.getState())).toBeNull()
  return render(
    <SettingsStoreContext.Provider value={settingsStore}>
      <AppSettings
        app={app}
        usageEnabled={usageEnabled}
        dictationApi={app.dictation}
        desktopDictation={desktopDictation(SAVE_ERROR)}
        initialTab={initialTab}
        onClose={vi.fn()}
      />
    </SettingsStoreContext.Provider>,
  )
}

it('redirects a stale Usage link to the module in Plugins when disabled', async () => {
  renderSettings('usage')
  expect(screen.queryByRole('tab', { name: 'Usage' })).toBeNull()
  expect(await screen.findByRole('switch', { name: 'Usage Quota' })).toBeTruthy()
})

it('opens Plugins from Usage when there are no available adapters', async () => {
  renderSettings('usage', true)
  expect(await screen.findByText('No usage adapters available.')).toBeTruthy()
  const add = screen.getByRole<HTMLButtonElement>('button', { name: 'Add source' })
  expect(add.disabled).toBe(true)
  fireEvent.click(screen.getByRole('button', { name: 'Adapters' }))
  fireEvent.click(screen.getByRole('button', { name: 'Open Plugins settings' }))
  expect(await screen.findByRole('heading', { name: 'Plugins' })).toBeTruthy()
})

it('keeps session context usage off by default and restores the beta setting on remount', () => {
  const firstView = renderSettings('general')
  const label = { name: 'Session context usage (beta)' }
  const toggle = screen.getByRole('switch', label)
  expect(toggle.getAttribute('aria-checked')).toBe('false')

  fireEvent.click(toggle)
  expect(toggle.getAttribute('aria-checked')).toBe('true')
  firstView.unmount()

  const secondView = renderSettings('general')
  const restoredToggle = screen.getByRole('switch', label)
  expect(restoredToggle.getAttribute('aria-checked')).toBe('true')
  fireEvent.click(restoredToggle)
  secondView.unmount()

  renderSettings('general')
  expect(screen.getByRole('switch', label).getAttribute('aria-checked')).toBe('false')
})

it('keeps the two Midnight appearance lists together in keyboard order', () => {
  renderSettings('general')
  const appearance = screen.getByRole('region', { name: 'Appearance' })
  expect([...appearance.querySelectorAll('select, [role="switch"]')]).toEqual([
    screen.getByLabelText('Theme'),
    screen.getByLabelText('Session groups'),
    within(appearance).getByRole('switch', { name: /Quick theme switcher/ }),
    within(appearance).getByRole('switch', { name: /Session context usage/ }),
  ])
})

it('offers Line and Box for session groups and restores the choice on remount', () => {
  const firstView = renderSettings('general')
  const list = screen.getByLabelText('Session groups') as HTMLSelectElement
  expect(Array.from(list.options, (option) => option.text)).toEqual(['Line', 'Box'])
  expect(list.value).toBe('line')
  fireEvent.change(list, { target: { value: 'box' } })
  expect(list.value).toBe('box')
  firstView.unmount()

  renderSettings('general')
  expect((screen.getByLabelText('Session groups') as HTMLSelectElement).value).toBe('box')
  localStorage.removeItem(SESSION_GROUPS_STORAGE_KEY)
})

describe('AppSettings SSH session tile format', () => {
  function renderGeneral() {
    const app = createAppApiStub()
    const settingsStore = createSettingsStore({ app, reportError: vi.fn() })
    render(
      <SettingsStoreContext.Provider value={settingsStore}>
        <AppSettings
          app={app}
          dictationApi={app.dictation}
          desktopDictation={desktopDictation(null)}
          initialTab="general"
          onClose={vi.fn()}
        />
      </SettingsStoreContext.Provider>,
    )
    return { app, settingsStore }
  }

  it('prefills the default and lists every placeholder in the legend', () => {
    renderGeneral()
    const field = screen.getByLabelText('SSH tile second line') as HTMLInputElement
    expect(field.value).toBe(DEFAULT_SSH_TILE_TEMPLATE)
    const legend = screen.getByTestId(TEST_ID.settingsSshTileTemplateLegend)
    for (const name of ['user', 'host', 'port', 'destination', 'folder', 'path', 'badge']) {
      expect(legend.textContent).toContain(`{${name}}`)
    }
  })

  it('rejects an unknown placeholder without saving, then saves a valid one with Enter', () => {
    const { app, settingsStore } = renderGeneral()
    const field = screen.getByTestId(TEST_ID.settingsSshTileTemplate)

    fireEvent.change(field, { target: { value: '{hostname}' } })
    fireEvent.click(screen.getByTestId(TEST_ID.settingsSshTileTemplateSave))
    expect(screen.getByTestId(TEST_ID.settingsSshTileTemplateError).textContent).toContain(
      'Unknown placeholder {hostname}',
    )
    expect(app.state.set).not.toHaveBeenCalledWith(
      APP_STATE_KEY.sshSessionTileTemplate,
      expect.anything(),
    )

    fireEvent.change(field, { target: { value: '{user}@{host} {path}' } })
    fireEvent.keyDown(field, { key: 'Enter' })
    expect(screen.queryByTestId(TEST_ID.settingsSshTileTemplateError)).toBeNull()
    expect(app.state.set).toHaveBeenCalledWith(
      APP_STATE_KEY.sshSessionTileTemplate,
      '{user}@{host} {path}',
    )
    expect(settingsStore.getState().sshTileTemplate).toBe('{user}@{host} {path}')
  })

  it('clears the Saved status when a failed save restores the previous value', async () => {
    const { app, settingsStore } = renderGeneral()
    vi.mocked(app.state.set).mockRejectedValueOnce(new Error('disk full'))
    const field = screen.getByTestId(TEST_ID.settingsSshTileTemplate) as HTMLInputElement

    fireEvent.change(field, { target: { value: '{host}' } })
    fireEvent.click(screen.getByTestId(TEST_ID.settingsSshTileTemplateSave))
    expect(screen.getByText('Saved')).toBeTruthy()

    await waitFor(() =>
      expect(settingsStore.getState().sshTileTemplate).toBe(DEFAULT_SSH_TILE_TEMPLATE),
    )
    expect(field.value).toBe(DEFAULT_SSH_TILE_TEMPLATE)
    expect(screen.queryByText('Saved')).toBeNull()
    expect(screen.getByRole('alert').textContent).toContain('Not saved.')
  })

  it('keeps the Saved status after a successful save of a trimmed value', async () => {
    const { app } = renderGeneral()
    const field = screen.getByTestId(TEST_ID.settingsSshTileTemplate) as HTMLInputElement

    fireEvent.change(field, { target: { value: '  {host}  ' } })
    fireEvent.click(screen.getByTestId(TEST_ID.settingsSshTileTemplateSave))
    await waitFor(() =>
      expect(app.state.set).toHaveBeenCalledWith(APP_STATE_KEY.sshSessionTileTemplate, '{host}'),
    )
    expect(field.value).toBe('{host}')
    expect(screen.getByText('Saved')).toBeTruthy()
  })

  it('restores the default and stores the empty value', () => {
    const { app, settingsStore } = renderGeneral()
    const field = screen.getByTestId(TEST_ID.settingsSshTileTemplate) as HTMLInputElement
    fireEvent.change(field, { target: { value: '{host}' } })
    fireEvent.click(screen.getByTestId(TEST_ID.settingsSshTileTemplateSave))

    fireEvent.click(screen.getByTestId(TEST_ID.settingsSshTileTemplateReset))
    expect(field.value).toBe(DEFAULT_SSH_TILE_TEMPLATE)
    expect(app.state.set).toHaveBeenLastCalledWith(APP_STATE_KEY.sshSessionTileTemplate, '')
    expect(settingsStore.getState().sshTileTemplate).toBe(DEFAULT_SSH_TILE_TEMPLATE)
  })
})

// Spec left-panel rules 33 and 35.
describe('AppSettings Git branches', () => {
  function renderBranches() {
    const app = createAppApiStub()
    const { settingsStore } = renderWithSettings(
      <AppSettings
        app={app}
        dictationApi={app.dictation}
        desktopDictation={desktopDictation(null)}
        initialTab="general"
        onClose={vi.fn()}
      />,
      { app },
    )
    return { app, settingsStore, field: screen.getByLabelText('Main branches') as HTMLInputElement }
  }
  const save = () => fireEvent.click(screen.getByTestId(TEST_ID.settingsMainBranchesSave))

  it('applies the list after Save and restores the first one', async () => {
    const { app, settingsStore, field } = renderBranches()
    expect(field.value).toBe('main, master, develop')
    fireEvent.change(field, { target: { value: 'trunk,Trunk' } })
    expect(settingsStore.getState().mainBranches).toBe('main, master, develop')
    fireEvent.keyDown(field, { key: 'Enter' })
    await screen.findByText('Saved')
    expect(app.state.set).toHaveBeenLastCalledWith('git.mainBranches', 'trunk, Trunk')
    expect(settingsStore.getState().mainBranches).toBe('trunk, Trunk')

    fireEvent.click(screen.getByTestId(TEST_ID.settingsMainBranchesReset))
    await screen.findByText('Default restored')
    expect(field.value).toBe('main, master, develop')

    fireEvent.change(field, { target: { value: 'trunk' } })
    save()
    await screen.findByText('Saved')
    fireEvent.change(field, { target: { value: ' ' } })
    save()
    await waitFor(() => expect(field.value).toBe('main, master, develop'))
    expect(app.state.set).toHaveBeenLastCalledWith('git.mainBranches', '')
    expect(settingsStore.getState().mainBranches).toBe('main, master, develop')
  })

  it('names an invalid branch, returns focus to the field and keeps the list', async () => {
    const { app, settingsStore, field } = renderBranches()
    fireEvent.change(field, { target: { value: 'main, feat/' } })
    const button = screen.getByTestId(TEST_ID.settingsMainBranchesSave)
    button.focus()
    fireEvent.click(button)
    expect((await screen.findByRole('alert')).textContent).toBe(
      '"feat/" is not a branch name. Enter full names separated with commas.',
    )
    expect(document.activeElement).toBe(field)
    expect(field.value).toBe('main, feat/')
    expect(app.state.set).not.toHaveBeenCalled()
    expect(settingsStore.getState().mainBranches).toBe('main, master, develop')
  })

  it('takes over a list loaded later, but not over an edit', () => {
    const { settingsStore, field } = renderBranches()
    act(() => settingsStore.setState({ mainBranches: 'trunk' }))
    expect(field.value).toBe('trunk')
    fireEvent.change(field, { target: { value: 'my edit' } })
    act(() => settingsStore.setState({ mainBranches: 'other' }))
    expect(field.value).toBe('my edit')
  })
})

// Spec left-panel rule 38.
it('lists the keys of the Projects and Sessions lists', () => {
  renderSettings('general')
  fireEvent.click(screen.getByTestId(TEST_ID.settingsShortcutsTab))
  const group = screen.getByRole('region', { name: 'Projects and Sessions lists' })
  for (const keys of ['Up / Down', 'Home / End', 'Delete', 'Right', 'Left']) {
    expect(within(group).getAllByText(keys).length).toBeGreaterThan(0)
  }
  expect(group.textContent).toContain('New session and File tree buttons')
})

it('lists the keys of the file tree', () => {
  renderSettings('general')
  fireEvent.click(screen.getByTestId(TEST_ID.settingsShortcutsTab))
  const group = screen.getByRole('region', { name: 'File tree' })
  for (const keys of ['Up / Down', 'Home / End', 'Right', 'Left', 'Shift+F10']) {
    expect(within(group).getAllByText(keys).length).toBeGreaterThan(0)
  }
})

describe('AppSettings action bar layout (spec action-bar-layout)', () => {
  function renderGeneral() {
    const app = createAppApiStub()
    const settingsStore = createSettingsStore({ app, reportError: vi.fn() })
    render(
      <SettingsStoreContext.Provider value={settingsStore}>
        <AppSettings
          app={app}
          dictationApi={app.dictation}
          desktopDictation={desktopDictation(null)}
          initialTab="general"
          onClose={vi.fn()}
        />
      </SettingsStoreContext.Provider>,
    )
    return { app, settingsStore }
  }

  it('prefills the default and lists every placeholder and the grouping syntax (AC7)', () => {
    renderGeneral()
    const field = screen.getByLabelText('Action bar layout') as HTMLInputElement
    expect(field.value).toBe(DEFAULT_ACTION_BAR_LAYOUT)
    const legend = screen.getByTestId(TEST_ID.settingsActionBarLayoutLegend)
    const names = ['newChat', 'handoff', 'resume', 'stop', 'continue', 'copy', 'paste']
    for (const name of [...names, 'actions', 'spacer']) {
      expect(legend.textContent).toContain(`{${name}}`)
    }
    expect(legend.textContent).toContain('Separates groups of buttons')
    expect(legend.textContent).toContain('Joins buttons into one group')
  })

  it('rejects an invalid layout without saving, then saves a valid one with Enter (AC4)', () => {
    const { app, settingsStore } = renderGeneral()
    const field = screen.getByTestId(TEST_ID.settingsActionBarLayout)

    fireEvent.change(field, { target: { value: '{stop} {stop}' } })
    fireEvent.click(screen.getByTestId(TEST_ID.settingsActionBarLayoutSave))
    expect(screen.getByTestId(TEST_ID.settingsActionBarLayoutError).textContent).toBe(
      '{stop} appears more than once.',
    )
    expect(app.state.set).not.toHaveBeenCalledWith(APP_STATE_KEY.actionBarLayout, expect.anything())

    fireEvent.change(field, { target: { value: '{stop}|{continue} {actions}' } })
    fireEvent.keyDown(field, { key: 'Enter' })
    expect(screen.queryByTestId(TEST_ID.settingsActionBarLayoutError)).toBeNull()
    expect(app.state.set).toHaveBeenCalledWith(
      APP_STATE_KEY.actionBarLayout,
      '{stop}|{continue} {actions}',
    )
    expect(settingsStore.getState().actionBarLayout).toBe('{stop}|{continue} {actions}')
    expect(screen.getByText('Saved')).toBeTruthy()
  })

  it('shows the warning for an invalid stored layout', () => {
    const { settingsStore } = renderGeneral()
    act(() => {
      settingsStore.setState({ actionBarLayoutError: 'The saved action bar layout is invalid.' })
    })
    expect(screen.getByTestId(TEST_ID.settingsActionBarLayoutError).textContent).toBe(
      'The saved action bar layout is invalid.',
    )
  })

  it('restores the default and stores the empty value (AC5)', () => {
    const { app, settingsStore } = renderGeneral()
    const field = screen.getByTestId(TEST_ID.settingsActionBarLayout) as HTMLInputElement
    fireEvent.change(field, { target: { value: '{actions}' } })
    fireEvent.click(screen.getByTestId(TEST_ID.settingsActionBarLayoutSave))

    fireEvent.click(screen.getByTestId(TEST_ID.settingsActionBarLayoutReset))
    expect(field.value).toBe(DEFAULT_ACTION_BAR_LAYOUT)
    expect(app.state.set).toHaveBeenLastCalledWith(APP_STATE_KEY.actionBarLayout, '')
    expect(settingsStore.getState().actionBarLayout).toBe(DEFAULT_ACTION_BAR_LAYOUT)
    expect(screen.getByText('Default restored')).toBeTruthy()
  })
})

describe('AppSettings dictation shortcut error', () => {
  it('opens the reusable Resume editor from the application settings navigation', async () => {
    renderSettings('general')
    fireEvent.click(screen.getByRole('tab', { name: 'Work record sources' }))
    expect(await screen.findByRole('heading', { name: 'Work record sources' })).toBeTruthy()
    expect(await screen.findByRole('button', { name: 'New source' })).not.toBeNull()
    expect(screen.getByLabelText('Test project')).not.toBeNull()
  })
  it('opens the Instructions tab with Start, Resume, Handoff, Continue and the Stop note', async () => {
    renderSettings('general')
    fireEvent.click(screen.getByTestId(TEST_ID.settingsInstructionsTab))

    expect(await screen.findByTestId(TEST_ID.instructionHandoffEditor)).not.toBeNull()
    expect(screen.getByTestId(TEST_ID.instructionContinueEditor)).not.toBeNull()
    expect(screen.getByTestId(TEST_ID.instructionStopNote).textContent).toContain(
      'Escape for OpenCode',
    )
    expect(screen.getByTestId(TEST_ID.instructionStartEditor)).not.toBeNull()
    expect(screen.getByTestId(TEST_ID.instructionResumeEditor)).not.toBeNull()
  })

  it('announces an OpenWhispr shortcut save error once on the Dictation tab', async () => {
    renderSettings('dictation')
    await screen.findByTestId('dictation-method-error')

    const alerts = screen
      .getAllByRole('alert')
      .filter((node) => node.textContent?.includes('could not save'))
    expect(alerts).toHaveLength(1)
    expect(alerts[0]?.getAttribute('data-testid')).toBe('dictation-method-error')
  })

  it('keeps the shortcut error in the settings footer on other tabs', () => {
    renderSettings('general')

    const alerts = screen
      .getAllByRole('alert')
      .filter((node) => node.textContent?.includes('could not save'))
    expect(alerts).toHaveLength(1)
    expect(screen.queryByTestId('dictation-method-error')).toBeNull()
  })

  it('does not offer a chat prompt display setting', () => {
    renderSettings('general')
    expect(screen.queryByRole('combobox', { name: 'Chat prompt' })).toBeNull()
  })
})

describe('AppSettings update tab (NEKODE-258)', () => {
  it('puts Update last, keeps the block off General, and shows it on the Update tab', async () => {
    renderSettings('general')
    expect(screen.queryByTestId(TEST_ID.appUpdate)).toBeNull()
    const tabs = screen.getAllByRole('tab')
    expect(tabs[tabs.length - 1]?.getAttribute('data-testid')).toBe(TEST_ID.settingsUpdateTab)
    fireEvent.click(screen.getByTestId(TEST_ID.settingsUpdateTab))
    expect(await screen.findByTestId(TEST_ID.appUpdate)).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Update' })).toBeTruthy()
  })

  it('opens directly on the Update tab when initialTab is update', async () => {
    renderSettings('update')
    expect(await screen.findByTestId(TEST_ID.appUpdate)).toBeTruthy()
    expect(screen.getByTestId(TEST_ID.settingsUpdateTab).getAttribute('aria-selected')).toBe('true')
  })
})
