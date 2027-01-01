import {
  DEFAULT_CONTINUE_INSTRUCTION,
  DEFAULT_HANDOFF_INSTRUCTION,
  DEFAULT_RESUME_INSTRUCTION,
  DEFAULT_START_INSTRUCTION,
} from '@shared/contracts/action-instructions-contract'
import { APP_STATE_KEY } from '@shared/ipc-contract'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_ACTION_BAR_LAYOUT } from '../lib/action-bar-layout'
import { DEFAULT_ATTENTION_SETTINGS } from '../lib/attention-settings'
import { DEFAULT_SSH_TILE_TEMPLATE } from '../lib/ssh-tile-template'
import { TERMINAL_COPY_ALL_NORMAL_BUFFER_STORAGE_KEY } from '../lib/terminal-copy-all'
import {
  DEFAULT_TERMINAL_FONT_FAMILIES,
  TERMINAL_FONT_FAMILIES_STORAGE_KEY,
  TERMINAL_FONT_SIZE_STORAGE_KEY,
} from '../lib/terminal-font'
import { TERMINAL_CTRL_V_PASTE_STORAGE_KEY } from '../lib/terminal-paste'
import { QUICK_THEME_SWITCH_STORAGE_KEY, THEME_STORAGE_KEY } from '../lib/theme'
import {
  CONTEXT_USAGE_VISIBLE_STORAGE_KEY,
  createSettingsStore,
  HTML_PREVIEW_STORAGE_KEY,
  MASCOT_VISIBLE_STORAGE_KEY,
  SESSION_GROUPS_STORAGE_KEY,
  settingsError,
  TERMINAL_ACTIONS_VISIBLE_STORAGE_KEY,
  TERMINAL_KEYPAD_VISIBLE_STORAGE_KEY,
} from './useSettingsStore'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function fakeApp(values: Record<string, string | null> = {}) {
  const get = vi.fn(async (key: string) => values[key] ?? null)
  const set = vi.fn(async (_key: string, _value: string) => undefined)
  return { state: { get, set } }
}

async function flush(): Promise<void> {
  for (let index = 0; index < 5; index += 1) await Promise.resolve()
}

beforeEach(() => {
  localStorage.clear()
})

afterEach(() => {
  vi.restoreAllMocks()
  localStorage.clear()
})

