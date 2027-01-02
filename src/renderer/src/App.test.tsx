import type { PluginInfo, PluginsChangedEvent } from '@shared/contracts/plugins-contract'
import type {
  ActionControl,
  AgentProfile,
  AgentProfilesDocument,
  AppNotification,
  ChatInfo,
  KanbanBoard as KanbanBoardData,
  ProjectInfo,
  ResumeSourceDiscovery,
  TaskProgressChangedEvent,
  TaskProgressSnapshot,
} from '@shared/ipc-contract'
import {
  APP_STATE_KEY,
  type AppApi,
  emptyGitWorktree,
  projectHandoffDirKey,
  projectKanbanAdapterKey,
} from '@shared/ipc-contract'
import { AppError } from '@shared/ipc-error'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { StrictMode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { App, TEST_ID, testIdFor } from './App'
import { pluginInfo } from './components/plugins/plugin-test-fixtures'
import { DESKTOP_SHORTCUT_METHOD } from './components/settings/DictationSettings'
import { playAttentionChime } from './lib/chime'
import { TERMINAL_FONT_SIZE_STORAGE_KEY } from './lib/terminal-font'
import { TERMINAL_CTRL_V_PASTE_STORAGE_KEY } from './lib/terminal-paste'
import { QUICK_THEME_SWITCH_STORAGE_KEY, THEME_IDS, THEME_STORAGE_KEY } from './lib/theme'
import { createAppApiStub as appApiStub } from './test/app-api-stub'
import { restoreClipboard, stubClipboard } from './test/clipboard-stub'
import { resetMockFitAddons } from './test/fit-addon-mock'
import { kanbanBoardFixture } from './test/kanban-fixtures'
import { mockEditors, resetMockMonaco } from './test/monaco-mock'
import { openProjectHome } from './test/open-project-home'
import { emitShellPrompt } from './test/shell-prompt'
import { mockTerminalInstances, resetMockTerminals } from './test/xterm-mock'

// xterm.js needs a real canvas; mock it at the module boundary so App renders
// the chat workspace in jsdom (the wiring is asserted in ChatTerminal.test).
vi.mock('@xterm/xterm', () => import('./test/xterm-mock'))
vi.mock('@xterm/addon-fit', () => import('./test/fit-addon-mock'))
// Monaco needs a real editor host; its wiring is asserted in FilePreview.test.
vi.mock('./components/files/monaco-setup', () => import('./test/monaco-mock'))
// The chime is stubbed at its module boundary: App-level tests assert the
// attention-alert gating (call/no-call per toggle); the real Web Audio guard
// behavior is covered in chime.test.ts.
vi.mock('./lib/chime', () => ({ playAttentionChime: vi.fn() }))

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((yes) => {
    resolve = yes
  })
  return { promise, resolve }
}

function createAppApiStub(): AppApi {
  // Divergences from the shared factory: this file's stub resolves projects.add
  // and chats.create with its Demo fixtures, offers both detected shells and
  // echoes the handoff-availability input items as available.
  const stub = appApiStub()
  return {
    ...stub,
    projects: {
      ...stub.projects,
      add: vi.fn().mockResolvedValue({
        id: 'p1',
        name: 'Demo',
        path: 'D:/code/demo',
        runtimeLabel: 'Node',
      }),
    },
    chats: {
      ...stub.chats,
      create: vi.fn().mockResolvedValue({ id: 't1', projectId: 'p1', name: 'Demo chat' }),
    },
    terminals: {
      ...stub.terminals,
      // Shell tab detection (spec project-shell-selection): the Project
      // Settings modal opens on the Shell tab and runs one detection.
      shellDetect: vi.fn().mockResolvedValue([
        { id: 'default', label: 'PowerShell' },
        { id: 'wsl:Ubuntu-24.04', label: 'WSL: Ubuntu-24.04' },
      ]),
      shellAddCustom: vi.fn().mockResolvedValue({ id: 'custom:D:\\sh.exe', label: 'sh.exe' }),
    },
    kanban: {
      ...stub.kanban,
    },
  }
}
function getByTestIdString(testId: string): HTMLElement {
  const element = screen.getByTestId(testId)
  expect(element).toBeTruthy()
  return element
}

function bottomCreateIds(app: AppApi): string[] {
  return vi
    .mocked(app.terminals.create)
    .mock.calls.map(([id]) => id)
    .filter((id) => id.startsWith('bottom:'))
}

function bottomRegion(): HTMLElement {
  return getByTestIdString(TEST_ID.bottomRegion)
}

function firePointer(
  element: Element,
  type: 'pointerdown' | 'pointermove' | 'pointerup',
  coordinates: { clientX?: number; clientY?: number } = {},
): void {
  act(() => {
    element.dispatchEvent(
      new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        isPrimary: true,
        button: 0,
        pointerId: 1,
        ...coordinates,
      }),
    )
  })
}

const projectA: ProjectInfo = {
  id: 'p1',
  name: 'Demo',
  path: 'D:/code/demo',
  runtimeLabel: 'Node 24',
}
const projectNoRuntime: ProjectInfo = {
  id: 'p2',
  name: 'Plain',
  path: 'D:/code/plain',
  runtimeLabel: null,
}
const chatOne: ChatInfo = { id: 't1', projectId: 'p1', name: 'First chat' }
const chatTwo: ChatInfo = { id: 't2', projectId: 'p1', name: 'Second chat' }
const chatOtherProject: ChatInfo = { id: 'u1', projectId: 'p2', name: 'Other project chat' }
const codexProfile: AgentProfile = {
  id: 'prof-1',
  name: 'Codex',
  executable: 'codex.exe',
  args: ['{prompt}'],
}
const claudeProfile: AgentProfile = {
  id: 'prof-2',
  name: 'Claude',
  executable: 'claude.exe',
  args: ['--print', '{prompt}'],
}
const buildAction: ActionControl = {
  id: 'a1',
  source: 'database',
  scope: 'project',
  projectId: 'p1',
  title: 'Build',
  icon: null,
  group: null,
  command: 'pnpm build',
  cwd: null,
  runMode: 'background',
  confirm: false,
  sortOrder: 0,
}

describe('app settings and themes', () => {
  beforeEach(() => {
    resetMockTerminals()
    resetMockFitAddons()
    localStorage.clear()
  })

  it('toggles the mascot independently of App Settings and restores its saved visibility', () => {
    const app = createAppApiStub()
    const view = render(<App app={app} />)
    const toggle = screen.getByRole('button', { name: 'Hide mascot', pressed: true })
    expect(screen.getByTestId(TEST_ID.panelMascot)).toBeTruthy()
    fireEvent.click(toggle)
    expect(screen.queryByTestId(TEST_ID.panelMascot)).toBeNull()
    expect(screen.getByRole('button', { name: 'Show mascot', pressed: false })).toBe(toggle)
    expect(screen.queryByRole('dialog', { name: 'App Settings' })).toBeNull()

    view.unmount()
    const restored = render(<App app={app} />)
    expect(screen.queryByTestId(TEST_ID.panelMascot)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Show mascot', pressed: false }))
    expect(screen.getByTestId(TEST_ID.panelMascot)).toBeTruthy()
    restored.unmount()

    render(<App app={app} />)
    expect(screen.getByRole('button', { name: 'Hide mascot', pressed: true })).toBeTruthy()
    expect(screen.getByTestId(TEST_ID.panelMascot)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'App settings' }))
    expect(screen.getByRole('dialog', { name: 'App Settings' })).toBeTruthy()
  })

  it('hides the usage quota button until the global switch is on, then shows it after toggling', async () => {
    const app = createAppApiStub()
    render(<App app={app} />)
    await waitFor(() => expect(app.usage.getEnabled).toHaveBeenCalled())
    expect(screen.queryByRole('button', { name: /^Usage quota/ })).toBeNull()
    expect(app.usage.read).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'App settings' }))
    expect(screen.queryByRole('tab', { name: 'Usage' })).toBeNull()
    fireEvent.click(screen.getByRole('tab', { name: 'Plugins' }))
    const toggle = await screen.findByRole('switch', { name: 'Usage Quota' })
    expect(toggle.getAttribute('aria-checked')).toBe('false')
    vi.mocked(app.usage.setEnabled).mockImplementation(async (next) => next)
    vi.mocked(app.usage.setEnabled).mockRejectedValueOnce(new Error('Cannot save switch'))
    fireEvent.click(toggle)
    expect(await screen.findByText(/Cannot save switch/)).toBeTruthy()
    expect(toggle.getAttribute('aria-checked')).toBe('false')
    fireEvent.click(toggle)
    await waitFor(() => expect(app.usage.setEnabled).toHaveBeenCalledWith(true))
    expect(await screen.findByRole('button', { name: /^Usage quota/ })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Configure' }))
    expect(screen.getByRole('tab', { name: 'Usage', selected: true })).toBeTruthy()
    fireEvent.click(screen.getByRole('tab', { name: 'Plugins' }))
    fireEvent.click(screen.getByRole('switch', { name: 'Usage Quota' }))
    await waitFor(() => expect(screen.queryByRole('tab', { name: 'Usage' })).toBeNull())
    expect(screen.queryByRole('button', { name: /^Usage quota/ })).toBeNull()
  })

  it('opens the global AI profiles library without a project', async () => {
    const app = createAppApiStub()
    render(<App app={app} />)
    fireEvent.click(screen.getByRole('button', { name: 'App settings' }))
    fireEvent.click(screen.getByRole('tab', { name: 'AI profiles' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Add AI profile' }))
    expect(screen.getByLabelText('Command')).toBeTruthy()
    expect(app.agentProfiles.libraryGet).toHaveBeenCalledOnce()
    expect(app.agentProfiles.selectionGet).not.toHaveBeenCalled()
  })

  it('returns from Manage AI profiles with the project draft and refreshed definitions intact', async () => {
    const app = createAppApiStub()
    const profile = { id: 'a', name: 'Alpha', executable: 'alpha', args: ['{prompt}'] }
    vi.mocked(app.projects.list).mockResolvedValue([projectA])
    vi.mocked(app.agentProfiles.libraryGet).mockResolvedValue({ version: 1, profiles: [profile] })
    render(<App app={app} />)
    fireEvent.contextMenu(await screen.findByTestId(testIdFor.projectRow('p1')))
    fireEvent.click(await screen.findByRole('menuitem', { name: /^Project Settings$/ }))
    fireEvent.click(screen.getByRole('tab', { name: 'AI profiles' }))
    fireEvent.click(await screen.findByRole('checkbox', { name: /Enable Alpha/ }))
    fireEvent.change(screen.getByRole('combobox', { name: 'Default task profile' }), {
      target: { value: 'a' },
    })
    const manage = screen.getByRole('button', { name: 'Manage AI profiles' })
    manage.focus()
    fireEvent.click(manage)
    const global = await screen.findByRole('dialog', { name: 'App Settings' })
    expect(
      within(global).getByRole('tab', { name: 'AI profiles' }).getAttribute('aria-selected'),
    ).toBe('true')
    expect(screen.queryByRole('dialog', { name: 'Project Settings' })).toBeNull()
    await within(global).findByRole('button', { name: 'Edit Alpha' })
    vi.mocked(app.agentProfiles.libraryGet).mockResolvedValue({
      version: 1,
      profiles: [
        { ...profile, name: 'Edited' },
        { ...profile, id: 'copy', name: 'Copy' },
      ],
    })
    fireEvent.keyDown(within(global).getByRole('button', { name: 'Close app settings' }), {
      key: 'Escape',
    })
    const project = await screen.findByRole('dialog', { name: 'Project Settings' })
    expect(document.activeElement).toBe(manage)
    expect(
      (
        (await within(project).findByRole('checkbox', {
          name: /Enable Edited/,
        })) as HTMLInputElement
      ).checked,
    ).toBe(true)
    expect(
      (within(project).getByRole('checkbox', { name: /Enable Copy/ }) as HTMLInputElement).checked,
    ).toBe(false)
    expect(
      (
        within(project).getByRole('combobox', {
          name: 'Default task profile',
        }) as HTMLSelectElement
      ).value,
    ).toBe('a')
    expect(app.agentProfiles.selectionGet).toHaveBeenCalledOnce()
    expect(app.agentProfiles.selectionSet).not.toHaveBeenCalled()
    expect(app.chats.createWithAgent).not.toHaveBeenCalled()
  })

  it('opens desktop setup without dispatch and wires confirmed activation through the chat prompt', async () => {
    const app = createAppApiStub()
    vi.mocked(app.projects.list).mockResolvedValue([projectA])
    vi.mocked(app.chats.list).mockResolvedValue([chatOne])
    vi.mocked(app.state.get).mockImplementation(async (key) =>
      key === APP_STATE_KEY.selectedProjectId
        ? 'p1'
        : key === APP_STATE_KEY.selectedChatId
          ? 't1'
          : null,
    )
    render(<App app={app} />)
    fireEvent.click(screen.getByRole('button', { name: 'App settings' }))
    expect(app.dictation.dictionaryList).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('tab', { name: 'Dictation' }))
    // Observe the lazy load before the dictionary's separate project-picker
    // hydration can trigger its existing second global read.
    expect(app.dictation.dictionaryList).toHaveBeenCalledOnce()
    await screen.findByRole('heading', { name: 'Dictionary (OpenWhispr)' })
    // Select/confirm are journey setup only; the gating itself is asserted in
    // DesktopDictationSettings.test.tsx and useDesktopDictation.test.tsx.
    fireEvent.change(await screen.findByTestId('dictation-provider-select'), {
      target: { value: DESKTOP_SHORTCUT_METHOD },
    })
    await act(async () => {})
    fireEvent.click(screen.getByRole('checkbox', { name: /I confirm/ }))
    await act(async () => {})
    fireEvent.click(screen.getByRole('button', { name: 'Close app settings' }))
    vi.mocked(app.dictation.desktopActivate).mockImplementation(async () => {
      const terminal = mockTerminalInstances[0]
      expect(terminal).toBeDefined()
      expect(document.activeElement).toBe(terminal?.textarea)
    })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Dictation' }))
    })
    expect(app.dictation.desktopActivate).toHaveBeenCalledOnce()
    expect(app.terminals.write).not.toHaveBeenCalled()
    expect(app.dictation.start).not.toHaveBeenCalled()
    // The workspace dictation controller subscribes to results passively;
    // the desktop shortcut path must never start an in-app take.
    expect(app.dictation.audio).not.toHaveBeenCalled()
  })
  it('hydrates project and chat selection without writing defaults, then persists explicit selections immediately', async () => {
    const app = createAppApiStub()
    let resolveChats: (chats: ChatInfo[]) => void = () => undefined
    vi.mocked(app.projects.list).mockResolvedValue([projectA, projectNoRuntime])
    vi.mocked(app.chats.list).mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveChats = resolve
        }),
    )
    vi.mocked(app.state.get).mockImplementation(async (key) =>
      key === APP_STATE_KEY.selectedProjectId
        ? 'p1'
        : key === APP_STATE_KEY.selectedChatId
          ? 't1'
          : null,
    )
    render(<App app={app} />)
    await waitFor(() => expect(app.chats.list).toHaveBeenCalledWith('p1'))
    const selectionWrites = () =>
      vi
        .mocked(app.state.set)
        .mock.calls.filter(
          ([key]) =>
            key === APP_STATE_KEY.selectedProjectId || key === APP_STATE_KEY.selectedChatId,
        )
    expect(selectionWrites()).toEqual([])
    expect(screen.queryByTestId(TEST_ID.startNewChatState)).toBeNull()
    await act(async () => {
      resolveChats([chatOne, chatTwo])
    })
    expect(screen.getByTestId(testIdFor.chatRow('t1')).getAttribute('data-selected')).toBe('true')
    expect(selectionWrites()).toEqual([])

    fireEvent.click(screen.getByTestId(testIdFor.chatRow('t2')))
    expect(selectionWrites()).toEqual([
      [APP_STATE_KEY.selectedProjectId, 'p1'],
      [APP_STATE_KEY.selectedChatId, 't2'],
    ])
    openProjectHome(screen.getByTestId(testIdFor.projectSelect('p2')))
    expect(selectionWrites().slice(-2)).toEqual([
      [APP_STATE_KEY.selectedProjectId, 'p2'],
      [APP_STATE_KEY.selectedChatId, ''],
    ])
  })

  it('shows project names in their own case and icons, whatever the removed settings stored', async () => {
    const app = createAppApiStub()
    vi.mocked(app.projects.list).mockResolvedValue([projectA])
    const removed: Record<string, string> = {
      'projects.namesUppercase': '1',
      'projects.showIcons': '0',
    }
    vi.mocked(app.state.get).mockImplementation(async (key) => removed[key] ?? null)
    render(<App app={app} />)
    const name = await screen.findByTestId(testIdFor.projectSelect('p1'))
    expect(name.querySelector('span.truncate')?.textContent).toBe('Demo')
    expect(screen.getByTestId(testIdFor.projectAvatar('p1'))).toBeTruthy()
    expect(vi.mocked(app.state.get).mock.calls.map(([key]) => key)).not.toContain(
      'projects.namesUppercase',
    )
    expect(vi.mocked(app.state.get).mock.calls.map(([key]) => key)).not.toContain(
      'projects.showIcons',
    )
    fireEvent.click(screen.getByRole('button', { name: 'App settings' }))
    expect(screen.getByLabelText('Session groups')).toBeTruthy()
    expect(screen.queryByText('Uppercase project names in the tree')).toBeNull()
    expect(screen.queryByText('Project icons')).toBeNull()
  })

  it('closes the app settings dialog on a backdrop mouse down', () => {
    const app = createAppApiStub()
    render(<App app={app} />)
    fireEvent.click(screen.getByTestId(TEST_ID.appSettingsButton))
    const dialog = screen.getByRole('dialog', { name: 'App Settings' })
    // A mouse down inside the dialog never closes it; the dimmed backdrop does.
    fireEvent.mouseDown(dialog)
    expect(screen.getByRole('dialog', { name: 'App Settings' })).toBeTruthy()
    fireEvent.mouseDown(dialog.parentElement as HTMLElement)
    expect(screen.queryByRole('dialog', { name: 'App Settings' })).toBeNull()
  })

  afterEach(() => {
    cleanup()
    localStorage.clear()
    vi.restoreAllMocks()
    delete document.documentElement.dataset.theme
  })

  it('opens app settings without a project and shows the theme picker with one theme', () => {
    const app = createAppApiStub()
    const view = render(<App app={app} />)
    const opener = screen.getByTestId(TEST_ID.appSettingsButton)
    opener.focus()
    fireEvent.click(opener)
    const dialog = screen.getByRole('dialog', { name: 'App Settings' })
    const select = within(dialog).getByRole('combobox', { name: 'Theme' })
    expect(document.activeElement).toBe(select)
    // The picker stays visible and enabled with a single theme, so the user
    // knows that NeKode supports themes (user decision 2026-12-26).
    expect((select as HTMLSelectElement).value).toBe('nekode-midnight')
    expect((select as HTMLSelectElement).disabled).toBe(false)
    expect(
      within(select)
        .getAllByRole('option')
        .map((option) => option.textContent),
    ).toEqual(['NeKode Midnight'])
    expect(document.documentElement.dataset.theme).toBe('nekode-midnight')
    const close = within(dialog).getByRole('button', { name: 'Close app settings' })
    close.focus()
    fireEvent.keyDown(close, { key: 'Tab', shiftKey: true })
    expect(document.activeElement).toBe(
      within(dialog).getByTestId(TEST_ID.settingsAttentionActiveChime),
    )
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: 'Tab' })
    expect(document.activeElement).toBe(close)
    fireEvent.keyDown(close, { key: 'Tab' })
    expect(document.activeElement).toBe(within(dialog).getByRole('tab', { name: 'General' }))
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(within(dialog).getByRole('tab', { name: 'Fonts' }))
    expect(within(dialog).getByRole('tabpanel').getAttribute('aria-labelledby')).toBe(
      'settings-tab-fonts',
    )
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: 'ArrowUp' })
    expect(document.activeElement).toBe(within(dialog).getByRole('tab', { name: 'General' }))
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: 'App Settings' })).toBeNull()
    expect(document.activeElement).toBe(opener)
    view.unmount()
    render(<App app={app} />)
    expect(document.documentElement.dataset.theme).toBe('nekode-midnight')
    fireEvent.click(screen.getByRole('button', { name: 'App settings' }))
    const restored = screen.getByRole('combobox', { name: 'Theme' })
    expect((restored as HTMLSelectElement).value).toBe('nekode-midnight')
    fireEvent.click(screen.getByRole('button', { name: 'Close app settings' }))
    expect(screen.queryByRole('dialog', { name: 'App Settings' })).toBeNull()
  })

  it.each(['nekode-flat', 'nekode-float'])(
    'renders the default theme for the hidden theme %s and keeps the saved choice',
    (stored) => {
      localStorage.setItem(THEME_STORAGE_KEY, stored)
      render(<App app={createAppApiStub()} />)
      expect(document.documentElement.dataset.theme).toBe('nekode-midnight')
      expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe(stored)
    },
  )

  it('floating theme keeps the title bar, detaches the left panel and keeps the status bar', async () => {
    // jsdom computes no Tailwind styles (no layout, paint or cascade), so the
    // floating-shell detach (user decision 2026-10-04) is visible only through
    // the class hook the left-panel slot sets when the theme is floating
    // (LeftPanelTrack.tsx: the detached frame vs the window-edge border).
    // The attached shell belongs to the hidden NeKode Flat; its panel frame is
    // covered in LeftPanelTrack.test.tsx.
    const app = createAppApiStub()
    vi.mocked(app.projects.list).mockResolvedValue([projectA])
    render(<App app={app} />)
    expect(document.documentElement.dataset.theme).toBe('nekode-midnight')
    // The title bar stays (the app name top-left beside the Windows caption
    // buttons) and the left panel floats detached in its own framed slot. The
    // status bar stays in every theme.
    expect(screen.getByTestId(TEST_ID.titleBar)).toBeTruthy()
    expect(screen.getByTestId(TEST_ID.statusBar)).toBeTruthy()
    expect(screen.getByTestId(TEST_ID.leftNav).className).toContain('rounded-[10px]')
    expect(screen.getByTestId(TEST_ID.leftNav).className).not.toContain('border-r')
    openProjectHome(await screen.findByTestId(testIdFor.projectSelect('p1')))
    // Floating drops the hairline under the tab strip that attached keeps.
    expect(screen.getByTestId(TEST_ID.tabStrip).className).toContain('bg-app')
    expect(screen.getByTestId(TEST_ID.tabStrip).className).not.toContain('border-b border-edge')
    // Structure (user decision 2026-10-04): the tab strip stays outside the
    // rounded content frame but attached to its top - the frame is the tab
    // strip's next sibling and carries the center surface.
    const tabStrip = screen.getByTestId(TEST_ID.tabStrip)
    expect(tabStrip.nextElementSibling?.contains(screen.getByTestId(TEST_ID.centerSurface))).toBe(
      true,
    )
  })

  it('toggles quick theme switcher from app settings and keeps the saved choice on a click', () => {
    localStorage.setItem(THEME_STORAGE_KEY, 'nekode-flat')
    const app = createAppApiStub()
    render(<App app={app} />)

    // Initially switcher is not visible in status bar
    expect(screen.queryByTestId(TEST_ID.statusThemeSwitcher)).toBeNull()

    // Open App Settings
    fireEvent.click(screen.getByTestId(TEST_ID.appSettingsButton))
    const dialog = screen.getByRole('dialog', { name: 'App Settings' })
    const toggle = within(dialog).getByTestId(TEST_ID.settingsQuickThemeSwitch)
    expect(toggle.getAttribute('aria-checked')).toBe('false')

    // Check the toggle
    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-checked')).toBe('true')
    expect(localStorage.getItem(QUICK_THEME_SWITCH_STORAGE_KEY)).toBe('1')

    // Close App Settings
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close app settings' }))

    // The switcher names the only theme and does not promise another one
    const switcher = screen.getByTestId(TEST_ID.statusThemeSwitcher)
    expect(switcher.textContent).toContain('NeKode Midnight')
    expect(switcher.title).toBe('Current theme: NeKode Midnight (no other themes yet)')

    // A click has nothing to switch to, so it must not overwrite the choice of a hidden theme
    fireEvent.click(switcher)
    expect(document.documentElement.dataset.theme).toBe('nekode-midnight')
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('nekode-flat')
  })

  it('restores quick theme switcher setting from localStorage on load', () => {
    localStorage.setItem(QUICK_THEME_SWITCH_STORAGE_KEY, '1')
    render(<App app={createAppApiStub()} />)
    const switcher = screen.getByTestId(TEST_ID.statusThemeSwitcher)
    expect(switcher).toBeTruthy()
    expect(switcher.textContent).toContain('NeKode Midnight')
  })

  it('opens the Update tab from the version text (NEKODE-258)', () => {
    render(<App app={createAppApiStub()} />)
    fireEvent.click(screen.getByTestId(TEST_ID.panelAppVersion))
    expect(screen.getByRole('dialog', { name: 'App Settings' })).toBeTruthy()
    expect(screen.getByTestId(TEST_ID.appUpdate)).toBeTruthy()
    expect(screen.getByTestId(TEST_ID.settingsUpdateTab).getAttribute('aria-selected')).toBe('true')
    fireEvent.click(screen.getByRole('button', { name: 'Close app settings' }))
    fireEvent.click(screen.getByRole('button', { name: 'App settings' }))
    expect(screen.queryByTestId(TEST_ID.appUpdate)).toBeNull()
    expect(screen.getByTestId(TEST_ID.settingsGeneralTab).getAttribute('aria-selected')).toBe(
      'true',
    )
  })

  it('Shortcuts tab documents the global and terminal chords, General keeps the controls', () => {
    // One named table of the documented chords (global + terminal). The
    // production doc rows (AppSettings.tsx SHORTCUT_SECTIONS) are free text
    // and the live chords are registered separately (App.tsx keydown chords,
    // terminal key handling): no single source of truth compares the handler
    // registrations against these strings today (recorded source design:
    // chords registry). Until that registry exists, this table is the test's
    // one expectation for the documented chord surface; the prose descriptions
    // are deliberately not pinned (no handler comparison guards them).
    const DOCUMENTED_SHORTCUT_CHORDS = {
      global: ['Ctrl+N', 'Ctrl+Tab', 'Ctrl+Shift+Tab', 'Ctrl+`', 'Ctrl+B', 'Ctrl+Alt+B'],
      terminal: ['Ctrl+C', 'Ctrl+V / Ctrl+Shift+V', 'Ctrl+D', 'Ctrl+U'],
    } as const

    render(<App app={createAppApiStub()} />)
    fireEvent.click(screen.getByRole('button', { name: 'App settings' }))
    const dialog = screen.getByRole('dialog', { name: 'App Settings' })

    // General is the initial tab and keeps the live controls.
    expect(
      within(dialog).getByTestId(TEST_ID.settingsGeneralTab).getAttribute('aria-selected'),
    ).toBe('true')
    expect(within(dialog).getByRole('combobox', { name: 'Theme' })).toBeTruthy()

    fireEvent.click(within(dialog).getByTestId(TEST_ID.settingsShortcutsTab))
    const table = within(dialog).getByTestId(TEST_ID.settingsShortcutsTable)
    for (const chords of Object.values(DOCUMENTED_SHORTCUT_CHORDS)) {
      for (const chord of chords) {
        expect(table.textContent).toContain(chord)
      }
    }
    // The live controls stay on General only.
    expect(within(table).queryByRole('combobox', { name: 'Theme' })).toBeNull()
    expect(table.getAttribute('aria-hidden')).toBeNull()

    fireEvent.click(within(dialog).getByTestId(TEST_ID.settingsGeneralTab))
    expect(
      within(dialog).getByTestId(TEST_ID.settingsGeneralTab).getAttribute('aria-selected'),
    ).toBe('true')
    expect(within(dialog).queryByTestId(TEST_ID.settingsShortcutsTable)).toBeNull()
    expect(within(dialog).getByRole('combobox', { name: 'Theme' })).toBeTruthy()
  })

  it.each([
    {
      scenario: 'shows a storage error when saving the theme fails',
      phase: 'save' as const,
      expectedNotice: 'Failed to save the theme.',
    },
    {
      scenario: 'shows a read error while keeping the default theme usable',
      phase: 'load' as const,
      expectedNotice: 'Failed to load the saved theme.',
    },
  ])('$scenario', ({ phase, expectedNotice }) => {
    if (phase === 'load') {
      vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
        throw new Error('Storage unavailable')
      })
    }
    render(<App app={createAppApiStub()} />)
    fireEvent.click(screen.getByRole('button', { name: 'App settings' }))
    if (phase === 'save') {
      vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
        throw new Error('Storage unavailable')
      })
      fireEvent.change(screen.getByRole('combobox', { name: 'Theme' }), {
        target: { value: 'nekode-midnight' },
      })
    }
    const dialog = screen.getByRole('dialog', { name: 'App Settings' })
    expect(within(dialog).getByRole('alert').textContent).toBe(expectedNotice)
    expect(document.documentElement.dataset.theme).toBe('nekode-midnight')
  })

  /** Font sizes of every mounted terminal. */
  function aliveFontSizeOptions(): number[] {
    return mockTerminalInstances.map(
      (terminal) => (terminal.options as { fontSize: number }).fontSize,
    )
  }

  it('persists the action visibility toggle, applies it live, and still delivers hidden Handoff paste', async () => {
    const app = createAppApiStub()
    await renderTwoChats(app)
    fireEvent.keyDown(window, { code: 'Backquote', ctrlKey: true, bubbles: true, cancelable: true })
    await waitFor(() => expect(app.terminals.create).toHaveBeenCalledTimes(2))
    const terminals = [...mockTerminalInstances]
    const toggle = () => screen.getByRole('switch', { name: 'Show Dictation and Send buttons' })
    const openSettings = () => fireEvent.click(screen.getByRole('button', { name: 'App settings' }))
    const closeSettings = () =>
      fireEvent.click(screen.getByRole('button', { name: 'Close app settings' }))
    expect(screen.getAllByTestId(TEST_ID.terminalPromptSend)).toHaveLength(1)
    openSettings()
    expect(toggle().getAttribute('aria-checked')).toBe('true')
    fireEvent.click(toggle())
    closeSettings()
    expect(screen.queryByTestId(TEST_ID.terminalPromptSend)).toBeNull()
    expect(screen.queryByTestId(TEST_ID.terminalPromptDictation)).toBeNull()
    expect(screen.queryByRole('textbox', { name: 'Terminal input' })).toBeNull()
    await waitFor(() =>
      expect((screen.getByRole('button', { name: 'Handoff' }) as HTMLButtonElement).disabled).toBe(
        false,
      ),
    )
    fireEvent.click(screen.getByRole('button', { name: 'Handoff' }))
    await waitFor(() =>
      expect(terminals[0].paste).toHaveBeenCalledExactlyOnceWith('Write a handoff'),
    )
    expect(app.terminals.write).toHaveBeenCalledExactlyOnceWith('t1', 'Write a handoff')
    openSettings()
    fireEvent.click(toggle())
    expect(screen.getAllByTestId(TEST_ID.terminalPromptSend)).toHaveLength(1)
    fireEvent.click(toggle())
    expect(app.terminals.create).toHaveBeenCalledTimes(2)
    expect(terminals.every((terminal) => !terminal.disposed)).toBe(true)
    cleanup()
    resetMockTerminals()
    resetMockFitAddons()

    await renderTwoChats(app)
    openSettings()
    expect(toggle().getAttribute('aria-checked')).toBe('false')
    expect(screen.queryByTestId(TEST_ID.terminalPromptSend)).toBeNull()
    fireEvent.click(toggle())
    expect(screen.getAllByTestId(TEST_ID.terminalPromptSend)).toHaveLength(1)
  })

  it('defaults the keyboard buttons panel off, applies the App Settings switch live, and persists it', async () => {
    const app = createAppApiStub()
    await renderTwoChats(app)
    await waitFor(() => expect(app.terminals.create).toHaveBeenCalledTimes(1))
    const terminals = [...mockTerminalInstances]
    const toggle = () => screen.getByRole('switch', { name: 'Show keyboard buttons' })
    const openSettings = () => fireEvent.click(screen.getByRole('button', { name: 'App settings' }))
    const closeSettings = () =>
      fireEvent.click(screen.getByRole('button', { name: 'Close app settings' }))

    expect(screen.queryByTestId(TEST_ID.terminalPromptKeypad)).toBeNull()
    openSettings()
    expect(toggle().getAttribute('aria-checked')).toBe('false')
    fireEvent.click(toggle())
    closeSettings()

    expect(screen.getAllByTestId(TEST_ID.terminalPromptKeypad)).toHaveLength(1)
    fireEvent.click(screen.getByTestId(TEST_ID.terminalPromptKeyLeft))
    fireEvent.click(screen.getByTestId(TEST_ID.terminalPromptKeyBackspace))
    expect(app.terminals.write).toHaveBeenCalledWith('t1', '\x1b[D')
    expect(app.terminals.write).toHaveBeenCalledWith('t1', '\x7f')
    expect(app.terminals.create).toHaveBeenCalledTimes(1)
    expect(terminals.every((terminal) => !terminal.disposed)).toBe(true)

    cleanup()
    resetMockTerminals()
    resetMockFitAddons()

    await renderTwoChats(app)
    expect(screen.getAllByTestId(TEST_ID.terminalPromptKeypad)).toHaveLength(1)
    openSettings()
    expect(toggle().getAttribute('aria-checked')).toBe('true')
    fireEvent.click(toggle())
    expect(screen.queryByTestId(TEST_ID.terminalPromptKeypad)).toBeNull()
  })

  it('defaults Ctrl+V paste on, applies the toggle to live chat and bottom terminals, and restores it', async () => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        readText: vi.fn().mockResolvedValue(''),
        writeText: vi.fn().mockResolvedValue(undefined),
      },
    })
    const app = createAppApiStub()
    await renderTwoChats(app)
    fireEvent.keyDown(window, { code: 'Tab', ctrlKey: true, bubbles: true, cancelable: true })
    await waitFor(() => expect(app.terminals.create).toHaveBeenCalledWith('t2', projectA.path))
    fireEvent.keyDown(window, { code: 'Backquote', ctrlKey: true, bubbles: true, cancelable: true })
    await waitFor(() => expect(app.terminals.create).toHaveBeenCalledTimes(3))
    const terminals = [...mockTerminalInstances]
    expect(terminals).toHaveLength(3)
    for (const terminal of terminals) terminal.buffer.active.type = 'alternate'

    const pressCtrlV = (terminal: (typeof terminals)[number]): boolean | undefined =>
      terminal.keyHandler?.(
        new KeyboardEvent('keydown', { key: 'v', ctrlKey: true, cancelable: true }),
      )
    act(() => {
      for (const terminal of terminals) expect(pressCtrlV(terminal)).toBe(false)
    })
    fireEvent.click(screen.getByRole('button', { name: 'App settings' }))
    const dialog = screen.getByRole('dialog', { name: 'App Settings' })
    const checkbox = within(dialog).getByRole('switch', {
      name: 'Paste with Ctrl+V in terminals',
    })
    expect(checkbox.getAttribute('aria-checked')).toBe('true')
    fireEvent.click(checkbox)
    expect(localStorage.getItem(TERMINAL_CTRL_V_PASTE_STORAGE_KEY)).toBe('0')
    act(() => {
      for (const terminal of terminals) expect(pressCtrlV(terminal)).toBe(true)
    })
    expect(app.terminals.create).toHaveBeenCalledTimes(3)
    expect(terminals.every((terminal) => !terminal.disposed)).toBe(true)
    cleanup()
    resetMockTerminals()
    resetMockFitAddons()

    await renderTwoChats(app)
    fireEvent.click(screen.getByRole('button', { name: 'App settings' }))
    const restoredCheckbox = screen.getByRole('switch', {
      name: 'Paste with Ctrl+V in terminals',
    })
    expect(restoredCheckbox.getAttribute('aria-checked')).toBe('false')
    const restoredTerminal = mockTerminalInstances[0]
    restoredTerminal.buffer.active.type = 'alternate'
    act(() => expect(pressCtrlV(restoredTerminal)).toBe(true))
    fireEvent.click(restoredCheckbox)
    expect(localStorage.getItem(TERMINAL_CTRL_V_PASTE_STORAGE_KEY)).toBe('1')
    act(() => expect(pressCtrlV(restoredTerminal)).toBe(false))
  })

  it('validates, persists and resets font families and restores them on remount', () => {
    const app = createAppApiStub()
    const view = render(<App app={app} />)
    fireEvent.click(screen.getByRole('button', { name: 'App settings' }))
    expect(screen.queryByLabelText('Text font')).toBeNull()
    fireEvent.click(screen.getByRole('tab', { name: 'Fonts' }))
    fireEvent.change(screen.getByLabelText('Text font'), {
      target: { value: 'bad, serif' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }))
    expect(screen.getByLabelText('Text font').getAttribute('aria-invalid')).toBe('true')
    expect(localStorage.getItem('nekode.terminal-font-families.v1')).toBeNull()
    fireEvent.change(screen.getByLabelText('Text font'), {
      target: { value: 'Cascadia Mono' },
    })
    fireEvent.change(screen.getByLabelText('Icon font'), {
      target: { value: 'Custom Symbols' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }))
    expect(JSON.parse(localStorage.getItem('nekode.terminal-font-families.v1') ?? 'null')).toEqual({
      text: 'Cascadia Mono',
      icons: 'Custom Symbols',
    })
    view.unmount()
    render(<App app={app} />)
    fireEvent.click(screen.getByRole('button', { name: 'App settings' }))
    fireEvent.click(screen.getByRole('tab', { name: 'Fonts' }))
    expect((screen.getByLabelText('Text font') as HTMLInputElement).value).toBe('Cascadia Mono')
    expect((screen.getByLabelText('Icon font') as HTMLInputElement).value).toBe('Custom Symbols')
    fireEvent.click(screen.getByRole('button', { name: 'Larger' }))
    fireEvent.click(screen.getByRole('button', { name: 'Restore defaults' }))
    expect((screen.getByLabelText('Text font') as HTMLInputElement).value).toBe(
      'Recursive Mono Casual',
    )
    expect((screen.getByLabelText('Icon font') as HTMLInputElement).value).toBe(
      'Symbols Nerd Font Mono',
    )
    expect(localStorage.getItem(TERMINAL_FONT_SIZE_STORAGE_KEY)).toBeNull()
  })

  it('persists the terminal font size and applies it live to every mounted terminal', async () => {
    const app = createAppApiStub()
    await renderTwoChats(app)
    // The second chat's view mounts on selection; the first stays mounted
    // (hidden), so the switch exercises the live apply on hidden views.
    fireEvent.keyDown(window, { code: 'Tab', ctrlKey: true, bubbles: true, cancelable: true })
    await waitFor(() => expect(app.terminals.create).toHaveBeenCalledWith('t2', projectA.path))
    expect(aliveFontSizeOptions()).toEqual([12.48, 12.48])

    fireEvent.click(screen.getByRole('button', { name: 'App settings' }))
    const dialog = screen.getByRole('dialog', { name: 'App Settings' })
    fireEvent.click(within(dialog).getByRole('tab', { name: 'Fonts' }))
    const select = within(dialog).getByTestId(TEST_ID.settingsTerminalFontSize)
    expect(select.getAttribute('data-value')).toBe('12.48')

    fireEvent.click(within(dialog).getByRole('button', { name: 'Larger' }))
    expect(localStorage.getItem(TERMINAL_FONT_SIZE_STORAGE_KEY)).toBe('13')
    // Both mounted views — the hidden one included — pick the size up live.
    expect(aliveFontSizeOptions()).toEqual([13, 13])
  })

  it('restores the saved terminal font size and falls back to the default for junk', async () => {
    localStorage.setItem(TERMINAL_FONT_SIZE_STORAGE_KEY, '15')
    const app = createAppApiStub()
    await renderTwoChats(app)
    expect(aliveFontSizeOptions()).toEqual([15])

    fireEvent.click(screen.getByRole('button', { name: 'App settings' }))
    const dialog = screen.getByRole('dialog', { name: 'App Settings' })
    fireEvent.click(within(dialog).getByRole('tab', { name: 'Fonts' }))
    expect(
      within(dialog).getByTestId(TEST_ID.settingsTerminalFontSize).getAttribute('data-value'),
    ).toBe('15')
    fireEvent.click(screen.getByRole('button', { name: 'Close app settings' }))
    cleanup()
    resetMockTerminals()
    resetMockFitAddons()

    localStorage.setItem(TERMINAL_FONT_SIZE_STORAGE_KEY, 'not-a-number')
    render(<App app={app} />)
    await waitFor(() => expect(app.terminals.create).toHaveBeenCalledTimes(2))
    expect(aliveFontSizeOptions()).toEqual([12.48])
  })

  function renderTwoChats(app: AppApi): Promise<void> {
    vi.mocked(app.projects.list).mockResolvedValue([projectA])
    vi.mocked(app.chats.list).mockResolvedValue([chatOne, chatTwo])
    vi.mocked(app.state.get).mockImplementation(async (key) =>
      key === APP_STATE_KEY.selectedProjectId
        ? 'p1'
        : key === APP_STATE_KEY.selectedChatId
          ? 't1'
          : null,
    )
    render(<App app={app} />)
    return waitFor(() => expect(app.terminals.create).toHaveBeenCalledWith('t1', projectA.path))
  }

  // Two projects, both with loaded chats, selection in the first project.
  // hydrate loads only the selected project, so p2's chats enter through the
  // expand path (the same route a user's first tree expansion takes): the
  // click on the p2 title selects p2 (dropping the chat), then selecting
  // chat t1 restores the p1/t1 selection while p2 stays expanded.
  async function renderTwoProjectsWithChats(app: AppApi): Promise<void> {
    vi.mocked(app.projects.list).mockResolvedValue([projectA, projectNoRuntime])
    vi.mocked(app.chats.list).mockImplementation(async (projectId: string) =>
      projectId === 'p1' ? [chatOne, chatTwo] : [chatOtherProject],
    )
    vi.mocked(app.state.get).mockImplementation(async (key) =>
      key === APP_STATE_KEY.selectedProjectId
        ? 'p1'
        : key === APP_STATE_KEY.selectedChatId
          ? 't1'
          : null,
    )
    render(<App app={app} />)
    await waitFor(() => expect(app.terminals.create).toHaveBeenCalledWith('t1', projectA.path))
    openProjectHome(screen.getByTestId(testIdFor.projectSelect('p2')))
    await screen.findByTestId(testIdFor.chatRow('u1'))
    fireEvent.click(screen.getByTestId(testIdFor.chatRow('t1')))
    await waitFor(() =>
      expect(app.state.set).toHaveBeenLastCalledWith(APP_STATE_KEY.selectedChatId, 't1'),
    )
  }

  it('Ctrl+Tab switches to the next chat across all projects and persists the selection', async () => {
    const app = createAppApiStub()
    await renderTwoChats(app)

    fireEvent.keyDown(window, { code: 'Tab', ctrlKey: true, bubbles: true, cancelable: true })

    await waitFor(() => expect(app.terminals.create).toHaveBeenCalledWith('t2', projectA.path))
    expect(app.state.set).toHaveBeenCalledWith(APP_STATE_KEY.selectedChatId, 't2')
    // The chord is app-level: it never reaches the PTY input (NEKODE-2).
    expect(app.terminals.write).not.toHaveBeenCalled()
  })

  it('Ctrl+Shift+Tab switches to the previous chat and wraps around', async () => {
    const app = createAppApiStub()
    await renderTwoChats(app)

    fireEvent.keyDown(window, {
      code: 'Tab',
      ctrlKey: true,
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    })
    await waitFor(() =>
      expect(app.state.set).toHaveBeenCalledWith(APP_STATE_KEY.selectedChatId, 't2'),
    )

    fireEvent.keyDown(window, {
      code: 'Tab',
      ctrlKey: true,
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    })
    await waitFor(() =>
      expect(app.state.set).toHaveBeenCalledWith(APP_STATE_KEY.selectedChatId, 't1'),
    )
  })

  it('Ctrl+Tab crosses the project boundary and makes the target project active', async () => {
    const app = createAppApiStub()
    await renderTwoProjectsWithChats(app)

    // t1 -> t2 stays within p1...
    fireEvent.keyDown(window, { code: 'Tab', ctrlKey: true, bubbles: true, cancelable: true })
    await waitFor(() =>
      expect(app.state.set).toHaveBeenCalledWith(APP_STATE_KEY.selectedChatId, 't2'),
    )
    // ...t2 -> u1 crosses into p2 through the same chord.
    fireEvent.keyDown(window, { code: 'Tab', ctrlKey: true, bubbles: true, cancelable: true })
    await waitFor(() =>
      expect(app.terminals.create).toHaveBeenCalledWith('u1', projectNoRuntime.path),
    )
    expect(app.state.set).toHaveBeenCalledWith(APP_STATE_KEY.selectedProjectId, 'p2')
    expect(app.state.set).toHaveBeenCalledWith(APP_STATE_KEY.selectedChatId, 'u1')
    expect(screen.getByTestId(testIdFor.chatRow('u1')).getAttribute('data-selected')).toBe('true')
    expect(screen.getByTestId(testIdFor.projectToggle('p2')).getAttribute('aria-expanded')).toBe(
      'true',
    )
    expect(screen.getByTestId(TEST_ID.statusProjectName).textContent).toBe('Plain')
  })

  it('Ctrl+Shift+Tab wraps backwards across the global list into the previous project', async () => {
    const app = createAppApiStub()
    await renderTwoProjectsWithChats(app)

    // t1 is the first chat of the global list: backwards wraps into p2.
    fireEvent.keyDown(window, {
      code: 'Tab',
      ctrlKey: true,
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    })
    await waitFor(() =>
      expect(app.terminals.create).toHaveBeenCalledWith('u1', projectNoRuntime.path),
    )
    expect(app.state.set).toHaveBeenCalledWith(APP_STATE_KEY.selectedProjectId, 'p2')
    expect(app.state.set).toHaveBeenCalledWith(APP_STATE_KEY.selectedChatId, 'u1')
    expect(screen.getByTestId(testIdFor.chatRow('u1')).getAttribute('data-selected')).toBe('true')
    expect(screen.getByTestId(TEST_ID.statusProjectName).textContent).toBe('Plain')
  })

  it('Ctrl+Tab without any selection is a no-op', async () => {
    const app = createAppApiStub()
    vi.mocked(app.projects.list).mockResolvedValue([projectA])
    render(<App app={app} />)
    await waitFor(() => expect(app.projects.list).toHaveBeenCalled())

    fireEvent.keyDown(window, { code: 'Tab', ctrlKey: true, bubbles: true, cancelable: true })

    expect(app.chats.list).not.toHaveBeenCalled()
    expect(app.terminals.create).not.toHaveBeenCalled()
  })

  it('turning the chat switch off also blocks cross-project switching', async () => {
    const app = createAppApiStub()
    await renderTwoProjectsWithChats(app)

    fireEvent.click(screen.getByRole('button', { name: 'App settings' }))
    const dialog = screen.getByRole('dialog', { name: 'App Settings' })
    const checkbox = within(dialog).getByTestId(TEST_ID.settingsChatSwitch)
    expect(checkbox.getAttribute('aria-checked')).toBe('true')
    fireEvent.click(checkbox)
    await waitFor(() =>
      expect(app.state.set).toHaveBeenCalledWith(APP_STATE_KEY.chatSwitchEnabled, '0'),
    )
    fireEvent.click(screen.getByRole('button', { name: 'Close app settings' }))

    fireEvent.keyDown(window, { code: 'Tab', ctrlKey: true, bubbles: true, cancelable: true })
    expect(app.state.set).not.toHaveBeenCalledWith(APP_STATE_KEY.selectedChatId, 't2')
    expect(app.terminals.create).not.toHaveBeenCalledWith('u1', projectNoRuntime.path)
  })

  it('Ctrl+N starts a new chat in the active project and selects its terminal', async () => {
    const app = createAppApiStub()
    await renderTwoChats(app)
    vi.mocked(app.chats.create).mockResolvedValue({
      id: 't9',
      projectId: 'p1',
      name: 'PowerShell',
    })
    const writesBefore = vi.mocked(app.terminals.write).mock.calls.length

    fireEvent.keyDown(window, { code: 'KeyN', ctrlKey: true, bubbles: true, cancelable: true })

    // The full create path ran: chat created, selected, persisted, and the
    // terminal-chat tab activated (its terminal view mounts for the new chat).
    await waitFor(() => expect(app.chats.create).toHaveBeenCalledWith('p1'))
    await screen.findByTestId(testIdFor.chatRow('t9'))
    expect(getByTestIdString(testIdFor.chatRow('t9')).getAttribute('data-selected')).toBe('true')
    expect(app.state.set).toHaveBeenCalledWith(APP_STATE_KEY.selectedChatId, 't9')
    await waitFor(() => expect(app.terminals.create).toHaveBeenCalledWith('t9', projectA.path))
    // The chord never reaches a PTY as input.
    expect(vi.mocked(app.terminals.write).mock.calls.length).toBe(writesBefore)
  })

  it('Ctrl+N is ignored while a modal dialog is open and without an active project', async () => {
    const app = createAppApiStub()
    vi.mocked(app.projects.list).mockResolvedValue([projectA])
    render(<App app={app} />)
    // No project selected: the dead press is noticed, not swallowed silently.
    fireEvent.keyDown(window, { code: 'KeyN', ctrlKey: true, bubbles: true, cancelable: true })
    const notice = await screen.findByTestId(TEST_ID.actionNotice)
    expect(notice.textContent).toBe('Select or add a project before starting a new session.')
    expect(app.chats.create).not.toHaveBeenCalled()

    // The App Settings dialog is a modal: the chord does nothing while open.
    openProjectHome(await screen.findByTestId(testIdFor.projectSelect('p1')))
    await waitFor(() => expect(app.chats.list).toHaveBeenCalled())
    fireEvent.click(screen.getByRole('button', { name: 'App settings' }))
    const dialog = screen.getByRole('dialog', { name: 'App Settings' })
    fireEvent.keyDown(window, { code: 'KeyN', ctrlKey: true, bubbles: true, cancelable: true })
    expect(app.chats.create).not.toHaveBeenCalled()
    fireEvent.keyDown(dialog, { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: 'App Settings' })).toBeNull()
  })

  it('repeated Ctrl+N keydown (key auto-repeat) creates exactly one chat', async () => {
    const app = createAppApiStub()
    await renderTwoChats(app)
    vi.mocked(app.chats.create).mockResolvedValue({
      id: 't9',
      projectId: 'p1',
      name: 'PowerShell',
    })

    fireEvent.keyDown(window, {
      code: 'KeyN',
      ctrlKey: true,
      repeat: true,
      bubbles: true,
      cancelable: true,
    })
    expect(app.chats.create).not.toHaveBeenCalled()

    fireEvent.keyDown(window, { code: 'KeyN', ctrlKey: true, bubbles: true, cancelable: true })
    await waitFor(() => expect(app.chats.create).toHaveBeenCalledTimes(1))
  })
})