describe('settings store: device-local settings', () => {
  it('starts from defaults and reads every localStorage key exactly once at creation', () => {
    const getItem = vi.spyOn(Storage.prototype, 'getItem')
    const state = createSettingsStore({ app: fakeApp(), reportError: vi.fn() }).getState()
    // Order is unobservable (independent reads); the sorted comparison still
    // fails when a key is read twice or not at all.
    expect(getItem.mock.calls.map(([key]) => key).sort()).toEqual(
      [
        MASCOT_VISIBLE_STORAGE_KEY,
        THEME_STORAGE_KEY,
        QUICK_THEME_SWITCH_STORAGE_KEY,
        TERMINAL_FONT_SIZE_STORAGE_KEY,
        TERMINAL_FONT_FAMILIES_STORAGE_KEY,
        TERMINAL_CTRL_V_PASTE_STORAGE_KEY,
        TERMINAL_COPY_ALL_NORMAL_BUFFER_STORAGE_KEY,
        TERMINAL_ACTIONS_VISIBLE_STORAGE_KEY,
        TERMINAL_KEYPAD_VISIBLE_STORAGE_KEY,
        CONTEXT_USAGE_VISIBLE_STORAGE_KEY,
        SESSION_GROUPS_STORAGE_KEY,
        HTML_PREVIEW_STORAGE_KEY,
      ].sort(),
    )
    expect(state).toMatchObject({
      theme: 'nekode-midnight',
      quickThemeSwitch: false,
      terminalFontSize: null,
      terminalFontFamilies: DEFAULT_TERMINAL_FONT_FAMILIES,
      terminalCtrlVPaste: true,
      terminalCopyAllNormalBuffer: false,
      terminalActionsVisible: true,
      terminalKeypadVisible: false,
      mascotVisible: true,
      autoSendHandoff: false,
      chatSwitchEnabled: true,
      sessionGroups: 'line',
      htmlPreviewMode: 'browser',
      attentionSettings: DEFAULT_ATTENTION_SETTINGS,
    })
    expect(settingsError(state)).toBeNull()
  })

  it('remembers the HTML preview destination on this device', () => {
    const persistence = { app: fakeApp(), reportError: vi.fn() }
    const settings = createSettingsStore(persistence)
    expect(settings.getState().htmlPreviewMode).toBe('browser')
    settings.getState().setHtmlPreviewMode('window')
    expect(createSettingsStore(persistence).getState().htmlPreviewMode).toBe('window')
    settings.getState().setHtmlPreviewMode('browser')
    expect(createSettingsStore(persistence).getState().htmlPreviewMode).toBe('browser')
  })

  it('writes each change synchronously in the stored format and a new store reads it back', () => {
    const app = fakeApp()
    const store = createSettingsStore({ app, reportError: vi.fn() })
    const actions = store.getState()
    // A hidden theme differs from the default, so the write is visible.
    actions.setTheme('nekode-flat')
    expect(store.getState().theme).toBe('nekode-flat')
    actions.setQuickThemeSwitch(true)
    actions.setTerminalFontSize(18)
    actions.setTerminalCtrlVPaste(false)
    actions.setTerminalCopyAllNormalBuffer(true)
    actions.setTerminalActionsVisible(false)
    actions.setTerminalKeypadVisible(true)
    actions.toggleMascot()

    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('nekode-flat')
    expect(localStorage.getItem(QUICK_THEME_SWITCH_STORAGE_KEY)).toBe('1')
    expect(localStorage.getItem(TERMINAL_FONT_SIZE_STORAGE_KEY)).toBe('18')
    expect(localStorage.getItem(TERMINAL_CTRL_V_PASTE_STORAGE_KEY)).toBe('0')
    expect(localStorage.getItem(TERMINAL_COPY_ALL_NORMAL_BUFFER_STORAGE_KEY)).toBe('1')
    expect(localStorage.getItem(TERMINAL_ACTIONS_VISIBLE_STORAGE_KEY)).toBe('0')
    expect(localStorage.getItem(TERMINAL_KEYPAD_VISIBLE_STORAGE_KEY)).toBe('1')
    expect(localStorage.getItem(MASCOT_VISIBLE_STORAGE_KEY)).toBe('0')
    actions.setTerminalFontFamilies(DEFAULT_TERMINAL_FONT_FAMILIES)
    expect(localStorage.getItem(TERMINAL_FONT_FAMILIES_STORAGE_KEY)).toBe(
      JSON.stringify(DEFAULT_TERMINAL_FONT_FAMILIES),
    )
    // Device-local settings never go through app_state.
    expect(app.state.set).not.toHaveBeenCalled()

    const reloaded = createSettingsStore({ app, reportError: vi.fn() }).getState()
    expect(reloaded).toMatchObject({
      // The saved hidden theme shows the default one.
      theme: 'nekode-midnight',
      quickThemeSwitch: true,
      terminalFontSize: 18,
      terminalCtrlVPaste: false,
      terminalCopyAllNormalBuffer: true,
      terminalActionsVisible: false,
      terminalKeypadVisible: true,
      mascotVisible: false,
    })
    reloaded.setTerminalFontSize(null)
    expect(localStorage.getItem(TERMINAL_FONT_SIZE_STORAGE_KEY)).toBeNull()
    expect(
      createSettingsStore({ app, reportError: vi.fn() }).getState().terminalFontSize,
    ).toBeNull()
    reloaded.toggleMascot()
    expect(localStorage.getItem(MASCOT_VISIBLE_STORAGE_KEY)).toBe('1')
  })

  it('keeps defaults with load errors when localStorage cannot be read', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('denied')
    })
    const state = createSettingsStore({ app: fakeApp(), reportError: vi.fn() }).getState()
    expect(state).toMatchObject({
      theme: 'nekode-midnight',
      themeError: 'Failed to load the saved theme.',
      quickThemeSwitch: false,
      quickThemeSwitchError: 'Failed to load the quick theme switch setting.',
      terminalFontSize: null,
      terminalFontSizeError: null,
      terminalFontFamilies: DEFAULT_TERMINAL_FONT_FAMILIES,
      terminalFontError: 'Failed to load the saved terminal fonts.',
      terminalCtrlVPaste: true,
      terminalPasteError: 'Failed to load the saved terminal paste setting.',
      terminalCopyAllNormalBuffer: false,
      terminalCopyAllError: 'Failed to load the terminal copy setting.',
      terminalActionsVisible: true,
      terminalActionsError: 'Failed to load the terminal actions setting.',
      terminalKeypadVisible: false,
      terminalKeypadError: 'Failed to load the terminal keyboard buttons setting.',
      mascotVisible: true,
      mascotError: 'Failed to load the mascot setting.',
    })
    // App Settings shows the first failure in this order.
    expect(settingsError(state)).toBe('Failed to load the saved theme.')
  })

  it.each(['1', 'junk'])('keeps terminal actions visible for stored value %s', (value) => {
    localStorage.setItem(TERMINAL_ACTIONS_VISIBLE_STORAGE_KEY, value)
    const store = createSettingsStore({ app: fakeApp(), reportError: vi.fn() })
    expect(store.getState().terminalActionsVisible).toBe(true)
  })

  it('applies action visibility despite a save failure and clears the error after retry', () => {
    const store = createSettingsStore({ app: fakeApp(), reportError: vi.fn() })
    const save = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota')
    })
    store.getState().setTerminalActionsVisible(false)
    expect(store.getState().terminalActionsVisible).toBe(false)
    expect(settingsError(store.getState())).toBe('Failed to save the terminal actions setting.')
    save.mockRestore()
    store.getState().setTerminalActionsVisible(true)
    expect(settingsError(store.getState())).toBeNull()
    expect(localStorage.getItem(TERMINAL_ACTIONS_VISIBLE_STORAGE_KEY)).toBe('1')
  })

  it('applies keyboard buttons visibility despite a save failure and clears the error after retry', () => {
    const store = createSettingsStore({ app: fakeApp(), reportError: vi.fn() })
    const save = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota')
    })
    store.getState().setTerminalKeypadVisible(true)
    expect(store.getState().terminalKeypadVisible).toBe(true)
    expect(settingsError(store.getState())).toBe(
      'Failed to save the terminal keyboard buttons setting.',
    )
    save.mockRestore()
    store.getState().setTerminalKeypadVisible(false)
    expect(settingsError(store.getState())).toBeNull()
    expect(localStorage.getItem(TERMINAL_KEYPAD_VISIBLE_STORAGE_KEY)).toBe('0')
  })

  it.each([
    [null, 'line'],
    ['line', 'line'],
    ['box', 'box'],
    ['grid', 'line'],
  ])('reads the stored session groups value %s as %s', (stored, expected) => {
    if (stored !== null) localStorage.setItem(SESSION_GROUPS_STORAGE_KEY, stored)
    const state = createSettingsStore({ app: fakeApp(), reportError: vi.fn() }).getState()
    expect(state.sessionGroups).toBe(expected)
    expect(settingsError(state)).toBeNull()
  })

  it('uses Line when session groups cannot be read, and applies a choice it cannot save', () => {
    const read = vi.spyOn(Storage.prototype, 'getItem').mockImplementation((key) => {
      if (key === SESSION_GROUPS_STORAGE_KEY) throw new Error('denied')
      return null
    })
    const store = createSettingsStore({ app: fakeApp(), reportError: vi.fn() })
    read.mockRestore()
    expect(store.getState().sessionGroups).toBe('line')
    expect(settingsError(store.getState())).toBe('Failed to load the session groups setting.')

    const save = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota')
    })
    store.getState().setSessionGroups('box')
    expect(store.getState().sessionGroups).toBe('box')
    expect(settingsError(store.getState())).toBe('Failed to save the session groups setting.')
    save.mockRestore()
    store.getState().setSessionGroups('box')
    expect(settingsError(store.getState())).toBeNull()
    expect(localStorage.getItem(SESSION_GROUPS_STORAGE_KEY)).toBe('box')
  })

  it('reports a failed save; theme, quick switch, fonts keep their value, paste and mascot apply', () => {
    const store = createSettingsStore({ app: fakeApp(), reportError: vi.fn() })
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota')
    })
    const actions = store.getState()
    actions.setTerminalFontSize(20)
    expect(store.getState().terminalFontSize).toBeNull()
    expect(settingsError(store.getState())).toBe('Failed to save the terminal font size.')
    actions.setTerminalFontFamilies({ ...DEFAULT_TERMINAL_FONT_FAMILIES, text: 'Other Mono' })
    expect(store.getState().terminalFontFamilies).toEqual(DEFAULT_TERMINAL_FONT_FAMILIES)
    expect(settingsError(store.getState())).toBe('Failed to save the terminal fonts.')
    actions.setTerminalCtrlVPaste(false)
    expect(store.getState().terminalCtrlVPaste).toBe(false)
    expect(settingsError(store.getState())).toBe('Failed to save the terminal paste setting.')
    actions.setTerminalCopyAllNormalBuffer(true)
    expect(store.getState()).toMatchObject({
      terminalCopyAllNormalBuffer: true,
      terminalCopyAllError: 'Failed to save the terminal copy setting.',
    })
    actions.setQuickThemeSwitch(true)
    expect(store.getState().quickThemeSwitch).toBe(false)
    expect(settingsError(store.getState())).toBe('Failed to save the quick theme switch setting.')
    actions.setTheme('nekode-flat')
    expect(store.getState().theme).toBe('nekode-midnight')
    expect(settingsError(store.getState())).toBe('Failed to save the theme.')
    actions.toggleMascot()
    expect(store.getState()).toMatchObject({
      mascotVisible: false,
      mascotError: 'Failed to save the mascot setting.',
    })

    vi.mocked(Storage.prototype.setItem).mockRestore()
    actions.setTheme('nekode-midnight')
    expect(store.getState().themeError).toBeNull()
  })
})

describe('settings store: app_state settings', () => {
  it('hydrates the stored keys once each and parses missing, "1" and "0" values', async () => {
    const app = fakeApp({
      [APP_STATE_KEY.autoSendHandoffResume]: '1',
      [APP_STATE_KEY.chatSwitchEnabled]: '0',
      [APP_STATE_KEY.attentionBadgeEnabled]: '0',
      [APP_STATE_KEY.attentionChimeEnabled]: '1',
      [APP_STATE_KEY.attentionActiveChimeEnabled]: null,
      [APP_STATE_KEY.attentionActiveIndicatorEnabled]: '0',
      [APP_STATE_KEY.handoffInstruction]: 'Record {state}\nand stop',
      [APP_STATE_KEY.continueInstruction]: null,
    })
    const store = createSettingsStore({ app, reportError: vi.fn() })
    store.getState().hydrate()
    // The reads are issued in parallel, so only the set of keys is observable.
    expect(app.state.get.mock.calls.map(([key]) => key).sort()).toEqual(
      [
        APP_STATE_KEY.autoSendHandoffResume,
        APP_STATE_KEY.chatSwitchEnabled,
        APP_STATE_KEY.attentionBadgeEnabled,
        APP_STATE_KEY.attentionChimeEnabled,
        APP_STATE_KEY.attentionActiveChimeEnabled,
        APP_STATE_KEY.attentionActiveIndicatorEnabled,
        APP_STATE_KEY.handoffInstruction,
        APP_STATE_KEY.continueInstruction,
        APP_STATE_KEY.startInstruction,
        APP_STATE_KEY.resumeInstruction,
        APP_STATE_KEY.resumeMigration,
        APP_STATE_KEY.sshSessionTileTemplate,
        APP_STATE_KEY.actionBarLayout,
        APP_STATE_KEY.mainBranches,
      ].sort(),
    )
    await flush()
    expect(store.getState()).toMatchObject({
      autoSendHandoff: true,
      chatSwitchEnabled: false,
      attentionSettings: { badge: false, chime: true, activeChime: true, activeIndicator: false },
      handoffInstruction: 'Record {state}\nand stop',
      handoffInstructionError: null,
      continueInstruction: 'Continue',
      continueInstructionError: null,
    })
  })

  it('writes a change immediately as "1"/"0" and reports a failed save on the notice', async () => {
    const app = fakeApp()
    const reportError = vi.fn()
    const store = createSettingsStore({ app, reportError })
    const actions = store.getState()
    app.state.set.mockRejectedValueOnce(new Error('disk'))
    actions.setAutoSendHandoff(true)
    actions.setChatSwitchEnabled(false)
    actions.setAttentionSetting('chime', false)
    // State and the write happen in the same call, before any await.
    expect(app.state.set.mock.calls).toEqual([
      [APP_STATE_KEY.autoSendHandoffResume, '1'],
      [APP_STATE_KEY.chatSwitchEnabled, '0'],
      [APP_STATE_KEY.attentionChimeEnabled, '0'],
    ])
    expect(store.getState()).toMatchObject({
      autoSendHandoff: true,
      chatSwitchEnabled: false,
      attentionSettings: { ...DEFAULT_ATTENTION_SETTINGS, chime: false },
    })
    await flush()
    expect(reportError).toHaveBeenCalledWith('Failed to save the setting.')
  })

  it('drops hydration results after cancel', async () => {
    const autoSend = deferred<string | null>()
    const app = fakeApp()
    app.state.get.mockImplementation(async (key: string) => {
      if (key === APP_STATE_KEY.autoSendHandoffResume) return autoSend.promise
      return null
    })
    const reportError = vi.fn()
    const store = createSettingsStore({ app, reportError })
    const cancel = store.getState().hydrate()
    cancel()
    autoSend.reject(new Error('late'))
    await flush()
    expect(store.getState().autoSendHandoff).toBe(false)
    expect(reportError).not.toHaveBeenCalled()
  })

  it('saves and resets Handoff and Continue instructions exactly', () => {
    const app = fakeApp()
    const store = createSettingsStore({ app, reportError: vi.fn() })
    const actions = store.getState()

    expect(actions.setHandoffInstruction('Record {state}\nand stop')).toBeNull()
    expect(actions.setContinueInstruction('Go\non')).toBeNull()
    expect(app.state.set.mock.calls).toEqual([
      [APP_STATE_KEY.handoffInstruction, 'Record {state}\nand stop'],
      [APP_STATE_KEY.continueInstruction, 'Go\non'],
    ])
    expect(store.getState()).toMatchObject({
      handoffInstruction: 'Record {state}\nand stop',
      continueInstruction: 'Go\non',
    })

    actions.resetHandoffInstruction()
    expect(app.state.set).toHaveBeenLastCalledWith(APP_STATE_KEY.handoffInstruction, '')
    expect(store.getState().handoffInstruction).toBe(DEFAULT_HANDOFF_INSTRUCTION)
    actions.resetContinueInstruction()
    expect(app.state.set).toHaveBeenLastCalledWith(APP_STATE_KEY.continueInstruction, '')
    expect(store.getState().continueInstruction).toBe(DEFAULT_CONTINUE_INSTRUCTION)
  })

  it('rejects blank instructions without writing state', () => {
    const app = fakeApp()
    const store = createSettingsStore({ app, reportError: vi.fn() })

    expect(store.getState().setHandoffInstruction('  \n ')).toBe(
      'Instruction cannot be empty. Use Reset to default.',
    )
    expect(store.getState().setContinueInstruction('a\u0000b')).toBe(
      'Instruction cannot contain a null character.',
    )
    expect(app.state.set).not.toHaveBeenCalled()
    expect(store.getState().handoffInstruction).toBe(DEFAULT_HANDOFF_INSTRUCTION)
    expect(store.getState().continueInstruction).toBe(DEFAULT_CONTINUE_INSTRUCTION)
  })

  it('restores the previous text when an instruction save fails', async () => {
    const app = fakeApp()
    const reportError = vi.fn()
    const store = createSettingsStore({ app, reportError })
    app.state.set.mockRejectedValueOnce(new Error('disk'))

    expect(store.getState().setHandoffInstruction('New handoff')).toBeNull()
    expect(store.getState().handoffInstruction).toBe('New handoff')
    await flush()

    expect(store.getState().handoffInstruction).toBe(DEFAULT_HANDOFF_INSTRUCTION)
    expect(reportError).toHaveBeenCalledWith('Failed to save the Handoff instruction.')
  })

  it('falls back visibly for an invalid stored instruction', async () => {
    const app = fakeApp({
      [APP_STATE_KEY.handoffInstruction]: 'bad\u0000text',
      [APP_STATE_KEY.continueInstruction]: '   ',
    })
    const store = createSettingsStore({ app, reportError: vi.fn() })
    store.getState().hydrate()
    await flush()

    expect(store.getState().handoffInstruction).toBe(DEFAULT_HANDOFF_INSTRUCTION)
    expect(store.getState().handoffInstructionError).toContain('invalid')
    expect(store.getState().continueInstruction).toBe(DEFAULT_CONTINUE_INSTRUCTION)
    expect(store.getState().continueInstructionError).toBeNull()
  })

  it('hydrates Start, Resume and the migration notice with visible fallbacks', async () => {
    const notice = { prompts: [{ prompt: 'Old {taskPath}', templates: ['A'] }] }
    const app = fakeApp({
      [APP_STATE_KEY.startInstruction]: 'Take {ref}\n\n{url}',
      [APP_STATE_KEY.resumeInstruction]: 'No path here',
      [APP_STATE_KEY.resumeMigration]: JSON.stringify(notice),
    })
    const store = createSettingsStore({ app, reportError: vi.fn() })
    store.getState().hydrate()
    await flush()

    expect(store.getState()).toMatchObject({
      startInstruction: 'Take {ref}\n\n{url}',
      startInstructionError: null,
      resumeInstruction: DEFAULT_RESUME_INSTRUCTION,
      resumeMigrationNotice: notice,
    })
    expect(store.getState().resumeInstructionError).toContain(
      'The saved Resume instruction is invalid.',
    )
  })

  it('validates, saves and resets Start and Resume instructions', () => {
    const app = fakeApp()
    const store = createSettingsStore({ app, reportError: vi.fn() })
    const actions = store.getState()

    expect(actions.setStartInstruction('No ref')).toBe('Start instruction must contain {ref}.')
    expect(actions.setResumeInstruction('No path')).toBe(
      'Resume instruction must contain {taskPath}.',
    )
    expect(app.state.set).not.toHaveBeenCalled()

    expect(actions.setStartInstruction('Take {ref}\n{title}')).toBeNull()
    expect(actions.setResumeInstruction('Go {taskPath}\nnow')).toBeNull()
    expect(app.state.set.mock.calls).toEqual([
      [APP_STATE_KEY.startInstruction, 'Take {ref}\n{title}'],
      [APP_STATE_KEY.resumeInstruction, 'Go {taskPath}\nnow'],
    ])

    actions.resetStartInstruction()
    expect(app.state.set).toHaveBeenLastCalledWith(APP_STATE_KEY.startInstruction, '')
    expect(store.getState().startInstruction).toBe(DEFAULT_START_INSTRUCTION)
    actions.resetResumeInstruction()
    expect(app.state.set).toHaveBeenLastCalledWith(APP_STATE_KEY.resumeInstruction, '')
    expect(store.getState().resumeInstruction).toBe(DEFAULT_RESUME_INSTRUCTION)
  })

  it('dismisses the migration notice and restores it when the write fails', async () => {
    const notice = { prompts: [{ prompt: 'Old {taskPath}', templates: ['A'] }] }
    const app = fakeApp({ [APP_STATE_KEY.resumeMigration]: JSON.stringify(notice) })
    const reportError = vi.fn()
    const store = createSettingsStore({ app, reportError })
    store.getState().hydrate()
    await flush()

    app.state.set.mockRejectedValueOnce(new Error('disk'))
    store.getState().dismissResumeMigrationNotice()
    expect(store.getState().resumeMigrationNotice).toBeNull()
    await flush()
    expect(store.getState().resumeMigrationNotice).toEqual(notice)
    expect(reportError).toHaveBeenCalledWith('Failed to dismiss the previous Resume prompts.')

    store.getState().dismissResumeMigrationNotice()
    await flush()
    expect(app.state.set).toHaveBeenLastCalledWith(APP_STATE_KEY.resumeMigration, '')
    expect(store.getState().resumeMigrationNotice).toBeNull()
  })

  it('hydrates the SSH tile template: missing, blank and valid values, invalid with a warning', async () => {
    const cases: Array<[string | null, string, boolean]> = [
      [null, DEFAULT_SSH_TILE_TEMPLATE, false],
      ['  ', DEFAULT_SSH_TILE_TEMPLATE, false],
      ['{user}@{host}', '{user}@{host}', false],
      ['{hostname}', DEFAULT_SSH_TILE_TEMPLATE, true],
    ]
    for (const [stored, effective, warned] of cases) {
      const store = createSettingsStore({
        app: fakeApp({ [APP_STATE_KEY.sshSessionTileTemplate]: stored }),
        reportError: vi.fn(),
      })
      store.getState().hydrate()
      await flush()
      expect(store.getState().sshTileTemplate).toBe(effective)
      expect(store.getState().sshTileTemplateError !== null).toBe(warned)
    }
  })

  it('saves a valid SSH tile template, rejects an invalid one and resets to empty', () => {
    const app = fakeApp()
    const store = createSettingsStore({ app, reportError: vi.fn() })
    const actions = store.getState()

    expect(actions.setSshTileTemplate('{nope}')).toContain('Unknown placeholder {nope}')
    expect(app.state.set).not.toHaveBeenCalled()
    expect(store.getState().sshTileTemplate).toBe(DEFAULT_SSH_TILE_TEMPLATE)

    expect(actions.setSshTileTemplate(' {user}@{host} {path} ')).toBeNull()
    expect(app.state.set).toHaveBeenLastCalledWith(
      APP_STATE_KEY.sshSessionTileTemplate,
      '{user}@{host} {path}',
    )
    expect(store.getState().sshTileTemplate).toBe('{user}@{host} {path}')

    actions.resetSshTileTemplate()
    expect(app.state.set).toHaveBeenLastCalledWith(APP_STATE_KEY.sshSessionTileTemplate, '')
    expect(store.getState().sshTileTemplate).toBe(DEFAULT_SSH_TILE_TEMPLATE)
  })

  it('restores the previous SSH tile template when the save fails', async () => {
    const app = fakeApp()
    const reportError = vi.fn()
    const store = createSettingsStore({ app, reportError })
    app.state.set.mockRejectedValueOnce(new Error('disk'))

    expect(store.getState().setSshTileTemplate('{host}')).toBeNull()
    expect(store.getState().sshTileTemplate).toBe('{host}')
    await flush()

    expect(store.getState().sshTileTemplate).toBe(DEFAULT_SSH_TILE_TEMPLATE)
    expect(reportError).toHaveBeenCalledWith('Failed to save the SSH tile format.')
  })

  it('hydrates the action bar layout: missing, blank and valid values, invalid with a warning', async () => {
    const cases: Array<[string | null, string, boolean]> = [
      [null, DEFAULT_ACTION_BAR_LAYOUT, false],
      ['  ', DEFAULT_ACTION_BAR_LAYOUT, false],
      ['{stop}|{continue} {actions}', '{stop}|{continue} {actions}', false],
      ['{bogus}', DEFAULT_ACTION_BAR_LAYOUT, true],
    ]
    for (const [stored, effective, warned] of cases) {
      const store = createSettingsStore({
        app: fakeApp({ [APP_STATE_KEY.actionBarLayout]: stored }),
        reportError: vi.fn(),
      })
      store.getState().hydrate()
      await flush()
      expect(store.getState().actionBarLayout).toBe(effective)
      expect(store.getState().actionBarLayoutError !== null).toBe(warned)
    }
  })

  it('saves a valid action bar layout, rejects an invalid one and resets to empty', () => {
    const app = fakeApp()
    const store = createSettingsStore({ app, reportError: vi.fn() })
    const actions = store.getState()

    expect(actions.setActionBarLayout('{stop} {stop}')).toBe('{stop} appears more than once.')
    expect(app.state.set).not.toHaveBeenCalled()
    expect(store.getState().actionBarLayout).toBe(DEFAULT_ACTION_BAR_LAYOUT)

    expect(actions.setActionBarLayout(' {actions} {newChat} ')).toBeNull()
    expect(app.state.set).toHaveBeenLastCalledWith(
      APP_STATE_KEY.actionBarLayout,
      '{actions} {newChat}',
    )
    expect(store.getState().actionBarLayout).toBe('{actions} {newChat}')

    actions.resetActionBarLayout()
    expect(app.state.set).toHaveBeenLastCalledWith(APP_STATE_KEY.actionBarLayout, '')
    expect(store.getState().actionBarLayout).toBe(DEFAULT_ACTION_BAR_LAYOUT)
  })

  it('restores the previous action bar layout when the save fails', async () => {
    const app = fakeApp()
    const reportError = vi.fn()
    const store = createSettingsStore({ app, reportError })
    app.state.set.mockRejectedValueOnce(new Error('disk'))

    expect(store.getState().setActionBarLayout('{actions}')).toBeNull()
    expect(store.getState().actionBarLayout).toBe('{actions}')
    await flush()

    expect(store.getState().actionBarLayout).toBe(DEFAULT_ACTION_BAR_LAYOUT)
    expect(reportError).toHaveBeenCalledWith('Failed to save the action bar layout.')
  })

  it('reports a failed load', async () => {
    const app = fakeApp()
    app.state.get.mockImplementation(async (key: string) => {
      if (key === APP_STATE_KEY.chatSwitchEnabled) {
        throw new Error('read failed')
      }
      return null
    })
    const reportError = vi.fn()
    const store = createSettingsStore({ app, reportError })
    store.getState().hydrate()
    await flush()
    expect(reportError.mock.calls).toEqual([['Failed to load settings.']])
    expect(store.getState().chatSwitchEnabled).toBe(true)
  })
})