describe('action row and settings', () => {
  let app: AppApi
  beforeEach(() => {
    app = createAppApiStub()
    resetMockTerminals()
    resetMockFitAddons()
  })
  afterEach(() => {
    cleanup()
  })

  async function renderSelectedChat(chat: ChatInfo = chatOne): Promise<void> {
    vi.mocked(app.projects.list).mockResolvedValue([projectA])
    vi.mocked(app.chats.list).mockResolvedValue([chat])
    vi.mocked(app.state.get).mockImplementation(async (key) =>
      key === APP_STATE_KEY.selectedProjectId
        ? 'p1'
        : key === APP_STATE_KEY.selectedChatId
          ? 't1'
          : null,
    )
    render(<App app={app} />)
    await waitFor(() => expect(app.terminals.create).toHaveBeenCalledWith('t1', projectA.path))
  }

  it('session-titles: renames from the project tree and names the close dialog by the label', async () => {
    vi.mocked(app.chats.rename).mockResolvedValue({ ...chatOne, customName: 'Login work' })
    await renderSelectedChat()
    const row = await screen.findByTestId(testIdFor.chatRow('t1'))
    fireEvent.contextMenu(row)
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Rename session' }))
    const input = screen.getByTestId(testIdFor.chatRenameInput('t1'))
    fireEvent.change(input, { target: { value: 'Login work' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    await waitFor(() =>
      expect(
        within(screen.getByTestId(testIdFor.chatRow('t1'))).getByText('Login work'),
      ).toBeTruthy(),
    )
    expect(app.chats.rename).toHaveBeenCalledWith('t1', 'Login work')

    fireEvent.mouseOver(screen.getByTestId(testIdFor.chatRow('t1')))
    fireEvent.click(screen.getByTestId(testIdFor.chatClose('t1')))
    expect((await screen.findByText(/Its terminal session ends/)).textContent).toContain(
      'Close "Login work"?',
    )
  })

  it('writes contractual bytes only for a live terminal; Handoff pastes English into the console', async () => {
    await renderSelectedChat()
    const buttons = ['Handoff', 'Resume', 'Stop', 'Continue']
    await waitFor(() =>
      expect((screen.getByRole('button', { name: 'Handoff' }) as HTMLButtonElement).disabled).toBe(
        false,
      ),
    )
    for (const label of buttons) fireEvent.click(screen.getByRole('button', { name: label }))
    // Handoff pastes text without CR; Resume opens the handoff picker
    // (unconfigured here -> modal only). Stop and Continue send their bytes.
    // Continue is a split-write submission: the line, then the CR (0 ms gap
    // under tests).
    await waitFor(() => expect(app.terminals.write).toHaveBeenCalledTimes(4))
    expect(vi.mocked(app.terminals.write).mock.calls).toEqual(
      expect.arrayContaining([
        ['t1', 'Write a handoff'],
        ['t1', '\x03'],
        ['t1', 'Continue'],
        ['t1', '\r'],
      ]),
    )
    expect(mockTerminalInstances[0].paste).toHaveBeenLastCalledWith('Write a handoff')
    await screen.findByTestId(TEST_ID.handoffPicker)
  })

  it('sends Escape on Stop when the active chat runs OpenCode', async () => {
    await renderSelectedChat({ ...chatOne, agentName: 'OpenCode' })
    await waitFor(() =>
      expect((screen.getByRole('button', { name: 'Stop' }) as HTMLButtonElement).disabled).toBe(
        false,
      ),
    )
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }))
    await waitFor(() => expect(app.terminals.write).toHaveBeenCalledWith('t1', '\x1b'))
    expect(app.terminals.write).not.toHaveBeenCalledWith('t1', '\x03')
  })

  it('delivers configured Handoff and Continue instructions to the selected chat', async () => {
    vi.mocked(app.state.get).mockImplementation(async (key) => {
      if (key === APP_STATE_KEY.selectedProjectId) return 'p1'
      if (key === APP_STATE_KEY.selectedChatId) return 't1'
      if (key === APP_STATE_KEY.handoffInstruction) return 'Record {state}\nand stop'
      if (key === APP_STATE_KEY.continueInstruction) return 'Go\non'
      return null
    })
    vi.mocked(app.projects.list).mockResolvedValue([projectA])
    vi.mocked(app.chats.list).mockResolvedValue([chatOne])
    render(<App app={app} />)
    await waitFor(() => expect(app.terminals.create).toHaveBeenCalledWith('t1', projectA.path))
    await waitFor(() =>
      expect((screen.getByRole('button', { name: 'Handoff' }) as HTMLButtonElement).disabled).toBe(
        false,
      ),
    )
    await waitFor(() =>
      expect(app.state.get).toHaveBeenCalledWith(APP_STATE_KEY.handoffInstruction),
    )
    await act(async () => undefined)

    fireEvent.click(screen.getByRole('button', { name: 'Handoff' }))
    expect(mockTerminalInstances[0].paste).toHaveBeenLastCalledWith('Record {state}\nand stop')

    fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
    await waitFor(() => expect(app.terminals.write).toHaveBeenCalledWith('t1', 'Go\non'))
    expect(app.terminals.write).toHaveBeenCalledWith('t1', '\r')
  })

  it('auto-send writes the configured Handoff and Resume commands straight to the PTY', async () => {
    vi.mocked(app.state.get).mockImplementation(async (key) => {
      if (key === APP_STATE_KEY.selectedProjectId) return 'p1'
      if (key === APP_STATE_KEY.selectedChatId) return 't1'
      if (key === APP_STATE_KEY.autoSendHandoffResume) return '1'
      if (key === APP_STATE_KEY.handoffInstruction) return 'Record the context'
      if (key === projectHandoffDirKey('p1')) return '.agents/handoffs'
      return null
    })
    vi.mocked(app.projects.list).mockResolvedValue([projectA])
    vi.mocked(app.chats.list).mockResolvedValue([chatOne])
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
          token: 'tok-1',
          id: '2026-10-01-auth',
          title: '2026-10-01-auth.md',
          displayPath: '.agents/handoffs/2026-10-01-auth.md',
          modifiedAt: '2026-10-01T10:00:00.000Z',
        },
      ],
      rejections: [],
    })
    vi.mocked(app.resumeSources.prepare).mockResolvedValue(
      'Resume from handoff .agents/handoffs/2026-10-01-auth.md',
    )
    render(<App app={app} />)
    await waitFor(() => expect(app.terminals.create).toHaveBeenCalledWith('t1', projectA.path))
    await waitFor(() =>
      expect((screen.getByRole('button', { name: 'Handoff' }) as HTMLButtonElement).disabled).toBe(
        false,
      ),
    )
    await waitFor(() =>
      expect(app.state.get).toHaveBeenCalledWith(APP_STATE_KEY.handoffInstruction),
    )
    await act(async () => undefined)
    fireEvent.click(screen.getByRole('button', { name: 'Handoff' }))
    // Split-write submission of the configured instruction: the line, then the
    // CR as its own write.
    await waitFor(() =>
      expect(app.terminals.write).toHaveBeenCalledWith('t1', 'Record the context'),
    )
    expect(app.terminals.write).toHaveBeenCalledWith('t1', '\r')
    expect(mockTerminalInstances[0].paste).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Resume' }))
    await screen.findByTestId(TEST_ID.handoffPicker)
    await waitFor(() =>
      expect(app.resumeSources.discover).toHaveBeenCalledWith('p1', expect.any(String)),
    )
    fireEvent.click(screen.getAllByTestId(TEST_ID.handoffPickerEntry)[0])
    // Auto-send uses the same project-relative command text as the paste.
    await waitFor(() =>
      expect(app.terminals.write).toHaveBeenCalledWith(
        't1',
        'Resume from handoff .agents/handoffs/2026-10-01-auth.md',
      ),
    )
    expect(app.terminals.write).toHaveBeenCalledWith('t1', '\r')
    expect(screen.queryByTestId(TEST_ID.handoffPicker)).toBeNull()
  })

  it('cancels pending split-write CR when chat session is torn down before gap expires', async () => {
    try {
      window.NEKODE_PROMPT_SUBMIT_GAP_MS = 100
      vi.mocked(app.state.get).mockImplementation(async (key) => {
        if (key === APP_STATE_KEY.selectedProjectId) return 'p1'
        if (key === APP_STATE_KEY.selectedChatId) return 't1'
        if (key === APP_STATE_KEY.autoSendHandoffResume) return '1'
        return null
      })
      vi.mocked(app.projects.list).mockResolvedValue([projectA])
      vi.mocked(app.chats.list).mockResolvedValue([chatOne])
      const view = render(<App app={app} />)
      await waitFor(() => expect(app.terminals.create).toHaveBeenCalledWith('t1', projectA.path))
      await waitFor(() =>
        expect(
          (screen.getByRole('button', { name: 'Handoff' }) as HTMLButtonElement).disabled,
        ).toBe(false),
      )
      fireEvent.click(screen.getByRole('button', { name: 'Handoff' }))
      await waitFor(() => expect(app.terminals.write).toHaveBeenCalledWith('t1', 'Write a handoff'))
      expect(app.terminals.write).not.toHaveBeenCalledWith('t1', '\r')

      // Unmounting before the submit gap must cancel the pending CR timer:
      view.unmount()

      vi.useFakeTimers()
      try {
        act(() => {
          vi.advanceTimersByTime(150)
        })
        expect(app.terminals.write).not.toHaveBeenCalledWith('t1', '\r')
      } finally {
        vi.useRealTimers()
      }
    } finally {
      window.NEKODE_PROMPT_SUBMIT_GAP_MS = 0
    }
  })

  it('resume picker lists configured handoffs lazily and pastes the selected path', async () => {
    vi.mocked(app.state.get).mockImplementation(async (key) => {
      if (key === APP_STATE_KEY.selectedProjectId) return 'p1'
      if (key === APP_STATE_KEY.selectedChatId) return 't1'
      return null
    })
    vi.mocked(app.projects.list).mockResolvedValue([projectA])
    vi.mocked(app.chats.list).mockResolvedValue([chatOne])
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
          token: 'tok-1',
          id: 'newest',
          title: 'newest.md',
          displayPath: '.agents/handoffs/newest.md',
          modifiedAt: '2026-10-01T10:00:00.000Z',
        },
        {
          token: 'tok-2',
          id: 'older',
          title: 'older.md',
          displayPath: '.agents/handoffs/older.md',
          modifiedAt: '2026-09-30T08:00:00.000Z',
        },
      ],
      rejections: [],
    })
    vi.mocked(app.resumeSources.prepare).mockResolvedValue(
      'Resume from handoff .agents/handoffs/newest.md',
    )
    render(<App app={app} />)
    await waitFor(() => expect(app.terminals.create).toHaveBeenCalledWith('t1', projectA.path))
    expect(app.resumeSources.discover).not.toHaveBeenCalled()
    await waitFor(() =>
      expect((screen.getByRole('button', { name: 'Resume' }) as HTMLButtonElement).disabled).toBe(
        false,
      ),
    )
    fireEvent.click(screen.getByRole('button', { name: 'Resume' }))
    await screen.findByTestId(TEST_ID.handoffPickerList)
    expect(app.resumeSources.discover).toHaveBeenCalledTimes(1)
    const names = screen
      .getAllByTestId(TEST_ID.handoffPickerEntry)
      .map((entry) => entry.textContent)
    expect(names[0]).toContain('newest.md')
    expect(names[0]).toContain('.agents/handoffs/newest.md')
    fireEvent.click(screen.getAllByTestId(TEST_ID.handoffPickerEntry)[0])
    await waitFor(() =>
      expect(mockTerminalInstances[0].paste).toHaveBeenLastCalledWith(
        'Resume from handoff .agents/handoffs/newest.md',
      ),
    )
    expect(app.terminals.write).not.toHaveBeenCalledWith('t1', '\r')
    expect(screen.queryByTestId(TEST_ID.handoffPicker)).toBeNull()
  })

  it.each([false, true])('delivers a custom Resume prompt (auto-send: %s)', async (autoSend) => {
    vi.mocked(app.state.get).mockImplementation(async (key) => {
      if (key === APP_STATE_KEY.selectedProjectId) return 'p1'
      if (key === APP_STATE_KEY.selectedChatId) return 't1'
      if (key === APP_STATE_KEY.autoSendHandoffResume) return autoSend ? '1' : '0'
      return null
    })
    vi.mocked(app.projects.list).mockResolvedValue([projectA])
    vi.mocked(app.chats.list).mockResolvedValue([chatOne])
    vi.mocked(app.resumeSources.binding).mockResolvedValue({
      projectId: 'p1',
      templateId: 't1',
    })
    vi.mocked(app.resumeSources.discover).mockResolvedValue({
      projectId: 'p1',
      templateId: 't1',
      revision: 1,
      candidates: [
        {
          token: 'tok-a',
          id: 'a',
          title: 'a.md',
          displayPath: '.agents/handoffs/a.md',
          modifiedAt: '2026-10-17T10:00:00Z',
        },
      ],
      rejections: [],
    })
    vi.mocked(app.resumeSources.prepare).mockResolvedValue(
      'Read .agents/handoffs/a.md\nUse instructions.',
    )
    render(<App app={app} />)
    await waitFor(() => expect(app.terminals.create).toHaveBeenCalledWith('t1', projectA.path))
    await waitFor(() =>
      expect((screen.getByRole('button', { name: 'Resume' }) as HTMLButtonElement).disabled).toBe(
        false,
      ),
    )
    fireEvent.click(screen.getByRole('button', { name: 'Resume' }))
    fireEvent.click(await screen.findByTestId(TEST_ID.handoffPickerEntry))
    await waitFor(() => expect(screen.queryByTestId(TEST_ID.handoffPicker)).toBeNull())
    if (autoSend) {
      expect(app.terminals.write).toHaveBeenCalledWith(
        't1',
        'Read .agents/handoffs/a.md\nUse instructions.',
      )
      await waitFor(() => expect(app.terminals.write).toHaveBeenCalledWith('t1', '\r'))
    } else {
      await waitFor(() =>
        expect(mockTerminalInstances[0].paste).toHaveBeenLastCalledWith(
          'Read .agents/handoffs/a.md\nUse instructions.',
        ),
      )
      expect(app.terminals.write).not.toHaveBeenCalledWith('t1', '\r')
    }
  })

  it('does not deliver a pending Resume prompt to another chat', async () => {
    vi.mocked(app.state.get).mockImplementation(async (key) => {
      if (key === APP_STATE_KEY.selectedProjectId) return 'p1'
      if (key === APP_STATE_KEY.selectedChatId) return 't1'
      return null
    })
    vi.mocked(app.projects.list).mockResolvedValue([projectA])
    vi.mocked(app.chats.list).mockResolvedValue([chatOne, chatTwo])
    vi.mocked(app.resumeSources.binding).mockResolvedValue({
      projectId: 'p1',
      templateId: 't1',
    })
    vi.mocked(app.resumeSources.discover).mockResolvedValue({
      projectId: 'p1',
      templateId: 't1',
      revision: 1,
      candidates: [
        {
          token: 'tok-a',
          id: 'a',
          title: 'a.md',
          displayPath: '.agents/handoffs/a.md',
          modifiedAt: '2026-10-17T10:00:00Z',
        },
      ],
      rejections: [],
    })
    let resolve!: (text: string) => void
    vi.mocked(app.resumeSources.prepare).mockReturnValueOnce(
      new Promise((done) => {
        resolve = done
      }),
    )
    render(<App app={app} />)
    await waitFor(() => expect(app.terminals.create).toHaveBeenCalledWith('t1', projectA.path))
    await waitFor(() =>
      expect((screen.getByRole('button', { name: 'Resume' }) as HTMLButtonElement).disabled).toBe(
        false,
      ),
    )
    fireEvent.click(screen.getByRole('button', { name: 'Resume' }))
    fireEvent.click(await screen.findByTestId(TEST_ID.handoffPickerEntry))
    expect(app.resumeSources.prepare).toHaveBeenCalledOnce()
    fireEvent.click(screen.getByTestId(testIdFor.chatRow('t2')))
    await waitFor(() => expect(app.terminals.create).toHaveBeenCalledWith('t2', projectA.path))
    await act(async () => resolve('Stale Resume prompt'))
    expect(app.terminals.write).not.toHaveBeenCalled()
  })

  it('does not send a pending Resume prompt after terminal exit while chat removal is pending', async () => {
    vi.mocked(app.state.get).mockImplementation(async (key) => {
      if (key === APP_STATE_KEY.selectedProjectId) return 'p1'
      if (key === APP_STATE_KEY.selectedChatId) return 't1'
      if (key === APP_STATE_KEY.autoSendHandoffResume) return '1'
      return null
    })
    vi.mocked(app.projects.list).mockResolvedValue([projectA])
    vi.mocked(app.chats.list).mockResolvedValue([chatOne])
    vi.mocked(app.resumeSources.binding).mockResolvedValue({
      projectId: 'p1',
      templateId: 't1',
    })
    vi.mocked(app.resumeSources.discover).mockResolvedValue({
      projectId: 'p1',
      templateId: 't1',
      revision: 1,
      candidates: [
        {
          token: 'tok-a',
          id: 'a',
          title: 'a.md',
          displayPath: '.agents/handoffs/a.md',
          modifiedAt: '2026-10-17T10:00:00Z',
        },
      ],
      rejections: [],
    })
    let resolve!: (text: string) => void
    vi.mocked(app.resumeSources.prepare).mockReturnValueOnce(
      new Promise((done) => {
        resolve = done
      }),
    )
    let exit!: (code: number) => void
    vi.mocked(app.terminals.onExit).mockImplementation((_id, listener) => {
      exit = listener
      return () => undefined
    })
    vi.mocked(app.chats.remove).mockImplementation(() => new Promise<void>(() => undefined))
    render(<App app={app} />)
    await waitFor(() =>
      expect((screen.getByRole('button', { name: 'Resume' }) as HTMLButtonElement).disabled).toBe(
        false,
      ),
    )
    fireEvent.click(screen.getByRole('button', { name: 'Resume' }))
    fireEvent.click(await screen.findByTestId(TEST_ID.handoffPickerEntry))
    expect(app.resumeSources.prepare).toHaveBeenCalledOnce()
    act(() => exit(0))
    expect(app.chats.remove).toHaveBeenCalledWith('t1')
    expect((screen.getByRole('button', { name: 'Resume' }) as HTMLButtonElement).disabled).toBe(
      true,
    )
    await act(async () => resolve('Stale Resume prompt'))
    expect(app.terminals.write).not.toHaveBeenCalled()
  })

  it('resume picker without a configured directory offers configure and no plain paste fallback', async () => {
    vi.mocked(app.resumeSources.binding).mockResolvedValue({ projectId: 'p1', templateId: null })
    await renderSelectedChat()
    fireEvent.click(screen.getByRole('button', { name: 'Resume' }))
    await screen.findByTestId(TEST_ID.handoffPickerUnconfigured)
    expect(app.resumeSources.discover).not.toHaveBeenCalled()
    expect(screen.queryByTestId(TEST_ID.handoffPickerPlainPaste)).toBeNull()

    // Configure opens Project Settings for the active project.
    fireEvent.click(screen.getByTestId(TEST_ID.handoffPickerConfigure))
    await screen.findByRole('dialog', { name: 'Project Settings' })
    expect(screen.queryByTestId(TEST_ID.handoffPicker)).toBeNull()
    expect(screen.getByTestId(TEST_ID.settingsKanbanTab)).toBeTruthy()
  })

  it('closes the resume picker on a backdrop mouse down', async () => {
    await renderSelectedChat()
    fireEvent.click(screen.getByRole('button', { name: 'Resume' }))
    const dialog = await screen.findByTestId(TEST_ID.handoffPicker)
    // A mouse down inside the dialog never closes it; the dimmed backdrop does.
    fireEvent.mouseDown(dialog)
    expect(screen.getByTestId(TEST_ID.handoffPicker)).toBeTruthy()
    fireEvent.mouseDown(dialog.parentElement as HTMLElement)
    expect(screen.queryByTestId(TEST_ID.handoffPicker)).toBeNull()
  })

  it('keeps project settings open for inside clicks and closes on backdrop or Escape', async () => {
    await renderSelectedChat()
    fireEvent.click(screen.getByRole('button', { name: 'Project Settings' }))
    const dialog = await screen.findByRole('dialog', { name: 'Project Settings' })
    fireEvent.click(screen.getByTestId(TEST_ID.settingsKanbanTab))
    fireEvent.mouseDown(dialog)
    expect(screen.getByRole('dialog', { name: 'Project Settings' })).toBeTruthy()
    // The dimmed backdrop closes it, and so does Escape anywhere on the page.
    fireEvent.mouseDown(dialog.parentElement as HTMLElement)
    expect(screen.queryByRole('dialog', { name: 'Project Settings' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Project Settings' }))
    await screen.findByRole('dialog', { name: 'Project Settings' })
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: 'Project Settings' })).toBeNull()
  })

  it('app settings, Instructions owns auto-send and project settings does not', async () => {
    await renderSelectedChat()
    fireEvent.click(screen.getByRole('button', { name: 'Project Settings' }))
    await screen.findByRole('dialog', { name: 'Project Settings' })
    // Auto-send moved out of the work item tab and the project-level block is gone.
    fireEvent.click(screen.getByTestId(TEST_ID.settingsKanbanTab))
    expect(screen.queryByTestId(TEST_ID.settingsAutoSend)).toBeNull()
    expect(screen.queryByText('Handoff and instructions')).toBeNull()
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: 'Project Settings' })).toBeNull()

    fireEvent.click(screen.getByTestId(TEST_ID.appSettingsButton))
    const dialog = await screen.findByRole('dialog', { name: 'App Settings' })
    fireEvent.click(within(dialog).getByTestId(TEST_ID.settingsInstructionsTab))
    const autoSend = await within(dialog).findByTestId(TEST_ID.settingsAutoSend)
    expect(autoSend.getAttribute('aria-checked')).toBe('false')
    fireEvent.click(autoSend)
    await waitFor(() =>
      expect(app.state.set).toHaveBeenCalledWith(APP_STATE_KEY.autoSendHandoffResume, '1'),
    )
  })

  it('resume picker shows the empty-list and typed-error states for a configured directory', async () => {
    vi.mocked(app.state.get).mockImplementation(async (key) => {
      if (key === APP_STATE_KEY.selectedProjectId) return 'p1'
      if (key === APP_STATE_KEY.selectedChatId) return 't1'
      return null
    })
    vi.mocked(app.projects.list).mockResolvedValue([projectA])
    vi.mocked(app.chats.list).mockResolvedValue([chatOne])
    vi.mocked(app.resumeSources.binding).mockResolvedValue({ projectId: 'p1', templateId: 't1' })
    vi.mocked(app.resumeSources.discover).mockResolvedValue({
      projectId: 'p1',
      templateId: 't1',
      revision: 1,
      candidates: [],
      rejections: [],
    })
    render(<App app={app} />)
    await waitFor(() => expect(app.terminals.create).toHaveBeenCalledWith('t1', projectA.path))
    await waitFor(() =>
      expect((screen.getByRole('button', { name: 'Resume' }) as HTMLButtonElement).disabled).toBe(
        false,
      ),
    )
    fireEvent.click(screen.getByRole('button', { name: 'Resume' }))
    await screen.findByTestId(TEST_ID.handoffPickerEmpty)

    // Failed discovery: the typed error message renders inline
    vi.mocked(app.resumeSources.discover).mockRejectedValue({
      nekodeAppError: true,
      code: 'not_found',
      message: 'Resume discovery failed: missing directory',
    })
    fireEvent.click(screen.getByRole('button', { name: 'Close handoff picker' }))
    fireEvent.click(screen.getByRole('button', { name: 'Resume' }))
    const error = await screen.findByTestId(TEST_ID.handoffPickerError)
    expect(error.textContent).toContain('Resume discovery failed: missing directory')
  })

  it('prompt injection is addressed to one chat only', async () => {
    vi.mocked(app.projects.list).mockResolvedValue([projectA])
    vi.mocked(app.chats.list).mockResolvedValue([chatOne, chatTwo])
    vi.mocked(app.state.get).mockImplementation(async (key) =>
      key === APP_STATE_KEY.selectedProjectId
        ? 'p1'
        : key === APP_STATE_KEY.selectedChatId
          ? 't1'
          : null,
    )
    render(<App app={app} />)
    await waitFor(() => expect(app.terminals.create).toHaveBeenCalledWith('t1', projectA.path))
    await waitFor(() =>
      expect((screen.getByRole('button', { name: 'Handoff' }) as HTMLButtonElement).disabled).toBe(
        false,
      ),
    )
    fireEvent.click(screen.getByRole('button', { name: 'Handoff' }))
    await waitFor(() =>
      expect(mockTerminalInstances[0].paste).toHaveBeenCalledWith('Write a handoff'),
    )
    fireEvent.click(screen.getByTestId(testIdFor.chatRow('t2')))
    await waitFor(() => expect(app.terminals.create).toHaveBeenCalledWith('t2', projectA.path))
    expect(mockTerminalInstances[1].paste).not.toHaveBeenCalled()
    expect(mockTerminalInstances[0].paste).toHaveBeenCalledTimes(1)
  })

  it('disables fixed buttons and marks the session failed after a spawn failure', async () => {
    vi.mocked(app.terminals.create).mockRejectedValue(new Error('spawn failed'))
    await renderSelectedChat()
    await screen.findByTestId(TEST_ID.terminalSpawnError)
    const dot = await screen.findByTestId(testIdFor.chatStatusDot('t1'))
    expect(dot.getAttribute('data-status')).toBe('failed')
    for (const label of ['Handoff', 'Resume', 'Stop', 'Continue']) {
      expect((screen.getByRole('button', { name: label }) as HTMLButtonElement).disabled).toBe(true)
    }
  })

  it('disables fixed buttons as soon as the active PTY exits', async () => {
    let exit: ((code: number) => void) | undefined
    vi.mocked(app.terminals.onExit).mockImplementation((_id, listener) => {
      exit = listener
      return () => undefined
    })
    vi.mocked(app.chats.remove).mockImplementation(() => new Promise<void>(() => undefined))
    await renderSelectedChat()
    await waitFor(() =>
      expect((screen.getByRole('button', { name: 'Stop' }) as HTMLButtonElement).disabled).toBe(
        false,
      ),
    )
    act(() => {
      exit?.(0)
    })
    expect((screen.getByRole('button', { name: 'Stop' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('reloads the action list on actions:changed (project-actions-file Behaviour 18)', async () => {
    await renderSelectedChat()
    await waitFor(() => expect(app.actions.onChanged).toHaveBeenCalled())
    expect(screen.queryByRole('button', { name: 'Dev server' })).toBeNull()
    const fileAction: ActionControl = {
      ...buildAction,
      id: 'file:p1:dev',
      source: 'file',
      scope: 'project',
      projectId: 'p1',
      title: 'Dev server',
      command: 'pnpm dev',
      fileRevision: 2,
      trusted: false,
    }
    vi.mocked(app.actions.list).mockResolvedValue({
      actions: [fileAction],
      files: [{ projectId: 'p1', state: 'ok', revision: 2, message: null }],
    })
    const listener = vi.mocked(app.actions.onChanged).mock.calls.at(-1)?.[0]
    act(() => listener?.({ projectId: 'p1' }))
    expect(await screen.findByRole('button', { name: 'Dev server' })).toBeTruthy()
  })

  it('orders configured actions after both fixed groups and polls completion', async () => {
    const idle = {
      status: 'idle' as const,
      exitCode: null,
      completedAt: null,
      error: null,
    }
    vi.mocked(app.actions.list).mockResolvedValue({ actions: [buildAction], files: [] })
    vi.mocked(app.actions.status).mockResolvedValue(idle)
    vi.mocked(app.actions.execute).mockImplementation(async () => {
      vi.mocked(app.actions.status).mockResolvedValue({
        status: 'failed',
        exitCode: 7,
        completedAt: '2026-09-27T15:00:00Z',
        error: null,
      })
      return { status: 'running', exitCode: null, completedAt: null, error: null }
    })
    await renderSelectedChat()
    await waitFor(() => expect(app.actions.status).toHaveBeenCalledWith('a1'))
    await act(async () => {
      await Promise.resolve()
    })
    const row = screen.getByTestId(TEST_ID.actionRowSlot)
    expect(
      [...row.querySelectorAll('button')].map(
        (button) => button.getAttribute('aria-label') ?? button.textContent,
      ),
    ).toEqual(['New session', 'Handoff', 'Resume', 'Stop', 'Continue', 'Copy', 'Paste', 'Build'])
    expect(app.actions.execute).not.toHaveBeenCalled()
    const statusReadsAtIdle = vi.mocked(app.actions.status).mock.calls.length
    fireEvent.click(screen.getByRole('button', { name: 'Build' }))
    await waitFor(() => expect(app.actions.execute).toHaveBeenCalledWith('a1', 'p1', false))
    await waitFor(
      () =>
        expect(screen.getByRole('button', { name: /Build/ }).getAttribute('data-status')).toBe(
          'failed',
        ),
      { timeout: 1500 },
    )
    expect(vi.mocked(app.actions.status).mock.calls.length).toBeGreaterThan(statusReadsAtIdle)
    expect(screen.getByRole('button', { name: /Build/ }).getAttribute('title')).toContain(
      'Exit code: 7',
    )
  })

  it('asks before a confirmation action and does not execute on cancel', async () => {
    vi.mocked(app.actions.list).mockResolvedValue({
      actions: [{ ...buildAction, confirm: true }],
      files: [],
    })
    await renderSelectedChat()
    fireEvent.click(screen.getByRole('button', { name: 'Build' }))
    expect(screen.getByRole('dialog', { name: 'Run Build?' })).toBeTruthy()
    fireEvent.click(screen.getByTestId(TEST_ID.confirmDialogCancel))
    expect(app.actions.execute).not.toHaveBeenCalled()

    vi.mocked(app.actions.execute).mockResolvedValue({
      status: 'success',
      exitCode: 0,
      completedAt: '2026-09-27T15:00:00Z',
      error: null,
    })
    fireEvent.click(screen.getByRole('button', { name: 'Build' }))
    fireEvent.click(screen.getByTestId(TEST_ID.confirmDialogConfirm))
    await waitFor(() => expect(app.actions.execute).toHaveBeenCalledWith('a1', 'p1', true))
  })

  it('delivers a new-terminal command once after the chat view is ready, with configured cwd', async () => {
    const action = {
      ...buildAction,
      runMode: 'new-terminal' as const,
      command: 'pnpm dev',
      cwd: 'D:/code/demo/app',
    }
    vi.mocked(app.actions.list).mockResolvedValue({ actions: [action], files: [] })
    vi.mocked(app.actions.execute).mockResolvedValue({
      status: 'success',
      exitCode: null,
      completedAt: '2026-09-27T15:00:00Z',
      error: null,
      chat: chatTwo,
      terminalCommand: 'pnpm dev',
      terminalCwd: action.cwd,
    })
    await renderSelectedChat()
    let finishSpawn: ((id: string) => void) | undefined
    vi.mocked(app.terminals.create).mockImplementation((chatId) =>
      chatId === 't2'
        ? new Promise<string>((resolve) => {
            finishSpawn = resolve
          })
        : Promise.resolve(chatId),
    )
    fireEvent.click(screen.getByRole('button', { name: 'Build' }))
    await waitFor(() =>
      expect(screen.getByTestId(testIdFor.chatRow('t2')).getAttribute('data-selected')).toBe(
        'true',
      ),
    )
    await waitFor(() => expect(app.terminals.create).toHaveBeenCalledWith('t2', 'D:/code/demo/app'))
    expect(vi.mocked(app.terminals.write).mock.calls.filter(([id]) => id === 't2')).toHaveLength(0)
    fireEvent.click(screen.getByTestId(testIdFor.chatRow('t1')))
    await act(async () => {
      finishSpawn?.('t2')
    })
    // The session exists, but the shell has not drawn its prompt yet.
    expect(vi.mocked(app.terminals.write).mock.calls.filter(([id]) => id === 't2')).toHaveLength(0)
    await emitShellPrompt(app, 't2')
    await waitFor(() => expect(app.terminals.write).toHaveBeenCalledWith('t2', 'pnpm dev'))
    expect(app.terminals.write).toHaveBeenCalledWith('t2', '\r')
    expect(vi.mocked(app.terminals.write).mock.calls.filter(([id]) => id === 't2')).toHaveLength(2)
    const subscribedAt = vi.mocked(app.terminals.onData).mock.invocationCallOrder[
      vi.mocked(app.terminals.onData).mock.calls.findIndex(([id]) => id === 't2')
    ]
    const wroteAt = vi.mocked(app.terminals.write).mock.invocationCallOrder[
      vi.mocked(app.terminals.write).mock.calls.findIndex(([id]) => id === 't2')
    ]
    expect(subscribedAt).toBeLessThan(wroteAt)
    expect(screen.getByTestId(testIdFor.chatRow('t1')).getAttribute('data-selected')).toBe('true')
  })

  it('shows a notice when the new-terminal command cannot be written and keeps the chat', async () => {
    const action = {
      ...buildAction,
      runMode: 'new-terminal' as const,
      command: 'pnpm dev',
      cwd: 'D:/code/demo/app',
    }
    vi.mocked(app.actions.list).mockResolvedValue({ actions: [action], files: [] })
    vi.mocked(app.actions.execute).mockResolvedValue({
      status: 'success',
      exitCode: null,
      completedAt: '2026-09-27T15:00:00Z',
      error: null,
      chat: chatTwo,
      terminalCommand: 'pnpm dev',
      terminalCwd: action.cwd,
    })
    vi.mocked(app.terminals.write).mockImplementation(async (chatId) => {
      if (chatId === 't2') {
        throw { nekodeAppError: true, code: 'not_found', message: 'Session ended.' }
      }
    })
    await renderSelectedChat()
    fireEvent.click(screen.getByRole('button', { name: 'Build' }))
    await emitShellPrompt(app, 't2')
    expect((await screen.findByTestId(TEST_ID.actionNotice)).textContent).toContain(
      'Session ended.',
    )
    expect(screen.getByTestId(testIdFor.chatRow('t2'))).toBeTruthy()
    expect(vi.mocked(app.chats.remove)).not.toHaveBeenCalled()
    // Split-write submission: the line, then the CR as its own write.
    expect(vi.mocked(app.terminals.write).mock.calls).toContainEqual(['t2', 'pnpm dev'])
    expect(vi.mocked(app.terminals.write).mock.calls).toContainEqual(['t2', '\r'])
  })

  it('prunes staged new-terminal command when chat closes before terminal is ready', async () => {
    const action = {
      ...buildAction,
      runMode: 'new-terminal' as const,
      command: 'pnpm dev',
      cwd: 'D:/code/demo/app',
    }
    vi.mocked(app.actions.list).mockResolvedValue({ actions: [action], files: [] })
    vi.mocked(app.actions.execute).mockResolvedValue({
      status: 'success',
      exitCode: null,
      completedAt: '2026-09-27T15:00:00Z',
      error: null,
      chat: chatTwo,
      terminalCommand: 'pnpm dev',
      terminalCwd: action.cwd,
    })
    await renderSelectedChat()
    let finishSpawn: ((id: string) => void) | undefined
    vi.mocked(app.terminals.create).mockImplementation((chatId) =>
      chatId === 't2'
        ? new Promise<string>((resolve) => {
            finishSpawn = resolve
          })
        : Promise.resolve(chatId),
    )
    fireEvent.click(screen.getByRole('button', { name: 'Build' }))
    await waitFor(() =>
      expect(screen.getByTestId(testIdFor.chatRow('t2')).getAttribute('data-selected')).toBe(
        'true',
      ),
    )

    // Chat t2 is closed before the terminal finishes spawning / becoming ready
    fireEvent.mouseOver(screen.getByTestId(testIdFor.chatRow('t2')))
    fireEvent.click(screen.getByTestId(testIdFor.chatClose('t2')))
    fireEvent.click(await screen.findByTestId(TEST_ID.confirmDialogConfirm))
    await waitFor(() => expect(app.chats.remove).toHaveBeenCalledWith('t2'))
    await waitFor(() => expect(screen.queryByTestId(testIdFor.chatRow('t2'))).toBeNull())

    // Now spawn resolves late: the staged command must have been pruned, so nothing is written
    await act(async () => {
      finishSpawn?.('t2')
    })
    expect(vi.mocked(app.terminals.write).mock.calls.filter(([id]) => id === 't2')).toHaveLength(0)
  })

  it('prunes staged new-terminal command when its project is removed before terminal is ready', async () => {
    const action = {
      ...buildAction,
      runMode: 'new-terminal' as const,
      command: 'pnpm dev',
      cwd: 'D:/code/demo/app',
    }
    vi.mocked(app.actions.list).mockResolvedValue({ actions: [action], files: [] })
    vi.mocked(app.actions.execute).mockResolvedValue({
      status: 'success',
      exitCode: null,
      completedAt: '2026-09-27T15:00:00Z',
      error: null,
      chat: chatTwo,
      terminalCommand: 'pnpm dev',
      terminalCwd: action.cwd,
    })
    await renderSelectedChat()
    let finishSpawn: ((id: string) => void) | undefined
    vi.mocked(app.terminals.create).mockImplementation((chatId) =>
      chatId === 't2'
        ? new Promise<string>((resolve) => {
            finishSpawn = resolve
          })
        : Promise.resolve(chatId),
    )
    fireEvent.click(screen.getByRole('button', { name: 'Build' }))
    await waitFor(() =>
      expect(screen.getByTestId(testIdFor.chatRow('t2')).getAttribute('data-selected')).toBe(
        'true',
      ),
    )

    // Project p1 is removed while the terminal spawn is still pending
    fireEvent.contextMenu(getByTestIdString(testIdFor.projectRow('p1')))
    fireEvent.click(await screen.findByTestId(testIdFor.removeProject('p1')))
    await waitFor(() => expect(app.projects.remove).toHaveBeenCalledWith('p1'))

    // Now spawn resolves late: staged command was pruned, so nothing is written
    await act(async () => {
      finishSpawn?.('t2')
    })
    expect(vi.mocked(app.terminals.write).mock.calls.filter(([id]) => id === 't2')).toHaveLength(0)
  })

  it('delivers a bottom-terminal command into a new bottom tab after it is ready, without changing the selected chat', async () => {
    const action = {
      ...buildAction,
      runMode: 'bottom-terminal' as const,
      command: 'pnpm test',
      cwd: 'D:/code/demo/app',
    }
    vi.mocked(app.actions.list).mockResolvedValue({ actions: [action], files: [] })
    vi.mocked(app.actions.execute).mockResolvedValue({
      status: 'success',
      exitCode: null,
      completedAt: '2026-09-27T15:00:00Z',
      error: null,
      bottomTabId: 'bottom:p1:tab-1',
      terminalCommand: 'pnpm test',
      terminalCwd: 'D:/code/demo/app',
    })
    await renderSelectedChat()
    // Hold the new tab's terminal spawn until we know the write waits for it.
    let finishSpawn: ((id: string) => void) | undefined
    vi.mocked(app.terminals.create).mockImplementation((id) =>
      id.startsWith('bottom:')
        ? new Promise<string>((resolve) => {
            finishSpawn = resolve
          })
        : Promise.resolve(id),
    )
    const selectedChatBefore = vi
      .mocked(app.state.set)
      .mock.calls.filter(([key]) => key === APP_STATE_KEY.selectedChatId).length

    fireEvent.click(screen.getByRole('button', { name: 'Build' }))
    await waitFor(() => expect(app.actions.execute).toHaveBeenCalledWith('a1', 'p1', false))
    // The panel opened and exactly one new bottom tab exists, selected in the
    // strip. It is not a chat: chats.create never ran, the selection keeps t1.
    await waitFor(() =>
      expect(
        screen.getByTestId(testIdFor.bottomTab('bottom:p1:tab-1')).getAttribute('data-selected'),
      ).toBe('true'),
    )
    expect(bottomRegion().style.display).not.toBe('none')
    expect(app.chats.create).not.toHaveBeenCalled()
    expect(screen.getByTestId(testIdFor.chatRow('t1')).getAttribute('data-selected')).toBe('true')
    const selectedChatAfter = vi
      .mocked(app.state.set)
      .mock.calls.filter(([key]) => key === APP_STATE_KEY.selectedChatId).length
    expect(selectedChatAfter).toBe(selectedChatBefore)
    expect(app.terminals.create).toHaveBeenCalledWith('bottom:p1:tab-1', 'D:/code/demo/app')

    // Before the terminal view is subscribed and ready, nothing is written.
    expect(vi.mocked(app.terminals.write).mock.calls).toHaveLength(0)
    await act(async () => {
      finishSpawn?.('bottom:p1:tab-1')
    })
    expect(vi.mocked(app.terminals.write).mock.calls).toHaveLength(0)
    await emitShellPrompt(app, 'bottom:p1:tab-1')
    // Exact bytes: the command, then CR 0x0D as its own write (split-write
    // submission), each exactly once.
    await waitFor(() =>
      expect(app.terminals.write).toHaveBeenCalledWith('bottom:p1:tab-1', 'pnpm test'),
    )
    expect(app.terminals.write).toHaveBeenCalledWith('bottom:p1:tab-1', '\r')
    expect(vi.mocked(app.terminals.write).mock.calls).toEqual([
      ['bottom:p1:tab-1', 'pnpm test'],
      ['bottom:p1:tab-1', '\r'],
    ])
    const subscribedAt = vi.mocked(app.terminals.onData).mock.invocationCallOrder[
      vi.mocked(app.terminals.onData).mock.calls.findIndex(([id]) => id === 'bottom:p1:tab-1')
    ]
    const wroteAt = vi.mocked(app.terminals.write).mock.invocationCallOrder[
      vi.mocked(app.terminals.write).mock.calls.findIndex(([id]) => id === 'bottom:p1:tab-1')
    ]
    expect(subscribedAt).toBeLessThan(wroteAt)
  })

  it('shows a notice when the bottom-terminal command cannot be written and keeps the tab', async () => {
    const action = {
      ...buildAction,
      runMode: 'bottom-terminal' as const,
      command: 'pnpm test',
      cwd: 'D:/code/demo/app',
    }
    vi.mocked(app.actions.list).mockResolvedValue({ actions: [action], files: [] })
    vi.mocked(app.actions.execute).mockResolvedValue({
      status: 'success',
      exitCode: null,
      completedAt: '2026-09-27T15:00:00Z',
      error: null,
      bottomTabId: 'bottom:p1:tab-1',
      terminalCommand: 'pnpm test',
      terminalCwd: 'D:/code/demo/app',
    })
    await renderSelectedChat()
    vi.mocked(app.terminals.write).mockImplementation(async (id) => {
      if (id.startsWith('bottom:')) {
        throw { nekodeAppError: true, code: 'not_found', message: 'Session ended.' }
      }
    })
    fireEvent.click(screen.getByRole('button', { name: 'Build' }))
    await emitShellPrompt(app, 'bottom:p1:tab-1')
    expect((await screen.findByTestId(TEST_ID.actionNotice)).textContent).toContain(
      'Session ended.',
    )
    // The failed write leaves the new tab in place (spec Errors).
    expect(screen.getByTestId(testIdFor.bottomTab('bottom:p1:tab-1'))).toBeTruthy()
    expect(app.chats.remove).not.toHaveBeenCalled()
  })

  it('bottom-terminal confirmation cancel creates no tab and does not open the panel', async () => {
    const action = {
      ...buildAction,
      runMode: 'bottom-terminal' as const,
      confirm: true,
      command: 'pnpm test',
    }
    vi.mocked(app.actions.list).mockResolvedValue({ actions: [action], files: [] })
    await renderSelectedChat()
    fireEvent.click(screen.getByRole('button', { name: 'Build' }))
    expect(screen.getByRole('dialog', { name: 'Run Build?' })).toBeTruthy()
    fireEvent.click(screen.getByTestId(TEST_ID.confirmDialogCancel))
    expect(app.actions.execute).not.toHaveBeenCalled()
    expect(bottomRegion().style.display).toBe('none')
    expect(app.terminals.shellName).not.toHaveBeenCalled()
    expect(bottomCreateIds(app)).toEqual([])
  })

  it('runs a modal action after confirmation and readiness, preserves workspace, restores focus, and starts fresh on reopen', async () => {
    const action = {
      ...buildAction,
      runMode: 'modal' as const,
      confirm: true,
      title: 'Inspect',
      command: 'pnpm check',
      cwd: 'D:/code/demo/app',
    }
    vi.mocked(app.actions.list).mockResolvedValue({ actions: [action], files: [] })
    vi.mocked(app.actions.execute)
      .mockResolvedValueOnce({
        status: 'success',
        exitCode: null,
        completedAt: '2026-12-03T18:00:00Z',
        error: null,
        modalTerminal: {
          id: 'bottom:p1:modal-1',
          title: 'Inspect',
          command: 'pnpm check',
          cwd: 'D:/code/demo/app',
        },
      })
      .mockResolvedValueOnce({
        status: 'success',
        exitCode: null,
        completedAt: '2026-12-03T18:01:00Z',
        error: null,
        modalTerminal: {
          id: 'bottom:p1:modal-2',
          title: 'Inspect',
          command: 'pnpm check',
          cwd: 'D:/code/demo/app',
        },
      })
    await renderSelectedChat()
    let finishSpawn: ((id: string) => void) | undefined
    vi.mocked(app.terminals.create).mockImplementation((id) =>
      id === 'bottom:p1:modal-1'
        ? new Promise<string>((resolve) => {
            finishSpawn = resolve
          })
        : Promise.resolve(id),
    )

    const invoker = screen.getByRole('button', { name: 'Inspect' })
    invoker.focus()
    fireEvent.click(invoker)
    expect(screen.getByRole('dialog', { name: 'Run Inspect?' })).toBeTruthy()
    fireEvent.click(screen.getByTestId(TEST_ID.confirmDialogCancel))
    expect(app.actions.execute).not.toHaveBeenCalled()
    expect(bottomCreateIds(app)).toEqual([])
    expect(document.activeElement).toBe(invoker)

    fireEvent.click(invoker)
    fireEvent.click(screen.getByTestId(TEST_ID.confirmDialogConfirm))
    await waitFor(() => expect(app.actions.execute).toHaveBeenCalledWith('a1', 'p1', true))

    const dialog = await screen.findByRole('dialog', { name: 'Inspect' })
    expect(app.chats.create).not.toHaveBeenCalled()
    expect(bottomRegion().style.display).toBe('none')
    expect(screen.getByTestId(testIdFor.chatRow('t1')).getAttribute('data-selected')).toBe('true')
    expect(app.terminals.create).toHaveBeenCalledWith('bottom:p1:modal-1', 'D:/code/demo/app')
    // Wait for readiness: nothing is written before terminals.create resolves.
    expect(vi.mocked(app.terminals.write).mock.calls).toEqual([])

    const modalXterm = mockTerminalInstances.at(-1)
    expect(modalXterm?.focus).toHaveBeenCalled()
    expect(document.activeElement).toBe(modalXterm?.textarea)

    // Cancel (Escape) and backdrop click keep the modal open.
    const cancelEvent = new Event('cancel', { cancelable: true })
    dialog.dispatchEvent(cancelEvent)
    expect(cancelEvent.defaultPrevented).toBe(true)
    fireEvent.mouseDown(dialog)
    fireEvent.click(dialog)
    expect(screen.getByRole('dialog', { name: 'Inspect' })).toBeTruthy()

    // Shift+Tab from the terminal moves keyboard focus to the close control.
    const closeBtn = within(dialog).getByRole('button', { name: 'Close terminal' })
    fireEvent.keyDown(modalXterm?.textarea as HTMLTextAreaElement, { key: 'Tab', shiftKey: true })
    expect(document.activeElement).toBe(closeBtn)

    await act(async () => {
      finishSpawn?.('bottom:p1:modal-1')
    })
    expect(vi.mocked(app.terminals.write).mock.calls).toEqual([])
    await emitShellPrompt(app, 'bottom:p1:modal-1')
    await waitFor(() =>
      expect(vi.mocked(app.terminals.write).mock.calls).toEqual([
        ['bottom:p1:modal-1', 'pnpm check'],
        ['bottom:p1:modal-1', '\r'],
      ]),
    )
    const subscribedAt = vi.mocked(app.terminals.onData).mock.invocationCallOrder[
      vi.mocked(app.terminals.onData).mock.calls.findIndex(([id]) => id === 'bottom:p1:modal-1')
    ]
    const wroteAt = vi.mocked(app.terminals.write).mock.invocationCallOrder[
      vi.mocked(app.terminals.write).mock.calls.findIndex(([id]) => id === 'bottom:p1:modal-1')
    ]
    expect(subscribedAt).toBeLessThan(wroteAt)

    fireEvent.click(closeBtn)
    await waitFor(() => expect(app.terminals.terminate).toHaveBeenCalledWith('bottom:p1:modal-1'))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Inspect' })).toBeNull())
    expect(document.activeElement).toBe(invoker)

    // Reopening creates a fresh session.
    fireEvent.click(invoker)
    fireEvent.click(screen.getByTestId(TEST_ID.confirmDialogConfirm))
    await screen.findByRole('dialog', { name: 'Inspect' })
    await waitFor(() =>
      expect(app.terminals.create).toHaveBeenCalledWith('bottom:p1:modal-2', 'D:/code/demo/app'),
    )
  })

  it('closing a modal during pending startup terminates the session and writes nothing when create resolves late', async () => {
    const action = {
      ...buildAction,
      runMode: 'modal' as const,
      title: 'Inspect',
      command: 'pnpm check',
      cwd: 'D:/code/demo/app',
    }
    vi.mocked(app.actions.list).mockResolvedValue({ actions: [action], files: [] })
    vi.mocked(app.actions.execute).mockResolvedValue({
      status: 'success',
      exitCode: null,
      completedAt: '2026-12-03T18:00:00Z',
      error: null,
      modalTerminal: {
        id: 'bottom:p1:modal-race',
        title: 'Inspect',
        command: 'pnpm check',
        cwd: 'D:/code/demo/app',
      },
    })
    await renderSelectedChat()
    let finishSpawn: ((id: string) => void) | undefined
    vi.mocked(app.terminals.create).mockImplementation((id) =>
      id === 'bottom:p1:modal-race'
        ? new Promise<string>((resolve) => {
            finishSpawn = resolve
          })
        : Promise.resolve(id),
    )

    fireEvent.click(await screen.findByRole('button', { name: 'Inspect' }))
    const dialog = await screen.findByRole('dialog', { name: 'Inspect' })
    // The dialog can commit before ChatTerminal's mount effect calls
    // terminals.create, so wait for the pending startup instead of assuming
    // the effect already ran (the flake behind NEKODE-255).
    await waitFor(() =>
      expect(app.terminals.create).toHaveBeenCalledWith('bottom:p1:modal-race', 'D:/code/demo/app'),
    )
    expect(finishSpawn).toBeDefined()

    fireEvent.click(within(dialog).getByRole('button', { name: 'Close terminal' }))
    await waitFor(() =>
      expect(app.terminals.terminate).toHaveBeenCalledWith('bottom:p1:modal-race'),
    )
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Inspect' })).toBeNull())

    await act(async () => {
      finishSpawn?.('bottom:p1:modal-race')
    })
    expect(vi.mocked(app.terminals.write).mock.calls).toEqual([])
  })

  it('surfaces first-write and second-write failures and keeps modal output after shell exit', async () => {
    const action = {
      ...buildAction,
      runMode: 'modal' as const,
      title: 'Inspect',
      command: 'pnpm check',
      cwd: 'D:/code/demo/app',
    }
    vi.mocked(app.actions.list).mockResolvedValue({ actions: [action], files: [] })
    vi.mocked(app.actions.execute)
      .mockResolvedValueOnce({
        status: 'success',
        exitCode: null,
        completedAt: '2026-12-03T18:00:00Z',
        error: null,
        modalTerminal: {
          id: 'bottom:p1:modal-w1',
          title: 'Inspect',
          command: 'pnpm check',
          cwd: 'D:/code/demo/app',
        },
      })
      .mockResolvedValueOnce({
        status: 'success',
        exitCode: null,
        completedAt: '2026-12-03T18:01:00Z',
        error: null,
        modalTerminal: {
          id: 'bottom:p1:modal-w2',
          title: 'Inspect',
          command: 'pnpm check',
          cwd: 'D:/code/demo/app',
        },
      })
      .mockResolvedValueOnce({
        status: 'success',
        exitCode: null,
        completedAt: '2026-12-03T18:02:00Z',
        error: null,
        modalTerminal: {
          id: 'bottom:p1:modal-exit',
          title: 'Inspect',
          command: 'pnpm check',
          cwd: 'D:/code/demo/app',
        },
      })
    let modalExitListener: ((code: number) => void) | undefined
    vi.mocked(app.terminals.onExit).mockImplementation((id, listener) => {
      if (id === 'bottom:p1:modal-exit') modalExitListener = listener
      return () => undefined
    })
    await renderSelectedChat()

    // 1. First write failure: cancels delayed CR and shows alert inside dialog.
    window.NEKODE_PROMPT_SUBMIT_GAP_MS = 50
    try {
      vi.mocked(app.terminals.write).mockRejectedValueOnce({
        nekodeAppError: true,
        code: 'conflict',
        message: 'First write failed.',
      })
      fireEvent.click(screen.getByRole('button', { name: 'Inspect' }))
      const firstDialog = await screen.findByRole('dialog', { name: 'Inspect' })
      await emitShellPrompt(app, 'bottom:p1:modal-w1')
      expect((await within(firstDialog).findByRole('alert')).textContent).toBe(
        'First write failed.',
      )
      await new Promise((resolve) => setTimeout(resolve, 80))
      expect(
        vi.mocked(app.terminals.write).mock.calls.filter(([id]) => id === 'bottom:p1:modal-w1'),
      ).toEqual([['bottom:p1:modal-w1', 'pnpm check']])
      fireEvent.click(within(firstDialog).getByRole('button', { name: 'Close terminal' }))
      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Inspect' })).toBeNull())
    } finally {
      window.NEKODE_PROMPT_SUBMIT_GAP_MS = 0
    }

    // 2. Second write (CR) failure: shows alert inside dialog.
    vi.mocked(app.terminals.write).mockResolvedValueOnce(undefined).mockRejectedValueOnce({
      nekodeAppError: true,
      code: 'conflict',
      message: 'Second write failed.',
    })
    fireEvent.click(screen.getByRole('button', { name: 'Inspect' }))
    const secondDialog = await screen.findByRole('dialog', { name: 'Inspect' })
    await emitShellPrompt(app, 'bottom:p1:modal-w2')
    expect((await within(secondDialog).findByRole('alert')).textContent).toBe(
      'Second write failed.',
    )
    fireEvent.click(within(secondDialog).getByRole('button', { name: 'Close terminal' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Inspect' })).toBeNull())

    // 3. Shell exits first: dialog stays visible with exit status until closed.
    vi.mocked(app.terminals.write).mockResolvedValue(undefined)
    fireEvent.click(screen.getByRole('button', { name: 'Inspect' }))
    const exitDialog = await screen.findByRole('dialog', { name: 'Inspect' })
    await waitFor(() => expect(modalExitListener).toBeDefined())
    act(() => {
      modalExitListener?.(0)
    })
    // The live region of the toasts stands in the open dialog too.
    await waitFor(() =>
      expect(
        within(exitDialog)
          .getAllByRole('status')
          .map((element) => element.textContent),
      ).toContain('Terminal exited (0).'),
    )
    fireEvent.click(within(exitDialog).getByRole('button', { name: 'Close terminal' }))
    await waitFor(() =>
      expect(app.terminals.terminate).toHaveBeenCalledWith('bottom:p1:modal-exit'),
    )
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Inspect' })).toBeNull())
  })

  it('prevents native Escape dismissal outside the terminal and cleans up if the dialog closes unexpectedly', async () => {
    const action = {
      ...buildAction,
      runMode: 'modal' as const,
      title: 'Inspect',
      command: 'pnpm check',
      cwd: 'D:/code/demo/app',
    }
    vi.mocked(app.actions.list).mockResolvedValue({ actions: [action], files: [] })
    vi.mocked(app.actions.execute)
      .mockResolvedValueOnce({
        status: 'success',
        exitCode: null,
        completedAt: '2026-12-03T18:00:00Z',
        error: null,
        modalTerminal: {
          id: 'bottom:p1:modal-native-1',
          title: 'Inspect',
          command: 'pnpm check',
          cwd: 'D:/code/demo/app',
        },
      })
      .mockResolvedValueOnce({
        status: 'success',
        exitCode: null,
        completedAt: '2026-12-03T18:01:00Z',
        error: null,
        modalTerminal: {
          id: 'bottom:p1:modal-native-2',
          title: 'Inspect',
          command: 'pnpm check',
          cwd: 'D:/code/demo/app',
        },
      })
    await renderSelectedChat()

    const invoker = screen.getByRole('button', { name: 'Inspect' })
    fireEvent.click(invoker)
    const dialog = (await screen.findByRole('dialog', { name: 'Inspect' })) as HTMLDialogElement
    expect(dialog.getAttribute('closedby')).toBe('none')

    // Escape while focus is on the close control must not trigger native dismissal.
    const closeBtn = within(dialog).getByRole('button', { name: 'Close terminal' })
    closeBtn.focus()
    const escapeEvent = new KeyboardEvent('keydown', {
      key: 'Escape',
      bubbles: true,
      cancelable: true,
    })
    closeBtn.dispatchEvent(escapeEvent)
    expect(escapeEvent.defaultPrevented).toBe(true)
    expect(screen.getByRole('dialog', { name: 'Inspect' })).toBeTruthy()

    // Even if the native dialog closes unexpectedly, terminate the PTY and clear
    // modalTerminal so subsequent modal actions stay unblocked.
    dialog.close()
    dialog.dispatchEvent(new Event('close'))
    await waitFor(() =>
      expect(app.terminals.terminate).toHaveBeenCalledWith('bottom:p1:modal-native-1'),
    )
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Inspect' })).toBeNull())

    fireEvent.click(invoker)
    await screen.findByRole('dialog', { name: 'Inspect' })
    await waitFor(() =>
      expect(app.terminals.create).toHaveBeenCalledWith(
        'bottom:p1:modal-native-2',
        'D:/code/demo/app',
      ),
    )
  })

  it('submits, ignores stale open-dialog close events, and closes normally under React.StrictMode', async () => {
    const action = {
      ...buildAction,
      runMode: 'modal' as const,
      title: 'Inspect',
      command: 'pnpm check',
      cwd: 'D:/code/demo/app',
    }
    vi.mocked(app.projects.list).mockResolvedValue([projectA])
    vi.mocked(app.chats.list).mockResolvedValue([chatOne])
    vi.mocked(app.actions.list).mockResolvedValue({ actions: [action], files: [] })
    vi.mocked(app.state.get).mockImplementation(async (key) =>
      key === APP_STATE_KEY.selectedProjectId
        ? 'p1'
        : key === APP_STATE_KEY.selectedChatId
          ? 't1'
          : null,
    )
    vi.mocked(app.actions.execute).mockResolvedValue({
      status: 'success',
      exitCode: null,
      completedAt: '2026-12-03T18:00:00Z',
      error: null,
      modalTerminal: {
        id: 'bottom:p1:modal-strict',
        title: 'Inspect',
        command: 'pnpm check',
        cwd: 'D:/code/demo/app',
      },
    })
    render(
      <StrictMode>
        <App app={app} />
      </StrictMode>,
    )
    await waitFor(() => expect(app.terminals.create).toHaveBeenCalledWith('t1', projectA.path))

    fireEvent.click(screen.getByRole('button', { name: 'Inspect' }))
    const dialog = (await screen.findByRole('dialog', { name: 'Inspect' })) as HTMLDialogElement
    await emitShellPrompt(app, 'bottom:p1:modal-strict')
    await waitFor(() =>
      expect(
        vi.mocked(app.terminals.write).mock.calls.filter(([id]) => id === 'bottom:p1:modal-strict'),
      ).toEqual([
        ['bottom:p1:modal-strict', 'pnpm check'],
        ['bottom:p1:modal-strict', '\r'],
      ]),
    )

    // A stale async close event queued by StrictMode's cleanup dialog.close()
    // arrives while the reopened dialog is open and must not terminate it.
    expect(dialog.open).toBe(true)
    dialog.dispatchEvent(new Event('close'))
    expect(app.terminals.terminate).not.toHaveBeenCalledWith('bottom:p1:modal-strict')
    expect(screen.getByRole('dialog', { name: 'Inspect' })).toBeTruthy()

    fireEvent.click(within(dialog).getByRole('button', { name: 'Close terminal' }))
    await waitFor(() =>
      expect(app.terminals.terminate).toHaveBeenCalledWith('bottom:p1:modal-strict'),
    )
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Inspect' })).toBeNull())
  })

  it('keeps global actions and swaps project actions with the active project', async () => {
    const lint = {
      ...buildAction,
      id: 'g1',
      scope: 'global' as const,
      projectId: null,
      title: 'Lint',
      command: 'pnpm lint',
      sortOrder: 0,
    }
    const other = { ...buildAction, id: 'a2', projectId: 'p2', title: 'Test', sortOrder: 2 }
    vi.mocked(app.projects.list).mockResolvedValue([projectA, projectNoRuntime])
    vi.mocked(app.actions.list).mockResolvedValue({
      actions: [lint, buildAction, other],
      files: [],
    })
    render(<App app={app} />)
    openProjectHome(await screen.findByTestId(testIdFor.projectSelect('p1')))
    await waitFor(() =>
      expect(
        [...screen.getByTestId(TEST_ID.actionRowSlot).querySelectorAll('button')].map(
          (button) => button.getAttribute('aria-label') ?? button.textContent,
        ),
      ).toEqual([
        'New session',
        'Handoff',
        'Resume',
        'Stop',
        'Continue',
        'Copy',
        'Paste',
        'Task progress',
        'Lint',
        'Build',
      ]),
    )
    openProjectHome(screen.getByTestId(testIdFor.projectSelect('p2')))
    await waitFor(() =>
      expect(
        [...screen.getByTestId(TEST_ID.actionRowSlot).querySelectorAll('button')].map(
          (button) => button.getAttribute('aria-label') ?? button.textContent,
        ),
      ).toEqual([
        'New session',
        'Handoff',
        'Resume',
        'Stop',
        'Continue',
        'Copy',
        'Paste',
        'Task progress',
        'Lint',
        'Test',
      ]),
    )
  })

  it('action bar new session button creates a chat in the selected project', async () => {
    vi.mocked(app.projects.list).mockResolvedValue([projectA])
    render(<App app={app} />)
    openProjectHome(await screen.findByTestId(testIdFor.projectSelect('p1')))

    const newSessionBtn = screen.getByTestId(TEST_ID.actionNewChat)
    expect(newSessionBtn).toBeTruthy()
    fireEvent.click(newSessionBtn)
    await waitFor(() => expect(app.chats.create).toHaveBeenCalledWith('p1'))
  })

  it('derives the icon picker mode from the stored icon and saves presets and emoji', async () => {
    vi.mocked(app.projects.list).mockResolvedValue([projectA])
    render(<App app={app} />)
    openProjectHome(await screen.findByTestId(testIdFor.projectSelect('p1')))
    fireEvent.click(screen.getByRole('button', { name: 'Project Settings' }))
    fireEvent.click(screen.getByTestId(TEST_ID.settingsActionsTab))
    fireEvent.click(screen.getByRole('button', { name: 'Add action' }))
    const select = screen.getByTestId(TEST_ID.settingsActionIconSelect)
    // Null icon ("none") is the default; the emoji input stays hidden.
    expect((select as HTMLSelectElement).value).toBe('none')
    expect(screen.queryByTestId(TEST_ID.settingsActionIconEmoji)).toBeNull()
    // A preset name re-opens as that preset and saves the name back.
    fireEvent.change(select, { target: { value: 'build' } })
    expect((select as HTMLSelectElement).value).toBe('build')
    expect(screen.queryByTestId(TEST_ID.settingsActionIconEmoji)).toBeNull()
    fireEvent.change(screen.getByLabelText('Title (required)'), { target: { value: 'Build' } })
    fireEvent.change(screen.getByLabelText('Command (required)'), {
      target: { value: 'pnpm build' },
    })
    vi.mocked(app.actions.create).mockResolvedValue({ ...buildAction, icon: 'build' })
    vi.mocked(app.actions.list).mockResolvedValue({
      actions: [{ ...buildAction, icon: 'build' }],
      files: [],
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save action' }))
    await waitFor(() =>
      expect(app.actions.create).toHaveBeenCalledWith(expect.objectContaining({ icon: 'build' })),
    )
    // The action row renders the preset as a glyph, not as text.
    const row = await screen.findByRole('button', { name: 'Build' })
    expect(row.querySelector('svg')).not.toBeNull()
  })

  it('renders a non-palette icon value as a literal custom emoji on the action row', async () => {
    vi.mocked(app.projects.list).mockResolvedValue([projectA])
    vi.mocked(app.actions.list).mockResolvedValue({
      actions: [{ ...buildAction, icon: '🚀' }],
      files: [],
    })
    render(<App app={app} />)
    openProjectHome(await screen.findByTestId(testIdFor.projectSelect('p1')))
    fireEvent.click(screen.getByRole('button', { name: 'Project Settings' }))
    fireEvent.click(screen.getByTestId(TEST_ID.settingsActionsTab))
    // The emoji renders literally on the action row, aria-hidden (excluded
    // from the accessible name); no duplicate svg status icon is rendered. The
    // reopen-as-custom form contract lives in ActionSettings.test.tsx.
    const row = screen.getByRole('button', { name: 'Build' })
    expect(row.textContent).toContain('🚀')
    expect(row.querySelectorAll('svg')).toHaveLength(0)
  })

  it('validates the form and reflects saved actions immediately', async () => {
    vi.mocked(app.projects.list).mockResolvedValue([projectA])
    render(<App app={app} />)
    openProjectHome(await screen.findByTestId(testIdFor.projectSelect('p1')))
    fireEvent.click(screen.getByRole('button', { name: 'Project Settings' }))
    fireEvent.click(screen.getByTestId(TEST_ID.settingsActionsTab))
    fireEvent.click(screen.getByRole('button', { name: 'Add action' }))
    fireEvent.click(screen.getByRole('button', { name: 'Save action' }))
    expect(screen.getAllByRole('alert').map((element) => element.textContent)).toEqual([
      'Title is required.',
      'Command is required.',
    ])
    fireEvent.change(screen.getByLabelText('Title (required)'), { target: { value: 'Build' } })
    fireEvent.change(screen.getByLabelText('Command (required)'), {
      target: { value: 'pnpm build' },
    })
    vi.mocked(app.actions.create).mockResolvedValue(buildAction)
    vi.mocked(app.actions.list).mockResolvedValue({ actions: [buildAction], files: [] })
    fireEvent.click(screen.getByRole('button', { name: 'Save action' }))
    await waitFor(() =>
      expect(app.actions.create).toHaveBeenCalledWith(
        expect.objectContaining({ title: 'Build', command: 'pnpm build' }),
      ),
    )
    await waitFor(() => expect(screen.getByRole('button', { name: 'Build' })).toBeTruthy())
  })

  it('keeps a changed action form after Project Settings closes', async () => {
    vi.mocked(app.projects.list).mockResolvedValue([projectA])
    render(<App app={app} />)
    openProjectHome(await screen.findByTestId(testIdFor.projectSelect('p1')))
    const openActions = (): void => {
      fireEvent.click(screen.getByRole('button', { name: 'Project Settings' }))
      fireEvent.click(screen.getByTestId(TEST_ID.settingsActionsTab))
    }
    openActions()
    fireEvent.click(screen.getByRole('button', { name: 'Add action' }))
    fireEvent.change(screen.getByLabelText('Title (required)'), { target: { value: 'Half' } })
    fireEvent.click(screen.getByRole('button', { name: 'Close settings' }))
    expect(screen.queryByLabelText('Title (required)')).toBeNull()
    openActions()
    expect((screen.getByLabelText('Title (required)') as HTMLInputElement).value).toBe('Half')
  })

  it('offers Bottom terminal in Run In and saves the bottom-terminal mode', async () => {
    vi.mocked(app.projects.list).mockResolvedValue([projectA])
    render(<App app={app} />)
    openProjectHome(await screen.findByTestId(testIdFor.projectSelect('p1')))
    fireEvent.click(screen.getByRole('button', { name: 'Project Settings' }))
    fireEvent.click(screen.getByTestId(TEST_ID.settingsActionsTab))
    fireEvent.click(screen.getByRole('button', { name: 'Add action' }))
    const runIn = screen.getByLabelText('Run in') as HTMLSelectElement
    expect([...runIn.options].map((option) => option.value)).toEqual([
      'background',
      'new-terminal',
      'bottom-terminal',
      'current-terminal',
      'modal',
    ])
    fireEvent.change(screen.getByLabelText('Title (required)'), { target: { value: 'Tests' } })
    fireEvent.change(screen.getByLabelText('Command (required)'), {
      target: { value: 'pnpm test' },
    })
    fireEvent.change(runIn, { target: { value: 'bottom-terminal' } })
    vi.mocked(app.actions.create).mockResolvedValue({
      ...buildAction,
      title: 'Tests',
      command: 'pnpm test',
      runMode: 'bottom-terminal',
    })
    vi.mocked(app.actions.list).mockResolvedValue({
      actions: [
        { ...buildAction, title: 'Tests', command: 'pnpm test', runMode: 'bottom-terminal' },
      ],
      files: [],
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save action' }))
    await waitFor(() =>
      expect(app.actions.create).toHaveBeenCalledWith(
        expect.objectContaining({ runMode: 'bottom-terminal' }),
      ),
    )
    // The saved action's settings row shows the new mode label.
    expect(await screen.findByText('Bottom terminal · project · Stored in NeKode')).toBeTruthy()
  })

  it('edits and deletes actions from Project Settings with immediate row updates', async () => {
    vi.mocked(app.projects.list).mockResolvedValue([projectA])
    vi.mocked(app.actions.list).mockResolvedValue({ actions: [buildAction], files: [] })
    render(<App app={app} />)
    openProjectHome(await screen.findByTestId(testIdFor.projectSelect('p1')))
    fireEvent.click(screen.getByRole('button', { name: 'Project Settings' }))
    fireEvent.click(screen.getByTestId(TEST_ID.settingsActionsTab))
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    fireEvent.change(screen.getByLabelText('Title (required)'), { target: { value: 'Test' } })
    vi.mocked(app.actions.update).mockResolvedValue({ ...buildAction, title: 'Test' })
    vi.mocked(app.actions.list).mockResolvedValue({
      actions: [{ ...buildAction, title: 'Test' }],
      files: [],
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save action' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Test' })).toBeTruthy())
    vi.mocked(app.actions.delete).mockResolvedValue(undefined)
    vi.mocked(app.actions.list).mockResolvedValue({ actions: [], files: [] })
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
    fireEvent.click(
      within(screen.getByTestId(TEST_ID.confirmDialog)).getByRole('button', { name: 'Delete' }),
    )
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Test' })).toBeNull())
  })

  it('gives the next action a sort order past the current maximum after a delete', async () => {
    const gone = { ...buildAction, id: 'a-gone', title: 'Gone', sortOrder: 0 }
    const keep = { ...buildAction, id: 'a-keep', title: 'Keep', sortOrder: 1 }
    vi.mocked(app.projects.list).mockResolvedValue([projectA])
    vi.mocked(app.actions.list)
      .mockResolvedValueOnce({ actions: [gone, keep], files: [] })
      .mockResolvedValue({ actions: [keep], files: [] })
    render(<App app={app} />)
    openProjectHome(await screen.findByTestId(testIdFor.projectSelect('p1')))
    fireEvent.click(screen.getByRole('button', { name: 'Project Settings' }))
    fireEvent.click(screen.getByTestId(TEST_ID.settingsActionsTab))
    // 'Gone' also names the action-bar button; the row lives in the dialog.
    const goneRow = within(screen.getByRole('dialog')).getByText('Gone').closest('li')
    expect(goneRow).toBeTruthy()
    fireEvent.click(within(goneRow as HTMLElement).getByRole('button', { name: 'Delete' }))
    fireEvent.click(
      within(screen.getByTestId(TEST_ID.confirmDialog)).getByRole('button', { name: 'Delete' }),
    )
    await waitFor(() => expect(within(screen.getByRole('dialog')).queryByText('Gone')).toBeNull())
    fireEvent.click(screen.getByRole('button', { name: 'Add action' }))
    fireEvent.change(screen.getByLabelText('Title (required)'), { target: { value: 'Next' } })
    fireEvent.change(screen.getByLabelText('Command (required)'), {
      target: { value: 'pnpm next' },
    })
    vi.mocked(app.actions.create).mockResolvedValue({ ...buildAction, title: 'Next' })
    fireEvent.click(screen.getByRole('button', { name: 'Save action' }))
    await waitFor(() =>
      expect(app.actions.create).toHaveBeenCalledWith(expect.objectContaining({ sortOrder: 2 })),
    )
  })

  it('reloads actions after the active project is removed', async () => {
    vi.mocked(app.projects.list).mockResolvedValueOnce([projectA]).mockResolvedValue([])
    vi.mocked(app.actions.list)
      .mockResolvedValueOnce({ actions: [buildAction], files: [] })
      .mockResolvedValue({ actions: [], files: [] })
    render(<App app={app} />)
    openProjectHome(await screen.findByTestId(testIdFor.projectSelect('p1')))
    await screen.findByRole('button', { name: 'Build' })
    expect(app.actions.list).toHaveBeenCalledTimes(1)
    fireEvent.contextMenu(getByTestIdString(testIdFor.projectRow('p1')))
    fireEvent.click(await screen.findByTestId(testIdFor.removeProject('p1')))
    await waitFor(() => expect(app.projects.remove).toHaveBeenCalledWith('p1'))
    await waitFor(() => expect(app.actions.list).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Build' })).toBeNull())
  })

  it('stops polling when action status is not_found and does not report it', async () => {
    vi.mocked(app.actions.list).mockResolvedValue({ actions: [buildAction], files: [] })
    vi.mocked(app.actions.status).mockResolvedValue({
      status: 'running',
      exitCode: null,
      completedAt: null,
      error: null,
    })
    await renderSelectedChat()
    await waitFor(() =>
      expect(screen.getByRole('button', { name: /Build/ }).getAttribute('data-status')).toBe(
        'running',
      ),
    )
    const reads = vi.mocked(app.actions.status).mock.calls.length
    vi.mocked(app.actions.status).mockRejectedValue({
      nekodeAppError: true,
      code: 'not_found',
      message: 'Action not found.',
    })
    await waitFor(() =>
      expect(vi.mocked(app.actions.status).mock.calls.length).toBeGreaterThan(reads),
    )
    expect(screen.queryByTestId(TEST_ID.actionNotice)).toBeNull()
    const settled = vi.mocked(app.actions.status).mock.calls.length
    vi.useFakeTimers()
    try {
      act(() => {
        vi.advanceTimersByTime(700)
      })
      expect(vi.mocked(app.actions.status).mock.calls.length).toBe(settled)
      expect(screen.queryByTestId(TEST_ID.actionNotice)).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('application shell', () => {
  let app: AppApi

  beforeEach(() => {
    app = createAppApiStub()
  })

  afterEach(() => {
    cleanup()
  })

  it('renders the default shell: every region, the empty state and the resize affordances', async () => {
    render(<App app={app} />)
    // The Midnight welcome screen has no project tabs or inactive actions.
    // The right slot exists only in three-panel mode.
    expect(screen.getByTestId(TEST_ID.leftNav)).toBeTruthy()
    expect(screen.queryByTestId(TEST_ID.tabStrip)).toBeNull()
    expect(screen.queryByTestId(TEST_ID.actionRowSlot)).toBeNull()
    expect(screen.getByTestId(TEST_ID.centerSurface)).toBeTruthy()
    expect(screen.getByTestId(TEST_ID.bottomRegion)).toBeTruthy()
    expect(screen.queryByTestId(TEST_ID.rightRegion)).toBeNull()
    expect(screen.getByTestId(TEST_ID.statusBar)).toBeTruthy()
    // Default empty state (UX-UI §6): one project load, no bottom panel.
    const emptyList = getByTestIdString(TEST_ID.emptyProjectList)
    expect(emptyList.textContent).toContain('No projects yet')
    const welcome = getByTestIdString(TEST_ID.welcomeSurface)
    expect(welcome.textContent).toContain('Welcome to NeKode')
    expect(getByTestIdString(TEST_ID.bottomRegion).style.display).toBe('none')
    await Promise.resolve()
    expect(app.projects.list).toHaveBeenCalledTimes(1)
    // Add-project affordance and the two resize handles.
    expect(getByTestIdString(TEST_ID.projectsHeader).textContent).toBe('Projects')
    const addProject = getByTestIdString(TEST_ID.addProjectButton)
    expect(addProject.getAttribute('aria-label')).toBe('Add project')
    expect(screen.getByTestId(TEST_ID.leftResizeHandle)).toBeTruthy()
    expect(screen.getByTestId(TEST_ID.bottomResizeHandle)).toBeTruthy()
  })

  it('toggles the bottom terminal panel via status bar toggle button', async () => {
    render(<App app={app} />)
    const toggle = screen.getByTestId(TEST_ID.statusTerminalToggle)
    expect(toggle).toBeTruthy()
    expect(getByTestIdString(TEST_ID.bottomRegion).style.display).toBe('none')

    fireEvent.click(toggle)
    await waitFor(() => {
      expect(getByTestIdString(TEST_ID.bottomRegion).style.display).not.toBe('none')
    })
    expect(toggle.getAttribute('aria-pressed')).toBe('true')

    fireEvent.click(toggle)
    await waitFor(() => {
      expect(getByTestIdString(TEST_ID.bottomRegion).style.display).toBe('none')
    })
    expect(toggle.getAttribute('aria-pressed')).toBe('false')
  })

  it('keeps the region contract when projects.list rejects', async () => {
    // The preload bridge decodes a rejected invoke into a typed
    // AppErrorPayload; hydration must surface that typed error through the
    // app's error channel (the notice banner) and still settle into the
    // empty-state region contract.
    vi.mocked(app.projects.list).mockRejectedValueOnce(
      new AppError('internal', 'stub rejected', 'projects:list').toPayload(),
    )
    render(<App app={app} />)
    const notice = await screen.findByTestId(TEST_ID.actionNotice)
    expect(notice.textContent).toBe('stub rejected')
    await waitFor(() => expect(screen.getByTestId(TEST_ID.emptyProjectList)).toBeTruthy())
    expect(screen.getByTestId(TEST_ID.appShell)).toBeTruthy()
  })
})

describe('project and chat data flow', () => {
  let app: AppApi

  beforeEach(() => {
    app = createAppApiStub()
    HTMLDialogElement.prototype.showModal = vi.fn(function (this: HTMLDialogElement) {
      this.setAttribute('open', '')
    })
    HTMLDialogElement.prototype.close = vi.fn(function (this: HTMLDialogElement) {
      this.removeAttribute('open')
    })
  })

  afterEach(() => {
    cleanup()
  })

  it('renders the real project list and expands a project to its chats', async () => {
    vi.mocked(app.projects.list).mockResolvedValue([projectA])
    vi.mocked(app.chats.list).mockResolvedValue([chatOne])

    render(<App app={app} />)
    const row = await screen.findByTestId(testIdFor.projectRow('p1'))
    expect(row.textContent).toContain('Demo')
    expect(screen.queryByTestId(TEST_ID.emptyProjectList)).toBeNull()

    openProjectHome(await screen.findByTestId(testIdFor.projectSelect('p1')))
    const chatRow = await screen.findByTestId(testIdFor.chatRow('t1'))
    expect(chatRow.querySelector('.nk-session-name')?.textContent).toBe('First chat')
    expect(app.chats.list).toHaveBeenCalledWith('p1')
    // The active project gets the New Chat button (UX-UI §10): no naming form.
    expect(screen.getByTestId(TEST_ID.newChatButton)).toBeTruthy()
  })

  it('reports the selected and expanded projects to task progress observation', async () => {
    vi.mocked(app.projects.list).mockResolvedValue([projectA, projectNoRuntime])
    vi.mocked(app.chats.list).mockResolvedValue([])

    render(<App app={app} />)
    await screen.findByTestId(testIdFor.projectRow('p1'))
    await waitFor(() => expect(app.taskProgress.observe).toHaveBeenLastCalledWith([]))

    openProjectHome(screen.getByTestId(testIdFor.projectSelect('p1')))
    await waitFor(() => expect(app.taskProgress.observe).toHaveBeenLastCalledWith(['p1']))

    fireEvent.click(screen.getByTestId(testIdFor.projectToggle('p2')))
    await waitFor(() => expect(app.taskProgress.observe).toHaveBeenLastCalledWith(['p1', 'p2']))

    fireEvent.click(screen.getByTestId(testIdFor.projectToggle('p2')))
    await waitFor(() => expect(app.taskProgress.observe).toHaveBeenLastCalledWith(['p1']))
  })

  function progressSnapshot(projectId = 'p1', currentStepId = 'plan'): TaskProgressSnapshot {
    return {
      projectId,
      adapterId: 'example',
      status: 'ok',
      receivedAt: null,
      tasks: [
        {
          id: 'nekode-74',
          ref: 'NEKODE-74',
          title: null,
          state: 'active',
          location: 'live',
          recordState: 'valid',
          errors: [],
          activity: null,
          phases: [
            {
              name: 'Work',
              steps: [
                { id: 'plan', label: 'Plan', done: true },
                { id: 'build', label: 'Build', done: false },
              ],
            },
          ],
          currentStepId,
          currentLabel: null,
          corrections: 0,
          reviews: 0,
          nextAction: null,
          blockers: null,
          createdAt: null,
          updatedAt: null,
          completedAt: null,
          checkpoints: [],
          path: null,
        },
      ],
    }
  }

  async function renderProjectProgress() {
    vi.mocked(app.projects.list).mockResolvedValue([projectA, projectNoRuntime])
    vi.mocked(app.chats.list).mockResolvedValue([])
    let update: (event: TaskProgressChangedEvent) => void = () => undefined
    vi.mocked(app.taskProgress.onChanged).mockImplementation((callback) => {
      update = callback
      return () => undefined
    })
    render(<App app={app} />)
    openProjectHome(await screen.findByTestId(testIdFor.projectSelect('p1')))
    const trigger = screen.getByRole('button', { name: 'Task progress' })
    const panel = () => within(screen.getByRole('region', { name: 'Task progress' }))
    const emit = (event: TaskProgressChangedEvent) => act(() => update(event))
    return { trigger, panel, emit }
  }

  it('lists project progress without a session and filters by task state, with accessible details', async () => {
    const snapshot = progressSnapshot('p1', 'build')
    const base = snapshot.tasks[0]
    snapshot.receivedAt = '2026-12-05T00:00:00Z'
    snapshot.tasks = [
      { ...base, title: 'Build the UI', nextAction: 'Run checks' },
      {
        ...base,
        id: 'blocked',
        ref: null,
        state: 'blocked',
        location: 'archived',
        phases: [],
        currentStepId: null,
        blockers: 'Waiting for an answer',
      },
      { ...base, id: 'closed', ref: null, state: 'completed' },
      {
        ...base,
        id: 'broken',
        ref: null,
        state: 'completed',
        recordState: 'invalid',
        errors: ['The record is missing a status'],
      },
      { ...base, id: 'legacy', ref: null, recordState: 'unsupported' },
    ]
    vi.mocked(app.state.get).mockImplementation(async (key) =>
      key === projectKanbanAdapterKey('p1') ? 'work-items-demo' : null,
    )
    vi.mocked(app.taskProgress.getBinding).mockResolvedValue({ adapterId: 'example', config: {} })
    vi.mocked(app.taskProgress.get).mockResolvedValue(snapshot)
    const { trigger, panel } = await renderProjectProgress()
    await waitFor(() => expect(app.taskProgress.get).toHaveBeenCalledWith('p1'))
    const readCount = vi.mocked(app.taskProgress.get).mock.calls.length
    trigger.focus()
    fireEvent.click(trigger)
    expect(trigger.getAttribute('aria-expanded')).toBe('true')
    expect(app.taskProgress.get).toHaveBeenCalledTimes(readCount)
    expect(app.terminals.create).not.toHaveBeenCalled()
    expect(app.taskProgress.saveBinding).not.toHaveBeenCalled()

    const active = await panel().findByRole('button', { name: /NEKODE-74 Build the UI Active/ })
    expect(active.getAttribute('aria-pressed')).toBe('false')
    expect(panel().queryByText('Run checks')).toBeNull()
    expect(panel().queryByRole('button', { name: /closed Completed/ })).toBeNull()
    active.focus()
    fireEvent.click(active)
    // The name of an only phase is not shown.
    expect(panel().queryByRole('heading', { name: 'Work' })).toBeNull()
    const taskSteps = panel().getByRole('region', { name: 'Task steps' })
    expect(panel().queryByText('Checklist progress: 1/2')).toBeNull()
    expect(panel().queryByText('Done')).toBeNull()
    expect(panel().queryByText('Pending')).toBeNull()
    const chipItems = within(taskSteps).getAllByRole('listitem')
    expect(chipItems.map((chip) => chip.textContent)).toEqual(['Plan', 'Build'])
    expect(chipItems[1].getAttribute('aria-current')).toBe('step')
    expect(chipItems[1].getAttribute('title')).toBe('Build (Current)')
    expect(chipItems[0].getAttribute('title')).toBe('Plan (Done)')
    expect(panel().getByText('Run checks')).toBeTruthy()
    fireEvent.click(panel().getByRole('button', { name: 'Show details' }))
    const activeDetails = panel().getByRole('region', { name: 'Task details' })
    expect(within(activeDetails).queryByText('Run checks')).toBeNull()
    expect(within(activeDetails).getByText('Checklist progress: 1/2')).toBeTruthy()
    const detailItems = within(activeDetails).getAllByRole('listitem')
    expect(detailItems[0].textContent).toContain('Plan')
    expect(detailItems[0].textContent).toContain('Done')
    expect(detailItems[1].textContent).toContain('Build')
    expect(detailItems[1].textContent).not.toContain('Pending')
    expect(detailItems[1].textContent).toContain('Current')

    fireEvent.click(panel().getByRole('button', { name: /blocked Blocked/ }))
    expect(panel().getByText('No steps recorded')).toBeTruthy()
    expect(panel().getByText('Waiting for an answer')).toBeTruthy()
    fireEvent.click(panel().getByRole('button', { name: /broken .*Invalid record/ }))
    expect(panel().getByText('The record is missing a status.')).toBeTruthy()
    fireEvent.click(panel().getByRole('button', { name: /legacy .*Unsupported record/ }))
    expect(panel().getByText('The record format is unsupported.')).toBeTruthy()
    fireEvent.click(panel().getByRole('checkbox', { name: 'Show completed' }))
    const closed = panel().getByRole('button', { name: /closed Completed/ })
    closed.focus()
    fireEvent.keyDown(closed, { key: 'Escape' })
    expect(screen.queryByRole('region', { name: 'Task progress' })).toBeNull()
    expect(document.activeElement).toBe(trigger)
  })

  it('shows non-development phases, reopened checkpoints, archived-active, and timing states in the project panel', async () => {
    const snapshot = progressSnapshot('p1')
    const base = snapshot.tasks[0]
    snapshot.adapterId = 'agent-harness'
    snapshot.receivedAt = '2026-12-05T01:00:00Z'
    snapshot.tasks = [
      {
        ...base,
        id: 'debug-reopened',
        ref: 'NEKODE-90',
        title: 'Investigate PTY race',
        state: 'active',
        location: 'archived',
        activity: 'waiting',
        phases: [
          {
            name: 'Investigation',
            steps: [{ id: 'Phase 0.1', label: 'Reproduce failure', done: true }],
          },
          {
            name: 'Root cause',
            steps: [{ id: 'Phase 1.1', label: 'Verify reopened fix', done: false }],
          },
        ],
        currentStepId: 'Phase 1.1',
        createdAt: '2026-12-05T00:00:00Z',
        updatedAt: '2026-12-05T00:50:00Z',
        completedAt: null,
        checkpoints: [
          { stepId: 'Phase 0.1', completedAt: '2026-12-05T00:10:00Z' },
          { stepId: 'Phase 1.1', completedAt: '2026-12-05T00:20:00Z' },
        ],
        timing: {
          entries: [
            {
              element: 'implement',
              kind: 'work',
              startedAt: '2026-12-05T00:10:00Z',
              endedAt: '2026-12-05T00:25:00Z',
              durationSeconds: 900,
            },
            {
              element: 'blocked',
              kind: 'wait',
              startedAt: '2026-12-05T00:30:00Z',
              endedAt: null,
              durationSeconds: null,
            },
          ],
          workSeconds: 900,
          waitSeconds: null,
          elapsedSeconds: 3000,
        },
      },
      {
        ...base,
        id: 'analysis-done',
        ref: 'NEKODE-91',
        title: 'Architecture audit',
        state: 'completed',
        location: 'archived',
        activity: 'idle',
        phases: [
          {
            name: 'Findings',
            steps: [{ id: 'Phase 0.1', label: 'Summarize findings', done: true }],
          },
        ],
        currentStepId: null,
        createdAt: '2026-12-04T10:00:00Z',
        updatedAt: '2026-12-04T11:00:00Z',
        completedAt: '2026-12-04T11:00:00Z',
        checkpoints: [{ stepId: 'Phase 0.1', completedAt: '2026-12-04T10:55:00Z' }],
        timing: null,
      },
    ]
    vi.mocked(app.taskProgress.getBinding).mockResolvedValue({
      adapterId: 'agent-harness',
      config: {},
    })
    vi.mocked(app.taskProgress.get).mockResolvedValue(snapshot)
    const { trigger, panel } = await renderProjectProgress()
    await waitFor(() => expect(app.taskProgress.get).toHaveBeenCalledWith('p1'))
    fireEvent.click(trigger)

    fireEvent.click(
      await panel().findByRole('button', { name: /NEKODE-90 Investigate PTY race Active/ }),
    )
    expect(panel().getByText('Archived')).toBeTruthy()
    expect(panel().queryByText('Checklist progress: 1/2')).toBeNull()
    expect(panel().queryByText('Waiting (from record)')).toBeNull()
    expect(panel().getByRole('heading', { name: 'Investigation' })).toBeTruthy()
    expect(panel().getByRole('heading', { name: 'Root cause' })).toBeTruthy()
    const reopenedChips = within(panel().getByRole('region', { name: 'Task steps' })).getAllByRole(
      'listitem',
    )
    const reopenedChip = reopenedChips.find((chip) => chip.getAttribute('aria-current') === 'step')
    expect(reopenedChip?.textContent).toBe('Verify reopened fix')
    expect(reopenedChip?.getAttribute('title')).toBe('Verify reopened fix (Current)')
    fireEvent.click(panel().getByRole('button', { name: 'Show details' }))
    const reopenedDetails = panel().getByRole('region', { name: 'Task details' })
    expect(within(reopenedDetails).getByText('Checklist progress: 1/2')).toBeTruthy()
    expect(within(reopenedDetails).getByText('Waiting (from record)')).toBeTruthy()
    const reopenedStep = within(reopenedDetails).getAllByRole('listitem')[1]
    expect(reopenedStep.textContent).toContain('Verify reopened fix')
    expect(reopenedStep.textContent).not.toContain('Pending')
    expect(reopenedStep.textContent).toContain('Current')
    expect(reopenedStep.querySelector('time[datetime="2026-12-05T00:20:00Z"]')).toBeTruthy()
    expect(within(reopenedDetails).getByText('Ongoing')).toBeTruthy()
    expect(within(reopenedDetails).getByText('Not measured')).toBeTruthy()

    fireEvent.click(panel().getByRole('checkbox', { name: 'Show completed' }))
    fireEvent.click(panel().getByRole('button', { name: /NEKODE-91 Architecture audit Completed/ }))
    fireEvent.click(panel().getByRole('button', { name: 'Show details' }))
    const completedDetails = panel().getByRole('region', { name: 'Task details' })
    expect(within(completedDetails).getByText('Checklist progress: 1/1')).toBeTruthy()
    expect(within(completedDetails).getByText('Idle (from record)')).toBeTruthy()
    expect(within(completedDetails).getByText('No timing measurements recorded')).toBeTruthy()
    expect(within(completedDetails).getByText('Completed', { selector: 'dt' })).toBeTruthy()
  })

  it('keeps the selected project task through refresh and archive, then clears it on deletion, rebind or project switch', async () => {
    const first = progressSnapshot('p1')
    first.receivedAt = '2026-12-05T00:00:00Z'
    const original = first.tasks[0]
    first.tasks = [{ ...original, title: 'First project' }]
    const second = { ...first, projectId: 'p2', tasks: [{ ...original, title: 'Second project' }] }
    vi.mocked(app.taskProgress.getBinding).mockResolvedValue({ adapterId: 'example', config: {} })
    vi.mocked(app.taskProgress.get).mockImplementation(async (id) => (id === 'p1' ? first : second))
    const { trigger, panel, emit } = await renderProjectProgress()
    fireEvent.click(trigger)
    fireEvent.click(await panel().findByRole('button', { name: /First project Active/ }))

    const archived = {
      ...first,
      tasks: [{ ...first.tasks[0], location: 'archived' as const, state: 'completed' as const }],
    }
    emit(archived)
    expect(panel().getByText('No records match the filter.')).toBeTruthy()
    expect(panel().getByRole('heading', { name: /First project/ })).toBeTruthy()
    expect(panel().queryByText('Current')).toBeNull()
    emit({
      ...archived,
      status: 'stale',
      error: { code: 'runtime', message: 'Cannot read the records' },
    })
    expect(panel().getByText('Out of date')).toBeTruthy()
    expect(panel().getByText('Cannot read the records')).toBeTruthy()
    expect(panel().getByRole('heading', { name: /First project/ })).toBeTruthy()
    emit({ ...archived, tasks: [] })
    expect(panel().queryByText('Out of date')).toBeNull()
    expect(
      panel().getByText('No work records yet. A record appears here when an agent starts a task.'),
    ).toBeTruthy()
    expect(panel().getByText('The selected task record is no longer available.')).toBeTruthy()
    emit(first)
    expect(panel().queryByRole('heading', { name: /First project/ })).toBeNull()
    fireEvent.click(panel().getByRole('button', { name: /First project Active/ }))
    vi.mocked(app.taskProgress.getBinding).mockResolvedValue({
      adapterId: 'example',
      config: { root: 'new-source' },
    })
    emit({ projectId: 'p1', cleared: true })
    expect(panel().queryByText('First project')).toBeNull()
    emit(first)
    expect(
      (await panel().findByRole('button', { name: /First project Active/ })).getAttribute(
        'aria-pressed',
      ),
    ).toBe('false')

    vi.mocked(app.taskProgress.getBinding).mockResolvedValue({ adapterId: 'example', config: {} })
    openProjectHome(screen.getByTestId(testIdFor.projectSelect('p2')))
    expect(screen.queryByRole('region', { name: 'Task progress' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Task progress' }))
    expect(
      (await panel().findByRole('button', { name: /Second project Active/ })).getAttribute(
        'aria-pressed',
      ),
    ).toBe('false')
    expect(panel().queryByText('First project')).toBeNull()
    fireEvent.click(screen.getByTestId(TEST_ID.tabTerminal))
    expect(screen.queryByRole('region', { name: 'Task progress' })).toBeNull()
  })

  /** A snapshot that was read once; `tasks` change its only task. */
  function readSnapshot(...tasks: Partial<TaskProgressSnapshot['tasks'][number]>[]) {
    const snapshot = progressSnapshot('p1', 'build')
    const [base] = snapshot.tasks
    snapshot.receivedAt = '2026-12-28T00:00:00Z'
    snapshot.tasks = tasks.map((task) => ({ ...base, ...task }))
    return snapshot
  }

  async function openProjectProgress(snapshot: TaskProgressSnapshot | null) {
    vi.mocked(app.taskProgress.getBinding).mockResolvedValue({ adapterId: 'example', config: {} })
    vi.mocked(app.taskProgress.get).mockResolvedValue(snapshot)
    const rendered = await renderProjectProgress()
    fireEvent.click(rendered.trigger)
    await act(async () => undefined)
    return { ...rendered, region: () => screen.getByRole('region', { name: 'Task progress' }) }
  }

  const readFailure = { code: 'runtime' as const, message: 'Cannot read the records' }

  it('shows the state of a record in the list and once more under its title, for one column only', async () => {
    const { panel } = await openProjectProgress(
      readSnapshot(
        { id: 'a', ref: 'A-1', title: 'Fix D1-D6', state: 'blocked', location: 'archived' },
        { id: 'b', ref: 'B-1', recordState: 'invalid', state: 'completed', errors: ['Bad'] },
        { id: 'c', ref: 'C-1', recordState: 'unsupported', errors: ['Old'] },
      ),
    )
    const blocked = panel().getByRole('button', { name: 'A-1 Fix D1-D6 Blocked' })
    expect(within(blocked).getByText('Blocked').className).toContain('text-warning')
    expect(within(blocked).getByText('D1-D6').className).toBe('whitespace-nowrap')
    // The state of the record replaces the state of the task, with text and an icon.
    const invalid = panel().getByRole('button', { name: 'B-1 Invalid record' })
    const label = within(invalid).getByText('Invalid record')
    expect(label.className).toContain('task-progress-invalid')
    expect(label.querySelector('svg')).toBeTruthy()
    const unsupported = panel().getByRole('button', { name: 'C-1 Unsupported record' })
    expect(within(unsupported).getByText('Unsupported record').className).toContain('text-warning')
    fireEvent.click(unsupported)
    expect(panel().getByText('Old.')).toBeTruthy()

    fireEvent.click(blocked)
    const record = within(panel().getByRole('article'))
    // The container query of TaskProgressButton.css hides this class beside the list.
    expect(record.getByText('Blocked').closest('.task-progress-record-state')).toBeTruthy()
    expect(record.getByText('Archived').closest('.task-progress-record-state')).toBeNull()
  })

  it('keeps the state at a chosen record that is not on the list', async () => {
    const { panel, emit } = await openProjectProgress(
      readSnapshot({ title: 'First' }, { id: 'other', ref: 'O-1', title: 'Other' }),
    )
    fireEvent.click(panel().getByRole('button', { name: /First/ }))
    const badges = () =>
      within(panel().getByRole('article'))
        .getByText(/^(Active|Completed)$/)
        .closest('.task-progress-record-badges')
    expect(badges()?.hasAttribute('data-unlisted')).toBe(false)
    emit(
      readSnapshot(
        { title: 'First', state: 'completed' },
        { id: 'other', ref: 'O-1', title: 'Other' },
      ),
    )
    expect(panel().queryByRole('button', { name: /First/ })).toBeNull()
    expect(badges()?.textContent).toBe('Completed')
    expect(badges()?.hasAttribute('data-unlisted')).toBe(true)
    fireEvent.click(panel().getByRole('checkbox', { name: 'Show completed' }))
    expect(badges()?.hasAttribute('data-unlisted')).toBe(false)
  })

  it('stands under the toolbar with Show completed before Close, and resets the filter when it closes', async () => {
    const { trigger, panel, region } = await openProjectProgress(readSnapshot({ title: 'First' }))
    expect(trigger.closest('[role="toolbar"]')?.contains(region())).toBe(false)
    const completed = panel().getByRole<HTMLInputElement>('checkbox', { name: 'Show completed' })
    const close = panel().getByRole('button', { name: 'Close task progress' })
    expect(completed.compareDocumentPosition(close) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    fireEvent.click(completed)
    expect(completed.checked).toBe(true)
    fireEvent.click(close)
    expect(document.activeElement).toBe(trigger)
    fireEvent.click(trigger)
    expect(
      panel().getByRole<HTMLInputElement>('checkbox', { name: 'Show completed' }).checked,
    ).toBe(false)
  })

  it('stays open in Midnight on an outside click, and leaves Escape to a field and a window', async () => {
    const { trigger, panel, region } = await openProjectProgress(readSnapshot({ title: 'First' }))
    const isOpen = () => trigger.getAttribute('aria-expanded') === 'true'
    fireEvent.click(document.body)
    expect(isOpen()).toBe(true)

    const field = document.body.appendChild(document.createElement('input'))
    fireEvent.keyDown(field, { key: 'Escape' })
    field.remove()
    expect(isOpen()).toBe(true)
    const settings = screen.getByTestId(TEST_ID.appSettingsButton)
    fireEvent.click(settings)
    const dialog = screen.getByRole('dialog', { name: 'App Settings' })
    fireEvent.keyDown(within(dialog).getByRole('button', { name: 'Close app settings' }), {
      key: 'Escape',
    })
    expect(screen.queryByRole('dialog', { name: 'App Settings' })).toBeNull()
    expect(isOpen()).toBe(true)

    fireEvent.keyDown(region(), { key: 'Escape' })
    expect(isOpen()).toBe(false)
    fireEvent.click(trigger)
    fireEvent.click(panel().getByRole('button', { name: 'Close task progress' }))
    expect(isOpen()).toBe(false)
    fireEvent.click(trigger)
    fireEvent.click(trigger)
    expect(isOpen()).toBe(false)
  })

  /** The project panel open in Midnight beside a loaded board and one toast. */
  async function openProgressBesideBoard() {
    const note: AppNotification = {
      id: 'n1',
      kind: 'error',
      title: 'Quick notes',
      message: 'Not saved',
      createdAt: new Date(Date.now() + 60_000).toISOString(),
      source: { type: 'app' },
      read: false,
    }
    let notify: Parameters<AppApi['notifications']['onChanged']>[0] = () => undefined
    vi.mocked(app.notifications.onChanged).mockImplementation((callback) => {
      notify = callback
      return () => undefined
    })
    vi.mocked(app.kanban.listBoard).mockResolvedValue(kanbanBoardFixture)
    vi.mocked(app.state.get).mockImplementation(async (key) =>
      key === projectKanbanAdapterKey('p1') ? 'demo' : null,
    )
    const { trigger } = await openProjectProgress(readSnapshot({ title: 'First' }))
    await screen.findByTestId(TEST_ID.kanbanList)
    act(() => notify({ notifications: [note], unreadCount: 1 }))
    return {
      trigger,
      isOpen: () => trigger.getAttribute('aria-expanded') === 'true',
      /** Escape on the element that has the focus. */
      escapeFrom: (element: HTMLElement) => {
        element.focus()
        expect(document.activeElement).toBe(element)
        return fireEvent.keyDown(element, { key: 'Escape' })
      },
    }
  }

  // task-progress-adapters, rule 37.
  it('leaves Escape to Files beside the open panel in Midnight', async () => {
    const { isOpen, escapeFrom } = await openProgressBesideBoard()
    fireEvent.click(screen.getByTestId(testIdFor.projectFiles('p1')))
    await screen.findByTestId(TEST_ID.fileTree)
    expect(isOpen()).toBe(true)
    escapeFrom(screen.getByTestId(TEST_ID.filesBackButton))
    await waitFor(() => expect(screen.queryByTestId(TEST_ID.fileTree)).toBeNull())
    expect(isOpen()).toBe(true)
  })

  it('leaves Escape to the message of the board beside the open panel in Midnight', async () => {
    const { isOpen, escapeFrom } = await openProgressBesideBoard()
    fireEvent.click(screen.getByTestId(TEST_ID.kanbanNewTask))
    fireEvent.change(screen.getByTestId(TEST_ID.kanbanNewTaskTitle), {
      target: { value: 'Draft' },
    })
    fireEvent.click(screen.getByTestId(TEST_ID.kanbanNewTaskCancel))
    escapeFrom(screen.getByTestId(TEST_ID.kanbanNoticeUndo))
    expect(screen.queryByTestId(TEST_ID.kanbanNotice)).toBeNull()
    expect(isOpen()).toBe(true)
  })

  it('leaves Escape to a toast beside the open panel in Midnight', async () => {
    const { isOpen, escapeFrom } = await openProgressBesideBoard()
    escapeFrom(screen.getByRole('button', { name: 'Dismiss notification' }))
    expect(screen.queryByRole('button', { name: 'Dismiss notification' })).toBeNull()
    expect(isOpen()).toBe(true)
  })

  it('closes the panel in Midnight on Escape without focus, in the toolbar and on the board', async () => {
    const { trigger, isOpen, escapeFrom } = await openProgressBesideBoard()
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(isOpen()).toBe(false)
    expect(document.activeElement).toBe(trigger)
    for (const target of [
      trigger,
      screen.getByTestId(TEST_ID.kanbanNewTask),
      screen.getByTestId(testIdFor.kanbanItemTitle('NK-1')),
    ]) {
      fireEvent.click(trigger)
      expect(isOpen()).toBe(true)
      expect(escapeFrom(target)).toBe(false)
      expect(isOpen()).toBe(false)
      expect(document.activeElement).toBe(trigger)
    }

    // From the details the panel closes first, and the next Escape goes back.
    fireEvent.click(screen.getByTestId(testIdFor.kanbanItemTitle('NK-1')))
    const details = document.querySelector<HTMLElement>('[data-task-details]')
    if (details === null) throw new Error('no task details')
    fireEvent.click(trigger)
    escapeFrom(details)
    expect(isOpen()).toBe(false)
    expect(document.activeElement).toBe(details)
    escapeFrom(details)
    expect(document.querySelector('[data-task-details]')).toBeNull()
    expect(screen.getByTestId(TEST_ID.kanbanList)).toBeTruthy()
  })

  it('marks the sides of the timeline where more steps follow', async () => {
    const { panel } = await openProjectProgress(readSnapshot({ title: 'First' }))
    fireEvent.click(panel().getByRole('button', { name: /First/ }))
    const timeline = panel().getByRole('region', { name: 'Task steps' })
    let clientWidth = 400
    Object.defineProperty(timeline, 'scrollWidth', { configurable: true, value: 1000 })
    Object.defineProperty(timeline, 'clientWidth', { configurable: true, get: () => clientWidth })
    const sides = () =>
      ['left', 'right'].filter((side) => timeline.parentElement?.hasAttribute(`data-more-${side}`))
    const scrollTo = (left: number) => {
      timeline.scrollLeft = left
      fireEvent.scroll(timeline)
    }
    scrollTo(0)
    expect(sides()).toEqual(['right'])
    scrollTo(300)
    expect(sides()).toEqual(['left', 'right'])
    scrollTo(600)
    expect(sides()).toEqual(['left'])
    clientWidth = 200
    fireEvent(window, new Event('resize'))
    expect(sides()).toEqual(['left', 'right'])
    clientWidth = 1000
    fireEvent(window, new Event('resize'))
    expect(sides()).toEqual([])
  })

  it('scrolls to the record on selection and Show details in one column only', async () => {
    const { panel, region } = await openProjectProgress(
      readSnapshot({ title: 'First' }, { id: 'other', ref: 'O-1', title: 'Other' }),
    )
    const rects = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect')
    rects.mockImplementation(function (this: HTMLElement) {
      return new DOMRect(0, this.tagName === 'ARTICLE' ? 340 : 40, 300, 200)
    })
    const select = panel().getByRole('button', { name: /First/ })
    expect(panel().getByText('Choose a task to see its steps.')).toBeTruthy()
    fireEvent.click(select)
    expect(panel().queryByText('Choose a task to see its steps.')).toBeNull()
    expect(region().scrollTop).toBe(300)
    region().scrollTop = 0
    fireEvent.click(panel().getByRole('button', { name: 'Show details' }))
    expect(region().scrollTop).toBe(300)
    region().scrollTop = 0
    fireEvent.click(panel().getByRole('button', { name: 'Hide details' }))
    expect(region().scrollTop).toBe(0)

    // The layout of two columns, which jsdom does not compute.
    const columns = panel().getByRole('article').parentElement
    if (columns === null) throw new Error('no columns')
    columns.style.display = 'grid'
    fireEvent.click(panel().getByRole('button', { name: /Other/ }))
    fireEvent.click(panel().getByRole('button', { name: 'Show details' }))
    expect(region().scrollTop).toBe(0)
    rects.mockRestore()
  })

  it('shows the parts of a record in order and marks more content below in the project panel', async () => {
    const { panel, region } = await openProjectProgress(
      readSnapshot({
        title: 'First',
        location: 'archived',
        nextAction: 'Run checks',
        blockers: 'No answer yet',
      }),
    )
    fireEvent.click(panel().getByRole('button', { name: /First/ }))
    const header = panel().getByRole('button', { name: 'Show details' }).parentElement
    const rows = [...(header?.children ?? []), ...(header?.nextElementSibling?.children ?? [])]
    expect(rows.map((row) => row.textContent)).toEqual([
      'NEKODE-74 · First',
      'Show details',
      'ActiveArchived',
      'Blocked: No answer yet',
      'Next: Run checks',
      'Step 2/2 · Build',
    ])
    Object.defineProperty(region(), 'clientHeight', { configurable: true, value: 200 })
    Object.defineProperty(region(), 'scrollHeight', { configurable: true, value: 500 })
    fireEvent(window, new Event('resize'))
    expect(region().hasAttribute('data-more-below')).toBe(true)
    region().scrollTop = 300
    fireEvent.scroll(region())
    expect(region().hasAttribute('data-more-below')).toBe(false)
  })

  it('marks more records below in the list, which keeps its scroll on selection', async () => {
    const { panel, region } = await openProjectProgress(
      readSnapshot({ title: 'First' }, { id: 'other', ref: 'O-1', title: 'Other' }),
    )
    const list = panel().getByRole('list', { name: 'Task records' })
    expect(list.hasAttribute('data-more-below')).toBe(false)
    let scrollHeight = 500
    Object.defineProperty(list, 'clientHeight', { configurable: true, value: 200 })
    Object.defineProperty(list, 'scrollHeight', { configurable: true, get: () => scrollHeight })
    fireEvent(window, new Event('resize'))
    expect(list.hasAttribute('data-more-below')).toBe(true)
    expect(region().hasAttribute('data-more-below')).toBe(false)
    list.scrollTop = 300
    fireEvent.scroll(list)
    expect(list.hasAttribute('data-more-below')).toBe(false)
    // More records arrive.
    scrollHeight = 900
    fireEvent.click(panel().getByRole('button', { name: /Other/ }))
    await waitFor(() => expect(list.hasAttribute('data-more-below')).toBe(true))
    expect(list.scrollTop).toBe(300)
  })

  it('names what an invalid record needs and opens its file in Code at line 1', async () => {
    resetMockMonaco()
    vi.mocked(app.files.read).mockResolvedValue({
      kind: 'text',
      content: '# Record',
      language: 'markdown',
    })
    const path = 'work/T-1/progress.md'
    const { trigger, panel } = await openProjectProgress(
      readSnapshot({ recordState: 'invalid', errors: ['The `title` field is missing.'], path }),
    )
    const openFile = async () => {
      fireEvent.click(await panel().findByRole('button', { name: /Invalid record/ }))
      expect(panel().getByText('title').tagName).toBe('CODE')
      const link = panel().getByRole('button', { name: path })
      expect(link.parentElement?.textContent).toBe(
        `The title field is missing. Correct ${path} to see its steps.`,
      )
      fireEvent.click(link)
      expect(screen.queryByRole('region', { name: 'Task progress' })).toBeNull()
      expect(screen.getByTestId(testIdFor.filePreviewPane(path)).style.display).toBe('flex')
    }
    expect(trigger.getAttribute('aria-expanded')).toBe('true')
    await openFile()
    // A Markdown file opens rendered from the tree; here it is Code.
    await waitFor(() => expect(mockEditors).toHaveLength(1))
    await waitFor(() => expect(mockEditors[0].revealedLine).toBe(1))

    mockEditors[0].scrollTop = 400
    mockEditors[0].revealedLine = null
    openProjectHome(screen.getByTestId(testIdFor.projectSelect('p1')))
    fireEvent.click(screen.getByRole('button', { name: 'Task progress' }))
    await openFile()
    await waitFor(() => expect(mockEditors[0].revealedLine).toBe(1))
    expect(mockEditors).toHaveLength(1)
  })

  it('copies the path of a record from its menu, which closes before the panel', async () => {
    const { writeText } = stubClipboard()
    const path = 'work/T-1/progress.md'
    const { panel, trigger } = await openProjectProgress(
      readSnapshot({ recordState: 'invalid', path }),
    )
    fireEvent.click(panel().getByRole('button', { name: /Invalid record/ }))
    const link = panel().getByRole('button', { name: path })
    for (const open of [
      () => fireEvent.contextMenu(link),
      () => fireEvent.keyDown(link, { key: 'F10', shiftKey: true }),
      () => fireEvent.keyDown(link, { key: 'ContextMenu' }),
    ]) {
      open()
      const item = screen.getByRole('menuitem', { name: 'Copy path' })
      expect(document.activeElement).toBe(item)
      fireEvent.keyDown(item, { key: 'Escape' })
      expect(screen.queryByRole('menu')).toBeNull()
      expect(document.activeElement).toBe(link)
      expect(trigger.getAttribute('aria-expanded')).toBe('true')
    }
    fireEvent.contextMenu(link)
    fireEvent.click(screen.getByRole('menuitem', { name: 'Copy path' }))
    expect(writeText).toHaveBeenCalledExactlyOnceWith(path)
    expect(screen.queryByRole('menu')).toBeNull()
    expect(trigger.getAttribute('aria-expanded')).toBe('true')
    fireEvent.keyDown(link, { key: 'Escape' })
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    restoreClipboard()
  })

  it('does not link a record path outside the project or a missing one', async () => {
    const { panel } = await openProjectProgress(
      readSnapshot(
        { id: 'a', ref: 'up', recordState: 'invalid', path: '../other/task.md' },
        { id: 'b', ref: 'drive', recordState: 'invalid', path: 'C:\\other\\task.md' },
        { id: 'c', ref: 'root', recordState: 'invalid', path: '/etc/task.md' },
        { id: 'd', ref: 'none', recordState: 'invalid', path: null },
      ),
    )
    for (const [ref, path] of [
      ['up', '../other/task.md'],
      ['drive', 'C:\\other\\task.md'],
      ['root', '/etc/task.md'],
    ]) {
      fireEvent.click(panel().getByRole('button', { name: `${ref} Invalid record` }))
      expect(panel().getByText(path).tagName).toBe('CODE')
      expect(panel().queryByRole('button', { name: path })).toBeNull()
    }
    fireEvent.click(panel().getByRole('button', { name: 'none Invalid record' }))
    expect(panel().getByText('The task record is invalid.')).toBeTruthy()
    expect(panel().getByRole('article').textContent).not.toContain('Correct')
  })

  it('retries a failed read once, with the focus on the panel and then on the first record', async () => {
    const failed = { ...readSnapshot(), status: 'stale' as const, receivedAt: null }
    const { panel, region, emit } = await openProjectProgress({ ...failed, error: readFailure })
    const bindingReads = vi.mocked(app.taskProgress.getBinding).mock.calls.length
    const button = panel().getByRole('button', { name: 'Try again' })
    button.focus()
    fireEvent.click(button)
    fireEvent.click(button)
    expect(document.activeElement).toBe(region())
    expect(panel().getByText('Reading task progress…')).toBeTruthy()
    expect(panel().queryByText('Cannot read the records')).toBeNull()
    expect(panel().queryByRole('button', { name: 'Try again' })).toBeNull()
    await act(async () => undefined)
    expect(app.taskProgress.refresh).toHaveBeenCalledExactlyOnceWith('p1')
    expect(app.taskProgress.getBinding).toHaveBeenCalledTimes(bindingReads + 1)
    // The binding is read; the snapshot is not yet.
    expect(document.activeElement).toBe(region())

    emit(readSnapshot({ title: 'First' }))
    expect(panel().queryByText('Reading task progress…')).toBeNull()
    expect(document.activeElement).toBe(panel().getByRole('button', { name: /First/ }))
  })

  it('moves the focus to the first action when a retry gives no records', async () => {
    const failed = { ...readSnapshot(), status: 'stale' as const, receivedAt: null }
    const { panel, emit } = await openProjectProgress({ ...failed, error: readFailure })
    fireEvent.click(panel().getByRole('button', { name: 'Try again' }))
    await act(async () => undefined)
    emit({ ...failed, error: readFailure })
    expect(panel().getByText('Cannot read the records')).toBeTruthy()
    expect(document.activeElement).toBe(panel().getByRole('button', { name: 'Try again' }))
  })

  it('moves the focus to Show completed when a retry gives only completed records', async () => {
    const failed = { ...readSnapshot(), status: 'stale' as const, receivedAt: null }
    const { panel, emit } = await openProjectProgress({ ...failed, error: readFailure })
    fireEvent.click(panel().getByRole('button', { name: 'Try again' }))
    await act(async () => undefined)
    emit(readSnapshot({ title: 'Closed', state: 'completed' }))
    expect(panel().getByText('No records match the filter.')).toBeTruthy()
    expect(document.activeElement).toBe(panel().getByRole('checkbox', { name: 'Show completed' }))
  })

  it('keeps kept data, the selection and a moved focus through a retry', async () => {
    const snapshot = readSnapshot({ title: 'First' }, { id: 'other', ref: 'O-1', title: 'Other' })
    const { panel, emit } = await openProjectProgress({
      ...snapshot,
      status: 'stale',
      error: readFailure,
    })
    fireEvent.click(panel().getByRole('button', { name: /Other/ }))
    fireEvent.click(panel().getByRole('button', { name: 'Try again' }))
    expect(panel().getByRole('heading', { name: /Other/ })).toBeTruthy()
    const checkbox = panel().getByRole('checkbox', { name: 'Show completed' })
    checkbox.focus()
    await act(async () => undefined)
    emit(snapshot)
    expect(panel().queryByText('Out of date')).toBeNull()
    expect(panel().getByRole('heading', { name: /Other/ })).toBeTruthy()
    expect(document.activeElement).toBe(checkbox)
  })

  it.each([
    [
      'refuses',
      () => Promise.resolve(false),
      'NeKode does not read the task progress of this project.',
    ],
    ['rejects', () => Promise.reject(new Error('gone')), 'Failed to load task progress.'],
  ])('ends a retry with a message when main %s it', async (_case, refresh, message) => {
    const { panel } = await openProjectProgress({
      ...readSnapshot({ title: 'First' }),
      status: 'stale',
      error: readFailure,
    })
    vi.mocked(app.taskProgress.refresh).mockImplementation(refresh)
    fireEvent.click(panel().getByRole('button', { name: 'Try again' }))
    expect(await panel().findByText(message)).toBeTruthy()
    expect(panel().queryByText('Reading task progress…')).toBeNull()
    expect(panel().getByRole('button', { name: 'Try again' })).toBeTruthy()
    expect(panel().getByRole('button', { name: /First/ })).toBeTruthy()
  })

  it('observes again when a retry follows a failed observe', async () => {
    vi.mocked(app.taskProgress.observe).mockRejectedValue(new Error('Unavailable'))
    vi.mocked(app.taskProgress.refresh).mockResolvedValueOnce(false)
    const { panel, emit } = await openProjectProgress(null)
    vi.mocked(app.taskProgress.observe).mockClear().mockResolvedValue(undefined)
    fireEvent.click(panel().getByRole('button', { name: 'Try again' }))
    await act(async () => undefined)
    expect(app.taskProgress.observe).toHaveBeenCalledExactlyOnceWith(['p1'])
    expect(app.taskProgress.refresh).toHaveBeenCalledTimes(2)
    emit(readSnapshot({ title: 'First' }))
    expect(panel().getByRole('button', { name: /First/ })).toBeTruthy()
    expect(panel().queryByText('Failed to observe task progress.')).toBeNull()
  })

  it('reads failed settings again on a retry', async () => {
    const snapshot = readSnapshot({ title: 'First' })
    vi.mocked(app.taskProgress.get).mockResolvedValue(snapshot)
    vi.mocked(app.taskProgress.getBinding).mockRejectedValue(new Error('Unavailable'))
    const { trigger, panel, emit } = await renderProjectProgress()
    fireEvent.click(trigger)
    expect(await panel().findByText('Could not read the task progress settings.')).toBeTruthy()
    vi.mocked(app.taskProgress.getBinding).mockResolvedValue({ adapterId: 'example', config: {} })
    fireEvent.click(panel().getByRole('button', { name: 'Try again' }))
    await act(async () => undefined)
    emit({ ...snapshot })
    expect(panel().queryByText('Could not read the task progress settings.')).toBeNull()
    expect(panel().getByRole('button', { name: /First/ })).toBeTruthy()
  })

  it('distinguishes unconfigured project progress and opens Step progress settings for the project', async () => {
    const { trigger, panel } = await renderProjectProgress()
    fireEvent.click(trigger)
    expect(await panel().findByText('Task progress is not set up for this project.')).toBeTruthy()
    fireEvent.click(panel().getByRole('button', { name: 'Open Step progress settings' }))
    expect(screen.getByTestId(TEST_ID.settingsTaskProgressTab).getAttribute('aria-selected')).toBe(
      'true',
    )
    expect(app.taskProgress.getBinding).toHaveBeenLastCalledWith('p1')
  })

  it('distinguishes binding and snapshot loading, first adapter failures, and a valid empty snapshot', async () => {
    const binding = deferred<{ adapterId: string; config: Record<string, string> }>()
    vi.mocked(app.taskProgress.getBinding).mockReturnValue(binding.promise)
    const { trigger, panel, emit } = await renderProjectProgress()
    fireEvent.click(trigger)
    expect(panel().getByText('Loading task progress settings…')).toBeTruthy()
    await act(async () => binding.resolve({ adapterId: 'example', config: {} }))
    expect(panel().getByText('Waiting for task progress…')).toBeTruthy()

    const snapshot = { ...progressSnapshot(), tasks: [] }
    emit({
      ...snapshot,
      status: 'stale',
      error: { code: 'environment_unsupported', message: 'This adapter requires a local project.' },
    })
    expect(panel().getByText('Project environment is unsupported.')).toBeTruthy()
    expect(panel().getByText('This adapter requires a local project.')).toBeTruthy()
    expect(panel().queryByText('Out of date')).toBeNull()
    expect(
      panel().queryByText(
        'No work records yet. A record appears here when an agent starts a task.',
      ),
    ).toBeNull()
    emit({
      ...snapshot,
      status: 'stale',
      error: { code: 'unsupported_source', message: 'Cannot read this kind of task record.' },
    })
    expect(panel().getByText('Task record source is unsupported.')).toBeTruthy()
    emit({ ...snapshot, receivedAt: '2026-12-05T00:00:00Z' })
    expect(
      panel().getByText('No work records yet. A record appears here when an agent starts a task.'),
    ).toBeTruthy()
    expect(panel().queryByText('Task record source is unsupported.')).toBeNull()
  })

  it.each(['get', 'observe', 'getBinding'] as const)(
    'reports a failed task progress %s request inside the project panel',
    async (operation) => {
      vi.mocked(app.taskProgress.getBinding).mockResolvedValue({ adapterId: 'example', config: {} })
      vi.mocked(app.taskProgress[operation]).mockRejectedValue(new Error('Unavailable'))
      const { trigger, panel } = await renderProjectProgress()
      fireEvent.click(trigger)
      const expected = {
        get: 'Failed to load task progress.',
        observe: 'Failed to observe task progress.',
        getBinding: 'Could not read the task progress settings.',
      }
      expect(await panel().findByText(expected[operation])).toBeTruthy()
      expect(
        panel().queryByText(
          'No work records yet. A record appears here when an agent starts a task.',
        ),
      ).toBeNull()
    },
  )

  it('feeds both indicators from startup snapshots and project-scoped changed events, including stale and cleared states', async () => {
    vi.mocked(app.projects.list).mockResolvedValue([projectA, projectNoRuntime])
    vi.mocked(app.chats.list).mockImplementation(async (projectId) => [
      { id: `${projectId}-chat`, projectId, name: '[PS7] Codex', taskRef: 'NEKODE-74' },
    ])
    vi.mocked(app.taskProgress.get).mockImplementation(async (id) => progressSnapshot(id))
    let changed: (event: TaskProgressChangedEvent) => void = () => undefined
    vi.mocked(app.taskProgress.onChanged).mockImplementation((callback) => {
      changed = callback
      return vi.fn()
    })
    render(<App app={app} />)
    openProjectHome(await screen.findByTestId(testIdFor.projectSelect('p1')))
    fireEvent.click(await screen.findByTestId(testIdFor.chatRow('p1-chat')))
    await waitFor(() =>
      expect(screen.getByTestId(TEST_ID.taskProgressButton).textContent).toBe('1/2'),
    )
    expect(screen.getByTestId(testIdFor.chatTaskProgress('p1-chat')).textContent).toBe('1/2')

    fireEvent.click(screen.getByTestId(testIdFor.projectToggle('p2')))
    await screen.findByTestId(testIdFor.chatTaskProgress('p2-chat'))
    act(() => changed(progressSnapshot('p1', 'build')))
    expect(screen.getByTestId(testIdFor.chatTaskProgress('p1-chat')).textContent).toBe('2/2')
    expect(screen.getByTestId(testIdFor.chatTaskProgress('p2-chat')).textContent).toBe('1/2')
    expect(screen.getByTestId(TEST_ID.taskProgressButton).textContent).toBe('2/2')

    act(() =>
      changed({
        ...progressSnapshot('p1', 'build'),
        status: 'stale',
        error: { code: 'runtime', message: 'Source unavailable' },
      }),
    )
    expect(screen.getByTestId(TEST_ID.taskProgressButton).getAttribute('aria-label')).toMatch(
      /^Out of date: Source unavailable/,
    )
    expect(screen.getByTestId(testIdFor.chatTaskProgress('p1-chat')).style.opacity).toBe('0.5')
    const invalid = progressSnapshot()
    invalid.tasks[0].recordState = 'invalid'
    act(() => changed(invalid))
    expect(screen.queryByTestId(TEST_ID.taskProgressButton)).toBeNull()
    expect(screen.queryByTestId(testIdFor.chatTaskProgress('p1-chat'))).toBeNull()
    act(() => changed(progressSnapshot()))
    act(() => changed({ projectId: 'p1', cleared: true }))
    expect(screen.queryByTestId(TEST_ID.taskProgressButton)).toBeNull()
    expect(screen.queryByTestId(testIdFor.chatTaskProgress('p1-chat'))).toBeNull()
  })

  it.each(['clear', 'unobserve'] as const)(
    'rejects a startup get that resolves after %s',
    async (change) => {
      vi.mocked(app.projects.list).mockResolvedValue([projectA])
      vi.mocked(app.chats.list).mockResolvedValue([{ ...chatOne, taskRef: 'NEKODE-74' }])
      let resolveGet: (snapshot: TaskProgressSnapshot) => void = () => undefined
      vi.mocked(app.taskProgress.get).mockImplementation(
        () =>
          new Promise((resolve) => {
            resolveGet = resolve
          }),
      )
      let changed: (event: TaskProgressChangedEvent) => void = () => undefined
      vi.mocked(app.taskProgress.onChanged).mockImplementation((callback) => {
        changed = callback
        return vi.fn()
      })
      render(<App app={app} />)
      fireEvent.click(await screen.findByTestId(testIdFor.projectToggle('p1')))
      await screen.findByTestId(testIdFor.chatRow('t1'))
      await waitFor(() => expect(app.taskProgress.get).toHaveBeenCalledWith('p1'))
      if (change === 'clear') act(() => changed({ projectId: 'p1', cleared: true }))
      else fireEvent.click(screen.getByTestId(testIdFor.projectToggle('p1')))
      await act(async () => resolveGet(progressSnapshot()))
      expect(screen.queryByTestId(testIdFor.chatTaskProgress('t1'))).toBeNull()
      expect(screen.queryByTestId(TEST_ID.taskProgressButton)).toBeNull()
      if (change === 'unobserve') expect(app.taskProgress.observe).toHaveBeenLastCalledWith([])
    },
  )

  it('add-project: dialog result refreshes the list and selects the new project', async () => {
    let resolveInitialList: ((projects: ProjectInfo[]) => void) | null = null
    vi.mocked(app.projects.list)
      .mockImplementationOnce(
        () =>
          new Promise<ProjectInfo[]>((resolve) => {
            resolveInitialList = resolve
          }),
      )
      .mockResolvedValue([projectA])
    vi.mocked(app.projects.add).mockResolvedValue(projectA)

    render(<App app={app} />)
    await act(async () => {
      resolveInitialList?.([])
    })
    expect(screen.getByTestId(TEST_ID.emptyProjectList)).toBeTruthy()

    fireEvent.click(screen.getByTestId(TEST_ID.addProjectButton))
    expect(screen.getByRole('dialog', { name: 'Add Project' })).toBeTruthy()
    expect(app.projects.add).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Choose folder...' }))
    await waitFor(() => expect(app.projects.add).toHaveBeenCalledTimes(1))
    expect(app.projects.list).toHaveBeenCalledTimes(2)

    const row = await screen.findByTestId(testIdFor.projectRow('p1'))
    expect(row.getAttribute('data-selected')).toBe('true')
    expect(screen.getByTestId(TEST_ID.statusProjectName).textContent).toBe('Demo')
    expect(screen.getByTestId(TEST_ID.newChatButton)).toBeTruthy()
    expect(app.state.set).toHaveBeenCalledWith(APP_STATE_KEY.selectedProjectId, 'p1')
    expect(app.state.set).toHaveBeenCalledWith(APP_STATE_KEY.selectedChatId, '')
  })

  it('add-project: the empty screen offers the last project that was added but not opened', async () => {
    const failure = () => Promise.reject(new Error('list failed'))
    vi.mocked(app.projects.list).mockResolvedValueOnce([]).mockImplementation(failure)
    vi.mocked(app.projects.add)
      .mockResolvedValueOnce(projectNoRuntime)
      .mockResolvedValueOnce(projectA)
    render(<App app={app} />)
    const welcome = await screen.findByTestId(TEST_ID.welcomeSurface)

    for (const project of [projectNoRuntime, projectA]) {
      fireEvent.click(screen.getByTestId(TEST_ID.addProjectButton))
      fireEvent.click(screen.getByRole('button', { name: 'Choose folder...' }))
      await screen.findByRole('button', { name: 'Retry opening project' })
      expect(welcome.textContent).not.toContain(`Added, but not open yet: ${project.name}`)
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
      expect(welcome.textContent).toContain(`Added, but not open yet: ${project.name}`)
    }

    // A failure keeps the offer and says so.
    fireEvent.click(within(welcome).getByRole('button', { name: 'Open project' }))
    expect((await screen.findByTestId(TEST_ID.actionNotice)).textContent).toContain(
      'Unable to open the added project.',
    )
    expect(welcome.textContent).toContain(`Added, but not open yet: ${projectA.name}`)

    // Success selects the project without registering it again.
    vi.mocked(app.projects.list).mockResolvedValue([projectA, projectNoRuntime])
    fireEvent.click(within(welcome).getByRole('button', { name: 'Open project' }))
    const row = await screen.findByTestId(testIdFor.projectRow('p1'))
    await waitFor(() => expect(row.getAttribute('data-selected')).toBe('true'))
    expect(app.projects.add).toHaveBeenCalledTimes(2)
    expect(screen.queryByText(/Added, but not open yet/)).toBeNull()

    // The other one is still not open: offered again only when no project is selected.
    vi.mocked(app.projects.list).mockResolvedValue([projectNoRuntime])
    fireEvent.contextMenu(row)
    fireEvent.click(await screen.findByTestId(testIdFor.removeProject('p1')))
    await waitFor(() =>
      expect(screen.getByTestId(TEST_ID.welcomeSurface).textContent).toContain(
        `Added, but not open yet: ${projectNoRuntime.name}`,
      ),
    )

    // Removing it ends the offer.
    vi.mocked(app.projects.list).mockResolvedValue([])
    fireEvent.contextMenu(screen.getByTestId(testIdFor.projectRow(projectNoRuntime.id)))
    fireEvent.click(await screen.findByTestId(testIdFor.removeProject(projectNoRuntime.id)))
    expect(await screen.findByTestId(TEST_ID.welcomeAddProjectButton)).toBeTruthy()
    expect(screen.queryByText(/Added, but not open yet/)).toBeNull()
  })

  it('add-project: opening the project from the list ends its offer for good', async () => {
    vi.mocked(app.projects.list)
      .mockResolvedValueOnce([])
      .mockRejectedValueOnce(new Error('list failed'))
      .mockResolvedValue([projectA, projectNoRuntime])
    vi.mocked(app.projects.add)
      .mockResolvedValueOnce(projectNoRuntime)
      .mockResolvedValueOnce(projectA)
    render(<App app={app} />)
    await screen.findByTestId(TEST_ID.welcomeSurface)
    fireEvent.click(screen.getByTestId(TEST_ID.addProjectButton))
    fireEvent.click(screen.getByRole('button', { name: 'Choose folder...' }))
    await screen.findByRole('button', { name: 'Retry opening project' })
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    const open = screen.getByRole('button', { name: 'Open project' })
    // A held Enter does not press the button again.
    expect(fireEvent.keyDown(open, { key: 'Enter', repeat: true })).toBe(false)

    // The second project opens and brings the first one to the list.
    fireEvent.click(screen.getByTestId(TEST_ID.addProjectButton))
    fireEvent.click(screen.getByRole('button', { name: 'Choose folder...' }))
    openProjectHome(await screen.findByTestId(testIdFor.projectSelect(projectNoRuntime.id)))
    const other = screen.getByTestId(testIdFor.projectRow(projectNoRuntime.id))
    await waitFor(() => expect(other.getAttribute('data-selected')).toBe('true'))
    openProjectHome(screen.getByTestId(testIdFor.projectSelect('p1')))
    const row = screen.getByTestId(testIdFor.projectRow('p1'))
    await waitFor(() => expect(row.getAttribute('data-selected')).toBe('true'))

    vi.mocked(app.projects.list).mockResolvedValue([projectNoRuntime])
    fireEvent.contextMenu(row)
    fireEvent.click(await screen.findByTestId(testIdFor.removeProject('p1')))
    expect(await screen.findByTestId(TEST_ID.welcomeAddProjectButton)).toBeTruthy()
    expect(screen.queryByText(/Added, but not open yet/)).toBeNull()
  })

  it('add-project: cancelling the dialog (null) keeps the default empty state', async () => {
    vi.mocked(app.projects.add).mockResolvedValue(null)

    render(<App app={app} />)
    fireEvent.click(screen.getByTestId(TEST_ID.addProjectButton))
    fireEvent.click(screen.getByRole('button', { name: 'Choose folder...' }))
    await waitFor(() => expect(app.projects.add).toHaveBeenCalledTimes(1))

    expect(screen.getByTestId(TEST_ID.emptyProjectList)).toBeTruthy()
    expect(screen.getByTestId(TEST_ID.welcomeSurface)).toBeTruthy()
    expect(app.projects.list).toHaveBeenCalledTimes(1)
    expect(app.state.set).not.toHaveBeenCalled()
    expect(screen.getByRole('dialog', { name: 'Add Project' })).toBeTruthy()
  })

  it('welcome surface: the primary action reuses the add-project flow', async () => {
    vi.mocked(app.projects.add).mockResolvedValue(null)

    render(<App app={app} />)
    const welcome = getByTestIdString(TEST_ID.welcomeSurface)
    // The illustration layer is decorative: never announced to screen readers.
    expect(welcome.querySelector('[aria-hidden="true"]')).toBeTruthy()
    fireEvent.click(screen.getByTestId(TEST_ID.welcomeAddProjectButton))
    expect(screen.getByRole('combobox', { name: 'Project location' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Choose folder...' }))
    await waitFor(() => expect(app.projects.add).toHaveBeenCalledTimes(1))
  })

  it.each([
    {
      scenario: 'add-project: failures surface the typed error message',
      setup: () => {
        vi.mocked(app.projects.add).mockRejectedValue({
          nekodeAppError: true,
          code: 'conflict',
          message: 'This directory is already registered as a project.',
        })
      },
      action: async () => {
        fireEvent.click(screen.getByTestId(TEST_ID.addProjectButton))
        fireEvent.click(screen.getByRole('button', { name: 'Choose folder...' }))
      },
      assert: async () => {
        const notice = await screen.findByRole('alert')
        expect(notice.textContent).toContain('already registered')
      },
    },
    {
      scenario: 'new-chat: failures surface the typed error message and keep the affordance',
      setup: () => {
        vi.mocked(app.projects.list).mockResolvedValue([projectA])
        vi.mocked(app.chats.create).mockRejectedValue({
          nekodeAppError: true,
          code: 'not_found',
          message: 'Project not found.',
        })
      },
      action: async () => {
        openProjectHome(await screen.findByTestId(testIdFor.projectSelect('p1')))
        fireEvent.click(await screen.findByTestId(TEST_ID.newChatButton))
      },
      assert: async () => {
        const notice = await screen.findByTestId(TEST_ID.actionNotice)
        expect(notice.textContent).toContain('Project not found.')
        expect(screen.getByTestId(TEST_ID.newChatButton)).toBeTruthy()
      },
    },
    {
      scenario: 'open-in-file-explorer failures surface the typed error message as a notice',
      setup: () => {
        vi.mocked(app.projects.list).mockResolvedValue([projectA])
        vi.mocked(app.files.openRoot).mockRejectedValue({
          nekodeAppError: true,
          code: 'not_found',
          message: 'Project not found.',
        })
      },
      action: async () => {
        fireEvent.contextMenu(await screen.findByTestId(testIdFor.projectRow('p1')))
        fireEvent.click(await screen.findByRole('menuitem', { name: 'Open in file explorer' }))
      },
      assert: async () => {
        const notice = await screen.findByTestId(TEST_ID.actionNotice)
        expect(notice.textContent).toContain('Project not found.')
      },
    },
  ])('$scenario', async ({ setup, action, assert }) => {
    setup()
    render(<App app={app} />)
    await action()
    await assert()
  })

  it('add-project: the shared dialog adds WSL and selects it through the existing flow', async () => {
    vi.mocked(app.projects.wslDistributions).mockResolvedValue(['Ubuntu'])
    vi.mocked(app.projects.addWsl).mockResolvedValue(projectA)
    vi.mocked(app.projects.list).mockResolvedValueOnce([]).mockResolvedValue([projectA])
    render(<App app={app} />)
    await screen.findByTestId(TEST_ID.emptyProjectList)
    fireEvent.click(screen.getByTestId(TEST_ID.addProjectButton))
    expect(screen.queryByRole('button', { name: 'Add WSL Project' })).toBeNull()
    fireEvent.change(screen.getByLabelText('Project location'), { target: { value: 'wsl' } })
    await screen.findByRole('option', { name: 'Ubuntu' })
    fireEvent.change(screen.getByLabelText('Linux project directory'), {
      target: { value: '/home/user/project' },
    })
    fireEvent.click(
      within(screen.getByRole('dialog', { name: 'Add Project' })).getByRole('button', {
        name: 'Add Project',
      }),
    )
    await waitFor(() =>
      expect(app.projects.addWsl).toHaveBeenCalledWith('Ubuntu', '/home/user/project'),
    )
    const row = await screen.findByTestId(testIdFor.projectRow('p1'))
    expect(row.getAttribute('data-selected')).toBe('true')
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Add Project' })).toBeNull())
    expect(app.projects.add).not.toHaveBeenCalled()
  })

  it('add-project: modal blocks workspace shortcuts until it closes', async () => {
    vi.mocked(app.projects.list).mockResolvedValue([projectA])
    vi.mocked(app.chats.list).mockResolvedValue([chatOne, chatTwo])
    vi.mocked(app.state.get).mockImplementation(async (key) =>
      key === APP_STATE_KEY.selectedProjectId
        ? 'p1'
        : key === APP_STATE_KEY.selectedChatId
          ? 't1'
          : null,
    )
    render(<App app={app} />)
    await waitFor(() => expect(app.terminals.create).toHaveBeenCalledWith('t1', projectA.path))
    const bottomDisplay = screen.getByTestId(TEST_ID.bottomRegion).style.display
    fireEvent.click(screen.getByTestId(TEST_ID.addProjectButton))
    const dialog = screen.getByRole('dialog', { name: 'Add Project' })
    expect(dialog.getAttribute('aria-modal')).toBe('true')
    for (const code of ['Backquote', 'Tab', 'KeyN']) {
      fireEvent.keyDown(window, { code, ctrlKey: true, bubbles: true, cancelable: true })
    }
    expect(app.chats.create).not.toHaveBeenCalled()
    expect(screen.getByTestId(testIdFor.chatRow('t1')).getAttribute('data-selected')).toBe('true')
    expect(screen.getByTestId(TEST_ID.bottomRegion).style.display).toBe(bottomDisplay)
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    fireEvent.keyDown(window, { code: 'Tab', ctrlKey: true, bubbles: true, cancelable: true })
    await waitFor(() =>
      expect(screen.getByTestId(testIdFor.chatRow('t2')).getAttribute('data-selected')).toBe(
        'true',
      ),
    )
    fireEvent.keyDown(window, { code: 'KeyN', ctrlKey: true, bubbles: true, cancelable: true })
    await waitFor(() => expect(app.chats.create).toHaveBeenCalledWith('p1'))
    fireEvent.keyDown(window, { code: 'Backquote', ctrlKey: true, bubbles: true, cancelable: true })
    expect(screen.getByTestId(TEST_ID.bottomRegion).style.display).not.toBe(bottomDisplay)
  })

  it('new-chat: creates the chat immediately (no naming form) and selects it', async () => {
    vi.mocked(app.projects.list).mockResolvedValue([projectA])
    vi.mocked(app.chats.list).mockResolvedValue([chatOne])
    vi.mocked(app.chats.create).mockResolvedValue(chatTwo)

    render(<App app={app} />)
    openProjectHome(await screen.findByTestId(testIdFor.projectSelect('p1')))
    // No name is typed anywhere: the button creates the chat right away and
    // main derives the name from the shell (spec Behaviour 3).
    fireEvent.click(await screen.findByTestId(TEST_ID.newChatButton))

    await screen.findByTestId(testIdFor.chatRow('t2'))
    expect(app.chats.create).toHaveBeenCalledWith('p1')
    expect(app.chats.create).toHaveBeenCalledTimes(1)
    const chatRow = getByTestIdString(testIdFor.chatRow('t2'))
    expect(chatRow.getAttribute('data-selected')).toBe('true')
    expect(app.state.set).toHaveBeenCalledWith(APP_STATE_KEY.selectedProjectId, 'p1')
    expect(app.state.set).toHaveBeenCalledWith(APP_STATE_KEY.selectedChatId, 't2')
  })

  it('new-chat: two chats may carry the same name (shell label, duplicates allowed)', async () => {
    vi.mocked(app.projects.list).mockResolvedValue([projectA])
    vi.mocked(app.chats.list).mockResolvedValue([])
    // Both chats share the same shell-derived name.
    vi.mocked(app.chats.create)
      .mockResolvedValueOnce({ id: 't1', projectId: 'p1', name: 'PowerShell' })
      .mockResolvedValueOnce({ id: 't2', projectId: 'p1', name: 'PowerShell' })

    render(<App app={app} />)
    openProjectHome(await screen.findByTestId(testIdFor.projectSelect('p1')))
    const chats = await screen.findByTestId(testIdFor.projectChats('p1'))
    expect(within(chats).getByText('No open sessions')).toBeTruthy()
    expect(screen.queryByText('Recent sessions')).toBeNull()
    expect(screen.getByRole('button', { name: 'New session in Demo' })).toBeTruthy()
    expect(within(chats).queryByRole('list')).toBeNull()
    fireEvent.click(await screen.findByTestId(TEST_ID.newChatButton))
    await screen.findByTestId(testIdFor.chatRow('t1'))
    expect(screen.queryByText('Recent sessions')).toBeNull()
    expect(within(chats).queryByText('No open sessions')).toBeNull()
    fireEvent.click(screen.getByTestId(TEST_ID.newChatButton))
    await screen.findByTestId(testIdFor.chatRow('t2'))

    expect(
      screen.getByTestId(testIdFor.chatRow('t1')).querySelector('.nk-session-name')?.textContent,
    ).toBe('PowerShell')
    expect(
      screen.getByTestId(testIdFor.chatRow('t2')).querySelector('.nk-session-name')?.textContent,
    ).toBe('PowerShell')
    expect(getByTestIdString(testIdFor.chatRow('t2')).getAttribute('data-selected')).toBe('true')
  })

  it('Start new chat expands a collapsed project so the new chat row is visible', async () => {
    vi.mocked(app.projects.list).mockResolvedValue([projectA])
    vi.mocked(app.chats.list).mockResolvedValue([])
    vi.mocked(app.chats.create).mockResolvedValue({
      id: 't9',
      projectId: 'p1',
      name: 'PowerShell',
    })

    render(<App app={app} />)
    openProjectHome(await screen.findByTestId(testIdFor.projectSelect('p1')))
    // An empty selected project shows the "Start new chat" empty state
    // (spec Behaviour 11)…
    await screen.findByTestId(TEST_ID.startNewChatState)
    // …and the user collapses the project node with its chevron (the
    // chevron only toggles the subtree, NEKODE-96): it unmounts.
    fireEvent.click(screen.getByTestId(testIdFor.projectToggle('p1')))
    expect(screen.queryByTestId(testIdFor.projectChats('p1'))).toBeNull()

    fireEvent.click(screen.getByTestId(TEST_ID.startNewChatButton))
    await waitFor(() => expect(app.chats.create).toHaveBeenCalledWith('p1'))
    // The chat is created and selected — and its row must be visible in the
    // tree: creating a chat re-expands its project node (spec Behaviour 3).
    const chatRow = await screen.findByTestId(testIdFor.chatRow('t9'))
    expect(chatRow.getAttribute('data-selected')).toBe('true')
    expect(screen.getByTestId(testIdFor.projectChats('p1'))).toBeTruthy()
    expect(screen.getByTestId(TEST_ID.newChatButton)).toBeTruthy()
  })

  it('shows the welcome while the chat list is unloaded, then Start new chat once it loads empty', async () => {
    vi.mocked(app.projects.list).mockResolvedValue([projectA])
    let resolveChats: (chats: ChatInfo[]) => void = () => undefined
    vi.mocked(app.chats.list).mockImplementation(
      () =>
        new Promise<ChatInfo[]>((resolve) => {
          resolveChats = resolve
        }),
    )

    render(<App app={app} />)
    openProjectHome(await screen.findByTestId(testIdFor.projectSelect('p1')))
    await waitFor(() => expect(app.chats.list).toHaveBeenCalledWith('p1'))
    // Unanswered list: "no chats" is unknown, so the neutral welcome shows and
    // the empty-project affordance does not.
    expect(screen.getByTestId(TEST_ID.welcomeSurface)).toBeTruthy()
    expect(screen.queryByTestId(TEST_ID.startNewChatState)).toBeNull()

    await act(async () => resolveChats([]))
    // Loaded empty: the same selection now proves the project has no chats.
    await screen.findByTestId(TEST_ID.startNewChatState)
    expect(screen.queryByTestId(TEST_ID.welcomeSurface)).toBeNull()
  })

  function renderWithFlatTheme() {
    // Flat is hidden in the production theme picker. Enable it only while this App mounts.
    const storedTheme = localStorage.getItem(THEME_STORAGE_KEY)
    THEME_IDS.push('nekode-flat')
    localStorage.setItem(THEME_STORAGE_KEY, 'nekode-flat')
    try {
      render(<App app={app} />)
    } finally {
      THEME_IDS.pop()
      if (storedTheme === null) localStorage.removeItem(THEME_STORAGE_KEY)
      else localStorage.setItem(THEME_STORAGE_KEY, storedTheme)
    }
    expect(document.documentElement.dataset.theme).toBe('nekode-flat')
  }

  it.each([false, true])(
    'blank Projects space opens Add Project in Flat (has projects: %s)',
    async (hasProjects) => {
      vi.mocked(app.projects.list).mockResolvedValue(hasProjects ? [projectA] : [])
      renderWithFlatTheme()
      if (hasProjects) await screen.findByTestId(testIdFor.projectRow('p1'))
      else await screen.findByTestId(TEST_ID.emptyProjectList)
      const area = screen.getByTestId(TEST_ID.projectListArea)

      fireEvent.click(area)
      expect(screen.queryByRole('menu', { name: 'Projects' })).toBeNull()
      fireEvent.contextMenu(hasProjects ? area : screen.getByTestId(TEST_ID.emptyProjectList), {
        clientX: 40,
        clientY: 60,
      })
      const menu = screen.getByRole('menu', { name: 'Projects' })
      const action = within(menu).getByRole('menuitem', { name: 'Add Project' })
      expect(document.activeElement).toBe(action)
      expect(action.parentElement?.style.left).toBe('40px')
      expect(action.parentElement?.style.top).toBe('60px')
      expect(app.projects.add).not.toHaveBeenCalled()
      expect(within(menu).getAllByRole('menuitem')).toHaveLength(1)

      fireEvent.click(action)
      expect(screen.queryByRole('menu', { name: 'Projects' })).toBeNull()
      const dialog = await screen.findByRole('dialog', { name: 'Add Project' })
      fireEvent.click(within(dialog).getByRole('button', { name: 'Choose folder...' }))
      await waitFor(() => expect(app.projects.add).toHaveBeenCalledTimes(1))
    },
  )

  it('blank Projects menu supports keyboard opening, dismissal, and focus return in Midnight', async () => {
    render(<App app={app} />)
    await screen.findByTestId(TEST_ID.emptyProjectList)
    expect(document.documentElement.dataset.theme).toBe('nekode-midnight')
    const area = screen.getByTestId(TEST_ID.projectListArea)
    area.focus()
    fireEvent.keyDown(area, { key: 'ContextMenu' })
    expect(screen.getByRole('menu', { name: 'Projects' })).toBeTruthy()
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: 'Escape' })
    expect(screen.queryByRole('menu', { name: 'Projects' })).toBeNull()
    expect(document.activeElement).toBe(area)

    fireEvent.keyDown(area, { key: 'F10', shiftKey: true })
    fireEvent.click(screen.getByRole('menu', { name: 'Projects' }))
    expect(screen.queryByRole('menu', { name: 'Projects' })).toBeNull()
    expect(app.projects.add).not.toHaveBeenCalled()
  })

  it('blank Projects menu positions within the window and closes on right-click in Flat', async () => {
    renderWithFlatTheme()
    await screen.findByTestId(TEST_ID.emptyProjectList)
    const area = screen.getByTestId(TEST_ID.projectListArea)
    fireEvent.contextMenu(area, { clientX: window.innerWidth, clientY: window.innerHeight })
    const action = screen.getByRole('menuitem', { name: 'Add Project' })
    expect(Number.parseFloat(action.parentElement?.style.left ?? '')).toBeLessThan(
      window.innerWidth - 160,
    )
    expect(Number.parseFloat(action.parentElement?.style.top ?? '')).toBeLessThan(
      window.innerHeight - 40,
    )
    fireEvent.contextMenu(screen.getByRole('menu', { name: 'Projects' }))
    expect(screen.queryByRole('menu', { name: 'Projects' })).toBeNull()
    expect(app.projects.add).not.toHaveBeenCalled()
  })

  it('blank Projects gestures preserve row and New Chat menus and ignore chat rows', async () => {
    vi.mocked(app.projects.list).mockResolvedValue([projectA])
    vi.mocked(app.chats.list).mockResolvedValue([chatOne])
    render(<App app={app} />)
    const row = await screen.findByTestId(testIdFor.projectRow('p1'))
    fireEvent.contextMenu(row)
    expect(screen.getByRole('menuitem', { name: 'Project Settings' })).toBeTruthy()
    expect(screen.queryByRole('menu', { name: 'Projects' })).toBeNull()
    fireEvent.keyDown(window, { key: 'Escape' })
    openProjectHome(screen.getByTestId(testIdFor.projectSelect('p1')))
    fireEvent.contextMenu(await screen.findByTestId(testIdFor.chatRow('t1')))
    expect(screen.queryByRole('menu', { name: 'Projects' })).toBeNull()
    fireEvent.contextMenu(screen.getByTestId(TEST_ID.newChatButton))
    expect(screen.getByRole('menu', { name: 'New session with agent' })).toBeTruthy()
    expect(screen.queryByRole('menu', { name: 'Projects' })).toBeNull()
    fireEvent.keyDown(screen.getByTestId(TEST_ID.projectListArea), { key: 'ContextMenu' })
    expect(screen.getByRole('menu', { name: 'Projects' })).toBeTruthy()
    expect(screen.queryByRole('menu', { name: 'New session with agent' })).toBeNull()
    expect(app.chats.create).not.toHaveBeenCalled()
  })

  it('project context menu offers Open in file explorer and calls files.openRoot', async () => {
    vi.mocked(app.projects.list).mockResolvedValue([projectA])
    render(<App app={app} />)

    fireEvent.contextMenu(await screen.findByTestId(testIdFor.projectRow('p1')))
    const menu = await screen.findByTestId(TEST_ID.projectContextMenu)
    const items = within(menu)
      .getAllByRole('menuitem')
      .map((el) => el.textContent?.trim())
    expect(items).toEqual([
      'Open in file explorer',
      'Copy project path',
      'Open project tasks',
      'Project Settings',
      'Add to favorites',
      'Remove Project',
    ])
    expect(within(menu).getAllByRole('separator')).toHaveLength(2)

    fireEvent.click(screen.getByRole('menuitem', { name: 'Open in file explorer' }))
    await waitFor(() => expect(app.files.openRoot).toHaveBeenCalledWith('p1'))
    // The menu closes after the action runs.
    await waitFor(() => expect(screen.queryByTestId(TEST_ID.projectContextMenu)).toBeNull())
  })

  it('project context menu copies the project path to the clipboard (NEKODE-252)', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    vi.mocked(app.projects.list).mockResolvedValue([projectA])
    render(<App app={app} />)

    fireEvent.contextMenu(await screen.findByTestId(testIdFor.projectRow('p1')))
    await screen.findByTestId(TEST_ID.projectContextMenu)
    fireEvent.click(screen.getByRole('menuitem', { name: 'Copy project path' }))
    expect(writeText).toHaveBeenCalledWith(projectA.path)
    await waitFor(() => expect(screen.queryByTestId(TEST_ID.projectContextMenu)).toBeNull())

    writeText.mockRejectedValueOnce(new Error('denied'))
    fireEvent.contextMenu(screen.getByTestId(testIdFor.projectRow('p1')))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Copy project path' }))
    expect(await screen.findByText('Failed to copy the project path.')).toBeTruthy()
  })

  // New Chat agent profile menu (spec new-chat-agent-menu). The menu is opened
  // on the left panel's per-project New Chat button; a plain left click keeps
  // the existing chat flow (covered by the new-chat tests above).
  async function openAgentMenu(): Promise<HTMLElement> {
    fireEvent.contextMenu(await screen.findByTestId(TEST_ID.newChatButton))
    return screen.findByTestId(TEST_ID.newChatAgentMenu)
  }

  it('new-chat agent menu: right click lists the project profiles and creates no chat', async () => {
    vi.mocked(app.projects.list).mockResolvedValue([projectA])
    vi.mocked(app.chats.list).mockResolvedValue([])
    vi.mocked(app.agentProfiles.get).mockResolvedValue({
      defaultId: null,
      profiles: [codexProfile, claudeProfile],
    })

    render(<App app={app} />)
    openProjectHome(await screen.findByTestId(testIdFor.projectSelect('p1')))
    fireEvent.contextMenu(await screen.findByTestId(TEST_ID.newChatButton), {
      clientX: 40,
      clientY: 60,
    })

    const menu = await screen.findByTestId(TEST_ID.newChatAgentMenu)
    await waitFor(() =>
      expect(screen.getByTestId(testIdFor.newChatAgentProfile('prof-1')).textContent).toBe('Codex'),
    )
    // Stored document order, one item per profile, from this project's document.
    expect(screen.getByTestId(testIdFor.newChatAgentProfile('prof-2')).textContent).toBe('Claude')
    expect(app.agentProfiles.get).toHaveBeenCalledWith('p1')
    // The pointer gesture positions the menu at the pointer.
    expect(menu.style.left).toBe('40px')
    expect(menu.style.top).toBe('60px')
    // The gesture itself creates no chat.
    expect(app.chats.create).not.toHaveBeenCalled()
    expect(app.chats.createWithAgent).not.toHaveBeenCalled()
  })

  it('new-chat agent menu: keyboard opens it below and to the right in Midnight, Escape and outside click close it', async () => {
    vi.mocked(app.projects.list).mockResolvedValue([projectA])
    vi.mocked(app.chats.list).mockResolvedValue([])
    vi.mocked(app.agentProfiles.get).mockResolvedValue({
      defaultId: null,
      profiles: [codexProfile],
    })

    render(<App app={app} />)
    openProjectHome(await screen.findByTestId(testIdFor.projectSelect('p1')))
    const button = await screen.findByTestId(TEST_ID.newChatButton)
    // jsdom reports a zero rect; the button's real geometry decides the
    // keyboard position (4 px below and to the right of the button).
    vi.spyOn(button, 'getBoundingClientRect').mockReturnValue({
      x: 12,
      y: 10,
      top: 10,
      left: 12,
      right: 100,
      bottom: 34,
      width: 88,
      height: 24,
      toJSON: () => ({}),
    } as DOMRect)

    fireEvent.keyDown(button, { key: 'ContextMenu' })
    const menu = await screen.findByTestId(TEST_ID.newChatAgentMenu)
    expect(menu.style.left).toBe('104px')
    expect(menu.style.top).toBe('38px')
    fireEvent.keyDown(window, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByTestId(TEST_ID.newChatAgentMenu)).toBeNull())

    fireEvent.keyDown(button, { key: 'F10', shiftKey: true })
    const reopened = await screen.findByTestId(TEST_ID.newChatAgentMenu)
    // An outside click (the backdrop) closes it.
    fireEvent.click(reopened.parentElement as HTMLElement)
    await waitFor(() => expect(screen.queryByTestId(TEST_ID.newChatAgentMenu)).toBeNull())
    expect(app.chats.createWithAgent).not.toHaveBeenCalled()
  })

  it('new-chat agent menu: a keyboard gesture closes the other menu first', async () => {
    vi.mocked(app.projects.list).mockResolvedValue([projectA])
    vi.mocked(app.chats.list).mockResolvedValue([])
    vi.mocked(app.agentProfiles.get).mockResolvedValue({
      defaultId: null,
      profiles: [codexProfile],
    })

    render(<App app={app} />)
    openProjectHome(await screen.findByTestId(testIdFor.projectSelect('p1')))
    // The project-row menu is open (spec Behaviour 7: one menu at a time)…
    fireEvent.contextMenu(screen.getByTestId(testIdFor.projectRow('p1')))
    expect(await screen.findByTestId(TEST_ID.projectContextMenu)).toBeTruthy()

    // …and a keyboard gesture on the New Chat button swaps it for the agent
    // menu instead of stacking a second overlay on top.
    fireEvent.keyDown(screen.getByTestId(TEST_ID.newChatButton), { key: 'ContextMenu' })
    expect(await screen.findByTestId(TEST_ID.newChatAgentMenu)).toBeTruthy()
    expect(screen.queryByTestId(TEST_ID.projectContextMenu)).toBeNull()

    // The other direction: a keyboard gesture on the project row closes the
    // agent menu and opens the project menu.
    fireEvent.keyDown(screen.getByTestId(testIdFor.projectRow('p1')), { key: 'ContextMenu' })
    expect(await screen.findByTestId(TEST_ID.projectContextMenu)).toBeTruthy()
    expect(screen.queryByTestId(TEST_ID.newChatAgentMenu)).toBeNull()
  })

  it('action bar new session menu opens by mouse and keyboard and launches the selected agent', async () => {
    vi.mocked(app.projects.list).mockResolvedValue([projectA])
    vi.mocked(app.chats.list).mockResolvedValue([])
    vi.mocked(app.agentProfiles.get).mockResolvedValue({
      defaultId: null,
      profiles: [codexProfile],
    })
    vi.mocked(app.chats.createWithAgent).mockResolvedValue({
      id: 'a7',
      projectId: 'p1',
      name: 'Codex',
      agentName: 'Codex',
    })
    render(<App app={app} />)
    openProjectHome(await screen.findByTestId(testIdFor.projectSelect('p1')))
    const button = await screen.findByTestId(TEST_ID.actionNewChat)
    fireEvent.contextMenu(button, { clientX: 40, clientY: 60 })
    expect(await screen.findByTestId(testIdFor.newChatAgentProfile('prof-1'))).toBeTruthy()
    expect(app.chats.createWithAgent).not.toHaveBeenCalled()
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByTestId(TEST_ID.newChatAgentMenu)).toBeNull()
    fireEvent.keyDown(button, { key: 'F10', shiftKey: true })
    fireEvent.click(await screen.findByTestId(testIdFor.newChatAgentProfile('prof-1')))
    await waitFor(() => expect(app.chats.createWithAgent).toHaveBeenCalledWith('p1', 'prof-1'))
    expect(app.chats.create).not.toHaveBeenCalled()
  })

  it('new-chat agent menu: choosing a profile creates and adopts the agent chat', async () => {
    const agentChat: ChatInfo = {
      id: 'a7',
      projectId: 'p1',
      name: '[PowerShell] Codex',
      agentName: 'Codex',
    }
    vi.mocked(app.projects.list).mockResolvedValue([projectA])
    vi.mocked(app.chats.list).mockResolvedValue([])
    vi.mocked(app.agentProfiles.get).mockResolvedValue({
      defaultId: null,
      profiles: [codexProfile, claudeProfile],
    })
    vi.mocked(app.chats.createWithAgent).mockResolvedValue(agentChat)

    render(<App app={app} />)
    await openAgentMenu()
    fireEvent.click(await screen.findByTestId(testIdFor.newChatAgentProfile('prof-1')))

    await waitFor(() => expect(app.chats.createWithAgent).toHaveBeenCalledWith('p1', 'prof-1'))
    // One gesture, one chat: the menu is gone before the launch resolves.
    expect(app.chats.createWithAgent).toHaveBeenCalledTimes(1)
    expect(app.chats.create).not.toHaveBeenCalled()
    await waitFor(() => expect(screen.queryByTestId(TEST_ID.newChatAgentMenu)).toBeNull())
    // Adopted like a Kanban Start chat: selected, project expanded, terminal
    // tab active.
    const row = await screen.findByTestId(testIdFor.chatRow('a7'))
    expect(row.getAttribute('data-selected')).toBe('true')
    expect(row.getAttribute('aria-label')).toContain('Codex, Codex, idle')
    // The profile name and the app of the second line.
    expect(within(row).getAllByText('Codex')).toHaveLength(2)
    expect(screen.getByTestId(testIdFor.projectChats('p1'))).toBeTruthy()
    expect(screen.getByTestId(TEST_ID.tabTerminal).textContent).toBe('[PowerShell] Codex')
    expect(screen.getByTestId(TEST_ID.tabTerminal).getAttribute('data-selected')).toBe('true')
    expect(app.state.set).toHaveBeenCalledWith(APP_STATE_KEY.selectedChatId, 'a7')
  })

  it('restores persisted Kanban identity into navigation on startup', async () => {
    vi.mocked(app.projects.list).mockResolvedValue([projectA])
    vi.mocked(app.chats.list).mockResolvedValue([
      {
        id: 'restored',
        projectId: 'p1',
        name: '[PS7] Old profile name',
        taskRef: 'NEKODE-42',
        agentName: 'Claude',
      },
    ])
    render(<App app={app} />)
    openProjectHome(await screen.findByTestId(testIdFor.projectSelect('p1')))
    const row = await screen.findByTestId(testIdFor.chatRow('restored'))
    expect(within(row).getByText('NEKODE-42')).toBeTruthy()
    expect(within(row).getByText('Claude')).toBeTruthy()
    expect(row.textContent).not.toContain('Old profile name')
  })

  it('offers Choose AI profiles in New Chat when the project has no profiles', async () => {
    vi.mocked(app.projects.list).mockResolvedValue([projectA])
    vi.mocked(app.chats.list).mockResolvedValue([])
    vi.mocked(app.agentProfiles.get).mockResolvedValue({ defaultId: null, profiles: [] })

    render(<App app={app} />)
    await openAgentMenu()
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Choose AI profiles…' }))

    // Project Settings on the profile selection tab, and no chat of any kind.
    const agentsTab = await screen.findByTestId(TEST_ID.settingsAgentsTab)
    expect(agentsTab.getAttribute('aria-selected')).toBe('true')
    expect(await screen.findByRole('dialog', { name: 'Project Settings' })).toBeTruthy()
    await waitFor(() => expect(screen.queryByTestId(TEST_ID.newChatAgentMenu)).toBeNull())
    expect(app.chats.createWithAgent).not.toHaveBeenCalled()
    expect(app.chats.create).not.toHaveBeenCalled()
  })

  it('offers Choose AI profiles in New Chat when the project has profiles', async () => {
    vi.mocked(app.projects.list).mockResolvedValue([projectA])
    vi.mocked(app.chats.list).mockResolvedValue([])
    vi.mocked(app.agentProfiles.get).mockResolvedValue({
      defaultId: null,
      profiles: [codexProfile],
    })

    render(<App app={app} />)
    await openAgentMenu()
    expect(await screen.findByTestId(testIdFor.newChatAgentProfile('prof-1'))).toBeTruthy()
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Choose AI profiles…' }))

    const agentsTab = await screen.findByTestId(TEST_ID.settingsAgentsTab)
    expect(agentsTab.getAttribute('aria-selected')).toBe('true')
    expect(await screen.findByRole('dialog', { name: 'Project Settings' })).toBeTruthy()
    await waitFor(() => expect(screen.queryByTestId(TEST_ID.newChatAgentMenu)).toBeNull())
    expect(app.chats.createWithAgent).not.toHaveBeenCalled()
    expect(app.chats.create).not.toHaveBeenCalled()
  })

  it('new-chat agent menu: the loading row shows while the profiles are read, then the names', async () => {
    let release: (document: AgentProfilesDocument) => void = () => undefined
    vi.mocked(app.projects.list).mockResolvedValue([projectA])
    vi.mocked(app.chats.list).mockResolvedValue([])
    vi.mocked(app.agentProfiles.get).mockReturnValue(
      new Promise<AgentProfilesDocument>((resolve) => {
        release = resolve
      }),
    )

    render(<App app={app} />)
    await openAgentMenu()

    // Non-actionable loading row: nothing can be chosen yet.
    expect(screen.getByTestId(TEST_ID.newChatAgentMenuLoading).textContent).toBe('Loading…')
    expect(screen.queryByRole('menuitem')).toBeNull()
    await act(async () => {
      release({ defaultId: null, profiles: [codexProfile] })
    })
    await waitFor(() =>
      expect(screen.getByTestId(testIdFor.newChatAgentProfile('prof-1')).textContent).toBe('Codex'),
    )
    expect(screen.queryByTestId(TEST_ID.newChatAgentMenuLoading)).toBeNull()
    expect(app.chats.createWithAgent).not.toHaveBeenCalled()
  })

  it('new-chat agent menu: a failed profile load shows the failure row and creates no chat', async () => {
    vi.mocked(app.projects.list).mockResolvedValue([projectA])
    vi.mocked(app.chats.list).mockResolvedValue([])
    vi.mocked(app.agentProfiles.get).mockRejectedValue({
      nekodeAppError: true,
      code: 'unknown',
      message: 'Database error.',
    })

    render(<App app={app} />)
    await openAgentMenu()

    const failure = await screen.findByTestId(TEST_ID.newChatAgentMenuError)
    expect(failure.textContent).toBe('Failed to load agent profiles.')
    expect(screen.queryByRole('menuitem')).toBeNull()
    expect(app.chats.createWithAgent).not.toHaveBeenCalled()
  })

  it('new-chat agent menu: a failed launch surfaces a typed notice and keeps the affordance', async () => {
    vi.mocked(app.projects.list).mockResolvedValue([projectA])
    vi.mocked(app.chats.list).mockResolvedValue([])
    vi.mocked(app.agentProfiles.get).mockResolvedValue({
      defaultId: null,
      profiles: [codexProfile, claudeProfile],
    })
    vi.mocked(app.chats.createWithAgent).mockRejectedValueOnce({
      nekodeAppError: true,
      code: 'not_found',
      message: 'The selected agent profile is no longer available.',
    })

    render(<App app={app} />)
    await openAgentMenu()
    fireEvent.click(await screen.findByTestId(testIdFor.newChatAgentProfile('prof-1')))

    const notice = await screen.findByTestId(TEST_ID.actionNotice)
    expect(notice.textContent).toContain('The selected agent profile is no longer available.')
    expect(screen.queryByTestId(testIdFor.chatRow('t9'))).toBeNull()
    expect(screen.getByTestId(TEST_ID.newChatButton)).toBeTruthy()

    // An unclassified failure falls back to the launch's own message; no chat
    // is ever adopted for a failed launch.
    vi.mocked(app.chats.createWithAgent).mockRejectedValueOnce(new Error('EPERM: spawn'))
    await openAgentMenu()
    fireEvent.click(await screen.findByTestId(testIdFor.newChatAgentProfile('prof-2')))
    await waitFor(() =>
      expect(screen.getByTestId(TEST_ID.actionNotice).textContent).toContain(
        'Failed to start the agent chat.',
      ),
    )
    expect(screen.queryByTestId(testIdFor.chatRow('t9'))).toBeNull()
  })

  it('remove-project: falls back to the default empty state and drops removed data', async () => {
    vi.mocked(app.projects.list).mockResolvedValueOnce([projectA]).mockResolvedValue([])
    vi.mocked(app.chats.list).mockResolvedValue([chatOne])

    render(<App app={app} />)
    openProjectHome(await screen.findByTestId(testIdFor.projectSelect('p1')))
    await screen.findByTestId(testIdFor.chatRow('t1'))

    // Removal is reachable only from the row context menu (spec Behaviour 3).
    fireEvent.contextMenu(getByTestIdString(testIdFor.projectRow('p1')))
    fireEvent.click(await screen.findByTestId(testIdFor.removeProject('p1')))
    await waitFor(() => expect(app.projects.remove).toHaveBeenCalledWith('p1'))

    expect(await screen.findByTestId(TEST_ID.emptyProjectList)).toBeTruthy()
    expect(screen.getByTestId(TEST_ID.welcomeSurface)).toBeTruthy()
    expect(screen.queryByTestId(TEST_ID.statusProjectName)).toBeNull()
    expect(screen.queryByTestId(testIdFor.chatRow('t1'))).toBeNull()
    expect(app.projects.list).toHaveBeenCalledTimes(2)
    expect(app.state.set).toHaveBeenCalledWith(APP_STATE_KEY.selectedProjectId, '')
    expect(app.state.set).toHaveBeenCalledWith(APP_STATE_KEY.selectedChatId, '')
  })

  it('remove-project: keeps the current selection when a different project is removed', async () => {
    vi.mocked(app.projects.list)
      .mockResolvedValueOnce([projectA, projectNoRuntime])
      .mockResolvedValue([projectA])
    vi.mocked(app.chats.list).mockResolvedValue([chatOne])

    render(<App app={app} />)
    openProjectHome(await screen.findByTestId(testIdFor.projectSelect('p1')))
    await screen.findByTestId(testIdFor.chatRow('t1'))
    fireEvent.click(screen.getByTestId(testIdFor.chatRow('t1')))
    expect(app.state.set).toHaveBeenCalledWith(APP_STATE_KEY.selectedProjectId, 'p1')
    expect(app.state.set).toHaveBeenCalledWith(APP_STATE_KEY.selectedChatId, 't1')

    vi.mocked(app.state.set).mockClear()
    fireEvent.contextMenu(getByTestIdString(testIdFor.projectRow('p2')))
    fireEvent.click(await screen.findByTestId(testIdFor.removeProject('p2')))
    await waitFor(() => expect(app.projects.remove).toHaveBeenCalledWith('p2'))
    await waitFor(() => expect(app.projects.list).toHaveBeenCalledTimes(2))

    expect(screen.queryByTestId(testIdFor.projectRow('p2'))).toBeNull()
    expect(getByTestIdString(testIdFor.projectRow('p1')).getAttribute('data-selected')).toBe('true')
    expect(getByTestIdString(testIdFor.chatRow('t1')).getAttribute('data-selected')).toBe('true')
    expect(app.state.set).not.toHaveBeenCalledWith(APP_STATE_KEY.selectedProjectId, '')
    expect(app.state.set).not.toHaveBeenCalledWith(APP_STATE_KEY.selectedChatId, '')
  })

  it('remove-project: does not clear selection if user switched projects while removal was in flight', async () => {
    vi.mocked(app.projects.list).mockResolvedValue([projectA, projectNoRuntime])
    vi.mocked(app.chats.list).mockImplementation(async (projectId) =>
      projectId === 'p1' ? [chatOne] : [chatOtherProject],
    )
    let resolveRemove: (() => void) | undefined
    vi.mocked(app.projects.remove).mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          resolveRemove = resolve
        }),
    )

    render(<App app={app} />)
    openProjectHome(await screen.findByTestId(testIdFor.projectSelect('p1')))
    await screen.findByTestId(testIdFor.chatRow('t1'))
    expect(getByTestIdString(testIdFor.projectRow('p1')).getAttribute('data-selected')).toBe('true')

    // Start removing p1
    fireEvent.contextMenu(getByTestIdString(testIdFor.projectRow('p1')))
    fireEvent.click(await screen.findByTestId(testIdFor.removeProject('p1')))
    await waitFor(() => expect(app.projects.remove).toHaveBeenCalledWith('p1'))

    // While removal is in flight, user selects p2
    openProjectHome(screen.getByTestId(testIdFor.projectSelect('p2')))
    expect(getByTestIdString(testIdFor.projectRow('p2')).getAttribute('data-selected')).toBe('true')

    // Now removal of p1 settles
    vi.mocked(app.projects.list).mockResolvedValue([projectNoRuntime])
    await act(async () => {
      resolveRemove?.()
    })

    // p2 must STILL be selected, not wiped to null!
    await waitFor(() => {
      expect(getByTestIdString(testIdFor.projectRow('p2')).getAttribute('data-selected')).toBe(
        'true',
      )
    })
  })

  it('remove-project: clears selection if user switched to the project being removed while removal was in flight', async () => {
    vi.mocked(app.projects.list).mockResolvedValue([projectA, projectNoRuntime])
    vi.mocked(app.chats.list).mockImplementation(async (projectId) =>
      projectId === 'p1' ? [chatOne] : [chatOtherProject],
    )
    let resolveRemove: (() => void) | undefined
    vi.mocked(app.projects.remove).mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          resolveRemove = resolve
        }),
    )

    render(<App app={app} />)
    // Initially select p2
    openProjectHome(await screen.findByTestId(testIdFor.projectSelect('p2')))
    await screen.findByTestId(testIdFor.chatRow('u1'))
    expect(getByTestIdString(testIdFor.projectRow('p2')).getAttribute('data-selected')).toBe('true')

    // Start removing p1
    fireEvent.contextMenu(getByTestIdString(testIdFor.projectRow('p1')))
    fireEvent.click(await screen.findByTestId(testIdFor.removeProject('p1')))
    await waitFor(() => expect(app.projects.remove).toHaveBeenCalledWith('p1'))

    // While removal is in flight, user selects p1
    openProjectHome(screen.getByTestId(testIdFor.projectSelect('p1')))
    expect(getByTestIdString(testIdFor.projectRow('p1')).getAttribute('data-selected')).toBe('true')

    // Now removal of p1 settles
    vi.mocked(app.projects.list).mockResolvedValue([projectNoRuntime])
    await act(async () => {
      resolveRemove?.()
    })

    // p1 was removed, so selection must be cleared to null, NOT left dangling on p1!
    await waitFor(() => {
      expect(screen.queryByTestId(testIdFor.projectRow('p1'))).toBeNull()
      expect(screen.queryByTestId(TEST_ID.statusProjectName)).toBeNull()
    })
  })

  it('hydrates the persisted selection without rewriting it', async () => {
    vi.mocked(app.projects.list).mockResolvedValue([projectA])
    vi.mocked(app.chats.list).mockResolvedValue([chatOne])
    vi.mocked(app.state.get).mockImplementation(async (key) => {
      if (key === APP_STATE_KEY.selectedProjectId) return 'p1'
      if (key === APP_STATE_KEY.selectedChatId) return 't1'
      return null
    })

    render(<App app={app} />)
    const chatRow = await screen.findByTestId(testIdFor.chatRow('t1'))
    expect(chatRow.getAttribute('data-selected')).toBe('true')
    expect(getByTestIdString(testIdFor.projectRow('p1')).getAttribute('data-selected')).toBe('true')
    expect(screen.getByTestId(TEST_ID.statusProjectName).textContent).toBe('Demo')
    expect(app.state.set).not.toHaveBeenCalled()
  })

  it('drops a stale persisted selection pointing at a removed project', async () => {
    vi.mocked(app.projects.list).mockResolvedValue([projectA])
    vi.mocked(app.state.get).mockImplementation(async (key) => {
      if (key === APP_STATE_KEY.selectedProjectId) return 'p-gone'
      if (key === APP_STATE_KEY.selectedChatId) return 't-gone'
      return null
    })

    render(<App app={app} />)
    await screen.findByTestId(testIdFor.projectRow('p1'))
    expect(getByTestIdString(testIdFor.projectRow('p1')).getAttribute('data-selected')).toBe(
      'false',
    )
    expect(screen.queryByTestId(TEST_ID.statusProjectName)).toBeNull()
    const row = screen.getByTestId(testIdFor.projectRow('p1'))
    const newChat = within(row).getByRole('button', { name: /^New (session in Demo|chat)/ })
    expect(newChat.textContent).toBe('')
    expect(newChat.nextElementSibling).toBe(screen.getByTestId(testIdFor.projectFiles('p1')))
    expect(app.chats.list).not.toHaveBeenCalled()
  })

  it('drops a stale persisted chat but keeps the valid project', async () => {
    vi.mocked(app.projects.list).mockResolvedValue([projectA])
    vi.mocked(app.chats.list).mockResolvedValue([chatOne])
    vi.mocked(app.state.get).mockImplementation(async (key) => {
      if (key === APP_STATE_KEY.selectedProjectId) return 'p1'
      if (key === APP_STATE_KEY.selectedChatId) return 't-gone'
      return null
    })

    render(<App app={app} />)
    await screen.findByTestId(TEST_ID.statusProjectName)
    expect(screen.getByTestId(TEST_ID.statusProjectName).textContent).toBe('Demo')
    expect(getByTestIdString(testIdFor.chatRow('t1')).getAttribute('data-selected')).toBe('false')
    expect(screen.getByTestId(TEST_ID.newChatButton)).toBeTruthy()
  })

  it('renders the project name, absolute path and runtime label in the status bar', async () => {
    vi.mocked(app.projects.list).mockResolvedValue([projectA])

    render(<App app={app} />)
    openProjectHome(await screen.findByTestId(testIdFor.projectSelect('p1')))

    expect(screen.getByTestId(TEST_ID.statusProjectName).textContent).toBe('Demo')
    expect(screen.getByTestId(TEST_ID.statusProjectPath).textContent).toBe('D:/code/demo')
    expect(screen.getByTestId(TEST_ID.statusRuntimes).textContent).toContain('Node 24')
  })

  it('hydrates region sizes from persisted state', async () => {
    vi.mocked(app.state.get).mockImplementation(async (key) => {
      if (key === APP_STATE_KEY.leftRegionWidth) return '340'
      if (key === APP_STATE_KEY.bottomRegionHeight) return '300'
      return null
    })

    render(<App app={app} />)
    await waitFor(() => {
      expect(getByTestIdString(TEST_ID.leftNav).style.width).toBe('340px')
    })
    expect(app.state.get).toHaveBeenCalledWith(APP_STATE_KEY.leftRegionWidth)
    expect(app.state.get).toHaveBeenCalledWith(APP_STATE_KEY.bottomRegionHeight)
  })

  it('uses a keyboard-accessible Midnight drawer at 900px and restores the wide panel state', async () => {
    const originalWidth = window.innerWidth
    vi.mocked(app.state.get).mockImplementation(async (key) => {
      if (key === APP_STATE_KEY.leftRegionWidth) return '340'
      if (key === APP_STATE_KEY.leftRegionOpen) return '0'
      return null
    })
    const resize = (width: number) => {
      window.innerWidth = width
      fireEvent.resize(window)
    }

    try {
      resize(900)
      render(<App app={app} />)
      const drawer = screen.getByTestId(TEST_ID.leftNav)
      const toggle = screen.getByTestId(TEST_ID.leftDrawerToggle)
      const projects = within(drawer).getByRole('button', { name: 'Projects' })
      expect(toggle.getAttribute('aria-controls')).toBe(drawer.id)
      expect(toggle.getAttribute('aria-expanded')).toBe('false')
      expect(drawer.closest('[inert]')).toBeTruthy()

      fireEvent.click(toggle)
      expect(toggle.getAttribute('aria-expanded')).toBe('true')
      expect(drawer.closest('[inert]')).toBeNull()
      expect(document.activeElement).toBe(projects)
      expect(screen.getByTestId(TEST_ID.centerSurface).closest('[inert]')).toBeTruthy()
      expect(screen.queryByTestId(TEST_ID.leftResizeHandle)).toBeNull()

      fireEvent.keyDown(projects, { key: 'Tab', shiftKey: true })
      expect(document.activeElement).toBe(screen.getByTestId(TEST_ID.panelAppVersion))
      fireEvent.keyDown(document.activeElement as Element, { key: 'Tab' })
      expect(document.activeElement).toBe(projects)
      fireEvent.keyDown(projects, { key: 'ArrowRight' })
      const sessions = within(drawer).getByRole('button', { name: /^Sessions/ })
      expect(document.activeElement).toBe(sessions)
      fireEvent.keyDown(sessions, { key: 'Escape' })
      expect(toggle.getAttribute('aria-expanded')).toBe('false')
      expect(document.activeElement).toBe(toggle)
      expect(screen.getByTestId(TEST_ID.centerSurface).closest('[inert]')).toBeNull()

      fireEvent.keyDown(toggle, { key: 'b', code: 'KeyB', ctrlKey: true })
      expect(document.activeElement).toBe(sessions)
      fireEvent.click(screen.getByTestId(TEST_ID.leftDrawerOverlay))
      expect(document.activeElement).toBe(toggle)
      expect(toggle.getAttribute('aria-expanded')).toBe('false')

      fireEvent.click(toggle)
      await waitFor(() => expect(app.state.get).toHaveBeenCalledWith(APP_STATE_KEY.leftRegionOpen))
      resize(901)
      expect(screen.queryByTestId(TEST_ID.leftDrawerToggle)).toBeNull()
      expect(drawer.style.width).toBe('340px')
      expect(drawer.closest('[inert]')).toBeTruthy()
      expect(screen.getByTestId(TEST_ID.leftResizeHandle)).toBeTruthy()
      resize(900)
      expect(screen.getByTestId(TEST_ID.leftDrawerToggle).getAttribute('aria-expanded')).toBe(
        'false',
      )
      expect(app.state.set).not.toHaveBeenCalledWith(
        APP_STATE_KEY.leftRegionOpen,
        expect.anything(),
      )
      expect(app.state.set).not.toHaveBeenCalledWith(
        APP_STATE_KEY.leftRegionWidth,
        expect.anything(),
      )
    } finally {
      resize(originalWidth)
    }
  })

  it('falls back to default region sizes for unparsable persisted values', async () => {
    vi.mocked(app.state.get).mockImplementation(async (key) => {
      if (key === APP_STATE_KEY.leftRegionWidth) return 'not-a-size'
      return null
    })

    render(<App app={app} />)
    await waitFor(() => expect(app.projects.list).toHaveBeenCalledTimes(1))
    expect(getByTestIdString(TEST_ID.leftNav).style.width).toBe('264px')
  })

  it('resizes the left region by dragging and persists the width only when the drag ends', () => {
    render(<App app={app} />)
    const leftNav = screen.getByTestId(TEST_ID.leftNav)
    expect((leftNav as HTMLElement).style.width).toBe('264px')

    const handle = screen.getByTestId(TEST_ID.leftResizeHandle)
    firePointer(handle, 'pointerdown', { clientX: 280 })
    firePointer(handle, 'pointermove', { clientX: 370 })
    // The live drag follows the pointer; the stored width waits for the release.
    expect((leftNav as HTMLElement).style.width).toBe('340px')
    expect(app.state.set).not.toHaveBeenCalledWith(APP_STATE_KEY.leftRegionWidth, expect.anything())

    firePointer(handle, 'pointerup', { clientX: 370 })
    expect((leftNav as HTMLElement).style.width).toBe('340px')
    expect(app.state.set).toHaveBeenCalledWith(APP_STATE_KEY.leftRegionWidth, '340')
  })
})

describe('chat workspace (Stage 3)', () => {
  let app: AppApi

  beforeEach(() => {
    app = createAppApiStub()
  })

  afterEach(() => {
    cleanup()
  })

  it('chat selection opens the chat workspace with the primary terminal', async () => {
    vi.mocked(app.projects.list).mockResolvedValue([projectA])
    vi.mocked(app.chats.list).mockResolvedValue([chatOne])

    render(<App app={app} />)
    openProjectHome(await screen.findByTestId(testIdFor.projectSelect('p1')))
    fireEvent.click(await screen.findByTestId(testIdFor.chatRow('t1')))

    const workspace = getByTestIdString(TEST_ID.chatWorkspace)
    // The chat name lives in the terminal-chat tab label (tab model).
    expect(screen.getByTestId(TEST_ID.tabTerminal).textContent).toBe('First chat')
    expect(screen.getByTestId(TEST_ID.tabTerminal).getAttribute('data-selected')).toBe('true')
    expect(workspace).toBeTruthy()
    expect(screen.queryByTestId(TEST_ID.welcomeSurface)).toBeNull()
    // Lazy spawn on first attach: one PTY, cwd = the project directory.
    await waitFor(() => expect(app.terminals.create).toHaveBeenCalledWith('t1', 'D:/code/demo'))
  })

  it('switching chats keeps both sessions (no respawn for the first chat)', async () => {
    vi.mocked(app.projects.list).mockResolvedValue([projectA])
    vi.mocked(app.chats.list).mockResolvedValue([chatOne, chatTwo])

    render(<App app={app} />)
    openProjectHome(await screen.findByTestId(testIdFor.projectSelect('p1')))
    fireEvent.click(await screen.findByTestId(testIdFor.chatRow('t1')))
    await waitFor(() => expect(app.terminals.create).toHaveBeenCalledTimes(1))

    fireEvent.click(screen.getByTestId(testIdFor.chatRow('t2')))
    await waitFor(() => expect(app.terminals.create).toHaveBeenCalledTimes(2))
    fireEvent.click(screen.getByTestId(testIdFor.chatRow('t1')))
    // Back to chat one: the same session is re-attached, not re-created.
    await waitFor(() => expect(screen.getByTestId(TEST_ID.chatWorkspace)).toBeTruthy())
    expect(app.terminals.create).toHaveBeenCalledTimes(2)
  })

  it.each([
    {
      scenario: 'shows the git branch and worktree status in the status bar (UX-UI §16)',
      status: {
        branch: 'feature/meta-pixel',
        dirty: true,
        worktree: { ...emptyGitWorktree(), modified: 4, added: 2, untracked: 1, ahead: 3 },
      },
    },
    {
      scenario: 'shows a clean worktree status',
      status: { branch: 'main', dirty: false, worktree: emptyGitWorktree() },
    },
  ])('$scenario', async ({ status }) => {
    vi.mocked(app.projects.list).mockResolvedValue([projectA])
    vi.mocked(app.git.getStatus).mockResolvedValue(status)

    render(<App app={app} />)
    openProjectHome(await screen.findByTestId(testIdFor.projectSelect('p1')))

    // App-level wiring only: the fetched git status reaches the status bar.
    // The worktree form strings are owned by StatusBar.test.tsx.
    await waitFor(() => expect(app.git.getStatus).toHaveBeenCalledWith('p1'))
    expect((await screen.findByTestId(TEST_ID.statusGitBranch)).textContent).toContain(
      status.branch,
    )
    expect(screen.getByTestId(TEST_ID.statusGitStatus)).toBeTruthy()
  })

  it('loads the stored main branches of the app and of each project for the Projects list', async () => {
    const projects = ['p1', 'p2'].map((id) => ({ ...projectA, id, name: id }))
    const stored: Record<string, string> = {
      'git.mainBranches': 'trunk',
      'project.mainBranches:p2': 'stable',
    }
    vi.mocked(app.projects.list).mockResolvedValue(projects)
    vi.mocked(app.state.get).mockImplementation(async (key) => stored[key] ?? null)
    vi.mocked(app.git.branches).mockResolvedValue({
      folder: '/app',
      worktrees: [{ path: '/app', branch: 'trunk' }],
    })
    render(<App app={app} />)
    expect((await screen.findByTestId(testIdFor.projectBranch('p2'))).textContent).toBe('trunk')
    await waitFor(() => expect(screen.queryByTestId(testIdFor.projectBranch('p1'))).toBeNull())
  })
})

describe('resize persistence refinements (Stage 3 carry-over)', () => {
  let app: AppApi

  beforeEach(() => {
    app = createAppApiStub()
  })

  afterEach(() => {
    cleanup()
  })

  it('supports keyboard resize via the separator handle (a11y)', () => {
    render(<App app={app} />)
    const handle = screen.getByTestId(TEST_ID.leftResizeHandle)
    expect(handle.getAttribute('role')).toBe('separator')
    expect(handle.getAttribute('aria-valuenow')).toBe('264')

    fireEvent.keyDown(handle, { key: 'ArrowRight' })
    expect(getByTestIdString(TEST_ID.leftNav).style.width).toBe('280px')
    expect(app.state.set).toHaveBeenCalledWith(APP_STATE_KEY.leftRegionWidth, '280')

    fireEvent.keyDown(handle, { key: 'ArrowLeft' })
    expect(getByTestIdString(TEST_ID.leftNav).style.width).toBe('264px')
  })

  it('surfaces state.set rejections in the notice banner (spec Errors)', async () => {
    vi.mocked(app.projects.list).mockResolvedValue([projectA])
    vi.mocked(app.state.set).mockRejectedValue({
      nekodeAppError: true,
      code: 'sqlite',
      message: 'Database is locked.',
    })

    render(<App app={app} />)
    openProjectHome(await screen.findByTestId(testIdFor.projectSelect('p1')))
    const notice = await screen.findByTestId(TEST_ID.actionNotice)
    expect(notice.textContent).toContain('Database is locked.')
  })
})

describe('chat closing on terminal exit (Stage 4)', () => {
  let app: AppApi
  let exitListenersByChat: Map<string, Set<(exitCode: number) => void>>

  function emitExit(chatId: string, exitCode: number): void {
    act(() => {
      for (const listener of [...(exitListenersByChat.get(chatId) ?? [])]) {
        listener(exitCode)
      }
    })
  }

  beforeEach(() => {
    app = createAppApiStub()
    exitListenersByChat = new Map()
    resetMockTerminals()
    resetMockFitAddons()
    vi.mocked(app.terminals.onExit).mockImplementation(
      (chatId: string, callback: (exitCode: number) => void) => {
        const listeners = exitListenersByChat.get(chatId) ?? new Set()
        listeners.add(callback)
        exitListenersByChat.set(chatId, listeners)
        return () => {
          listeners.delete(callback)
        }
      },
    )
  })

  afterEach(() => {
    cleanup()
  })

  async function renderWithChats(chats: ChatInfo[], selectedChatId: string | null) {
    vi.mocked(app.projects.list).mockResolvedValue([projectA])
    vi.mocked(app.chats.list).mockResolvedValue(chats)
    vi.mocked(app.state.get).mockImplementation(async (key) => {
      if (key === APP_STATE_KEY.selectedProjectId) return 'p1'
      if (key === APP_STATE_KEY.selectedChatId) return selectedChatId
      return null
    })
    const view = render(<App app={app} />)
    await screen.findByTestId(testIdFor.projectRow('p1'))
    return view
  }

  it('terminal exit disposes the view, removes the chat and selects the next chat', async () => {
    const { unmount } = await renderWithChats([chatOne, chatTwo], 't1')
    await waitFor(() => expect(app.terminals.create).toHaveBeenCalledWith('t1', 'D:/code/demo'))
    const firstTerminal = mockTerminalInstances[0]

    // `exit` in the chat terminal: the chat closes (spec Behaviour 11).
    emitExit('t1', 0)

    await waitFor(() => expect(app.chats.remove).toHaveBeenCalledWith('t1'))
    // The terminal view is disposed with the close.
    await waitFor(() => expect(firstTerminal.dispose).toHaveBeenCalledTimes(1))
    // The chat disappears from the tree…
    await waitFor(() => expect(screen.queryByTestId(testIdFor.chatRow('t1'))).toBeNull())
    // …and the app continues on the next chat of the project in tree order.
    await waitFor(() =>
      expect(getByTestIdString(testIdFor.chatRow('t2')).getAttribute('data-selected')).toBe('true'),
    )
    expect(app.state.set).toHaveBeenCalledWith(APP_STATE_KEY.selectedChatId, 't2')
    unmount()
  })

  it('opens a hidden chat after a close only when the project has no other', async () => {
    const chatThree = { ...chatTwo, id: 't3', name: 'Third' }
    await renderWithChats([chatOne, { ...chatTwo, hidden: true }, chatThree], 't1')
    await waitFor(() => expect(app.terminals.create).toHaveBeenCalledWith('t1', 'D:/code/demo'))
    const selected = (id: string) =>
      getByTestIdString(testIdFor.chatRow(id)).getAttribute('data-selected')

    emitExit('t1', 0)
    await waitFor(() => expect(selected('t3')).toBe('true'))
    await waitFor(() => expect(app.terminals.create).toHaveBeenCalledWith('t3', 'D:/code/demo'))
    emitExit('t3', 0)
    await waitFor(() => expect(selected('t2')).toBe('true'))
  })

  it('applies only a stored hide and reports a failed one', async () => {
    await renderWithChats([chatOne, chatTwo], 't1')
    const hide = (): void => {
      fireEvent.contextMenu(getByTestIdString(testIdFor.chatRow('t2')))
      fireEvent.click(screen.getByRole('menuitem', { name: 'Hide session' }))
    }
    const name = () => getByTestIdString(testIdFor.chatRow('t2')).getAttribute('aria-label')

    vi.mocked(app.chats.setHidden).mockRejectedValueOnce(new Error('disk full'))
    hide()
    await screen.findByText(/disk full|Failed to hide the session/)
    expect(name()).not.toMatch(/, hidden$/)

    vi.mocked(app.chats.setHidden).mockResolvedValueOnce({ ...chatTwo, hidden: true })
    hide()
    await waitFor(() => expect(name()).toMatch(/, hidden$/))
    expect(app.chats.setHidden).toHaveBeenLastCalledWith('t2', true)
  })

  it('Ctrl+D at an empty input line closes the chat like a terminal exit (spec AC9)', async () => {
    await renderWithChats([chatOne, chatTwo], 't1')
    await waitFor(() => expect(app.terminals.create).toHaveBeenCalledWith('t1', 'D:/code/demo'))
    const terminal = mockTerminalInstances[0]
    expect(terminal.keyHandler).not.toBeNull()

    // PowerShell does not end on Ctrl+D: the app intercepts the shortcut at an
    // empty input line and runs the same close flow as a terminal exit.
    act(() => {
      const allowed = (terminal.keyHandler as (event: KeyboardEvent) => boolean)(
        new KeyboardEvent('keydown', { key: 'd', ctrlKey: true, bubbles: true, cancelable: true }),
      )
      expect(allowed).toBe(false)
    })

    await waitFor(() => expect(app.chats.remove).toHaveBeenCalledWith('t1'))
    await waitFor(() => expect(screen.queryByTestId(testIdFor.chatRow('t1'))).toBeNull())
    await waitFor(() =>
      expect(getByTestIdString(testIdFor.chatRow('t2')).getAttribute('data-selected')).toBe('true'),
    )
    expect(app.state.set).toHaveBeenCalledWith(APP_STATE_KEY.selectedChatId, 't2')
  })

  it('closing the last chat selects the previous one, then the Start new chat state', async () => {
    await renderWithChats([chatOne, chatTwo], 't2')
    await waitFor(() => expect(exitListenersByChat.get('t2')?.size).toBe(1))

    // The closed chat was last in tree order: the previous chat is selected.
    emitExit('t2', 0)
    await waitFor(() => expect(app.chats.remove).toHaveBeenCalledWith('t2'))
    await waitFor(() => expect(screen.queryByTestId(testIdFor.chatRow('t2'))).toBeNull())
    await waitFor(() =>
      expect(getByTestIdString(testIdFor.chatRow('t1')).getAttribute('data-selected')).toBe('true'),
    )

    // Closing that one too leaves the project without chats: the empty state
    // offers "Start new chat" (spec Behaviour 11).
    // Selection can render before the terminal subscribes to its exit event.
    await waitFor(() => expect(exitListenersByChat.get('t1')?.size).toBe(1))
    emitExit('t1', 0)
    await waitFor(() => expect(app.chats.remove).toHaveBeenCalledWith('t1'))
    const emptyState = await screen.findByTestId(TEST_ID.startNewChatState)
    expect(emptyState.textContent).toContain('Welcome to NeKode')
    expect(screen.queryByTestId(TEST_ID.welcomeSurface)).toBeNull()
    expect(app.state.set).toHaveBeenCalledWith(APP_STATE_KEY.selectedChatId, '')

    // The affordance creates a chat immediately (spec Behaviour 3 — no form).
    vi.mocked(app.chats.create).mockResolvedValue({
      id: 't3',
      projectId: 'p1',
      name: 'PowerShell',
    })
    fireEvent.click(screen.getByTestId(TEST_ID.startNewChatButton))
    await waitFor(() => expect(app.chats.create).toHaveBeenCalledWith('p1'))
    await screen.findByTestId(testIdFor.chatRow('t3'))
    expect(getByTestIdString(testIdFor.chatRow('t3')).getAttribute('data-selected')).toBe('true')
  })

  it('a background chat that exits is removed without stealing the selection', async () => {
    await renderWithChats([chatOne, chatTwo], 't1')
    await waitFor(() => expect(app.terminals.create).toHaveBeenCalledTimes(1))
    fireEvent.click(screen.getByTestId(testIdFor.chatRow('t2')))
    await waitFor(() => expect(app.terminals.create).toHaveBeenCalledTimes(2))

    // Chat one's hidden terminal exits on its own: the chat closes (removed
    // from the tree and the database) but the viewed chat stays selected.
    emitExit('t1', 3)
    await waitFor(() => expect(app.chats.remove).toHaveBeenCalledWith('t1'))
    await waitFor(() => expect(screen.queryByTestId(testIdFor.chatRow('t1'))).toBeNull())
    expect(getByTestIdString(testIdFor.chatRow('t2')).getAttribute('data-selected')).toBe('true')
    expect(app.state.set).not.toHaveBeenCalledWith(APP_STATE_KEY.selectedChatId, 't1')
  })

  it('closing a chat surfaces a typed error when the removal fails', async () => {
    vi.mocked(app.chats.remove).mockRejectedValue({
      nekodeAppError: true,
      code: 'sqlite',
      message: 'Database error.',
    })
    await renderWithChats([chatOne], 't1')
    await waitFor(() => expect(app.terminals.create).toHaveBeenCalledTimes(1))

    emitExit('t1', 0)
    const notice = await screen.findByTestId(TEST_ID.actionNotice)
    expect(notice.textContent).toContain('Database error.')
  })

  it('quit does not remove chats: unmounting the app never calls chats.remove', async () => {
    const { unmount } = await renderWithChats([chatOne, chatTwo], 't1')
    await waitFor(() => expect(app.terminals.create).toHaveBeenCalledWith('t1', 'D:/code/demo'))

    // Application quit terminates PTYs in main and suppresses the exit events
    // that would start this close flow (spec Behaviour 8). Window teardown in
    // the renderer must not remove chats either — the tree and the database
    // survive the restart unchanged (spec Behaviours 8, 10).
    unmount()
    await waitFor(() => expect(app.terminals.create).toHaveBeenCalledTimes(1))
    expect(app.chats.remove).not.toHaveBeenCalled()
  })

  it('two chats exiting in the same tick leave no dead selection (Start new chat)', async () => {
    await renderWithChats([chatOne, chatTwo], 't1')
    await waitFor(() => expect(app.terminals.create).toHaveBeenCalledTimes(1))
    // Open a session for the second chat as well, then look at the first.
    fireEvent.click(screen.getByTestId(testIdFor.chatRow('t2')))
    await waitFor(() => expect(app.terminals.create).toHaveBeenCalledTimes(2))
    fireEvent.click(screen.getByTestId(testIdFor.chatRow('t1')))

    // Both chat shells end in the same tick (near-simultaneous exits).
    act(() => {
      for (const listener of [...(exitListenersByChat.get('t1') ?? [])]) {
        listener(0)
      }
      for (const listener of [...(exitListenersByChat.get('t2') ?? [])]) {
        listener(0)
      }
    })

    await waitFor(() => expect(app.chats.remove).toHaveBeenCalledTimes(2))
    // The project is left without chats: the center surface shows the
    // "Start new chat" empty state — never a dead area caused by a selection
    // pointing at a chat that the other close flow already removed.
    await waitFor(() => expect(screen.queryByTestId(testIdFor.chatRow('t1'))).toBeNull())
    expect(screen.queryByTestId(testIdFor.chatRow('t2'))).toBeNull()
    expect(await screen.findByTestId(TEST_ID.startNewChatState)).toBeTruthy()
    expect(screen.queryByTestId(TEST_ID.welcomeSurface)).toBeNull()
    expect(screen.queryByTestId(TEST_ID.chatWorkspace)).toBeNull()
    // The persisted selection is cleared instead of keeping the dead id.
    expect(app.state.set).toHaveBeenCalledWith(APP_STATE_KEY.selectedChatId, '')
  })

  it('a failed removal leaves the chat closable: the next terminal exit closes it', async () => {
    vi.mocked(app.chats.remove)
      .mockRejectedValueOnce({
        nekodeAppError: true,
        code: 'sqlite',
        message: 'Database error.',
      })
      .mockResolvedValue(undefined)
    await renderWithChats([chatOne], 't1')
    await waitFor(() => expect(app.terminals.create).toHaveBeenCalledTimes(1))

    // First exit: the removal fails, so the chat stays in the tree…
    emitExit('t1', 0)
    const notice = await screen.findByTestId(TEST_ID.actionNotice)
    expect(notice.textContent).toContain('Database error.')
    await waitFor(() => expect(app.chats.remove).toHaveBeenCalledTimes(1))
    // …and its workspace remains visible with a restored session without needing manual re-selection.
    await waitFor(() => expect(screen.getByTestId(testIdFor.terminalView('t1'))).toBeTruthy())
    await waitFor(() => expect(app.terminals.create).toHaveBeenCalledTimes(2))
    emitExit('t1', 0)

    await waitFor(() => expect(app.chats.remove).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(screen.queryByTestId(testIdFor.chatRow('t1'))).toBeNull())
    expect(await screen.findByTestId(TEST_ID.startNewChatState)).toBeTruthy()
  })
})

describe('chat row close control with confirmation (2026-10-04)', () => {
  let app: AppApi

  async function renderWithChats(chats: ChatInfo[], selectedChatId: string | null) {
    vi.mocked(app.projects.list).mockResolvedValue([projectA])
    vi.mocked(app.chats.list).mockResolvedValue(chats)
    vi.mocked(app.state.get).mockImplementation(async (key) => {
      if (key === APP_STATE_KEY.selectedProjectId) return 'p1'
      if (key === APP_STATE_KEY.selectedChatId) return selectedChatId
      return null
    })
    render(<App app={app} />)
    await screen.findByTestId(testIdFor.projectRow('p1'))
    await screen.findByTestId(testIdFor.chatRow(chats[0]?.id ?? ''))
  }

  beforeEach(() => {
    app = createAppApiStub()
  })

  afterEach(() => {
    cleanup()
  })

  it('the hover X opens the confirmation dialog; nothing is removed before confirming', async () => {
    await renderWithChats([chatOne, chatTwo], 't1')
    await waitFor(() => expect(app.terminals.create).toHaveBeenCalledWith('t1', 'D:/code/demo'))

    // Hover reveals the row's close control (RTL: mouseOver drives React's
    // onMouseEnter synthesis).
    fireEvent.mouseOver(screen.getByTestId(testIdFor.chatRow('t1')))
    const closeButton = screen.getByTestId(testIdFor.chatClose('t1'))
    expect(closeButton).toBeTruthy()

    fireEvent.click(closeButton)
    const dialog = await screen.findByTestId(TEST_ID.confirmDialog)
    expect(dialog.textContent).toContain('First chat')
    // The destructive action is gated: no removal, no tree change yet.
    expect(app.chats.remove).not.toHaveBeenCalled()
    expect(screen.getByTestId(testIdFor.chatRow('t1'))).toBeTruthy()

    fireEvent.click(screen.getByTestId(TEST_ID.confirmDialogConfirm))
    await waitFor(() => expect(app.chats.remove).toHaveBeenCalledWith('t1'))
    // The close continues like a terminal exit (spec Behaviour 11): the chat
    // leaves the tree and the next chat is selected.
    await waitFor(() => expect(screen.queryByTestId(testIdFor.chatRow('t1'))).toBeNull())
    expect(getByTestIdString(testIdFor.chatRow('t2')).getAttribute('data-selected')).toBe('true')
    expect(app.state.set).toHaveBeenCalledWith(APP_STATE_KEY.selectedChatId, 't2')
  })

  // CSS hover/focus visibility is checked in the real Electron smoke.
  it('moving the pointer from the row onto close opens confirmation without selecting another chat', async () => {
    await renderWithChats([chatOne, chatTwo], 't1')
    await waitFor(() => expect(app.terminals.create).toHaveBeenCalledWith('t1', 'D:/code/demo'))

    // Hover reveals the control (RTL: mouseOver drives onMouseEnter, mouseOut
    // drives onMouseLeave).
    const row = screen.getByTestId(testIdFor.chatRow('t1'))
    fireEvent.mouseOver(row)
    const closeButton = screen.getByTestId(testIdFor.chatClose('t1'))

    // The pointer lands on the overlay control itself: the reveal must hold.
    // The X is a sibling of the row button, so the leave boundary is the whole
    // tile; a row-level leave would hide the X, re-enter the row and loop.
    fireEvent.mouseOut(row, { relatedTarget: closeButton })
    fireEvent.mouseOver(closeButton, { relatedTarget: row })
    fireEvent.click(closeButton)
    expect((await screen.findByTestId(TEST_ID.confirmDialog)).textContent).toContain('First chat')
    expect(app.chats.remove).not.toHaveBeenCalled()
    expect(row.getAttribute('data-selected')).toBe('true')
  })

  it('keeps the close control focusable after row focus and opens confirmation on activation', async () => {
    await renderWithChats([chatOne, chatTwo], 't1')
    await waitFor(() => expect(app.terminals.create).toHaveBeenCalledWith('t1', 'D:/code/demo'))

    const row = screen.getByTestId(testIdFor.chatRow('t1'))
    const closeButton = screen.getByTestId(testIdFor.chatClose('t1'))
    act(() => row.focus())
    expect(document.activeElement).toBe(row)
    act(() => closeButton.focus())
    expect(document.activeElement).toBe(closeButton)
    expect(closeButton.getAttribute('type')).toBe('button')
    fireEvent.click(closeButton)
    expect((await screen.findByTestId(TEST_ID.confirmDialog)).textContent).toContain('First chat')
    expect(app.chats.remove).not.toHaveBeenCalled()
  })

  it('Delete on a tile returns focus on cancel and moves it to the next tile after closing', async () => {
    await renderWithChats([chatOne, chatTwo], 't1')
    await waitFor(() => expect(app.terminals.create).toHaveBeenCalledWith('t1', 'D:/code/demo'))
    const row = screen.getByTestId(testIdFor.chatRow('t1'))
    act(() => row.focus())

    fireEvent.keyDown(row, { key: 'Delete' })
    fireEvent.click(await screen.findByTestId(TEST_ID.confirmDialogCancel))
    expect(document.activeElement).toBe(row)
    expect(app.chats.remove).not.toHaveBeenCalled()

    fireEvent.keyDown(row, { key: 'Delete' })
    fireEvent.click(await screen.findByTestId(TEST_ID.confirmDialogConfirm))
    // The terminal of the next session opens and must not take the focus.
    await waitFor(() => expect(app.terminals.create).toHaveBeenCalledWith('t2', 'D:/code/demo'))
    expect(document.activeElement).toBe(screen.getByTestId(testIdFor.chatRow('t2')))
    // The hold ends with the user's next action.
    const terminalView = screen.getByTestId('terminal-canvas-t2')
    fireEvent.pointerDown(terminalView)
    act(() => terminalView.focus())
    expect(document.activeElement).toBe(terminalView)
  })

  it('cancel keeps the chat and the dialog does not linger', async () => {
    await renderWithChats([chatOne, chatTwo], 't1')
    await waitFor(() => expect(app.terminals.create).toHaveBeenCalledWith('t1', 'D:/code/demo'))

    fireEvent.mouseOver(screen.getByTestId(testIdFor.chatRow('t1')))
    fireEvent.click(screen.getByTestId(testIdFor.chatClose('t1')))
    await screen.findByTestId(TEST_ID.confirmDialog)

    fireEvent.click(screen.getByTestId(TEST_ID.confirmDialogCancel))
    await waitFor(() => expect(screen.queryByTestId(TEST_ID.confirmDialog)).toBeNull())
    expect(screen.getByTestId(testIdFor.chatRow('t1'))).toBeTruthy()
    expect(app.chats.remove).not.toHaveBeenCalled()
  })

  it('Escape dismisses the dialog without closing the chat', async () => {
    await renderWithChats([chatOne, chatTwo], 't1')
    await waitFor(() => expect(app.terminals.create).toHaveBeenCalledWith('t1', 'D:/code/demo'))

    fireEvent.mouseOver(screen.getByTestId(testIdFor.chatRow('t1')))
    fireEvent.click(screen.getByTestId(testIdFor.chatClose('t1')))
    const dialog = await screen.findByTestId(TEST_ID.confirmDialog)

    fireEvent.keyDown(dialog, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByTestId(TEST_ID.confirmDialog)).toBeNull())
    expect(screen.getByTestId(testIdFor.chatRow('t1'))).toBeTruthy()
    expect(app.chats.remove).not.toHaveBeenCalled()
  })

  it('the close control on a background row neither selects it nor steals the selection', async () => {
    await renderWithChats([chatOne, chatTwo], 't1')
    await waitFor(() => expect(app.terminals.create).toHaveBeenCalledTimes(1))

    fireEvent.mouseOver(screen.getByTestId(testIdFor.chatRow('t2')))
    fireEvent.click(screen.getByTestId(testIdFor.chatClose('t2')))
    await screen.findByTestId(TEST_ID.confirmDialog)
    // The click never fell through to the row's own activation.
    expect(getByTestIdString(testIdFor.chatRow('t1')).getAttribute('data-selected')).toBe('true')

    fireEvent.click(screen.getByTestId(TEST_ID.confirmDialogConfirm))
    await waitFor(() => expect(app.chats.remove).toHaveBeenCalledWith('t2'))
    await waitFor(() => expect(screen.queryByTestId(testIdFor.chatRow('t2'))).toBeNull())
    // A background close never steals the current selection (spec Behaviour 11).
    expect(getByTestIdString(testIdFor.chatRow('t1')).getAttribute('data-selected')).toBe('true')
    expect(app.state.set).not.toHaveBeenCalledWith(APP_STATE_KEY.selectedChatId, 't2')
  })

  it('keeps attention available while the separate close control receives focus', async () => {
    const dataListenersByChat = new Map<string, Set<(data: string) => void>>()
    vi.mocked(app.terminals.onData).mockImplementation(
      (chatId: string, callback: (data: string) => void) => {
        const listeners = dataListenersByChat.get(chatId) ?? new Set()
        listeners.add(callback)
        dataListenersByChat.set(chatId, listeners)
        return () => {
          listeners.delete(callback)
        }
      },
    )
    await renderWithChats([chatOne, chatTwo], 't1')
    await waitFor(() => expect(app.terminals.create).toHaveBeenCalledWith('t1', 'D:/code/demo'))

    // A BEL sets the attention badge on the viewed chat (OSC 9 semantics are
    // exercised in the attention suite; a bare BEL suffices here).
    act(() => {
      for (const listener of [...(dataListenersByChat.get('t1') ?? [])]) {
        listener('\x07')
      }
    })
    await screen.findByTestId(testIdFor.chatAttentionBadge('t1'))

    // Attention belongs to the leading status; closing uses a separate button.
    fireEvent.focus(screen.getByTestId(testIdFor.chatRow('t1')))
    expect(screen.getByTestId(testIdFor.chatAttentionBadge('t1'))).toBeTruthy()
    expect(screen.getByTestId(testIdFor.chatClose('t1'))).toBeTruthy()

    // Leaving focus does not clear attention.
    fireEvent.blur(screen.getByTestId(testIdFor.chatRow('t1')))
    expect(screen.getByTestId(testIdFor.chatAttentionBadge('t1'))).toBeTruthy()
  })
})

describe('stale chat list responses', () => {
  let app: AppApi
  let exitListenersByChat: Map<string, Set<(exitCode: number) => void>>

  function emitExit(chatId: string, exitCode: number): void {
    act(() => {
      for (const listener of [...(exitListenersByChat.get(chatId) ?? [])]) {
        listener(exitCode)
      }
    })
  }

  beforeEach(() => {
    app = createAppApiStub()
    exitListenersByChat = new Map()
    resetMockTerminals()
    resetMockFitAddons()
    vi.mocked(app.terminals.onExit).mockImplementation(
      (chatId: string, callback: (exitCode: number) => void) => {
        const listeners = exitListenersByChat.get(chatId) ?? new Set()
        listeners.add(callback)
        exitListenersByChat.set(chatId, listeners)
        return () => {
          listeners.delete(callback)
        }
      },
    )
  })

  afterEach(() => {
    cleanup()
  })

  it('a chats:list response older than a concurrent create keeps the created chat and its live session view', async () => {
    vi.mocked(app.projects.list).mockResolvedValue([projectA])
    vi.mocked(app.state.get).mockResolvedValue(null)
    // The project's chat load hangs on a snapshot taken before the create.
    let resolveStaleList: (chats: ChatInfo[]) => void = () => undefined
    vi.mocked(app.chats.list).mockImplementation(
      () =>
        new Promise<ChatInfo[]>((resolve) => {
          resolveStaleList = resolve
        }),
    )
    vi.mocked(app.chats.create).mockResolvedValue(chatTwo)

    render(<App app={app} />)
    openProjectHome(await screen.findByTestId(testIdFor.projectSelect('p1')))
    await waitFor(() => expect(app.chats.list).toHaveBeenCalledTimes(1))
    // The create lands (optimistic add plus a live session) while the list
    // request is still in flight.
    fireEvent.click(await screen.findByTestId(TEST_ID.newChatButton))
    await waitFor(() => expect(app.terminals.create).toHaveBeenCalledWith('t2', 'D:/code/demo'))
    const createdTerminal = mockTerminalInstances[mockTerminalInstances.length - 1]

    // The pre-create snapshot resolves now: it must not evict the live view.
    await act(async () => {
      resolveStaleList([chatOne])
    })
    expect(screen.getByTestId(testIdFor.chatRow('t2'))).toBeTruthy()
    expect(createdTerminal.dispose).not.toHaveBeenCalled()
  })

  it('a chats:list response older than a close does not resurrect the closed chat', async () => {
    let resolveStaleList: (chats: ChatInfo[]) => void = () => undefined
    vi.mocked(app.projects.list).mockResolvedValue([projectA])
    vi.mocked(app.state.get).mockImplementation(async (key) =>
      key === APP_STATE_KEY.selectedProjectId
        ? 'p1'
        : key === APP_STATE_KEY.selectedChatId
          ? 't1'
          : null,
    )
    vi.mocked(app.chats.list)
      .mockResolvedValueOnce([chatOne]) // hydration
      .mockImplementationOnce(
        () =>
          new Promise<ChatInfo[]>((resolve) => {
            resolveStaleList = resolve
          }),
      )

    render(<App app={app} />)
    await waitFor(() => expect(app.terminals.create).toHaveBeenCalledWith('t1', 'D:/code/demo'))
    // A second load starts before the close lands: collapse, then re-expand
    // the selected project with its chevron (the selection, and with it
    // the exit listener, stays on t1).
    fireEvent.click(screen.getByTestId(testIdFor.projectToggle('p1')))
    fireEvent.click(screen.getByTestId(testIdFor.projectToggle('p1')))
    await waitFor(() => expect(app.chats.list).toHaveBeenCalledTimes(2))

    emitExit('t1', 0)
    await waitFor(() => expect(app.chats.remove).toHaveBeenCalledWith('t1'))
    await waitFor(() => expect(screen.queryByTestId(testIdFor.chatRow('t1'))).toBeNull())

    // The pre-close snapshot resolves now: the closed chat must stay gone.
    await act(async () => {
      resolveStaleList([chatOne])
    })
    expect(screen.queryByTestId(testIdFor.chatRow('t1'))).toBeNull()
  })
})

describe('chat attention badge (end to end through App)', () => {
  let app: AppApi
  let dataListenersByChat: Map<string, Set<(data: string) => void>>

  function emitData(chatId: string, data: string): void {
    act(() => {
      for (const listener of [...(dataListenersByChat.get(chatId) ?? [])]) {
        listener(data)
      }
    })
  }

  beforeEach(() => {
    app = createAppApiStub()
    dataListenersByChat = new Map()
    resetMockTerminals()
    resetMockFitAddons()
    vi.mocked(playAttentionChime).mockClear()
    vi.mocked(app.terminals.onData).mockImplementation(
      (chatId: string, callback: (data: string) => void) => {
        const listeners = dataListenersByChat.get(chatId) ?? new Set()
        listeners.add(callback)
        dataListenersByChat.set(chatId, listeners)
        return () => {
          listeners.delete(callback)
        }
      },
    )
  })

  afterEach(() => {
    cleanup()
  })

  /** Selected project p1 with chats t1+t2, t1 selected (its view live). */
  async function renderTwoChats(): Promise<void> {
    vi.mocked(app.projects.list).mockResolvedValue([projectA])
    vi.mocked(app.chats.list).mockResolvedValue([chatOne, chatTwo])
    vi.mocked(app.state.get).mockImplementation(async (key) =>
      key === APP_STATE_KEY.selectedProjectId
        ? 'p1'
        : key === APP_STATE_KEY.selectedChatId
          ? 't1'
          : null,
    )
    render(<App app={app} />)
    await waitFor(() => expect(app.terminals.create).toHaveBeenCalledWith('t1', projectA.path))
    // Switch to t2 so BOTH views are mounted (t1 hidden, still detecting).
    fireEvent.keyDown(window, { code: 'Tab', ctrlKey: true, bubbles: true, cancelable: true })
    await waitFor(() => expect(app.terminals.create).toHaveBeenCalledWith('t2', projectA.path))
  }

  it('shows hidden recent output and retains the deadline when attention clears', async () => {
    await renderTwoChats()
    vi.useFakeTimers()
    try {
      emitData('t1', 'output')
      act(() => vi.advanceTimersByTime(250))
      expect(screen.getByTestId(testIdFor.chatActivity('t1'))).toBeTruthy()
      expect(screen.queryByTestId(testIdFor.chatActivity('t2'))).toBeNull()
      expect(screen.getByTestId(testIdFor.chatStatusDot('t1')).getAttribute('data-status')).toBe(
        'running',
      )
      emitData('t1', '\x07')
      expect(screen.getByTestId(testIdFor.chatAttentionBadge('t1'))).toBeTruthy()
      expect(screen.getByTestId(testIdFor.chatStatusDot('t1')).getAttribute('data-status')).toBe(
        'waiting',
      )
      expect(screen.queryByTestId(testIdFor.chatActivity('t1'))).toBeNull()
      act(() => vi.advanceTimersByTime(299_500))
      fireEvent.click(screen.getByTestId(testIdFor.chatRow('t1')))
      expect(screen.queryByTestId(testIdFor.chatAttentionBadge('t1'))).toBeNull()
      expect(screen.getByTestId(testIdFor.chatActivity('t1'))).toBeTruthy()
      expect(screen.getByTestId(testIdFor.chatStatusDot('t1')).getAttribute('data-status')).toBe(
        'running',
      )
      act(() => vi.advanceTimersByTime(500))
      expect(screen.queryByTestId(testIdFor.chatActivity('t1'))).toBeNull()
      expect(screen.getByTestId(testIdFor.chatStatusDot('t1')).getAttribute('data-status')).toBe(
        'idle',
      )
      const stateKeys = vi.mocked(app.state.set).mock.calls.map(([key]) => key)
      expect(stateKeys.some((key) => key.startsWith('activity.'))).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })

  it('AC10 + badge: a BEL in the hidden chat shows the badge with no tooltip; OSC 9 carries the truncated message', async () => {
    await renderTwoChats()
    expect(screen.queryByTestId(testIdFor.chatAttentionBadge('t1'))).toBeNull()

    emitData('t1', '\x07')
    const badge = await screen.findByTestId(testIdFor.chatAttentionBadge('t1'))
    expect(badge.getAttribute('title')).toBe('Needs attention')

    // A newer OSC 9 message replaces the tooltip text, truncated to 120.
    const long = 'x'.repeat(200)
    emitData('t1', `\x1b]9;${long}\x07`)
    await waitFor(() => expect(badge.getAttribute('title')).toBe('x'.repeat(120)))
  })

  it('AC5: selecting the badged chat clears its badge', async () => {
    await renderTwoChats()
    emitData('t1', '\x07')
    await screen.findByTestId(testIdFor.chatAttentionBadge('t1'))

    fireEvent.click(screen.getByTestId(testIdFor.chatRow('t1')))
    await waitFor(() => expect(screen.queryByTestId(testIdFor.chatAttentionBadge('t1'))).toBeNull())
  })

  it('AC1: defaults on — hidden-chat signal badges and chimes; active-chat signal indicators and chimes', async () => {
    await renderTwoChats()
    // Hidden chat t1: badge + chime.
    emitData('t1', '\x07')
    await screen.findByTestId(testIdFor.chatAttentionBadge('t1'))
    expect(playAttentionChime).toHaveBeenCalledTimes(1)

    // Active chat t2: indicator dot + chime (attention-alert-settings spec
    // Behaviour 3-4; the dot is the same amber element, gated, not new UI).
    emitData('t2', '\x1b]9;watched\x07')
    await screen.findByTestId(testIdFor.chatAttentionBadge('t2'))
    expect(playAttentionChime).toHaveBeenCalledTimes(2)

    // Structure assertion (AC7): attention STATE never persists — the only
    // attention.* app_state writes are the settings toggles themselves.
    const stateKeys = vi.mocked(app.state.set).mock.calls.map(([key]) => key)
    expect(stateKeys.filter((key) => key.startsWith('attention.'))).toEqual([])
  })

  it('AC2: badge toggle off hides hidden-chat dots, chime still fires, and re-enabling re-renders the existing state', async () => {
    await renderTwoChats()
    emitData('t1', '\x07')
    await screen.findByTestId(testIdFor.chatAttentionBadge('t1'))

    fireEvent.click(screen.getByRole('button', { name: 'App settings' }))
    const dialog = screen.getByRole('dialog', { name: 'App Settings' })
    const badgeToggle = within(dialog).getByTestId(TEST_ID.settingsAttentionBadge)
    expect(badgeToggle.getAttribute('aria-checked')).toBe('true')
    fireEvent.click(badgeToggle)
    await waitFor(() =>
      expect(app.state.set).toHaveBeenCalledWith(APP_STATE_KEY.attentionBadgeEnabled, '0'),
    )
    await waitFor(() => expect(screen.queryByTestId(testIdFor.chatAttentionBadge('t1'))).toBeNull())
    // The state-setting channel still sounds.
    expect(playAttentionChime).toHaveBeenCalled()

    // Re-enabling re-renders the still-held state without any new signal.
    fireEvent.click(badgeToggle)
    await waitFor(() =>
      expect(app.state.set).toHaveBeenLastCalledWith(APP_STATE_KEY.attentionBadgeEnabled, '1'),
    )
    await screen.findByTestId(testIdFor.chatAttentionBadge('t1'))
  })

  it('AC7: persisted off-switches load at startup and gate badge and chime; other toggles keep defaults', async () => {
    app = createAppApiStub()
    dataListenersByChat = new Map()
    resetMockTerminals()
    resetMockFitAddons()
    vi.mocked(app.terminals.onData).mockImplementation(
      (chatId: string, callback: (data: string) => void) => {
        const listeners = dataListenersByChat.get(chatId) ?? new Set()
        listeners.add(callback)
        dataListenersByChat.set(chatId, listeners)
        return () => {
          listeners.delete(callback)
        }
      },
    )
    vi.mocked(app.projects.list).mockResolvedValue([projectA])
    vi.mocked(app.chats.list).mockResolvedValue([chatOne, chatTwo])
    vi.mocked(app.state.get).mockImplementation(async (key) =>
      key === APP_STATE_KEY.selectedProjectId
        ? 'p1'
        : key === APP_STATE_KEY.selectedChatId
          ? 't1'
          : key === APP_STATE_KEY.attentionBadgeEnabled
            ? '0'
            : key === APP_STATE_KEY.attentionChimeEnabled
              ? '0'
              : null,
    )
    render(<App app={app} />)
    await waitFor(() => expect(app.terminals.create).toHaveBeenCalledWith('t1', projectA.path))
    fireEvent.keyDown(window, { code: 'Tab', ctrlKey: true, bubbles: true, cancelable: true })
    await waitFor(() => expect(app.terminals.create).toHaveBeenCalledWith('t2', projectA.path))

    // The hydrated off state is observable on the toggles themselves.
    fireEvent.click(screen.getByRole('button', { name: 'App settings' }))
    const dialog = screen.getByRole('dialog', { name: 'App Settings' })
    expect(
      within(dialog).getByTestId(TEST_ID.settingsAttentionBadge).getAttribute('aria-checked'),
    ).toBe('false')
    expect(
      within(dialog).getByTestId(TEST_ID.settingsAttentionChime).getAttribute('aria-checked'),
    ).toBe('false')
    expect(
      within(dialog).getByTestId(TEST_ID.settingsAttentionActiveChime).getAttribute('aria-checked'),
    ).toBe('true')
    fireEvent.click(screen.getByRole('button', { name: 'Close app settings' }))

    // Hidden chat: badge gated off AND chime gated off.
    emitData('t1', '\x07')
    expect(screen.queryByTestId(testIdFor.chatAttentionBadge('t1'))).toBeNull()
    expect(playAttentionChime).not.toHaveBeenCalled()
    // Active chat: defaults still on — indicator + active chime.
    emitData('t2', '\x07')
    await screen.findByTestId(testIdFor.chatAttentionBadge('t2'))
    expect(playAttentionChime).toHaveBeenCalledTimes(1)
  })

  it('AC7: BEL and OSC 9 in a bottom-panel tab set no chat badge', async () => {
    await renderTwoChats()
    const openBefore = getByTestIdString(TEST_ID.bottomRegion).style.display !== 'none'
    fireEvent.keyDown(window, {
      code: 'Backquote',
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    })
    await waitFor(() => {
      expect(getByTestIdString(TEST_ID.bottomRegion).style.display).not.toBe('none')
      expect(app.terminals.create).toHaveBeenCalledWith(
        expect.stringMatching(/^bottom:/),
        projectA.path,
      )
    })
    const bottomTabId = vi
      .mocked(app.terminals.create)
      .mock.calls.map(([id]) => id)
      .find((id) => id.startsWith('bottom:')) as string

    emitData(bottomTabId, '\x07\x1b]9;bottom noise\x07')
    expect(screen.queryByTestId(testIdFor.chatAttentionBadge('t1'))).toBeNull()
    expect(screen.queryByTestId(testIdFor.chatAttentionBadge('t2'))).toBeNull()
    vi.useFakeTimers()
    try {
      emitData(bottomTabId, 'more bottom output')
      act(() => vi.advanceTimersByTime(250))
      expect(screen.queryByTestId(testIdFor.chatActivity('t1'))).toBeNull()
      expect(screen.queryByTestId(testIdFor.chatActivity('t2'))).toBeNull()
    } finally {
      vi.useRealTimers()
    }
    expect(openBefore).toBe(false)
  })

  it('AC8: attention is in-memory only — restart shows no badges and no persistence calls are made for it', async () => {
    await renderTwoChats()
    emitData('t1', '\x07')
    await screen.findByTestId(testIdFor.chatAttentionBadge('t1'))

    cleanup()
    render(<App app={app} />)
    await waitFor(() => expect(app.terminals.create).toHaveBeenCalledWith('t1', projectA.path))
    expect(screen.queryByTestId(testIdFor.chatAttentionBadge('t1'))).toBeNull()
    // Structure assertion: the feature's only persistence-adjacent surface
    // would be app.state — the badge lifecycle never touches it.
    const stateKeys = vi.mocked(app.state.set).mock.calls.map(([key]) => key)
    expect(stateKeys).not.toContain('chatAttention')
  })
})

describe('kanban Resume without sending', () => {
  let app: AppApi

  beforeEach(() => {
    app = createAppApiStub()
    resetMockTerminals()
    resetMockFitAddons()
  })

  afterEach(() => {
    cleanup()
  })

  const board: KanbanBoardData = {
    states: [{ id: 's1', name: 'Backlog', group: 'backlog', order: 1 }],
    items: [
      {
        ref: 'NEKODE-28',
        id: 'native-28',
        title: 'Kanban task launch',
        description: null,
        stateId: 's1',
        stateName: 'Backlog',
        stateGroup: 'backlog',
        priority: null,
        assignee: null,
        url: null,
        updatedAt: null,
      },
    ],
  }

  const profile = {
    id: 'prof-1',
    name: 'Claude Code',
    executable: 'claude',
    args: ['{prompt}'],
  }

  const PROMPT = 'Resume task .agents/tasks/nekode-28/task.md'

  it('pastes the prepared Resume instruction into the new console without submitting', async () => {
    const dataListeners = new Map<string, Set<(data: string) => void>>()
    vi.mocked(app.terminals.onData).mockImplementation((chatId, listener) => {
      let set = dataListeners.get(chatId)
      if (!set) {
        set = new Set()
        dataListeners.set(chatId, set)
      }
      set.add(listener)
      return () => set?.delete(listener)
    })
    const emitData = (chatId: string, data: string): void => {
      for (const listener of dataListeners.get(chatId) ?? []) listener(data)
    }

    vi.mocked(app.projects.list).mockResolvedValue([projectA])
    vi.mocked(app.chats.list).mockResolvedValue([])
    vi.mocked(app.kanban.listBoard).mockResolvedValue(board)
    vi.mocked(app.state.get).mockImplementation(async (key) =>
      key === projectKanbanAdapterKey('p1') ? 'demo' : null,
    )
    vi.mocked(app.agentProfiles.get).mockResolvedValue({
      defaultId: profile.id,
      profiles: [profile],
    })
    vi.mocked(app.resumeSources.binding).mockResolvedValue({
      projectId: 'p1',
      templateId: 'tmpl-1',
    })
    vi.mocked(app.resumeSources.discover).mockResolvedValue({
      projectId: 'p1',
      templateId: 'tmpl-1',
      revision: 1,
      candidates: [
        {
          token: 'tok-28',
          id: 'NEKODE-28',
          title: 'Kanban task launch',
          displayPath: '.agents/tasks/nekode-28/task.md',
          modifiedAt: '2026-01-01T00:00:00.000Z',
        },
      ],
      rejections: [],
    })
    vi.mocked(app.resumeSources.availability).mockResolvedValue({
      candidates: [{ id: 'NEKODE-28' }],
      rejections: [],
    })
    vi.mocked(app.resumeSources.prepare).mockResolvedValue(PROMPT)
    vi.mocked(app.kanban.launchTask).mockResolvedValue({
      chat: {
        id: 'c28',
        projectId: 'p1',
        name: '[PowerShell] Claude Code',
        taskRef: 'NEKODE-28',
      },
      delivered: true,
      draftPrompt: PROMPT,
    })

    render(<App app={app} />)
    openProjectHome(await screen.findByTestId(testIdFor.projectSelect('p1')))
    fireEvent.click(await screen.findByTestId(TEST_ID.kanbanTab))
    fireEvent.click(await screen.findByTestId(testIdFor.kanbanResumeOptions('NEKODE-28')))
    fireEvent.click(await screen.findByTestId(TEST_ID.kanbanResumeMenuDraft))

    expect(await screen.findByRole('dialog', { name: 'Resume task without sending' })).toBeTruthy()
    await screen.findByTestId(testIdFor.kanbanResumeProfile(profile.id))
    const confirm = screen.getByTestId(TEST_ID.kanbanResumeConfirm) as HTMLButtonElement
    await waitFor(() => expect(confirm.disabled).toBe(false))
    expect(confirm.textContent).toBe('Resume without sending')
    fireEvent.click(confirm)

    await waitFor(() => expect(app.kanban.launchTask).toHaveBeenCalledTimes(1))
    expect(vi.mocked(app.kanban.launchTask).mock.calls[0]?.[0]).toMatchObject({
      mode: 'resume-draft',
      prompt: PROMPT,
      ref: 'NEKODE-28',
    })
    await waitFor(() => {
      expect(dataListeners.get('c28')?.size).toBe(1)
    })
    // ConPTY startup boilerplate arrives before the CLI initializes its TUI.
    act(() => emitData('c28', '\x1b[?9001h\x1b[?1004h'))
    expect(
      mockTerminalInstances.find((terminal) => !terminal.disposed)?.paste,
    ).not.toHaveBeenCalled()
    // The draft waits for a settle window after bracketed paste: OpenCode
    // advertises bracketed paste before its TUI accepts input (NEKODE-307).
    act(() => emitData('c28', '\x1b[?2004h'))
    expect(
      mockTerminalInstances.find((terminal) => !terminal.disposed)?.paste,
    ).not.toHaveBeenCalled()
    await waitFor(() => {
      expect(
        mockTerminalInstances.find((terminal) => !terminal.disposed)?.paste,
      ).toHaveBeenCalledWith(PROMPT)
    })
    const written = vi.mocked(app.terminals.write).mock.calls.map(([, data]) => data)
    expect(written).toContain(PROMPT)
    expect(written).not.toContain('\r')
    expect(screen.queryByTestId(TEST_ID.kanbanResumeDialog)).toBeNull()
  })
})

describe('kanban task resume — removing the project', () => {
  let app: AppApi

  beforeEach(() => {
    app = createAppApiStub()
    resetMockTerminals()
    resetMockFitAddons()
  })

  afterEach(() => {
    cleanup()
  })

  const board: KanbanBoardData = {
    states: [{ id: 's1', name: 'Backlog', group: 'backlog', order: 1 }],
    items: [
      {
        ref: 'NEKODE-28',
        id: 'native-28',
        title: 'Kanban task launch',
        description: null,
        stateId: 's1',
        stateName: 'Backlog',
        stateGroup: 'backlog',
        priority: null,
        assignee: null,
        url: null,
        updatedAt: null,
      },
    ],
  }

  it('clears the open Resume modal when its project is removed and drops the stale scan', async () => {
    vi.mocked(app.projects.list).mockResolvedValueOnce([projectA]).mockResolvedValue([])
    vi.mocked(app.chats.list).mockResolvedValue([])
    vi.mocked(app.kanban.listBoard).mockResolvedValue(board)
    // A bound project: the Kanban tile and tab exist.
    vi.mocked(app.state.get).mockImplementation(async (key) =>
      key === projectKanbanAdapterKey('p1') ? 'demo' : null,
    )
    // The resume scan is held open so removal happens while it is in flight.
    const scan = deferred<ResumeSourceDiscovery>()
    vi.mocked(app.resumeSources.binding).mockResolvedValue({
      projectId: 'p1',
      templateId: 'tmpl-1',
    })
    vi.mocked(app.resumeSources.availability).mockResolvedValue({
      candidates: [{ id: 'NEKODE-28' }],
      rejections: [],
    })
    vi.mocked(app.resumeSources.discover).mockReturnValue(scan.promise)

    render(<App app={app} />)
    // Select the project (its subtree expands), then open its Kanban board.
    openProjectHome(await screen.findByTestId(testIdFor.projectSelect('p1')))
    fireEvent.click(await screen.findByTestId(TEST_ID.kanbanTab))

    // Open the Resume modal for the project's item.
    fireEvent.click(await screen.findByTestId(testIdFor.kanbanItemResume('NEKODE-28')))
    await screen.findByTestId(TEST_ID.kanbanResumeDialog)
    await waitFor(() => expect(app.resumeSources.discover).toHaveBeenCalledTimes(1))

    // Remove the project while the scan is still pending (spec Bledy i
    // wyscigi: removing the project before confirmation invalidates it).
    fireEvent.contextMenu(getByTestIdString(testIdFor.projectRow('p1')))
    fireEvent.click(await screen.findByTestId(testIdFor.removeProject('p1')))
    await waitFor(() => expect(app.projects.remove).toHaveBeenCalledWith('p1'))

    // The modal is unmounted with its project.
    await waitFor(() => expect(screen.queryByTestId(TEST_ID.kanbanResumeDialog)).toBeNull())

    // A late scan result for the removed project is never applied: no
    // resume context appears and the dialog stays gone.
    await act(async () => {
      scan.resolve({
        projectId: 'p1',
        templateId: 'tmpl-1',
        revision: 1,
        candidates: [
          {
            id: 'NEKODE-28',
            title: 'nekode-28.md',
            displayPath: 'h/nekode-28.md',
            modifiedAt: new Date(1).toISOString(),
            token: 'tok-28',
          },
        ],
        rejections: [],
      })
      await Promise.resolve()
    })
    expect(screen.queryByTestId(TEST_ID.kanbanResumeContext)).toBeNull()
    expect(screen.queryByTestId(TEST_ID.kanbanResumeDialog)).toBeNull()
  })

  it('drops stale out-of-order refreshKanbanBindings responses and does not fall back active kanban tab', async () => {
    const projectA: ProjectInfo = {
      id: 'p1',
      name: 'Project A',
      path: '/path/p1',
      runtimeLabel: null,
    }
    const firstCallDeferred = deferred<string | null>()
    let stateGetCallCount = 0

    vi.mocked(app.projects.list).mockResolvedValue([projectA])
    vi.mocked(app.chats.list).mockResolvedValue([])
    vi.mocked(app.kanban.listBoard).mockResolvedValue(board)

    vi.mocked(app.state.get).mockImplementation(async (key) => {
      if (key === projectKanbanAdapterKey('p1')) {
        stateGetCallCount += 1
        if (stateGetCallCount === 1) {
          return firstCallDeferred.promise
        }
        return 'demo'
      }
      return null
    })

    render(<App app={app} />)
    openProjectHome(await screen.findByTestId(testIdFor.projectSelect('p1')))

    // Open Project Settings via context menu and close it to trigger second refreshKanbanBindings
    fireEvent.contextMenu(screen.getByTestId(testIdFor.projectRow('p1')))
    fireEvent.click(await screen.findByRole('menuitem', { name: /^Project Settings$/ }))
    fireEvent.click(await screen.findByRole('button', { name: 'Close settings' }))

    // Second call returned 'demo', so project is bound and Kanban tab is available
    fireEvent.click(await screen.findByTestId(TEST_ID.kanbanTab))
    await screen.findByTestId(TEST_ID.kanbanBoard)

    // Now resolve the first (stale, older) call with null (unbound)
    await act(async () => {
      firstCallDeferred.resolve(null)
      await Promise.resolve()
    })

    // The active tab should STILL be kanban, not fallen back to terminal
    expect(screen.queryByTestId(TEST_ID.kanbanBoard)).not.toBeNull()
  })

  it('connects live title search between the action bar and the active kanban board', async () => {
    vi.mocked(app.projects.list).mockResolvedValue([projectA])
    vi.mocked(app.chats.list).mockResolvedValue([])
    vi.mocked(app.kanban.listBoard).mockResolvedValue({
      ...board,
      items: [
        board.items[0],
        { ...board.items[0], id: 'another', ref: 'NEKODE-999', title: 'Different title' },
      ],
    })
    vi.mocked(app.state.get).mockImplementation(async (key) =>
      key === projectKanbanAdapterKey('p1') ? 'demo' : null,
    )
    render(<App app={app} />)
    openProjectHome(await screen.findByTestId(testIdFor.projectSelect('p1')))
    fireEvent.click(await screen.findByTestId(TEST_ID.kanbanTab))
    await screen.findByTestId(testIdFor.kanbanItem('NEKODE-999'))
    const search = screen.getByRole('textbox', { name: 'Search titles' })
    fireEvent.change(search, { target: { value: 'different' } })
    await waitFor(() => expect(search).toHaveProperty('value', 'different'))
    expect(screen.queryByTestId(testIdFor.kanbanItem(board.items[0].ref))).toBeNull()
    expect(screen.getByTestId(testIdFor.kanbanItem('NEKODE-999'))).toBeTruthy()
    fireEvent.keyDown(search, { key: 'Escape' })
    await waitFor(() => expect(search).toHaveProperty('value', ''))
    expect(screen.getByTestId(testIdFor.kanbanItem(board.items[0].ref))).toBeTruthy()
    expect(app.kanban.listBoard).toHaveBeenCalledTimes(1)
  })

  it('suppresses fixed action bar buttons and preserves settings when viewing the kanban tab', async () => {
    vi.mocked(app.projects.list).mockResolvedValue([projectA])
    vi.mocked(app.chats.list).mockResolvedValue([chatOne])
    vi.mocked(app.kanban.listBoard).mockResolvedValue(board)
    vi.mocked(app.state.get).mockImplementation(async (key) =>
      key === projectKanbanAdapterKey('p1') ? 'demo' : null,
    )

    render(<App app={app} />)
    openProjectHome(await screen.findByTestId(testIdFor.projectSelect('p1')))
    fireEvent.click(await screen.findByTestId(testIdFor.chatRow('t1')))
    expect(screen.getByRole('button', { name: 'Handoff' })).toBeTruthy()

    fireEvent.click(await screen.findByTestId(TEST_ID.kanbanTab))
    const kanbanBoard = await screen.findByTestId(TEST_ID.kanbanBoard)

    // In action bar on kanban tab, fixed action buttons are suppressed
    const actionBar = screen.getByTestId(TEST_ID.actionRowSlot)
    expect(within(actionBar).queryByRole('button', { name: 'Handoff' })).toBeNull()
    expect(within(actionBar).queryByRole('button', { name: 'Resume' })).toBeNull()
    expect(within(actionBar).queryByRole('button', { name: 'Stop' })).toBeNull()
    expect(within(actionBar).queryByRole('button', { name: 'Continue' })).toBeNull()

    // Kanban toolbar controls are rendered on the left of action bar
    await waitFor(() => {
      expect(within(actionBar).getByTestId(TEST_ID.kanbanSortBy)).toBeTruthy()
      expect(within(actionBar).getByTestId(TEST_ID.kanbanSortDirection)).toBeTruthy()
      expect(within(actionBar).getByTestId(TEST_ID.kanbanBoardRefresh)).toBeTruthy()
      expect(within(actionBar).getByTestId(TEST_ID.kanbanSearchInput)).toBeTruthy()
      expect(within(actionBar).getByTestId(TEST_ID.kanbanNewTask)).toBeTruthy()
    })

    // Internal kanban header below is omitted
    expect(within(kanbanBoard).queryByRole('heading', { name: 'Kanban' })).toBeNull()

    expect(screen.getByRole('button', { name: 'Project Settings' })).toBeTruthy()
  })
})

// Plugin `tab` slot (plugin-system spec rule 21): a plugin that leaves the
// `tab` slot closes its open tab in every project and the active tab falls
// back.
describe('plugin tabs follow plugins:changed in every project', () => {
  let app: AppApi
  let push: (event: PluginsChangedEvent) => void
  const docker = pluginInfo({ displaySlots: ['tab'] })

  beforeEach(() => {
    app = createAppApiStub()
    vi.mocked(app.projects.list).mockResolvedValue([projectA, projectNoRuntime])
    vi.mocked(app.plugins.list).mockResolvedValue([docker])
    vi.mocked(app.plugins.onChanged).mockImplementation((callback) => {
      push = callback
      return () => undefined
    })
  })

  afterEach(() => {
    cleanup()
  })

  function selectedTabTestId(): string | null {
    return (
      screen
        .getByTestId(TEST_ID.tabStrip)
        .querySelector('[data-selected="true"]')
        ?.getAttribute('data-testid') ?? null
    )
  }

  function openPluginTabIn(projectId: string): string | null {
    openProjectHome(screen.getByTestId(testIdFor.projectSelect(projectId)))
    const before = selectedTabTestId()
    fireEvent.click(screen.getByRole('button', { name: 'Open Docker' }))
    expect(
      document
        .querySelector('.nk-tab-plugin[data-plugin-id="docker"]')
        ?.getAttribute('data-selected'),
    ).toBe('true')
    return before
  }

  it.each<[string, PluginInfo]>([
    ['leaves the tab display slot', { ...docker, displaySlots: ['titleBar'] }],
    ['is disabled', { ...docker, enabled: false, shown: false, status: 'disabled' }],
  ])('closes the tabs in both projects when the plugin %s', async (_name, changed) => {
    render(<App app={app} />)
    await screen.findByTestId(testIdFor.projectSelect('p2'))
    openProjectHome(screen.getByTestId(testIdFor.projectSelect('p1')))
    await screen.findByRole('button', { name: 'Open Docker' })
    const fallbackP1 = openPluginTabIn('p1')
    const fallbackP2 = openPluginTabIn('p2')
    expect(fallbackP1).not.toBeNull()
    expect(fallbackP2).not.toBeNull()

    act(() => push({ plugins: [changed] }))
    expect(document.querySelector('.nk-tab-plugin')).toBeNull()
    expect(screen.queryByRole('region', { name: 'Docker' })).toBeNull()
    expect(selectedTabTestId()).toBe(fallbackP2)

    // Showing the tab slot again proves the sessions dropped the tabs: no
    // tab returns in either project, only the Open entry.
    act(() => push({ plugins: [docker] }))
    expect(document.querySelector('.nk-tab-plugin')).toBeNull()
    expect(screen.getByRole('button', { name: 'Open Docker' })).toBeTruthy()
    expect(selectedTabTestId()).toBe(fallbackP2)
    openProjectHome(screen.getByTestId(testIdFor.projectSelect('p1')))
    expect(document.querySelector('.nk-tab-plugin')).toBeNull()
    expect(screen.getByRole('button', { name: 'Open Docker' })).toBeTruthy()
    expect(selectedTabTestId()).toBe(fallbackP1)
  })

  it('keeps the tabs in every project while a project Off override hides the plugin', async () => {
    render(<App app={app} />)
    await screen.findByTestId(testIdFor.projectSelect('p2'))
    openProjectHome(screen.getByTestId(testIdFor.projectSelect('p1')))
    await screen.findByRole('button', { name: 'Open Docker' })
    openPluginTabIn('p1')
    const fallbackP2 = openPluginTabIn('p2')

    // The selected project p2 turns the plugin Off: its views hide, the process
    // runs, and the active plugin tab falls back instead of a blank center.
    act(() => push({ plugins: [{ ...docker, shown: false, projectEnablement: { p2: 'off' } }] }))
    expect(document.querySelector('.nk-tab-plugin')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Open Docker' })).toBeNull()
    expect(selectedTabTestId()).toBe(fallbackP2)

    // Back in a project without Off, the tabs are still open in both projects.
    act(() => push({ plugins: [docker] }))
    expect(document.querySelector('.nk-tab-plugin[data-plugin-id="docker"]')).not.toBeNull()
    expect(selectedTabTestId()).toBe(fallbackP2)
    openProjectHome(screen.getByTestId(testIdFor.projectSelect('p1')))
    expect(document.querySelector('.nk-tab-plugin[data-plugin-id="docker"]')).not.toBeNull()
  })

  it('closes a plugin tab only in projects where the plugin cannot run', async () => {
    render(<App app={app} />)
    await screen.findByTestId(testIdFor.projectSelect('p2'))
    openProjectHome(screen.getByTestId(testIdFor.projectSelect('p1')))
    await screen.findByRole('button', { name: 'Open Docker' })
    openPluginTabIn('p1')
    openPluginTabIn('p2')
    const projectOn = { ...docker, enabled: false, projectEnablement: { p1: 'on' as const } }

    // Globally disabled with On in p1, while p2 is active: only p2 loses its tab.
    act(() => push({ plugins: [{ ...projectOn, status: 'disabled', shown: false }] }))
    openProjectHome(screen.getByTestId(testIdFor.projectSelect('p1')))
    act(() => push({ plugins: [{ ...projectOn, status: 'running', shown: true }] }))
    expect(document.querySelector('.nk-tab-plugin[data-plugin-id="docker"]')).not.toBeNull()

    // Enabled globally again: p1 still has its tab, p2's tab stayed closed.
    act(() => push({ plugins: [docker] }))
    expect(document.querySelector('.nk-tab-plugin[data-plugin-id="docker"]')).not.toBeNull()
    openProjectHome(screen.getByTestId(testIdFor.projectSelect('p2')))
    expect(document.querySelector('.nk-tab-plugin')).toBeNull()
    expect(screen.getByRole('button', { name: 'Open Docker' })).toBeTruthy()
  })

  it('reports the restored project once hydration settled, never null first', async () => {
    vi.mocked(app.state.get).mockImplementation(async (key) =>
      key === APP_STATE_KEY.selectedProjectId ? 'p1' : null,
    )
    render(<App app={app} />)
    await waitFor(() => expect(app.plugins.setActiveProject).toHaveBeenCalled())
    expect(vi.mocked(app.plugins.setActiveProject).mock.calls).toEqual([['p1']])
  })

  it('reports no project after a failed hydration, and nothing before it settled', async () => {
    vi.mocked(app.state.get).mockImplementation(async (key) =>
      key === APP_STATE_KEY.selectedProjectId ? 'p1' : null,
    )
    let rejectChats: (error: Error) => void = () => undefined
    vi.mocked(app.chats.list).mockImplementation(
      () =>
        new Promise((_resolve, reject) => {
          rejectChats = reject
        }),
    )
    render(<App app={app} />)
    await waitFor(() => expect(app.chats.list).toHaveBeenCalledWith('p1'))
    expect(app.plugins.setActiveProject).not.toHaveBeenCalled()
    await act(async () => {
      rejectChats(new Error('database is locked'))
    })
    await waitFor(() => expect(app.plugins.setActiveProject).toHaveBeenCalled())
    expect(vi.mocked(app.plugins.setActiveProject).mock.calls).toEqual([[null]])
  })

  it('reports the selected project to the plugin host for project overrides', async () => {
    render(<App app={app} />)
    await screen.findByTestId(testIdFor.projectSelect('p2'))
    openProjectHome(screen.getByTestId(testIdFor.projectSelect('p1')))
    await waitFor(() => expect(app.plugins.setActiveProject).toHaveBeenLastCalledWith('p1'))
    openProjectHome(screen.getByTestId(testIdFor.projectSelect('p2')))
    await waitFor(() => expect(app.plugins.setActiveProject).toHaveBeenLastCalledWith('p2'))
  })
})