// Spec left-panel, Project row: rules 33-35 and the paragraph on failures.
describe('settings store: main branches', () => {
  const DEFAULT_LIST = 'main, master, develop'
  const APP_KEY = 'git.mainBranches'
  const PROJECT_KEY = 'project.mainBranches:p1'

  it('loads the app list and the lists of projects, each once', async () => {
    const app = fakeApp({ [APP_KEY]: 'trunk', [PROJECT_KEY]: 'release/1' })
    const store = createSettingsStore({ app, reportError: vi.fn() })
    expect(store.getState().mainBranches).toBe(DEFAULT_LIST)
    store.getState().hydrate()
    store.getState().loadProjectMainBranches(['p1'])
    store.getState().loadProjectMainBranches(['p1', 'p2'])
    await flush()
    expect(store.getState()).toMatchObject({
      mainBranches: 'trunk',
      projectMainBranches: { p1: 'release/1', p2: '' },
      projectMainBranchesErrors: {},
    })
    expect(app.state.get.mock.calls.filter(([key]) => key === PROJECT_KEY)).toHaveLength(1)
  })

  it('uses the next list for an invalid or unreadable one and keeps the error', async () => {
    const app = fakeApp({ [PROJECT_KEY]: 'a b' })
    app.state.get.mockImplementationOnce(async () => {
      throw new Error('locked')
    })
    const store = createSettingsStore({ app, reportError: vi.fn() })
    store.getState().loadProjectMainBranches(['p2'])
    store.getState().loadProjectMainBranches(['p1'])
    await flush()
    const { projectMainBranches, projectMainBranchesErrors } = store.getState()
    expect(projectMainBranches).toEqual({ p1: '', p2: '' })
    expect(projectMainBranchesErrors.p1).toContain('invalid')
    expect(projectMainBranchesErrors.p2).toContain('Failed to load')

    // A later change of the project list reads the failed one again.
    store.getState().loadProjectMainBranches(['p1', 'p2'])
    await flush()
    expect(Object.keys(store.getState().projectMainBranchesErrors)).toEqual(['p1'])
    await store.getState().saveMainBranches('p1', 'trunk')
    expect(store.getState().projectMainBranchesErrors).toEqual({})
  })

  it('uses the default for an invalid app list and says so', async () => {
    const store = createSettingsStore({ app: fakeApp({ [APP_KEY]: 'x/' }), reportError: vi.fn() })
    store.getState().hydrate()
    await flush()
    expect(store.getState().mainBranches).toBe(DEFAULT_LIST)
    expect(store.getState().mainBranchesError).toContain('default list is used')
  })

  it('does not bring back an old list from a load that ends after a save', async () => {
    const app = fakeApp()
    const old = deferred<string | null>()
    app.state.get.mockReturnValue(old.promise)
    const store = createSettingsStore({ app, reportError: vi.fn() })
    store.getState().loadProjectMainBranches(['p1'])
    await expect(store.getState().saveMainBranches('p1', 'new')).resolves.toEqual({ ok: true })
    old.resolve('old')
    await flush()
    expect(store.getState().projectMainBranches.p1).toBe('new')
  })

  it('changes the list only after a successful write', async () => {
    const app = fakeApp()
    app.state.set.mockRejectedValueOnce(new Error('disk full'))
    const store = createSettingsStore({ app, reportError: vi.fn() })
    await expect(store.getState().saveMainBranches(null, 'trunk')).resolves.toMatchObject({
      ok: false,
      invalid: false,
    })
    expect(store.getState().mainBranches).toBe(DEFAULT_LIST)
  })
})
